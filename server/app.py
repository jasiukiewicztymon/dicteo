"""Dictéo — serveur web.

- `GET  /api/voices` : voix installées, Piper et Pocket TTS (filtrées par langue)
- `POST /api/tts`    : synthèse d'un texte court, renvoie un WAV
- `/`                : le site (fichiers statiques de `static/`)

Variables d'environnement :
- DICTEO_VOICES_DIR      dossier des voix (défaut : ./voices)
- DICTEO_DEFAULT_VOICE   voix par défaut (défaut : fr_FR-siwis-medium)
- DICTEO_VOICES          voix à installer, séparées par des virgules ou des espaces
                         (défaut : fr_FR-siwis-medium,fr_FR-tom-medium)
- DICTEO_LANGUAGE        langue proposée (défaut : fr)
- DICTEO_AUTO_DOWNLOAD   télécharge les voix absentes au démarrage (défaut : 1)
- DICTEO_POCKET          active les voix Pocket TTS si le paquet est installé (défaut : 1)
- DICTEO_POCKET_MODEL    modèle Pocket TTS (défaut : french ; french_24l : plus gros, plus lent)
- DICTEO_POCKET_VOICES   voix Pocket TTS proposées, séparées par des virgules (défaut : estelle)
"""

from __future__ import annotations

import inspect
import logging
import os
import re
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .pocket import PocketEngine
from .tts import TTSEngine, VoiceNotFound

ROOT = Path(__file__).resolve().parent.parent
STATIC_DIR = ROOT / "static"
VOICES_DIR = Path(os.environ.get("DICTEO_VOICES_DIR", ROOT / "voices"))
DEFAULT_VOICE = os.environ.get("DICTEO_DEFAULT_VOICE", "fr_FR-siwis-medium")
# Siwis (voix féminine) et Tom (voix masculine) sont proposées par défaut.
VOICES = list(dict.fromkeys(
    [DEFAULT_VOICE]
    + re.split(r"[,\s]+", os.environ.get("DICTEO_VOICES", "fr_FR-siwis-medium,fr_FR-tom-medium").strip())
))
LANGUAGE = os.environ.get("DICTEO_LANGUAGE", "fr")


def _flag(name: str, default: str) -> bool:
    return os.environ.get(name, default).lower() not in ("0", "false", "no", "")


AUTO_DOWNLOAD = _flag("DICTEO_AUTO_DOWNLOAD", "1")
POCKET_MODEL = os.environ.get("DICTEO_POCKET_MODEL", "french")
POCKET_VOICES = [v for v in re.split(r"[,\s]+", os.environ.get("DICTEO_POCKET_VOICES", "estelle")) if v]
POCKET = _flag("DICTEO_POCKET", "1") and bool(POCKET_VOICES)
MAX_TEXT_LENGTH = 2000

_LOGGER = logging.getLogger("dicteo")
if not logging.getLogger().handlers:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s:     %(message)s")

engine = TTSEngine(VOICES_DIR)
pocket = PocketEngine(POCKET_MODEL, POCKET_VOICES)
# Signalé quand le chargement de Pocket TTS est terminé (réussi ou non).
pocket_loaded = threading.Event()


def _ensure_voices() -> None:
    missing = [v for v in VOICES if not engine.has_voice(v)]
    if not missing:
        return
    if not AUTO_DOWNLOAD:
        _LOGGER.warning(
            "Voix absentes de %s : %s. Téléchargez-les avec : "
            "python -m piper_tts.download_voices --data-dir %s %s",
            VOICES_DIR, ", ".join(missing), VOICES_DIR, " ".join(missing),
        )
        return
    from piper_tts.download_voices import download_voice

    VOICES_DIR.mkdir(parents=True, exist_ok=True)
    for voice_id in missing:
        _LOGGER.info("Téléchargement de la voix %s dans %s…", voice_id, VOICES_DIR)
        try:
            download_voice(voice_id, VOICES_DIR)
        except Exception:  # réseau indisponible, nom inconnu…
            _LOGGER.exception("Impossible de télécharger la voix %s", voice_id)


def _all_voices(language: str | None):
    return engine.list_voices(language) + pocket.list_voices(language)


def _default_voice_id() -> str | None:
    voices = _all_voices(LANGUAGE)
    if any(v.id == DEFAULT_VOICE for v in voices):
        return DEFAULT_VOICE
    return voices[0].id if voices else None


def _load_pocket() -> None:
    try:
        if not AUTO_DOWNLOAD:
            # Pas de téléchargement : le modèle doit déjà être dans le cache Hugging Face.
            os.environ.setdefault("HF_HUB_OFFLINE", "1")
        pocket.load()
    finally:
        pocket_loaded.set()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    _ensure_voices()
    # Préchargement : la première phrase sort tout de suite, quelle que soit la voix choisie.
    for voice in engine.list_voices(LANGUAGE):
        if voice.id in VOICES:
            engine.get_voice(voice.id)
            _LOGGER.info("Voix prête : %s", voice.id)
    if POCKET:
        # Le modèle Pocket TTS est gros (téléchargé au premier lancement) : on le charge
        # en arrière-plan pour que le site réponde tout de suite avec les voix Piper.
        threading.Thread(target=_load_pocket, name="pocket-tts", daemon=True).start()
    else:
        pocket_loaded.set()
    if not engine.list_voices(LANGUAGE):
        _LOGGER.warning("Aucune voix Piper « %s » disponible dans %s", LANGUAGE, VOICES_DIR)
    yield


# Dictéo n'utilise pas la télémétrie OpenTelemetry intégrée aux versions récentes
# de FastAPI ; on la coupe, car certaines combinaisons de versions (FastAPI 0.165
# + opentelemetry-api 1.46) font planter chaque requête.
_telemetry_off = (
    {"telemetry": {"tracing": False, "metrics": False, "logs": False}}
    if "telemetry" in inspect.signature(FastAPI.__init__).parameters
    else {}
)
app = FastAPI(title="Dictéo", lifespan=lifespan, **_telemetry_off)


class TTSRequest(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_TEXT_LENGTH)
    voice: str | None = None
    # length_scale de Piper : 1 = débit normal, 1.5 = 50 % plus lent
    speed: float = Field(default=1.0, ge=0.5, le=3.0)
    # silence ajouté entre les phrases (secondes)
    pause: float = Field(default=0.0, ge=0.0, le=3.0)
    speaker: int | None = Field(default=None, ge=0)
    # « dictation » : groupe de mots avec ponctuation dictée ; « reading » : lecture suivie.
    # Pocket TTS prononce alors chaque signe dicté à part, après une vraie pause.
    mode: Literal["dictation", "reading"] = "reading"
    # Numéro de prise. Pocket TTS tire chaque prononciation au hasard : une autre prise
    # redemande le texte au modèle au lieu de resservir le son gardé en mémoire.
    take: int = Field(default=0, ge=0, le=1000)


def _pocket_status() -> str:
    if not POCKET:
        return "désactivé"
    if pocket.ready:
        return "prêt"
    if not pocket_loaded.is_set():
        return "chargement"
    return f"indisponible ({pocket.error})"


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok", "voices": len(_all_voices(LANGUAGE)), "pocket": _pocket_status()}


@app.get("/api/voices")
def voices(lang: str | None = Query(default=None)) -> dict:
    language = lang or LANGUAGE
    return {
        "language": language,
        "default": _default_voice_id(),
        "voices": [v.to_dict() for v in _all_voices(language)],
    }


@app.post("/api/tts")
def tts(req: TTSRequest) -> Response:
    text = " ".join(req.text.split())
    if not text:
        raise HTTPException(status_code=422, detail="Texte vide.")
    voice_id = req.voice or _default_voice_id()
    if not voice_id:
        raise HTTPException(status_code=503, detail="Aucune voix n'est installée.")
    try:
        if pocket.has_voice(voice_id):
            wav = pocket.synthesize(
                text,
                voice_id,
                speed=req.speed,
                pause=req.pause,
                phrases=req.mode == "dictation",
                take=req.take,
            )
        else:
            wav = engine.synthesize(
                text, voice_id, length_scale=req.speed, sentence_silence=req.pause, speaker=req.speaker
            )
    except VoiceNotFound:
        raise HTTPException(status_code=404, detail=f"Voix inconnue : {voice_id}") from None
    return Response(content=wav, media_type="audio/wav", headers={"Cache-Control": "no-store"})


app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")
