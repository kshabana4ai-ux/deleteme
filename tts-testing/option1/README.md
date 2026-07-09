# Option 1 — Local Piper TTS (Arabic)

Self-contained copy of the TTS WebRTC tester with a working `/api/tts/local` endpoint backed by
[Piper](https://github.com/rhasspy/piper). See `../OPTION1.md` for the full design rationale.

This has already been set up once on this machine (see below) — `server.js` auto-detects the
venv binary, so `npm start` just works. Steps are documented here for a fresh checkout or a
different machine.

## One-time setup

1. **Install `piper`** via pip in a project-local venv (recommended):
   ```bash
   python3 -m venv .venv
   .venv/bin/pip install piper-tts
   ```
   `server.js` looks for `.venv/bin/piper` first and falls back to a bare `piper` on `PATH`
   (override with the `PIPER_BIN` env var if you install it elsewhere).

   > **Note:** the official GitHub release tarballs (`piper_macos_aarch64.tar.gz` and
   > `piper_macos_x64.tar.gz`, tag `2023.11.14-2`) are broken on macOS — both are missing
   > `libespeak-ng.1.dylib` and `libpiper_phonemize.1.dylib` (only empty debug-symbol dirs ship
   > in the archive), so the binary fails to even print `--help`. The pip route uses proper
   > self-contained wheels and works out of the box; this was verified on this machine
   > (macOS arm64). It's also cross-platform, so the same `pip install piper-tts` step should
   > work unmodified on a Linux x86 server.

2. **Download an Arabic voice checkpoint** into `models/piper/`:
   ```bash
   curl -L -o models/piper/ar-JO-kareem-medium.onnx \
     https://huggingface.co/rhasspy/piper-voices/resolve/main/ar/ar_JO/kareem/medium/ar_JO-kareem-medium.onnx
   curl -L -o models/piper/ar-JO-kareem-medium.onnx.json \
     https://huggingface.co/rhasspy/piper-voices/resolve/main/ar/ar_JO/kareem/medium/ar_JO-kareem-medium.onnx.json
   ```
   Any `<name>.onnx` + `<name>.onnx.json` pair dropped here is auto-detected and shows up in the
   "Local (Piper)" voice dropdown — this is also where a fine-tuned checkpoint from the 100h
   domain corpus goes later (see `../OPTION1.md` Phase 4).

3. **Confirm `ffmpeg` is installed** (used to transcode Piper's raw PCM to MP3):
   ```bash
   ffmpeg -version
   ```

## Run

```bash
npm install
npm start
```

Open `http://localhost:3000`, select the **Local (Piper)** tab, pick the voice model, enter
Arabic text, and click **Generate & Stream**. The Event Log reports time-to-first-audio and the
Sender/Receiver waveforms confirm audio actually crossed the WebRTC loopback.

If no `.onnx` files are found in `models/piper/`, the endpoint returns a 400 and the badge in the
header shows `Local: no key` (reusing the same badge styling as the other providers, even though
no API key is actually needed — it just means "not configured").

## Verified on this machine

- `ar-JO-kareem-medium` (63 MB `.onnx` + config) downloaded into `models/piper/`.
- `echo "مرحبا…" | .venv/bin/piper --model … --output-raw` → valid raw PCM, RTF ~1/3960 (CPU only).
- `GET /api/tts/local?text=...&model=ar-JO-kareem-medium` → `200`, valid MP3 (ffprobe-confirmed,
  22.05 kHz mono, ~3.9s for the test sentence), full response in ~1s including cold model load.
- `.venv/` and `models/` are gitignored — not committed, re-run the steps above on a fresh clone.
