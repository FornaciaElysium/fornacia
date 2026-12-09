"""Download a HuggingFace repo for baking into an image, gently and through network hiccups.

The build server is shared and its outbound IPv4 drops now and then, so: plain HTTPS downloads
(no many-connection Xet transfer), at most two files at a time, and long retries. Files already
complete in <local_dir> are skipped on a retry, so each attempt resumes.
usage: python fetch.py <repo> <local_dir> [--allow p1,p2] [--ignore p1,p2]
"""
import argparse
import os
import time

os.environ["HF_HUB_DISABLE_XET"] = "1"
os.environ.setdefault("HF_HUB_DOWNLOAD_TIMEOUT", "60")
from huggingface_hub import snapshot_download  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("repo")
ap.add_argument("local_dir")
ap.add_argument("--allow", default="")
ap.add_argument("--ignore", default="")
a = ap.parse_args()
split = lambda s: [x for x in s.split(",") if x] or None

ATTEMPTS = 20
for attempt in range(1, ATTEMPTS + 1):
    try:
        snapshot_download(a.repo, local_dir=a.local_dir, allow_patterns=split(a.allow), ignore_patterns=split(a.ignore), max_workers=2)
        print(f"{a.repo}: downloaded")
        break
    except Exception as e:  # network errors surface as many different types
        print(f"{a.repo}: attempt {attempt} failed: {str(e)[:200]}")
        if attempt == ATTEMPTS:
            raise SystemExit(1)
        time.sleep(min(120, 15 * attempt))
