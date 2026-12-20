"""Record every line Pip says with Kokoro TTS and write MP3s to pips-tree/voice/.

Usage: python build_voice.py MODEL.onnx VOICES.bin

Reads pips-tree/voice-lines.json (exported from the page with window.__lines()),
records any line that has no MP3 yet, adds the /s/ hiss and /m/ hum sounds,
removes MP3s that are no longer used, and writes voice/index.json (text -> file).
"""
import json
import os
import subprocess
import sys

import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "voice")
TMP = "/tmp/pip_line.wav"
TRIM = ("silenceremove=start_periods=1:start_threshold=-45dB,areverse,"
        "silenceremove=start_periods=1:start_threshold=-45dB,areverse,apad=pad_dur=0.06")


def encode(wav, mp3, trim=True):
    cmd = ["ffmpeg", "-y", "-loglevel", "error", "-i", wav]
    if trim:
        cmd += ["-af", TRIM]
    cmd += ["-ac", "1", "-ar", "24000", "-b:a", "48k", mp3]
    subprocess.run(cmd, check=True)


def envelope(n, sr, attack=0.09, release=0.18):
    env = np.ones(n)
    a, r = int(sr * attack), int(sr * release)
    env[:a] = np.linspace(0, 1, a)
    env[-r:] = np.linspace(1, 0, r)
    return env


def hiss(sr=24000, dur=0.8):
    n = int(sr * dur)
    x = np.random.default_rng(7).standard_normal(n)
    spec = np.fft.rfft(x)
    freqs = np.fft.rfftfreq(n, 1 / sr)
    spec[(freqs < 3800) | (freqs > 10500)] = 0
    spec *= 1 + 1.5 * np.exp(-((freqs - 6800) / 1500) ** 2)
    y = np.fft.irfft(spec, n) * envelope(n, sr)
    return 0.45 * y / np.abs(y).max()


def hum(sr=24000, dur=0.8):
    t = np.arange(int(sr * dur)) / sr
    y = (np.sin(2 * np.pi * 125 * t) + 0.4 * np.sin(2 * np.pi * 250 * t)
         + 0.15 * np.sin(2 * np.pi * 375 * t)) * envelope(len(t), sr)
    return 0.4 * y / np.abs(y).max()


def main():
    spec = json.load(open(os.path.join(ROOT, "voice-lines.json")))
    os.makedirs(OUT, exist_ok=True)
    kokoro = Kokoro(sys.argv[1], sys.argv[2])
    index = {}
    made = 0
    for item in spec["lines"]:
        path = os.path.join(OUT, item["file"])
        if not os.path.exists(path):
            samples, sr = kokoro.create(item["text"], voice=spec["voice"],
                                        speed=spec["speed"], lang="en-us")
            sf.write(TMP, samples, sr)
            encode(TMP, path)
            made += 1
        index[item["text"]] = item["file"]

    for name, wave in (("ph-s.mp3", hiss()), ("ph-m.mp3", hum())):
        sf.write(TMP, wave, 24000)
        encode(TMP, os.path.join(OUT, name), trim=False)
    index["/s/"] = "ph-s.mp3"
    index["/m/"] = "ph-m.mp3"

    keep = set(index.values()) | {"index.json"}
    for f in os.listdir(OUT):
        if f not in keep:
            os.remove(os.path.join(OUT, f))

    with open(os.path.join(OUT, "index.json"), "w") as fh:
        json.dump(index, fh, indent=1, ensure_ascii=False, sort_keys=True)
    print(f"Recorded {made} new lines; {len(index)} clips in total.")


if __name__ == "__main__":
    main()
