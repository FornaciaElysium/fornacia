"""RunPod Serverless worker: Wan 2.1 T2V 1.3B (Apache-2.0, Wan-AI), text-to-video at 480p.

Input  (from the gateway): {"prompt": str, "seconds": 2..5, "aspect": "16:9"|"9:16", "seed": int?}
Output: the MP4 is uploaded to the gateway as video.mp4 (or inline as video_base64), plus
        {"width", "height", "frames", "fps", "seconds", "seed", "ms"}.
"""
import os
import tempfile
import time

import runpod
import torch
from diffusers import AutoencoderKLWan, UniPCMultistepScheduler, WanPipeline
from diffusers.utils import export_to_video

from wcommon import InputError, deliver, int_of, safe, seed_of, text_of

FPS = 16
STEPS = 30
SIZES = {"16:9": (832, 480), "9:16": (480, 832)}
# The negative prompt the model authors recommend, trimmed to what matters for quality.
NEGATIVE = (
    "bright tones, overexposed, static, blurred details, subtitles, worst quality, low quality, "
    "JPEG compression residue, ugly, incomplete, extra fingers, poorly drawn hands, poorly drawn faces, "
    "deformed, disfigured, misshapen limbs, fused fingers, still picture, messy background, walking backwards"
)

vae = AutoencoderKLWan.from_pretrained("/models/wan", subfolder="vae", torch_dtype=torch.float32)
pipe = WanPipeline.from_pretrained("/models/wan", vae=vae, torch_dtype=torch.bfloat16)
pipe.scheduler = UniPCMultistepScheduler.from_config(pipe.scheduler.config, flow_shift=3.0)  # 3.0 suits 480p
pipe.vae.enable_tiling()  # decodes in spatial tiles: same output, a fraction of the memory
# On a 24 GB card the 11 GB text encoder must leave the GPU before the fp32 VAE decodes,
# so there each component visits the GPU only while it runs. Bigger cards keep everything resident.
if torch.cuda.get_device_properties(0).total_memory < 30 * 1024**3:
    pipe.enable_model_cpu_offload()
else:
    pipe.to("cuda")


def _handle(job):
    inp = job.get("input") or {}
    prompt = text_of(inp, "prompt", 2000)
    seconds = int_of(inp, "seconds", 5)
    if not 2 <= seconds <= 5:
        raise InputError("seconds must be 2 to 5")
    aspect = str(inp.get("aspect", "16:9"))
    if aspect not in SIZES:
        raise InputError("unsupported aspect")
    w, h = SIZES[aspect]
    frames = FPS * seconds + 1  # the model needs 4k+1 frames
    seed = seed_of(inp)

    t0 = time.time()
    video = pipe(
        prompt=prompt,
        negative_prompt=NEGATIVE,
        width=w,
        height=h,
        num_frames=frames,
        num_inference_steps=STEPS,
        guidance_scale=5.0,
        generator=torch.Generator("cuda").manual_seed(seed),
    ).frames[0]
    fd, path = tempfile.mkstemp(suffix=".mp4")  # created atomically, unlike mktemp's bare name
    os.close(fd)
    try:
        export_to_video(video, path, fps=FPS)
        with open(path, "rb") as f:
            data = f.read()
    finally:
        os.unlink(path)
    out = {"width": w, "height": h, "frames": frames, "fps": FPS, "seconds": seconds, "seed": seed,
           "ms": int((time.time() - t0) * 1000)}
    out.update(deliver(job, "video.mp4", data, "video"))
    return out


handler = safe(_handle)

if __name__ == "__main__":
    runpod.serverless.start({"handler": handler})
