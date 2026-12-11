"""
Local ONNX Inference Wrapper for the Trained Drishti-Net Candlestick & Signal Vision Model.

Loads `drishti_net.onnx` + `drishti_net_meta.json` (exported from Colab/Kaggle
by `train_chart_vision.py`, with fallback to legacy `chart_vision_model.onnx`) using
`onnxruntime` on CPU, and gracefully reports unavailable when weights are missing.
"""

from __future__ import annotations

import base64
import io
import json
import logging
import os
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
from PIL import Image

from agent.trading.candlestick_patterns import PATTERN_CLASSES, SIGNAL_CLASSES

try:
    import onnxruntime as ort  # type: ignore
    ORT_AVAILABLE = True
except ImportError:
    ort = None
    ORT_AVAILABLE = False

logger = logging.getLogger("ChartVisionModel")

DEFAULT_MODEL_DIR = Path(__file__).resolve().parent / "models"


def _softmax(logits: np.ndarray) -> np.ndarray:
    x = logits.astype(np.float64) - np.max(logits)
    ex = np.exp(x)
    return ex / np.maximum(np.sum(ex), 1e-12)


class ChartVisionClassifier:
    """Thread-safe ONNX inference client for real-time 30-candle chart recognition."""

    def __init__(self, model_dir: Path | str = DEFAULT_MODEL_DIR) -> None:
        self.model_dir = Path(model_dir)
        self._lock = threading.Lock()
        self._session: Optional[Any] = None
        self._meta: Dict[str, Any] = {}
        self._loaded_mtime: float = -1.0

    @property
    def onnx_path(self) -> Path:
        primary = self.model_dir / "drishti_net.onnx"
        legacy = self.model_dir / "chart_vision_model.onnx"
        return primary if (primary.exists() or not legacy.exists()) else legacy

    @property
    def meta_path(self) -> Path:
        primary = self.model_dir / "drishti_net_meta.json"
        legacy = self.model_dir / "chart_vision_meta.json"
        return primary if (primary.exists() or not legacy.exists()) else legacy

    def _ensure_loaded(self) -> bool:
        if not ORT_AVAILABLE or ort is None:
            return False
        onnx_file = self.onnx_path
        if not onnx_file.exists():
            return False

        try:
            mtime = os.path.getmtime(onnx_file)
        except OSError:
            return False

        with self._lock:
            if self._session is not None and mtime == self._loaded_mtime:
                return True
            try:
                sess = ort.InferenceSession(str(onnx_file), providers=["CPUExecutionProvider"])
                meta: Dict[str, Any] = {}
                if self.meta_path.exists():
                    meta = json.loads(self.meta_path.read_text(encoding="utf-8"))
                self._session = sess
                self._meta = meta
                self._loaded_mtime = mtime
                logger.info(
                    f"Loaded ChartVision ONNX model ({meta.get('backbone', 'custom')}, "
                    f"size={meta.get('image_size', 224)}) from {onnx_file}"
                )
                return True
            except Exception as exc:
                logger.warning(f"Failed to load ChartVision ONNX model at {onnx_file}: {exc}")
                self._session = None
                return False

    @property
    def is_available(self) -> bool:
        return self._ensure_loaded()

    def status(self) -> Dict[str, Any]:
        loaded = self._ensure_loaded()
        return {
            "available": loaded,
            "model_name": self._meta.get("model_name", "Drishti-Net"),
            "onnxruntime_installed": ORT_AVAILABLE,
            "model_path": str(self.onnx_path),
            "meta_path": str(self.meta_path),
            "backbone": self._meta.get("backbone") if loaded else None,
            "image_size": self._meta.get("image_size", 224),
            "pattern_classes": self._meta.get("pattern_classes", PATTERN_CLASSES),
            "signal_classes": self._meta.get("signal_classes", SIGNAL_CLASSES),
            "val_metrics": self._meta.get("val_metrics") if loaded else None,
            "test_metrics": self._meta.get("test_metrics") if loaded else None,
        }

    def _preprocess(self, im: Image.Image) -> np.ndarray:
        image_size = int(self._meta.get("image_size", 224))
        mean = np.array(self._meta.get("mean", [0.485, 0.456, 0.406]), dtype=np.float32).reshape(1, 3, 1, 1)
        std = np.array(self._meta.get("std", [0.229, 0.224, 0.225]), dtype=np.float32).reshape(1, 3, 1, 1)

        rgb = im.convert("RGB").resize((image_size, image_size), Image.Resampling.BICUBIC)
        arr = np.asarray(rgb, dtype=np.float32) / 255.0  # (H, W, 3)
        chw = np.transpose(arr, (2, 0, 1))[None, ...]   # (1, 3, H, W)
        return ((chw - mean) / std).astype(np.float32)

    def predict_pil(self, im: Image.Image) -> Optional[Dict[str, Any]]:
        if not self._ensure_loaded() or self._session is None:
            return None
        try:
            tensor = self._preprocess(im)
            input_name = self._session.get_inputs()[0].name
            outputs = self._session.run(None, {input_name: tensor})
            pat_logits = np.asarray(outputs[0][0], dtype=np.float64)
            sig_logits = np.asarray(outputs[1][0], dtype=np.float64)

            pat_probs = _softmax(pat_logits)
            sig_probs = _softmax(sig_logits)
            pat_classes: List[str] = list(self._meta.get("pattern_classes") or PATTERN_CLASSES)
            sig_classes: List[str] = list(self._meta.get("signal_classes") or SIGNAL_CLASSES)

            pat_idx = int(np.argmax(pat_probs))
            sig_idx = int(np.argmax(sig_probs))

            return {
                "available": True,
                "model_name": self._meta.get("model_name", "Drishti-Net"),
                "backbone": self._meta.get("backbone", "unknown"),
                "pattern_label": pat_classes[pat_idx] if pat_idx < len(pat_classes) else "unknown",
                "pattern_confidence": round(float(pat_probs[pat_idx]), 4),
                "pattern_probabilities": {
                    pat_classes[i]: round(float(pat_probs[i]), 4)
                    for i in range(min(len(pat_classes), len(pat_probs)))
                },
                "signal_label": sig_classes[sig_idx] if sig_idx < len(sig_classes) else "HOLD",
                "signal_confidence": round(float(sig_probs[sig_idx]), 4),
                "signal_probabilities": {
                    sig_classes[i]: round(float(sig_probs[i]), 4)
                    for i in range(min(len(sig_classes), len(sig_probs)))
                },
            }
        except Exception as exc:
            logger.warning(f"ChartVision inference error: {exc}")
            return None

    def predict_path(self, image_path: str | Path) -> Optional[Dict[str, Any]]:
        path = Path(image_path)
        if not path.exists() or not self._ensure_loaded():
            return None
        try:
            with Image.open(path) as im:
                return self.predict_pil(im)
        except Exception as exc:
            logger.warning(f"ChartVision failed reading {path}: {exc}")
            return None

    def predict_base64(self, image_b64: str) -> Optional[Dict[str, Any]]:
        if not image_b64 or not self._ensure_loaded():
            return None
        try:
            raw = image_b64.split(",", 1)[1] if "," in image_b64 else image_b64
            data = base64.b64decode(raw)
            with Image.open(io.BytesIO(data)) as im:
                return self.predict_pil(im)
        except Exception as exc:
            logger.warning(f"ChartVision failed decoding base64 image: {exc}")
            return None


chart_vision_classifier = ChartVisionClassifier()
