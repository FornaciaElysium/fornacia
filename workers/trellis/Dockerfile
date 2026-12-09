# TRELLIS (MIT, Microsoft) image-to-3D. Built on the PyTorch/CUDA pair its extensions support.
# The build host has no GPU: CUDA extensions are compiled for the listed architectures
# (A100/A6000/3090/4090/L40S/H100), nothing is compiled at run time.
FROM pytorch/pytorch:2.4.0-cuda12.1-cudnn9-devel

ENV DEBIAN_FRONTEND=noninteractive PYTHONUNBUFFERED=1 \
    TORCH_CUDA_ARCH_LIST="8.0;8.6;8.9;9.0" MAX_JOBS=2 \
    TORCH_HOME=/models/torch TORCH_EXTENSIONS_DIR=/models/torch_ext U2NET_HOME=/models/u2net HF_HOME=/tmp/hf \
    ATTN_BACKEND=xformers SPCONV_ALGO=native
RUN apt-get update && apt-get install -y --no-install-recommends git libgl1 libglib2.0-0 libegl1 libgomp1 \
 && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
 && pip install --no-cache-dir git+https://github.com/EasternJournalist/utils3d.git@9a4eb15e4021b67b12c460c7057d642626897ec8 \
 && pip install --no-cache-dir xformers==0.0.27.post2 --index-url https://download.pytorch.org/whl/cu121 \
 && pip install --no-cache-dir spconv-cu120 \
 && pip install --no-cache-dir kaolin -f https://nvidia-kaolin.s3.us-east-2.amazonaws.com/torch-2.4.0_cu121.html

# CUDA extensions: rasterisers used to bake textures onto the mesh
RUN mkdir -p /tmp/ext \
 && git clone https://github.com/NVlabs/nvdiffrast.git /tmp/ext/nvdiffrast \
 && pip install --no-cache-dir --no-build-isolation /tmp/ext/nvdiffrast \
 && git clone --recurse-submodules https://github.com/JeffreyXiang/diffoctreerast.git /tmp/ext/diffoctreerast \
 && pip install --no-cache-dir --no-build-isolation /tmp/ext/diffoctreerast \
 && git clone https://github.com/autonomousvision/mip-splatting.git /tmp/ext/mip \
 && pip install --no-cache-dir --no-build-isolation /tmp/ext/mip/submodules/diff-gaussian-rasterization/ \
 && rm -rf /tmp/ext

# TRELLIS itself, pinned; DINOv2 is loaded from the baked copy instead of GitHub at every cold start
RUN git clone https://github.com/microsoft/TRELLIS.git /opt/trellis \
 && cd /opt/trellis && git checkout 193e0502b5cb3eb5997ec457d5340e95d09b158e \
 && sed -i "s|torch.hub.load('facebookresearch/dinov2', name, pretrained=True)|torch.hub.load('/models/torch/hub/facebookresearch_dinov2_main', name, source='local', pretrained=True)|" trellis/pipelines/trellis_image_to_3d.py \
 && grep -q "source='local'" trellis/pipelines/trellis_image_to_3d.py
ENV PYTHONPATH=/opt/trellis

# Weights: TRELLIS, DINOv2 (code + checkpoint) and the background-removal model
COPY fetch.py prefetch.py ./
RUN python fetch.py microsoft/TRELLIS-image-large /models/trellis --ignore "*.md,.gitattributes" \
 && python prefetch.py \
 && rm -rf /tmp/hf /models/trellis/.cache

# Current nvdiffrast builds its CUDA plugin at install time; check that it loads.
RUN python -c "import torch, nvdiffrast.torch as dr; print('nvdiffrast ok', dr.RasterizeCudaContext.__name__)"
# trellis.pipelines imports open3d (for its text-to-3D pipeline) even though we only run image-to-3D.
# FlexiCubes (mesh extraction) is a git submodule of TRELLIS, so fetch it at the pinned commit.
RUN pip install --no-cache-dir open3d==0.19.0 \
 && cd /opt/trellis && git submodule update --init --recursive \
 && test -f trellis/representations/mesh/flexicubes/flexicubes.py
# Fail the build, not the first job, if anything is missing. Every import is tried, so one
# build shows every problem at once.
COPY check_imports.py ./
RUN python check_imports.py

WORKDIR /app
COPY wcommon.py handler.py ./
CMD ["python", "-u", "handler.py"]
