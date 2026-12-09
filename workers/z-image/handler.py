"""RunPod Serverless worker: Z-Image-Turbo (Apache-2.0, Tongyi-MAI), text-to-image.

Input  (from the gateway): {"prompt": str, "aspect": "1:1"|"16:9"|"9:16"|"4:3"|"3:4", "seed": int?,
                            "lora": {"url": https URL, "key": training job id, "scale": 0.2-1.5}?}
        `lora` is a character the user trained: the gateway signs a link to its LoRA file.
Output: the PNG is uploaded to the gateway as image.png (or inline as image_base64), plus
        {"width", "height", "seed", "ms"}.
"""
import io
import os
import re
import time

import runpod
import torch
from diffusers import ZImagePipeline

from wcommon import InputError, deliver, fetch_public, safe, seed_of, text_of

SIZES = {"1:1": (1024, 1024), "16:9": (1344, 768), "9:16": (768, 1344), "4:3": (1152, 864), "3:4": (864, 1152)}

LORA_DIR = "/tmp/loras"
LORA_MAX_BYTES = 600 * 1024 * 1024
LORA_KEEP = 8  # LoRAs cached on this worker; the oldest go first
LORA_DEADLINE_S = 240  # the file comes from our gateway; some RunPod hosts download slowly
LORA_KEY_RE = re.compile(r"^0x[0-9a-f]{64}$")
ADAPTER = "character"

pipe = ZImagePipeline.from_pretrained("/models/zimage", torch_dtype=torch.bfloat16)
# The weights take about 21 GB in bf16. On a 24 GB card that leaves too little room for
# activations, so there each component visits the GPU only while it runs.
if torch.cuda.get_device_properties(0).total_memory < 30 * 1024**3:
    pipe.enable_model_cpu_offload()
else:
    pipe.to("cuda")


def _lora_file(spec):
    """The character's LoRA on local disk, downloaded once per worker."""
    if not isinstance(spec, dict):
        raise InputError("bad character")
    key = str(spec.get("key") or "")
    if not LORA_KEY_RE.match(key):
        raise InputError("bad character")
    path = os.path.join(LORA_DIR, f"{key}.safetensors")
    if os.path.isfile(path):
        os.utime(path)
        return path
    try:
        data = fetch_public(spec.get("url"), LORA_MAX_BYTES, "character LoRA", deadline_s=LORA_DEADLINE_S)
    except InputError as e:
        # The link comes from the gateway, not the user: a failed download is our problem, so it is
        # reported as an internal error (refunded, and not counted against the user's input failures).
        print(f"character LoRA download failed: {e}", flush=True)
        raise RuntimeError("character LoRA download failed") from None
    os.makedirs(LORA_DIR, exist_ok=True)
    tmp = path + ".part"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)
    cached = sorted((os.path.getmtime(os.path.join(LORA_DIR, n)), n) for n in os.listdir(LORA_DIR) if n.endswith(".safetensors"))
    for _, n in cached[:-LORA_KEEP]:
        os.remove(os.path.join(LORA_DIR, n))
    return path


def _scale(spec):
    try:
        s = float(spec.get("scale", 1.0))
    except (TypeError, ValueError):
        raise InputError("bad character strength")
    if not 0.2 <= s <= 1.5:
        raise InputError("character strength must be 0.2 to 1.5")
    return s


def _handle(job):
    inp = job.get("input") or {}
    prompt = text_of(inp, "prompt", 2000)
    aspect = str(inp.get("aspect", "1:1"))
    if aspect not in SIZES:
        raise InputError("unsupported aspect")
    w, h = SIZES[aspect]
    seed = seed_of(inp)
    lora = inp.get("lora")

    t0 = time.time()
    loaded = False
    try:
        if lora is not None:
            path = _lora_file(lora)
            scale = _scale(lora)
            try:
                pipe.load_lora_weights(path, adapter_name=ADAPTER)
            except Exception:
                os.remove(path)  # a damaged download must not stay cached
                raise
            loaded = True
            pipe.set_adapters([ADAPTER], adapter_weights=[scale])
        image = pipe(
            prompt=prompt,
            width=w,
            height=h,
            num_inference_steps=9,  # 8 transformer passes, as the model card recommends
            guidance_scale=0.0,  # turbo model: no classifier-free guidance
            generator=torch.Generator("cuda").manual_seed(seed),
        ).images[0]
    finally:
        # The next job on this worker belongs to someone else: never leave a character loaded.
        # If it cannot be removed, this worker stops (RunPod starts a clean one) rather than go on.
        if loaded or lora is not None:
            try:
                pipe.unload_lora_weights()
            finally:
                if getattr(pipe.transformer, "peft_config", None):
                    print("a LoRA is still loaded after unload; stopping this worker", flush=True)
                    os._exit(1)
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    out = {"width": w, "height": h, "seed": seed, "ms": int((time.time() - t0) * 1000)}
    out.update(deliver(job, "image.png", buf.getvalue(), "image"))
    return out


handler = safe(_handle)

if __name__ == "__main__":
    runpod.serverless.start({"handler": handler})
