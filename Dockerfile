ARG BASE_IMAGE=python:3.12-slim
FROM ${BASE_IMAGE}

WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Voix française téléchargée à la construction de l'image (~60 Mo).
# Autre voix : docker build --build-arg VOICE=fr_FR-tom-medium .
ARG VOICE=fr_FR-siwis-medium
RUN mkdir -p voices && python -m piper_tts.download_voices --data-dir voices ${VOICE}
ENV DICTEO_DEFAULT_VOICE=${VOICE} DICTEO_AUTO_DOWNLOAD=0

COPY server ./server
COPY static ./static

EXPOSE 8000
CMD ["python", "-m", "server", "--host", "0.0.0.0", "--port", "8000"]
