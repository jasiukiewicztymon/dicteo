"""Synthèse vocale avec Pocket TTS (Kyutai).

Voix plus naturelles que Piper, mais modèle plus lourd (≈ 440 Mo pour le modèle
français « french ») et calcul plus lent. Facultatif : si le paquet
`pocket-tts` n'est pas installé ou si le modèle ne se charge pas, Dictéo
continue avec les seules voix Piper.

Pocket TTS n'a ni réglage de débit ni silence entre les phrases. On découpe
donc le texte en phrases (et, pour les groupes dictés, à chaque virgule : la
ponctuation dictée « virgule », « point »… est ainsi prononcée à part, après
une vraie pause), on synthétise chaque morceau, on l'étire pour le débit voulu
et on recolle le tout avec des silences.
"""

from __future__ import annotations

import io
import logging
import re
import threading
import wave
from collections import OrderedDict
from collections.abc import Iterable

import numpy as np

from .stretch import time_stretch
from .tts import VoiceInfo, VoiceNotFound

_LOGGER = logging.getLogger(__name__)

PREFIX = "pocket:"
# Nom de modèle Pocket TTS (préfixe) -> code de langue des voix
LANGUAGES = {
    "french": "fr_FR",
    "english": "en_US",
    "german": "de_DE",
    "italian": "it_IT",
    "spanish": "es_ES",
    "portuguese": "pt_PT",
    "dutch": "nl_NL",
}

_SENTENCE_END = ".!?…"
_CLOSERS = "»\"”’)]"
# Silences ajoutés entre les morceaux, en secondes au débit normal. Dans un groupe
# dicté, une vraie pause précède « virgule », « point »… : sans elle, le nom du
# signe se fond dans la phrase (une transcription automatique le prend alors pour
# le signe lui-même). Avec 0,45 s, 79 noms de signe sur 94 étaient reconnus ;
# avec 0,6 s, 84 sur 94.
_GAP_DICTATION = 0.6
_GAP_READING = 0.2


def split_text(text: str, phrases: bool = False) -> list[tuple[str, bool]]:
    """Découpe `text` en morceaux à synthétiser séparément.

    Renvoie des couples (morceau, fin_de_phrase). Toujours coupé après . ! ? … ;
    avec `phrases`, aussi après , ; : (utile pour les groupes dictés).
    """
    marks = re.escape(_SENTENCE_END + (",;:" if phrases else ""))
    # Coupure après une ponctuation suivie d'un espace (pas dans « 3,5 » ni « 10:30 »).
    pattern = rf".+?(?:[{marks}]+[{re.escape(_CLOSERS)}]*(?=\s|$)|$)"
    pieces: list[tuple[str, bool]] = []
    for match in re.finditer(pattern, text, flags=re.S):
        piece = match.group().strip()
        # Morceau sans lettre ni chiffre (guillemet isolé, ponctuation seule) : on l'ignore.
        if not any(c.isalnum() for c in piece):
            continue
        core = piece.rstrip(_CLOSERS + " ")
        pieces.append((piece, bool(core) and core[-1] in _SENTENCE_END))
    return pieces


def trim_silence(audio: np.ndarray, sample_rate: int, before: float = 0.04, after: float = 0.08) -> np.ndarray:
    """Retire les silences du début et de la fin (on gère nous-mêmes les pauses).

    Seuil bas (50 dB sous le maximum) et marges larges : la fin d'un mot est
    souvent faible (« virgu-le ») et ne doit pas être rognée.
    """
    hop = max(1, int(sample_rate * 0.01))
    n = len(audio) // hop
    if n == 0:
        return audio
    rms = np.sqrt(np.mean(audio[: n * hop].reshape(n, hop) ** 2, axis=1))
    voiced = np.flatnonzero(rms > max(rms.max() * 10 ** (-50 / 20), 1e-5))
    if voiced.size == 0:
        return audio[:0]
    start = max(0, voiced[0] * hop - int(before * sample_rate))
    end = min(len(audio), (voiced[-1] + 1) * hop + int(after * sample_rate))
    out = audio[start:end].copy()
    fade = min(len(out) // 2, int(sample_rate * 0.005))
    if fade:
        ramp = np.linspace(0.0, 1.0, fade, dtype=np.float32)
        out[:fade] *= ramp
        out[-fade:] *= ramp[::-1]
    return out


def to_wav(audio: np.ndarray, sample_rate: int) -> bytes:
    pcm = (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2")
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(sample_rate)
        wav_file.writeframes(pcm.tobytes())
    return buffer.getvalue()


class PocketEngine:
    def __init__(self, model: str = "french", voices: Iterable[str] = ("estelle",), cache_size: int = 256):
        self.model_name = model
        self.voice_names = [v for v in voices if v]
        self.language = LANGUAGES.get(model.split("_")[0], "")
        self.cache_size = cache_size
        self.error: str | None = None
        self._model = None
        self._states: dict = {}
        self._lock = threading.Lock()  # le modèle n'accepte qu'une synthèse à la fois
        self._cache: OrderedDict[tuple, bytes] = OrderedDict()
        self._cache_lock = threading.Lock()

    # -- Chargement -------------------------------------------------------------

    def load(self) -> bool:
        """Charge le modèle et les voix (téléchargés au premier lancement)."""
        try:
            from pocket_tts import TTSModel
        except ImportError:
            self.error = "le paquet pocket-tts n'est pas installé"
            _LOGGER.info("Pocket TTS non installé : seules les voix Piper sont proposées.")
            return False
        try:
            _LOGGER.info("Chargement de Pocket TTS (modèle %s)…", self.model_name)
            model = TTSModel.load_model(language=self.model_name)
            states = {name: model.get_state_for_audio_prompt(name) for name in self.voice_names}
        except Exception as exc:  # réseau indisponible, nom de voix inconnu…
            self.error = str(exc)
            _LOGGER.exception("Impossible de charger Pocket TTS (%s)", self.model_name)
            return False
        self._model, self._states = model, states
        _LOGGER.info("Pocket TTS prêt : %s", ", ".join(PREFIX + v for v in states))
        return True

    @property
    def ready(self) -> bool:
        return self._model is not None

    # -- Voix -------------------------------------------------------------------

    def list_voices(self, language: str | None = None) -> list[VoiceInfo]:
        if not self.ready:
            return []
        if language and not self.language.lower().startswith(language.lower()):
            return []
        return [
            VoiceInfo(
                id=PREFIX + name,
                language=self.language,
                name=name,
                quality=self.model_name,
                speakers=1,
                sample_rate=int(self._model.sample_rate),
                engine="pocket",
            )
            for name in self._states
        ]

    def has_voice(self, voice_id: str) -> bool:
        return voice_id.startswith(PREFIX) and voice_id[len(PREFIX) :] in self._states

    # -- Synthèse ---------------------------------------------------------------

    def _generate(self, text: str, state) -> np.ndarray:
        with self._lock:
            audio = self._model.generate_audio(state, text)
        return audio.detach().cpu().numpy().reshape(-1).astype(np.float32)

    def synthesize(
        self,
        text: str,
        voice_id: str,
        speed: float = 1.0,
        pause: float = 0.0,
        phrases: bool = False,
        take: int = 0,
    ) -> bytes:
        """Renvoie un WAV pour `text`. `speed` > 1 ralentit (comme le length_scale de Piper).

        Chaque synthèse est tirée au hasard ; le son est gardé en mémoire par prise :
        un autre numéro de `take` donne une nouvelle prononciation.
        """
        if not self.has_voice(voice_id):
            raise VoiceNotFound(voice_id)
        key = (voice_id, text, round(speed, 3), round(pause, 3), phrases, take)
        with self._cache_lock:
            cached = self._cache.get(key)
            if cached is not None:
                self._cache.move_to_end(key)
                return cached

        state = self._states[voice_id[len(PREFIX) :]]
        sr = int(self._model.sample_rate)
        pieces = split_text(text, phrases) or [(text, True)]
        parts = [np.zeros(int(sr * 0.05), np.float32)]
        for i, (piece, sentence_end) in enumerate(pieces):
            audio = trim_silence(self._generate(piece, state), sr)
            parts.append(time_stretch(audio, speed, sr))
            if i < len(pieces) - 1:
                gap = (_GAP_DICTATION if phrases else _GAP_READING) * speed
                if sentence_end:
                    gap += pause
                parts.append(np.zeros(int(sr * gap), np.float32))
        parts.append(np.zeros(int(sr * 0.1), np.float32))
        data = to_wav(np.concatenate(parts), sr)

        with self._cache_lock:
            self._cache[key] = data
            self._cache.move_to_end(key)
            while len(self._cache) > self.cache_size:
                self._cache.popitem(last=False)
        return data
