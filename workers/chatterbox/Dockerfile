# torch 2.6 matches chatterbox-tts' pin, so pip does not reinstall PyTorch.
FROM pytorch/pytorch:2.6.0-cuda12.4-cudnn9-runtime

WORKDIR /app
ENV HF_HOME=/models PYTHONUNBUFFERED=1
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg libsndfile1 && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Bake the five files the model loads (the repo also holds multilingual weights we do not use).
RUN python -c "from huggingface_hub import hf_hub_download as d; [d('ResembleAI/chatterbox', f) for f in ['ve.safetensors','t3_cfg.safetensors','s3gen.safetensors','tokenizer.json','conds.pt']]"

ENV HF_HUB_OFFLINE=1
COPY wcommon.py handler.py ./
CMD ["python", "-u", "handler.py"]
