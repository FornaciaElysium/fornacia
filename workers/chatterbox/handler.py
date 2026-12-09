"""RunPod Serverless worker: Chatterbox TTS (MIT, Resemble AI).

Input  (from the gateway): {"text": str, "voiceUrl": str?, "exaggeration": float?, "cfgWeight": float?}
Output: {"sample_rate": int, "seconds": float, "chunks": int, "ms": int} plus audio.wav (16-bit PCM),
        uploaded to the gateway, or inline as "audio_base64" when no upload details came with the job.
"""
import copy
import io
import math
import os
import re
import tempfile
import time

import runpod
import soundfile
import torch
import torchaudio
from chatterbox.tts import ChatterboxTTS

from wcommon import InputError, deliver, fetch_public, safe, text_of

MAX_CHARS = 5000
CHUNK_CHARS = 280  # one generate() call covers ~40 s of speech at most
MAX_VOICE_BYTES = 10 * 1024 * 1024
MAX_VOICE_SECONDS = 120  # the model listens to the first ~10 s; a long file only costs memory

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


def _number(inp, key, default, lo, hi):
    v = inp.get(key)
    try:
        v = float(default if v is None else v)
    except (TypeError, ValueError):
        raise InputError(f"{key} must be a number")
    if not math.isfinite(v):
        raise InputError(f"{key} must be a number")
    return min(hi, max(lo, v))


def _handle(job):
    inp = job.get("input") or {}
    text = text_of(inp, "text", MAX_CHARS)
    exaggeration = _number(inp, "exaggeration", 0.5, 0.25, 2.0)
    cfg_weight = _number(inp, "cfgWeight", 0.5, 0.0, 1.0)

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


def _audio_ext(data):
    """Recognise the formats libsndfile decodes from their first bytes. Anything else (a playlist,
    a container ffmpeg would open and follow) never reaches a decoder."""
    if data[:4] == b"RIFF" and data[8:12] == b"WAVE":
        return ".wav"
    if data[:4] == b"fLaC":
        return ".flac"
    if data[:4] == b"OggS":
        return ".ogg"
    if data[:3] == b"ID3" or (len(data) > 1 and data[0] == 0xFF and data[1] & 0xE0 == 0xE0):
        return ".mp3"
    return None


def fetch_voice(url):
    data = fetch_public(url, MAX_VOICE_BYTES, "voiceUrl")  # public https only, redirects checked too
    ext = _audio_ext(data)
    if not ext:
        raise InputError("voiceUrl must be a WAV, MP3, FLAC or OGG audio file")
    with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as f:
        f.write(data)
    try:
        try:
            info = soundfile.info(f.name)
        except Exception:  # libsndfile reports a bad file in several ways
            raise InputError("voiceUrl is not a readable audio file")
        if info.samplerate <= 0 or info.frames <= 0:
            raise InputError("voiceUrl is not a readable audio file")
        if info.frames / info.samplerate > MAX_VOICE_SECONDS:
            raise InputError(f"voiceUrl is longer than {MAX_VOICE_SECONDS} s")
    except BaseException:
        os.unlink(f.name)
        raise
    return f.name


handler = safe(_handle)


if __name__ == "__main__":
    runpod.serverless.start({"handler": handler})
