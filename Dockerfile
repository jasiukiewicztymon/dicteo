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
ENV DICTEO_DEFAULT_VOICE=${DEFAULT_VOICE} DICTEO_VOICES="${VOICES}" DICTEO_AUTO_DOWNLOAD=0

# Pocket TTS (voix Estelle, plus naturelle) : modèle téléchargé à la construction (~440 Mo).
# Modèle plus gros : --build-arg POCKET_MODEL=french_24l ; sans Pocket TTS : --build-arg POCKET_VOICES=
ARG POCKET_MODEL=french
ARG POCKET_VOICES=estelle
ENV HF_HOME=/app/hf-cache
RUN if [ -n "${POCKET_VOICES}" ]; then \
      python -c "import sys; from pocket_tts import TTSModel; \
m = TTSModel.load_model(language=sys.argv[1]); \
[m.get_state_for_audio_prompt(v) for v in sys.argv[2].split(',')]" "${POCKET_MODEL}" "${POCKET_VOICES}"; \
    fi
ENV DICTEO_POCKET_MODEL=${POCKET_MODEL} DICTEO_POCKET_VOICES="${POCKET_VOICES}"

COPY server ./server
COPY static ./static

EXPOSE 8000
CMD ["python", "-m", "server", "--host", "0.0.0.0", "--port", "8000"]
