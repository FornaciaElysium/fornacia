"""RunPod Serverless worker: TRELLIS image-to-3D (MIT, Microsoft).

Input  (from the gateway): {"imageUrl": public https URL of a PNG/JPEG/WebP, "seed": int?}
Output: a textured GLB uploaded to the gateway as model.glb (or inline as model_base64), plus
        {"faces", "seed", "ms"}.
"""
import io
import random
import time

import runpod
import torch
from PIL import Image

from trellis.pipelines import TrellisImageTo3DPipeline
from trellis.utils import postprocessing_utils

from wcommon import deliver, fetch_public, safe

MAX_IMAGE_BYTES = 15 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 40_000_000  # refuse decompression bombs

pipeline = TrellisImageTo3DPipeline.from_pretrained("/models/trellis")
pipeline.cuda()


def _handle(job):
    inp = job.get("input") or {}
    url = inp.get("imageUrl")
    if not url:
        raise ValueError("imageUrl is required")
    data = fetch_public(url, MAX_IMAGE_BYTES, "imageUrl")
    try:
        image = Image.open(io.BytesIO(data))
        if image.format not in ("PNG", "JPEG", "WEBP"):
            raise ValueError("imageUrl must be a PNG, JPEG or WebP image")
        image.load()
    except (OSError, Image.DecompressionBombError):
        raise ValueError("imageUrl is not a readable image")
    seed = int(inp["seed"]) if inp.get("seed") is not None else random.randint(0, 2**31 - 1)

    t0 = time.time()
    with torch.no_grad():
        out = pipeline.run(image, seed=seed, formats=["gaussian", "mesh"], preprocess_image=True)
    glb = postprocessing_utils.to_glb(out["gaussian"][0], out["mesh"][0], simplify=0.95, texture_size=1024, verbose=False)
    buf = io.BytesIO()
    glb.export(buf, file_type="glb")
    torch.cuda.empty_cache()
    res = {"faces": int(len(glb.faces)), "seed": seed, "ms": int((time.time() - t0) * 1000)}
    res.update(deliver(job, "model.glb", buf.getvalue(), "model"))
    return res


handler = safe(_handle)

if __name__ == "__main__":
    runpod.serverless.start({"handler": handler})
