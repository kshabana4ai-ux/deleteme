require('dotenv').config();
const express = require('express');
const path = require('path');
const https = require('https');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;
const OMNIVOICE_URL = process.env.OMNIVOICE_URL || 'http://127.0.0.1:8500';

// Returns server config so the frontend knows what's available
app.get('/api/config', (req, res) => {
  res.json({
    openaiConfigured: !!process.env.OPENAI_API_KEY,
    elevenLabsConfigured: !!process.env.ELEVENLABS_API_KEY,
    openaiVoices: ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'],
    openaiModels: ['tts-1', 'tts-1-hd'],
    omnivoiceDialects: [
      'egyptian lahgtna', 'saudi lahgtna', 'moroccan lahgtna', 'bahraini lahgtna',
      'sudanese lahgtna', 'iraqi lahgtna', 'lebanese lahgtna', 'syrian lahgtna',
      'libyan lahgtna', 'palestinian lahgtna', 'tunisian lahgtna', 'algerian lahgtna',
      'yemeni lahgtna',
    ],
  });
});

// Health check for the OmniVoice inference server (loaded model, separate process)
app.get('/api/tts/omnivoice/health', async (req, res) => {
  try {
    const r = await fetch(`${OMNIVOICE_URL}/health`, { signal: AbortSignal.timeout(2000) });
    if (!r.ok) return res.status(502).json({ ok: false });
    const data = await r.json();
    res.json({ ok: true, ...data });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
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

// Lahgtna-OmniVoice TTS proxy — forwards to the local FastAPI inference server
// (Lahgtna-OmniVoice/omnivoice_api_server.py), which keeps the model loaded on GPU.
app.get('/api/tts/omnivoice', async (req, res) => {
  const { text, dialect = '', instruct = '', speed = '1.0', num_step = '32' } = req.query;
  if (!text) return res.status(400).json({ error: 'text param required' });

  const body = JSON.stringify({
    text,
    dialect: dialect || null,
    instruct: instruct || null,
    speed: parseFloat(speed),
    num_step: parseInt(num_step, 10),
  });

  try {
    const apiRes = await fetch(`${OMNIVOICE_URL}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });

    if (!apiRes.ok) {
      const errText = await apiRes.text().catch(() => apiRes.statusText);
      return res.status(apiRes.status).json({ error: errText });
    }

    res.setHeader('Content-Type', 'audio/wav');
    res.setHeader('Cache-Control', 'no-cache');
    const buf = Buffer.from(await apiRes.arrayBuffer());
    res.send(buf);
  } catch (err) {
    res.status(502).json({ error: `OmniVoice server unreachable at ${OMNIVOICE_URL}: ${err.message}` });
  }
});

app.listen(PORT, () => {
  console.log(`\nTTS WebRTC Tester → http://localhost:${PORT}\n`);
  if (!process.env.OPENAI_API_KEY && !process.env.ELEVENLABS_API_KEY) {
    console.log('Tip: create a .env file with OPENAI_API_KEY or ELEVENLABS_API_KEY for server TTS.');
    console.log('Browser TTS (Web Speech API) works without any API key.\n');
  }
});
