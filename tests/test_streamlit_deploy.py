import threading

from fastapi.testclient import TestClient

from app.inference import service
from streamlit_deploy.streamlit_app import app


def test_server_accepts_requests_while_model_loads(monkeypatch):
    started = threading.Event()
    finish = threading.Event()

    def slow_load():
        started.set()
        finish.wait(timeout=10)

    monkeypatch.setattr(service, "load", slow_load)
    monkeypatch.setattr(service, "ready", False)
    monkeypatch.setattr(service, "error", None)
    with TestClient(app, root_path="/~/+") as client:
        try:
            assert started.wait(timeout=3)
            assert client.get("/~/+/dermalens/").status_code == 200
            assert client.get("/~/+/dermalens/static/app.js").status_code == 200
            health = client.get("/~/+/dermalens/api/health")
            assert health.status_code == 200
            assert health.json()["model_loaded"] is False
        finally:
            finish.set()
