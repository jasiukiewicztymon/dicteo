"""Moteur Supertonic : découpe du texte, voix, cache (avec un faux modèle, sans téléchargement)."""

import io
import sys
import threading
import wave

import numpy as np
import pytest

from server.supertonic import (
    GAP_DICTATION,
    SPEED_AT_NORMAL,
    SupertonicEngine,
    split_text,
    to_supertonic_speed,
    to_wav,
    trim_silence,
)
from server.tts import VoiceNotFound


def ready_engine(fake):
    eng = SupertonicEngine(loader=lambda: fake)
    assert eng.load()
    return eng, fake


def duration(data: bytes) -> float:
    with wave.open(io.BytesIO(data)) as w:
        return w.getnframes() / w.getframerate()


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


def test_speed_is_clamped():
    assert to_supertonic_speed(1.0) == pytest.approx(SPEED_AT_NORMAL)
    assert to_supertonic_speed(2.0) >= 0.7
    assert to_supertonic_speed(0.5) <= 2.0
    assert to_supertonic_speed(1.35) < to_supertonic_speed(1.0)


def test_engine_without_package(monkeypatch):
    monkeypatch.setitem(sys.modules, "supertonic", None)
    eng = SupertonicEngine()
    assert not eng.load()
    assert not eng.ready
    assert "supertonic" in eng.error
    assert eng.list_voices("fr") == []
    assert not eng.has_voice("supertonic:F1")


def test_engine_load_failure():
    def broken():
        raise OSError("réseau")

    eng = SupertonicEngine(loader=broken)
    assert not eng.load()
    assert "réseau" in eng.error
    assert not eng.ready


def test_voices_listed(fake_tts):
    eng, _ = ready_engine(fake_tts)
    voices = eng.list_voices("fr")
    assert [v.id for v in voices] == ["supertonic:F1", "supertonic:F2", "supertonic:M1"]
    for v in voices:
        assert v.engine == "supertonic"
        assert v.language == "fr_FR"
        assert v.quality == "supertonic-3"
        assert v.sample_rate == 44100
    assert eng.list_voices("de") == []
    assert eng.has_voice("supertonic:F1")
    assert not eng.has_voice("F1")
    assert not eng.has_voice("supertonic:X9")


def test_synthesize_returns_wav(fake_tts):
    eng, fake = ready_engine(fake_tts)
    data = eng.synthesize("Le chat dort.", "supertonic:F1", speed=1.35)
    with wave.open(io.BytesIO(data)) as w:
        assert (w.getnchannels(), w.getsampwidth(), w.getframerate()) == (1, 2, 44100)
    assert fake.calls == [("Le chat dort.", "style-F1", to_supertonic_speed(1.35), "fr")]


def test_dictation_mode_says_punctuation_apart(fake_tts):
    eng, fake = ready_engine(fake_tts)
    text = "Le chat dort, virgule."
    dictated = eng.synthesize(text, "supertonic:F1", phrases=True)
    assert [c[0] for c in fake.calls] == ["Le chat dort,", "virgule."]
    fake.calls.clear()
    reading = eng.synthesize(text, "supertonic:F1", phrases=False)
    assert len(fake.calls) == 1
    assert duration(dictated) >= duration(reading) + GAP_DICTATION


def test_cache_returns_same_audio(fake_tts):
    eng, fake = ready_engine(fake_tts)
    first = eng.synthesize("Bonjour.", "supertonic:F1")
    assert eng.synthesize("Bonjour.", "supertonic:F1") == first
    assert len(fake.calls) == 1
    eng.synthesize("Bonjour.", "supertonic:F1", speed=1.2)
    assert len(fake.calls) == 2


def test_parallel_requests_share_cache(fake_tts):
    eng, fake = ready_engine(fake_tts)
    results = []

    def work():
        results.append(eng.synthesize("Bonjour.", "supertonic:F1"))

    threads = [threading.Thread(target=work) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(results) == 4 and len(set(results)) == 1
    assert len(fake.calls) == 1


def test_unknown_voice_raises(fake_tts):
    eng, _ = ready_engine(fake_tts)
    with pytest.raises(VoiceNotFound):
        eng.synthesize("x", "supertonic:Z1")
