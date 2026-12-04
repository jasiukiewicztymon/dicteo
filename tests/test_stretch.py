"""Étirement temporel (ralentissement de la voix sans changer sa hauteur)."""

import numpy as np
import pytest

from server.stretch import time_stretch

SR = 24000


def tone(freq=220.0, seconds=1.0):
    t = np.arange(int(SR * seconds)) / SR
    return (0.5 * np.sin(2 * np.pi * freq * t)).astype(np.float32)


def main_frequency(x):
    spectrum = np.abs(np.fft.rfft(x * np.hanning(len(x))))
    return np.argmax(spectrum) * SR / len(x)


@pytest.mark.parametrize("factor", [0.7, 1.35, 2.0])
def test_duration_changes_but_pitch_does_not(factor):
    x = tone()
    y = time_stretch(x, factor, SR)
    assert len(y) == round(len(x) * factor)
    assert main_frequency(y) == pytest.approx(220.0, abs=3)
    # Pas de trou ni de saturation : même niveau sonore au milieu du signal.
    mid = y[len(y) // 4 : 3 * len(y) // 4]
    assert np.sqrt(np.mean(mid**2)) == pytest.approx(0.5 / np.sqrt(2), rel=0.05)


def test_no_change_and_short_input_are_copies():
    x = tone(seconds=0.5)
    assert np.array_equal(time_stretch(x, 1.0, SR), x)
    short = x[:100]
    assert np.array_equal(time_stretch(short, 1.5, SR), short)
