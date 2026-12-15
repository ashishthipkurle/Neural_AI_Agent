"""
Shared Live Chart-Vision Bridge for Kubera Trading.

Renders live OHLCV candle arrays in memory (matching exact training geometry:
30 bars @ 224x224 for EfficientNet-B0 and 45 bars @ 640x640 for YOLOv8s), runs
local CPU ONNX inference via `chart_vision_classifier` and `chart_yolo_detector`,
maps YOLO bounding boxes directly to exact prices and candle offsets using the
Matplotlib data transform (zero OCR subprocess overhead), and caches per-bar results.
"""

from __future__ import annotations

import logging
import threading
import time
from collections import OrderedDict
from typing import Any, Dict, List, Optional, Sequence, Tuple

import matplotlib
matplotlib.use("Agg")
from matplotlib.backends.backend_agg import FigureCanvasAgg  # noqa: E402
from matplotlib.figure import Figure  # noqa: E402
from matplotlib.patches import Rectangle  # noqa: E402
import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

from agent.trading.chart_vision_model import chart_vision_classifier
from agent.trading.chart_yolo_detector import chart_yolo_detector
from agent.trading.confluence_engine import (
    BEARISH_PATTERNS as BEARISH_YOLO_PATTERNS,
    BULLISH_PATTERNS as BULLISH_YOLO_PATTERNS,
    evaluate_trade_confluence,
)

logger = logging.getLogger("ChartVisionBridge")

_CACHE_LOCK = threading.Lock()
_RESULT_CACHE: "OrderedDict[Tuple[Any, ...], Dict[str, Any]]" = OrderedDict()
_MAX_CACHE_ENTRIES = 64


def _render_ohlcv_pil(
    opens: Sequence[float],
    highs: Sequence[float],
    lows: Sequence[float],
    closes: Sequence[float],
    volumes: Sequence[float],
    image_size: int = 640,
) -> Tuple[Image.Image, Any, int]:
    """
    Render OHLCV candles directly to an in-memory RGB PIL.Image using Agg Matplotlib,
    returning `(pil_image, ax_price, candle_count)` for exact inverse coordinate mapping.
    """
    n = len(closes)
    o_arr = np.asarray(opens[-n:], dtype=float)
    h_arr = np.asarray(highs[-n:], dtype=float)
    l_arr = np.asarray(lows[-n:], dtype=float)
    c_arr = np.asarray(closes[-n:], dtype=float)
    v_arr = np.asarray(volumes[-n:] if len(volumes) >= n else [0.0] * n, dtype=float)

    has_vol = bool(np.sum(v_arr) > 0)
    bg = "#131722"
    grid = "#1e222d"
    up_col = "#089981"
    down_col = "#f23645"

    dpi = 100
    inches = float(image_size) / float(dpi)
    fig = Figure(figsize=(inches, inches), dpi=dpi, facecolor=bg)
    canvas = FigureCanvasAgg(fig)
    if has_vol:
        gs = fig.add_gridspec(4, 1, hspace=0.04, left=0.02, right=0.98, top=0.97, bottom=0.03)
        ax_price = fig.add_subplot(gs[:3, 0])
        ax_vol = fig.add_subplot(gs[3, 0], sharex=ax_price)
    else:
        ax_price = fig.add_axes([0.02, 0.03, 0.96, 0.94])
        ax_vol = None

    ax_price.set_facecolor(bg)
    ax_price.grid(True, color=grid, linewidth=0.5, alpha=0.55)
    ax_price.set_xticks([])
    ax_price.set_yticks([])
    for spine in ax_price.spines.values():
        spine.set_visible(False)

    lo_p = float(np.min(l_arr))
    hi_p = float(np.max(h_arr))
    pad = max((hi_p - lo_p) * 0.07, abs(hi_p) * 1e-4, 1e-6)
    min_body = max((hi_p - lo_p) * 0.008, 1e-9)

    for idx in range(n):
        o, h, l, c = o_arr[idx], h_arr[idx], l_arr[idx], c_arr[idx]
        col = up_col if c >= o else down_col
        ax_price.vlines(idx, l, h, color=col, linewidth=max(1.0, image_size / 320.0), zorder=2)
        bot = min(o, c)
        height = max(abs(c - o), min_body)
        ax_price.add_patch(
            Rectangle((idx - 0.34, bot), 0.68, height, facecolor=col, edgecolor=col, linewidth=0.6, zorder=3)
        )

    ax_price.set_xlim(-0.8, n - 0.2)
    ax_price.set_ylim(lo_p - pad, hi_p + pad)

    if ax_vol is not None:
        ax_vol.set_facecolor(bg)
        ax_vol.set_xticks([])
        ax_vol.set_yticks([])
        for spine in ax_vol.spines.values():
            spine.set_visible(False)
        for idx in range(n):
            vcol = "#1c5a57" if c_arr[idx] >= o_arr[idx] else "#6e2e30"
            ax_vol.bar(idx, v_arr[idx], width=0.68, color=vcol, linewidth=0)
        vmax = float(np.max(v_arr))
        ax_vol.set_ylim(0, max(vmax * 1.15, 1.0))

    canvas.draw()
    rgba = np.asarray(canvas.buffer_rgba())
    im = Image.fromarray(rgba).convert("RGB")
    return im, ax_price, n


def _derive_combined_signal(
    clf_res: Optional[Dict[str, Any]],
    yolo_res: Optional[Dict[str, Any]],
) -> Tuple[str, float]:
    """Blend EfficientNet probabilities with recent YOLO patterns, vetoing chop/conflicts."""
    probs = {"BUY": 0.33, "HOLD": 0.34, "SELL": 0.33}
    if clf_res and isinstance(clf_res.get("signal_probabilities"), dict):
        sp = clf_res["signal_probabilities"]
        probs = {
            "BUY": float(sp.get("BUY", 0.33)),
            "HOLD": float(sp.get("HOLD", 0.34)),
            "SELL": float(sp.get("SELL", 0.33)),
        }

    buy_boost = 0.0
    sell_boost = 0.0
    recent_bull_peak = 0.0
    recent_bear_peak = 0.0
    if yolo_res:
        for d in yolo_res.get("detections", []):
            lbl = str(d.get("label", "")).lower()
            conf = float(d.get("confidence", 0.0))
            if conf < 0.35:
                continue
            offset = int(d.get("bar_offset_from_end", 99))
            if offset > 15:
                continue
            recency = 1.0 if offset <= 6 else 0.65
            if lbl in BULLISH_YOLO_PATTERNS:
                buy_boost += conf * 0.28 * recency
                if offset <= 12:
                    recent_bull_peak = max(recent_bull_peak, conf)
            elif lbl in BEARISH_YOLO_PATTERNS:
                sell_boost += conf * 0.28 * recency
                if offset <= 12:
                    recent_bear_peak = max(recent_bear_peak, conf)

    # Conflict veto: strong opposing reversal patterns within recent bars -> HOLD
    pattern_conflict = recent_bull_peak >= 0.55 and recent_bear_peak >= 0.55
    hold_boost = 0.35 if pattern_conflict else 0.0

    adj_buy = probs["BUY"] + buy_boost
    adj_sell = probs["SELL"] + sell_boost
    adj_hold = probs["HOLD"] + hold_boost
    total = max(1e-6, adj_buy + adj_sell + adj_hold)
    scores = {"BUY": adj_buy / total, "SELL": adj_sell / total, "HOLD": adj_hold / total}

    ranked = sorted(scores.items(), key=lambda kv: kv[1], reverse=True)
    best_lbl, best_val = ranked[0]
    runner_up_val = ranked[1][1]

    if pattern_conflict or (best_lbl in ("BUY", "SELL") and ((best_val - runner_up_val) < 0.08 or best_val < 0.45)):
        return "HOLD", round(float(scores["HOLD"] if pattern_conflict else max(scores["HOLD"], 0.45)), 4)

    return best_lbl, round(float(best_val), 4)


def evaluate_ohlcv_chart_vision(
    ohlcv: Dict[str, Sequence[float]],
    symbol: str = "",
    timeframe: str = "15m",
    conf: float = 0.28,
    timestamps: Optional[Sequence[int]] = None,
    ml_prediction: Optional[Dict[str, Any]] = None,
    htf_ohlcv: Optional[Dict[str, Sequence[float]]] = None,
    ta_conviction: Optional[float] = None,
    regime: Optional[str] = None,
    intraday_context: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Evaluate trained EfficientNet-B0 + YOLOv8s ONNX models on live OHLCV candle arrays
    and apply Multi-Confluence A+ Setup gating.
    Uses exact Matplotlib axis calibration for prices & bar offsets (zero OCR overhead).
    """
    closes = list(ohlcv.get("closes") or [])
    highs = list(ohlcv.get("highs") or [])
    lows = list(ohlcv.get("lows") or [])
    opens = list(ohlcv.get("opens") or closes)
    volumes = list(ohlcv.get("volumes") or [0.0] * len(closes))

    if len(closes) < 15 or (not chart_vision_classifier.is_available and not chart_yolo_detector.is_available):
        return {
            "available": False,
            "symbol": symbol,
            "timeframe": timeframe,
            "classifier": None,
            "yolo": None,
            "dominant_signal": "HOLD",
            "confidence": 0.5,
            "setup_grade": "NONE",
            "confluence": None,
            "support_prices": [],
            "resistance_prices": [],
            "patterns": [],
            "summary": "Chart Vision models unavailable or insufficient bars.",
        }

    cache_key = (
        symbol.upper(),
        timeframe,
        len(closes),
        round(float(closes[-1]), 4),
        round(float(highs[-1]), 4),
        round(float(lows[-1]), 4),
        round(float(conf), 2),
        str((ml_prediction or {}).get("direction") or ""),
        round(float((ml_prediction or {}).get("confidence", 0.0)), 2),
        len((htf_ohlcv or {}).get("closes") or []),
        round(float(ta_conviction), 2) if ta_conviction is not None else None,
        str(regime or ""),
        (intraday_context or {}).get("session_phase"),
        round(float((intraday_context or {}).get("vwap") or 0.0), 4),
        ((intraday_context or {}).get("index_bias") or {}).get("bias")
        if isinstance((intraday_context or {}).get("index_bias"), dict)
        else None,
    )
    with _CACHE_LOCK:
        cached = _RESULT_CACHE.get(cache_key)
        if cached is not None and (time.time() - float(cached.get("_ts", 0))) < 45.0:
            _RESULT_CACHE.move_to_end(cache_key)
            return {k: v for k, v in cached.items() if k != "_ts"}

    clf_res: Optional[Dict[str, Any]] = None
    if chart_vision_classifier.is_available and len(closes) >= 20:
        w_cnn = min(30, len(closes))
        im_224, _, _ = _render_ohlcv_pil(
            opens[-w_cnn:], highs[-w_cnn:], lows[-w_cnn:], closes[-w_cnn:], volumes[-w_cnn:], image_size=224
        )
        clf_res = chart_vision_classifier.predict_pil(im_224)

    yolo_res: Optional[Dict[str, Any]] = None
    if chart_yolo_detector.is_available:
        w_yolo = min(45, len(closes))
        im_640, ax_price, n_bars = _render_ohlcv_pil(
            opens[-w_yolo:], highs[-w_yolo:], lows[-w_yolo:], closes[-w_yolo:], volumes[-w_yolo:], image_size=640
        )
        raw_yolo = chart_yolo_detector.detect_pil(im_640, conf=conf, map_prices=False)
        if raw_yolo is not None:
            inv_trans = ax_price.transData.inverted()
            y_lo, y_hi = ax_price.get_ylim()
            img_h = float(im_640.size[1])
            mapped_dets: List[Dict[str, Any]] = []
            support_prices: List[float] = []
            resistance_prices: List[float] = []
            patterns: List[str] = []

            ts_tail = list(timestamps[-n_bars:]) if timestamps and len(timestamps) >= n_bars else []
            raw_items: List[Dict[str, Any]] = []

            for det in raw_yolo.get("detections", []):
                x1, y1, x2, y2 = det["bbox_xyxy"]
                # Convert PIL top-origin pixels to Matplotlib bottom-origin display pixels
                x_mid = (float(x1) + float(x2)) * 0.5
                xd_mid, p_high = inv_trans.transform((x_mid, img_h - float(y1)))
                _, p_low = inv_trans.transform((x_mid, img_h - float(y2)))
                p_low_c = round(max(0.0, float(min(p_low, p_high))), 2)
                p_high_c = round(max(0.0, float(max(p_low, p_high))), 2)
                p_mid_c = round((p_low_c + p_high_c) * 0.5, 2)

                bar_idx = max(0, min(n_bars - 1, int(round(float(xd_mid)))))
                offset_from_end = (n_bars - 1) - bar_idx

                item = dict(det)
                item["price_low"] = p_low_c
                item["price_high"] = p_high_c
                item["price_mid"] = p_mid_c
                item["bar_offset_from_end"] = offset_from_end
                if ts_tail:
                    item["time"] = int(ts_tail[bar_idx])
                raw_items.append(item)

            # Deduplicate near-identical S/R zones (within 0.15%) and same-class pattern boxes within <=3 bars
            raw_items.sort(key=lambda d: float(d.get("confidence", 0.0)), reverse=True)
            kept_patterns: List[Dict[str, Any]] = []
            for item in raw_items:
                lbl = item["label"]
                p_mid_c = float(item["price_mid"])
                if lbl == "support_zone":
                    if not any(abs(p_mid_c - s) / max(s, 1e-6) < 0.0015 for s in support_prices):
                        support_prices.append(p_mid_c)
                        mapped_dets.append(item)
                elif lbl == "resistance_zone":
                    if not any(abs(p_mid_c - r) / max(r, 1e-6) < 0.0015 for r in resistance_prices):
                        resistance_prices.append(p_mid_c)
                        mapped_dets.append(item)
                else:
                    off = int(item.get("bar_offset_from_end", 0))
                    dup = any(
                        k["label"] == lbl and abs(int(k.get("bar_offset_from_end", 0)) - off) <= 3
                        for k in kept_patterns
                    )
                    if not dup:
                        kept_patterns.append(item)
                        mapped_dets.append(item)
                        if lbl not in patterns:
                            patterns.append(lbl)

            yolo_res = {
                "available": True,
                "model_weights": chart_yolo_detector.status().get("model_weights") or "yolov8s.pt",
                "imgsz": raw_yolo.get("imgsz", 640),
                "chart_y_min": round(float(y_lo), 4),
                "chart_y_max": round(float(y_hi), 4),
                "detections": mapped_dets,
                "patterns": patterns,
                "support_prices": sorted(set(support_prices)),
                "resistance_prices": sorted(set(resistance_prices)),
            }

    dominant_sig, combined_conf = _derive_combined_signal(clf_res, yolo_res)
    sup_list = (yolo_res or {}).get("support_prices", [])
    res_list = (yolo_res or {}).get("resistance_prices", [])
    pat_list = (yolo_res or {}).get("patterns", [])

    parts: List[str] = []
    if clf_res:
        parts.append(
            f"Drishti-Net: {clf_res['pattern_label']} / {clf_res['signal_label']} ({clf_res['signal_confidence']*100:.0f}%)"
        )
    if yolo_res:
        parts.append(
            f"Rekha-Scan: {len(yolo_res['detections'])} box(es)"
            + (f" [{', '.join(p.replace('_', ' ') for p in pat_list[:3])}]" if pat_list else "")
            + (f" | Sup {', '.join(f'{p:.2f}' for p in sup_list[:2])}" if sup_list else "")
            + (f" | Res {', '.join(f'{p:.2f}' for p in res_list[:2])}" if res_list else "")
        )

    out: Dict[str, Any] = {
        "available": True,
        "symbol": symbol,
        "timeframe": timeframe,
        "classifier": clf_res,
        "yolo": yolo_res,
        "raw_dominant_signal": dominant_sig,
        "raw_confidence": combined_conf,
        "dominant_signal": dominant_sig,
        "confidence": combined_conf,
        "setup_grade": "NONE",
        "confluence": None,
        "support_prices": sup_list,
        "resistance_prices": res_list,
        "patterns": pat_list,
        "summary": " · ".join(parts) if parts else "No chart vision signals detected.",
    }

    if len(closes) >= 20:
        conf_res = evaluate_trade_confluence(
            ohlcv=ohlcv,
            chart_vision=out,
            ml_prediction=ml_prediction,
            htf_ohlcv=htf_ohlcv,
            ta_conviction=ta_conviction,
            regime=regime,
            intraday_context=intraday_context,
        )
        if conf_res.get("available"):
            out["confluence"] = conf_res
            out["setup_grade"] = conf_res["setup_grade"]
            out["dominant_signal"] = conf_res["recommended_action"]
            out["confidence"] = conf_res["confluence_score"]
            parts.append(conf_res["summary"])
            out["summary"] = " · ".join(parts)

    with _CACHE_LOCK:
        stored = dict(out)
        stored["_ts"] = time.time()
        _RESULT_CACHE[cache_key] = stored
        while len(_RESULT_CACHE) > _MAX_CACHE_ENTRIES:
            _RESULT_CACHE.popitem(last=False)

    return out
