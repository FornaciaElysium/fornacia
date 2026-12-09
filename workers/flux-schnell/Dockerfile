# Same base as the other workers, so RunPod hosts and our registry share its layers.
FROM pytorch/pytorch:2.6.0-cuda12.4-cudnn9-runtime

WORKDIR /app
ENV PYTHONUNBUFFERED=1 HF_HOME=/tmp/hf
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# FLUX.1 [schnell] (Apache-2.0). The Hub asks for a read token; it is passed as a build secret
# (docker build --secret id=hf_token,...), so it never lands in an image layer.
# One layer per large file keeps every layer under 10 GB (faster, resumable pulls). The repo's
# single-file checkpoint (flux1-schnell.safetensors, a duplicate of transformer/) is skipped.
COPY fetch.py ./
ARG R=black-forest-labs/FLUX.1-schnell
RUN --mount=type=secret,id=hf_token HF_TOKEN="$(cat /run/secrets/hf_token)" python fetch.py $R /models/flux \
      --allow "model_index.json,scheduler/*,tokenizer/*,tokenizer_2/*,vae/*,text_encoder/*,transformer/config.json,transformer/*.index.json,text_encoder_2/config.json,text_encoder_2/*.index.json" \
 && rm -rf /tmp/hf /models/flux/.cache
RUN --mount=type=secret,id=hf_token HF_TOKEN="$(cat /run/secrets/hf_token)" python fetch.py $R /models/flux --allow "text_encoder_2/*.safetensors" \
 && rm -rf /tmp/hf /models/flux/.cache
RUN --mount=type=secret,id=hf_token HF_TOKEN="$(cat /run/secrets/hf_token)" python fetch.py $R /models/flux --allow "transformer/diffusion_pytorch_model-00001-of-00003.safetensors" \
 && rm -rf /tmp/hf /models/flux/.cache
RUN --mount=type=secret,id=hf_token HF_TOKEN="$(cat /run/secrets/hf_token)" python fetch.py $R /models/flux --allow "transformer/diffusion_pytorch_model-00002-of-00003.safetensors" \
 && rm -rf /tmp/hf /models/flux/.cache
RUN --mount=type=secret,id=hf_token HF_TOKEN="$(cat /run/secrets/hf_token)" python fetch.py $R /models/flux --allow "transformer/diffusion_pytorch_model-00003-of-00003.safetensors" \
 && rm -rf /tmp/hf /models/flux/.cache \
 && python -c "import json,os; i=json.load(open('/models/flux/transformer/diffusion_pytorch_model.safetensors.index.json')); m=[f for f in set(i['weight_map'].values()) if not os.path.exists('/models/flux/transformer/'+f)]; assert not m, m; print('transformer complete')"

ENV HF_HUB_OFFLINE=1
COPY wcommon.py handler.py ./
CMD ["python", "-u", "handler.py"]
