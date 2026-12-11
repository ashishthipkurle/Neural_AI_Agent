"""
Local Rekha-Scan (YOLOv8) Chart Pattern & Support/Resistance Detector + Y-Axis OCR Price Mapper.

Loads `rekha_scan_best.onnx` (or `.pt`) + `rekha_scan_meta.json` from
`agent/trading/models/` (with fallback to legacy `chart_yolo_best.*` filenames), runs
detection on uploaded/captured chart screenshots, optionally reads right-side Y-axis
price ticks via Windows WinRT OCR, and reports clean structural signals.
"""

from __future__ import annotations

import ast
import base64
import importlib.util
import io
import json
import logging
import os
import re
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from PIL import Image, ImageOps, ImageStat

from agent.trading.candlestick_patterns import YOLO_CHART_CLASSES

try:
    import onnxruntime as ort  # type: ignore
    ORT_AVAILABLE = True
except ImportError:
    ort = None
    ORT_AVAILABLE = False

ULTRALYTICS_AVAILABLE = importlib.util.find_spec("ultralytics") is not None
YOLO: Any = None  # Lazy-imported only when .pt fallback is needed (avoids sandbox AppData touch)

logger = logging.getLogger("ChartYoloDetector")

DEFAULT_MODEL_DIR = Path(__file__).resolve().parent / "models"


def _ocr_yaxis_ticks(pil_img: Image.Image) -> List[Tuple[float, float]]:
    """
    Extract `(y_pixel_in_full_image, numeric_price)` ticks from the right-most 18%
    strip of a chart image using Windows native WinRT OCR (`Windows.Media.Ocr`).
    """
    if os.name != "nt":
        return []
    w, h = pil_img.size
    if w < 120 or h < 120:
        return []

    crop_x = int(w * 0.82)
    strip = pil_img.convert("RGB").crop((crop_x, 0, w, h))
    mean_luma = ImageStat.Stat(strip.convert("L")).mean[0]
    prep = ImageOps.invert(strip) if mean_luma < 115 else strip
    scale = 2
    prep = prep.resize((prep.width * scale, prep.height * scale), Image.Resampling.BICUBIC)

    tmp_path = ""
    try:
        tmp_path = tempfile.mktemp(suffix=".png")
        prep.save(tmp_path, "PNG")
        ps_script = (
            "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
            "Add-Type -AssemblyName System.Runtime.WindowsRuntime; "
            "[void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]; "
            "[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]; "
            "[void][Windows.Globalization.Language, Windows.Foundation, ContentType=WindowsRuntime]; "
            "$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { "
            "$_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and "
            "$_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*' })[0]; "
            "function Await($t, $resType) { $m = $asTask.MakeGenericMethod($resType); $task = $m.Invoke($null, @($t)); $task.Wait(); return $task.Result }; "
            f"$fs = [System.IO.File]::OpenRead('{tmp_path}'); "
            "$s = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($fs); "
            "$dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($s)) ([Windows.Graphics.Imaging.BitmapDecoder]); "
            "$bmp = Await ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap]); "
            "$eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US')); "
            "if ($eng -eq $null) { $eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }; "
            "$ocr = Await ($eng.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult]); "
            "$fs.Dispose(); "
            "$out = @(); "
            "foreach ($ln in $ocr.Lines) { "
            "$ys=@(); $ye=@(); "
            "foreach ($wd in $ln.Words) { $rc=$wd.BoundingRect; $ys+=[int]$rc.Y; $ye+=[int]($rc.Y+$rc.Height) }; "
            "$txt = ([string]$ln.Text -replace '[\\x00-\\x1F\\x7F]', ' ').Trim(); "
            "if ($ys.Count -gt 0 -and $txt) { $out += @{ text=$txt; yc=((($ys|Measure-Object -Minimum).Minimum + ($ye|Measure-Object -Maximum).Maximum)/2.0) } } }; "
            "ConvertTo-Json -InputObject @($out) -Compress"
        )
        enc = base64.b64encode(ps_script.encode("utf-16-le")).decode("ascii")
        sp = subprocess.run(
            ["powershell", "-NoProfile", "-EncodedCommand", enc],
            capture_output=True,
            text=True,
            timeout=6.0,
        )
        raw = (sp.stdout or "").strip()
        if not raw:
            return []
        s_i, e_i = raw.find("["), raw.rfind("]")
        if s_i == -1 or e_i <= s_i:
            return []
        rows = json.loads(re.sub(r"[\x00-\x1f\x7f]", " ", raw[s_i:e_i + 1]), strict=False)
        if isinstance(rows, dict):
            rows = [rows]

        ticks: List[Tuple[float, float]] = []
        num_pat = re.compile(r"(?<![A-Za-z0-9.])(\d{1,7}(?:,\d{3})*(?:\.\d{1,4})?)")
        for row in rows:
            txt = str(row.get("text") or "").replace(" ", "")
            m = num_pat.search(txt)
            if not m:
                continue
            try:
                val = float(m.group(1).replace(",", ""))
                yc = float(row["yc"]) / float(scale)
                if val > 0:
                    ticks.append((yc, val))
            except Exception:
                continue
        ticks.sort(key=lambda item: item[0])  # top-of-image y=0 has highest price
        return ticks
    except Exception:
        return []
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass


def fit_price_scale(ticks: List[Tuple[float, float]], img_height: int) -> Optional[Tuple[float, float, Any]]:
    """
    Fit linear `price(y) = intercept + slope * y` (filtering OCR outliers where
    slope isn't decreasing downward). Returns `(chart_y_min, chart_y_max, price_at_y_fn)`.
    """
    if len(ticks) < 2 or img_height <= 10:
        return None
    # Keep longest monotonically decreasing subsequence of prices top->bottom
    valid: List[Tuple[float, float]] = []
    for y_val, p_val in ticks:
        if not valid or p_val < valid[-1][1]:
            valid.append((y_val, p_val))
    if len(valid) < 2:
        # Pairwise check ignoring one noisy top/bottom badge
        ys = np.array([t[0] for t in ticks], dtype=np.float64)
        ps = np.array([t[1] for t in ticks], dtype=np.float64)
        if np.ptp(ys) < 20:
            return None
        slope, intercept = np.polyfit(ys, ps, 1)
    else:
        ys = np.array([t[0] for t in valid], dtype=np.float64)
        ps = np.array([t[1] for t in valid], dtype=np.float64)
        if np.ptp(ys) < 20:
            return None
        slope, intercept = np.polyfit(ys, ps, 1)

    if slope >= 0:  # Charts always decrease in price as pixel y moves downward
        return None

    def _map_y(y_px: float) -> float:
        return float(intercept + slope * float(y_px))

    p_top = max(0.0, _map_y(img_height * 0.04))
    p_bot = max(0.0, _map_y(img_height * 0.90))
    return (min(p_top, p_bot), max(p_top, p_bot), _map_y)


def _nms_xyxy(boxes: np.ndarray, scores: np.ndarray, iou_thresh: float = 0.45) -> List[int]:
    """Pure-NumPy greedy Non-Maximum Suppression on `[N, 4]` xyxy boxes."""
    if len(boxes) == 0:
        return []
    x1 = boxes[:, 0]
    y1 = boxes[:, 1]
    x2 = boxes[:, 2]
    y2 = boxes[:, 3]
    areas = np.maximum(0.0, x2 - x1) * np.maximum(0.0, y2 - y1)
    order = scores.argsort()[::-1]
    keep: List[int] = []
    while order.size > 0:
        i = int(order[0])
        keep.append(i)
        if order.size == 1:
            break
        xx1 = np.maximum(x1[i], x1[order[1:]])
        yy1 = np.maximum(y1[i], y1[order[1:]])
        xx2 = np.minimum(x2[i], x2[order[1:]])
        yy2 = np.minimum(y2[i], y2[order[1:]])
        inter = np.maximum(0.0, xx2 - xx1) * np.maximum(0.0, yy2 - yy1)
        union = areas[i] + areas[order[1:]] - inter + 1e-6
        iou = inter / union
        inds = np.where(iou <= iou_thresh)[0]
        order = order[inds + 1]
    return keep


def _letterbox_rgb(rgb: Image.Image, imgsz: int) -> Tuple[np.ndarray, float, float, float]:
    """Ultralytics-compatible square letterbox returning `[1, 3, imgsz, imgsz]` float32."""
    w, h = rgb.size
    scale = min(float(imgsz) / max(1.0, float(w)), float(imgsz) / max(1.0, float(h)))
    new_w = int(round(w * scale))
    new_h = int(round(h * scale))
    if (w, h) != (new_w, new_h):
        resample = Image.Resampling.BILINEAR if hasattr(Image, "Resampling") else Image.BILINEAR
        resized = rgb.resize((new_w, new_h), resample)
    else:
        resized = rgb
    dw = (imgsz - new_w) * 0.5
    dh = (imgsz - new_h) * 0.5
    left = int(round(dw - 0.1))
    top = int(round(dh - 0.1))
    canvas = Image.new("RGB", (imgsz, imgsz), (114, 114, 114))
    canvas.paste(resized, (left, top))
    arr = np.asarray(canvas, dtype=np.float32) / 255.0
    blob = np.transpose(arr, (2, 0, 1))[None, ...].copy()
    return blob, scale, float(left), float(top)


class ChartYoloDetector:
    """Thread-safe YOLOv8 ONNX/PyTorch detector for candlestick & S/R detection."""

    def __init__(self, model_dir: Path | str = DEFAULT_MODEL_DIR) -> None:
        self.model_dir = Path(model_dir)
        self._lock = threading.Lock()
        self._model: Optional[Any] = None
        self._ort_session: Optional[Any] = None
        self._ort_input_name: str = "images"
        self._ort_imgsz: Optional[int] = None
        self._ort_names: Dict[int, str] = {}
        self._meta: Dict[str, Any] = {}
        self._loaded_mtime: float = -1.0

    @property
    def onnx_path(self) -> Path:
        primary = self.model_dir / "rekha_scan_best.onnx"
        legacy = self.model_dir / "chart_yolo_best.onnx"
        return primary if (primary.exists() or not legacy.exists()) else legacy

    @property
    def pt_path(self) -> Path:
        primary = self.model_dir / "rekha_scan_best.pt"
        legacy = self.model_dir / "chart_yolo_best.pt"
        return primary if (primary.exists() or not legacy.exists()) else legacy

    @property
    def meta_path(self) -> Path:
        primary = self.model_dir / "rekha_scan_meta.json"
        legacy = self.model_dir / "chart_yolo_meta.json"
        return primary if (primary.exists() or not legacy.exists()) else legacy

    def _weights_file(self) -> Optional[Path]:
        if ORT_AVAILABLE and self.onnx_path.exists():
            return self.onnx_path
        if ULTRALYTICS_AVAILABLE and self.pt_path.exists():
            return self.pt_path
        if self.onnx_path.exists():
            return self.onnx_path
        if self.pt_path.exists():
            return self.pt_path
        return None

    def _ensure_loaded(self) -> bool:
        wf = self._weights_file()
        if wf is None:
            return False
        use_ort = wf.suffix.lower() == ".onnx" and ORT_AVAILABLE and ort is not None
        if not use_ort and not ULTRALYTICS_AVAILABLE:
            return False
        try:
            mtime = os.path.getmtime(wf)
        except OSError:
            return False

        with self._lock:
            if (self._ort_session is not None or self._model is not None) and mtime == self._loaded_mtime:
                return True
            try:
                meta: Dict[str, Any] = {}
                if self.meta_path.exists():
                    meta = json.loads(self.meta_path.read_text(encoding="utf-8"))

                self._model = None
                self._ort_session = None
                self._ort_names = {}
                self._ort_imgsz = None

                if use_ort:
                    sess = ort.InferenceSession(str(wf), providers=["CPUExecutionProvider"])
                    inp = sess.get_inputs()[0]
                    self._ort_input_name = inp.name
                    ishape = getattr(inp, "shape", None) or []
                    if len(ishape) == 4 and isinstance(ishape[2], int) and ishape[2] > 0:
                        self._ort_imgsz = int(ishape[2])
                    try:
                        raw_meta = sess.get_modelmeta().custom_metadata_map or {}
                        if "names" in raw_meta:
                            parsed_names = ast.literal_eval(raw_meta["names"])
                            if isinstance(parsed_names, dict):
                                self._ort_names = {int(k): str(v) for k, v in parsed_names.items()}
                    except Exception:
                        pass
                    self._ort_session = sess
                else:
                    yolo_cls = YOLO
                    if yolo_cls is None:
                        from ultralytics import YOLO as yolo_cls  # type: ignore
                    self._model = yolo_cls(str(wf), task="detect")

                self._meta = meta
                self._loaded_mtime = mtime
                logger.info(f"Loaded ChartYoloDetector weights from {wf} (ort={use_ort})")
                return True
            except Exception as exc:
                logger.warning(f"Failed loading ChartYoloDetector weights at {wf}: {exc}")
                self._model = None
                self._ort_session = None
                return False

    @property
    def is_available(self) -> bool:
        return self._ensure_loaded()

    def status(self) -> Dict[str, Any]:
        loaded = self._ensure_loaded()
        wf = self._weights_file()
        return {
            "available": loaded,
            "model_name": self._meta.get("model_name", "Rekha-Scan"),
            "backend": "onnxruntime" if (loaded and self._ort_session is not None) else ("ultralytics" if loaded else None),
            "onnxruntime_installed": ORT_AVAILABLE,
            "ultralytics_installed": ULTRALYTICS_AVAILABLE,
            "weights_path": str(wf) if wf else str(self.onnx_path),
            "meta_path": str(self.meta_path),
            "model_weights": self._meta.get("model_weights") if loaded else None,
            "imgsz": self._ort_imgsz or self._meta.get("imgsz", 640),
            "classes": self._meta.get("classes", YOLO_CHART_CLASSES),
            "val_metrics": self._meta.get("val_metrics") if loaded else None,
            "test_metrics": self._meta.get("test_metrics") if loaded else None,
        }

    def _run_ort_raw(self, rgb: Image.Image, imgsz: int, conf: float, iou: float = 0.45) -> Tuple[np.ndarray, np.ndarray, np.ndarray, Dict[int, str]]:
        """Run CPU ONNXRuntime inference and decode raw `(1, 4+nc, N)` or end2end `(1, K, 6)` outputs."""
        assert self._ort_session is not None
        w, h = rgb.size
        blob, scale, pad_l, pad_t = _letterbox_rgb(rgb, imgsz)
        raw = self._ort_session.run(None, {self._ort_input_name: blob})[0]
        arr = np.asarray(raw, dtype=np.float32)
        if arr.ndim == 3:
            arr = arr[0]

        expected_nc = max(len(self._ort_names), len(self._meta.get("classes") or YOLO_CHART_CLASSES))
        if arr.ndim == 2 and arr.shape[1] == 6 and arr.shape[0] <= 1000 and arr.shape[0] != (4 + expected_nc):
            # Already-NMSed end2end output: [x1, y1, x2, y2, conf, cls]
            scores = arr[:, 4]
            mask = scores >= float(conf)
            arr = arr[mask]
            xyxy = arr[:, :4].copy()
            confs = arr[:, 4].astype(np.float32)
            clss = arr[:, 5].astype(int)
        else:
            # Standard YOLOv8 Detect output: [4+nc, N] -> transpose to [N, 4+nc]
            if arr.ndim == 2 and (arr.shape[0] == (4 + expected_nc) or arr.shape[0] < arr.shape[1]):
                arr = arr.T
            cls_scores = arr[:, 4:]
            if cls_scores.shape[1] == 0:
                return np.zeros((0, 4)), np.zeros((0,)), np.zeros((0,), dtype=int), self._ort_names
            clss_all = np.argmax(cls_scores, axis=1)
            confs_all = cls_scores[np.arange(len(clss_all)), clss_all]
            mask = confs_all >= float(conf)
            if not np.any(mask):
                return np.zeros((0, 4)), np.zeros((0,)), np.zeros((0,), dtype=int), self._ort_names

            kept = arr[mask]
            confs = confs_all[mask]
            clss = clss_all[mask].astype(int)

            cx, cy, bw, bh = kept[:, 0], kept[:, 1], kept[:, 2], kept[:, 3]
            xyxy = np.stack([cx - bw * 0.5, cy - bh * 0.5, cx + bw * 0.5, cy + bh * 0.5], axis=1)
            # Class-aware offset NMS matching Ultralytics non_max_suppression(max_wh=7680)
            offset = (clss.astype(np.float32) * 7680.0)[:, None]
            keep_idx = _nms_xyxy(xyxy + offset, confs, iou_thresh=iou)
            xyxy = xyxy[keep_idx]
            confs = confs[keep_idx]
            clss = clss[keep_idx]

        if len(xyxy) > 0:
            xyxy[:, [0, 2]] = np.clip((xyxy[:, [0, 2]] - pad_l) / scale, 0.0, float(w))
            xyxy[:, [1, 3]] = np.clip((xyxy[:, [1, 3]] - pad_t) / scale, 0.0, float(h))

        return xyxy, confs, clss, self._ort_names

    def detect_pil(
        self,
        im: Image.Image,
        conf: float = 0.25,
        map_prices: bool = True,
    ) -> Optional[Dict[str, Any]]:
        if not self._ensure_loaded() or (self._ort_session is None and self._model is None):
            return None
        try:
            rgb = im.convert("RGB")
            w, h = rgb.size
            imgsz = int(self._ort_imgsz or self._meta.get("imgsz", 640))
            classes: List[str] = list(self._meta.get("classes") or YOLO_CHART_CLASSES)

            if self._ort_session is not None:
                xyxy_arr, conf_arr, cls_arr, names_dict = self._run_ort_raw(rgb, imgsz=imgsz, conf=conf)
            else:
                results = self._model.predict(rgb, imgsz=imgsz, conf=conf, verbose=False)
                xyxy_arr = np.zeros((0, 4))
                conf_arr = np.zeros((0,))
                cls_arr = np.zeros((0,), dtype=int)
                names_dict = {}
                if results:
                    boxes = getattr(results[0], "boxes", None)
                    names_dict = getattr(results[0], "names", None) or {}
                    if boxes is not None and len(boxes) > 0:
                        xyxy_arr = boxes.xyxy.cpu().numpy() if hasattr(boxes.xyxy, "cpu") else np.asarray(boxes.xyxy)
                        conf_arr = boxes.conf.cpu().numpy() if hasattr(boxes.conf, "cpu") else np.asarray(boxes.conf)
                        cls_arr = boxes.cls.cpu().numpy().astype(int) if hasattr(boxes.cls, "cpu") else np.asarray(boxes.cls, dtype=int)

            price_scale = fit_price_scale(_ocr_yaxis_ticks(rgb), h) if map_prices else None
            y_min_p = round(price_scale[0], 4) if price_scale else None
            y_max_p = round(price_scale[1], 4) if price_scale else None
            map_fn = price_scale[2] if price_scale else None

            detections: List[Dict[str, Any]] = []
            patterns: List[str] = []
            support_prices: List[float] = []
            resistance_prices: List[float] = []

            if len(xyxy_arr) > 0:
                for (x1, y1, x2, y2), c_score, cid in zip(xyxy_arr, conf_arr, cls_arr):
                    if 0 <= int(cid) < len(classes):
                        lbl = classes[int(cid)]
                    else:
                        lbl = str(names_dict.get(int(cid), f"class_{int(cid)}"))
                    yc = float(y1 + y2) * 0.5
                    xc = float(x1 + x2) * 0.5
                    item: Dict[str, Any] = {
                        "label": lbl,
                        "confidence": round(float(c_score), 4),
                        "bbox_xyxy": [round(float(x1), 1), round(float(y1), 1), round(float(x2), 1), round(float(y2), 1)],
                        "center_norm": [round(xc / max(1.0, float(w)), 4), round(yc / max(1.0, float(h)), 4)],
                    }
                    if map_fn is not None:
                        p_high = round(max(0.0, map_fn(float(y1))), 4)
                        p_low = round(max(0.0, map_fn(float(y2))), 4)
                        p_mid = round(max(0.0, map_fn(yc)), 4)
                        item["price_low"] = min(p_low, p_high)
                        item["price_high"] = max(p_low, p_high)
                        item["price_mid"] = p_mid
                        if lbl == "support_zone":
                            support_prices.append(p_mid)
                        elif lbl == "resistance_zone":
                            resistance_prices.append(p_mid)
                    if lbl not in ("support_zone", "resistance_zone") and lbl not in patterns:
                        patterns.append(lbl)
                    detections.append(item)

            detections.sort(key=lambda d: d["confidence"], reverse=True)
            return {
                "available": True,
                "model_name": self._meta.get("model_name", "Rekha-Scan"),
                "imgsz": imgsz,
                "chart_y_min": y_min_p,
                "chart_y_max": y_max_p,
                "detections": detections[:25],
                "patterns": patterns,
                "support_prices": sorted(set(round(p, 2) for p in support_prices)),
                "resistance_prices": sorted(set(round(p, 2) for p in resistance_prices)),
            }
        except Exception as exc:
            logger.warning(f"ChartYoloDetector inference error: {exc}")
            return None

    def detect_path(self, image_path: str | Path, conf: float = 0.25, map_prices: bool = True) -> Optional[Dict[str, Any]]:
        path = Path(image_path)
        if not path.exists() or not self._ensure_loaded():
            return None
        try:
            with Image.open(path) as im:
                return self.detect_pil(im, conf=conf, map_prices=map_prices)
        except Exception as exc:
            logger.warning(f"ChartYoloDetector failed reading {path}: {exc}")
            return None

    def detect_base64(self, image_b64: str, conf: float = 0.25, map_prices: bool = True) -> Optional[Dict[str, Any]]:
        if not image_b64 or not self._ensure_loaded():
            return None
        try:
            raw = image_b64.split(",", 1)[1] if "," in image_b64 else image_b64
            data = base64.b64decode(raw)
            with Image.open(io.BytesIO(data)) as im:
                return self.detect_pil(im, conf=conf, map_prices=map_prices)
        except Exception as exc:
            logger.warning(f"ChartYoloDetector failed decoding base64 image: {exc}")
            return None


chart_yolo_detector = ChartYoloDetector()
