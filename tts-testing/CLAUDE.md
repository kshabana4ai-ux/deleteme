# TTS WebRTC Stream Tester — Project Context

## What This Is

A local browser-based testing harness for **streaming text-to-speech audio over a WebRTC pipeline**.
The goal is to validate the full audio streaming path — from TTS inference output to in-browser playback — before integrating a local TTS model into a production WebRTC application (e.g. a voice agent, live call, or real-time assistant).

---

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────────┐
│  Browser (http://localhost:3000)                                 │
│                                                                  │
│  [Text Input]                                                    │
│       │                                                          │
│       ▼                                                          │
│  TTS Source (one of three modes):                                │
│    A. Browser Web Speech API  ──────────────────────────────┐   │
│    B. HTTP stream from server (OpenAI / ElevenLabs proxy)   │   │
│    C. [future] Local model stream via server endpoint       │   │
│                                                             │   │
│       │  (B/C path)                                         │   │
│       ▼                                                     │   │
│  <audio> element  (streaming MP3 via HTTP chunked response) │   │
│       │                                                     │   │
│       ▼                                                     │   │
│  AudioContext.createMediaElementSource()                    │   │
│       │                                                     │   │
│       ├──► AnalyserNode (waveform visualization, sender)    │   │
│       │                                                     │   │
│       └──► MediaStreamDestination                           │   │
│                   │                                         │   │
│                   ▼                                         │   │
│           RTCPeerConnection pc1  (Sender)                   │   │
│                   │  [local loopback signaling via JS]      │   │
│                   ▼                                         │   │
│           RTCPeerConnection pc2  (Receiver)                 │   │
│                   │                                         │   │
│                   ▼                                         │   │
│  AudioContext.createMediaStreamSource()                     │   │
│       │                                                     │   │
│       ├──► AnalyserNode (waveform visualization, receiver)  │   │
│       │                                                     │   │
│       └──► Speaker output  ◄────────────────────────────────┘   │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────┐
│  Node.js Server (Express)  :3000         │
│                                          │
│  GET /api/config          → feature flags│
│  GET /api/tts/openai      → streams MP3  │
│  GET /api/tts/elevenlabs  → streams MP3  │
│  GET /api/tts/local  [TODO]              │
│                                          │
│  Static: public/index.html               │
└──────────────────────────────────────────┘
```

---

## Key Design Decisions

### Why WebRTC loopback (pc1 → pc2 in the same browser)?
Real production use sends TTS audio over a WebRTC call to a remote participant. The loopback simulates that path locally — same codecs, same packetization, same jitter buffer — so any quality or latency issue found here will also appear in production.

### Why stream via `<audio>` element + `createMediaElementSource`?
The browser's `<audio>` element handles chunked MP3 streaming natively (via MSE internally). Tapping it with `createMediaElementSource()` gives us a Web Audio graph node without needing to manually decode audio chunks. This is the correct path for HTTP-streamed TTS audio.

### Why HTTP chunked transfer for TTS?
- Server sets `Transfer-Encoding: chunked` and pipes the TTS API response directly.
- The browser `<audio>` element starts playing as soon as it has enough buffered audio — true streaming, not waiting for the full file.
- For a local model, the same pattern applies: generate audio chunks and write them to `res` as they're ready.

### WebRTC signaling
Using in-process JavaScript function calls (not a signaling server) because both peers live in the same browser tab. The SDP offer/answer is exchanged directly between `pc1` and `pc2` objects. ICE candidates are exchanged the same way.

---

## Files

| File | Purpose |
|---|---|
| `server.js` | Express server; TTS proxy endpoints; serves `public/` |
| `public/index.html` | Entire frontend — UI, WebAudio, WebRTC, visualization |
| `.env` | `OPENAI_API_KEY`, `ELEVENLABS_API_KEY` (gitignored) |
| `.env.example` | Template for the above |
| `package.json` | `express`, `dotenv` only — intentionally minimal |

---

## Extending for a Local TTS Model

The next step is replacing the OpenAI/ElevenLabs HTTP endpoint with one that calls a local model. Here is exactly where and how to do it.

### 1. Add a `/api/tts/local` endpoint in `server.js`

The endpoint must:
- Accept `text` as a query param (GET) so the `<audio>` element can use it as `src`
- Stream raw PCM or encoded audio (MP3/Opus/WAV) as the model generates chunks
- Set the correct `Content-Type` header before writing any data

**Skeleton for a local model endpoint:**

```js
app.get('/api/tts/local', (req, res) => {
  const { text } = req.query;
  if (!text) return res.status(400).json({ error: 'text required' });

  res.setHeader('Content-Type', 'audio/mpeg');   // or audio/wav, audio/ogg
  res.setHeader('Transfer-Encoding', 'chunked');
  res.setHeader('Cache-Control', 'no-cache');

  // Call your local model and pipe chunks to res:
  const modelProcess = spawnLocalModel(text);
  modelProcess.stdout.pipe(res);
  modelProcess.on('error', err => { res.destroy(); });
});
```

**Options for `spawnLocalModel`:**
- `child_process.spawn('python', ['tts_stream.py', text])` — subprocess writing PCM/MP3 to stdout
- HTTP call to a local inference server (e.g. Coqui TTS, XTTS, Kokoro, Piper, StyleTTS2, Chatterbox)
- Native Node addon or WASM binding

### 2. Add a "Local Model" tab in the frontend (`public/index.html`)

In the `source-tabs` div, add:
```html
<div class="tab" data-tab="local" onclick="switchTab('local')">Local</div>
```

Add a panel `id="panel-local"` with fields for model path, speaker ID, language, etc.

In the `generate()` function, add a branch:
```js
} else if (currentSource === 'local') {
  await generateServerTTS(text, 'local');
}
```

In `generateServerTTS`, add:
```js
} else if (provider === 'local') {
  const p = new URLSearchParams({ text });
  url = `/api/tts/local?${p}`;
}
```

### 3. Output format considerations

| Model output | `Content-Type` to set | Notes |
|---|---|---|
| Raw PCM (s16le, 22050 Hz) | `audio/wav` (wrap in WAV header) | Add a WAV header stream or use `sox` to encode |
| MP3 (via lame/ffmpeg) | `audio/mpeg` | Preferred — broadest browser support |
| Opus in OGG | `audio/ogg; codecs=opus` | Best quality/size; use `ffmpeg -f opus` |

For raw PCM from a local model, pipe through `ffmpeg` before streaming to the browser:
```js
const ffmpeg = spawn('ffmpeg', [
  '-f', 's16le', '-ar', '22050', '-ac', '1', '-i', 'pipe:0',
  '-f', 'mp3', 'pipe:1'
]);
modelProcess.stdout.pipe(ffmpeg.stdin);
ffmpeg.stdout.pipe(res);
```

### 4. Latency measurement

The frontend logs a timestamp when the `<audio>` element fires `canplay`. Add a `Date.now()` call at request start to measure time-to-first-audio (TTFA) — the most important metric for streaming TTS in a WebRTC context.

---

## Running

```bash
npm start          # production
node --watch server.js   # dev (auto-restart on file change)
```

Open: http://localhost:3000

---

## Environment Variables

| Variable | Description |
|---|---|
| `OPENAI_API_KEY` | Enables the OpenAI TTS tab |
| `ELEVENLABS_API_KEY` | Enables the ElevenLabs TTS tab |
| `PORT` | HTTP port (default: 3000) |
