"""Synthesized cute sound effects + light BGM (no external assets needed).

Every function returns a float32 mono numpy array at SR. `build_library(dir)` writes them all as WAV.
"""
from __future__ import annotations

import numpy as np
import wave
from pathlib import Path

SR = 48000
rng = np.random.default_rng(7)


def _t(d):
    return np.arange(int(SR * d)) / SR


def _env(n, a=0.005, r=None, curve=6.0):
    """Attack + exponential decay envelope."""
    t = np.arange(n) / SR
    att = np.clip(t / max(a, 1e-4), 0, 1)
    dur = n / SR
    dec = np.exp(-curve * t / dur) if r is None else np.exp(-t / r)
    return att * dec


def _norm(x, peak=0.9):
    m = np.max(np.abs(x)) or 1.0
    return (x / m * peak).astype(np.float32)


def _sweep(f0, f1, d, shape="sine", log=True):
    n = int(SR * d)
    if log:
        f = f0 * (f1 / f0) ** (np.arange(n) / n)
    else:
        f = np.linspace(f0, f1, n)
    ph = 2 * np.pi * np.cumsum(f) / SR
    if shape == "square":
        return np.sign(np.sin(ph)) * 0.6
    if shape == "tri":
        return 2 / np.pi * np.arcsin(np.sin(ph))
    return np.sin(ph)


def _lp(x, cutoff):
    """One-pole low-pass."""
    a = np.exp(-2 * np.pi * cutoff / SR)
    y = np.empty_like(x)
    acc = 0.0
    for i in range(len(x)):
        acc = (1 - a) * x[i] + a * acc
        y[i] = acc
    return y


def _bp_noise(d, lo, hi):
    n = int(SR * d)
    spec = np.fft.rfft(rng.standard_normal(n))
    f = np.fft.rfftfreq(n, 1 / SR)
    spec[(f < lo) | (f > hi)] = 0
    return np.fft.irfft(spec, n)


# ---------------------------------------------------------------- effects

def pop():
    x = _sweep(900, 1500, 0.07) * _env(int(SR * 0.07), 0.002, curve=8)
    return _norm(x, 0.7)


def tick():
    x = _sweep(2400, 1800, 0.035) * _env(int(SR * 0.035), 0.001, curve=10)
    return _norm(x, 0.5)


def whoosh():
    d = 0.38
    n = int(SR * d)
    noise = _bp_noise(d, 300, 6000)
    t = np.arange(n) / n
    amp = np.sin(np.pi * t) ** 2
    return _norm(noise * amp, 0.6)


def boing():
    d = 0.55
    n = int(SR * d)
    t = np.arange(n) / SR
    f = 180 + 120 * np.sin(2 * np.pi * 11 * t) * np.exp(-5 * t) + 140 * np.exp(-6 * t)
    ph = 2 * np.pi * np.cumsum(f) / SR
    x = (np.sin(ph) + 0.3 * np.sin(2 * ph)) * _env(n, 0.003, curve=4)
    return _norm(x, 0.85)


def slide_down():
    """Cartoon slide whistle down (oops)."""
    d = 0.6
    n = int(SR * d)
    x = _sweep(1400, 350, d) * (1 + 0.15 * np.sin(2 * np.pi * 7 * np.arange(n) / SR))
    return _norm(x * _env(n, 0.01, curve=2.5), 0.6)


def crash():
    """Clanky metal break (washing machine)."""
    d = 0.7
    n = int(SR * d)
    t = np.arange(n) / SR
    x = _bp_noise(d, 800, 9000) * np.exp(-7 * t)
    for f in (523, 811, 1187, 1663, 2390):
        x += 0.35 * np.sin(2 * np.pi * f * t + rng.random() * 6) * np.exp(-9 * t)
    thud = np.sin(2 * np.pi * 70 * t) * np.exp(-14 * t) * 1.5
    return _norm(x + thud, 0.9)


def zap():
    """Electric short-circuit."""
    d = 0.6
    n = int(SR * d)
    t = np.arange(n) / SR
    buzz = np.sign(np.sin(2 * np.pi * 120 * t)) * 0.5 + _bp_noise(d, 2000, 9000) * 0.8
    gate = (rng.random(n // 480 + 1) > 0.35).repeat(480)[:n]
    x = buzz * gate * np.exp(-3.5 * t)
    x += _sweep(3000, 200, d) * 0.4 * np.exp(-5 * t)
    return _norm(x, 0.8)


def dun_dun():
    """Dramatic 'dun dun DUNNN' (low brass-ish)."""
    out = np.zeros(int(SR * 1.5))
    for i, (f, st, d) in enumerate(((146.8, 0.0, 0.22), (138.6, 0.3, 0.22), (130.8, 0.6, 0.85))):
        n = int(SR * d)
        t = np.arange(n) / SR
        tone = sum(np.sin(2 * np.pi * f * k * t) / k ** 1.2 for k in range(1, 8))
        env = np.clip(t / 0.02, 0, 1) * np.exp(-1.5 * t / d)
        s = int(SR * st)
        out[s:s + n] += tone * env
    return _norm(out, 0.85)


def coin():
    """Cha-ching / coin."""
    a = np.sin(2 * np.pi * 988 * _t(0.08)) * _env(int(SR * 0.08), 0.001, curve=3)
    b_n = int(SR * 0.45)
    tb = np.arange(b_n) / SR
    b = (np.sin(2 * np.pi * 1319 * tb) + 0.4 * np.sin(2 * np.pi * 2638 * tb)) * np.exp(-6 * tb)
    x = np.concatenate([a, b])
    return _norm(x, 0.7)


def cash_register():
    bell = coin()
    rattle = _bp_noise(0.18, 1500, 7000) * np.exp(-18 * _t(0.18))
    x = np.concatenate([rattle * 0.6, np.zeros(int(SR * 0.02)), bell])
    return _norm(x, 0.8)


def ding():
    t = _t(1.0)
    x = (np.sin(2 * np.pi * 1568 * t) + 0.5 * np.sin(2 * np.pi * 3136 * t) + 0.2 * np.sin(2 * np.pi * 4704 * t)) * np.exp(-4 * t)
    return _norm(x, 0.6)


def sparkle():
    out = np.zeros(int(SR * 0.9))
    notes = [2093, 2637, 3136, 4186, 3520]
    for i, f in enumerate(notes):
        t = _t(0.35)
        s = int(SR * 0.07 * i)
        out[s:s + len(t)] += np.sin(2 * np.pi * f * t) * np.exp(-10 * t)
    return _norm(out, 0.5)


def record_scratch():
    d = 0.45
    n = int(SR * d)
    t = np.arange(n) / SR
    f = 600 + 500 * np.sin(2 * np.pi * 4.5 * t)
    ph = 2 * np.pi * np.cumsum(f) / SR
    x = (np.sin(ph) * 0.4 + _bp_noise(d, 500, 4000)) * np.exp(-3 * t)
    return _norm(x, 0.7)


def bugle():
    """Short military bugle call (salute)."""
    seq = [(392, 0.12), (523, 0.12), (659, 0.12), (784, 0.42), (659, 0.14), (784, 0.6)]
    parts = []
    for f, d in seq:
        t = _t(d)
        tone = sum(np.sin(2 * np.pi * f * k * t) * (0.7 ** k) for k in range(1, 7))
        env = np.clip(t / 0.015, 0, 1) * np.clip((d - t) / 0.03, 0, 1)
        parts.append(tone * env)
        parts.append(np.zeros(int(SR * 0.015)))
    return _norm(np.concatenate(parts), 0.7)


def huh():
    """Rising 'huh?' tone (question)."""
    d = 0.35
    x = (_sweep(300, 620, d, "tri")) * _env(int(SR * d), 0.01, curve=2)
    return _norm(x, 0.6)


def wah_wah():
    """Sad trombone, short."""
    out = []
    for f, d in ((311, 0.3), (293, 0.3), (277, 0.3), (262, 0.8)):
        t = _t(d)
        vib = 1 + (0.012 * np.sin(2 * np.pi * 6 * t) if d > 0.5 else 0)
        ph = 2 * np.pi * np.cumsum(f * vib * np.ones_like(t)) / SR
        tone = sum(np.sin(k * ph) / k for k in range(1, 6))
        out.append(tone * np.clip(t / 0.02, 0, 1) * np.clip((d - t) / 0.06, 0, 1))
    return _norm(np.concatenate(out), 0.6)


def camera():
    x = np.concatenate([_bp_noise(0.03, 2000, 8000) * np.exp(-60 * _t(0.03)), np.zeros(int(SR * 0.05)),
                        _bp_noise(0.05, 1000, 6000) * np.exp(-40 * _t(0.05))])
    return _norm(x, 0.6)


SFX = {
    "pop": pop, "tick": tick, "whoosh": whoosh, "boing": boing, "slide_down": slide_down,
    "crash": crash, "zap": zap, "dun_dun": dun_dun, "coin": coin, "cash": cash_register,
    "ding": ding, "sparkle": sparkle, "scratch": record_scratch, "bugle": bugle, "huh": huh,
    "wah_wah": wah_wah, "camera": camera,
}


# ---------------------------------------------------------------- BGM

def _pluck(f, d, bright=1.0):
    t = _t(d)
    x = np.zeros_like(t)
    for k in range(1, 9):
        x += np.sin(2 * np.pi * f * k * t) * (bright * 0.55) ** (k - 1) * np.exp(-t * (3 + k * 1.6))
    return x * np.clip(t / 0.004, 0, 1)


def _place(out, st, s):
    if 0 <= st < len(out):
        m = min(len(s), len(out) - st)
        out[st:st + m] += s[:m]


def bgm(duration: float, bpm: int = 112) -> np.ndarray:
    """Light, bouncy ukulele-ish loop. I–V–vi–IV in C."""
    beat = 60 / bpm
    n = int(SR * (duration + 1))
    out = np.zeros(n)
    chords = [(261.6, 329.6, 392.0), (196.0, 246.9, 293.7), (220.0, 261.6, 329.6), (174.6, 220.0, 261.6)]
    bass = [130.8, 98.0, 110.0, 87.3]
    pattern = [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5]  # eighths
    bar = 0
    t0 = 0.0
    while t0 < duration + 0.5:
        ch = chords[bar % 4]
        for j, p in enumerate(pattern):
            st = int(SR * (t0 + p * beat))
            if st >= n:
                break
            note = ch[j % 3] * (2 if j in (3, 7) else 1)
            s = _pluck(note, beat * 0.9, 0.9 if j % 2 == 0 else 0.6) * (0.55 if j % 2 else 0.8)
            _place(out, st, s)
            # shaker on off-beats
            if j % 2 == 1:
                sh = _bp_noise(0.05, 6000, 12000) * np.exp(-60 * _t(0.05)) * 0.25
                _place(out, st, sh)
        for b in (0, 2):
            st = int(SR * (t0 + b * beat))
            s = _pluck(bass[bar % 4], beat * 1.8, 0.4) * 0.9
            _place(out, st, s)
            k = np.sin(2 * np.pi * (55 + 60 * np.exp(-30 * _t(0.18))) * _t(0.18)) * np.exp(-14 * _t(0.18)) * 0.8
            _place(out, st, k)
        bar += 1
        t0 += 4 * beat
    out = out[: int(SR * duration)]
    fade = int(SR * 0.6)
    out[-fade:] *= np.linspace(1, 0, fade)
    return _norm(out, 0.8)


def write_wav(path: Path, x: np.ndarray) -> None:
    x = np.clip(x, -1, 1)
    st = np.stack([x, x], axis=1)
    pcm = (st * 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


def build_library(out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    for name, fn in SFX.items():
        write_wav(out_dir / f"{name}.wav", fn())


if __name__ == "__main__":
    import sys
    build_library(Path(sys.argv[1] if len(sys.argv) > 1 else "sfx"))
    print("ok")
