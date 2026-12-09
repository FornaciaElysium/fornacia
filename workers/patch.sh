#!/usr/bin/env bash
# Code-only update: a new tag = an image already in our registry + the current .py files.
# Seconds instead of a full rebuild, and RunPod hosts that hold the old tag pull only this small layer.
# (Full builds lose their cache when the host's nightly Docker cleanup runs, 00:00 UTC.)
# usage: workers/patch.sh <worker-dir> <from-tag> <new-tag>
set -euo pipefail
name="$1"; from="$2"; tag="$3"
cd "$(dirname "$0")/$name"
cp ../common/*.py .
trap 'for f in ../common/*.py; do rm -f "$(basename "$f")"; done' EXIT
. /opt/elysium-gpu/registry/creds
echo "$REG_PASS" | docker login 127.0.0.1:5005 -u "$REG_USER" --password-stdin >/dev/null
base="127.0.0.1:5005/elysium/$name:$from"
img="127.0.0.1:5005/elysium/$name:$tag"
files=$(ls handler.py wcommon.py 2>/dev/null | tr '\n' ' ')
echo "[$(date -u +%T)] $img = $base + $files"
printf 'FROM %s\nCOPY %s./\n' "$base" "$files" | nice -n 10 docker build --push -t "$img" -f - .
echo "[$(date -u +%T)] done. RunPod image: registry.2-24-205-219.sslip.io/elysium/$name:$tag"
