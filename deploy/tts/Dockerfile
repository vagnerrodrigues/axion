# Voz local da assistente (ADR-035): Supertonic 3 em CPU, API no formato OpenAI.
# Código MIT; modelo OpenRAIL-M. O modelo entra na imagem: subir o serviço não depende de internet.
FROM python:3.12-slim-bookworm
ENV SUPERTONIC_CACHE_DIR=/opt/supertonic PIP_NO_CACHE_DIR=1
RUN pip install "supertonic[serve]==1.3.1" && supertonic download && useradd --system tts
ENV HF_HUB_OFFLINE=1
USER tts
EXPOSE 8880
CMD ["supertonic", "serve", "--host", "0.0.0.0", "--port", "8880"]
