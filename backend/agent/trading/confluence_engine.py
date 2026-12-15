"""
Multi-Confluence "A+ Setup" Gating Engine for Kubera Trading.

Combines independent technical, structural, vision, quantitative, and
risk/reward signals so weak or conflicting market conditions cleanly output HOLD,
while high-assurance multi-factor setups earn calibrated A / A+ conviction.

No LLM. Fully deterministic and CPU-fast.
"""

from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional, Sequence, Tuple

from agent.trading.indicators_engine import IndicatorsEngine

logger = logging.getLogger("ConfluenceEngine")

BULLISH_PATTERNS = {
    "hammer",
    "inverted_hammer",
    "bullish_engulfing",
    "morning_star",
    "bullish_momentum",
    "three_white_soldiers",
    "piercing_line",
}
BEARISH_PATTERNS = {
    "shooting_star",
    "bearish_engulfing",
    "evening_star",
    "bearish_momentum",
    "three_black_crows",
    "dark_cloud_cover",
    "hanging_man",
}

CHECK_WEIGHTS = {
    "trend_alignment": 0.20,
    "pattern_confluence": 0.15,
    "structure_sr": 0.15,
    "momentum_alignment": 0.15,
    "volume_confirmation": 0.10,
    "ml_agreement": 0.15,
    "risk_reward_ok": 0.10,
}

GRADE_ORDER = {"A+": 4, "A": 3, "B": 2, "C": 1, "NONE": 0}


def grade_meets_minimum(grade: str, minimum: str = "A") -> bool:
    """Return True when setup grade satisfies `minimum` ('A+', 'A', 'B', 'C')."""
    return GRADE_ORDER.get(str(grade).upper(), 0) >= GRADE_ORDER.get(str(minimum).upper(), 3)


def _normalize_side(direction: Optional[str]) -> Optional[str]:
    if not direction:
        return None
    val = str(direction).strip().upper()
    if val in ("LONG", "BUY", "UP", "BULLISH"):
        return "LONG"
    if val in ("SHORT", "SELL", "DOWN", "BEARISH"):
        return "SHORT"
    return None


def _compute_pivot_levels(
    highs: Sequence[float],
    lows: Sequence[float],
    closes: Sequence[float],
    window: int = 3,
) -> Tuple[List[float], List[float]]:
    """Fallback swing support/resistance zones when YOLO S/R boxes are sparse."""
    n = min(len(highs), len(lows), len(closes))
    if n < window * 2 + 1:
        return ([min(lows)] if lows else []), ([max(highs)] if highs else [])

    supports: List[float] = []
    resistances: List[float] = []
    cur = float(closes[-1])

    for i in range(window, n - window):
        seg_l = lows[i - window : i + window + 1]
        seg_h = highs[i - window : i + window + 1]
        if lows[i] == min(seg_l) and lows[i] <= cur * 1.015:
            supports.append(float(lows[i]))
        if highs[i] == max(seg_h) and highs[i] >= cur * 0.985:
            resistances.append(float(highs[i]))

    return sorted(set(round(x, 4) for x in supports)), sorted(set(round(x, 4) for x in resistances))


def _evaluate_pattern_pillar(
    side: str,
    chart_vision: Optional[Dict[str, Any]],
) -> Tuple[float, str, bool, str]:
    """
    Score pattern alignment for `side` and detect active opposing pattern conflicts.
    Returns `(score, status, conflict_detected, detail)`.
    """
    if not chart_vision or not chart_vision.get("available"):
        return 0.5, "neutral", False, "Chart Vision unavailable — pattern check neutral"

    clf = chart_vision.get("classifier") or {}
    yolo = chart_vision.get("yolo") or {}
    dets = list(yolo.get("detections") or [])

    bull_best = 0.0
    bear_best = 0.0
    bull_names: List[str] = []
    bear_names: List[str] = []

    for d in dets:
        lbl = str(d.get("label") or "").lower()
        conf = float(d.get("confidence", 0.0))
        if conf < 0.38 or lbl in ("support_zone", "resistance_zone", ""):
            continue
        offset = int(d.get("bar_offset_from_end", 99))
        if offset > 15:
            continue
        recency = 1.0 if offset <= 6 else 0.72
        eff = conf * recency
        if lbl in BULLISH_PATTERNS:
            bull_best = max(bull_best, eff)
            if lbl not in bull_names:
                bull_names.append(lbl)
        elif lbl in BEARISH_PATTERNS:
            bear_best = max(bear_best, eff)
            if lbl not in bear_names:
                bear_names.append(lbl)

    clf_sig = str(clf.get("signal_label") or "").upper()
    clf_conf = float(clf.get("signal_confidence", 0.0)) if clf else 0.0
    clf_pat = str(clf.get("pattern_label") or "none").lower()

    if clf_pat in BULLISH_PATTERNS and clf.get("pattern_confidence", 0.0) >= 0.50:
        bull_best = max(bull_best, float(clf["pattern_confidence"]) * 0.8)
    elif clf_pat in BEARISH_PATTERNS and clf.get("pattern_confidence", 0.0) >= 0.50:
        bear_best = max(bear_best, float(clf["pattern_confidence"]) * 0.8)

    if clf_sig == "BUY" and clf_conf >= 0.45:
        bull_best = max(bull_best, clf_conf * 0.75)
    elif clf_sig == "SELL" and clf_conf >= 0.45:
        bear_best = max(bear_best, clf_conf * 0.75)

    # Strong recent bullish & bearish reversals appearing together indicate chop / conflict.
    recent_bull = max(
        [float(d.get("confidence", 0.0)) for d in dets
         if str(d.get("label", "")).lower() in BULLISH_PATTERNS and int(d.get("bar_offset_from_end", 99)) <= 12],
        default=0.0,
    )
    recent_bear = max(
        [float(d.get("confidence", 0.0)) for d in dets
         if str(d.get("label", "")).lower() in BEARISH_PATTERNS and int(d.get("bar_offset_from_end", 99)) <= 12],
        default=0.0,
    )
    conflict = bool(recent_bull >= 0.55 and recent_bear >= 0.55)

    own_score = bull_best if side == "LONG" else bear_best
    opp_score = bear_best if side == "LONG" else bull_best
    own_names = bull_names if side == "LONG" else bear_names
    opp_names = bear_names if side == "LONG" else bull_names

    if conflict:
        detail = (
            f"Conflicting patterns ({', '.join(bull_names or ['bullish'])} vs "
            f"{', '.join(bear_names or ['bearish'])})"
        )
        return 0.0, "fail", True, detail

    if own_score >= 0.55 and own_score >= opp_score + 0.15:
        lbl_str = ", ".join(p.replace("_", " ") for p in own_names[:2]) or "CNN bias"
        return min(1.0, 0.70 + own_score * 0.30), "pass", False, f"Aligned pattern: {lbl_str}"

    if opp_score >= 0.55 and opp_score > own_score + 0.12:
        lbl_str = ", ".join(p.replace("_", " ") for p in opp_names[:2]) or "CNN bias"
        return 0.10, "fail", False, f"Opposing pattern present: {lbl_str}"

    return 0.48, "neutral", False, "No decisive reversal/continuation pattern"


def _resample_htf(ohlcv: Dict[str, Sequence[float]], factor: int = 4) -> Optional[Dict[str, List[float]]]:
    """Aggregate lower-timeframe OHLCV arrays into synthetic higher-timeframe candles."""
    closes = ohlcv.get("closes") or []
    highs = ohlcv.get("highs") or []
    lows = ohlcv.get("lows") or []
    opens = ohlcv.get("opens") or closes
    volumes = ohlcv.get("volumes") or [0.0] * len(closes)

    n = min(len(opens), len(highs), len(lows), len(closes))
    if factor <= 1 or n < factor * 15:
        return None

    usable = (n // factor) * factor
    start = n - usable
    h_o, h_h, h_l, h_c, h_v = [], [], [], [], []
    for idx in range(start, n, factor):
        end = idx + factor
        h_o.append(float(opens[idx]))
        h_h.append(float(max(highs[idx:end])))
        h_l.append(float(min(lows[idx:end])))
        h_c.append(float(closes[end - 1]))
        h_v.append(float(sum(volumes[idx:end])))
    return {"opens": h_o, "highs": h_h, "lows": h_l, "closes": h_c, "volumes": h_v}


def _evaluate_trend_pillar(
    side: str,
    closes: Sequence[float],
    highs: Sequence[float],
    lows: Sequence[float],
    htf_ohlcv: Optional[Dict[str, Sequence[float]]],
    regime: Optional[str],
) -> Tuple[float, str, str]:
    c_list = list(closes)
    h_list = list(highs)
    l_list = list(lows)

    ema9 = IndicatorsEngine.calculate_ema(c_list, 9)
    ema21 = IndicatorsEngine.calculate_ema(c_list, 21)
    ema50 = IndicatorsEngine.calculate_ema(c_list, 50) if len(c_list) >= 50 else IndicatorsEngine.calculate_ema(c_list, 30)
    adx = IndicatorsEngine.calculate_adx(h_list, l_list, c_list, period=14) if len(c_list) >= 16 else 20.0
    last_close = float(c_list[-1])

    bull_pts = 0
    bear_pts = 0
    if ema9 > ema21:
        bull_pts += 1
    elif ema9 < ema21:
        bear_pts += 1

    if ema21 > ema50:
        bull_pts += 1
    elif ema21 < ema50:
        bear_pts += 1

    if last_close > ema21 and last_close > ema50:
        bull_pts += 1
    elif last_close < ema21 and last_close < ema50:
        bear_pts += 1

    htf_note = ""
    if htf_ohlcv and len(htf_ohlcv.get("closes") or []) >= 15:
        hc = list(htf_ohlcv["closes"])
        fast_p = 20 if len(hc) >= 25 else 8
        slow_p = 50 if len(hc) >= 50 else (21 if len(hc) >= 25 else 15)
        he20 = IndicatorsEngine.calculate_ema(hc, fast_p)
        he50 = IndicatorsEngine.calculate_ema(hc, slow_p)
        htf_bull = hc[-1] > he20 and he20 >= he50
        htf_bear = hc[-1] < he20 and he20 <= he50
        if htf_bull:
            bull_pts += 1
            htf_note = " + HTF bullish"
        elif htf_bear:
            bear_pts += 1
            htf_note = " + HTF bearish"
        else:
            htf_note = " + HTF mixed"

    own = bull_pts if side == "LONG" else bear_pts
    opp = bear_pts if side == "LONG" else bull_pts

    if own >= 3 and opp == 0:
        score = 1.0 if adx >= 20 else 0.85
        return score, "pass", f"EMAs stacked {side.lower()} (ADX {adx:.1f}{htf_note})"
    if own >= 2 and own > opp:
        return 0.72, "pass", f"Trend leans {side.lower()} ({own} vs {opp}{htf_note})"
    if regime == "MEAN_REVERTING" and own >= 1:
        return 0.55, "neutral", f"Mean-reverting regime ({regime}); partial trend fit"
    if opp >= 3:
        return 0.08, "fail", f"Counter-trend entry vs EMA structure ({opp} opposing{htf_note})"
    return 0.42, "neutral", f"Mixed EMA trend ({own} for / {opp} against{htf_note})"


def _evaluate_structure_and_rr(
    side: str,
    last_close: float,
    atr: float,
    supports: List[float],
    resistances: List[float],
    entry_price: float = 0.0,
    stop_price: float = 0.0,
    target_price: float = 0.0,
) -> Tuple[float, str, str, float, str, str, float, float, float]:
    """
    Evaluate both Support/Resistance room & structural R:R ratio together so
    entry/stop/target respect YOLO + pivot S/R barriers.
    """
    safe_atr = atr if atr > 0 else max(last_close * 0.005, 0.01)
    e = entry_price if entry_price > 0 else last_close

    below_sups = [s for s in supports if 0 < s < e]
    above_res = [r for r in resistances if r > e]
    nearest_sup = max(below_sups) if below_sups else 0.0
    nearest_res = min(above_res) if above_res else 0.0

    # Infer stop & target from structure if caller omitted them
    s_px = stop_price
    t_px = target_price
    if s_px <= 0:
        if side == "LONG":
            structural_stop = (nearest_sup - 0.5 * safe_atr) if nearest_sup > 0 and (e - nearest_sup) <= 2.5 * safe_atr else (e - 1.5 * safe_atr)
            s_px = min(structural_stop, e - 0.75 * safe_atr)
        else:
            structural_stop = (nearest_res + 0.5 * safe_atr) if nearest_res > 0 and (nearest_res - e) <= 2.5 * safe_atr else (e + 1.5 * safe_atr)
            s_px = max(structural_stop, e + 0.75 * safe_atr)

    risk = abs(e - s_px)
    if risk <= 0:
        risk = 1.5 * safe_atr

    if t_px <= 0:
        if side == "LONG":
            t_px = nearest_res if nearest_res > e + 1.8 * risk else (e + 2.5 * risk)
        else:
            t_px = nearest_sup if nearest_sup > 0 and nearest_sup < e - 1.8 * risk else (e - 2.5 * risk)

    reward = abs(t_px - e)
    rr_ratio = round(reward / max(risk, 1e-9), 2)

    # Structure assessment: check distance to barrier & proximity to favorable zone
    if side == "LONG":
        room_to_barrier = (nearest_res - e) / safe_atr if nearest_res > 0 else 4.0
        dist_from_sup = (e - nearest_sup) / safe_atr if nearest_sup > 0 else 99.0
        if nearest_res > 0 and room_to_barrier < 0.85:
            sr_score, sr_status = 0.12, "fail"
            sr_detail = f"Price jammed {room_to_barrier:.1f} ATR below resistance ({nearest_res:.2f})"
        elif nearest_sup > 0 and dist_from_sup <= 1.8 and room_to_barrier >= 1.8:
            sr_score, sr_status = 0.95, "pass"
            sr_detail = f"Near support {nearest_sup:.2f} with {room_to_barrier:.1f} ATR room to resistance"
        elif room_to_barrier >= 2.2:
            sr_score, sr_status = 0.75, "pass"
            sr_detail = f"Clear overhead room ({room_to_barrier:.1f} ATR to resistance)"
        else:
            sr_score, sr_status = 0.45, "neutral"
            sr_detail = "Mid-range between support and resistance"
    else:
        room_to_barrier = (e - nearest_sup) / safe_atr if nearest_sup > 0 else 4.0
        dist_from_res = (nearest_res - e) / safe_atr if nearest_res > 0 else 99.0
        if nearest_sup > 0 and room_to_barrier < 0.85:
            sr_score, sr_status = 0.12, "fail"
            sr_detail = f"Price jammed {room_to_barrier:.1f} ATR above support ({nearest_sup:.2f})"
        elif nearest_res > 0 and dist_from_res <= 1.8 and room_to_barrier >= 1.8:
            sr_score, sr_status = 0.95, "pass"
            sr_detail = f"Near resistance {nearest_res:.2f} with {room_to_barrier:.1f} ATR room to support"
        elif room_to_barrier >= 2.2:
            sr_score, sr_status = 0.75, "pass"
            sr_detail = f"Clear downside room ({room_to_barrier:.1f} ATR to support)"
        else:
            sr_score, sr_status = 0.45, "neutral"
            sr_detail = "Mid-range between support and resistance"

    # R:R gate also caps upside if opposing S/R sits closer than 1.5x risk
    effective_rr = rr_ratio
    if side == "LONG" and nearest_res > e:
        sr_rr = (nearest_res - e) / max(risk, 1e-9)
        effective_rr = min(rr_ratio, round(sr_rr, 2))
    elif side == "SHORT" and nearest_sup > 0 and nearest_sup < e:
        sr_rr = (e - nearest_sup) / max(risk, 1e-9)
        effective_rr = min(rr_ratio, round(sr_rr, 2))

    if effective_rr >= 2.0:
        rr_score, rr_status = 1.0, "pass"
        rr_detail = f"Strong R:R {effective_rr:.2f}:1 (>= 2.0)"
    elif effective_rr >= 1.65:
        rr_score, rr_status = 0.65, "neutral"
        rr_detail = f"Moderate R:R {effective_rr:.2f}:1 (< 2.0 A+ target)"
    else:
        rr_score, rr_status = 0.10, "fail"
        rr_detail = f"Poor R:R {effective_rr:.2f}:1 (< 1.65 minimum)"

    return (
        sr_score,
        sr_status,
        sr_detail,
        rr_score,
        rr_status,
        rr_detail,
        effective_rr,
        round(e, 4),
        round(s_px, 4),
        round(t_px, 4),
    )


def _evaluate_direction(
    side: str,
    ohlcv: Dict[str, Sequence[float]],
    chart_vision: Optional[Dict[str, Any]] = None,
    ml_prediction: Optional[Dict[str, Any]] = None,
    htf_ohlcv: Optional[Dict[str, Sequence[float]]] = None,
    ta_conviction: Optional[float] = None,
    regime: Optional[str] = None,
    entry_price: float = 0.0,
    stop_price: float = 0.0,
    target_price: float = 0.0,
    intraday_context: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    closes = [float(x) for x in (ohlcv.get("closes") or [])]
    highs = [float(x) for x in (ohlcv.get("highs") or [])]
    lows = [float(x) for x in (ohlcv.get("lows") or [])]
    volumes = [float(x) for x in (ohlcv.get("volumes") or [0.0] * len(closes))]

    last_close = closes[-1]
    atr = IndicatorsEngine.calculate_atr(highs, lows, closes, period=14)
    rsi = IndicatorsEngine.calculate_rsi(closes, period=14)
    _, _, macd_hist = IndicatorsEngine.calculate_macd(closes)

    # Combine YOLO S/R with deterministic swing pivots
    yolo_sups = [float(x) for x in ((chart_vision or {}).get("support_prices") or []) if x > 0]
    yolo_res = [float(x) for x in ((chart_vision or {}).get("resistance_prices") or []) if x > 0]
    piv_sups, piv_res = _compute_pivot_levels(highs, lows, closes)
    if intraday_context and (intraday_context.get("available") or intraday_context.get("pdh") or intraday_context.get("pdl") or intraday_context.get("orb_high")):
        for lv_key, is_sup in (("pdl", True), ("orb_low", True), ("pdh", False), ("orb_high", False)):
            lv_val = float(intraday_context.get(lv_key) or 0.0)
            if lv_val > 0:
                (piv_sups if is_sup else piv_res).append(lv_val)
    supports = sorted(set(yolo_sups + piv_sups))
    resistances = sorted(set(yolo_res + piv_res))

    # 1. Trend Alignment
    trend_score, trend_status, trend_detail = _evaluate_trend_pillar(
        side, closes, highs, lows, htf_ohlcv, regime
    )

    # 2. Candlestick Pattern Confluence
    pat_score, pat_status, pat_conflict, pat_detail = _evaluate_pattern_pillar(side, chart_vision)

    # 3 + 7. S/R Structure & Risk/Reward (kept strictly unified)
    (
        sr_score,
        sr_status,
        sr_detail,
        rr_score,
        rr_status,
        rr_detail,
        rr_ratio,
        e_px,
        s_px,
        t_px,
    ) = _evaluate_structure_and_rr(
        side,
        last_close,
        atr,
        supports,
        resistances,
        entry_price=entry_price,
        stop_price=stop_price,
        target_price=target_price,
    )

    # 4. Momentum (RSI + MACD)
    if side == "LONG":
        if 42.0 <= rsi <= 68.0 and macd_hist > 0:
            mom_score, mom_status, mom_detail = 1.0, "pass", f"RSI {rsi:.1f} & MACD histogram +{macd_hist:.3f}"
        elif (rsi < 38.0 and macd_hist >= 0) or (45.0 <= rsi <= 72.0 and macd_hist >= 0):
            mom_score, mom_status, mom_detail = 0.78, "pass", f"Constructive RSI {rsi:.1f}"
        elif rsi > 76.0 or (rsi < 40.0 and macd_hist < 0):
            mom_score, mom_status, mom_detail = 0.12, "fail", f"Weak/exhausted momentum (RSI {rsi:.1f}, MACD {macd_hist:.3f})"
        else:
            mom_score, mom_status, mom_detail = 0.45, "neutral", f"Mixed momentum (RSI {rsi:.1f})"
    else:
        if 32.0 <= rsi <= 58.0 and macd_hist < 0:
            mom_score, mom_status, mom_detail = 1.0, "pass", f"RSI {rsi:.1f} & MACD histogram {macd_hist:.3f}"
        elif (rsi > 62.0 and macd_hist <= 0) or (28.0 <= rsi <= 55.0 and macd_hist <= 0):
            mom_score, mom_status, mom_detail = 0.78, "pass", f"Bearish RSI {rsi:.1f}"
        elif rsi < 24.0 or (rsi > 60.0 and macd_hist > 0):
            mom_score, mom_status, mom_detail = 0.12, "fail", f"Exhausted/opposing momentum (RSI {rsi:.1f}, MACD +{macd_hist:.3f})"
        else:
            mom_score, mom_status, mom_detail = 0.45, "neutral", f"Mixed momentum (RSI {rsi:.1f})"

    # 5. Volume Confirmation
    has_volume = sum(volumes) > 0 and len(volumes) >= 21
    if not has_volume:
        vol_score, vol_status, vol_detail = 0.5, "neutral", "Volume data unavailable — neutral"
    else:
        spike_now = IndicatorsEngine.calculate_volume_spike(volumes, 20)
        spike_prev = IndicatorsEngine.calculate_volume_spike(volumes[:-1], 20) if len(volumes) >= 22 else 1.0
        vol_spike = max(spike_now, spike_prev)
        obv_now = IndicatorsEngine.calculate_obv_series(closes, volumes)
        obv_rising = len(obv_now) >= 6 and obv_now[-1] > obv_now[-5]
        obv_ok = obv_rising if side == "LONG" else (len(obv_now) >= 6 and obv_now[-1] < obv_now[-5])
        if vol_spike >= 1.45 and obv_ok:
            vol_score, vol_status, vol_detail = 1.0, "pass", f"Volume expansion ({vol_spike:.2f}x avg) + OBV aligned"
        elif vol_spike >= 1.20 or (vol_spike >= 1.0 and obv_ok):
            vol_score, vol_status, vol_detail = 0.78, "pass", f"Supportive volume ({vol_spike:.2f}x avg)"
        elif vol_spike < 0.75:
            vol_score, vol_status, vol_detail = 0.18, "fail", f"Low participation ({vol_spike:.2f}x avg)"
        else:
            vol_score, vol_status, vol_detail = 0.48, "neutral", f"Average volume ({vol_spike:.2f}x avg)"

    # 6. ML Predictor Alignment
    ml_conflict = False
    if not ml_prediction or not ml_prediction.get("direction"):
        ml_score, ml_status, ml_detail = 0.5, "neutral", "ML predictor warming up — neutral"
    elif ml_prediction.get("abstained") or str(ml_prediction.get("action") or "").upper() == "HOLD":
        ml_score, ml_status, ml_detail = 0.5, "neutral", "ML abstained (low-conviction / chop)"
    else:
        ml_dir = _normalize_side(ml_prediction.get("direction"))
        ml_conf = float(ml_prediction.get("confidence", 0.5))
        if ml_dir == side:
            if ml_conf >= 0.62:
                ml_score, ml_status = 1.0, "pass"
            elif ml_conf >= 0.54:
                ml_score, ml_status = 0.80, "pass"
            else:
                ml_score, ml_status = 0.58, "neutral"
            ml_detail = f"ML agrees ({ml_prediction['direction']} {ml_conf*100:.0f}%)"
        else:
            ml_conflict = ml_conf >= 0.56
            ml_score = 0.05 if ml_conflict else 0.30
            ml_status = "fail"
            ml_detail = f"ML opposes ({ml_prediction['direction']} {ml_conf*100:.0f}%)"

    checks = [
        {"key": "trend_alignment", "label": "Trend Alignment", "status": trend_status, "score": round(trend_score, 3), "detail": trend_detail},
        {"key": "pattern_confluence", "label": "Candlestick Pattern", "status": pat_status, "score": round(pat_score, 3), "detail": pat_detail},
        {"key": "structure_sr", "label": "S/R Structure Room", "status": sr_status, "score": round(sr_score, 3), "detail": sr_detail},
        {"key": "momentum_alignment", "label": "Momentum (RSI/MACD)", "status": mom_status, "score": round(mom_score, 3), "detail": mom_detail},
        {"key": "volume_confirmation", "label": "Volume Flow", "status": vol_status, "score": round(vol_score, 3), "detail": vol_detail},
        {"key": "ml_agreement", "label": "ML Predictor", "status": ml_status, "score": round(ml_score, 3), "detail": ml_detail},
        {"key": "risk_reward_ok", "label": "Risk / Reward >= 2:1", "status": rr_status, "score": round(rr_score, 3), "detail": rr_detail},
    ]

    weighted = sum(c["score"] * CHECK_WEIGHTS[c["key"]] for c in checks)

    # Optional TradingAgents fundamental/debate nudge (+/- 0.05 max)
    if ta_conviction is not None:
        ta_aligned = float(ta_conviction) if side == "LONG" else (1.0 - float(ta_conviction))
        weighted = max(0.0, min(1.0, weighted + (ta_aligned - 0.5) * 0.10))

    session_blocked = False
    session_block_reason = ""
    if intraday_context and (intraday_context.get("available") or intraday_context.get("session_phase") or intraday_context.get("vwap")):
        vwap_val = float(intraday_context.get("vwap") or 0.0)
        if vwap_val > 0:
            with_vwap = (last_close >= vwap_val) if side == "LONG" else (last_close <= vwap_val)
            weighted = max(0.0, min(1.0, weighted + (0.04 if with_vwap else -0.04)))
        raw_idx = intraday_context.get("index_bias")
        idx_bias = str(raw_idx.get("bias") if isinstance(raw_idx, dict) else (raw_idx or "NEUTRAL")).upper()
        if idx_bias in ("BULLISH", "BEARISH"):
            aligned_idx = (idx_bias == "BULLISH" and side == "LONG") or (idx_bias == "BEARISH" and side == "SHORT")
            weighted = max(0.0, min(1.0, weighted + (0.04 if aligned_idx else -0.05)))
        phase = str(intraday_context.get("session_phase") or "")
        if phase == "MIDDAY_CHOP":
            weighted = max(0.0, weighted - 0.05)
        elif phase == "NEAR_CLOSE":
            session_blocked = True
            session_block_reason = "Intraday session near close (blocking new entries)"

    passed_count = sum(1 for c in checks if c["status"] == "pass")
    failed_checks = [c for c in checks if c["status"] == "fail"]
    blockers_out = [c["detail"] for c in failed_checks]
    if session_blocked and session_block_reason:
        blockers_out.insert(0, session_block_reason)

    return {
        "side": side,
        "action": "BUY" if side == "LONG" else "SELL",
        "score": round(max(0.0, min(1.0, weighted)), 4),
        "passed_count": passed_count,
        "total_checks": len(checks),
        "failed_count": len(failed_checks),
        "pattern_conflict": pat_conflict,
        "ml_conflict": ml_conflict,
        "session_blocked": session_blocked,
        "rr_ratio": rr_ratio,
        "entry_price": e_px,
        "stop_price": s_px,
        "target_price": t_px,
        "checks": checks,
        "blockers": blockers_out,
    }


def evaluate_trade_confluence(
    ohlcv: Dict[str, Sequence[float]],
    direction: Optional[str] = None,
    chart_vision: Optional[Dict[str, Any]] = None,
    ml_prediction: Optional[Dict[str, Any]] = None,
    htf_ohlcv: Optional[Dict[str, Sequence[float]]] = None,
    ta_conviction: Optional[float] = None,
    regime: Optional[str] = None,
    entry_price: float = 0.0,
    stop_price: float = 0.0,
    target_price: float = 0.0,
    intraday_context: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Evaluate multi-factor confluence for a candidate direction (or compare BUY vs SELL).

    Returns a deterministic decision dict containing:
        - `setup_grade`: `'A+' | 'A' | 'B' | 'C'`
        - `recommended_action`: `'BUY' | 'SELL' | 'HOLD'`
        - `confluence_score`: calibrated float `[0.0, 1.0]`
        - `passed_count`, `total_checks`, `rr_ratio`, `checks`, `blockers`, `summary`
    """
    closes = ohlcv.get("closes") or []
    if len(closes) < 20:
        return {
            "available": False,
            "setup_grade": "NONE",
            "recommended_action": "HOLD",
            "direction": None,
            "confluence_score": 0.5,
            "passed_count": 0,
            "total_checks": len(CHECK_WEIGHTS),
            "rr_ratio": 0.0,
            "pattern_conflict": False,
            "checks": [],
            "blockers": ["Insufficient OHLCV bars (< 20)"],
            "summary": "HOLD — insufficient market history for confluence check",
        }

    effective_htf = htf_ohlcv if htf_ohlcv is not None else _resample_htf(ohlcv, factor=4)
    req_side = _normalize_side(direction)
    long_eval = _evaluate_direction(
        "LONG",
        ohlcv,
        chart_vision=chart_vision,
        ml_prediction=ml_prediction,
        htf_ohlcv=effective_htf,
        ta_conviction=ta_conviction,
        regime=regime,
        entry_price=entry_price if req_side == "LONG" else 0.0,
        stop_price=stop_price if req_side == "LONG" else 0.0,
        target_price=target_price if req_side == "LONG" else 0.0,
        intraday_context=intraday_context,
    )
    short_eval = _evaluate_direction(
        "SHORT",
        ohlcv,
        chart_vision=chart_vision,
        ml_prediction=ml_prediction,
        htf_ohlcv=effective_htf,
        ta_conviction=ta_conviction,
        regime=regime,
        entry_price=entry_price if req_side == "SHORT" else 0.0,
        stop_price=stop_price if req_side == "SHORT" else 0.0,
        target_price=target_price if req_side == "SHORT" else 0.0,
        intraday_context=intraday_context,
    )

    if req_side == "LONG":
        chosen, other = long_eval, short_eval
    elif req_side == "SHORT":
        chosen, other = short_eval, long_eval
    else:
        chosen, other = (long_eval, short_eval) if long_eval["score"] >= short_eval["score"] else (short_eval, long_eval)

    margin = round(chosen["score"] - other["score"], 4)
    score = chosen["score"]
    passed = chosen["passed_count"]
    pattern_conflict = bool(chosen["pattern_conflict"])
    rr_ratio = float(chosen["rr_ratio"])

    hard_blockers: List[str] = list(chosen["blockers"])
    if pattern_conflict:
        hard_blockers.insert(0, "Opposing reversal patterns detected simultaneously")
    if rr_ratio < 1.50:
        hard_blockers.append(f"Risk/Reward {rr_ratio:.2f}:1 below 1.50 safety floor")
    if req_side is None and margin < 0.12:
        hard_blockers.append(f"BUY vs SELL margin too narrow ({margin:.2f} < 0.12)")

    has_hard_block = bool(
        pattern_conflict
        or chosen.get("session_blocked")
        or rr_ratio < 1.50
        or (req_side is None and margin < 0.12)
        or (chosen["ml_conflict"] and passed < 4)
    )

    if not has_hard_block and score >= 0.80 and passed >= 5 and rr_ratio >= 2.0:
        grade = "A+"
        rec_action = chosen["action"]
    elif not has_hard_block and score >= 0.70 and passed >= 4 and rr_ratio >= 1.75:
        grade = "A"
        rec_action = chosen["action"]
    elif not has_hard_block and score >= 0.58 and passed >= 3:
        grade = "B"
        rec_action = chosen["action"]
    else:
        grade = "C"
        rec_action = "HOLD"

    passed_labels = [c["label"] for c in chosen["checks"] if c["status"] == "pass"]
    if rec_action == "HOLD":
        reason_str = hard_blockers[0] if hard_blockers else "Confluence threshold not met"
        summary = f"HOLD ({grade} · {passed}/{chosen['total_checks']} checks) — {reason_str}"
    else:
        summary = (
            f"{grade} {rec_action} ({score*100:.0f}% · {passed}/{chosen['total_checks']} checks, "
            f"R:R {rr_ratio:.2f}:1) — {', '.join(passed_labels[:3])}"
        )

    return {
        "available": True,
        "setup_grade": grade,
        "recommended_action": rec_action,
        "direction": chosen["side"] if rec_action != "HOLD" else None,
        "candidate_direction": chosen["side"],
        "confluence_score": score,
        "edge_margin": margin,
        "passed_count": passed,
        "total_checks": chosen["total_checks"],
        "rr_ratio": rr_ratio,
        "entry_price": chosen["entry_price"],
        "stop_price": chosen["stop_price"],
        "target_price": chosen["target_price"],
        "pattern_conflict": pattern_conflict,
        "ml_conflict": chosen["ml_conflict"],
        "checks": chosen["checks"],
        "blockers": hard_blockers,
        "summary": summary,
    }


__all__ = [
    "BULLISH_PATTERNS",
    "BEARISH_PATTERNS",
    "CHECK_WEIGHTS",
    "evaluate_trade_confluence",
    "grade_meets_minimum",
]
