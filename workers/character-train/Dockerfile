# Character training: ostris/ai-toolkit (MIT) training a LoRA for Z-Image-Turbo (Apache-2.0).
# PyTorch 2.8 / CUDA 12.8: the stack ai-toolkit was tested with for this worker; the endpoint asks for CUDA >= 12.8.
FROM pytorch/pytorch:2.8.0-cuda12.8-cudnn9-runtime

WORKDIR /app
ENV PYTHONUNBUFFERED=1 HF_HOME=/tmp/hf PIP_NO_CACHE_DIR=1 DEBIAN_FRONTEND=noninteractive
# git for pip's git requirements; libGL and glib for OpenCV, which ai-toolkit imports
RUN apt-get update && apt-get install -y --no-install-recommends git libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*

# Weights first: the biggest layer, and the one that changes least.
RUN pip install "huggingface_hub>=0.34,<2" safetensors
COPY fetch.py to_bf16.py ./
RUN python fetch.py Tongyi-MAI/Z-Image-Turbo /models/zimage --ignore "assets/*,*.md,.gitattributes" \
 && python to_bf16.py /models/zimage/transformer \
 && python fetch.py ostris/zimage_turbo_training_adapter /models/adapter --allow "zimage_turbo_training_adapter_v2.safetensors" \
 && rm -rf /tmp/hf /models/zimage/.cache /models/adapter/.cache

# ai-toolkit at a pinned commit. torchcodec (audio/video datasets) is left out: images only here.
ARG AITK_COMMIT=43cf835da9f97e38074dedde38179063e69a9869
RUN git clone https://github.com/ostris/ai-toolkit.git /app/ai-toolkit \
 && cd /app/ai-toolkit && git checkout "$AITK_COMMIT" && rm -rf .git ui \
 && grep -v -E "^torchcodec" requirements_base.txt > /tmp/req_base.txt \
 && sed "s#-r requirements_base.txt#-r /tmp/req_base.txt#" requirements.txt > /tmp/req.txt \
 && pip install -r /tmp/req.txt "runpod>=1.7" \
 && python -c "import torch, diffusers, transformers, optimum.quanto; print('torch', torch.__version__, 'diffusers', diffusers.__version__)"

ENV HF_HUB_OFFLINE=1 NO_ALBUMENTATIONS_UPDATE=1
COPY wcommon.py handler.py ./
CMD ["python", "-u", "handler.py"]
