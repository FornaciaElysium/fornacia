"""RunPod Serverless worker: Chatterbox TTS (MIT, Resemble AI).

Input  (from the gateway): {"text": str, "voiceUrl": str?, "exaggeration": float?, "cfgWeight": float?}
Output: {"sample_rate": int, "seconds": float, "chunks": int, "ms": int} plus audio.wav (16-bit PCM),
        uploaded to the gateway, or inline as "audio_base64" when no upload details came with the job.
"""
import copy
import io
import os
import re
import tempfile
import time
import urllib.parse

import runpod
import torch
import torchaudio
from chatterbox.tts import ChatterboxTTS

from wcommon import deliver, fetch_public, safe

MAX_CHARS = 5000
CHUNK_CHARS = 280  # one generate() call covers ~40 s of speech at most
MAX_VOICE_BYTES = 10 * 1024 * 1024

model = ChatterboxTTS.from_pretrained(device="cuda")
DEFAULT_CONDS = copy.deepcopy(model.conds)  # restored before every job: voices never leak between users


def chunk_text(text):
    """Split on sentence ends, then pack sentences into chunks of at most CHUNK_CHARS."""
    sentences = re.split(r"(?<=[.!?。！？])\s+", text.strip())
    chunks, cur = [], ""
    for s in sentences:
        while len(s) > CHUNK_CHARS:  # a very long sentence: cut at the last space
            cut = s.rfind(" ", 0, CHUNK_CHARS)
            cut = cut if cut > 0 else CHUNK_CHARS
            if cur:
                chunks.append(cur)
                cur = ""
            chunks.append(s[:cut].strip())
            s = s[cut:].strip()
        if len(cur) + len(s) + 1 > CHUNK_CHARS and cur:
            chunks.append(cur)
            cur = s
        else:
            cur = f"{cur} {s}".strip()
    if cur:
        chunks.append(cur)
    return [c for c in chunks if c]


def _handle(job):
    inp = job.get("input") or {}
    text = str(inp.get("text", "")).strip()
    if not text:
        return {"error": "text is required"}
    if len(text) > MAX_CHARS:
        return {"error": f"text longer than {MAX_CHARS} characters"}
    exaggeration = min(2.0, max(0.25, float(inp.get("exaggeration", 0.5))))
    cfg_weight = min(1.0, max(0.0, float(inp.get("cfgWeight", 0.5))))

    t0 = time.time()
    model.conds = copy.deepcopy(DEFAULT_CONDS)
    voice_path = None
    try:
        if inp.get("voiceUrl"):
            voice_path = fetch_voice(str(inp["voiceUrl"]))
            model.prepare_conditionals(voice_path, exaggeration=exaggeration)
        chunks = chunk_text(text)
        pieces = []
        pause = torch.zeros(1, int(model.sr * 0.25))
        for i, c in enumerate(chunks):
            wav = model.generate(c, exaggeration=exaggeration, cfg_weight=cfg_weight)
            pieces.append(wav.cpu())
            if i < len(chunks) - 1:
                pieces.append(pause)
        audio = torch.cat(pieces, dim=1)
    finally:
        model.conds = copy.deepcopy(DEFAULT_CONDS)
        if voice_path:
            os.unlink(voice_path)

    # 16-bit PCM: half the size of torchaudio's float32 default, and plays everywhere.
    buf = io.BytesIO()
    torchaudio.save(buf, audio, model.sr, format="wav", encoding="PCM_S", bits_per_sample=16)
    out = {
        "sample_rate": model.sr,
        "seconds": round(audio.shape[1] / model.sr, 2),
        "chunks": len(chunks),
        "ms": int((time.time() - t0) * 1000),
    }
    # Long texts give minutes of audio, too big for RunPod's output payload: upload to the gateway.
    out.update(deliver(job, "audio.wav", buf.getvalue(), "audio"))
    return out


def fetch_voice(url):
    data = fetch_public(url, MAX_VOICE_BYTES, "voiceUrl")  # public https only, redirects checked too
    ext = os.path.splitext(urllib.parse.urlparse(url).path)[1][:8] or ".wav"
    f = tempfile.NamedTemporaryFile(suffix=ext, delete=False)
    f.write(data)
    f.close()
    return f.name


handler = safe(_handle)


if __name__ == "__main__":
    runpod.serverless.start({"handler": handler})
