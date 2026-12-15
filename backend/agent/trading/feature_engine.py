"""
Feature Engineering Engine.

Extracts a normalized 15-dimensional feature vector from a sliding
window of candles. Uses IndicatorsEngine for all calculations.

Feature categories:
    Trend (4):      EMA20 slope, EMA50 slope, EMA200 alignment, ADX
    Momentum (3):   RSI, RSI slope, MACD delta
    Volatility (3): ATR percentile, Bollinger width percentile, vol compression
    Volume (2):     Volume spike ratio, OBV slope
    Structure (3):  Price vs VWAP, candle body ratio, wick ratio

All features normalized to [0, 1] or [-1, 1] range.
Deterministic. No LLM.
"""
import math
import logging
import hashlib
from bisect import bisect_right
from datetime import datetime, timezone, timedelta
from typing import Any, Dict, List, Optional, Sequence
import numpy as np
from agent.trading.indicators_engine import IndicatorsEngine

try:
    from zoneinfo import ZoneInfo
except ImportError:
    ZoneInfo = None  # type: ignore


# Feature vector dimension
FEATURE_DIM = 15

# Feature names for auditability
FEATURE_NAMES = [
    "ema20_slope", "ema50_slope", "ema200_alignment", "adx",
    "rsi", "rsi_slope", "macd_delta",
    "atr_percentile", "bband_width_pct", "vol_compression",
    "volume_spike", "obv_slope",
    "vwap_distance", "body_ratio", "wick_ratio",
]

# Cryptographic hash of the exact schema being used
# Any change to FEATURE_NAMES changes this hash, invalidating old indexes
SCHEMA_VERSION = hashlib.sha256(str(FEATURE_NAMES).encode('utf-8')).hexdigest()[:16]

ML_FEATURE_NAMES: List[str] = [
    "ema20_slope",
    "ema50_slope",
    "ema200_alignment",
    "ema_ribbon",
    "rsi_norm",
    "rsi_slope",
    "macd_delta",
    "atr_pct_rank",
    "bband_pos",
    "bband_width",
    "vol_compression",
    "volume_spike",
    "obv_slope",
    "body_ratio",
    "wick_balance",
    "ret_3_atr",
    "ret_12_atr",
    "range_pos_20",
    "vwap_dist_atr",
    "pdh_dist_atr",
    "pdl_dist_atr",
    "orb_pos",
    "session_phase_score",
    "index_htf_alignment",
]
ML_FEATURE_DIM = len(ML_FEATURE_NAMES)

META_FEATURE_NAMES: List[str] = [
    "stage1_best_prob",
    "stage1_hold_prob",
    "stage1_dir_margin",
    "stage1_hold_margin",
    "stage1_mag_norm",
    "trend_agree",
    "ribbon_agree",
    "index_agree",
    "vwap_agree",
    "obv_agree",
    "orb_agree",
    "volume_spike",
    "atr_pct_rank",
    "session_quality",
]
META_FEATURE_DIM = len(META_FEATURE_NAMES)


def build_meta_feature_matrix(
    raw_last_features: "np.ndarray",
    stage1_probs: "np.ndarray",
    stage1_mag_pct: Optional["np.ndarray"] = None,
) -> "np.ndarray":
    """
    Construct direction-aligned 14-dim causal meta-features `[N, 14]` for Stage-2
    precision filtering. `raw_last_features` is `[N, 24]` unstandardized `extract_ml_matrix`
    output and `stage1_probs` is `[N, 3]` ordered `[SELL, HOLD, BUY]`.
    """
    x_raw = np.atleast_2d(np.asarray(raw_last_features, dtype=np.float64))
    probs = np.atleast_2d(np.asarray(stage1_probs, dtype=np.float64))
    n = probs.shape[0]
    if stage1_mag_pct is None:
        mags = np.zeros(n, dtype=np.float64)
    else:
        mags = np.asarray(stage1_mag_pct, dtype=np.float64).reshape(-1)

    p_sell = probs[:, 0]
    p_hold = probs[:, 1]
    p_buy = probs[:, 2]
    dir_sign = np.where(p_buy >= p_sell, 1.0, -1.0)
    best_p = np.maximum(p_buy, p_sell)
    dir_margin = best_p - np.minimum(p_buy, p_sell)
    hold_margin = best_p - p_hold
    mag_norm = np.clip(np.abs(mags) / 5.0, 0.0, 1.0)

    out = np.column_stack([
        best_p,
        p_hold,
        dir_margin,
        hold_margin,
        mag_norm,
        dir_sign * x_raw[:, 2],   # ema200_alignment
        dir_sign * x_raw[:, 3],   # ema_ribbon
        dir_sign * x_raw[:, 23],  # index_htf_alignment
        dir_sign * x_raw[:, 18],  # vwap_dist_atr
        dir_sign * x_raw[:, 12],  # obv_slope
        dir_sign * x_raw[:, 21],  # orb_pos
        x_raw[:, 11],             # volume_spike
        x_raw[:, 7],              # atr_pct_rank
        np.maximum(0.0, x_raw[:, 22]),  # positive session_phase_score
    ])
    return np.nan_to_num(out, nan=0.0, posinf=1.0, neginf=-1.0).astype(np.float32)


def score_meta_filter(meta_vec: "np.ndarray", meta_filter_cfg: Dict[str, Any]) -> float:
    """Evaluate serialized Stage-2 meta-filter (nonlinear MLP when present, linear fallback) in pure NumPy."""
    vec = np.asarray(meta_vec, dtype=np.float64).reshape(-1)
    mean = np.asarray(meta_filter_cfg.get("mean", [0.0] * len(vec)), dtype=np.float64)
    std = np.maximum(np.asarray(meta_filter_cfg.get("std", [1.0] * len(vec)), dtype=np.float64), 1e-6)
    if len(vec) != len(mean):
        return 0.5
    z = (vec - mean) / std

    w1 = meta_filter_cfg.get("mlp_w1")
    b1 = meta_filter_cfg.get("mlp_b1")
    w2 = meta_filter_cfg.get("mlp_w2")
    b2 = meta_filter_cfg.get("mlp_b2")
    if w1 is not None and b1 is not None and w2 is not None and b2 is not None:
        try:
            mat1 = np.asarray(w1, dtype=np.float64)
            vec_b1 = np.asarray(b1, dtype=np.float64)
            vec_w2 = np.asarray(w2, dtype=np.float64).reshape(-1)
            bias2 = float(b2[0] if isinstance(b2, (list, tuple)) else b2)
            if mat1.shape[0] == len(z) and vec_w2.shape[0] == mat1.shape[1]:
                h1 = np.tanh(z @ mat1 + vec_b1)
                logit = max(-30.0, min(30.0, float(np.dot(h1, vec_w2) + bias2)))
                return float(1.0 / (1.0 + math.exp(-logit)))
        except Exception:
            pass

    coef = np.asarray(meta_filter_cfg.get("coef", [0.0] * len(vec)), dtype=np.float64)
    intercept = float(meta_filter_cfg.get("intercept", 0.0))
    if len(vec) != len(coef):
        return 0.5
    logit = max(-30.0, min(30.0, float(np.dot(z, coef) + intercept)))
    return float(1.0 / (1.0 + math.exp(-logit)))


class FeatureEngine:
    """
    Sliding window feature extraction for pattern similarity.
    Produces a normalized 15-dim vector per window.
    """

    def __init__(self, window_size: int = 50) -> None:
        self.logger = logging.getLogger("FeatureEngine")
        self.window_size = window_size

    def extract(
        self,
        closes: List[float],
        highs: List[float],
        lows: List[float],
        volumes: List[float],
        opens: Optional[List[float]] = None,
    ) -> Optional[List[float]]:
        """Extract just the feature vector as List[float]."""
        res = self.extract_features(closes, highs, lows, volumes, opens)
        return res["vector"] if res else None

    def extract_features(
        self,
        closes: List[float],
        highs: List[float],
        lows: List[float],
        volumes: List[float],
        opens: Optional[List[float]] = None,
    ) -> Optional[Dict[str, Any]]:
        """
        Extract a 15-dim normalized feature vector from the most recent
        `window_size` candles.

        Args:
            closes, highs, lows, volumes: Price series (must have >= window_size)
            opens: Optional (used for body/wick ratios)

        Returns:
            dict with 'vector' (List[float]), 'names' (List[str]),
            'raw' (Dict[str, float]) or None if insufficient data
        """
        n = len(closes)
        if n < self.window_size or n < 50:
            return None

        # Use last window_size candles
        c = closes[-self.window_size:]
        h = highs[-self.window_size:]
        lo = lows[-self.window_size:]
        v = volumes[-self.window_size:]
        o = opens[-self.window_size:] if opens and len(opens) >= self.window_size else c

        # Use full series for indicators that need lookback
        raw = {}

        # ══════════════════════════════════════════════════════
        # TREND (4 features)
        # ══════════════════════════════════════════════════════

        # EMA20 slope (normalized by price)
        ema20_series = IndicatorsEngine.calculate_ema_series(closes, 20)
        if len(ema20_series) >= 5:
            slope_20 = (ema20_series[-1] - ema20_series[-5]) / (ema20_series[-5] if ema20_series[-5] != 0 else 1)
            raw["ema20_slope"] = self._clip(slope_20 * 100, -5, 5)  # scale
        else:
            raw["ema20_slope"] = 0.0

        # EMA50 slope
        ema50_series = IndicatorsEngine.calculate_ema_series(closes, 50)
        if len(ema50_series) >= 5:
            slope_50 = (ema50_series[-1] - ema50_series[-5]) / (ema50_series[-5] if ema50_series[-5] != 0 else 1)
            raw["ema50_slope"] = self._clip(slope_50 * 100, -5, 5)
        else:
            raw["ema50_slope"] = 0.0

        # EMA200 alignment (-1 to +1)
        raw["ema200_alignment"] = IndicatorsEngine.calculate_ema_alignment(closes)

        # ADX (0-100, normalize to 0-1)
        adx = IndicatorsEngine.calculate_adx(highs, lows, closes, 14)
        raw["adx"] = adx / 100.0

        # ══════════════════════════════════════════════════════
        # MOMENTUM (3 features)
        # ══════════════════════════════════════════════════════

        # RSI (0-100, normalize to 0-1)
        rsi = IndicatorsEngine.calculate_rsi(closes, 14)
        raw["rsi"] = rsi / 100.0

        # RSI slope (rate of change over 5 periods)
        rsi_series = IndicatorsEngine.calculate_rsi_series(closes, 14)
        if len(rsi_series) >= 5:
            rsi_slope = rsi_series[-1] - rsi_series[-5]
            raw["rsi_slope"] = self._clip(rsi_slope / 50.0, -1, 1)
        else:
            raw["rsi_slope"] = 0.0

        # MACD delta (histogram value normalized by price)
        macd_line, signal_line, histogram = IndicatorsEngine.calculate_macd(closes)
        if closes[-1] > 0:
            raw["macd_delta"] = self._clip(histogram / closes[-1] * 100, -2, 2)
        else:
            raw["macd_delta"] = 0.0

        # ══════════════════════════════════════════════════════
        # VOLATILITY (3 features)
        # ══════════════════════════════════════════════════════

        # ATR percentile (0-100, normalize to 0-1)
        atr_pct = IndicatorsEngine.calculate_atr_percentile(highs, lows, closes, 14, 100)
        raw["atr_percentile"] = atr_pct / 100.0

        # Bollinger Band width percentile
        bb_upper, bb_middle, bb_lower = IndicatorsEngine.calculate_bollinger_bands(closes, 20, 2.0)
        if bb_middle > 0:
            bb_width = (bb_upper - bb_lower) / bb_middle
            raw["bband_width_pct"] = self._clip(bb_width * 10, 0, 1)  # scale
        else:
            raw["bband_width_pct"] = 0.5

        # Volatility compression ratio (current ATR / avg ATR)
        atr_series = IndicatorsEngine.calculate_atr_series(highs, lows, closes, 14)
        if len(atr_series) >= 20:
            avg_atr = sum(atr_series[-20:]) / 20
            current_atr = atr_series[-1]
            compression = current_atr / avg_atr if avg_atr > 0 else 1.0
            raw["vol_compression"] = self._clip(compression, 0, 3) / 3.0
        else:
            raw["vol_compression"] = 0.5

        # ══════════════════════════════════════════════════════
        # VOLUME (2 features)
        # ══════════════════════════════════════════════════════

        # Volume spike ratio
        vol_spike = IndicatorsEngine.calculate_volume_spike(volumes, 20)
        raw["volume_spike"] = self._clip(vol_spike / 3.0, 0, 1)  # cap at 3x

        # OBV slope (normalized)
        obv_series = IndicatorsEngine.calculate_obv_series(closes, volumes)
        if len(obv_series) >= 10:
            obv_range = max(obv_series[-10:]) - min(obv_series[-10:])
            if obv_range > 0:
                obv_slope = (obv_series[-1] - obv_series[-10]) / obv_range
                raw["obv_slope"] = self._clip(obv_slope, -1, 1)
            else:
                raw["obv_slope"] = 0.0
        else:
            raw["obv_slope"] = 0.0

        # ══════════════════════════════════════════════════════
        # STRUCTURE (3 features)
        # ══════════════════════════════════════════════════════

        # Price distance from VWAP (normalized)
        vwap = IndicatorsEngine.calculate_vwap(h, lo, c, v)
        if vwap > 0 and c[-1] > 0:
            vwap_dist = (c[-1] - vwap) / vwap
            raw["vwap_distance"] = self._clip(vwap_dist * 10, -1, 1)
        else:
            raw["vwap_distance"] = 0.0

        # Average candle body ratio (last 10 candles)
        body_ratios = []
        for i in range(-10, 0):
            total_range = h[i] - lo[i]
            if total_range > 0:
                body = abs(c[i] - o[i]) / total_range
                body_ratios.append(body)
        raw["body_ratio"] = sum(body_ratios) / len(body_ratios) if body_ratios else 0.5

        # Average wick ratio (upper wick / total range, last 10)
        wick_ratios = []
        for i in range(-10, 0):
            total_range = h[i] - lo[i]
            if total_range > 0:
                top = max(o[i], c[i])
                upper_wick = (h[i] - top) / total_range
                wick_ratios.append(upper_wick)
        raw["wick_ratio"] = sum(wick_ratios) / len(wick_ratios) if wick_ratios else 0.5

        # ══════════════════════════════════════════════════════
        # BUILD VECTOR
        # ══════════════════════════════════════════════════════

        vector = [raw[name] for name in FEATURE_NAMES]

        # Final normalization: ensure all values are finite
        for i in range(len(vector)):
            if math.isnan(vector[i]) or math.isinf(vector[i]):
                vector[i] = 0.0

        return {
            "vector": vector,
            "names": FEATURE_NAMES,
            "raw": raw,
            "dimension": FEATURE_DIM,
            "window_size": self.window_size,
            "schema_version": SCHEMA_VERSION,
        }

    def extract_bulk(
        self,
        closes: List[float],
        highs: List[float],
        lows: List[float],
        volumes: List[float],
        opens: Optional[List[float]] = None,
        stride: int = 1,
    ) -> List[Dict[str, Any]]:
        """
        Extract feature vectors from all sliding windows in the series.
        Used for building the historical pattern database.

        Args:
            stride: Step size between windows (1 = every candle, 5 = every 5th)

        Returns:
            List of feature dicts with 'candle_index' added
        """
        results = []
        n = len(closes)

        for end_idx in range(self.window_size, n + 1, stride):
            window_closes = closes[:end_idx]
            window_highs = highs[:end_idx]
            window_lows = lows[:end_idx]
            window_volumes = volumes[:end_idx]
            window_opens = opens[:end_idx] if opens else None

            features = self.extract_features(
                window_closes, window_highs, window_lows,
                window_volumes, window_opens
            )
            if features:
                features["candle_index"] = end_idx - 1
                results.append(features)

        self.logger.debug(f"Extracted {len(results)} feature vectors (stride={stride})")
        return results

    @staticmethod
    def _clip(value: float, low: float, high: float) -> float:
        return max(low, min(high, value))

    @staticmethod
    def extract_ml_matrix(
        closes: Sequence[float],
        highs: Sequence[float],
        lows: Sequence[float],
        volumes: Sequence[float],
        opens: Optional[Sequence[float]] = None,
        timestamps: Optional[Sequence[float]] = None,
        market: str = "USA",
        index_bars: Optional[Sequence[Dict[str, Any]]] = None,
        htf_bars: Optional[Sequence[Dict[str, Any]]] = None,
        intraday_context: Optional[Dict[str, Any]] = None,
        start_idx: int = 50,
    ) -> Optional[np.ndarray]:
        """
        Compute causal O(N) 24-feature matrix `[N - start_idx, ML_FEATURE_DIM]` using only bars <= t.
        Shared identically between Kaggle multi-stock training and live MLPredictor inference.
        """
        n = len(closes)
        if n <= start_idx or n < 50:
            return None

        c = np.asarray(closes, dtype=np.float64)
        h = np.asarray(highs, dtype=np.float64)
        lo = np.asarray(lows, dtype=np.float64)
        v = np.maximum(np.asarray(volumes if (volumes is not None and len(volumes) == n) else np.ones(n), dtype=np.float64), 0.0)
        o = np.asarray(opens if (opens is not None and len(opens) == n) else c, dtype=np.float64)

        def _ema(arr: np.ndarray, period: int) -> np.ndarray:
            out = np.empty(len(arr), dtype=np.float64)
            alpha = 2.0 / (period + 1.0)
            out[0] = arr[0]
            for i in range(1, len(arr)):
                out[i] = alpha * arr[i] + (1.0 - alpha) * out[i - 1]
            return out

        ema9 = _ema(c, 9)
        ema12 = _ema(c, 12)
        ema20 = _ema(c, 20)
        ema21 = _ema(c, 21)
        ema26 = _ema(c, 26)
        ema50 = _ema(c, 50)
        ema200 = _ema(c, min(200, n))
        macd_line = ema12 - ema26
        macd_sig = _ema(macd_line, 9)
        macd_hist = macd_line - macd_sig

        # True range & ATR14
        prev_c = np.concatenate([[c[0]], c[:-1]])
        tr = np.maximum(h - lo, np.maximum(np.abs(h - prev_c), np.abs(lo - prev_c)))
        atr14 = _ema(tr, 14)

        # RSI14
        delta = np.concatenate([[0.0], np.diff(c)])
        gains = np.where(delta > 0, delta, 0.0)
        losses = np.where(delta < 0, -delta, 0.0)
        avg_g = _ema(gains, 14)
        avg_l = np.maximum(_ema(losses, 14), 1e-9)
        rsi14 = 100.0 - (100.0 / (1.0 + (avg_g / avg_l)))

        # OBV
        signs = np.sign(delta)
        obv = np.cumsum(signs * v)

        # Causal per-bar session state (VWAP / PDH / PDL / ORB / phase) when timestamps exist
        is_ind = str(market or "USA").upper() in ("IND", "INDIA", "IN", "NSE", "BSE")
        tz = None
        if ZoneInfo is not None:
            try:
                tz = ZoneInfo("Asia/Kolkata" if is_ind else "America/New_York")
            except Exception:
                tz = None
        if tz is None:
            tz = timezone(timedelta(hours=5, minutes=30) if is_ind else timedelta(hours=-5))
        open_m = (9 * 60 + 15) if is_ind else (9 * 60 + 30)
        close_m = (15 * 60 + 30) if is_ind else (16 * 60)

        vwap_arr = np.copy(c)
        pdh_arr = np.zeros(n, dtype=np.float64)
        pdl_arr = np.zeros(n, dtype=np.float64)
        orb_pos_arr = np.zeros(n, dtype=np.float64)
        phase_arr = np.zeros(n, dtype=np.float64)

        has_ts = timestamps is not None and len(timestamps) == n and float(timestamps[-1]) > 1_000_000
        if has_ts:
            cur_date = None
            prev_reg_high = 0.0
            prev_reg_low = 0.0
            cur_reg_high = -1e18
            cur_reg_low = 1e18
            has_reg_today = False
            cum_pv = 0.0
            cum_vol = 0.0
            orb_h = 0.0
            orb_l = 0.0
            orb_started = False
            for i in range(n):
                dt = datetime.fromtimestamp(float(timestamps[i]), tz=tz)
                d = dt.date()
                m_min = dt.hour * 60 + dt.minute
                is_reg = open_m <= m_min < close_m
                if d != cur_date:
                    if cur_reg_high > -1e17 and cur_reg_low < 1e17:
                        prev_reg_high = cur_reg_high
                        prev_reg_low = cur_reg_low
                    cur_date = d
                    cur_reg_high = -1e18
                    cur_reg_low = 1e18
                    has_reg_today = False
                    cum_pv = 0.0
                    cum_vol = 0.0
                    orb_h = 0.0
                    orb_l = 0.0
                    orb_started = False
                if is_reg and not has_reg_today:
                    has_reg_today = True
                    cum_pv = 0.0
                    cum_vol = 0.0
                if is_reg or cur_reg_high < -1e17:
                    cur_reg_high = max(cur_reg_high, float(h[i]))
                    cur_reg_low = min(cur_reg_low, float(lo[i]))
                if is_reg and (m_min - open_m) < 15:
                    orb_h = max(orb_h, float(h[i])) if orb_started else float(h[i])
                    orb_l = min(orb_l, float(lo[i])) if orb_started else float(lo[i])
                    orb_started = True

                tp = (float(h[i]) + float(lo[i]) + float(c[i])) / 3.0
                bar_v = max(float(v[i]), 1.0)
                cum_pv += tp * bar_v
                cum_vol += bar_v
                vwap_arr[i] = cum_pv / max(cum_vol, 1.0)
                pdh_arr[i] = prev_reg_high
                pdl_arr[i] = prev_reg_low

                if orb_started and orb_h > orb_l:
                    if c[i] > orb_h:
                        orb_pos_arr[i] = 1.0
                    elif c[i] < orb_l:
                        orb_pos_arr[i] = -1.0
                    else:
                        orb_pos_arr[i] = (c[i] - orb_l) / max(orb_h - orb_l, 1e-9) * 2.0 - 1.0

                if dt.weekday() < 5 and is_reg:
                    from_open = m_min - open_m
                    to_close = close_m - m_min
                    if to_close <= 15:
                        phase_arr[i] = -0.8
                    elif from_open <= 45:
                        phase_arr[i] = 0.8
                    elif from_open <= 120:
                        phase_arr[i] = 0.5
                    elif to_close <= 75:
                        phase_arr[i] = 0.4
                    else:
                        phase_arr[i] = -0.5

        # Precompute aligned index & HTF bias scores (strictly causal <= bar timestamp)
        def _build_trend_lookup(series_bars: Optional[Sequence[Dict[str, Any]]]):
            if not series_bars or len(series_bars) < 20:
                return None, None
            s_ts = [float(b.get("timestamp") or b.get("time") or 0.0) for b in series_bars]
            s_cl = np.asarray([float(b["close"]) for b in series_bars], dtype=np.float64)
            s_e9 = _ema(s_cl, 9)
            s_e21 = _ema(s_cl, 21)
            scores = np.zeros(len(s_cl), dtype=np.float64)
            for j in range(len(s_cl)):
                denom = max(s_cl[j] * 0.005, 1e-6)
                scores[j] = max(-1.0, min(1.0, (s_e9[j] - s_e21[j]) / denom))
            return s_ts, scores

        idx_ts, idx_scores = _build_trend_lookup(index_bars)
        htf_ts, htf_scores = _build_trend_lookup(htf_bars)

        rows_out = np.zeros((n - start_idx, ML_FEATURE_DIM), dtype=np.float32)
        for out_r, i in enumerate(range(start_idx, n)):
            cur_c = float(c[i])
            cur_atr = max(float(atr14[i]), cur_c * 0.001, 1e-6)

            s20 = ((ema20[i] - ema20[i - 5]) / max(ema20[i - 5], 1e-6)) * 100.0
            s50 = ((ema50[i] - ema50[i - 5]) / max(ema50[i - 5], 1e-6)) * 100.0
            e200_align = (cur_c - ema200[i]) / max(cur_atr * 4.0, cur_c * 0.01)
            ribbon = (ema9[i] - ema21[i]) / max(cur_atr * 2.0, 1e-6)

            rsi_v = float(rsi14[i]) / 100.0
            rsi_sl = (float(rsi14[i]) - float(rsi14[i - 5])) / 50.0
            macd_d = float(macd_hist[i]) / max(cur_atr * 2.0, 1e-6)

            atr_win = atr14[max(0, i - 49): i + 1]
            atr_pct = float(np.mean(atr_win <= atr14[i]))
            avg_atr20 = float(np.mean(atr14[max(0, i - 19): i + 1]))
            vol_comp = (float(atr14[i]) / max(avg_atr20, 1e-6)) / 3.0

            c20 = c[i - 19: i + 1]
            h20 = h[i - 19: i + 1]
            l20 = lo[i - 19: i + 1]
            bb_mid = float(np.mean(c20))
            bb_std = float(np.std(c20))
            bb_u = bb_mid + 2.0 * bb_std
            bb_l = bb_mid - 2.0 * bb_std
            bb_span = max(bb_u - bb_l, 1e-6)
            bb_pos = (cur_c - bb_l) / bb_span * 2.0 - 1.0
            bb_w = (bb_span / max(bb_mid, 1e-6)) * 10.0

            v20 = v[i - 20: i]
            avg_v20 = float(np.mean(v20)) if len(v20) > 0 else 1.0
            vol_sp = (float(v[i]) / max(avg_v20, 1.0)) / 3.0

            obv_seg = obv[i - 9: i + 1]
            obv_rng = float(np.max(obv_seg) - np.min(obv_seg))
            obv_sl = ((float(obv_seg[-1]) - float(obv_seg[0])) / obv_rng) if obv_rng > 0 else 0.0

            rng_10 = np.maximum(h[i - 9: i + 1] - lo[i - 9: i + 1], 1e-9)
            bodies = np.abs(c[i - 9: i + 1] - o[i - 9: i + 1]) / rng_10
            body_r = float(np.mean(bodies))

            rng_3 = np.maximum(h[i - 2: i + 1] - lo[i - 2: i + 1], 1e-9)
            up_w = (h[i - 2: i + 1] - np.maximum(o[i - 2: i + 1], c[i - 2: i + 1])) / rng_3
            lo_w = (np.minimum(o[i - 2: i + 1], c[i - 2: i + 1]) - lo[i - 2: i + 1]) / rng_3
            wick_bal = float(np.mean(lo_w - up_w))

            r3 = (cur_c - float(c[i - 3])) / max(cur_atr * 2.0, 1e-6)
            r12 = (cur_c - float(c[i - 12])) / max(cur_atr * 4.0, 1e-6)
            hi20 = float(np.max(h20))
            lo20 = float(np.min(l20))
            r_pos20 = (cur_c - lo20) / max(hi20 - lo20, 1e-9)

            vwap_v = float(vwap_arr[i])
            if not has_ts:
                pv20 = np.sum(((h20 + l20 + c20) / 3.0) * np.maximum(v[i - 19: i + 1], 1.0))
                vv20 = np.sum(np.maximum(v[i - 19: i + 1], 1.0))
                vwap_v = float(pv20 / max(vv20, 1.0))
            vwap_d = (cur_c - vwap_v) / max(cur_atr * 2.0, 1e-6)

            pdh_v = float(pdh_arr[i])
            pdl_v = float(pdl_arr[i])
            orb_v = float(orb_pos_arr[i])
            ph_v = float(phase_arr[i])
            if i == n - 1 and intraday_context and intraday_context.get("available"):
                if intraday_context.get("vwap"):
                    vwap_d = (cur_c - float(intraday_context["vwap"])) / max(cur_atr * 2.0, 1e-6)
                if intraday_context.get("pdh"):
                    pdh_v = float(intraday_context["pdh"])
                if intraday_context.get("pdl"):
                    pdl_v = float(intraday_context["pdl"])
                if intraday_context.get("rvol"):
                    vol_sp = (float(intraday_context["rvol"])) / 3.0
                if intraday_context.get("orb_high") and intraday_context.get("orb_low"):
                    oh = float(intraday_context["orb_high"])
                    ol = float(intraday_context["orb_low"])
                    if oh > ol:
                        orb_v = 1.0 if cur_c > oh else (-1.0 if cur_c < ol else (cur_c - ol) / (oh - ol) * 2.0 - 1.0)
                if not has_ts and intraday_context.get("session_phase"):
                    ph_map = {"OPEN_DRIVE": 0.8, "MORNING_TREND": 0.5, "POWER_HOUR": 0.4, "MIDDAY_CHOP": -0.5, "NEAR_CLOSE": -0.8}
                    ph_v = ph_map.get(str(intraday_context["session_phase"]), 0.0)

            pdh_d = ((cur_c - pdh_v) / max(cur_atr * 3.0, 1e-6)) if pdh_v > 0 else 0.0
            pdl_d = ((cur_c - pdl_v) / max(cur_atr * 3.0, 1e-6)) if pdl_v > 0 else 0.0

            idx_sc = 0.0
            htf_sc = 0.0
            ts_bar = float(timestamps[i]) if has_ts else 0.0
            if idx_ts and idx_scores is not None and ts_bar > 0:
                pos = bisect_right(idx_ts, ts_bar) - 1
                if pos >= 0:
                    idx_sc = float(idx_scores[pos])
            elif i == n - 1 and intraday_context and isinstance(intraday_context.get("index_bias"), dict):
                b = str(intraday_context["index_bias"].get("bias") or "").upper()
                idx_sc = 0.8 if b == "BULLISH" else (-0.8 if b == "BEARISH" else 0.0)
            if htf_ts and htf_scores is not None and ts_bar > 0:
                pos = bisect_right(htf_ts, ts_bar) - 1
                if pos >= 0:
                    htf_sc = float(htf_scores[pos])
            cross_align = (idx_sc * 0.5 + htf_sc * 0.5) if (idx_sc != 0.0 and htf_sc != 0.0) else (idx_sc or htf_sc)

            vec = [
                max(-1.0, min(1.0, s20 / 5.0)),
                max(-1.0, min(1.0, s50 / 5.0)),
                max(-1.0, min(1.0, e200_align)),
                max(-1.0, min(1.0, ribbon)),
                max(0.0, min(1.0, rsi_v)),
                max(-1.0, min(1.0, rsi_sl)),
                max(-1.0, min(1.0, macd_d)),
                max(0.0, min(1.0, atr_pct)),
                max(-1.0, min(1.0, bb_pos)),
                max(0.0, min(1.0, bb_w)),
                max(0.0, min(1.0, vol_comp)),
                max(0.0, min(1.0, vol_sp)),
                max(-1.0, min(1.0, obv_sl)),
                max(0.0, min(1.0, body_r)),
                max(-1.0, min(1.0, wick_bal)),
                max(-1.0, min(1.0, r3)),
                max(-1.0, min(1.0, r12)),
                max(0.0, min(1.0, r_pos20)),
                max(-1.0, min(1.0, vwap_d)),
                max(-1.0, min(1.0, pdh_d)),
                max(-1.0, min(1.0, pdl_d)),
                max(-1.0, min(1.0, orb_v)),
                max(-1.0, min(1.0, ph_v)),
                max(-1.0, min(1.0, cross_align)),
            ]
            rows_out[out_r] = [0.0 if (math.isnan(x) or math.isinf(x)) else float(x) for x in vec]

        return rows_out
