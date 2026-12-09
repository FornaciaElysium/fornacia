# Same base as the other workers, so RunPod hosts and our registry share its layers.
FROM pytorch/pytorch:2.6.0-cuda12.4-cudnn9-runtime

WORKDIR /app
ENV PYTHONUNBUFFERED=1 HF_HOME=/tmp/hf
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Wan 2.1 1.3B, except its text encoder: the 2.1 repo stores umt5-xxl in fp32 (22.7 GB), while the
# 2.2 repo ships the same encoder in bf16 (11.4 GB). The transformer is also stored as bf16 here.
COPY fetch.py to_bf16.py ./
RUN python fetch.py Wan-AI/Wan2.1-T2V-1.3B-Diffusers /models/wan --ignore "text_encoder/*,assets/*,examples/*,*.md,.gitattributes" \
 && python fetch.py Wan-AI/Wan2.2-TI2V-5B-Diffusers /tmp/wan22 --allow "text_encoder/*" \
 && mv /tmp/wan22/text_encoder /models/wan/text_encoder \
 && python to_bf16.py /models/wan/transformer \
 && rm -rf /tmp/hf /tmp/wan22 /models/wan/.cache

ENV HF_HUB_OFFLINE=1
COPY wcommon.py handler.py ./
CMD ["python", "-u", "handler.py"]
