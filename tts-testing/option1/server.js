require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
const https = require('https');
const { spawn } = require('child_process');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;
const PIPER_VOICES_DIR = path.join(__dirname, 'models', 'piper');

// Prefer the project-local venv (pip install piper-tts) since the official
// macOS release binaries are missing shared libs; fall back to PATH otherwise.
const VENV_PIPER = path.join(__dirname, '.venv', 'bin', 'piper');
const PIPER_BIN = process.env.PIPER_BIN || (fs.existsSync(VENV_PIPER) ? VENV_PIPER : 'piper');

function listLocalVoices() {
  if (!fs.existsSync(PIPER_VOICES_DIR)) return [];
  return fs.readdirSync(PIPER_VOICES_DIR)
    .filter(f => f.endsWith('.onnx'))
    .map(f => f.replace(/\.onnx$/, ''));
}

// Returns server config so the frontend knows what's available
app.get('/api/config', (req, res) => {
  const localVoices = listLocalVoices();
  res.json({
    openaiConfigured: !!process.env.OPENAI_API_KEY,
    elevenLabsConfigured: !!process.env.ELEVENLABS_API_KEY,
    localConfigured: localVoices.length > 0,
    localVoices,
    openaiVoices: ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'],
    openaiModels: ['tts-1', 'tts-1-hd'],
  });
});

// OpenAI TTS streaming proxy
app.get('/api/tts/openai', async (req, res) => {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return res.status(400).json({ error: 'OPENAI_API_KEY not set in .env' });

  const { text, voice = 'alloy', model = 'tts-1', speed = '1.0' } = req.query;
  if (!text) return res.status(400).json({ error: 'text param required' });

  const body = JSON.stringify({ model, input: text, voice, speed: parseFloat(speed), response_format: 'mp3' });

  const options = {
    hostname: 'api.openai.com',
    path: '/v1/audio/speech',
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
    },
  };

  const apiReq = https.request(options, (apiRes) => {
    if (apiRes.statusCode !== 200) {
      let errBody = '';
      apiRes.on('data', d => errBody += d);
      apiRes.on('end', () => res.status(apiRes.statusCode).json({ error: errBody }));
      return;
    }
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Transfer-Encoding', 'chunked');
    apiRes.pipe(res);
  });

  apiReq.on('error', err => res.status(500).json({ error: err.message }));
  apiReq.write(body);
  apiReq.end();
});

// ElevenLabs TTS streaming proxy
app.get('/api/tts/elevenlabs', async (req, res) => {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) return res.status(400).json({ error: 'ELEVENLABS_API_KEY not set in .env' });

  const { text, voice_id = 'JBFqnCBsd6RMkjVDRZzb', model = 'eleven_multilingual_v2', stability = '0.5', similarity = '0.75' } = req.query;
  if (!text) return res.status(400).json({ error: 'text param required' });

  const body = JSON.stringify({
    text,
    model_id: model,
    voice_settings: { stability: parseFloat(stability), similarity_boost: parseFloat(similarity) },
  });

  const options = {
    hostname: 'api.elevenlabs.io',
    path: `/v1/text-to-speech/${voice_id}/stream`,
    method: 'POST',
    headers: {
      'xi-api-key': apiKey,
      'Content-Type': 'application/json',
      'Accept': 'audio/mpeg',
    },
  };

  const apiReq = https.request(options, (apiRes) => {
    if (apiRes.statusCode !== 200) {
      let errBody = '';
      apiRes.on('data', d => errBody += d);
      apiRes.on('end', () => res.status(apiRes.statusCode).json({ error: errBody }));
      return;
    }
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Transfer-Encoding', 'chunked');
    apiRes.pipe(res);
  });

  apiReq.on('error', err => res.status(500).json({ error: err.message }));
  apiReq.write(body);
  apiReq.end();
});

// Local Piper TTS — raw PCM piped through ffmpeg to MP3, streamed to the browser
app.get('/api/tts/local', (req, res) => {
  const { text, model = 'ar-JO-kareem-medium' } = req.query;
  if (!text) return res.status(400).json({ error: 'text param required' });

  // model is used only to build a filename inside PIPER_VOICES_DIR — reject path traversal
  if (!/^[a-zA-Z0-9_-]+$/.test(model)) {
    return res.status(400).json({ error: 'invalid model name' });
  }

  const modelPath = path.join(PIPER_VOICES_DIR, `${model}.onnx`);
  if (!fs.existsSync(modelPath)) {
    return res.status(400).json({ error: `model not found: ${model}` });
  }

  res.setHeader('Content-Type', 'audio/mpeg');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Transfer-Encoding', 'chunked');

  const piper = spawn(PIPER_BIN, ['--model', modelPath, '--output-raw']);
  const ffmpeg = spawn('ffmpeg', [
    '-f', 's16le', '-ar', '22050', '-ac', '1', '-i', 'pipe:0',
    '-f', 'mp3', 'pipe:1',
  ]);

  piper.stdout.pipe(ffmpeg.stdin);
  ffmpeg.stdout.pipe(res);

  piper.stderr.on('data', d => console.error(`[piper] ${d}`.trim()));

  let responded = false;
  const fail = (source, err) => {
    console.error(`${source} spawn failed:`, err.message);
    if (!responded) {
      responded = true;
      res.status(500).json({ error: `${source} failed: ${err.message}` });
    } else {
      res.destroy();
    }
    piper.kill();
    ffmpeg.kill();
  };
  piper.on('error', err => fail('piper', err));
  ffmpeg.on('error', err => fail('ffmpeg', err));

  piper.stdin.write(text);
  piper.stdin.end();

  req.on('close', () => {
    piper.kill();
    ffmpeg.kill();
  });
});

app.listen(PORT, () => {
  console.log(`\nTTS WebRTC Tester [Option 1: Piper] → http://localhost:${PORT}\n`);
  if (!process.env.OPENAI_API_KEY && !process.env.ELEVENLABS_API_KEY) {
    console.log('Tip: create a .env file with OPENAI_API_KEY or ELEVENLABS_API_KEY for server TTS.');
  }
  if (listLocalVoices().length === 0) {
    console.log('Tip: no Piper voices found in models/piper/ — see README.md to install piper + a voice model.');
  }
  console.log('Browser TTS (Web Speech API) works without any API key.\n');
});
