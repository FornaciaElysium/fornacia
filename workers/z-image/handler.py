"""RunPod Serverless worker: Z-Image-Turbo (Apache-2.0, Tongyi-MAI), text-to-image.

Input  (from the gateway): {"prompt": str, "aspect": "1:1"|"16:9"|"9:16"|"4:3"|"3:4", "seed": int?}
Output: the PNG is uploaded to the gateway as image.png (or inline as image_base64), plus
        {"width", "height", "seed", "ms"}.
"""
import io
import random
import time

import runpod
import torch
from diffusers import ZImagePipeline

from wcommon import deliver, safe

SIZES = {"1:1": (1024, 1024), "16:9": (1344, 768), "9:16": (768, 1344), "4:3": (1152, 864), "3:4": (864, 1152)}

pipe = ZImagePipeline.from_pretrained("/models/zimage", torch_dtype=torch.bfloat16)
# The weights take about 21 GB in bf16. On a 24 GB card that leaves too little room for
# activations, so there each component visits the GPU only while it runs.
if torch.cuda.get_device_properties(0).total_memory < 30 * 1024**3:
    pipe.enable_model_cpu_offload()
else:
    pipe.to("cuda")


def _handle(job):
    inp = job.get("input") or {}
    prompt = str(inp.get("prompt", "")).strip()
    if not prompt:
        raise ValueError("prompt is required")
    if len(prompt) > 2000:
        raise ValueError("prompt longer than 2000 characters")
    aspect = str(inp.get("aspect", "1:1"))
    if aspect not in SIZES:
        raise ValueError("unsupported aspect")
    w, h = SIZES[aspect]
    seed = int(inp["seed"]) if inp.get("seed") is not None else random.randint(0, 2**31 - 1)

    t0 = time.time()
    image = pipe(
        prompt=prompt,
        width=w,
        height=h,
        num_inference_steps=9,  # 8 transformer passes, as the model card recommends
        guidance_scale=0.0,  # turbo model: no classifier-free guidance
        generator=torch.Generator("cuda").manual_seed(seed),
    ).images[0]
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    out = {"width": w, "height": h, "seed": seed, "ms": int((time.time() - t0) * 1000)}
    out.update(deliver(job, "image.png", buf.getvalue(), "image"))
    return out


handler = safe(_handle)

if __name__ == "__main__":
    runpod.serverless.start({"handler": handler})
