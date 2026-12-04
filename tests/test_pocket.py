"""Découpage du texte et préparation du son pour Pocket TTS (sans charger le modèle)."""

import io
import wave

import numpy as np

from server.pocket import PocketEngine, split_text, to_wav, trim_silence


def test_dictated_punctuation_is_said_apart():
    assert split_text("elle salue le boulanger, virgule.", phrases=True) == [
        ("elle salue le boulanger,", False),
        ("virgule.", True),
    ]
    assert split_text("Elles sont sucrées comme du miel! point d'exclamation, fermez les guillemets.", True) == [
        ("Elles sont sucrées comme du miel!", True),
        ("point d'exclamation,", False),
        ("fermez les guillemets.", True),
    ]


def test_reading_is_cut_at_sentences_only():
    assert split_text("Le chat dort, il rêve. Puis il se lève !") == [
        ("Le chat dort, il rêve.", True),
        ("Puis il se lève !", True),
    ]


def test_numbers_and_lone_marks_are_kept_together():
    assert split_text("Il a 3,5 ans; il part à 10:30.", phrases=True) == [
        ("Il a 3,5 ans;", False),
        ("il part à 10:30.", True),
    ]
    assert split_text("« »", phrases=True) == []
    assert split_text("Sans ponctuation") == [("Sans ponctuation", False)]


def test_trim_silence_keeps_the_voice():
    sr = 24000
    t = np.arange(sr) / sr
    voice = (0.3 * np.sin(2 * np.pi * 200 * t)).astype(np.float32)
    # fin de mot faible (40 dB sous la voix), comme le « -le » de « virgule »
    tail = (0.003 * np.sin(2 * np.pi * 200 * t[: sr // 5])).astype(np.float32)
    padded = np.concatenate([np.zeros(sr, np.float32), voice, tail, np.zeros(sr, np.float32)])
    out = trim_silence(padded, sr)
    assert sr + sr // 5 <= len(out) <= sr + sr // 5 + int(0.15 * sr)
    assert len(trim_silence(np.zeros(sr, np.float32), sr)) == 0


def test_to_wav():
    with wave.open(io.BytesIO(to_wav(np.zeros(2400, np.float32), 24000))) as w:
        assert (w.getnchannels(), w.getframerate(), w.getnframes()) == (1, 24000, 2400)


def test_engine_without_model_has_no_voice():
    engine = PocketEngine("french", ["estelle"])
    assert engine.language == "fr_FR"
    assert not engine.ready
    assert engine.list_voices("fr") == []
    assert not engine.has_voice("pocket:estelle")
