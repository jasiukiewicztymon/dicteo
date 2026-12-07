"""Tests de l'API (nécessitent la voix fr_FR-siwis-medium dans voices/)."""

import io
import os
import threading
import wave

import pytest

os.environ.setdefault("DICTEO_AUTO_DOWNLOAD", "0")

from fastapi.testclient import TestClient  # noqa: E402

import server.app  # noqa: E402
from server.app import DEFAULT_VOICE, app, engine  # noqa: E402
from server.supertonic import SupertonicEngine  # noqa: E402

pytestmark = pytest.mark.skipif(
    not engine.has_voice(DEFAULT_VOICE),
    reason=f"voix {DEFAULT_VOICE} absente (python -m piper_tts.download_voices --data-dir voices {DEFAULT_VOICE})",
)


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


def test_voices(client):
    data = client.get("/api/voices").json()
    assert data["language"] == "fr"
    assert data["default"] == DEFAULT_VOICE
    assert any(v["id"] == DEFAULT_VOICE and v["language"] == "fr_FR" for v in data["voices"])
    default = next(v for v in data["voices"] if v["id"] == DEFAULT_VOICE)
    assert default["engine"] == "piper"
    assert data["engines"]["supertonic"] in ("désactivé", "chargement", "prêt", "indisponible")


def test_voices_other_language_is_empty(client):
    assert client.get("/api/voices", params={"lang": "de"}).json()["voices"] == []


def test_tts_returns_wav(client):
    res = client.post("/api/tts", json={"text": "Le chat dort, virgule.", "speed": 1.3})
    assert res.status_code == 200
    assert res.headers["content-type"] == "audio/wav"
    with wave.open(io.BytesIO(res.content)) as w:
        assert w.getnchannels() == 1
        assert w.getframerate() == 22050
        duration = w.getnframes() / w.getframerate()
    assert 0.8 < duration < 5


def test_tts_slower_is_longer(client):
    def duration(speed):
        res = client.post("/api/tts", json={"text": "Les marchands installent leurs étals.", "speed": speed})
        with wave.open(io.BytesIO(res.content)) as w:
            return w.getnframes() / w.getframerate()

    assert duration(1.8) > duration(1.0) * 1.4


def test_tts_rejects_bad_input(client):
    assert client.post("/api/tts", json={"text": ""}).status_code == 422
    assert client.post("/api/tts", json={"text": "x" * 5000}).status_code == 422
    assert client.post("/api/tts", json={"text": "Bonjour", "speed": 10}).status_code == 422
    assert client.post("/api/tts", json={"text": "Bonjour", "mode": "chant"}).status_code == 422


def test_tts_unknown_voice_is_404(client):
    # l'identifiant ne doit jamais servir de chemin de fichier
    res = client.post("/api/tts", json={"text": "Bonjour", "voice": "../../etc/passwd"})
    assert res.status_code == 404


def test_site_is_served(client):
    res = client.get("/")
    assert res.status_code == 200
    assert "Dictéo" in res.text
    assert client.get("/js/app.js").status_code == 200


@pytest.mark.skipif(not engine.has_voice("fr_FR-tom-medium"), reason="voix fr_FR-tom-medium absente")
def test_tom_voice(client):
    voices = {v["id"]: v for v in client.get("/api/voices").json()["voices"]}
    assert voices["fr_FR-tom-medium"]["name"] == "tom"
    res = client.post("/api/tts", json={"text": "Le chat dort, virgule.", "voice": "fr_FR-tom-medium"})
    assert res.status_code == 200
    with wave.open(io.BytesIO(res.content)) as w:
        assert w.getframerate() == 44100


def _wav_info(content):
    with wave.open(io.BytesIO(content)) as w:
        return w.getframerate(), w.getnframes() / w.getframerate()


def test_tts_supertonic_unavailable_is_404(client, monkeypatch):
    def broken():
        raise OSError("x")

    failed = SupertonicEngine(loader=broken)
    failed.load()
    monkeypatch.setattr(server.app, "supertonic", failed)
    monkeypatch.setattr(server.app, "SUPERTONIC", True)
    loaded = threading.Event()
    loaded.set()
    monkeypatch.setattr(server.app, "supertonic_loaded", loaded)
    res = client.post("/api/tts", json={"text": "Bonjour", "voice": "supertonic:F1"})
    assert res.status_code == 404


def test_tts_supertonic_loading_is_503(client, monkeypatch):
    monkeypatch.setattr(server.app, "supertonic", SupertonicEngine(loader=lambda: None))
    monkeypatch.setattr(server.app, "SUPERTONIC", True)
    monkeypatch.setattr(server.app, "supertonic_loaded", threading.Event())
    res = client.post("/api/tts", json={"text": "Bonjour", "voice": "supertonic:F1"})
    assert res.status_code == 503
    assert "en préparation" in res.json()["detail"]


def test_tts_supertonic_value_error_is_422(client, monkeypatch, fake_tts):
    ready = SupertonicEngine(loader=lambda: fake_tts)
    assert ready.load()

    def refuse(*args, **kwargs):
        raise ValueError("Found 1 unsupported character(s)")

    monkeypatch.setattr(ready, "synthesize", refuse)
    monkeypatch.setattr(server.app, "supertonic", ready)
    res = client.post("/api/tts", json={"text": "Bonjour", "voice": "supertonic:F1"})
    assert res.status_code == 422
    assert res.json()["detail"].startswith("Texte impossible à lire avec cette voix")


def test_slow_supertonic_does_not_block_other_requests(client, monkeypatch, fake_tts):
    ready = SupertonicEngine(loader=lambda: fake_tts)
    assert ready.load()
    started, release = threading.Event(), threading.Event()
    original = ready.synthesize

    def slow(*args, **kwargs):
        started.set()
        release.wait(timeout=20)
        return original(*args, **kwargs)

    monkeypatch.setattr(ready, "synthesize", slow)
    monkeypatch.setattr(server.app, "supertonic", ready)
    results = []

    def call():
        results.append(client.post("/api/tts", json={"text": "Bonjour", "voice": "supertonic:F1"}).status_code)

    # Plus de requêtes Supertonic en attente que de threads du pool commun d'anyio (40).
    threads = [threading.Thread(target=call) for _ in range(45)]
    try:
        for t in threads:
            t.start()
        assert started.wait(timeout=10)
        assert client.get("/api/voices").status_code == 200
        res = client.post("/api/tts", json={"text": "Bonjour", "voice": DEFAULT_VOICE})
        assert res.status_code == 200
        assert results == []  # la synthèse Supertonic est toujours retenue
    finally:
        release.set()
        for t in threads:
            t.join(timeout=30)
    assert results == [200] * 45


def test_tts_routes_to_supertonic(client, monkeypatch, fake_tts):
    ready = SupertonicEngine(loader=lambda: fake_tts)
    assert ready.load()
    monkeypatch.setattr(server.app, "supertonic", ready)

    voices = {v["id"]: v for v in client.get("/api/voices").json()["voices"]}
    assert voices["supertonic:F1"]["engine"] == "supertonic"

    body = {"text": "Il pleut, virgule.", "voice": "supertonic:F1", "mode": "dictation"}
    res = client.post("/api/tts", json=body)
    assert res.status_code == 200
    assert _wav_info(res.content)[0] == 44100
    assert len(fake_tts.calls) == 2

    res = client.post("/api/tts", json={**body, "mode": "reading"})
    assert res.status_code == 200
    assert len(fake_tts.calls) == 3


def test_real_supertonic(client):
    """Avec le vrai modèle (en cache ou téléchargé) ; sauté s'il n'est pas disponible."""
    server.app.supertonic_loaded.wait(timeout=900)
    if not server.app.supertonic.ready:
        pytest.skip(f"Supertonic indisponible : {server.app.supertonic.error}")
    assert client.get("/api/health").json()["supertonic"] == "prêt"

    def duration(speed):
        res = client.post(
            "/api/tts",
            json={"text": "Le chat dort, virgule.", "voice": "supertonic:F1", "mode": "dictation", "speed": speed},
        )
        assert res.status_code == 200
        return _wav_info(res.content)[1]

    normal = duration(1.0)
    assert 0.8 < normal < 8
    # speed est un length_scale : plus grand = plus lent (bornes du SDK : 0,7 à 2,0)
    assert duration(1.2) > duration(0.8) * 1.3
