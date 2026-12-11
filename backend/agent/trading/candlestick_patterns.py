"""
Candlestick Pattern & Forward-Return Signal Labeler.

Uses official TA-Lib (`talib.CDL*`) whenever installed (e.g., Google Colab / Kaggle / Linux),
and falls back cleanly to deterministic pure-Python geometric rules when TA-Lib C bindings
are absent (e.g., Windows local Python).
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Sequence, Tuple

try:
    import talib  # type: ignore
    TALIB_AVAILABLE = True
except ImportError:
    talib = None
    TALIB_AVAILABLE = False

import numpy as np


PATTERN_CLASSES: List[str] = [
    "none",
    "doji",
    "hammer",
    "inverted_hammer",
    "shooting_star",
    "bullish_engulfing",
    "bearish_engulfing",
    "morning_star",
    "evening_star",
    "three_white_soldiers",
    "three_black_crows",
]

SIGNAL_CLASSES: List[str] = ["SELL", "HOLD", "BUY"]


def _trend_context(closes: np.ndarray, idx: int, lookback: int = 8) -> float:
    """Return normalized trailing return up to [idx] (negative=downtrend, positive=uptrend)."""
    start = max(0, idx - lookback)
    base = float(closes[start])
    if base <= 0 or idx <= start:
        return 0.0
    return (float(closes[idx]) - base) / base


def _detect_with_talib(
    opens: np.ndarray,
    highs: np.ndarray,
    lows: np.ndarray,
    closes: np.ndarray,
) -> Optional[str]:
    """Run TA-Lib CDL* pattern detectors on the full window and inspect the latest bar."""
    if not TALIB_AVAILABLE or talib is None or len(closes) < 5:
        return None
    o = np.asarray(opens, dtype=np.float64)
    h = np.asarray(highs, dtype=np.float64)
    l = np.asarray(lows, dtype=np.float64)
    c = np.asarray(closes, dtype=np.float64)

    # Order multi-candle / high-specificity patterns ahead of generic single-candle patterns
    try:
        if int(talib.CDLMORNINGSTAR(o, h, l, c)[-1]) > 0:
            return "morning_star"
        if int(talib.CDLEVENINGSTAR(o, h, l, c)[-1]) < 0:
            return "evening_star"
        if int(talib.CDL3WHITESOLDIERS(o, h, l, c)[-1]) > 0:
            return "three_white_soldiers"
        if int(talib.CDL3BLACKCROWS(o, h, l, c)[-1]) < 0:
            return "three_black_crows"
        engulf = int(talib.CDLENGULFING(o, h, l, c)[-1])
        if engulf > 0:
            return "bullish_engulfing"
        if engulf < 0:
            return "bearish_engulfing"
        if int(talib.CDLSHOOTINGSTAR(o, h, l, c)[-1]) < 0:
            return "shooting_star"
        if int(talib.CDLHAMMER(o, h, l, c)[-1]) > 0:
            return "hammer"
        if int(talib.CDLINVERTEDHAMMER(o, h, l, c)[-1]) > 0:
            return "inverted_hammer"
        if int(talib.CDLDOJI(o, h, l, c)[-1]) != 0:
            return "doji"
    except Exception:
        return None
    return "none"


def _candle_parts(o: float, h: float, l: float, c: float) -> Tuple[float, float, float, float]:
    """Return (body, upper_wick, lower_wick, full_range)."""
    rng = max(h - l, 1e-9)
    top = max(o, c)
    bot = min(o, c)
    body = abs(c - o)
    upper = max(0.0, h - top)
    lower = max(0.0, bot - l)
    return body, upper, lower, rng


def _detect_geometric_latest(
    opens: np.ndarray,
    highs: np.ndarray,
    lows: np.ndarray,
    closes: np.ndarray,
) -> str:
    """Pure-Python geometric fallback matching classic multi-bar and single-bar rules."""
    n = len(closes)
    if n < 5:
        return "none"

    i = n - 1
    o1, h1, l1, c1 = float(opens[i]), float(highs[i]), float(lows[i]), float(closes[i])
    b1, uw1, lw1, r1 = _candle_parts(o1, h1, l1, c1)

    o0, h0, l0, c0 = float(opens[i - 1]), float(highs[i - 1]), float(lows[i - 1]), float(closes[i - 1])
    b0, _, _, r0 = _candle_parts(o0, h0, l0, c0)

    o_2, h_2, l_2, c_2 = float(opens[i - 2]), float(highs[i - 2]), float(lows[i - 2]), float(closes[i - 2])
    b_2, _, _, r_2 = _candle_parts(o_2, h_2, l_2, c_2)

    avg_range = float(np.mean(np.maximum(highs[max(0, i - 10):i + 1] - lows[max(0, i - 10):i + 1], 1e-9)))
    trend_before = _trend_context(closes, i - 1, lookback=min(8, i - 1))

    # 3-candle patterns first
    if c_2 < o_2 and b_2 > 0.45 * r_2 and b0 <= 0.35 * r0 and c1 > o1 and b1 > 0.45 * r1:
        mid_first = (o_2 + c_2) / 2.0
        if max(o0, c0) < min(o_2, c_2) + 0.35 * b_2 and c1 >= mid_first:
            return "morning_star"

    if c_2 > o_2 and b_2 > 0.45 * r_2 and b0 <= 0.35 * r0 and c1 < o1 and b1 > 0.45 * r1:
        mid_first = (o_2 + c_2) / 2.0
        if min(o0, c0) > max(o_2, c_2) - 0.35 * b_2 and c1 <= mid_first:
            return "evening_star"

    if (
        c_2 > o_2 and c0 > o0 and c1 > o1
        and b_2 > 0.55 * r_2 and b0 > 0.55 * r0 and b1 > 0.55 * r1
        and c1 > c0 > c_2
        and min(o0, c0) >= min(o_2, c_2) and min(o1, c1) >= min(o0, c0)
    ):
        return "three_white_soldiers"

    if (
        c_2 < o_2 and c0 < o0 and c1 < o1
        and b_2 > 0.55 * r_2 and b0 > 0.55 * r0 and b1 > 0.55 * r1
        and c1 < c0 < c_2
        and max(o0, c0) <= max(o_2, c_2) and max(o1, c1) <= max(o0, c0)
    ):
        return "three_black_crows"

    # 2-candle engulfing
    if b0 > 0.25 * avg_range and b1 > b0 * 1.05:
        if c0 < o0 and c1 > o1 and o1 <= c0 and c1 >= o0:
            return "bullish_engulfing"
        if c0 > o0 and c1 < o1 and o1 >= c0 and c1 <= o0:
            return "bearish_engulfing"

    # 1-candle patterns (require non-trivial bar range)
    if r1 >= 0.45 * avg_range:
        if trend_before >= 0.002 and b1 <= 0.35 * r1 and uw1 >= 2.0 * max(b1, 1e-9) and lw1 <= 0.18 * r1:
            return "shooting_star"
        if trend_before <= -0.002 and b1 <= 0.35 * r1 and lw1 >= 2.0 * max(b1, 1e-9) and uw1 <= 0.18 * r1:
            return "hammer"
        if trend_before <= -0.002 and b1 <= 0.35 * r1 and uw1 >= 2.0 * max(b1, 1e-9) and lw1 <= 0.18 * r1:
            return "inverted_hammer"
        if b1 <= 0.08 * r1 and (uw1 >= 0.20 * r1 or lw1 >= 0.20 * r1):
            return "doji"

    return "none"


def detect_window_pattern(
    opens: Sequence[float],
    highs: Sequence[float],
    lows: Sequence[float],
    closes: Sequence[float],
    prefer_talib: bool = True,
) -> str:
    """
    Detect the candlestick pattern on the closing bar(s) of a candle window.
    Always returns a canonical label from `PATTERN_CLASSES`.
    """
    if len(closes) < 5:
        return "none"
    o = np.asarray(opens, dtype=np.float64)
    h = np.asarray(highs, dtype=np.float64)
    l = np.asarray(lows, dtype=np.float64)
    c = np.asarray(closes, dtype=np.float64)

    if prefer_talib and TALIB_AVAILABLE:
        lbl = _detect_with_talib(o, h, l, c)
        if lbl in PATTERN_CLASSES:
            return lbl

    lbl = _detect_geometric_latest(o, h, l, c)
    return lbl if lbl in PATTERN_CLASSES else "none"


def detect_all_patterns_in_series(ohlcv_data: List[Dict[str, float]]) -> List[str]:
    """Detect all recent candlestick patterns over a list of candle dicts (for live ChartAnalyzer)."""
    if len(ohlcv_data) < 5:
        return []
    tail = ohlcv_data[-35:]
    opens = [float(x.get("open", x.get("close", 0.0))) for x in tail]
    highs = [float(x.get("high", x.get("close", 0.0))) for x in tail]
    lows = [float(x.get("low", x.get("close", 0.0))) for x in tail]
    closes = [float(x.get("close", 0.0)) for x in tail]

    found: List[str] = []
    # Scan the last 5 bars so recent active patterns surface
    start = max(5, len(closes) - 4)
    for end_idx in range(start, len(closes) + 1):
        lbl = detect_window_pattern(
            opens[:end_idx], highs[:end_idx], lows[:end_idx], closes[:end_idx]
        )
        if lbl != "none" and lbl not in found:
            found.append(lbl)
    return found


def compute_forward_signal(
    entry_close: float,
    future_closes: Sequence[float],
    threshold_pct: float = 0.008,
) -> Tuple[str, float]:
    """
    Label a trading signal (`BUY`, `HOLD`, `SELL`) from forward return after `entry_close`.
    """
    if entry_close <= 0 or future_closes is None or len(future_closes) == 0:
        return "HOLD", 0.0
    exit_close = float(future_closes[-1])
    ret = (exit_close - float(entry_close)) / float(entry_close)
    if ret >= threshold_pct:
        return "BUY", float(ret)
    if ret <= -threshold_pct:
        return "SELL", float(ret)
    return "HOLD", float(ret)


def compute_triple_barrier_signal(
    entry_close: float,
    future_highs: Sequence[float],
    future_lows: Sequence[float],
    future_closes: Sequence[float],
    atr: Optional[float] = None,
    take_profit_r: float = 2.0,
    stop_loss_r: float = 1.0,
    min_risk_pct: float = 0.005,
) -> Tuple[str, float]:
    """
    Triple-barrier trading signal labeler:
        - `BUY` only when `+take_profit_r * R` is touched strictly before `-stop_loss_r * R`.
        - `SELL` only when `-take_profit_r * R` is touched strictly before `+stop_loss_r * R`.
        - `HOLD` when neither direction achieves `take_profit_r:stop_loss_r` cleanly or on ambiguity.
    Returns `(signal, signed_horizon_return)`.
    """
    entry = float(entry_close)
    n = min(
        len(future_highs) if future_highs is not None else 0,
        len(future_lows) if future_lows is not None else 0,
        len(future_closes) if future_closes is not None else 0,
    )
    if entry <= 0 or n == 0:
        return "HOLD", 0.0

    horizon_ret = (float(future_closes[n - 1]) - entry) / entry
    atr_risk = float(atr) * float(stop_loss_r) if (atr is not None and atr > 0) else 0.0
    risk = max(entry * float(min_risk_pct), atr_risk)
    reward = risk * float(take_profit_r)

    long_tp = entry + reward
    long_sl = entry - risk
    short_tp = entry - reward
    short_sl = entry + risk

    long_outcome: Optional[int] = None   # bar index of win, or -1 if stopped out first
    short_outcome: Optional[int] = None

    for idx in range(n):
        hi = float(future_highs[idx])
        lo = float(future_lows[idx])

        if long_outcome is None:
            hit_tp = hi >= long_tp
            hit_sl = lo <= long_sl
            if hit_sl:
                long_outcome = -1  # Conservative: stop or ambiguous same-bar touch invalidates win
            elif hit_tp:
                long_outcome = idx

        if short_outcome is None:
            hit_tp = lo <= short_tp
            hit_sl = hi >= short_sl
            if hit_sl:
                short_outcome = -1
            elif hit_tp:
                short_outcome = idx

    long_won = long_outcome is not None and long_outcome >= 0
    short_won = short_outcome is not None and short_outcome >= 0

    if long_won and not short_won:
        return "BUY", float(horizon_ret)
    if short_won and not long_won:
        return "SELL", float(horizon_ret)
    if long_won and short_won:
        if long_outcome < short_outcome:
            return "BUY", float(horizon_ret)
        if short_outcome < long_outcome:
            return "SELL", float(horizon_ret)
    return "HOLD", float(horizon_ret)


YOLO_CHART_CLASSES: List[str] = [
    "doji",
    "hammer",
    "inverted_hammer",
    "shooting_star",
    "bullish_engulfing",
    "bearish_engulfing",
    "morning_star",
    "evening_star",
    "bullish_momentum",
    "bearish_momentum",
    "support_zone",
    "resistance_zone",
]

PATTERN_SPAN_BARS: Dict[str, int] = {
    "doji": 1,
    "hammer": 1,
    "inverted_hammer": 1,
    "shooting_star": 1,
    "bullish_engulfing": 2,
    "bearish_engulfing": 2,
    "morning_star": 3,
    "evening_star": 3,
    "three_white_soldiers": 3,
    "three_black_crows": 3,
}

PATTERN_TO_YOLO: Dict[str, str] = {
    "doji": "doji",
    "hammer": "hammer",
    "inverted_hammer": "inverted_hammer",
    "shooting_star": "shooting_star",
    "bullish_engulfing": "bullish_engulfing",
    "bearish_engulfing": "bearish_engulfing",
    "morning_star": "morning_star",
    "evening_star": "evening_star",
    "three_white_soldiers": "bullish_momentum",
    "three_black_crows": "bearish_momentum",
}


def scan_window_pattern_boxes(
    opens: Sequence[float],
    highs: Sequence[float],
    lows: Sequence[float],
    closes: Sequence[float],
    prefer_talib: bool = True,
) -> List[Dict[str, Any]]:
    """
    Scan all bars `[start_idx..end_idx]` in a candle window and return YOLO pattern spans:
    `{label, start_bar, end_bar, low_price, high_price}`.
    """
    n = len(closes)
    if n < 6:
        return []
    o = np.asarray(opens, dtype=np.float64)
    h = np.asarray(highs, dtype=np.float64)
    l = np.asarray(lows, dtype=np.float64)
    c = np.asarray(closes, dtype=np.float64)

    bar_labels: List[str] = ["none"] * n
    if prefer_talib and TALIB_AVAILABLE and talib is not None:
        try:
            ms = talib.CDLMORNINGSTAR(o, h, l, c)
            es = talib.CDLEVENINGSTAR(o, h, l, c)
            ws = talib.CDL3WHITESOLDIERS(o, h, l, c)
            bc = talib.CDL3BLACKCROWS(o, h, l, c)
            eng = talib.CDLENGULFING(o, h, l, c)
            ss = talib.CDLSHOOTINGSTAR(o, h, l, c)
            hm = talib.CDLHAMMER(o, h, l, c)
            ih = talib.CDLINVERTEDHAMMER(o, h, l, c)
            dj = talib.CDLDOJI(o, h, l, c)
            for idx in range(5, n):
                if int(ms[idx]) > 0:
                    bar_labels[idx] = "morning_star"
                elif int(es[idx]) < 0:
                    bar_labels[idx] = "evening_star"
                elif int(ws[idx]) > 0:
                    bar_labels[idx] = "three_white_soldiers"
                elif int(bc[idx]) < 0:
                    bar_labels[idx] = "three_black_crows"
                elif int(eng[idx]) > 0:
                    bar_labels[idx] = "bullish_engulfing"
                elif int(eng[idx]) < 0:
                    bar_labels[idx] = "bearish_engulfing"
                elif int(ss[idx]) < 0:
                    bar_labels[idx] = "shooting_star"
                elif int(hm[idx]) > 0:
                    bar_labels[idx] = "hammer"
                elif int(ih[idx]) > 0:
                    bar_labels[idx] = "inverted_hammer"
                elif int(dj[idx]) != 0:
                    bar_labels[idx] = "doji"
        except Exception:
            bar_labels = ["none"] * n

    if all(lbl == "none" for lbl in bar_labels):
        for idx in range(5, n):
            bar_labels[idx] = _detect_geometric_latest(o[: idx + 1], h[: idx + 1], l[: idx + 1], c[: idx + 1])

    boxes: List[Dict[str, Any]] = []
    for idx in range(5, n):
        pat = bar_labels[idx]
        if pat == "none":
            continue
        yolo_lbl = PATTERN_TO_YOLO.get(pat)
        if not yolo_lbl:
            continue
        span = PATTERN_SPAN_BARS.get(pat, 1)
        s_bar = max(0, idx - span + 1)
        boxes.append({
            "label": yolo_lbl,
            "start_bar": s_bar,
            "end_bar": idx,
            "low_price": float(np.min(l[s_bar: idx + 1])),
            "high_price": float(np.max(h[s_bar: idx + 1])),
        })
    return boxes


def detect_swing_sr_boxes(
    highs: Sequence[float],
    lows: Sequence[float],
    closes: Sequence[float],
    left_right: int = 3,
    max_zones: int = 2,
) -> List[Dict[str, Any]]:
    """
    Detect swing support & resistance level boxes spanning from the pivot anchor
    to retest/breakout bars for YOLO chart-zone supervision.
    """
    n = len(closes)
    if n < left_right * 2 + 6:
        return []
    h = np.asarray(highs, dtype=np.float64)
    l = np.asarray(lows, dtype=np.float64)
    c = np.asarray(closes, dtype=np.float64)
    price_range = max(float(np.max(h) - np.min(l)), 1e-9)
    band = max(price_range * 0.035, float(c[-1]) * 1e-4)

    sr_boxes: List[Dict[str, Any]] = []
    res_pivots: List[Tuple[int, float]] = []
    sup_pivots: List[Tuple[int, float]] = []

    for i in range(left_right, n - left_right - 1):
        if float(h[i]) >= float(np.max(h[i - left_right: i + left_right + 1])):
            res_pivots.append((i, float(h[i])))
        if float(l[i]) <= float(np.min(l[i - left_right: i + left_right + 1])):
            sup_pivots.append((i, float(l[i])))

    if res_pivots:
        # Prefer the most prominent recent resistance pivot tested or broken later in window
        res_pivots.sort(key=lambda item: item[1], reverse=True)
        for piv_idx, lvl in res_pivots[:max_zones]:
            end_bar = min(n - 1, max(piv_idx + 4, n - 1))
            sr_boxes.append({
                "label": "resistance_zone",
                "level": lvl,
                "start_bar": piv_idx,
                "end_bar": end_bar,
                "low_price": lvl - band,
                "high_price": lvl + band,
            })

    if sup_pivots:
        sup_pivots.sort(key=lambda item: item[1])
        for piv_idx, lvl in sup_pivots[:max_zones]:
            end_bar = min(n - 1, max(piv_idx + 4, n - 1))
            sr_boxes.append({
                "label": "support_zone",
                "level": lvl,
                "start_bar": piv_idx,
                "end_bar": end_bar,
                "low_price": lvl - band,
                "high_price": lvl + band,
            })

    return sr_boxes
