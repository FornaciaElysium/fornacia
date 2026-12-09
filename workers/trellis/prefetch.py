"""Bake the models TRELLIS would otherwise download at run time (build step, CPU only)."""
import time

import torch


def retry(fn, what):
    for attempt in range(1, 9):
        try:
            return fn()
        except Exception as e:
            print(f"{what}: attempt {attempt} failed: {str(e)[:200]}")
            if attempt == 8:
                raise
            time.sleep(15 * attempt)


# DINOv2 code into $TORCH_HOME/hub/facebookresearch_dinov2_main, weights into hub/checkpoints
retry(lambda: torch.hub.load("facebookresearch/dinov2", "dinov2_vitl14_reg", pretrained=True, trust_repo=True), "dinov2")

# background removal model into $U2NET_HOME
import rembg  # noqa: E402

retry(lambda: rembg.new_session("u2net"), "u2net")
print("prefetch ok")
