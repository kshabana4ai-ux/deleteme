# TTS Model Choices for Arabic Domain-Specific Training

**Requirements:** Arabic language, fine-tunable on 100h audio+text, fast inference for real-timeDa da da da da streaming.

---

## Recommendation: Piper TTS (primary) + XTTS v2 (if quality > speed)

### Option 1 — Piper TTS *(best fit)*

**Why:**
- Built on VITS2 — non-autoregressive, real-time factor **< 0.05** on CPU (no GPU needed for inference)
- Already has trained Arabic voices (`ar-JO-taim-medium`, `ar-JO-kareem-medium`) — fine-tune from these checkpoints instead of training from scratch
- 100 hours is **way more than needed** — Piper gets acceptable quality from 5–10h; 100h will give very clean domain adaptation
- Output is raw PCMCM piped to stdout — Two standardslots directly into the existing `Ahmed stream, I'll talk about itserver.js` streaming architecture
Two
**Tradeoff:** Voice quality is good but not state-of-the-art. Domain speech will sound natural but prosody ceiling is lower than flow-matching models.

---

### Option 2 — Coqui XTTS v2 *(if quality matters more than latency)*

**Why:**
- Arabic is a first-class supported language
- Fine-tuning with 100h produces near-studio quality
- Supports voice cloning (useful if the model should sound like a specific speaker)

**Tradeoff:** ~3–5x slower than Piper. Needs GPU for comfortable real-time streaming. RTF is ~0.3–0.5 on a decent GPU with proper batching.

---

### Option 3 — Meta MMS TTS *(safe middle ground)*

- Pretrained on Arabic via a massive multilingual corpus
- VITS-based like Piper, so similarly fast
- Fine-tuning pipeline is well-supported via HuggingFace `transformers`
- Slightly easier to fine-tune than Piper if already in the HuggingFace ecosystem

---

### Option 4 — Lahgtna-OmniVoice *(best Arabic-dialect fit, if GPU is available)*

**What it is:** Local clone at `d:\TTS-Project\Lahgtna-OmniVoice` — a fork/finetune of [k2-fsa/OmniVoice](https://github.com/k2-fsa/OmniVoice), a diffusion-language-model-style zero-shot TTS covering 600+ languages, with a dedicated checkpoint `oddadmix/lahgtna-omnivoice-v2` specialized for Arabic.

**Why:**
- **13 Arabic dialects out of the box** (Lahgtna): Egyptian, Saudi, Moroccan, Bahraini, Sudanese, Iraqi, Lebanese, Syrian, Libyan, Palestinian, Tunisian, Algerian, Yemeni — no other option here has dialect coverage this granular
- **RTF as low as 0.025** (40x real-time) — on paper faster than Piper, but this is a GPU figure, not CPU
- **Voice cloning** from a 3–10s reference clip (zero-shot, no fine-tuning required to add a new speaker) and **voice design** via attribute strings (gender, age, pitch, dialect/accent, whisper)
- Ships a Gradio demo (`omnivoice-demo`) and CLI (`omnivoice-infer`) for quick local testing — you already have a working invocation: `omnivoice-demo --model oddadmix/lahgtna-omnivoice-v2 --device cuda --port 7860 --no-asr`
- Non-verbal tags (`[laughter]`, `[sigh]`, etc.) and pronunciation control (CMU dict for English, pinyin for Chinese) — no documented Arabic phoneme override yet
- Has a documented training/fine-tuning pipeline (`examples/`) if the 100h domain dataset needs to be baked in rather than relying on zero-shot cloning

**Tradeoff:**
- **Requires GPU** (`device_map="cuda:0"`, fp16) for the quoted speed — CPU inference is not the intended path, unlike Piper/MMS
- Output is WAV/np.ndarray at 24kHz, generated as a full `model.generate()` call, not a native chunked/streaming API — integrating into the `server.js` chunked-HTTP pattern means generating short segments and piping them out yourself (feasible, but more integration work than Piper's stdout PCM stream)
- Much heavier dependency footprint (PyTorch, CUDA, diffusion model weights) vs. Piper's minimal ONNX runtime
- Newer project (arXiv 2604.00688, 2026) — less battle-tested than Piper/XTTS/MMS in production TTS deployments
- Voice design attributes were trained on Chinese/English data — Arabic dialect control leans on the dedicated Lahgtna checkpoint rather than the general voice-design feature

---

## Decision Matrix

| | Piper | XTTS v2 | MMS TTS | OmniVoice (Lahgtna) |
|---|---|---|---|---|
| Arabic quality (base) | ✓ Good | ✓✓ Great | ✓ Good | ✓✓✓ Great + dialect-specific |
| Arabic dialect coverage | ✗ None | ✗ None | ✗ None | ✓✓✓ 13 dialects |
| Fine-tune with 100h | ✓✓ Easy | ✓ Medium | ✓ Easy | ~ Docs exist, less proven |
| Voice cloning | ✗ No | ✓ Yes | ✗ No | ✓✓ Zero-shot, 3–10s ref |
| Inference speed | ✓✓ Fastest (CPU) | ~ Needs GPU | ✓✓ Fast | ✓✓ Fastest (GPU only) |
| Streaming latency | ~30ms | ~200ms+ | ~50ms | Unknown — not natively chunked |
| CPU-only viable | ✓ Yes | ✗ No | ✓ Yes | ✗ No |
| Training docs | ✓✓ Clear | ✓ Good | ✓ Good | ✓ Good (examples/) |

---

## Decision: Piper TTS

1. 100h dataset is more than enough — training pipeline is straightforward
2. Fits the streaming architecture in `server.js`: `spawn('piper', [...])` → stdout PCM → ffmpeg → browser
3. Comfortable on CPU with under 50ms latency — meets the real-time requirement without GPU dependency
4. If quality proves insufficient after training, switch to XTTS v2 — the dataset preparation is identical, so nothing is wasted
5. **Reconsider if a GPU is available and dialect accuracy matters more than CPU-only deployment** — OmniVoice's Lahgtna checkpoint is purpose-built for the 13 target Arabic dialects and supports zero-shot voice cloning without a fine-tuning cycle at all. Worth a bake-off against the fine-tuned Piper model before committing.

### Fine-tuning path

```
100h WAV files + transcripts
        │
        ▼
metadata.csv  (filename|text — one line per utterance)
        │
        ▼
piper-train  (fine-tune from ar-JO checkpoint)
        │
        ▼
model.onnx   (exported for fast inference)
        │
        ▼
piper --model model.onnx --output-raw  (stdout PCM → ffmpeg → browser)
```

### Integration with this prototype

In `server.js`, the local endpoint becomes:

```js
app.get('/api/tts/local', (req, res) => {
  const { text } = req.query;
  res.setHeader('Content-Type', 'audio/mpeg');
  res.setHeader('Transfer-Encoding', 'chunked');

  const piper = spawn('piper', ['--model', 'model.onnx', '--output-raw']);
  const ffmpeg = spawn('ffmpeg', [
    '-f', 's16le', '-ar', '22050', '-ac', '1', '-i', 'pipe:0',
    '-f', 'mp3', 'pipe:1'
  ]);

  piper.stdout.pipe(ffmpeg.stdin);
  ffmpeg.stdout.pipe(res);
  piper.stdin.write(text);
  piper.stdin.end();
});
```
