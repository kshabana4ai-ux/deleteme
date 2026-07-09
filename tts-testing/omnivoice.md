# OmniVoice Integration — State Summary

**Date:** 2026-07-08
**Status:** Implemented and verified end-to-end (Node → FastAPI → GPU model → audible WAV).

---

## What Was Added ("Option 4" from `TTS_CHOICES.md`)

Integrated `d:\TTS-Project\Lahgtna-OmniVoice` (a fork of k2-fsa/OmniVoice, checkpoint
`oddadmix/lahgtna-omnivoice-v2`) as a fourth TTS source in the WebRTC stream tester,
alongside Browser / OpenAI / ElevenLabs.

### 1. `Lahgtna-OmniVoice/omnivoice_api_server.py` *(new file)*

A minimal FastAPI microservice that loads the OmniVoice model **once** at startup
(GPU, fp16) and serves it over HTTP — avoids the multi-second model-load cost that
would occur if each request spawned its own Python process.

- `POST /generate` — body: `{ text, dialect?, instruct?, speed?, num_step? }` → returns raw WAV bytes (`audio/wav`)
  - `dialect` maps to the model's `language` param (e.g. `"egyptian lahgtna"`)
  - `instruct` maps to voice-design attributes (e.g. `"female, low pitch"`)
- `GET /health` — `{ status, sampling_rate }`

Run it:
```bash
cd D:\TTS-Project\Lahgtna-OmniVoice
.\.venv\Scripts\python.exe omnivoice_api_server.py --model oddadmix/lahgtna-omnivoice-v2 --device cuda --port 8500
```

### 2. `tts-testing/server.js` *(edited)*

- `OMNIVOICE_URL` env var (default `http://127.0.0.1:8500`)
- `GET /api/tts/omnivoice` — proxies to the FastAPI server's `/generate`, streams WAV back to the browser
- `GET /api/tts/omnivoice/health` — proxies `/health` for the UI status badge
- `/api/config` now also returns `omnivoiceDialects` (the 13 Lahgtna dialects)

### 3. `tts-testing/public/index.html` *(edited)*

- New **"OmniVoice"** tab in the TTS Source selector
- Panel fields: dialect dropdown (13 Lahgtna dialects), optional `instruct` text field, speed slider, diffusion-steps slider
- Header status badge: `OmniVoice: ✓` / `offline`, populated via `/api/tts/omnivoice/health`
- Skips the HEAD-probe pre-flight (used by OpenAI/ElevenLabs) for this provider only — OmniVoice generation is expensive and not truly streamed, so a HEAD probe would silently trigger a full duplicate GPU inference

### 4. `tts-testing/.env.example` *(edited)*

Documented `OMNIVOICE_URL` and the run command for the inference server.

### 5. `tts-testing/TTS_CHOICES.md` *(edited earlier)*

Added Option 4 (Lahgtna-OmniVoice) to the decision matrix and comparison writeup —
best Arabic-dialect fit (13 dialects, zero-shot voice cloning) but GPU-only, no
native chunked streaming API, heavier dependency footprint than Piper.

---

## Verified Working (this session)

1. Installed missing `tts-testing` Node deps (`npm install` — `node_modules` wasn't present).
2. Confirmed Python deps already present in the OmniVoice venv: `fastapi 0.135.2`, `uvicorn 0.42.0`, `soundfile 0.13.1`.
3. Started `omnivoice_api_server.py` on port 8500 (GPU) — model loaded in ~4s (weights already cached locally), `/health` responded `{"status":"ok","sampling_rate":24000}`.
4. Started `node server.js` on port 3000 — `/api/config` returned the dialect list correctly.
5. Full pipeline test: `GET /api/tts/omnivoice?text=<Arabic text>&dialect=egyptian%20lahgtna&num_step=16`
   → HTTP 200, 111,884 bytes, ~10.8s response time.
6. Verified the returned WAV with `soundfile`: 24kHz, 2.33s duration, non-silent (`max_abs≈0.5`) — genuine audio, not a stub/silence.
7. Cleaned up the temporary test `.wav` and empty log file.

---

## ⚠️ Known Caveat — Two GPU Model Copies

You separately launched the Gradio demo earlier in this session:
```
omnivoice-demo.exe --model oddadmix/lahgtna-omnivoice-v2 --device cuda --ip 127.0.0.1 --port 7860 --no-asr
```
That demo **may still be running** alongside the new FastAPI server (port 8500) —
both load the same model onto the GPU independently. Running both simultaneously
can exhaust VRAM depending on GPU size. Recommend stopping the Gradio demo (port
7860) if you're driving tests through `tts-testing` (port 3000 → 8500), since the
FastAPI server supersedes it for this pipeline.

Check what's running:
```powershell
Get-Process python* | Select-Object Id, StartTime, Path
```
Or check port 7860:
```powershell
Get-NetTCPConnection -LocalPort 7860 -ErrorAction SilentlyContinue
```

---

## How To Test (manual, via browser)

**Prerequisite:** both servers must be running:
- `omnivoice_api_server.py` on port 8500 (GPU inference)
- `node server.js` (in `tts-testing/`) on port 3000

1. Open **http://localhost:3000** in a browser.
2. Confirm the header badge reads **`OmniVoice: ✓`** (not `offline`). If it says
   offline, the FastAPI server (port 8500) isn't reachable — check it's running and
   `OMNIVOICE_URL` (if set) points to the right host/port.
3. Click the **OmniVoice** tab in the left panel (TTS Source).
4. Pick a **Dialect** (e.g. "Egyptian", "Saudi") — or leave "None / Auto".
5. Optionally set an **Instruct** string, e.g. `female, low pitch`.
6. Enter Arabic (or any) text in the **Input Text** box.
7. Click **▶ Generate & Stream**.
   - Expect a noticeably longer wait than OpenAI/ElevenLabs (diffusion generation,
     several seconds depending on `num_step`) before audio starts.
   - Audio should route through the WebRTC loopback (pc1 → pc2) exactly like the
     other providers, visualized in the waveform panels on the right.
8. Check the **Log** panel at the bottom for `Streaming TTS from omnivoice…` and
   any error messages if generation fails.
9. Lower **Steps** (e.g. 16 instead of 32) for faster iteration while testing;
   raise it back for a real quality check.

### Quick CLI test (bypassing the browser)

```bash
curl -s -o out.wav "http://localhost:3000/api/tts/omnivoice?text=مرحبا&dialect=egyptian%20lahgtna&num_step=16"
```
Then play `out.wav` or inspect it with `soundfile`/`ffprobe`.

---

## Next Steps / Open Questions

- Decide whether to keep the Gradio demo (7860) running alongside the API server,
  or standardize on the FastAPI server as the single local entry point.
- No true streaming yet — OmniVoice returns a complete WAV per request (unlike
  Piper's stdout PCM streaming design in `TTS_CHOICES.md`). If TTFA (time-to-first-audio)
  matters for the production WebRTC use case, this is the main gap vs. Option 1 (Piper).
- Consider adding a small integration note to `CLAUDE.md` once this path is settled.
