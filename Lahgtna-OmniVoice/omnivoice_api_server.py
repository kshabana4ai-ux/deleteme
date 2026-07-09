#!/usr/bin/env python3
"""
Minimal HTTP inference server for OmniVoice / Lahgtna-OmniVoice.

Loads the model once at startup and serves generation requests over HTTP,
so the TTS WebRTC tester (tts-testing/server.js) can proxy to it without
paying model-load cost on every request.

Usage:
    .venv\\Scripts\\python.exe omnivoice_api_server.py --model oddadmix/lahgtna-omnivoice-v2 --device cuda --port 8500
"""

import argparse
import io
import logging

import numpy as np
import soundfile as sf
import torch
import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel

from omnivoice import OmniVoice, OmniVoiceGenerationConfig

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s: %(message)s")
log = logging.getLogger("omnivoice-api")

app = FastAPI(title="OmniVoice Inference Server")

model: OmniVoice = None
sampling_rate: int = None


class GenerateRequest(BaseModel):
    text: str
    dialect: str | None = None    # e.g. "egyptian lahgtna" — passed as `language`
    instruct: str | None = None   # e.g. "female, low pitch" — voice design attrs
    speed: float = 1.0
    num_step: int = 32


@app.get("/health")
def health():
    return {"status": "ok", "sampling_rate": sampling_rate}


@app.post("/generate")
def generate(req: GenerateRequest):
    if not req.text or not req.text.strip():
        raise HTTPException(400, "text is required")

    gen_config = OmniVoiceGenerationConfig(num_step=int(req.num_step or 32))
    kw = dict(text=req.text.strip(), generation_config=gen_config)

    if req.dialect and req.dialect.strip():
        kw["language"] = req.dialect.strip()
    if req.instruct and req.instruct.strip():
        kw["instruct"] = req.instruct.strip()
    if req.speed and float(req.speed) != 1.0:
        kw["speed"] = float(req.speed)

    try:
        audio = model.generate(**kw)
    except Exception as e:
        raise HTTPException(500, f"{type(e).__name__}: {e}")

    waveform = (audio[0] * 32767).astype(np.int16)
    buf = io.BytesIO()
    sf.write(buf, waveform, sampling_rate, format="WAV", subtype="PCM_16")
    return Response(content=buf.getvalue(), media_type="audio/wav")


def get_best_device():
    if torch.cuda.is_available():
        return "cuda"
    if torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def main():
    global model, sampling_rate

    parser = argparse.ArgumentParser(description="OmniVoice HTTP inference server")
    parser.add_argument("--model", default="oddadmix/lahgtna-omnivoice-v2")
    parser.add_argument("--device", default=None, help="Auto-detected if not specified.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8500)
    args = parser.parse_args()

    device = args.device or get_best_device()
    log.info(f"Loading model {args.model} on {device} ...")
    model = OmniVoice.from_pretrained(
        args.model,
        device_map=device,
        dtype=torch.float16,
        load_asr=False,
    )
    sampling_rate = model.sampling_rate
    log.info(f"Model loaded. sampling_rate={sampling_rate}. Serving on {args.host}:{args.port}")

    uvicorn.run(app, host=args.host, port=args.port)


if __name__ == "__main__":
    main()
