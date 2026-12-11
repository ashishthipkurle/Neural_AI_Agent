"""
YOLOv8 Candlestick & Support/Resistance Detector Trainer + ONNX Exporter.

Trains Ultralytics YOLOv8/YOLO11 (`yolov8s.pt` / `yolo11s.pt`) with chart-safe
augmentations (`fliplr=0.0`, `flipud=0.0`, `degrees=0.0`), evaluates on `val`/`test`,
and exports Rekha-Scan (`rekha_scan_best.onnx` + `rekha_scan_meta.json`).
"""

from __future__ import annotations

import argparse
import json
import logging
import shutil
from pathlib import Path
from typing import Any, Dict, Optional, Sequence

import yaml

from agent.trading.candlestick_patterns import YOLO_CHART_CLASSES

logger = logging.getLogger("TrainChartYolo")


def _prepare_resolved_yaml(dataset_dir: Path, work_dir: Path) -> Path:
    """Write a resolved copy of `data.yaml` inside writable `work_dir` (handles read-only /kaggle/input)."""
    src_yaml = dataset_dir / "data.yaml"
    if not src_yaml.exists():
        raise FileNotFoundError(f"Expected data.yaml inside {dataset_dir}")
    cfg = yaml.safe_load(src_yaml.read_text(encoding="utf-8")) or {}
    cfg["path"] = str(dataset_dir.resolve())
    cfg.setdefault("train", "images/train")
    cfg.setdefault("val", "images/val")
    if (dataset_dir / "images" / "test").exists():
        cfg.setdefault("test", "images/test")
    cfg.setdefault("nc", len(YOLO_CHART_CLASSES))
    cfg.setdefault("names", YOLO_CHART_CLASSES)
    work_dir.mkdir(parents=True, exist_ok=True)
    resolved = work_dir / "data_resolved.yaml"
    resolved.write_text(yaml.safe_dump(cfg, sort_keys=False), encoding="utf-8")
    return resolved


def train_yolo_chart_model(
    dataset_dir: Path | str,
    output_dir: Path | str,
    model_weights: str = "yolov8m.pt",
    epochs: int = 80,
    batch_size: int = 16,
    imgsz: int = 640,
    patience: int = 16,
    device: Optional[str] = None,
    workers: int = 2,
) -> Dict[str, Any]:
    """Fine-tune YOLO detector on chart images with flip/rotation disabled and export ONNX."""
    from ultralytics import YOLO

    ds_root = Path(dataset_dir).resolve()
    out_root = Path(output_dir).resolve()
    out_root.mkdir(parents=True, exist_ok=True)
    runs_dir = out_root / "yolo_runs"

    resolved_yaml = _prepare_resolved_yaml(ds_root, out_root)
    cfg = yaml.safe_load(resolved_yaml.read_text(encoding="utf-8")) or {}
    class_names = list(cfg.get("names") or YOLO_CHART_CLASSES)

    model = YOLO(model_weights)
    train_kwargs: Dict[str, Any] = {
        "data": str(resolved_yaml),
        "epochs": int(epochs),
        "batch": int(batch_size),
        "imgsz": int(imgsz),
        "patience": int(patience),
        "project": str(runs_dir),
        "name": "chart_detector",
        "exist_ok": True,
        "workers": int(workers),
        "cos_lr": True,
        "close_mosaic": 12,
        # CRITICAL for candlestick/trend direction integrity: NEVER flip or rotate charts
        "fliplr": 0.0,
        "flipud": 0.0,
        "degrees": 0.0,
        "mosaic": 0.25,
        "mixup": 0.0,
        "hsv_h": 0.015,
        "hsv_s": 0.25,
        "hsv_v": 0.25,
        "verbose": True,
    }
    if device is not None:
        train_kwargs["device"] = device

    model.train(**train_kwargs)

    save_dir = Path(getattr(model.trainer, "save_dir", runs_dir / "chart_detector"))
    best_pt = save_dir / "weights" / "best.pt"
    if not best_pt.exists():
        best_pt = save_dir / "weights" / "last.pt"

    best_model = YOLO(str(best_pt)) if best_pt.exists() else model

    val_metrics: Dict[str, float] = {}
    test_metrics: Dict[str, float] = {}
    try:
        v_res = best_model.val(data=str(resolved_yaml), split="val", imgsz=int(imgsz))
        val_metrics = {
            "map50": round(float(getattr(v_res.box, "map50", 0.0)), 4),
            "map50_95": round(float(getattr(v_res.box, "map", 0.0)), 4),
            "precision": round(float(getattr(v_res.box, "mp", 0.0)), 4),
            "recall": round(float(getattr(v_res.box, "mr", 0.0)), 4),
        }
    except Exception as exc:
        logger.warning(f"Validation pass warning: {exc}")

    if (ds_root / "images" / "test").exists() and any((ds_root / "images" / "test").iterdir()):
        try:
            t_res = best_model.val(data=str(resolved_yaml), split="test", imgsz=int(imgsz))
            test_metrics = {
                "map50": round(float(getattr(t_res.box, "map50", 0.0)), 4),
                "map50_95": round(float(getattr(t_res.box, "map", 0.0)), 4),
                "precision": round(float(getattr(t_res.box, "mp", 0.0)), 4),
                "recall": round(float(getattr(t_res.box, "mr", 0.0)), 4),
            }
        except Exception as exc:
            logger.warning(f"Test evaluation warning: {exc}")

    exported_path = Path(best_model.export(format="onnx", imgsz=int(imgsz), opset=12))
    out_onnx = out_root / "rekha_scan_best.onnx"
    out_pt = out_root / "rekha_scan_best.pt"
    if exported_path.exists():
        shutil.copy2(exported_path, out_onnx)
    if best_pt.exists():
        shutil.copy2(best_pt, out_pt)

    meta = {
        "model_name": "Rekha-Scan",
        "model_weights": model_weights,
        "imgsz": int(imgsz),
        "classes": class_names,
        "val_metrics": val_metrics,
        "test_metrics": test_metrics,
        "onnx_file": out_onnx.name,
        "pt_file": out_pt.name if out_pt.exists() else None,
    }
    (out_root / "rekha_scan_meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    logger.info(f"YOLO training finished: {out_onnx} | val={val_metrics} | test={test_metrics}")
    return meta


def main(argv: Optional[Sequence[str]] = None) -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(name)s - %(levelname)s - %(message)s")
    parser = argparse.ArgumentParser(description="Train YOLOv8 chart pattern + S/R detector.")
    parser.add_argument("--dataset-dir", default="data/yolo_chart_dataset")
    parser.add_argument("--output-dir", default="agent/trading/models")
    parser.add_argument("--model", default="yolov8m.pt")
    parser.add_argument("--epochs", type=int, default=80)
    parser.add_argument("--batch-size", type=int, default=16)
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--patience", type=int, default=16)
    parser.add_argument("--device", default=None)
    parser.add_argument("--workers", type=int, default=2)
    args = parser.parse_args(argv)

    summary = train_yolo_chart_model(
        dataset_dir=args.dataset_dir,
        output_dir=args.output_dir,
        model_weights=args.model,
        epochs=args.epochs,
        batch_size=args.batch_size,
        imgsz=args.imgsz,
        patience=args.patience,
        device=args.device,
        workers=args.workers,
    )
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
