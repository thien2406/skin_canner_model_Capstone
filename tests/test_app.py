import io
import math

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.main import MAX_FILE_BYTES, MAX_REQUEST_BYTES, app
from app.inference import CLASSES, service


def image_bytes(mode="RGB", size=(320, 256), fmt="PNG"):
    # Synthetic pixels test interoperability only, not clinical performance.
    rng = np.random.default_rng(42)
    image = Image.fromarray(rng.integers(0, 256, (size[1], size[0], 3), dtype=np.uint8))
    image = image.convert(mode)
    output = io.BytesIO()
    image.save(output, format=fmt)
    return output.getvalue()


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as client:
        assert service.ready, service.error
        yield client


def test_health_and_static_app(client):
    health = client.get("/api/health")
    assert health.json()["model_loaded"] is True
    assert health.headers["cache-control"] == "no-store"
    assert 'lang="vi"' in client.get("/").text
    assert client.get("/static/app.js").status_code == 200
    assert client.get("/static/styles.css").status_code == 200


def test_metadata_reports_artifact_not_notebook_assumptions(client):
    metadata = client.get("/api/model").json()
    assert metadata["versions"]["scikit-learn"] == "1.6.1"
    assert metadata["feature_count"] == 512
    assert metadata["preprocessing"]["center_crop"] == 224
    assert metadata["metrics"]["multiclass"]["sample_count"] == 1647
    assert {row["code"] for row in metadata["classes"]} == set(CLASSES)
    # The provided ZIP is older than the fixed notebook.
    assert metadata["has_probabilities"] is False
    assert metadata["binary_interpretation_verified"] is False
    assert metadata["binary_warning"]


def test_prediction_matches_original_notebook_pipeline(client):
    import joblib
    import torch
    from torch import nn
    from torchvision.models import ResNet18_Weights, resnet18

    raw = image_bytes()
    bundle = joblib.load(service.artifacts / "models.joblib")
    # Independent reconstruction from notebook cells 11–12.
    extractor = resnet18(weights=None)
    extractor.load_state_dict(torch.load(service.artifacts / "resnet18.pth", weights_only=True, map_location="cpu"))
    extractor.fc = nn.Identity()
    extractor.eval()
    with Image.open(io.BytesIO(raw)) as source:
        tensor = ResNet18_Weights.IMAGENET1K_V1.transforms()(source.convert("RGB")).unsqueeze(0)
    with torch.inference_mode():
        features = extractor(tensor).numpy()
    expected_class = int(bundle["multiclass_model"].predict(features)[0])
    expected_binary = int(bundle["binary_model"].predict(features)[0])
    expected_scores = bundle["multiclass_model"].decision_function(features)[0]

    response = client.post("/api/predict", files={"file": ("synthetic.png", raw, "image/png")})
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["prediction"]["class_id"] == expected_class
    assert result["prediction"]["code"] == bundle["label_to_dx"][expected_class]
    assert result["binary"]["class_id"] == expected_binary
    assert result["binary"]["label"] is None  # Never silently reverse B/M labels.
    assert len(result["scores"]) == 7
    for row in result["scores"]:
        column = list(bundle["multiclass_model"].classes_).index(row["class_id"])
        assert row["score"] == pytest.approx(expected_scores[column], abs=1e-6)
        assert math.isfinite(row["score"])
        assert "probability" not in row
    assert result["score_type"] == "svm_decision_function"
    assert result["image"] == {"width": 320, "height": 256}


@pytest.mark.parametrize("mode,fmt,mime", [("RGBA", "PNG", "image/png"), ("L", "JPEG", "image/jpeg"), ("RGB", "WEBP", "image/webp")])
def test_supported_image_formats_convert_to_rgb(client, mode, fmt, mime):
    response = client.post("/api/predict", files={"file": ("test", image_bytes(mode=mode, fmt=fmt), mime)})
    assert response.status_code == 200, response.text
    assert len(response.json()["scores"]) == 7


@pytest.mark.parametrize("data,expected", [(b"", 422), (b"not a real image", 422), (image_bytes(size=(16, 16)), 422), (image_bytes(fmt="GIF"), 415)])
def test_rejects_invalid_images_even_with_jpeg_content_type(client, data, expected):
    response = client.post("/api/predict", files={"file": ("pretend.jpg", data, "image/jpeg")})
    assert response.status_code == expected
    assert response.json()["detail"]


def test_rejects_missing_upload(client):
    assert client.post("/api/predict").status_code == 422


def test_rejects_oversized_file(client):
    response = client.post("/api/predict", files={"file": ("big.jpg", b"x" * (MAX_FILE_BYTES + 1), "image/jpeg")})
    assert response.status_code == 413


def test_rejects_large_declared_body_without_reading_it(client):
    response = client.post("/api/predict", content=b"", headers={"content-length": str(MAX_REQUEST_BYTES + 1)})
    assert response.status_code == 413


def test_limits_streamed_body_without_content_length(client):
    boundary = "test-boundary"
    def body():
        yield f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="big.png"\r\nContent-Type: image/png\r\n\r\n'.encode()
        for _ in range(12):
            yield b"x" * 1024 * 1024
        yield f'\r\n--{boundary}--\r\n'.encode()
    response = client.post("/api/predict", content=body(), headers={"content-type": f"multipart/form-data; boundary={boundary}"})
    assert response.status_code == 413


def test_rejects_excessive_pixel_dimensions(client, monkeypatch):
    monkeypatch.setattr("app.main.MAX_PIXELS", 1000)
    response = client.post("/api/predict", files={"file": ("large.png", image_bytes(), "image/png")})
    assert response.status_code == 413


def test_reports_model_unavailable(client, monkeypatch):
    monkeypatch.setattr(service, "ready", False)
    response = client.post("/api/predict", files={"file": ("test.png", image_bytes(), "image/png")})
    assert response.status_code == 503


def test_upload_larger_than_default_spool_threshold_stays_in_memory(client, monkeypatch):
    import starlette.formparsers

    files = []
    original_factory = starlette.formparsers.SpooledTemporaryFile

    def capture_file(*args, **kwargs):
        temporary = original_factory(*args, **kwargs)
        files.append(temporary)
        return temporary

    monkeypatch.setattr(starlette.formparsers, "SpooledTemporaryFile", capture_file)
    raw = image_bytes(size=(768, 768))
    assert len(raw) > 1024 * 1024
    response = client.post("/api/predict", files={"file": ("memory.png", raw, "image/png")})
    assert response.status_code == 200, response.text
    assert files and all(not file._rolled for file in files)
    assert all(file.closed for file in files)
