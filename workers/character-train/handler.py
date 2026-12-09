"""RunPod Serverless worker: train a Z-Image-Turbo LoRA (a "character") with ai-toolkit.

Input  (from the gateway):
  {"images": [https URL, ...] (5 to 30 training pictures, signed links to our gateway),
   "trigger": str (the word that calls the character up, ^[a-z][a-z0-9]{5,15}$),
   "kind": "subject" | "style",
   "classWord": str? (what a subject is, "woman" or "copper robot"; written after the trigger in captions),
   "steps": int (500 to 3000)}
Output: lora.safetensors and preview.jpg are uploaded to the gateway, plus {"steps", "images", "ms"}.

The training images live only in this job's temporary folder and are deleted when it ends.
"""
import io
import json
import os
import re
import shutil
import subprocess
import time

import runpod
from PIL import Image, ImageOps

from wcommon import InputError, deliver, fetch_public, safe

TOOLKIT = os.environ.get("AITK_DIR", "/app/ai-toolkit")
MODEL = os.environ.get("ZIMAGE_DIR", "/models/zimage")
ADAPTER = os.environ.get("ZIMAGE_ADAPTER", "/models/adapter/zimage_turbo_training_adapter_v2.safetensors")
WORK = "/tmp/train"
TRIGGER_RE = re.compile(r"^[a-z][a-z0-9]{5,15}$")
CLASS_WORD_RE = re.compile(r"^[a-z][a-z -]{1,28}[a-z]$")  # what a subject is: "woman", "copper robot"
MIN_IMAGES, MAX_IMAGES = 5, 30
MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_SIDE = 1536
TRAIN_TIMEOUT_S = 80 * 60  # 1000 steps take about 45 min on the slowest GPU of the pool (A40)
RANK = 16
# Twice ai-toolkit's default: measured on Z-Image Turbo, the subject holds at strength 1.0 within
# 500 steps, where 1e-4 had not taken after 1500.
LR = 2e-4

CAPTION = {"subject": "a photo of [trigger]", "style": "an image in the style of [trigger]"}
PREVIEW = {
    "subject": "a portrait photo of [trigger], soft window light, detailed, sharp focus",
    "style": "a lighthouse on a cliff at dusk, in the style of [trigger]",
}


def _images(urls):
    if not isinstance(urls, list) or not MIN_IMAGES <= len(urls) <= MAX_IMAGES:
        raise InputError(f"between {MIN_IMAGES} and {MAX_IMAGES} training images are needed")
    out = []
    for i, url in enumerate(urls):
        data = fetch_public(url, MAX_IMAGE_BYTES, f"training image {i + 1}")
        try:
            im = Image.open(io.BytesIO(data))
            im.verify()  # structure check; reopen to decode
            im = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")
        except Exception:
            raise InputError(f"training image {i + 1} is not a readable picture")
        if min(im.size) < 256:
            raise InputError(f"training image {i + 1} is smaller than 256 px")
        im.thumbnail((MAX_SIDE, MAX_SIDE), Image.LANCZOS)
        out.append(im)
    return out


def _caption(kind, class_word):
    """Captions name the trigger with the plain word for what it is, so that a busy prompt
    ("... riding a bicycle") still draws the subject and not a generic person."""
    if kind == "subject" and class_word:
        return f"a photo of [trigger] {class_word}", f"a portrait photo of [trigger] {class_word}, soft window light, detailed, sharp focus"
    return CAPTION[kind], PREVIEW[kind]


def _config(name, dataset, out_dir, trigger, kind, steps, class_word=None):
    caption, preview = _caption(kind, class_word)
    return {
        "job": "extension",
        "config": {
            "name": name,
            "process": [
                {
                    "type": "diffusion_trainer",
                    "training_folder": out_dir,
                    "sqlite_db_path": os.path.join(WORK, "aitk.db"),
                    "device": "cuda",
                    "trigger_word": trigger,
                    "performance_log_every": 50,
                    # rank 16: half the file of 32 (about 85 MB), which every image worker downloads once
                    "network": {"type": "lora", "linear": RANK, "linear_alpha": RANK},
                    "save": {"dtype": "bf16", "save_every": steps, "max_step_saves_to_keep": 1, "save_format": "diffusers", "push_to_hub": False},
                    "datasets": [
                        {
                            "folder_path": dataset,
                            "default_caption": caption,
                            "caption_ext": "txt",
                            "caption_dropout_rate": 0.05,
                            "cache_latents_to_disk": True,
                            "resolution": [512, 768, 1024],
                            "num_repeats": 1,
                        }
                    ],
                    "train": {
                        "batch_size": 1,
                        "steps": steps,
                        "gradient_accumulation": 1,
                        "train_unet": True,
                        "train_text_encoder": False,
                        "gradient_checkpointing": True,
                        "noise_scheduler": "flowmatch",
                        "optimizer": "adamw8bit",
                        "timestep_type": "weighted",
                        "content_or_style": "balanced" if kind == "subject" else "style",
                        "optimizer_params": {"weight_decay": 1e-4},
                        "unload_text_encoder": False,
                        "cache_text_embeddings": False,
                        "lr": LR,
                        "dtype": "bf16",
                        "skip_first_sample": True,
                        "disable_sampling": False,
                    },
                    "model": {
                        "name_or_path": MODEL,
                        "arch": "zimage",
                        "assistant_lora_path": ADAPTER,
                        "quantize": True,
                        "qtype": "qfloat8",
                        "quantize_te": True,
                        "qtype_te": "qfloat8",
                        "low_vram": False,
                    },
                    "sample": {
                        "sampler": "flowmatch",
                        "sample_every": steps,
                        "width": 1024,
                        "height": 1024,
                        "samples": [{"prompt": preview}],
                        "seed": 42,
                        "walk_seed": False,
                        "guidance_scale": 1,
                        "sample_steps": 9,
                    },
                }
            ],
        },
        "meta": {"name": name, "version": "1.0"},
    }


def _newest(folder, exts):
    found = []
    for root, dirs, files in os.walk(folder):
        # ai-toolkit writes small copies of its samples into .thumbs, after the full-size ones
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        for f in files:
            if f.lower().endswith(exts):
                p = os.path.join(root, f)
                found.append((os.path.getmtime(p), p))
    return max(found)[1] if found else None


def _handle(job):
    inp = job.get("input") or {}
    trigger = str(inp.get("trigger") or "")
    if not TRIGGER_RE.match(trigger):
        raise InputError("bad trigger word")
    kind = str(inp.get("kind") or "subject")
    if kind not in CAPTION:
        raise InputError("kind must be subject or style")
    class_word = inp.get("classWord")
    if class_word is not None and (not isinstance(class_word, str) or not CLASS_WORD_RE.match(class_word)):
        raise InputError("bad class word")
    try:
        steps = int(inp.get("steps", 1000))
    except (TypeError, ValueError):
        raise InputError("steps must be an integer")
    if not 500 <= steps <= 3000:
        raise InputError("steps must be 500 to 3000")

    t0 = time.time()
    shutil.rmtree(WORK, ignore_errors=True)  # a worker is reused between jobs: start clean
    dataset = os.path.join(WORK, "dataset")
    out_dir = os.path.join(WORK, "output")
    os.makedirs(dataset)
    os.makedirs(out_dir)
    try:
        for i, im in enumerate(_images(inp.get("images"))):
            im.save(os.path.join(dataset, f"{i:02d}.jpg"), quality=95)

        cfg_path = os.path.join(WORK, "config.json")
        with open(cfg_path, "w") as f:
            json.dump(_config("character", dataset, out_dir, trigger, kind, steps, class_word), f)
        env = dict(os.environ, HF_HUB_OFFLINE="1", NO_ALBUMENTATIONS_UPDATE="1")
        print(f"training {steps} steps on {len(os.listdir(dataset))} images", flush=True)
        proc = subprocess.run(
            ["python", "run.py", cfg_path],
            cwd=TOOLKIT,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            timeout=TRAIN_TIMEOUT_S,
        )
        log = proc.stdout or ""
        # the worker log keeps the end of the trainer's output; the user only sees a short reason
        print(log[-20000:], flush=True)
        if proc.returncode != 0:
            raise RuntimeError(f"trainer exited with {proc.returncode}")
        lora = _newest(out_dir, (".safetensors",))
        if not lora:
            raise RuntimeError("trainer produced no LoRA")
        preview = _newest(out_dir, (".jpg", ".jpeg", ".png", ".webp"))

        out = {"steps": steps, "images": len(os.listdir(dataset)) // 1, "ms": int((time.time() - t0) * 1000)}
        with open(lora, "rb") as f:
            out.update(deliver(job, "lora.safetensors", f.read(), "lora"))
        if preview:
            buf = io.BytesIO()
            Image.open(preview).convert("RGB").save(buf, format="JPEG", quality=92)
            out.update(deliver(job, "preview.jpg", buf.getvalue(), "preview"))
        return out
    finally:
        shutil.rmtree(WORK, ignore_errors=True)


handler = safe(_handle)

if __name__ == "__main__":
    runpod.serverless.start({"handler": handler})
