"""Dictéo — serveur web.

- `GET  /api/voices` : voix installées (Piper, et Supertonic si disponible) (filtrées par langue)
- `POST /api/tts`    : synthèse d'un texte court, renvoie un WAV
- `/`                : le site (fichiers statiques de `static/`)

Variables d'environnement :
- DICTEO_VOICES_DIR      dossier des voix (défaut : ./voices)
- DICTEO_DEFAULT_VOICE   voix par défaut (défaut : fr_FR-siwis-medium)
- DICTEO_VOICES          voix à installer, séparées par des virgules ou des espaces
                         (défaut : fr_FR-siwis-medium,fr_FR-tom-medium)
- DICTEO_LANGUAGE        langue proposée (défaut : fr)
- DICTEO_AUTO_DOWNLOAD   télécharge les voix absentes au démarrage (défaut : 1)
- DICTEO_SUPERTONIC      voix Supertonic 3 activées si le paquet est installé (défaut : 1)
"""

from __future__ import annotations

import inspect
import logging
import os
import re
import asyncio
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from functools import partial
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from typing import Literal

from .supertonic import PREFIX, SupertonicEngine
from .tts import TTSEngine, VoiceInfo, VoiceNotFound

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
SUPERTONIC = _flag("DICTEO_SUPERTONIC", "1")
MAX_TEXT_LENGTH = 2000

_LOGGER = logging.getLogger("dicteo")
if not logging.getLogger().handlers:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s:     %(message)s")

engine = TTSEngine(VOICES_DIR)
supertonic = SupertonicEngine(auto_download=AUTO_DOWNLOAD)
# Supertonic synthétise une requête à la fois : ses requêtes en attente patientent dans ce
# fil dédié, pas dans le pool de threads commun (sinon elles bloqueraient Piper et le site).
supertonic_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="supertonic")
# Signalé quand le chargement de Supertonic est terminé (réussi ou non).
supertonic_loaded = threading.Event()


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


def _all_voices(language: str | None) -> list[VoiceInfo]:
    return engine.list_voices(language) + supertonic.list_voices(language)


def _default_voice_id() -> str | None:
    voices = _all_voices(LANGUAGE)
    if any(v.id == DEFAULT_VOICE for v in voices):
        return DEFAULT_VOICE
    return voices[0].id if voices else None


def _load_supertonic() -> None:
    try:
        supertonic.load()
    finally:
        supertonic_loaded.set()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    _ensure_voices()
    # Préchargement : la première phrase sort tout de suite, quelle que soit la voix choisie.
    for voice in engine.list_voices(LANGUAGE):
        if voice.id in VOICES:
            engine.get_voice(voice.id)
            _LOGGER.info("Voix prête : %s", voice.id)
    if SUPERTONIC:
        # Le modèle Supertonic est gros (téléchargé au premier lancement) : on le charge
        # en arrière-plan pour que le site réponde tout de suite avec les voix Piper.
        threading.Thread(target=_load_supertonic, name="supertonic", daemon=True).start()
    else:
        supertonic_loaded.set()
    if not _default_voice_id():
        _LOGGER.warning("Aucune voix « %s » disponible dans %s", LANGUAGE, VOICES_DIR)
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
    # dictée : le texte est coupé à chaque virgule (Supertonic) ; lecture : aux phrases seulement
    mode: Literal["dictation", "reading"] = "reading"


def _supertonic_status() -> str:
    if not SUPERTONIC:
        return "désactivé"
    if supertonic.ready:
        return "prêt"
    if not supertonic_loaded.is_set():
        return "chargement"
    return "indisponible"


@app.get("/api/health")
def health() -> dict:
    status = _supertonic_status()
    if status == "indisponible":
        status = f"indisponible ({supertonic.error})"
    return {"status": "ok", "voices": len(_all_voices(LANGUAGE)), "supertonic": status}


@app.get("/api/voices")
def voices(lang: str | None = Query(default=None)) -> dict:
    language = lang or LANGUAGE
    return {
        "language": language,
        "default": _default_voice_id(),
        "voices": [v.to_dict() for v in _all_voices(language)],
        "engines": {"supertonic": _supertonic_status()},
    }


@app.post("/api/tts")
async def tts(req: TTSRequest) -> Response:
    text = " ".join(req.text.split())
    if not text:
        raise HTTPException(status_code=422, detail="Texte vide.")
    voice_id = req.voice or _default_voice_id()
    if not voice_id:
        raise HTTPException(status_code=503, detail="Aucune voix n'est installée.")
    try:
        if supertonic.has_voice(voice_id):
            try:
                wav = await asyncio.get_running_loop().run_in_executor(
                    supertonic_executor,
                    partial(
                        supertonic.synthesize,
                        text, voice_id, speed=req.speed, pause=req.pause, phrases=req.mode == "dictation",
                    ),
                )
            except ValueError as exc:  # caractère que le modèle refuse, texte sans rien de lisible
                raise HTTPException(
                    status_code=422, detail=f"Texte impossible à lire avec cette voix : {exc}"
                ) from None
        elif voice_id.startswith(PREFIX):
            if _supertonic_status() == "chargement":
                raise HTTPException(
                    status_code=503,
                    detail="Voix Supertonic en préparation : réessayez dans quelques secondes.",
                )
            raise VoiceNotFound(voice_id)
        else:
            wav = await run_in_threadpool(
                engine.synthesize, text, voice_id,
                length_scale=req.speed, sentence_silence=req.pause, speaker=req.speaker,
            )
    except VoiceNotFound:
        raise HTTPException(status_code=404, detail=f"Voix inconnue : {voice_id}") from None
    return Response(content=wav, media_type="audio/wav", headers={"Cache-Control": "no-store"})


app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")
