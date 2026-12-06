"""Fixtures partagées : un faux modèle Supertonic qui répond en un instant."""

import numpy as np
import pytest


class FakeTTS:
    """Imite `supertonic.TTS` sans charger le modèle (400 Mo)."""

    sample_rate = 44100
    voice_style_names = ["M1", "F2", "F1"]

    def __init__(self):
        self.calls = []

    def get_voice_style(self, name):
        return f"style-{name}"

    def synthesize(self, text, voice_style, total_steps, speed, lang, **_):
        self.calls.append((text, voice_style, speed, lang))
        n = int(self.sample_rate * 0.5)
        t = np.arange(n) / self.sample_rate
        return (0.3 * np.sin(2 * np.pi * 220 * t)).astype(np.float32)[None, :], np.array([0.5])


@pytest.fixture
def fake_tts():
    return FakeTTS()
