"""Convert a folder of fp32 .safetensors weights to bf16 in place, re-sharded into <=2 GB files.

Streams one tensor at a time (memory stays near one output shard), so it is safe to run inside a
docker build on a small server. Usage: python to_bf16.py <model_subfolder>
"""
import glob
import json
import os
import sys

import torch
from safetensors import safe_open
from safetensors.torch import save_file

MAX_SHARD = 2 * 1024**3


def main(d):
    idx = glob.glob(os.path.join(d, "*.safetensors.index.json"))
    if idx:
        base = os.path.basename(idx[0])[: -len(".safetensors.index.json")]
        shards = sorted({os.path.join(d, f) for f in json.load(open(idx[0]))["weight_map"].values()})
    else:
        files = glob.glob(os.path.join(d, "*.safetensors"))
        if len(files) != 1:
            raise SystemExit(f"{d}: expected one .safetensors file or an index")
        base = os.path.basename(files[0])[: -len(".safetensors")]
        shards = files

    out, cur, cur_bytes, weight_map, total = [], {}, 0, {}, 0

    def flush():
        nonlocal cur, cur_bytes
        if cur:
            path = os.path.join(d, f"{base}.bf16-tmp-{len(out):05d}.safetensors")
            save_file(cur, path, metadata={"format": "pt"})
            out.append((path, list(cur.keys())))
            cur, cur_bytes = {}, 0

    for s in shards:
        with safe_open(s, "pt") as f:
            for k in f.keys():
                t = f.get_tensor(k)
                if t.dtype == torch.float32:
                    t = t.to(torch.bfloat16)
                t = t.contiguous()
                n = t.numel() * t.element_size()
                if cur_bytes + n > MAX_SHARD:
                    flush()
                cur[k] = t
                cur_bytes += n
                total += n
        os.remove(s)
    flush()

    for p in idx:
        os.remove(p)
    for i, (path, keys) in enumerate(out):
        name = f"{base}-{i + 1:05d}-of-{len(out):05d}.safetensors"
        os.rename(path, os.path.join(d, name))
        for k in keys:
            weight_map[k] = name
    with open(os.path.join(d, f"{base}.safetensors.index.json"), "w") as f:
        json.dump({"metadata": {"total_size": total}, "weight_map": weight_map}, f)
    print(f"{d}: {len(out)} bf16 shards, {total / 1e9:.1f} GB")


if __name__ == "__main__":
    main(sys.argv[1])
