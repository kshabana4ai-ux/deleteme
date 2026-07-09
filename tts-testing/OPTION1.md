# Option 1 Implementation Plan — Piper TTS (Arabic)

Goal: replace the `[future] Local model stream via server endpoint` placeholder in the
architecture with a real Piper-backed `/api/tts/local` endpoint, fine-tunable later on the
100h Arabic corpus, and wire it into the existing WebRTC loopback prototype exactly as the
other two providers (OpenAI / ElevenLabs) are wired today.

Current repo state checked: `piper` binary is **not installed**, `ffmpeg` **is** available at
`/opt/homebrew/bin/ffmpeg`. `server.js` has no `/api/tts/local` route yet; `public/index.html`
has no `Local` tab yet.

---

## Phase 0 — Prerequisites (one-time, local machine)

1. Install the Piper CLI.
   - Preferred: prebuilt binary release (`piper` executable + `espeak-ng-data`) — no GPU/Python
     runtime needed for inference. Place under `./bin/piper/` in the repo (gitignored) or a
     system path.
   - Alternative: `pip install piper-tts` if a Python-based wheel is preferred for this platform.
2. Download a pretrained Arabic voice as the starting checkpoint:
   - `ar-JO-kareem-medium` or `ar-JO-taim-medium` (`.onnx` + `.onnx.json`) from the Piper voices
     repo. Store under `./models/piper/ar-JO-kareem-medium.onnx` (+ `.json`).
3. Confirm `ffmpeg` is on `PATH` (already true — used to transcode Piper's raw PCM to MP3 for
   the browser `<audio>` element, matching the pattern used for OpenAI/ElevenLabs streams).
4. Add `models/` and `bin/` to `.gitignore` — voice checkpoints are large binaries and don't
   belong in git.

No code changes in this phase — just getting the two external binaries + one model file onto
disk so Phase 1 has something to shell out to.

---

## Phase 1 — Server endpoint (`server.js`)

Add a `/api/tts/local` route following the same shape as `/api/tts/openai` and
`/api/tts/elevenlabs` (query param in, chunked MP3 out):

```js
const { spawn } = require('child_process');

app.get('/api/tts/local', (req, res) => {
  const { text, model = 'ar-JO-kareem-medium' } = req.query;
  if (!text) return res.status(400).json({ error: 'text param required' });

  const modelPath = path.join(__dirname, 'models', 'piper', `${model}.onnx`);
  if (!fs.existsSync(modelPath)) {
    return res.status(400).json({ error: `model not found: ${model}` });
  }

  res.setHeader('Content-Type', 'audio/mpeg');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Transfer-Encoding', 'chunked');

  const piper = spawn('piper', ['--model', modelPath, '--output-raw']);
  const ffmpeg = spawn('ffmpeg', [
    '-f', 's16le', '-ar', '22050', '-ac', '1', '-i', 'pipe:0',
    '-f', 'mp3', 'pipe:1',
  ]);

  piper.stdout.pipe(ffmpeg.stdin);
  ffmpeg.stdout.pipe(res);

  piper.stderr.on('data', d => console.error(`[piper] ${d}`));
  ffmpeg.stderr.on('data', () => {}); // ffmpeg logs progress to stderr by default; ignore

  piper.on('error', err => { console.error('piper spawn failed:', err.message); res.destroy(); });
  ffmpeg.on('error', err => { console.error('ffmpeg spawn failed:', err.message); res.destroy(); });

  piper.stdin.write(text);
  piper.stdin.end();

  req.on('close', () => { piper.kill(); ffmpeg.kill(); });
});
```

Also extend `/api/config` to report local availability and the list of installed voice models,
mirroring `openaiConfigured` / `openaiVoices`:

```js
app.get('/api/config', (req, res) => {
  const voicesDir = path.join(__dirname, 'models', 'piper');
  const localVoices = fs.existsSync(voicesDir)
    ? fs.readdirSync(voicesDir).filter(f => f.endsWith('.onnx')).map(f => f.replace('.onnx', ''))
    : [];
  res.json({
    openaiConfigured: !!process.env.OPENAI_API_KEY,
    elevenLabsConfigured: !!process.env.ELEVENLABS_API_KEY,
    localConfigured: localVoices.length > 0,
    localVoices,
    openaiVoices: ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'],
    openaiModels: ['tts-1', 'tts-1-hd'],
  });
});
```

Requires adding `const fs = require('fs');` to the top of `server.js`.

**Error handling to verify:** missing `piper` binary on `PATH` (ENOENT on spawn), missing model
file, empty `text`, client disconnect mid-stream (must kill both child processes so they don't
leak).

---

## Phase 2 — Frontend tab (`public/index.html`)

1. Add the tab button next to ElevenLabs:
   ```html
   <div class="tab" data-tab="local" onclick="switchTab('local')">Local (Piper)</div>
   ```

2. Add a source panel with a model selector (populated from `cfg.localVoices` in
   `fetchConfig()`), matching the style of the OpenAI/ElevenLabs panels:
   ```html
   <div class="source-panel" id="panel-local">
     <div class="api-note" style="margin-top:10px">
       Streams raw PCM from a local Piper model, transcoded to MP3 by the server.<br>
       No API key needed — runs entirely on this machine.
     </div>
     <div style="margin-top:10px">
       <label>Voice model</label>
       <select id="localModel"></select>
     </div>
   </div>
   ```

3. Wire config → dropdown in `fetchConfig()`:
   ```js
   setStatus('localStatus', cfg.localConfigured, 'Local');
   const sel = document.getElementById('localModel');
   sel.innerHTML = cfg.localVoices.map(v => `<option value="${v}">${v}</option>`).join('');
   ```
   Add a `<span id="localStatus" class="badge badge-warn">Local: checking…</span>` badge to the
   header, next to the existing three.

4. Branch in `generate()`:
   ```js
   } else if (currentSource === 'local') {
     await generateServerTTS(text, 'local');
   }
   ```

5. Branch in `generateServerTTS()`:
   ```js
   } else if (provider === 'local') {
     const model = document.getElementById('localModel').value;
     const p = new URLSearchParams({ text, model });
     url = `/api/tts/local?${p}`;
   }
   ```
   This is the only branch needed — `generateServerTTS` already handles the
   `<audio>` → `createMediaElementSource` → `MediaStreamDestination` → `pc1.addTrack` pipeline
   generically for any streaming MP3 URL, so Piper audio flows through the exact same WebRTC
   loopback path as OpenAI/ElevenLabs with no additional wiring.

---

## Phase 3 — Verification (manual, in-browser)

1. `npm start`, open `http://localhost:3000`.
2. Confirm `Local: ✓` badge appears and the voice dropdown lists the installed `.onnx` model(s).
3. Select the `Local` tab, enter Arabic test text (e.g. `مرحبا، هذا اختبار للبث الصوتي.`),
   click Generate & Stream.
4. Verify in the Event Log: stream starts, `senderBadge` → `streaming`, waveform animates on
   both the Sender and Receiver peer cards (confirms audio actually crossed the pc1→pc2
   loopback, not just played locally).
5. Check ICE/connection state goes `connected`, `Bytes sent` / `Packets sent` increment.
6. Measure **time-to-first-audio**: log `Date.now()` at request start (already noted as TODO in
   `CLAUDE.md` §4) and diff against the `canplay` event timestamp. Target: comparable to or
   better than the OpenAI/ElevenLabs network-bound paths, since Piper is local CPU inference —
   this is the real payoff of choosing Piper for the real-time requirement.
7. Compare RTF: log wall-clock synthesis time vs. audio duration server-side (piper prints this
   to stderr) — confirm it's under the target ~0.05 on this machine.

---

## Phase 4 — Fine-tuning path (separate track, not part of this prototype)

This prototype only needs a *pretrained* Arabic checkpoint to exercise the pipeline end-to-end.
Fine-tuning on the actual 100h domain dataset is a distinct, offline training job:

```
100h WAV + transcripts
        │
        ▼
metadata.csv  (filename|text, one line per utterance)
        │
        ▼
piper-train  (fine-tune from ar-JO-kareem-medium checkpoint)
        │
        ▼
model.onnx + model.onnx.json  (exported)
        │
        ▼
drop into ./models/piper/  →  picked up automatically by /api/config's localVoices scan
```

Because the server endpoint resolves `model` by filename from `models/piper/`, swapping in the
fine-tuned checkpoint requires zero code changes — just add the new `.onnx`/`.onnx.json` pair
and it appears in the dropdown.

**Not scoped here:** GPU/CPU budget for the training job itself, dataset QA, transcript
normalization for Arabic diacritics — flag these as open questions before starting Phase 4.

---

## Summary of file changes

| File | Change |
|---|---|
| `server.js` | add `fs` require, `/api/tts/local` route, extend `/api/config` with `localConfigured`/`localVoices` |
| `public/index.html` | add `Local` tab + panel, `localStatus` badge, `fetchConfig` wiring, `generate()`/`generateServerTTS()` branches |
| `.gitignore` | add `models/`, `bin/` |
| `models/piper/` | new directory — voice checkpoints (not committed) |

No changes needed to the WebRTC/WebAudio pipeline itself — the whole point of routing local
audio through the same `<audio>` + `createMediaElementSource` path as the other providers is
that Piper output requires zero special-casing downstream of the HTTP response.
