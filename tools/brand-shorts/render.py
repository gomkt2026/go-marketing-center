#!/usr/bin/env python3
"""品牌短影音 渲染器

一支影片 = 一份 edit JSON（見 SKILL.md）。本程式負責：
  剪接（含自動吸附到換氣點）→ 推近／衝擊放大／震動 → 上方品牌標誌、系列標題（有設定才放）+ 大標
  → 下方大字幕（重點字黃色）→ 貼圖字卡 + emoji → 音效 + 輕快 BGM（人聲自動閃避）→ 片尾卡（有設定才放）→ 封面圖

平常請用 shorts.py（它會呼叫本檔）。直接用：python3 render.py edit.json [--timeline | --still 秒 ... | --draft]
  --timeline    印出每段在成片的時間與字幕
  --still 3.2   只輸出成片第 3.2 秒的單張畫面（排版檢查用），可給多個秒數
  --draft       低畫質快速預覽
edit JSON 裡的相對路徑從 JSON 所在的資料夾算起；標誌、顏色、片尾讀 brand/style.json。
"""
from __future__ import annotations

import json
import math
import random
import subprocess
import sys
import wave
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import sfx as sfxmod  # noqa: E402

W, H, FPS = 1080, 1920, 30
SR = 48000

MAIN = (31, 41, 55)      # 主色、重點色由品牌樣式決定（load_cfg）
ACCENT = (31, 41, 55)
YELLOW = (255, 221, 51)
WHITE = (255, 255, 255)
INK = (16, 18, 28)

# ------------------------------------------------------------------ fonts

FONT_CANDIDATES = {
    "black": [
        ("{fonts}/SourceHanSansTW-Heavy.otf", 0),
        ("/usr/share/fonts/opentype/noto/NotoSansCJK-Black.ttc", 3),
        ("{fonts}/SourceHanSansTW-Bold.otf", 0),
    ],
    "bold": [
        ("{fonts}/SourceHanSansTW-Bold.otf", 0),
        ("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", 3),
    ],
}
EMOJI_FONT = [
    "/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf",
    "/System/Library/Fonts/Apple Color Emoji.ttc",
]
CFG: dict = {}


@lru_cache(maxsize=64)
def font(kind: str, size: int) -> ImageFont.FreeTypeFont:
    fonts_dir = CFG.get("fonts_dir", str(HERE / "fonts"))
    for path, idx in FONT_CANDIDATES[kind]:
        p = path.format(fonts=fonts_dir)
        if Path(p).exists():
            return ImageFont.truetype(p, size, index=idx)
    raise FileNotFoundError(f"no font for {kind}")


def emoji_img(ch: str, size: int) -> Image.Image | None:
    for p in EMOJI_FONT:
        if not Path(p).exists():
            continue
        try:
            f = ImageFont.truetype(p, 109 if "Noto" in p else 160)
            im = Image.new("RGBA", (220, 220), (0, 0, 0, 0))
            ImageDraw.Draw(im).text((10, 10), ch, font=f, embedded_color=True)
            bb = im.getbbox()
            if not bb:
                return None
            im = im.crop(bb)
            r = size / max(im.size)
            return im.resize((max(1, int(im.width * r)), max(1, int(im.height * r))), Image.Resampling.LANCZOS)
        except Exception:
            continue
    return None


# ------------------------------------------------------------------ text helpers

def parse_runs(line: str):
    runs, buf, hi = [], "", False
    for ch in line:
        if ch in "{}":
            if buf:
                runs.append((buf, hi))
            buf, hi = "", ch == "{"
            continue
        buf += ch
    if buf:
        runs.append((buf, hi))
    return runs


def plain(s: str) -> str:
    return s.replace("{", "").replace("}", "")


def draw_text_block(lines, fnt, fill, hi_fill, stroke, stroke_fill, line_gap=10, max_w=None, shadow=True):
    """Render centred multi-line text with {highlight} runs → tight RGBA image."""
    dummy = ImageDraw.Draw(Image.new("RGBA", (10, 10)))
    asc, desc = fnt.getmetrics()
    lh = asc + desc
    widths = [int(dummy.textlength(plain(l), font=fnt)) for l in lines]
    bw = max(widths) + stroke * 2 + 24
    bh = lh * len(lines) + line_gap * (len(lines) - 1) + stroke * 2 + 24
    img = Image.new("RGBA", (bw, bh), (0, 0, 0, 0))
    if shadow:
        sh = Image.new("RGBA", (bw, bh), (0, 0, 0, 0))
    y = stroke + 12
    for line, lw in zip(lines, widths):
        x = (bw - lw) // 2
        for chunk, is_hi in parse_runs(line):
            col = hi_fill if is_hi else fill
            if shadow:
                ImageDraw.Draw(sh).text((x + 5, y + 7), chunk, font=fnt, fill=(0, 0, 0, 150),
                                        stroke_width=stroke, stroke_fill=(0, 0, 0, 150))
            ImageDraw.Draw(img).text((x, y), chunk, font=fnt, fill=col, stroke_width=stroke, stroke_fill=stroke_fill)
            x += int(dummy.textlength(chunk, font=fnt))
        y += lh + line_gap
    if shadow:
        sh = sh.filter(ImageFilter.GaussianBlur(4))
        sh.alpha_composite(img)
        img = sh
    return img


# ------------------------------------------------------------------ overlays

def knockout_white(im: Image.Image, thr=238) -> Image.Image:
    a = np.array(im.convert("RGBA"))
    m = (a[..., 0] > thr) & (a[..., 1] > thr) & (a[..., 2] > thr)
    a[m, 3] = 0
    out = Image.fromarray(a)
    bb = out.getbbox()
    return out.crop(bb) if bb else out


def logo_plate(path: str, size: int, pad: int = 12, radius: int = 30) -> Image.Image:
    lg = knockout_white(Image.open(path))
    lg.thumbnail((size - pad * 2, size - pad * 2), Image.Resampling.LANCZOS)
    plate = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(plate)
    d.rounded_rectangle((0, 0, size - 1, size - 1), radius, fill=(255, 255, 255, 245))
    plate.alpha_composite(lg, ((size - lg.width) // 2, (size - lg.height) // 2))
    sh = Image.new("RGBA", (size + 24, size + 24), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle((12, 16, size + 11, size + 15), radius, fill=(0, 0, 0, 110))
    sh = sh.filter(ImageFilter.GaussianBlur(6))
    sh.alpha_composite(plate, (12, 12))
    return sh


def top_band(cfg) -> Image.Image:
    """Static top layer: gradient + 0–2 logos + optional series title."""
    band_h = 520
    img = Image.new("RGBA", (W, band_h), (0, 0, 0, 0))
    grad = np.zeros((band_h, W, 4), np.uint8)
    alpha = (np.clip(1 - np.arange(band_h) / band_h, 0, 1) ** 1.6 * 175).astype(np.uint8)
    grad[..., 3] = alpha[:, None]
    grad[..., 0:3] = (6, 18, 40)
    img.alpha_composite(Image.fromarray(grad))

    ps = cfg.get("logo_size", 150)
    logos = cfg.get("logos") or {}
    if logos.get("left"):
        img.alpha_composite(logo_plate(logos["left"], ps), (14, 18))
    if logos.get("right"):
        right = logo_plate(logos["right"], ps)
        img.alpha_composite(right, (W - right.width - 14, 18))

    title = cfg.get("series_title")
    if not title:
        return img
    avail = W - 2 * (ps + 50)
    size = 92
    while size > 50 and font("black", size).getlength(title) > avail:
        size -= 2
    t = draw_text_block([title], font("black", size), WHITE, WHITE, 7, INK + (255,), shadow=True)
    tx = (W - t.width) // 2
    ty = 30 + (ps - t.height) // 2
    img.alpha_composite(t, (tx, ty))
    d = ImageDraw.Draw(img)
    uw = int(font("black", size).getlength(title) * 0.55)
    d.rounded_rectangle(((W - uw) // 2, ty + t.height - 10, (W + uw) // 2, ty + t.height - 1), 5, fill=ACCENT + (255,))
    return img


def headline_img(lines) -> Image.Image:
    l1, l2 = lines
    a = draw_text_block([l1], font("black", 50), WHITE, YELLOW, 7, INK + (255,))
    b = draw_text_block([l2], font("black", 84), YELLOW, WHITE, 10, INK + (255,))
    maxw = W - 40
    if b.width > maxw:
        b = b.resize((maxw, int(b.height * maxw / b.width)), Image.Resampling.LANCZOS)
    img = Image.new("RGBA", (max(a.width, b.width), a.height + b.height - 22), (0, 0, 0, 0))
    img.alpha_composite(a, ((img.width - a.width) // 2, 0))
    img.alpha_composite(b, ((img.width - b.width) // 2, a.height - 22))
    return img


def chip(text: str, color, size=36) -> Image.Image:
    f = font("black", size)
    tw = int(f.getlength(text))
    h = size + 26
    img = Image.new("RGBA", (tw + 44, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((0, 0, img.width - 1, h - 1), 14, fill=color + (235,))
    d.text((22, 9), text, font=f, fill=WHITE)
    return img


def caption_img(text: str, who: str, cfg) -> Image.Image:
    lines = text.split("\n")
    size = cfg.get("caption_size", 92)
    f = font("black", size)
    while size > 60 and max(f.getlength(plain(l)) for l in lines) > W - 70:
        size -= 4
        f = font("black", size)
    host = who == "host"
    body = draw_text_block(lines, f, (220, 245, 255) if host else WHITE, YELLOW, 11, INK + (255,), line_gap=4)
    tag = chip(cfg.get("host_label", "主持人問") if host else cfg["speaker"], ACCENT if host else MAIN, 36)
    img = Image.new("RGBA", (max(body.width, tag.width), tag.height + body.height - 6), (0, 0, 0, 0))
    img.alpha_composite(tag, ((img.width - tag.width) // 2, 0))
    img.alpha_composite(body, ((img.width - body.width) // 2, tag.height - 6))
    return img


def sticker_img(text: str | None, emoji: str | None, color=YELLOW) -> Image.Image:
    parts = []
    if emoji:
        e = emoji_img(emoji, 150)
        if e:
            parts.append(e)
    if text:
        parts.append(draw_text_block([text], font("black", 104), color, WHITE, 13, INK + (255,)))
    if not parts:
        return Image.new("RGBA", (1, 1))
    w = max(p.width for p in parts)
    h = sum(p.height for p in parts) - 20 * (len(parts) - 1)
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    y = 0
    for p in parts:
        img.alpha_composite(p, ((w - p.width) // 2, y))
        y += p.height - 20
    return img


def blend(dst: np.ndarray, src: Image.Image | np.ndarray, x: int, y: int, opacity: float = 1.0) -> None:
    s = np.asarray(src) if not isinstance(src, np.ndarray) else src
    h, w = s.shape[:2]
    x0, y0 = max(0, x), max(0, y)
    x1, y1 = min(W, x + w), min(H, y + h)
    if x0 >= x1 or y0 >= y1:
        return
    sub = s[y0 - y:y1 - y, x0 - x:x1 - x]
    a = sub[..., 3:4].astype(np.float32) / 255.0 * opacity
    reg = dst[y0:y1, x0:x1].astype(np.float32)
    dst[y0:y1, x0:x1] = (sub[..., :3] * a + reg * (1 - a)).astype(np.uint8)


def scaled(img: Image.Image, s: float, rot: float = 0.0) -> Image.Image:
    if abs(s - 1) < 1e-3 and abs(rot) < 0.05:
        return img
    im = img.resize((max(1, int(img.width * s)), max(1, int(img.height * s))), Image.Resampling.BILINEAR)
    if abs(rot) >= 0.05:
        im = im.rotate(rot, resample=Image.Resampling.BICUBIC, expand=True)
    return im


def ease_out_back(p: float) -> float:
    c1, c3 = 1.70158, 2.70158
    p = min(max(p, 0), 1)
    return 1 + c3 * (p - 1) ** 3 + c1 * (p - 1) ** 2


# ------------------------------------------------------------------ media helpers

def run(cmd):
    p = subprocess.run(cmd, capture_output=True, text=True)
    if p.returncode != 0:
        raise RuntimeError(" ".join(cmd[:6]) + "\n" + p.stderr[-1500:])
    return p


def probe_dur(path: str) -> float:
    p = run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path])
    return float(p.stdout.strip())


def resolve(cfg, src: str, a: float, b: float):
    for item in cfg["sources"][src]["proxies"]:
        off = item["offset"]
        dur = item.setdefault("_dur", probe_dur(item["file"]))
        if off - 1e-3 <= a and b <= off + dur + 0.2:  # 剪到原檔最尾端時，轉出來的片段會短一點點
            return item["file"], a - off
    raise ValueError(f"no proxy covers {src} {a}-{b}")


@lru_cache(maxsize=8)
def full_audio(path: str) -> np.ndarray:
    p = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", "16000", "-f", "f32le", "-"],
                       capture_output=True)
    return np.frombuffer(p.stdout, np.float32)


def snap(cfg, src, t, lo, hi):
    """Move a cut to the quietest 20 ms inside [t+lo, t+hi]."""
    path = cfg["sources"][src].get("audio")
    if not path or not cfg.get("snap", True):
        return t
    a = full_audio(path)
    best, bt = 1e9, t
    for c in np.arange(t + lo, t + hi + 1e-6, 0.01):
        i = int(c * 16000)
        seg = a[max(0, i - 160): i + 160]
        if len(seg) == 0:
            continue
        r = float(np.sqrt(np.mean(seg ** 2)))
        if r < best - 1e-5:
            best, bt = r, c
    return round(bt, 3)


def read_wav(path):
    with wave.open(str(path)) as w:
        n = w.getnframes()
        x = np.frombuffer(w.readframes(n), "<i2").astype(np.float32) / 32768
        return x.reshape(-1, w.getnchannels()).mean(axis=1)


# ------------------------------------------------------------------ timeline

def build_timeline(cfg):
    clips = []
    f0 = 0
    for c in cfg["clips"]:
        a = snap(cfg, c["src"], c["in"], -0.08, 0.04)
        b = snap(cfg, c["src"], c["out"], -0.04, 0.10)
        nf = max(1, int(round((b - a) * FPS)))
        b = a + nf / FPS
        file, local = resolve(cfg, c["src"], a, b)
        clips.append({**c, "a": a, "b": b, "nf": nf, "f0": f0, "file": file, "local": local})
        f0 += nf
    return clips, f0


# ------------------------------------------------------------------ video

class Overlays:
    def __init__(self, cfg):
        self.cfg = cfg
        self.top = np.asarray(top_band(cfg))
        self.head = headline_img(cfg["headline"]) if cfg.get("headline") else None
        self.caps: dict = {}
        self.stk: dict = {}

    def cap(self, text, who):
        k = (text, who)
        if k not in self.caps:
            self.caps[k] = caption_img(text, who, self.cfg)
        return self.caps[k]

    def sticker(self, fx):
        k = (fx.get("sticker"), fx.get("emoji"), tuple(fx.get("color", YELLOW)))
        if k not in self.stk:
            self.stk[k] = sticker_img(fx.get("sticker"), fx.get("emoji"), tuple(fx.get("color", YELLOW)))
        return self.stk[k]


def zoom_at(c, st, cfg):
    tc = st - c["a"]
    dur = c["b"] - c["a"]
    z = c.get("zoom", 1.0) + c.get("push", 0.03) * (tc / max(dur, 0.01))
    dx = dy = 0.0
    for fx in c.get("fx", []):
        dt = st - fx["t"]
        if dt < 0:
            continue
        if fx.get("punch"):
            p = min(dt / 0.12, 1)
            z += fx["punch"] * (1 - (1 - p) ** 3)
        if fx.get("shake") and dt < 0.35:
            amp = 16 * (1 - dt / 0.35)
            rnd = random.Random(int(st * 1000))
            dx += rnd.uniform(-amp, amp)
            dy += rnd.uniform(-amp, amp)
    return z, dx, dy


def frame_from_src(src: np.ndarray, z, dx, dy, focus):
    sh, sw = src.shape[:2]
    # crop keeps the output's 9:16 aspect, so wider sources (landscape strips) are not stretched
    if sw / sh > W / H:
        ch = sh / z
        cw = ch * W / H
    else:
        cw = sw / z
        ch = cw * H / W
    cx = min(max(focus[0] * sw, cw / 2), sw - cw / 2) + dx
    cy = min(max(focus[1] * sh, ch / 2), sh - ch / 2) + dy
    x0 = int(round(min(max(cx - cw / 2, 0), sw - cw)))
    y0 = int(round(min(max(cy - ch / 2, 0), sh - ch)))
    crop = src[y0:y0 + int(ch), x0:x0 + int(cw)]
    interp = cv2.INTER_AREA if cw > W else cv2.INTER_LINEAR
    return cv2.resize(crop, (W, H), interpolation=interp)


def mono_look(fr):
    g = cv2.cvtColor(fr, cv2.COLOR_RGB2GRAY)
    out = np.stack([g, g, g], -1).astype(np.float32)
    yy, xx = np.mgrid[0:H, 0:W]
    v = ((xx - W / 2) / (W / 1.3)) ** 2 + ((yy - H / 2) / (H / 1.3)) ** 2
    v = np.clip(v, 0, 1)[..., None]
    out = out * (1 - 0.55 * v) + np.array([120, 0, 0]) * 0.55 * v
    return np.clip(out, 0, 255).astype(np.uint8)


_VIGN = None


def compose(fr, c, st, t_out, ov: Overlays, cfg, clip_idx):
    """Draw all overlays onto an RGB frame (in place)."""
    # look
    if c.get("look") == "mono":
        fr[:] = mono_look(fr)
    # flash (transition at clip start, or fx flash)
    flashes = []
    if c.get("trans") == "flash":
        flashes.append(st - c["a"])
    for fx in c.get("fx", []):
        if fx.get("flash") and st >= fx["t"]:
            flashes.append(st - fx["t"])
    for d in flashes:
        if d < 0.2:
            a = 0.85 * (1 - d / 0.2)
            fr[:] = (fr * (1 - a) + 255 * a).astype(np.uint8)
    # top band
    blend(fr, ov.top, 0, 0)
    if ov.head is not None:
        hd = ov.head
        p = t_out / 0.35
        s = ease_out_back(p) if p < 1 else 1.0
        wob = 1 + 0.02 * math.sin(t_out * 5.0) if t_out < 4 else 1.0
        im = scaled(hd, max(0.05, s * wob))
        blend(fr, im, (W - im.width) // 2, 196 + (hd.height - im.height) // 2)
    # stickers
    for k, fx in enumerate(c.get("fx", [])):
        if not (fx.get("sticker") or fx.get("emoji")):
            continue
        dt = st - fx["t"]
        dur = fx.get("dur", 1.3)
        if dt < 0 or dt > dur:
            continue
        img = ov.sticker(fx)
        s = ease_out_back(dt / 0.22) if dt < 0.22 else 1.0 + 0.03 * math.sin(dt * 9)
        rot = fx.get("rot", -7 if k % 2 == 0 else 7) + 2.5 * math.sin(dt * 7)
        op = 1.0 if dt < dur - 0.18 else max(0.0, (dur - dt) / 0.18)
        im = scaled(img, max(0.05, s * fx.get("scale", 1.0)), rot)
        px, py = fx.get("pos", [0.27 if k % 2 == 0 else 0.73, 0.36])
        blend(fr, im, int(px * W - im.width / 2), int(py * H - im.height / 2), op)
    # caption
    for cap in c.get("caps", []):
        c0, c1, text = cap[0], cap[1], cap[2]
        if c0 - 0.02 <= st < c1 or (cap is c["caps"][-1] and c0 <= st):
            who = cap[3] if len(cap) > 3 else c.get("who", "guest")
            img = ov.cap(text, who)
            dt = st - max(c0, c["a"])
            s = ease_out_back(dt / 0.16) * 0.12 + 0.88 if dt < 0.16 else 1.0
            im = scaled(img, s)
            bottom = cfg.get("caption_bottom", 1640)
            blend(fr, im, (W - im.width) // 2, bottom - im.height + (img.height - im.height) // 2)
            break


def render_video(cfg, clips, total_frames, out_path, draft=False, still=None):
    ov = Overlays(cfg)
    end = cfg.get("end_card")
    end_frames = int(round(end.get("dur", 3.5) * FPS)) if end else 0
    end_img = end_card(cfg) if end else None
    if still is None:
        enc = subprocess.Popen([
            "ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS),
            "-i", "pipe:0", "-c:v", "libx264", "-preset", "veryfast" if draft else "medium",
            "-crf", "26" if draft else "19", "-maxrate", "3800k", "-bufsize", "7600k",
            "-pix_fmt", "yuv420p", str(out_path)], stdin=subprocess.PIPE)
    n_out = 0
    sh_, sw_ = None, None
    for ci, c in enumerate(clips):
        if still is not None and not (c["f0"] <= still * FPS < c["f0"] + c["nf"]):
            continue
        dec = subprocess.Popen(["ffmpeg", "-v", "error", "-ss", f"{c['local']:.3f}", "-i", c["file"],
                                "-frames:v", str(c["nf"]), "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
                               stdout=subprocess.PIPE)
        info = cv2.VideoCapture(c["file"])
        sw_, sh_ = int(info.get(cv2.CAP_PROP_FRAME_WIDTH)), int(info.get(cv2.CAP_PROP_FRAME_HEIGHT))
        info.release()
        fb = sw_ * sh_ * 3
        last = None
        focus = c.get("focus", cfg["sources"][c["src"]].get("focus", [0.5, 0.45]))
        for i in range(c["nf"]):
            buf = dec.stdout.read(fb)
            if len(buf) == fb:
                last = np.frombuffer(buf, np.uint8).reshape(sh_, sw_, 3)
            src = last
            st = c["a"] + i / FPS
            t_out = (c["f0"] + i) / FPS
            if still is not None and c["f0"] + i != int(still * FPS):
                continue
            z, dx, dy = zoom_at(c, st, cfg)
            fr = frame_from_src(src, z, dx, dy, focus).copy()
            compose(fr, c, st, t_out, ov, cfg, ci)
            if still is not None:
                Image.fromarray(fr).save(out_path)
                dec.kill()
                return
            enc.stdin.write(fr.tobytes())
            n_out += 1
        dec.stdout.close()
        dec.wait()
        print(f"  clip {ci:02d} done  ({n_out}/{total_frames + end_frames})", flush=True)
    if still is not None:
        if end_img is None:
            print(f"第 {still} 秒超出片長（{total_frames / FPS:.1f} 秒）")
            return
        t = still - total_frames / FPS
        Image.fromarray(end_frame(end_img, max(t, 0), cfg)).save(out_path)
        return
    for i in range(end_frames):
        enc.stdin.write(end_frame(end_img, i / FPS, cfg).tobytes())
    enc.stdin.close()
    enc.wait()


# ------------------------------------------------------------------ end card

def end_card(cfg):
    e = cfg["end_card"]
    img = Image.new("RGBA", (W, H), MAIN + (255,))
    stripe = ACCENT if ACCENT != MAIN else tuple(int(v + (255 - v) * 0.25) for v in MAIN)
    slash = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(slash).polygon([(0, 420), (W, 250), (W, 380), (0, 550)], fill=stripe + (255,))
    img.alpha_composite(slash)
    if cfg.get("series_title"):
        t = draw_text_block([cfg["series_title"]], font("black", 96), WHITE, WHITE, 8, INK + (255,))
        img.alpha_composite(t, ((W - t.width) // 2, 110))
    y = 640
    if e.get("lines"):
        size = 92
        while size > 50 and max(font("black", size).getlength(plain(l)) for l in e["lines"]) > W - 80:
            size -= 2
        b = draw_text_block(e["lines"], font("black", size), WHITE, YELLOW, 8, INK + (255,), line_gap=18)
        img.alpha_composite(b, ((W - b.width) // 2, y))
        y += b.height + 30
    if e.get("sub"):
        size = 50
        while size > 30 and font("bold", size).getlength(e["sub"]) > W - 80:
            size -= 2
        s = draw_text_block([e["sub"]], font("bold", size), WHITE, YELLOW, 4, INK + (255,))
        img.alpha_composite(s, ((W - s.width) // 2, y))
    logos = [logo_plate(p, 260, 22, 46) for p in (cfg.get("logos") or {}).values() if p]
    x = (W - sum(l.width for l in logos) - 70 * max(0, len(logos) - 1)) // 2
    for l in logos:
        img.alpha_composite(l, (x, 1230))
        x += l.width + 70
    if e.get("cta"):
        c = chip(e["cta"], stripe, 46)
        img.alpha_composite(c, ((W - c.width) // 2, 1600))
    return img


def end_frame(img: Image.Image, t: float, cfg):
    s = 1.0 + 0.03 * min(t / 3.5, 1)
    big = img.resize((int(W * s), int(H * s)), Image.Resampling.BILINEAR)
    x, y = (big.width - W) // 2, (big.height - H) // 2
    fr = np.asarray(big.crop((x, y, x + W, y + H)).convert("RGB")).copy()
    if t < 0.18:
        a = 0.8 * (1 - t / 0.18)
        fr[:] = (fr * (1 - a) + 255 * a).astype(np.uint8)
    return fr


# ------------------------------------------------------------------ audio

def render_audio(cfg, clips, total_frames, work: Path, out_wav: Path):
    voice = []
    for i, c in enumerate(clips):
        wav = work / f"v{i:02d}.wav"
        d = c["nf"] / FPS
        fade = 0.012
        run(["ffmpeg", "-y", "-v", "error", "-ss", f"{c['local']:.3f}", "-i", c["file"], "-t", f"{d:.4f}", "-vn",
             "-af", f"afade=t=in:d={fade},afade=t=out:st={max(0, d - fade):.4f}:d={fade}",
             "-ar", str(SR), "-ac", "2", str(wav)])
        x = read_wav(wav)
        n = int(round(d * SR))
        voice.append(np.pad(x, (0, max(0, n - len(x))))[:n])
    v = np.concatenate(voice)
    vraw = work / "voice_raw.wav"
    sfxmod.write_wav(vraw, v)
    vproc = work / "voice.wav"
    run(["ffmpeg", "-y", "-v", "error", "-i", str(vraw), "-af",
         "highpass=f=85,afftdn=nf=-25,acompressor=threshold=-20dB:ratio=3:attack=5:release=80,"
         "loudnorm=I=-15:TP=-2:LRA=9", "-ar", str(SR), "-ac", "2", str(vproc)])
    v = read_wav(vproc)
    end_d = cfg["end_card"].get("dur", 3.5) if cfg.get("end_card") else 0
    total = int(round((total_frames / FPS + end_d) * SR))
    v = np.pad(v, (0, max(0, total - len(v))))[:total]

    # SFX
    lib = {k: fn() for k, fn in sfxmod.SFX.items()}
    fxbus = np.zeros(total, np.float32)

    def add(name, t, gain):
        s = lib[name] * gain
        i = int(t * SR)
        if i < 0 or i >= total:
            return
        j = min(total, i + len(s))
        fxbus[i:j] += s[: j - i]

    g = cfg.get("sfx_gain", 0.55)
    for c in clips:
        t0 = c["f0"] / FPS
        if c.get("trans") == "whoosh":
            add("whoosh", max(0, t0 - 0.18), g * 0.7)
        if c.get("trans") == "flash":
            add("whoosh", max(0, t0 - 0.12), g * 0.8)
        for fx in c.get("fx", []):
            if fx.get("sfx"):
                names = fx["sfx"] if isinstance(fx["sfx"], list) else [fx["sfx"]]
                for k, nm in enumerate(names):
                    add(nm, t0 + (fx["t"] - c["a"]) + k * 0.12 + fx.get("sfx_offset", 0.0), g * fx.get("gain", 1.0))
    if cfg.get("end_card"):
        add("ding", total_frames / FPS, g * 0.8)
        add("sparkle", total_frames / FPS + 0.15, g * 0.8)

    # BGM with ducking
    music = sfxmod.bgm(total / SR, cfg.get("bgm_bpm", 112))
    music = np.pad(music, (0, max(0, total - len(music))))[:total]
    env = np.abs(v)
    k = int(0.08 * SR)
    env = np.convolve(env, np.ones(k) / k, mode="same")
    active = np.clip(env / 0.03, 0, 1)
    sm = int(0.25 * SR)
    active = np.convolve(active, np.ones(sm) / sm, mode="same")
    base = cfg.get("bgm_gain", 0.13)
    gain = base * (1 - 0.6 * active)
    if cfg.get("end_card"):
        es = int(total_frames / FPS * SR)
        gain[es:] = np.linspace(base, base * 2.4, total - es)
    for c in clips:  # silence BGM for 'mono' dramatic beats
        if c.get("look") == "mono" or c.get("bgm_off"):
            i0, i1 = int(c["f0"] / FPS * SR), int((c["f0"] + c["nf"]) / FPS * SR)
            gain[i0:i1] *= 0.15
    mix = v + fxbus + music * gain
    sfxmod.write_wav(work / "mix_raw.wav", np.clip(mix, -1.5, 1.5) / 1.5)
    run(["ffmpeg", "-y", "-v", "error", "-i", str(work / "mix_raw.wav"), "-af",
         "loudnorm=I=-14:TP=-1.2:LRA=10,alimiter=limit=0.89", "-ar", str(SR), str(out_wav)])


# ------------------------------------------------------------------ cover

def cover(cfg, clips, out_path: Path):
    t = cfg.get("cover_at")
    c = clips[0]
    if t is not None:
        for cc in clips:
            if cc["a"] <= t < cc["b"]:
                c = cc
    else:
        t = c["a"] + 0.4
    file, local = resolve(cfg, c["src"], t, t + 0.05)
    tmp = out_path.with_suffix(".src.png")
    run(["ffmpeg", "-y", "-v", "error", "-ss", f"{local:.3f}", "-i", file, "-frames:v", "1", str(tmp)])
    src = np.asarray(Image.open(tmp).convert("RGB"))
    tmp.unlink()
    focus = cfg["sources"][c["src"]].get("focus", [0.5, 0.45])
    fr = frame_from_src(src, 1.15, 0, 0, focus).copy()
    ov = Overlays(cfg)
    blend(fr, ov.top, 0, 0)
    big = draw_text_block(cfg.get("cover_lines", cfg["headline"]), font("black", 120), WHITE, YELLOW, 14, INK + (255,), line_gap=8)
    if big.width > W - 40:
        big = big.resize((W - 40, int(big.height * (W - 40) / big.width)), Image.Resampling.LANCZOS)
    blend(fr, big, (W - big.width) // 2, 1180)
    tag = chip(cfg["speaker"], MAIN, 48)
    blend(fr, tag, (W - tag.width) // 2, 1100)
    Image.fromarray(fr).save(out_path, quality=92)


# ------------------------------------------------------------------ main

# ------------------------------------------------------------------ config

STYLE = HERE / "brand" / "style.json"


def hex_rgb(v, fallback):
    try:
        v = v.lstrip("#")
        return tuple(int(v[i:i + 2], 16) for i in (0, 2, 4))
    except (AttributeError, ValueError):
        return fallback


def brand_defaults() -> dict:
    """品牌樣式 → 預設值。沒設定的就不放，不會拿別的品牌來補。"""
    st = json.loads(STYLE.read_text(encoding="utf-8")) if STYLE.exists() else {}
    out = {"brand": st.get("brand"), "series_title": st.get("seriesTitle") or None,
           "main_color": st.get("mainColor"), "accent_color": st.get("accentColor"),
           "logos": {"left": str(STYLE.parent / st["logo"])} if st.get("logo") else {}, "end_card": None}
    lines = [l for l in st.get("endLines") or [] if l]
    if lines or st.get("endSub") or st.get("endCta"):
        if len(lines) > 1:
            lines[-1] = "{" + lines[-1] + "}"
        out["end_card"] = {"dur": 3.6, "lines": lines, "sub": st.get("endSub"), "cta": st.get("endCta")}
    return out


def load_cfg(path) -> dict:
    """Read an edit JSON, fill brand defaults, resolve paths relative to the JSON's folder."""
    global MAIN, ACCENT
    path = Path(path).resolve()

    def _abs(p):
        if p is None:
            return p
        q = Path(p).expanduser()
        return str(q if q.is_absolute() else (path.parent / q))

    cfg = json.loads(path.read_text(encoding="utf-8"))
    for k, v in brand_defaults().items():
        cfg.setdefault(k, v)
    MAIN = hex_rgb(cfg.get("main_color"), MAIN)
    ACCENT = hex_rgb(cfg.get("accent_color"), MAIN)
    cfg["fonts_dir"] = _abs(cfg.get("fonts_dir") or str(HERE / "fonts"))
    cfg["logos"] = {k: _abs(v) for k, v in (cfg.get("logos") or {}).items() if v}
    cfg["out_dir"] = _abs(cfg.get("out_dir") or str(path.parent))
    for s in cfg.get("sources", {}).values():
        for k in ("audio", "original"):
            if s.get(k):
                s[k] = _abs(s[k])
        for it in s.get("proxies", []):
            it["file"] = _abs(it["file"])
    return cfg


def main():
    cfg_path = Path(sys.argv[1])
    cfg = load_cfg(cfg_path)
    CFG.update(cfg)
    draft = "--draft" in sys.argv
    out_dir = Path(cfg["out_dir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    work = out_dir / "_work" / cfg["id"]
    work.mkdir(parents=True, exist_ok=True)
    random.seed(1)
    clips, total = build_timeline(cfg)
    print(f"{cfg['id']}: {len(clips)} clips, {total / FPS:.2f}s{' + 片尾' if cfg.get('end_card') else ''}")
    if "--still" in sys.argv:
        ts = [float(x) for x in sys.argv[sys.argv.index("--still") + 1:] if not x.startswith("--")]
        for t in ts:
            p = work / f"still_{t:05.1f}.jpg"
            render_video(cfg, clips, total, p, still=t)
            print("still", p)
        return
    if "--timeline" in sys.argv:
        for i, c in enumerate(clips):
            print(f"{i:02d} out {c['f0'] / FPS:6.2f}  src {c['a']:7.2f}-{c['b']:7.2f}  {plain(' / '.join(x[2] for x in c.get('caps', []))).replace(chr(10), '')}")
        return
    vid = work / "video.mp4"
    aud = work / "audio.wav"
    render_audio(cfg, clips, total, work, aud)
    render_video(cfg, clips, total, vid, draft=draft)
    final = out_dir / f"{cfg.get('out_name', cfg['id'])}.mp4"
    run(["ffmpeg", "-y", "-v", "error", "-i", str(vid), "-i", str(aud), "-map", "0:v", "-map", "1:a",
         "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", str(final)])
    cover(cfg, clips, out_dir / f"{cfg.get('out_name', cfg['id'])}_cover.jpg")
    print("done", final)


if __name__ == "__main__":
    main()
