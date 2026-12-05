"""Ralentissement (ou accélération) de la voix sans changer sa hauteur.

Pocket TTS n'a pas de réglage de débit : pour dicter lentement, on étire le son
produit. Méthode WSOLA (Waveform Similarity Overlap-Add) : on recopie de courtes
tranches du signal, chacune prise près de sa position théorique, là où elle
prolonge le mieux la précédente. La voix garde son timbre et sa hauteur.

Réglages choisis à l'oreille d'un système de transcription (Whisper) sur des
groupes dictés : tranches de 30 ms, recherche limitée à ± 5 ms et ressemblance
mesurée sur des tranches normalisées. Avec des tranches de 20 ms cherchées à
± 10 ms sans normalisation, la recherche sautait vers les passages les plus
forts et la voix devenait nettement moins compréhensible.
"""

from __future__ import annotations

import numpy as np

FRAME_SECONDS = 0.03
TOLERANCE_SECONDS = 0.005


def time_stretch(audio: np.ndarray, factor: float, sample_rate: int) -> np.ndarray:
    """Renvoie `audio` (mono) environ `factor` fois plus long (`factor` > 1 : plus lent)."""
    x = np.asarray(audio, dtype=np.float32).reshape(-1)
    frame = 2 * int(sample_rate * FRAME_SECONDS / 2)
    if abs(factor - 1.0) < 0.01 or len(x) < frame:
        return x.copy()
    factor = min(max(factor, 0.25), 4.0)

    hop_out = frame // 2
    hop_in = hop_out / factor
    tolerance = max(1, int(sample_rate * TOLERANCE_SECONDS))
    # Fenêtre de Hann périodique : à 50 % de recouvrement, les fenêtres s'additionnent à 1.
    window = (0.5 - 0.5 * np.cos(2 * np.pi * np.arange(frame) / frame)).astype(np.float32)

    pad = int(np.ceil(2 * hop_in)) + frame + tolerance
    xp = np.concatenate([np.zeros(pad, np.float32), x, np.zeros(pad + frame, np.float32)])
    # Énergie de chaque tranche candidate (sommes cumulées) pour normaliser la ressemblance.
    cumulative = np.concatenate([[0.0], np.cumsum(xp.astype(np.float64) ** 2)])
    out_len = int(round(len(x) * factor))
    y = np.zeros(out_len + 3 * frame, np.float32)

    prev = None
    # La tranche k = -1 complète la première moitié de la tranche 0 : pas de fondu au début.
    for k in range(-1, out_len // hop_out + 2):
        nominal = pad + int(round(k * hop_in))
        if prev is None:
            best = nominal
        else:
            # Suite naturelle de la tranche précédente, cherchée près de la position visée.
            template = xp[prev + hop_out : prev + hop_out + frame]
            lo = nominal - tolerance
            corr = np.correlate(xp[lo : nominal + tolerance + frame], template, mode="valid")
            starts = np.arange(lo, lo + len(corr))
            energy = cumulative[starts + frame] - cumulative[starts]
            best = lo + int(np.argmax(corr / np.sqrt(energy + 1e-9))) if corr.any() else nominal
        pos = frame + k * hop_out
        y[pos : pos + frame] += xp[best : best + frame] * window
        prev = best
    return y[frame : frame + out_len]
