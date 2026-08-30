#!/usr/bin/env python3
"""Write a mono 16-bit sine WAV (ffmpeg fallback for Pulse Tuner)."""
import math
import struct
import sys
import wave


def main() -> int:
    if len(sys.argv) < 4:
        return 2
    path = sys.argv[1]
    hz = float(sys.argv[2])
    duration = float(sys.argv[3])
    if hz <= 0 or duration <= 0:
        return 2
    sample_rate = 44100
    n = max(1, int(sample_rate * duration))
    fade = min(int(sample_rate * 0.02), n // 8)
    amp = int(0.32 * 32767)
    with wave.open(path, "w") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(sample_rate)
        frames = bytearray()
        two_pi = 2.0 * math.pi * hz / sample_rate
        for i in range(n):
            env = 1.0
            if fade and i < fade:
                env = i / fade
            elif fade and i > n - fade:
                env = max(0.0, (n - i) / fade)
            sample = int(amp * env * math.sin(two_pi * i))
            frames += struct.pack("<h", sample)
        wav.writeframes(frames)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
