#!/usr/bin/env bash
# Build a worker image and push it to our private registry.
# usage: workers/build.sh <worker-dir> <tag>
set -euo pipefail
name="$1"; tag="$2"
cd "$(dirname "$0")/$name"
# shared helpers (wcommon.py, to_bf16.py) go into the build context, then are removed again
cp ../common/*.py .
trap 'for f in ../common/*.py; do rm -f "$(basename "$f")"; done' EXIT
. /opt/elysium-gpu/registry/creds
echo "$REG_PASS" | docker login 127.0.0.1:5005 -u "$REG_USER" --password-stdin >/dev/null
img="127.0.0.1:5005/elysium/$name:$tag"
echo "[$(date -u +%T)] build $img"
# Build secrets (never stored in a layer): the HuggingFace read token for gated/token-only repos.
secrets=""
if [ -f /opt/elysium-gpu/registry/external.creds ]; then
  HF_TOKEN=$(. /opt/elysium-gpu/registry/external.creds; echo "$HF_TOKEN")
  export HF_TOKEN
  [ -n "$HF_TOKEN" ] && secrets="--secret id=hf_token,env=HF_TOKEN"
fi
# shellcheck disable=SC2086
nice -n 10 docker build $secrets -t "$img" .
echo "[$(date -u +%T)] push $img"
docker push "$img"
docker image inspect "$img" --format 'size={{.Size}}'
echo "[$(date -u +%T)] done. RunPod image: registry.2-24-205-219.sslip.io/elysium/$name:$tag"
