"""
YOLOv8 Chart Dataset Builder & Clean Roboflow Merger.

Builds a unified 12-class YOLOv8 detection dataset (`YOLO_CHART_CLASSES`) combining:
1. Cleaned real-chart Roboflow YOLOv8 archives (`Candle Stick Pattern Detection`,
   `support`, `resistance` — keeping `valid`/`test` strictly separated).
2. Auto-labeled 40-70 candle OHLCV chart images rendered with pixel-exact bounding
   boxes computed directly from `ax_price.transData.transform(...)` around
   TA-Lib / geometric candlestick patterns and swing support/resistance zones.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import logging
import random
import shutil
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle
import numpy as np
import pandas as pd
from PIL import Image
import yaml

from agent.trading.candlestick_patterns import (
    YOLO_CHART_CLASSES,
    detect_swing_sr_boxes,
    scan_window_pattern_boxes,
)
from agent.trading.training.chart_dataset_builder import (
    DEFAULT_YFINANCE_SYMBOLS,
    assign_chronological_splits,
    fetch_binance_ohlcv_ccxt,
    fetch_yfinance_ohlcv,
)

logger = logging.getLogger("YoloDatasetBuilder")

YOLO_CLASS_TO_ID: Dict[str, int] = {name: idx for idx, name in enumerate(YOLO_CHART_CLASSES)}

ROBOFLOW_TO_YOLO: Dict[str, str] = {
    "bullish- hammer": "hammer",
    "bullish: hammer": "hammer",
    "hammer": "hammer",
    "bullish- inverted hammer": "inverted_hammer",
    "bullish: inverted hammer": "inverted_hammer",
    "inverted hammer": "inverted_hammer",
    "inverted_hammer": "inverted_hammer",
    "bearish- shooting star": "shooting_star",
    "bearish: shooting star": "shooting_star",
    "shooting star": "shooting_star",
    "shooting_star": "shooting_star",
    "bullish- engulfing": "bullish_engulfing",
    "bullish: engulfing": "bullish_engulfing",
    "bullish- kicker": "bullish_engulfing",
    "bullish: kicker": "bullish_engulfing",
    "bullish_engulfing": "bullish_engulfing",
    "bearish- engulfing": "bearish_engulfing",
    "bearish: engulfing": "bearish_engulfing",
    "bearish- kicker": "bearish_engulfing",
    "bearish: kicker": "bearish_engulfing",
    "bearish_engulfing": "bearish_engulfing",
    "bullish- morning star doji": "morning_star",
    "bullish: morning star doji": "morning_star",
    "bullish- abandoned baby": "morning_star",
    "bullish: abandoned baby": "morning_star",
    "morning_star": "morning_star",
    "bearish- evening star doji": "evening_star",
    "bearish: evening star doji": "evening_star",
    "bearish- abandoned baby": "evening_star",
    "bearish: abandoned baby": "evening_star",
    "evening_star": "evening_star",
    "bullish- 3 white soldiers": "bullish_momentum",
    "bullish: 3 white soldiers": "bullish_momentum",
    "bullish- 3 line strike": "bullish_momentum",
    "bullish: 3 line strike": "bullish_momentum",
    "bullish- tweezer bottom": "bullish_momentum",
    "bullish: tweezer bottom": "bullish_momentum",
    "bullish_momentum": "bullish_momentum",
    "bearish- 3 black crows": "bearish_momentum",
    "bearish: 3 black crows": "bearish_momentum",
    "bearish- 3 line strike": "bearish_momentum",
    "bearish: 3 line strike": "bearish_momentum",
    "bearish- tweezer top": "bearish_momentum",
    "bearish: tweezer top": "bearish_momentum",
    "bearish_momentum": "bearish_momentum",
    "support-breakout": "support_zone",
    "support_zone": "support_zone",
    "support": "support_zone",
    "resistance-emerging": "resistance_zone",
    "resistance-breakout": "resistance_zone",
    "resistance_zone": "resistance_zone",
    "resistance": "resistance_zone",
    "doji": "doji",
}


def map_roboflow_class(raw_name: str) -> Optional[str]:
    key = " ".join((raw_name or "").strip().lower().split())
    return ROBOFLOW_TO_YOLO.get(key)


def _split_folder_name(raw_split: str) -> str:
    low = raw_split.strip().lower()
    if low in ("valid", "val", "validation"):
        return "val"
    if low == "test":
        return "test"
    return "train"


def _ensure_split_dirs(out_root: Path) -> None:
    for sp in ("train", "val", "test"):
        (out_root / "images" / sp).mkdir(parents=True, exist_ok=True)
        (out_root / "labels" / sp).mkdir(parents=True, exist_ok=True)


def ingest_roboflow_zip(
    zip_path: Path | str,
    output_dir: Path | str,
    seen_md5: Optional[set] = None,
    prefix: Optional[str] = None,
    train_repeat: int = 1,
) -> Dict[str, Any]:
    """
    Safely import a clean YOLOv8 Roboflow zip archive into `output_dir`, mapping classes
    into `YOLO_CHART_CLASSES` and skipping corrupted/unmapped archives or duplicate images.
    """
    zp = Path(zip_path)
    out_root = Path(output_dir)
    _ensure_split_dirs(out_root)
    if seen_md5 is None:
        seen_md5 = set()
    if not zp.exists():
        logger.warning(f"Roboflow zip not found: {zp}")
        return {"zip": str(zp), "skipped": "missing", "images": 0, "boxes": 0}

    safe_prefix = prefix or "".join(c if c.isalnum() else "_" for c in zp.stem).strip("_").lower()[:24]
    stats = {"zip": zp.name, "images": 0, "boxes": 0, "duplicates_skipped": 0, "splits": {"train": 0, "val": 0, "test": 0}}

    with zipfile.ZipFile(zp, "r") as zf:
        names = zf.namelist()
        yaml_candidates = [n for n in names if n.endswith((".yaml", ".yml"))]
        if not yaml_candidates:
            return {**stats, "skipped": "no_yaml"}
        cfg = yaml.safe_load(zf.read(yaml_candidates[0]).decode("utf-8", errors="replace")) or {}
        raw_names = cfg.get("names") or []
        if isinstance(raw_names, dict):
            raw_names = [raw_names[k] for k in sorted(raw_names.keys())]

        id_remap: Dict[int, int] = {}
        for orig_idx, raw_lbl in enumerate(raw_names):
            mapped = map_roboflow_class(str(raw_lbl))
            if mapped and mapped in YOLO_CLASS_TO_ID:
                id_remap[orig_idx] = YOLO_CLASS_TO_ID[mapped]

        if not id_remap:
            logger.warning(f"Skipping '{zp.name}': zero recognizable chart pattern/S&R class names ({raw_names[:5]}).")
            return {**stats, "skipped": "unmapped_classes"}

        label_lookup: Dict[str, str] = {}
        for entry in names:
            low = entry.lower()
            if "/labels/" in low and low.endswith(".txt"):
                sp = _split_folder_name(entry.split("/")[0] if "/" in entry else "train")
                stem = Path(entry).stem
                label_lookup[f"{sp}::{stem}"] = entry

        for entry in names:
            low = entry.lower()
            if "/images/" not in low or not low.endswith((".jpg", ".jpeg", ".png", ".webp")):
                continue
            sp = _split_folder_name(entry.split("/")[0] if "/" in entry else "train")
            stem = Path(entry).stem
            lbl_entry = label_lookup.get(f"{sp}::{stem}")
            if not lbl_entry:
                continue

            img_bytes = zf.read(entry)
            digest = hashlib.md5(img_bytes).hexdigest()
            if digest in seen_md5:
                stats["duplicates_skipped"] += 1
                continue

            lbl_raw = zf.read(lbl_entry).decode("utf-8", errors="replace").splitlines()
            remapped_lines: List[str] = []
            for line in lbl_raw:
                parts = line.strip().split()
                if len(parts) < 5:
                    continue
                try:
                    orig_cls = int(float(parts[0]))
                    xc, yc, bw, bh = [float(v) for v in parts[1:5]]
                except ValueError:
                    continue
                if orig_cls not in id_remap:
                    continue
                if not (0.0 <= xc <= 1.0 and 0.0 <= yc <= 1.0 and 0.002 <= bw <= 1.0 and 0.002 <= bh <= 1.0):
                    continue
                remapped_lines.append(f"{id_remap[orig_cls]} {xc:.6f} {yc:.6f} {bw:.6f} {bh:.6f}")

            if not remapped_lines:
                continue

            seen_md5.add(digest)
            repeats = max(1, int(train_repeat)) if sp == "train" else 1
            for rep in range(repeats):
                suffix = f"_r{rep}" if rep > 0 else ""
                out_stem = f"rf_{safe_prefix}_{digest[:10]}{suffix}"
                img_out = out_root / "images" / sp / f"{out_stem}.png"
                lbl_out = out_root / "labels" / sp / f"{out_stem}.txt"
                with Image.open(io.BytesIO(img_bytes)) as im:
                    im.convert("RGB").save(img_out, "PNG")
                lbl_out.write_text("\n".join(remapped_lines) + "\n", encoding="utf-8")
                stats["images"] += 1
                stats["boxes"] += len(remapped_lines)
                stats["splits"][sp] += 1

    logger.info(f"Ingested Roboflow '{zp.name}': {stats['images']} imgs, {stats['boxes']} boxes | splits={stats['splits']}")
    return stats


def render_yolo_chart_and_labels(
    window_df: pd.DataFrame,
    out_image_path: Path,
    out_label_path: Path,
    image_size: int = 640,
    theme: str = "dark",
    show_volume: bool = True,
    show_ema: bool = False,
    show_yaxis: bool = False,
    draw_sr_guides: bool = False,
) -> int:
    """
    Render a multi-candle OHLC chart (`image_size`x`image_size`, default 640) and convert
    TA-Lib/geometric candlestick spans + swing S/R zones directly via `ax_price.transData`
    into exact normalized YOLO bounding boxes. Returns the number of boxes written.
    """
    opens = window_df["Open"].to_numpy(dtype=np.float64)
    highs = window_df["High"].to_numpy(dtype=np.float64)
    lows = window_df["Low"].to_numpy(dtype=np.float64)
    closes = window_df["Close"].to_numpy(dtype=np.float64)
    vols = window_df["Volume"].to_numpy(dtype=np.float64)

    pat_boxes = scan_window_pattern_boxes(opens, highs, lows, closes)
    sr_boxes = detect_swing_sr_boxes(highs, lows, closes, left_right=3, max_zones=1)
    if not pat_boxes and not sr_boxes:
        return 0

    if theme == "kubera_light":
        # Exact Kubera Desktop Chart Canvas palette
        bg, grid, fg = "#ffffff", "#eceef6", "#16151f"
        up_col, dn_col = "#0f9d74", "#e5484d"
        sup_col, res_col = "#0f9d74", "#d97706"
        ema_col = "#7c4dff"
    elif theme == "light":
        bg, grid, fg = "#ffffff", "#e5e9f0", "#2a2e39"
        up_col, dn_col = "#089981", "#f23645"
        sup_col, res_col = "#00897b", "#e53935"
        ema_col = "#2962ff"
    else:
        bg, grid, fg = "#131722", "#1e222d", "#9db2bd"
        up_col, dn_col = "#26a69a", "#ef5350"
        sup_col, res_col = "#26a69a", "#ef5350"
        ema_col = "#2962ff"

    dpi = 100
    inches = image_size / float(dpi)
    fig = plt.figure(figsize=(inches, inches), dpi=dpi, facecolor=bg)

    right_margin = 0.88 if show_yaxis else 0.98
    has_vol = bool(show_volume and float(np.sum(vols)) > 0)
    if has_vol:
        gs = fig.add_gridspec(4, 1, hspace=0.05, left=0.02, right=right_margin, top=0.97, bottom=0.04)
        ax_price = fig.add_subplot(gs[:3, 0])
        ax_vol = fig.add_subplot(gs[3, 0], sharex=ax_price)
    else:
        ax_price = fig.add_axes([0.02, 0.04, right_margin - 0.02, 0.93])
        ax_vol = None

    ax_price.set_facecolor(bg)
    ax_price.grid(True, color=grid, linewidth=0.5, alpha=0.65)
    ax_price.set_xticks([])
    if show_yaxis:
        ax_price.yaxis.tick_right()
        ax_price.tick_params(axis="y", colors=fg, labelsize=7, length=2)
    else:
        ax_price.set_yticks([])
    for spine in ax_price.spines.values():
        spine.set_visible(False)

    n = len(closes)
    lo_p, hi_p = float(np.min(lows)), float(np.max(highs))
    pad = max((hi_p - lo_p) * 0.07, hi_p * 1e-4)
    min_body = max((hi_p - lo_p) * 0.006, 1e-9)

    for idx in range(n):
        o, h, l, c = opens[idx], highs[idx], lows[idx], closes[idx]
        col = up_col if c >= o else dn_col
        ax_price.vlines(idx, l, h, color=col, linewidth=1.15, zorder=2)
        bot = min(o, c)
        height = max(abs(c - o), min_body)
        ax_price.add_patch(Rectangle((idx - 0.34, bot), 0.68, height, facecolor=col, edgecolor=col, linewidth=0.6, zorder=3))

    if show_ema and n >= 9:
        ema = pd.Series(closes).ewm(span=9, adjust=False).mean().to_numpy()
        ax_price.plot(np.arange(n), ema, color=ema_col, linewidth=1.2, alpha=0.85, zorder=4)

    if draw_sr_guides:
        for zb in sr_boxes:
            lvl = float(zb.get("level", (zb["low_price"] + zb["high_price"]) / 2.0))
            zcol = sup_col if zb["label"] == "support_zone" else res_col
            ax_price.hlines(lvl, zb["start_bar"], zb["end_bar"], colors=zcol, linestyles="--", linewidth=1.0, alpha=0.75, zorder=1)

    ax_price.set_xlim(-0.8, n - 0.2)
    ax_price.set_ylim(lo_p - pad, hi_p + pad)

    if ax_vol is not None:
        ax_vol.set_facecolor(bg)
        ax_vol.set_xticks([])
        ax_vol.set_yticks([])
        for spine in ax_vol.spines.values():
            spine.set_visible(False)
        v_cols = [up_col if closes[i] >= opens[i] else dn_col for i in range(n)]
        ax_vol.bar(np.arange(n), vols, width=0.68, color=v_cols, alpha=0.45, align="center")
        ax_vol.set_xlim(-0.8, n - 0.2)

    fig.canvas.draw()
    fig_w, fig_h = fig.canvas.get_width_height()

    yolo_lines: List[str] = []
    all_boxes = pat_boxes + sr_boxes
    for bx in all_boxes:
        cls_id = YOLO_CLASS_TO_ID.get(bx["label"])
        if cls_id is None:
            continue
        x0_d = float(bx["start_bar"]) - 0.52
        x1_d = float(bx["end_bar"]) + 0.52
        y0_d = float(bx["low_price"])
        y1_d = float(bx["high_price"])
        p_bl = ax_price.transData.transform((x0_d, y0_d))
        p_tr = ax_price.transData.transform((x1_d, y1_d))

        # Display coords have y=0 at bottom; convert to normalized top-left image coords
        px1 = max(0.0, min(float(fig_w), float(min(p_bl[0], p_tr[0]))))
        px2 = max(0.0, min(float(fig_w), float(max(p_bl[0], p_tr[0]))))
        py1 = max(0.0, min(float(fig_h), float(fig_h - max(p_bl[1], p_tr[1]))))
        py2 = max(0.0, min(float(fig_h), float(fig_h - min(p_bl[1], p_tr[1]))))

        bw = (px2 - px1) / float(fig_w)
        bh = (py2 - py1) / float(fig_h)
        if bw < 0.008 or bh < 0.008:
            continue
        xc = ((px1 + px2) * 0.5) / float(fig_w)
        yc = ((py1 + py2) * 0.5) / float(fig_h)
        yolo_lines.append(f"{cls_id} {xc:.6f} {yc:.6f} {bw:.6f} {bh:.6f}")

    out_image_path.parent.mkdir(parents=True, exist_ok=True)
    out_label_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(str(out_image_path), dpi=dpi, facecolor=bg)
    plt.close(fig)

    with Image.open(out_image_path) as im:
        if im.size != (image_size, image_size) or im.mode != "RGB":
            im.convert("RGB").resize((image_size, image_size), Image.Resampling.BICUBIC).save(out_image_path, "PNG")

    out_label_path.write_text("\n".join(yolo_lines) + ("\n" if yolo_lines else ""), encoding="utf-8")
    return len(yolo_lines)


def build_yolo_dataset(
    output_dir: Path | str,
    series_map: Optional[Dict[Tuple[str, str, str], pd.DataFrame]] = None,
    roboflow_zips: Optional[Sequence[Path | str]] = None,
    window_size: int = 45,
    stride: int = 4,
    image_size: int = 640,
    max_synth_per_split: int = 3500,
    roboflow_train_repeat: int = 3,
    seed: int = 42,
) -> Dict[str, Any]:
    """Build combined clean Roboflow + auto-labeled OHLCV YOLOv8 dataset and `data.yaml`."""
    rng = random.Random(seed)
    out_root = Path(output_dir).resolve()
    _ensure_split_dirs(out_root)

    seen_md5: set = set()
    rf_reports: List[Dict[str, Any]] = []
    if roboflow_zips:
        for zp in roboflow_zips:
            rep = ingest_roboflow_zip(
                zip_path=zp,
                output_dir=out_root,
                seen_md5=seen_md5,
                train_repeat=roboflow_train_repeat,
            )
            rf_reports.append(rep)

    synth_counts = {"train": 0, "val": 0, "test": 0, "boxes": 0}
    if series_map:
        raw_recs: List[Dict[str, Any]] = []
        for (sym, tf, src), df in series_map.items():
            if df is None or len(df) < window_size + 5:
                continue
            opens = df["Open"].to_numpy(dtype=np.float64)
            highs = df["High"].to_numpy(dtype=np.float64)
            lows = df["Low"].to_numpy(dtype=np.float64)
            closes = df["Close"].to_numpy(dtype=np.float64)
            for end_idx in range(window_size, len(df) + 1, max(1, stride)):
                s_idx = end_idx - window_size
                pats = scan_window_pattern_boxes(opens[s_idx:end_idx], highs[s_idx:end_idx], lows[s_idx:end_idx], closes[s_idx:end_idx])
                srs = detect_swing_sr_boxes(highs[s_idx:end_idx], lows[s_idx:end_idx], closes[s_idx:end_idx], max_zones=1)
                if not pats and not srs:
                    continue
                end_ts = df.index[end_idx - 1]
                raw_recs.append({
                    "symbol": sym,
                    "timeframe": tf,
                    "source": src,
                    "start_idx": s_idx,
                    "end_idx": end_idx,
                    "end_epoch": float(end_ts.timestamp()),
                    "end_timestamp": end_ts.isoformat(),
                    "has_pattern": bool(pats),
                })

        if raw_recs:
            split_recs = assign_chronological_splits(
                raw_recs,
                train_ratio=0.70,
                val_ratio=0.15,
                embargo_windows=max(1, window_size // max(1, stride)),
            )
            for sp in ("train", "val", "test"):
                sp_rows = [r for r in split_recs if r["split"] == sp]
                # Prefer windows containing candlestick patterns when capping count
                with_pat = [r for r in sp_rows if r["has_pattern"]]
                no_pat = [r for r in sp_rows if not r["has_pattern"]]
                rng.shuffle(no_pat)
                ordered = with_pat + no_pat
                if max_synth_per_split and len(ordered) > max_synth_per_split:
                    ordered = ordered[:max_synth_per_split]
                theme_cycle = ("dark", "kubera_light", "dark", "kubera_light", "light")
                for idx, rec in enumerate(ordered):
                    df = series_map[(rec["symbol"], rec["timeframe"], rec["source"])]
                    win_df = df.iloc[rec["start_idx"]:rec["end_idx"]]
                    safe_sym = "".join(c if c.isalnum() else "_" for c in rec["symbol"]).strip("_").lower()
                    uid = hashlib.md5(f"{rec['symbol']}|{rec['timeframe']}|{rec['end_timestamp']}".encode("utf-8")).hexdigest()[:10]
                    stem = f"ohlcv_{safe_sym}_{rec['timeframe']}_{idx:05d}_{uid}"
                    img_p = out_root / "images" / sp / f"{stem}.png"
                    lbl_p = out_root / "labels" / sp / f"{stem}.txt"
                    nb = render_yolo_chart_and_labels(
                        window_df=win_df,
                        out_image_path=img_p,
                        out_label_path=lbl_p,
                        image_size=image_size,
                        theme=theme_cycle[idx % len(theme_cycle)],
                        show_volume=(idx % 3 != 2),
                        show_ema=(idx % 2 == 0),
                        show_yaxis=(idx % 2 == 0),
                        draw_sr_guides=(idx % 3 == 0),
                    )
                    if nb > 0:
                        synth_counts[sp] += 1
                        synth_counts["boxes"] += nb
                    elif img_p.exists():
                        img_p.unlink(missing_ok=True)
                        lbl_p.unlink(missing_ok=True)

    # Compute final dataset summary & write Ultralytics data.yaml (relative paths for Kaggle/Colab portability)
    final_splits = {sp: len(list((out_root / "images" / sp).glob("*.png"))) for sp in ("train", "val", "test")}
    class_counts = {c: 0 for c in YOLO_CHART_CLASSES}
    for sp in ("train", "val", "test"):
        for lf in (out_root / "labels" / sp).glob("*.txt"):
            for ln in lf.read_text(encoding="utf-8").splitlines():
                parts = ln.strip().split()
                if parts:
                    cid = int(parts[0])
                    if 0 <= cid < len(YOLO_CHART_CLASSES):
                        class_counts[YOLO_CHART_CLASSES[cid]] += 1

    data_yaml = {
        "path": ".",
        "train": "images/train",
        "val": "images/val",
        "test": "images/test",
        "nc": len(YOLO_CHART_CLASSES),
        "names": YOLO_CHART_CLASSES,
    }
    (out_root / "data.yaml").write_text(yaml.safe_dump(data_yaml, sort_keys=False), encoding="utf-8")

    summary = {
        "output_dir": str(out_root),
        "classes": YOLO_CHART_CLASSES,
        "roboflow_reports": rf_reports,
        "synthetic_ohlcv_counts": synth_counts,
        "total_images": final_splits,
        "class_box_counts": class_counts,
    }
    (out_root / "dataset_summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    logger.info(f"Built YOLO dataset at {out_root}: images={final_splits}")
    return summary


def zip_yolo_dataset(dataset_dir: Path | str, zip_out: Path | str) -> Path:
    ds_root = Path(dataset_dir).resolve()
    out_zip = Path(zip_out).resolve()
    out_zip.parent.mkdir(parents=True, exist_ok=True)
    archive_base = str(out_zip.with_suffix(""))
    created = shutil.make_archive(archive_base, "zip", root_dir=str(ds_root))
    return Path(created)


def main(argv: Optional[Sequence[str]] = None) -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(name)s - %(levelname)s - %(message)s")
    parser = argparse.ArgumentParser(description="Build combined Roboflow + OHLCV YOLOv8 chart pattern dataset.")
    parser.add_argument("--output-dir", default="data/yolo_chart_dataset")
    parser.add_argument("--zip-out", default=None)
    parser.add_argument("--roboflow-zips", nargs="*", default=[])
    parser.add_argument("--yfinance-symbols", nargs="*", default=DEFAULT_YFINANCE_SYMBOLS)
    parser.add_argument("--binance-symbols", nargs="*", default=[])
    parser.add_argument("--timeframe", default="1h")
    parser.add_argument("--timeframes", nargs="*", default=None)
    parser.add_argument("--window-size", type=int, default=45)
    parser.add_argument("--stride", type=int, default=4)
    parser.add_argument("--image-size", type=int, default=640)
    parser.add_argument("--max-synth-per-split", type=int, default=3500)
    parser.add_argument("--roboflow-train-repeat", type=int, default=3)
    args = parser.parse_args(argv)

    tfs = args.timeframes if args.timeframes else [args.timeframe]
    series_map: Dict[Tuple[str, str, str], pd.DataFrame] = {}
    for tf in tfs:
        for sym in args.yfinance_symbols:
            df = fetch_yfinance_ohlcv(sym, interval=tf)
            if not df.empty:
                series_map[(sym, tf, "yfinance")] = df
        for sym in args.binance_symbols:
            df = fetch_binance_ohlcv_ccxt(sym, timeframe=tf, total_bars=4000)
            if not df.empty:
                series_map[(sym, tf, "binance_ccxt")] = df

    summary = build_yolo_dataset(
        output_dir=args.output_dir,
        series_map=series_map,
        roboflow_zips=args.roboflow_zips,
        window_size=args.window_size,
        stride=args.stride,
        image_size=args.image_size,
        max_synth_per_split=args.max_synth_per_split,
        roboflow_train_repeat=args.roboflow_train_repeat,
    )
    if args.zip_out:
        zp = zip_yolo_dataset(args.output_dir, args.zip_out)
        summary["zip_path"] = str(zp)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
