"""Synthèse vocale avec Supertonic 3 (Supertone).

Voix plus naturelles que Piper, avec un vrai réglage de débit. Facultatif : si
le paquet `supertonic` n'est pas installé ou si le modèle ne se charge pas,
Dictéo continue avec les seules voix Piper.

Le modèle pèse environ 400 Mo ; il est téléchargé au premier lancement dans
`~/.cache/supertonic3` (ou le dossier `SUPERTONIC_CACHE_DIR`).

Supertonic n'insère pas de silence entre les phrases. On découpe donc le texte
en phrases (et, pour les groupes dictés, à chaque virgule : la ponctuation
dictée « virgule », « point »… est ainsi prononcée à part), on synthétise
chaque morceau et on recolle le tout avec des silences. Une pause précède la
ponctuation dictée : sans elle, le nom du signe se fond dans la phrase et une
transcription automatique le prend pour le signe lui-même (mesure faite pour
la voix Estelle : 79 noms de signe sur 94 reconnus avec 0,45 s, 84 avec 0,6 s).
"""

from __future__ import annotations

import io
import logging
import re
import threading
import wave
from collections import OrderedDict
from collections.abc import Callable

import numpy as np

from .tts import VoiceInfo, VoiceNotFound

_LOGGER = logging.getLogger(__name__)

PREFIX = "supertonic:"
MODEL = "supertonic-3"
LANGUAGE = "fr_FR"

# Calibrage mesuré le 2026-12-06 sur le Mac de développement (CPU), modèle supertonic-3.
# Vitesse Supertonic correspondant au débit normal (length_scale 1.0) : 1,05 x la
# médiane de durée(Supertonic à 1,05) / durée(Piper Siwis), silences retirés,
# sur 18 phrases des textes d'exemple : F1 1,112 ; M1 1,171 ; moyenne 1,141, soit 1,20.
# La borne 0,7 du SDK s'applique à partir de length_scale 1,71 (SPEED_AT_NORMAL / 0.7).
SPEED_AT_NORMAL = 1.2
# Nombre d'étapes de débruitage (défaut du SDK). Médiane par groupe dicté de 4 à 6 mots
# (speed 1,35, cache vide, 20 groupes, machine chargée, charge 7 à 10 sur 10 cœurs) :
# 8 étapes 2,15 s ; 7 : 1,89 s ; 6 : 1,73 s ; 5 : 1,48 s ; 4 : 1,32 s. On garde 8 : le
# client précharge deux groupes d'avance et la qualité prime ; seuls le premier groupe
# et « Répéter à partir du dernier mot » attendent ce calcul.
TOTAL_STEPS = 8
# Silences ajoutés entre les morceaux, en secondes au débit normal.
GAP_DICTATION = 0.6
GAP_READING = 0.2

_SENTENCE_END = ".!?…"
_CLOSERS = "»\"”’)]"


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


def to_supertonic_speed(length_scale: float) -> float:
    """Convertit un length_scale Piper (plus grand = plus lent) en vitesse Supertonic.

    Le SDK refuse une vitesse hors de [0.7, 2.0].
    """
    return min(2.0, max(0.7, SPEED_AT_NORMAL / length_scale))


def _style_order(name: str) -> tuple[int, int, str]:
    """Tri des styles : F avant M, puis par numéro (F1, F2, …, M1, …)."""
    digits = re.search(r"\d+", name)
    return (name[:1] != "F", int(digits.group()) if digits else 0, name)


class SupertonicEngine:
    def __init__(
        self,
        auto_download: bool = True,
        loader: Callable[[], object] | None = None,
        cache_size: int = 256,
    ):
        self.auto_download = auto_download
        self.cache_size = cache_size
        self.error: str | None = None
        self._loader = loader or self._default_loader
        self._tts = None
        self._styles: dict = {}
        # Un seul verrou : le modèle n'accepte qu'une synthèse à la fois, et il
        # couvre aussi le cache pour que des requêtes identiques ne synthétisent qu'une fois.
        self._lock = threading.Lock()
        self._cache: OrderedDict[tuple, bytes] = OrderedDict()

    # -- Chargement -------------------------------------------------------------

    def _default_loader(self):
        from supertonic import TTS  # ImportError géré par load()

        return TTS(model=MODEL, auto_download=self.auto_download)

    def load(self) -> bool:
        """Charge le modèle et les styles de voix (téléchargés au premier lancement)."""
        try:
            tts = self._loader()
            styles = {name: tts.get_voice_style(name) for name in sorted(tts.voice_style_names, key=_style_order)}
        except ImportError as exc:
            if isinstance(exc, ModuleNotFoundError) and exc.name == "supertonic":
                self.error = "le paquet supertonic n'est pas installé"
                _LOGGER.info("Supertonic non installé : seules les voix Piper sont proposées.")
            else:  # dépendance interne manquante (onnxruntime…)
                self.error = f"import impossible : {exc}"
                _LOGGER.exception("Impossible d'importer Supertonic")
            return False
        except Exception as exc:  # réseau indisponible, modèle corrompu…
            self.error = str(exc)
            _LOGGER.exception("Impossible de charger Supertonic")
            return False
        self._tts, self._styles = tts, styles
        _LOGGER.info("Supertonic prêt : %s", ", ".join(PREFIX + n for n in styles))
        return True

    @property
    def ready(self) -> bool:
        return self._tts is not None

    # -- Voix -------------------------------------------------------------------

    def list_voices(self, language: str | None = None) -> list[VoiceInfo]:
        if not self.ready:
            return []
        if language and not LANGUAGE.lower().startswith(language.lower()):
            return []
        return [
            VoiceInfo(
                id=PREFIX + name,
                language=LANGUAGE,
                name=name,
                quality=MODEL,
                speakers=1,
                sample_rate=int(self._tts.sample_rate),
                engine="supertonic",
            )
            for name in self._styles
        ]

    def has_voice(self, voice_id: str) -> bool:
        return voice_id.startswith(PREFIX) and voice_id[len(PREFIX) :] in self._styles

    def _clean(self, piece: str) -> str:
        """Retire les caractères que le modèle refuse (trait d'union conditionnel, ‹ ›, ′…).

        Sans processeur de texte exposé par le modèle, le morceau est rendu tel quel.
        """
        processor = getattr(getattr(self._tts, "model", None), "text_processor", None)
        validate = getattr(processor, "validate_text", None)
        if validate is None:
            return piece
        valid, unsupported = validate(piece)
        if valid:
            return piece
        for char in unsupported:
            piece = piece.replace(char, "")
        return " ".join(piece.split())

    # -- Synthèse ---------------------------------------------------------------

    def synthesize(
        self,
        text: str,
        voice_id: str,
        speed: float = 1.0,
        pause: float = 0.0,
        phrases: bool = False,
    ) -> bytes:
        """Renvoie un WAV pour `text`. `speed` est un length_scale Piper (plus grand = plus lent)."""
        if not self.has_voice(voice_id):
            raise VoiceNotFound(voice_id)
        key = (voice_id, text, round(speed, 3), round(pause, 3), phrases)
        with self._lock:
            cached = self._cache.get(key)
            if cached is not None:
                self._cache.move_to_end(key)
                return cached

            style = self._styles[voice_id[len(PREFIX) :]]
            sr = int(self._tts.sample_rate)
            model_speed = to_supertonic_speed(speed)
            pieces = split_text(text, phrases) or [(text, True)]
            cleaned = []
            for piece, end in pieces:
                clean = self._clean(piece)
                # Un morceau vidé (ou réduit à de la ponctuation) par le nettoyage est sauté.
                if clean and (clean == piece or any(c.isalnum() for c in clean)):
                    cleaned.append((clean, end))
            pieces = cleaned
            if not pieces:
                raise ValueError("aucun caractère lisible avec cette voix")
            parts = [np.zeros(int(sr * 0.05), np.float32)]
            for i, (piece, sentence_end) in enumerate(pieces):
                wav, _ = self._tts.synthesize(
                    piece, voice_style=style, total_steps=TOTAL_STEPS, speed=model_speed, lang="fr"
                )
                parts.append(trim_silence(np.asarray(wav).reshape(-1).astype(np.float32), sr))
                if i < len(pieces) - 1:
                    gap = (GAP_DICTATION if phrases else GAP_READING) * speed
                    if sentence_end:
                        gap += pause
                    parts.append(np.zeros(int(sr * gap), np.float32))
            parts.append(np.zeros(int(sr * 0.1), np.float32))
            data = to_wav(np.concatenate(parts), sr)

            self._cache[key] = data
            while len(self._cache) > self.cache_size:
                self._cache.popitem(last=False)
            return data
