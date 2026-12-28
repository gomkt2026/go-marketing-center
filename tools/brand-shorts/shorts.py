#!/usr/bin/env python3
"""brand-shorts：訪談、口播原檔 → 9:16 短影音，樣式照品牌設定

所有指令在這個資料夾裡、啟用 .venv 後執行：
  source .venv/bin/activate && python shorts.py <指令> ...

  python shorts.py doctor                         檢查 ffmpeg／字型／模型，缺的自動下載
  python shorts.py brand  <品牌代號>               從 Go 讀品牌的標誌、顏色、片尾（要先設 GO_API_KEY、GO_ASSIGNEE_ID）
  python shorts.py asr    <原檔.MP4> <id>          逐字稿＋逐字時間戳 → <原檔資料夾>/_work/<id>_asr.json、<id>_逐字稿.txt
  python shorts.py words  <id_asr.json> <起> <迄>  印出某段每個字的秒數（決定剪點用）
  python shorts.py faces  <原檔.MP4>               每 3 秒找一次臉的位置（橫拍要裁直式時用）
  python shorts.py new    <id> <原檔.MP4> "<店名｜稱呼>"   產生 edit JSON 骨架（放在原檔資料夾）
  python shorts.py prep   <edit.json>             依 clips 自動抽音訊、只轉需要的片段（橫拍自動裁直式），寫回 JSON
  python shorts.py focus  <edit.json>             每段偵測臉的位置，寫回 clip.focus（人會晃動時一定要跑）
  python shorts.py timeline <edit.json>           每段在成片的時間＋字幕
  python shorts.py still  <edit.json> <秒>...     成片某幾秒的單張畫面（看版面）
  python shorts.py render <edit.json> [--draft]   輸出成片 mp4＋封面 jpg
  python shorts.py verify <edit.json>             成片每段重新聽寫，對照字幕（抓被剪掉半個字）
  python shorts.py sheet  <edit.json>             成片每 2.5 秒一張縮圖拼成接觸表
  python shorts.py submit <edit.json>             把成片、封面、剪輯紀錄傳到 Go 待審（不傳原檔）
"""
from __future__ import annotations

import json
import os
import re
import ssl
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
FONTS = HERE / "fonts"
BRAND = HERE / "brand"
GO_URL = os.environ.get("GO_URL", "https://go-marketing-center.pages.dev").rstrip("/")
MAX_UPLOAD = 95 * 1024 * 1024
MODELS = HERE / "models"
SV = MODELS / "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"
VAD = MODELS / "silero_vad.onnx"
FACE = MODELS / "haarcascade_frontalface_default.xml"
URLS = {
    "sv": "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2",
    "vad": "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx",
    "face": "https://raw.githubusercontent.com/opencv/opencv/4.x/data/haarcascades/haarcascade_frontalface_default.xml",
    "font": "https://raw.githubusercontent.com/adobe-fonts/source-han-sans/release/SubsetOTF/TW/",
}
FPS = 30
IS_MAC = sys.platform == "darwin"


def sh(cmd, check=True):
    p = subprocess.run(cmd, capture_output=True, text=True)
    if check and p.returncode != 0:
        raise SystemExit(f"指令失敗：{' '.join(map(str, cmd[:6]))}\n{p.stderr[-1500:]}")
    return p


def use_certs():
    """python.org 版的 Python 沒有內建憑證，用 certifi 的。"""
    try:
        import certifi
    except ImportError:
        return
    ctx = ssl.create_default_context(cafile=certifi.where())
    urllib.request.install_opener(urllib.request.build_opener(urllib.request.HTTPSHandler(context=ctx)))


def download(url, dest: Path):
    dest.parent.mkdir(parents=True, exist_ok=True)
    print(f"下載 {dest.name} …", flush=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    urllib.request.urlretrieve(url, tmp)
    tmp.rename(dest)


def probe(path):
    p = sh(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
            "stream=width,height:stream_side_data=rotation:format=duration", "-of", "json", str(path)], check=False)
    if p.returncode != 0:  # older ffprobe without side_data section
        p = sh(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                "stream=width,height:format=duration", "-of", "json", str(path)])
    j = json.loads(p.stdout)
    st = j["streams"][0]
    w, h = st["width"], st["height"]
    rot = 0
    for sd in st.get("side_data_list", []) or []:
        rot = int(sd.get("rotation", 0) or 0)
    if abs(rot) in (90, 270):
        w, h = h, w
    return w, h, float(j["format"]["duration"])


def lrf_of(video: Path) -> Path:
    """DJI writes a small .LRF preview beside each MP4 — much faster to scan."""
    for ext in (".LRF", ".lrf"):
        p = video.with_suffix(ext)
        if p.exists():
            return p
    return video


def work_dir(video: Path) -> Path:
    d = video.parent / "_work"
    d.mkdir(exist_ok=True)
    return d


# ---------------------------------------------------------------- doctor

def cmd_doctor():
    ok = True
    for tool in ("ffmpeg", "ffprobe"):
        if sh([tool, "-version"], check=False).returncode != 0:
            print(f"✗ 找不到 {tool}（mac：brew install ffmpeg）"); ok = False
        else:
            print(f"✓ {tool}")
    for mod in ("numpy", "PIL", "cv2", "sherpa_onnx", "opencc"):
        try:
            __import__(mod); print(f"✓ python {mod}")
        except ImportError:
            print(f"✗ python {mod}（請跑 ./setup.sh）"); ok = False
    for f in ("SourceHanSansTW-Heavy.otf", "SourceHanSansTW-Bold.otf"):
        if not (FONTS / f).exists():
            download(URLS["font"] + f, FONTS / f)
    print("✓ 思源黑體")
    if (BRAND / "style.json").exists():
        print("✓ 品牌樣式：" + json.loads((BRAND / "style.json").read_text(encoding="utf-8")).get("name", ""))
    else:
        print("－ 還沒有品牌樣式（python shorts.py brand <品牌代號>）。沒有也能剪，只是沒有標誌和片尾")
    if not (SV / "model.int8.onnx").exists():
        tar = MODELS / "sv.tar.bz2"
        download(URLS["sv"], tar)
        sh(["tar", "xjf", str(tar), "-C", str(MODELS)]); tar.unlink()
    if not VAD.exists():
        download(URLS["vad"], VAD)
    if not FACE.exists():
        download(URLS["face"], FACE)
    print("✓ 語音辨識與人臉模型")
    print("全部就緒" if ok else "有缺項，請先處理上面打 ✗ 的")


# ---------------------------------------------------------------- ASR

_rec = None


def recognizer():
    global _rec
    if _rec is None:
        import sherpa_onnx
        _rec = sherpa_onnx.OfflineRecognizer.from_sense_voice(
            model=str(SV / "model.int8.onnx"), tokens=str(SV / "tokens.txt"),
            language="zh", use_itn=True, num_threads=max(1, (os.cpu_count() or 2) - 1))
    return _rec


def pcm16k(path, start=None, dur=None):
    import numpy as np
    cmd = ["ffmpeg", "-v", "error"]
    if start is not None:
        cmd += ["-ss", f"{start:.3f}"]
    cmd += ["-i", str(path)]
    if dur is not None:
        cmd += ["-t", f"{dur:.3f}"]
    cmd += ["-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "-"]
    return np.frombuffer(subprocess.run(cmd, capture_output=True).stdout, np.float32)


def transcribe(samples, t0=0.0):
    rec = recognizer()
    s = rec.create_stream(); s.accept_waveform(16000, samples); rec.decode_stream(s)
    return s.result, t0


def cmd_asr(video, vid_id):
    import numpy as np
    import sherpa_onnx
    from opencc import OpenCC
    cc = OpenCC("s2twp")
    video = Path(video)
    src = lrf_of(video)
    a = pcm16k(src)
    cfg = sherpa_onnx.VadModelConfig()
    cfg.silero_vad.model = str(VAD); cfg.silero_vad.min_silence_duration = 0.35
    cfg.silero_vad.max_speech_duration = 12; cfg.sample_rate = 16000
    vad = sherpa_onnx.VoiceActivityDetector(cfg, buffer_size_in_seconds=int(len(a) / 16000) + 30)
    segs = []
    for i in range(0, len(a), 512):
        vad.accept_waveform(a[i:i + 512])
        while not vad.empty():
            segs.append((vad.front.start, np.array(vad.front.samples))); vad.pop()
    vad.flush()
    while not vad.empty():
        segs.append((vad.front.start, np.array(vad.front.samples))); vad.pop()
    out, lines = [], []
    for st, samp in segs:
        r, _ = transcribe(samp)
        t0 = st / 16000
        toks = [(cc.convert(t), round(t0 + x, 2)) for t, x in zip(r.tokens, r.timestamps)]
        out.append({"start": round(t0, 2), "end": round(t0 + len(samp) / 16000, 2), "text": cc.convert(r.text), "tokens": toks})
        lines.append("".join(t if i % 4 else f"|{ts:.1f}{t}" for i, (t, ts) in enumerate(toks)))
    wd = work_dir(video)
    (wd / f"{vid_id}_asr.json").write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    txt = wd / f"{vid_id}_逐字稿.txt"
    txt.write_text("\n".join(lines), encoding="utf-8")
    print("\n".join(lines))
    print(f"\n→ {txt}\n（|12.3 表示下一個字在原檔第 12.3 秒；人名、店名常聽錯，一定要跟使用者確認）")


def cmd_words(asr_json, lo, hi):
    d = json.loads(Path(asr_json).read_text(encoding="utf-8"))
    lo, hi = float(lo), float(hi)
    print(" ".join(f"{t}{ts:.2f}" for seg in d for t, ts in seg["tokens"] if lo <= ts <= hi))


# ---------------------------------------------------------------- faces

_cas = None


def face_at(img):
    import cv2
    global _cas
    if _cas is None:
        _cas = cv2.CascadeClassifier(str(FACE))
    k = max(1, img.shape[0] // 640)
    sm = cv2.resize(img, (img.shape[1] // k, img.shape[0] // k)) if k > 1 else img
    g = cv2.cvtColor(sm, cv2.COLOR_BGR2GRAY)
    fs = _cas.detectMultiScale(g, 1.1, 5, minSize=(40, 40))
    if not len(fs):
        return None
    x, y, w, h = max(fs, key=lambda r: r[2] * r[3])
    return (x + w / 2) / sm.shape[1], (y + h / 2) / sm.shape[0]


def faces(video, times=None, step=3.0):
    import cv2
    cap = cv2.VideoCapture(str(lrf_of(Path(video))))
    fps = cap.get(5) or 30; n = int(cap.get(7))
    times = times if times is not None else [i * step for i in range(int(n / fps / step) + 1)]
    out = []
    for t in times:
        cap.set(1, int(t * fps)); ok, im = cap.read()
        if ok:
            f = face_at(im)
            if f:
                out.append((round(t, 1), round(f[0], 3), round(f[1], 3)))
    return out


def cmd_faces(video):
    import numpy as np
    r = faces(video)
    for t, x, y in r:
        print(f"{t:6.1f}s  x={x:.2f}  y={y:.2f}")
    if r:
        print(f"中位數 x={np.median([x for _, x, _ in r]):.3f}  y={np.median([y for _, _, y in r]):.3f}")
    else:
        print("沒偵測到臉（逆光／側臉時常見）：裁切位置請看畫面手動填 crop_x")


# ---------------------------------------------------------------- new / prep

def rel(p: Path) -> str:
    return str(Path(p).resolve())


def cmd_new(vid_id, video, speaker):
    video = Path(video).resolve()
    dest = video.parent / f"{vid_id}.json"
    if dest.exists():
        raise SystemExit(f"{dest} 已存在，不覆寫")
    cfg = {
        "id": vid_id,
        "out_name": f"{vid_id}_" + speaker.replace("｜", "_").replace("|", "_").replace(" ", ""),
        "speaker": speaker,
        "headline": ["（這個人是誰，≤12字）", "（影片裡最抓人的一句）"],
        "cover_lines": ["（封面第一行）", "{（封面重點）}"],
        "cover_at": 0.0,
        "out_dir": rel(video.parent),
        "sources": {vid_id: {"original": rel(video), "focus": [0.5, 0.44]}},
        "clips": [
            {"src": vid_id, "in": 0.0, "out": 1.0, "zoom": 1.1, "push": 0.04,
             "caps": [[0.0, 1.0, "最抓人的一句\n{重點字}"]],
             "fx": [{"t": 0.6, "sfx": "boing", "sticker": "字卡", "emoji": "😱", "punch": 0.12, "shake": True, "pos": [0.72, 0.33]}]}
        ],
    }
    dest.write_text(json.dumps(cfg, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"→ {dest}\n下一步：照逐字稿填 clips，再跑 python shorts.py prep {rel(dest)}")


def load(edit):
    sys.path.insert(0, str(HERE))
    import render
    p = Path(edit)
    raw = json.loads(p.read_text(encoding="utf-8"))
    return p, raw, render.load_cfg(p)


def needed_ranges(cfg_raw, sid, margin=0.6, gap=2.0):
    rs = sorted((max(0.0, c["in"] - margin), c["out"] + margin) for c in cfg_raw["clips"] if c["src"] == sid)
    merged = []
    for a, b in rs:
        if merged and a <= merged[-1][1] + gap:
            merged[-1][1] = max(merged[-1][1], b)
        else:
            merged.append([a, b])
    return [(round(a, 2), round(b, 2)) for a, b in merged]


def cmd_prep(edit):
    import numpy as np
    p, raw, cfg = load(edit)
    out_dir = Path(cfg["out_dir"])
    for sid, s in raw["sources"].items():
        orig = Path(cfg["sources"][sid]["original"])
        wd = out_dir / "_work"; px = wd / "_proxy"; px.mkdir(parents=True, exist_ok=True)
        w, h, dur = probe(orig)
        aud = wd / f"{sid}_audio.m4a"
        if not aud.exists():
            print(f"抽音訊 {aud.name}", flush=True)
            sh(["ffmpeg", "-y", "-v", "error", "-i", str(orig), "-map", "0:a:0", "-vn", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", str(aud)])
        s["audio"] = rel(aud)
        landscape = w > h
        vf = "fps=30"
        if landscape:
            cw = int(h * 3 / 4) // 2 * 2  # 3:4 strip: room to recentre a 9:16 crop around the face
            if "crop_x" not in s:
                xs = [x for _, x, _ in faces(orig)]
                s["crop_x"] = round(float(np.median(xs)) if xs else 0.5, 3)
                print(f"橫拍 {w}x{h}：臉中位數 x={s['crop_x']}（不對可手改 crop_x 再跑 prep）")
            x0 = int(min(max(s["crop_x"] * w - cw / 2, 0), w - cw))
            vf = f"crop={cw}:{h}:{x0}:0,fps=30"
            if h > 2160:
                vf += ",scale=-2:2160"
        elif h > 2560:
            vf = "fps=30,scale=1440:2560:flags=lanczos"
        sys.path.insert(0, str(HERE)); import render
        proxies = [it for it in s.get("proxies", []) if Path(it["file"]).exists()]
        have = [(it["offset"], it["offset"] + probe(it["file"])[2]) for it in proxies]
        for a, b in needed_ranges(raw, sid):
            b = min(b, dur)
            if any(o <= a + 1e-3 and b <= e - 1e-3 for o, e in have):
                continue
            dest = px / f"{sid}_r{a:.2f}.mp4"
            print(f"轉片段 {a:.2f}–{b:.2f}s → {dest.name}", flush=True)
            base = ["ffmpeg", "-y", "-v", "error"]
            tail = ["-ss", f"{a:.3f}", "-t", f"{b - a:.3f}", "-i", str(orig), "-map", "0:v:0", "-map", "0:a:0", "-vf", vf,
                    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", str(dest)]
            r = sh(base + (["-hwaccel", "videotoolbox"] if IS_MAC else []) + tail, check=False)
            if r.returncode != 0:
                sh(base + tail)
            proxies = [it for it in proxies if it["offset"] != a] + [{"file": rel(dest), "offset": a}]
            have.append((a, b))
        s["proxies"] = sorted(proxies, key=lambda x: x["offset"])
    p.write_text(json.dumps(raw, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"✓ 素材備妥，已寫回 {p.name}。下一步：python shorts.py focus {rel(p)}")


def cmd_focus(edit):
    import cv2
    import numpy as np
    sys.path.insert(0, str(HERE)); import render
    p, raw, cfg = load(edit)
    render.CFG.update(cfg)
    for c_raw, c in zip(raw["clips"], cfg["clips"]):
        file, local = render.resolve(cfg, c["src"], c["in"], c["out"])
        cap = cv2.VideoCapture(file); fps = cap.get(5) or 30
        xs, ys = [], []
        for k in np.linspace(0.1, 0.9, 5):
            cap.set(1, int((local + k * (c["out"] - c["in"])) * fps)); ok, im = cap.read()
            if ok:
                f = face_at(im)
                if f:
                    xs.append(f[0]); ys.append(f[1])
        if xs:
            c_raw["focus"] = [round(float(np.median(xs)), 3), round(float(min(np.median(ys) + 0.04, 0.5)), 3)]
        print(f"{c['in']:7.2f}  focus={c_raw.get('focus', '（沒偵測到，沿用素材預設）')}")
    p.write_text(json.dumps(raw, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"✓ 已寫回 {p.name}")


# ---------------------------------------------------------------- render wrappers

def run_render(edit, *args):
    r = subprocess.run([sys.executable, str(HERE / "render.py"), str(edit), *args])
    if r.returncode != 0:
        raise SystemExit(r.returncode)


def final_path(cfg):
    return Path(cfg["out_dir"]) / f"{cfg.get('out_name', cfg['id'])}.mp4"


def cmd_verify(edit):
    sys.path.insert(0, str(HERE)); import render
    from opencc import OpenCC
    cc = OpenCC("s2twp")
    p, raw, cfg = load(edit)
    render.CFG.update(cfg)
    clips, _ = render.build_timeline(cfg)
    f = final_path(cfg)
    a = pcm16k(f)
    print("成片秒 | 字幕 || 實際聽到")
    for c in clips:
        r, _ = transcribe(a[int(c["f0"] / FPS * 16000):int((c["f0"] + c["nf"]) / FPS * 16000)])
        cap = render.plain(" / ".join(x[2] for x in c.get("caps", []))).replace("\n", "")
        print(f"{c['f0'] / FPS:5.1f} | {cap}  ||  {cc.convert(r.text)}")
    print("\n開頭／結尾少字 → 該段 in 提前 0.1–0.2 或 out 延後；尾巴多吃到下一句 → out 提前。改完重新 render。")
    lufs = sh(["ffmpeg", "-i", str(f), "-af", "ebur128", "-f", "null", "-"], check=False).stderr
    m = re.findall(r"I:\s+(-?[\d.]+) LUFS", lufs)
    size = f.stat().st_size / 1e6
    print(f"響度 {m[-1] if m else '?'} LUFS（-12~-14 OK）｜檔案 {size:.1f} MB")


def cmd_sheet(edit):
    p, raw, cfg = load(edit)
    f = final_path(cfg)
    dest = Path(cfg["out_dir"]) / "_work" / cfg["id"] / "sheet.jpg"
    dest.parent.mkdir(parents=True, exist_ok=True)
    sh(["ffmpeg", "-v", "error", "-y", "-i", str(f), "-vf", "fps=1/2.5,scale=216:384,tile=8x4", "-frames:v", "1", str(dest)])
    print(dest)


# ---------------------------------------------------------------- Go 後台

def go(method, path, body=None, raw: Path | None = None, content_type="application/json"):
    key = os.environ.get("GO_API_KEY", "").strip()
    if not key:
        raise SystemExit("還沒有金鑰。請組織管理者到 Go 的「組織 AI 設定」提供共用製作金鑰，再執行：export GO_API_KEY=金鑰。用簡易版的組織請直接到「剪短影音」頁上傳")
    headers = {"x-api-key": key, "Content-Type": content_type, "User-Agent": "brand-shorts/1"}
    assignee = os.environ.get("GO_ASSIGNEE_ID", "").strip()
    if assignee:
        headers["x-assignee-id"] = assignee
    fh = None
    if raw is not None:
        fh = raw.open("rb")
        data = fh
        headers["Content-Length"] = str(raw.stat().st_size)
    else:
        data = json.dumps(body, ensure_ascii=False).encode() if body is not None else None
    try:
        with urllib.request.urlopen(urllib.request.Request(GO_URL + path, data=data, method=method, headers=headers), timeout=900) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read()).get("error")
        except Exception:
            msg = None
        raise SystemExit(f"Go 沒有收下（{e.code}）：{msg or '請稍後再試'}")
    except urllib.error.URLError as e:
        raise SystemExit(f"連不上 Go：{e.reason}")
    finally:
        if fh:
            fh.close()


def cmd_brand(slug):
    r = go("GET", "/api/video-outputs/style?brand=" + urllib.parse.quote(slug))
    BRAND.mkdir(exist_ok=True)
    style = {"brand": r["brand"]["slug"], "name": r["brand"]["name"], **r["style"], "logo": None}
    if style.get("showLogo") and r.get("logoUrl"):
        from PIL import Image
        dest = BRAND / f"{style['brand']}-logo.png"
        try:
            req = urllib.request.Request(r["logoUrl"], headers={"User-Agent": "brand-shorts/1"})
            with urllib.request.urlopen(req, timeout=60) as res:
                Image.open(res).convert("RGBA").save(dest)
            style["logo"] = dest.name
        except Exception as e:
            print(f"標誌下載不了（{e}），這次先不放標誌")
    (BRAND / "style.json").write_text(json.dumps(style, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"✓ {style['name']}：標誌 {'有' if style['logo'] else '沒有'}｜系列標題 {style['seriesTitle'] or '沒有'}｜"
          f"片尾 {' / '.join(style['endLines']) or '沒有'}｜顏色 {style['mainColor']} {style['accentColor']}")
    print("要改樣式，到 Go 後台「剪短影音」的「剪片樣式」。改完再跑一次這個指令。")


def cmd_submit(edit):
    p, raw, cfg = load(edit)
    f = final_path(cfg)
    if not f.exists():
        raise SystemExit("還沒有成片，請先跑 render")
    brand = cfg.get("brand")
    if not brand:
        raise SystemExit("不知道要傳到哪個品牌。先跑 python shorts.py brand <品牌代號>，或在 edit JSON 加上 brand")
    up = f
    if f.stat().st_size > MAX_UPLOAD:
        up = Path(cfg["out_dir"]) / "_work" / cfg["id"] / "upload.mp4"
        dur = probe(f)[2]
        kbps = int(MAX_UPLOAD * 0.9 * 8 / dur / 1000) - 160
        print("檔案超過 95MB，先壓一份上傳用的", flush=True)
        sh(["ffmpeg", "-y", "-v", "error", "-i", str(f), "-c:v", "libx264", "-b:v", f"{kbps}k", "-maxrate", f"{kbps}k",
            "-bufsize", f"{kbps * 2}k", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", str(up)])
    # 剪輯紀錄只留剪點和字幕，不帶電腦裡的檔案路徑
    log = {"id": cfg["id"], "clips": [{k: c[k] for k in ("in", "out", "caps") if k in c} for c in raw["clips"]]}
    info = {"title": raw.get("title") or cfg["speaker"], "caption": raw.get("caption", ""), "hashtags": raw.get("hashtags", ""),
            "crewName": cfg["speaker"], "editLog": log}
    out_id = raw.get("go_output_id")
    if out_id:
        go("PUT", f"/api/video-outputs/{out_id}", info)
    else:
        out_id = go("POST", "/api/video-outputs", {"brand": brand, **info})["id"]
        raw["go_output_id"] = out_id  # 之後改版傳到同一支，不會多出一支
        p.write_text(json.dumps(raw, ensure_ascii=False, indent=1), encoding="utf-8")
    cover = f.with_name(f.stem + "_cover.jpg")
    if cover.exists():
        go("PUT", f"/api/video-outputs/{out_id}/cover", raw=cover, content_type="image/jpeg")
    print(f"上傳 {up.name}（{up.stat().st_size / 1e6:.1f} MB）…", flush=True)
    go("PUT", f"/api/video-outputs/{out_id}/video", raw=up, content_type="video/mp4")
    print(f"✓ 已送待審，到 {GO_URL} 的「剪好的成品」看。\n核准前不會公開，也不會發到社群。")


def main(argv):
    if len(argv) < 2 or argv[1] in ("-h", "--help", "help"):
        print(__doc__); return
    use_certs()
    cmd, a = argv[1], argv[2:]
    if cmd == "doctor": cmd_doctor()
    elif cmd == "brand": cmd_brand(a[0])
    elif cmd == "submit": cmd_submit(a[0])
    elif cmd == "asr": cmd_asr(a[0], a[1])
    elif cmd == "words": cmd_words(*a[:3])
    elif cmd == "faces": cmd_faces(a[0])
    elif cmd == "new": cmd_new(a[0], a[1], a[2])
    elif cmd == "prep": cmd_prep(a[0])
    elif cmd == "focus": cmd_focus(a[0])
    elif cmd == "timeline": run_render(a[0], "--timeline")
    elif cmd == "still": run_render(a[0], "--still", *a[1:])
    elif cmd == "render": run_render(a[0], *a[1:])
    elif cmd == "verify": cmd_verify(a[0])
    elif cmd == "sheet": cmd_sheet(a[0])
    else:
        print("不認得的指令：", cmd); print(__doc__)


if __name__ == "__main__":
    main(sys.argv)
