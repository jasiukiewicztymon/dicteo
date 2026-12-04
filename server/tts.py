"""Synthèse vocale avec Piper.

Les voix sont des paires de fichiers `<id>.onnx` + `<id>.onnx.json` rangées dans
un dossier (par défaut `voices/`). Elles sont chargées à la demande puis gardées
en mémoire ; les WAV produits sont mis en cache (LRU) car une dictée répète
souvent les mêmes groupes de mots.
"""

from __future__ import annotations

import io
import json
import logging
import threading
import wave
from collections import OrderedDict
from dataclasses import asdict, dataclass
from pathlib import Path

from piper_tts import PiperVoice, SynthesisConfig

_LOGGER = logging.getLogger(__name__)


@dataclass(frozen=True)
class VoiceInfo:
    id: str
    language: str  # ex. "fr_FR"
    name: str  # ex. "siwis"
    quality: str  # x_low, low, medium, high
    speakers: int
    sample_rate: int
    engine: str = "piper"  # "piper" ou "pocket"

    def to_dict(self) -> dict:
        return asdict(self)


class VoiceNotFound(LookupError):
    pass


class TTSEngine:
    def __init__(self, voices_dir: Path, cache_size: int = 512) -> None:
        self.voices_dir = Path(voices_dir)
        self.cache_size = cache_size
        self._voices: dict[str, PiperVoice] = {}
        self._voice_locks: dict[str, threading.Lock] = {}
        self._load_lock = threading.Lock()
        self._cache: OrderedDict[tuple, bytes] = OrderedDict()
        self._cache_lock = threading.Lock()

    # -- Voix -----------------------------------------------------------------

    def list_voices(self, language: str | None = None) -> list[VoiceInfo]:
        """Voix installées, éventuellement filtrées par préfixe de langue ("fr")."""
        voices: list[VoiceInfo] = []
        if not self.voices_dir.is_dir():
            return voices

        for model_path in sorted(self.voices_dir.glob("*.onnx")):
            config_path = model_path.with_name(model_path.name + ".json")
            if not config_path.is_file():
                continue
            try:
                config = json.loads(config_path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                _LOGGER.warning("Configuration illisible : %s", config_path)
                continue

            voice_id = model_path.stem
            lang_code = (config.get("language") or {}).get("code") or voice_id.split("-")[0]
            parts = voice_id.split("-")
            info = VoiceInfo(
                id=voice_id,
                language=lang_code,
                name=(config.get("dataset") or (parts[1] if len(parts) > 1 else voice_id)),
                quality=(config.get("audio") or {}).get("quality")
                or (parts[2] if len(parts) > 2 else ""),
                speakers=int(config.get("num_speakers") or 1),
                sample_rate=int((config.get("audio") or {}).get("sample_rate") or 22050),
            )
            if language and not info.language.lower().startswith(language.lower()):
                continue
            voices.append(info)
        return voices

    def has_voice(self, voice_id: str) -> bool:
        return any(v.id == voice_id for v in self.list_voices())

    def get_voice(self, voice_id: str) -> PiperVoice:
        voice = self._voices.get(voice_id)
        if voice is not None:
            return voice

        # On ne charge que des voix réellement listées : l'identifiant vient du
        # client, il ne doit jamais servir à construire un chemin arbitraire.
        if not self.has_voice(voice_id):
            raise VoiceNotFound(voice_id)

        with self._load_lock:
            voice = self._voices.get(voice_id)
            if voice is None:
                model_path = self.voices_dir / f"{voice_id}.onnx"
                _LOGGER.info("Chargement de la voix %s", model_path)
                voice = PiperVoice.load(model_path)
                self._voices[voice_id] = voice
                self._voice_locks[voice_id] = threading.Lock()
        return voice

    # -- Synthèse -------------------------------------------------------------

    def synthesize(
        self,
        text: str,
        voice_id: str,
        length_scale: float = 1.0,
        sentence_silence: float = 0.0,
        speaker: int | None = None,
    ) -> bytes:
        """Renvoie un fichier WAV (bytes) pour `text`."""
        key = (voice_id, text, round(length_scale, 3), round(sentence_silence, 3), speaker)
        with self._cache_lock:
            cached = self._cache.get(key)
            if cached is not None:
                self._cache.move_to_end(key)
                return cached

        voice = self.get_voice(voice_id)
        if speaker is not None and not (0 <= speaker < max(1, voice.config.num_speakers)):
            speaker = None

        config = SynthesisConfig(
            speaker_id=speaker,
            length_scale=length_scale,
            sentence_silence=sentence_silence,
        )
        buffer = io.BytesIO()
        # Le phonémiseur espeak-ng n'est pas prévu pour être appelé en parallèle.
        with self._voice_locks[voice_id]:
            with wave.open(buffer, "wb") as wav_file:
                voice.synthesize_wav(text, wav_file, syn_config=config)
        data = buffer.getvalue()

        with self._cache_lock:
            self._cache[key] = data
            self._cache.move_to_end(key)
            while len(self._cache) > self.cache_size:
                self._cache.popitem(last=False)
        return data
