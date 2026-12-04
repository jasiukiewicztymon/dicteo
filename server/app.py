"""Dictéo — serveur web.

- `GET  /api/voices` : voix Piper installées (filtrées par langue)
- `POST /api/tts`    : synthèse d'un texte court, renvoie un WAV
- `/`                : le site (fichiers statiques de `static/`)

Variables d'environnement :
- DICTEO_VOICES_DIR      dossier des voix (défaut : ./voices)
- DICTEO_DEFAULT_VOICE   voix par défaut (défaut : fr_FR-siwis-medium)
- DICTEO_LANGUAGE        langue proposée (défaut : fr)
- DICTEO_AUTO_DOWNLOAD   télécharge la voix par défaut si absente (défaut : 1)
"""

from __future__ import annotations

import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .tts import TTSEngine, VoiceNotFound

ROOT = Path(__file__).resolve().parent.parent
STATIC_DIR = ROOT / "static"
VOICES_DIR = Path(os.environ.get("DICTEO_VOICES_DIR", ROOT / "voices"))
DEFAULT_VOICE = os.environ.get("DICTEO_DEFAULT_VOICE", "fr_FR-siwis-medium")
LANGUAGE = os.environ.get("DICTEO_LANGUAGE", "fr")
AUTO_DOWNLOAD = os.environ.get("DICTEO_AUTO_DOWNLOAD", "1").lower() not in ("0", "false", "no")
MAX_TEXT_LENGTH = 2000

_LOGGER = logging.getLogger("dicteo")
if not logging.getLogger().handlers:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s:     %(message)s")

engine = TTSEngine(VOICES_DIR)


def _ensure_default_voice() -> None:
    if engine.has_voice(DEFAULT_VOICE):
        return
    if not AUTO_DOWNLOAD:
        _LOGGER.warning(
            "Voix %s absente de %s. Téléchargez-la avec : "
            "python -m piper_tts.download_voices --data-dir %s %s",
            DEFAULT_VOICE, VOICES_DIR, VOICES_DIR, DEFAULT_VOICE,
        )
        return
    from piper_tts.download_voices import download_voice

    _LOGGER.info("Téléchargement de la voix %s dans %s…", DEFAULT_VOICE, VOICES_DIR)
    VOICES_DIR.mkdir(parents=True, exist_ok=True)
    try:
        download_voice(DEFAULT_VOICE, VOICES_DIR)
    except Exception:  # réseau indisponible, nom inconnu…
        _LOGGER.exception("Impossible de télécharger la voix %s", DEFAULT_VOICE)


def _default_voice_id() -> str | None:
    voices = engine.list_voices(LANGUAGE)
    if any(v.id == DEFAULT_VOICE for v in voices):
        return DEFAULT_VOICE
    return voices[0].id if voices else None


@asynccontextmanager
async def lifespan(_app: FastAPI):
    _ensure_default_voice()
    default = _default_voice_id()
    if default:
        engine.get_voice(default)  # préchargement : la première phrase sort tout de suite
        _LOGGER.info("Voix prête : %s", default)
    else:
        _LOGGER.warning("Aucune voix « %s » disponible dans %s", LANGUAGE, VOICES_DIR)
    yield


app = FastAPI(title="Dictéo", lifespan=lifespan)


class TTSRequest(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_TEXT_LENGTH)
    voice: str | None = None
    # length_scale de Piper : 1 = débit normal, 1.5 = 50 % plus lent
    speed: float = Field(default=1.0, ge=0.5, le=3.0)
    # silence ajouté entre les phrases (secondes)
    pause: float = Field(default=0.0, ge=0.0, le=3.0)
    speaker: int | None = Field(default=None, ge=0)


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok", "voices": len(engine.list_voices(LANGUAGE))}


@app.get("/api/voices")
def voices(lang: str | None = Query(default=None)) -> dict:
    language = lang or LANGUAGE
    return {
        "language": language,
        "default": _default_voice_id(),
        "voices": [v.to_dict() for v in engine.list_voices(language)],
    }


@app.post("/api/tts")
def tts(req: TTSRequest) -> Response:
    text = " ".join(req.text.split())
    if not text:
        raise HTTPException(status_code=422, detail="Texte vide.")
    voice_id = req.voice or _default_voice_id()
    if not voice_id:
        raise HTTPException(status_code=503, detail="Aucune voix Piper n'est installée.")
    try:
        wav = engine.synthesize(
            text, voice_id, length_scale=req.speed, sentence_silence=req.pause, speaker=req.speaker
        )
    except VoiceNotFound:
        raise HTTPException(status_code=404, detail=f"Voix inconnue : {voice_id}") from None
    return Response(content=wav, media_type="audio/wav", headers={"Cache-Control": "no-store"})


app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")
