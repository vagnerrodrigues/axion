# Voz local da assistente (ADR-035): Kyutai Pocket TTS em CPU, API no formato OpenAI.
# Código MIT; modelo CC BY 4.0 (Kyutai); voz "anna" a partir do corpus VCTK (CC BY 4.0).
# Os modelos entram na imagem: subir o serviço não depende de internet.
FROM python:3.12-slim-bookworm
ARG TORCH_INDEX=https://download.pytorch.org/whl/cpu
ENV HF_HOME=/opt/hf PIP_NO_CACHE_DIR=1 MALLOC_ARENA_MAX=2
# torch só de CPU (o do PyPI traz a CUDA, vários GB)
RUN pip install torch --index-url "$TORCH_INDEX" \
 && pip install "pocket-tts==4.0.1" "tokenizers>=0.21,<0.22" "num2words==0.5.14" \
 && useradd --system tts
WORKDIR /app
COPY server.py .
RUN python server.py --check && python server.py --download
ENV HF_HUB_OFFLINE=1
USER tts
EXPOSE 8880
CMD ["python", "server.py"]
