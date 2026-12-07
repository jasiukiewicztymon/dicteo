ARG BASE_IMAGE=python:3.12-slim
FROM ${BASE_IMAGE}

WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Voix françaises téléchargées à la construction de l'image (~60 Mo chacune) :
# Siwis (féminine, par défaut) et Tom (masculine).
# Autres voix : docker build --build-arg VOICES="fr_FR-siwis-medium fr_FR-upmc-medium" .
ARG VOICES="fr_FR-siwis-medium fr_FR-tom-medium"
ARG DEFAULT_VOICE=fr_FR-siwis-medium
RUN mkdir -p voices && python -m piper_tts.download_voices --data-dir voices ${VOICES}

# Voix Supertonic 3 (10 voix, modèle d'environ 400 Mo) téléchargées à la construction.
# Pour s'en passer : docker build --build-arg SUPERTONIC=0 .
ARG SUPERTONIC=1
ENV SUPERTONIC_CACHE_DIR=/app/models/supertonic3
RUN if [ "$SUPERTONIC" = "1" ]; then python -c "from supertonic import TTS; TTS(model='supertonic-3', auto_download=True)"; fi

ENV DICTEO_DEFAULT_VOICE=${DEFAULT_VOICE} DICTEO_VOICES="${VOICES}" DICTEO_AUTO_DOWNLOAD=0 DICTEO_SUPERTONIC=${SUPERTONIC}

COPY server ./server
COPY static ./static

EXPOSE 8000
CMD ["python", "-m", "server", "--host", "0.0.0.0", "--port", "8000"]
