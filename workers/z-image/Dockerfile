# Same base as the other workers, so RunPod hosts and our registry share its layers.
FROM pytorch/pytorch:2.6.0-cuda12.4-cudnn9-runtime

WORKDIR /app
ENV PYTHONUNBUFFERED=1 HF_HOME=/tmp/hf
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Bake the weights; the transformer ships in fp32, stored here as bf16 (half the size, same output).
COPY fetch.py to_bf16.py ./
RUN python fetch.py Tongyi-MAI/Z-Image-Turbo /models/zimage --ignore "assets/*,*.md,.gitattributes" \
 && python to_bf16.py /models/zimage/transformer \
 && rm -rf /tmp/hf /models/zimage/.cache

ENV HF_HUB_OFFLINE=1
# The base image ships jinja2 3.1.5; the Qwen3 chat template needs 3.1.6 or newer.
# Installed here, after the weights, so that changing it never invalidates the 20 GB layer.
RUN pip install --no-cache-dir "jinja2>=3.1.6" \
 && python -c "from transformers import AutoTokenizer as T; t=T.from_pretrained('/models/zimage/tokenizer'); t.apply_chat_template([{'role':'user','content':'hi'}], tokenize=False, add_generation_prompt=True); print('chat template ok')"
# Characters (LoRAs) load through peft. Also after the weights, for the same reason.
RUN pip install --no-cache-dir "peft>=0.17,<1"
COPY wcommon.py handler.py ./
CMD ["python", "-u", "handler.py"]
