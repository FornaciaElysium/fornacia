"""RunPod Serverless worker: TRELLIS image-to-3D (MIT, Microsoft).

Input  (from the gateway): {"imageUrl": public https URL of a PNG/JPEG/WebP, "seed": int?}
Output: a textured GLB uploaded to the gateway as model.glb (or inline as model_base64), plus
        {"faces", "seed", "ms"}.
"""
import io
import time

import runpod
import torch
from PIL import Image

from trellis.pipelines import TrellisImageTo3DPipeline
from trellis.utils import postprocessing_utils

from wcommon import InputError, deliver, fetch_public, safe, seed_of

MAX_IMAGE_BYTES = 15 * 1024 * 1024
MAX_PIXELS = 40_000_000  # refuse decompression bombs: checked from the header, before decoding
Image.MAX_IMAGE_PIXELS = MAX_PIXELS

pipeline = TrellisImageTo3DPipeline.from_pretrained("/models/trellis")
pipeline.cuda()


def _handle(job):
    inp = job.get("input") or {}
    url = inp.get("imageUrl")
    if not url:
        raise InputError("imageUrl is required")
    seed = seed_of(inp)
    data = fetch_public(url, MAX_IMAGE_BYTES, "imageUrl")
    try:
        # only these three decoders ever see the bytes
        image = Image.open(io.BytesIO(data), formats=("PNG", "JPEG", "WEBP"))
        if image.width * image.height > MAX_PIXELS:
            raise InputError(f"imageUrl is larger than {MAX_PIXELS // 1_000_000} megapixels")
        image.load()
    except InputError:
        raise
    except (OSError, ValueError, Image.DecompressionBombError):
        raise InputError("imageUrl must be a readable PNG, JPEG or WebP image")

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
