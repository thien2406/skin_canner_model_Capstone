"""Inference matching cells 11–12 of Skin_Cancer_Detection_fixed.ipynb."""

from __future__ import annotations

import json
import logging
import math
import os
import threading
import time
import warnings
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ARTIFACTS = Path(os.environ.get("MODEL_DIR", ROOT / "artifacts"))
LOGGER = logging.getLogger(__name__)

CLASSES = {
    "nv": {"name": "Nốt ruồi tế bào hắc tố", "english": "Melanocytic nevus"},
    "mel": {"name": "U hắc tố", "english": "Melanoma"},
    "bkl": {"name": "Tổn thương dạng dày sừng lành tính", "english": "Benign keratosis-like lesion"},
    "bcc": {"name": "Ung thư biểu mô tế bào đáy", "english": "Basal cell carcinoma"},
    "akiec": {"name": "Dày sừng ánh sáng / ung thư biểu mô tại chỗ", "english": "Actinic keratosis / intraepithelial carcinoma"},
    "vasc": {"name": "Tổn thương mạch máu", "english": "Vascular lesion"},
    "df": {"name": "U xơ da", "english": "Dermatofibroma"},
}

DISCLAIMER = "Kết quả phục vụ học tập và nghiên cứu, không thay thế chẩn đoán của bác sĩ da liễu."
PREPROCESSING = {
    "source": "Skin_Cancer_Detection_fixed.ipynb · cells 11–12",
    "preset": "ResNet18_Weights.IMAGENET1K_V1.transforms()",
    "color": "RGB",
    "resize_short_edge": 256,
    "center_crop": 224,
    "mean": [0.485, 0.456, 0.406],
    "std": [0.229, 0.224, 0.225],
}


class ModelService:
    def __init__(self, artifacts: Path = ARTIFACTS):
        self.artifacts = artifacts
        self.ready = False
        self.error = None
        self.runtime_warnings = []
        self.lock = threading.Lock()

    def load(self):
        # Import lazily so the static interface remains available if model setup fails.
        try:
            import joblib
            import sklearn
            import torch
            from sklearn.exceptions import InconsistentVersionWarning
            from torch import nn
            from torchvision.models import ResNet18_Weights, resnet18

            with warnings.catch_warnings(record=True) as captured:
                warnings.simplefilter("always", InconsistentVersionWarning)
                bundle = joblib.load(self.artifacts / "models.joblib")
            if any(issubclass(w.category, InconsistentVersionWarning) for w in captured):
                raise RuntimeError("Model yêu cầu scikit-learn 1.6.1. Hãy cài requirements.txt trong môi trường Python 3.12.")

            self.torch = torch
            torch.set_num_threads(max(1, min(4, os.cpu_count() or 1)))
            self.device = torch.device("cpu")
            self.extractor = resnet18(weights=None)
            state = torch.load(self.artifacts / "resnet18.pth", map_location="cpu", weights_only=True)
            self.extractor.load_state_dict(state, strict=True)
            self.extractor.fc = nn.Identity()
            self.extractor.to(self.device).eval()
            # Exactly the same preset as the training notebook; no weights download.
            self.transform = ResNet18_Weights.IMAGENET1K_V1.transforms()
            self.binary = bundle["binary_model"]
            self.multiclass = bundle["multiclass_model"]
            self.label_to_dx = {int(k): v for k, v in bundle["label_to_dx"].items()}
            if set(self.label_to_dx.values()) != set(CLASSES):
                raise ValueError("Bảng mã lớp không khớp 7 nhóm tổn thương được hỗ trợ.")
            for model in [self.binary, self.multiclass]:
                if model.n_features_in_ != 512:
                    raise ValueError("SVM phải nhận vector gồm 512 đặc trưng.")
            if set(map(int, self.multiclass.classes_)) != set(self.label_to_dx):
                raise ValueError("Nhãn SVM không khớp bảng mã label_to_dx.")
            self.metrics = json.loads((self.artifacts / "metrics.json").read_text())
            self.binary_labels = {int(k): str(v) for k, v in bundle.get("binary_label_map", {}).items()}
            self.binary_verified = self.binary_labels == {0: "B", 1: "M"}
            self.has_probabilities = bool(self.multiclass.named_steps["svc"].probability)
            self.versions = {"torch": torch.__version__, "scikit-learn": sklearn.__version__}
            self.ready = True
            self.error = None
        except Exception as exc:
            LOGGER.exception("Không thể nạp model")
            self.error = str(exc)
            self.ready = False

    def metadata(self):
        base = {
            "ready": self.ready,
            "error": self.error,
            "architecture": "ResNet18 + Normalizer + SVM (RBF)",
            "feature_count": 512,
            "preprocessing": PREPROCESSING,
            "classes": [{"code": code, **detail} for code, detail in CLASSES.items()],
            "disclaimer": DISCLAIMER,
        }
        if not self.ready:
            return base
        return {
            **base,
            "metrics": self.metrics,
            "versions": self.versions,
            "has_probabilities": self.has_probabilities,
            "binary_interpretation_verified": self.binary_verified,
            "binary_warning": None if self.binary_verified else (
                "ZIP hiện tại ghi M (0) / B (1), trái với notebook mới B (0) / M (1), "
                "và chưa lưu binary_label_map. Chỉ hiển thị mã lớp nhị phân; "
                "cần gói model xuất lại từ notebook để diễn giải B/M."
            ),
        }

    def predict(self, image: Image.Image):
        if not self.ready:
            raise RuntimeError("Model chưa sẵn sàng.")
        start = time.perf_counter()
        # The notebook converts directly to RGB; do not add EXIF rotation or augmentation.
        tensor = self.transform(image.convert("RGB")).unsqueeze(0).to(self.device)
        with self.lock, self.torch.inference_mode():
            features = self.extractor(tensor).cpu().numpy()
            if features.shape != (1, 512) or not np.isfinite(features).all():
                raise RuntimeError("Vector đặc trưng không hợp lệ.")
            predicted = int(self.multiclass.predict(features)[0])
            decision = np.asarray(self.multiclass.decision_function(features)[0])
            probability = self.multiclass.predict_proba(features)[0] if self.has_probabilities else None
            raw_binary = int(self.binary.predict(features)[0])
            binary_margin = float(self.binary.decision_function(features)[0])
        scores = []
        for i, label in enumerate(self.multiclass.classes_):
            code = self.label_to_dx[int(label)]
            row = {"class_id": int(label), "code": code, **CLASSES[code], "score": float(decision[i])}
            if probability is not None:
                row["probability"] = float(probability[i])
            scores.append(row)
        if not all(math.isfinite(row["score"]) for row in scores) or not math.isfinite(binary_margin):
            raise RuntimeError("Điểm phân loại không hợp lệ.")
        scores.sort(key=lambda row: row["score"], reverse=True)
        code = self.label_to_dx[predicted]
        return {
            "prediction": {"class_id": predicted, "code": code, **CLASSES[code]},
            "scores": scores,
            "score_type": "svm_decision_function",
            "has_probabilities": self.has_probabilities,
            "binary": {
                "class_id": raw_binary,
                "label": self.binary_labels.get(raw_binary) if self.binary_verified else None,
                "interpretation_verified": self.binary_verified,
                "decision_score": binary_margin,
            },
            "elapsed_ms": round((time.perf_counter() - start) * 1000),
            "image": {"width": image.width, "height": image.height},
            "preprocessing": PREPROCESSING,
            "disclaimer": DISCLAIMER,
        }


service = ModelService()
