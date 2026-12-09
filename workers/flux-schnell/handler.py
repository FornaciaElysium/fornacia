"""RunPod Serverless worker: FLUX.1 [schnell] (Apache-2.0, Black Forest Labs), text-to-image.

Input  (from the gateway): {"prompt": str, "width": int, "height": int, "seed": int?}
Output: the PNG is uploaded to the gateway as image.png (or inline as image_base64), plus
        {"width", "height", "seed", "ms"}.
"""
import io
import random
import time

import runpod
import torch
from diffusers import FluxPipeline

from wcommon import deliver, safe

MIN_SIDE, MAX_SIDE = 256, 1536

pipe = FluxPipeline.from_pretrained("/models/flux", torch_dtype=torch.bfloat16)
# About 34 GB of weights in bf16: on cards under 40 GB each component visits the GPU only while it runs.
if torch.cuda.get_device_properties(0).total_memory < 40 * 1024**3:
    pipe.enable_model_cpu_offload()
else:
    pipe.to("cuda")
pipe.vae.enable_tiling()


def _side(v, default):
    v = int(v if v is not None else default)
    if not MIN_SIDE <= v <= MAX_SIDE:
        raise ValueError(f"width and height must be {MIN_SIDE} to {MAX_SIDE}")
    return v - v % 16  # FLUX works on multiples of 16


def _handle(job):
    inp = job.get("input") or {}
    prompt = str(inp.get("prompt", "")).strip()
    if not prompt:
        raise ValueError("prompt is required")
    if len(prompt) > 2000:
        raise ValueError("prompt longer than 2000 characters")
    w, h = _side(inp.get("width"), 1024), _side(inp.get("height"), 1024)
    seed = int(inp["seed"]) if inp.get("seed") is not None else random.randint(0, 2**31 - 1)

    t0 = time.time()
    image = pipe(
        prompt,
        width=w,
        height=h,
        num_inference_steps=4,  # schnell is distilled for 1-4 steps
        guidance_scale=0.0,
        max_sequence_length=256,
        generator=torch.Generator("cpu").manual_seed(seed),
    ).images[0]
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    out = {"width": w, "height": h, "seed": seed, "ms": int((time.time() - t0) * 1000)}
    out.update(deliver(job, "image.png", buf.getvalue(), "image"))
    return out


handler = safe(_handle)

if __name__ == "__main__":
    runpod.serverless.start({"handler": handler})
