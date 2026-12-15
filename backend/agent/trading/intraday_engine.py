"""
Pro Intraday Day-Trader Engine (5m Execution + Institutional Context).

Provides deterministic day-trading structure, session awareness, setup detection,
and active position management (partial profits, breakeven move, trailing stop,
and forced EOD square-off):
    - Session VWAP & ±1σ standard deviation bands
    - Previous Day High / Low / Close (PDH / PDL / PDC) & overnight gap %
    - 15-minute Opening Range Breakout levels (ORB High / Low)
    - Market-timezone Session Phase (Open Drive, Midday Chop, Power Hour, Near Close)
    - Relative Volume (RVOL) "In-Play" stock scoring
    - Broader Index Alignment (SPY for USA, NIFTY 50 for IND)
    - Active Trade Management (+1R breakeven, +1.25R 50% scale-out, EMA-9/ATR trail, EOD close)

No LLM. Zero external calls. Fully deterministic & backtestable.
"""

from __future__ import annotations

import logging
import math
import time
import uuid
from datetime import datetime, timezone, timedelta
from typing import Any, Dict, List, Optional, Tuple

try:
    from zoneinfo import ZoneInfo
except ImportError:
    ZoneInfo = None  # type: ignore

from agent.trading.indicators_engine import IndicatorsEngine

logger = logging.getLogger("IntradayEngine")


def _market_tz(market: str):
    is_ind = str(market or "USA").upper() == "IND"
    if ZoneInfo is not None:
        try:
            return ZoneInfo("Asia/Kolkata" if is_ind else "America/New_York")
        except Exception:
            pass
    return timezone(timedelta(hours=5, minutes=30) if is_ind else timedelta(hours=-5))


def _session_bounds_minutes(market: str) -> Tuple[int, int]:
    """Regular session (open_minute_of_day, close_minute_of_day) in local market time."""
    if str(market or "USA").upper() == "IND":
        return (9 * 60 + 15, 15 * 60 + 30)  # 09:15 – 15:30 IST
    return (9 * 60 + 30, 16 * 60)          # 09:30 – 16:00 ET


def _classify_session(local_dt: datetime, market: str) -> Tuple[str, int]:
    """Return `(session_phase, minutes_to_close)` in exchange local time."""
    open_min, close_min = _session_bounds_minutes(market)
    cur_min = local_dt.hour * 60 + local_dt.minute
    mins_from_open = cur_min - open_min
    mins_to_close = close_min - cur_min

    if local_dt.weekday() >= 5:
        return ("AFTER_HOURS", -1)
    if cur_min < open_min:
        return ("PREMARKET", mins_to_close)
    if mins_to_close <= 0:
        return ("AFTER_HOURS", 0)
    if mins_to_close <= 15:
        return ("NEAR_CLOSE", mins_to_close)
    if mins_from_open <= 45:
        return ("OPEN_DRIVE", mins_to_close)
    if mins_from_open <= 120:
        return ("MORNING_TREND", mins_to_close)
    if mins_to_close > 75:
        return ("MIDDAY_CHOP", mins_to_close)
    return ("POWER_HOUR", mins_to_close)


class IntradayDayTrader:
    """Institutional 5-minute day-trading level calculator, setup generator, and position manager."""

    def compute_intraday_levels(
        self,
        bars: List[Dict[str, Any]],
        market: str = "USA",
        now_ts: Optional[float] = None,
    ) -> Dict[str, Any]:
        """Compute VWAP, PDH/PDL/PDC, ORB levels, RVOL, gap %, and session phase from bars."""
        if not bars or len(bars) < 5:
            return {"available": False, "reason": "Insufficient bars for intraday levels"}

        tz = _market_tz(market)
        open_min, close_min = _session_bounds_minutes(market)

        enriched = []
        for b in bars:
            ts = float(b.get("timestamp", 0.0))
            dt_loc = datetime.fromtimestamp(ts, tz=tz)
            m_min = dt_loc.hour * 60 + dt_loc.minute
            is_regular = open_min <= m_min < close_min
            enriched.append((b, dt_loc.date(), m_min, is_regular))

        latest_date = enriched[-1][1]
        regular_today = [item for item in enriched if item[1] == latest_date and item[3]]
        session_bars = regular_today if regular_today else [item for item in enriched if item[1] == latest_date]
        if not session_bars:
            session_bars = enriched[-min(len(enriched), 26):]

        prior_dates = sorted({d for _, d, _, r in enriched if d < latest_date and r})
        if not prior_dates:
            prior_dates = sorted({d for _, d, _, _ in enriched if d < latest_date})

        pdh = pdl = pdc = 0.0
        if prior_dates:
            prev_day = prior_dates[-1]
            prev_bars = [b for b, d, _, r in enriched if d == prev_day and (r or not regular_today)]
            if not prev_bars:
                prev_bars = [b for b, d, _, _ in enriched if d == prev_day]
            if prev_bars:
                pdh = round(max(float(b["high"]) for b in prev_bars), 4)
                pdl = round(min(float(b["low"]) for b in prev_bars), 4)
                pdc = round(float(prev_bars[-1]["close"]), 4)

        # Cumulative session VWAP series aligned across all `bars` (resets at each local date)
        vwap_series: List[float] = []
        cur_date = None
        cum_pv = 0.0
        cum_v = 0.0
        session_tp_sq_dev: List[float] = []
        for b, d, _, is_reg in enriched:
            if d != cur_date:
                cur_date = d
                cum_pv = 0.0
                cum_v = 0.0
                if d == latest_date:
                    session_tp_sq_dev = []
            # Reset cumulative VWAP cleanly when regular session begins on latest date
            if d == latest_date and is_reg and not any(x[1] == latest_date and x[3] and float(x[0]["timestamp"]) < float(b["timestamp"]) for x in enriched):
                cum_pv = 0.0
                cum_v = 0.0
                session_tp_sq_dev = []

            tp = (float(b["high"]) + float(b["low"]) + float(b["close"])) / 3.0
            vol = max(float(b.get("volume", 0.0)), 1.0)
            cum_pv += tp * vol
            cum_v += vol
            v_val = cum_pv / max(cum_v, 1.0)
            vwap_series.append(round(v_val, 4))
            if d == latest_date:
                session_tp_sq_dev.append((tp - v_val) ** 2)

        vwap = vwap_series[-1] if vwap_series else float(bars[-1]["close"])
        vwap_std = math.sqrt(sum(session_tp_sq_dev) / max(1, len(session_tp_sq_dev))) if session_tp_sq_dev else 0.0

        # 15m Opening Range Breakout (first 15m of session bars)
        orb_window = [item[0] for item in session_bars if item[2] < open_min + 15]
        if not orb_window:
            orb_window = [item[0] for item in session_bars[:3]]
        orb_high = round(max(float(b["high"]) for b in orb_window), 4)
        orb_low = round(min(float(b["low"]) for b in orb_window), 4)

        last_close = float(bars[-1]["close"])
        session_open = float(session_bars[0][0]["open"])
        gap_pct = round(((session_open - pdc) / pdc) * 100.0, 3) if pdc > 0 else 0.0

        # Relative volume vs trailing 20 prior bars (normalize live still-forming bar when now_ts is None)
        hist_vols = [float(b.get("volume", 0.0)) for b in bars[-25:-1] if float(b.get("volume", 0.0)) > 0]
        avg_vol = (sum(hist_vols[-20:]) / len(hist_vols[-20:])) if hist_vols else 0.0
        cur_vol = float(bars[-1].get("volume", 0.0))
        effective_vol = cur_vol
        if now_ts is None and len(bars) >= 3 and avg_vol > 0:
            bar_dt = max(60.0, min(3600.0, float(bars[-1].get("timestamp", 0.0)) - float(bars[-2].get("timestamp", 0.0)) or 300.0))
            since_open = time.time() - float(bars[-1].get("timestamp", 0.0))
            if 0.0 <= since_open < bar_dt * 0.90:
                if since_open < 45.0 and float(bars[-2].get("volume", 0.0)) > 0:
                    effective_vol = float(bars[-2].get("volume", 0.0))
                else:
                    prorated = cur_vol * (bar_dt / max(since_open, 45.0))
                    effective_vol = min(max(cur_vol, prorated), avg_vol * 4.0)
        rvol = round(effective_vol / avg_vol, 2) if avg_vol > 0 else 1.0

        closes = [float(b["close"]) for b in bars]
        highs = [float(b["high"]) for b in bars]
        lows = [float(b["low"]) for b in bars]
        atr = IndicatorsEngine.calculate_atr(highs, lows, closes, 14) or (last_close * 0.005)
        vwap_dist_atr = round((last_close - vwap) / max(atr, 1e-6), 3)

        ema9 = IndicatorsEngine.calculate_ema(closes, 9) if len(closes) >= 9 else last_close
        ema20 = IndicatorsEngine.calculate_ema(closes, 20) if len(closes) >= 20 else ema9

        ref_dt = datetime.fromtimestamp(float(now_ts if now_ts is not None else bars[-1]["timestamp"]), tz=tz)
        session_phase, minutes_to_close = _classify_session(ref_dt, market)

        in_play = rvol >= 1.25 or abs(gap_pct) >= 0.8
        in_play_score = round(min(1.0, (min(rvol, 3.0) / 3.0) * 0.65 + (min(abs(gap_pct), 4.0) / 4.0) * 0.35), 3)

        return {
            "available": True,
            "market": str(market).upper(),
            "session_phase": session_phase,
            "minutes_to_close": minutes_to_close,
            "vwap": round(vwap, 4),
            "vwap_upper_1sd": round(vwap + vwap_std, 4),
            "vwap_lower_1sd": round(vwap - vwap_std, 4),
            "vwap_series": vwap_series[-min(len(vwap_series), 200):],
            "vwap_distance_atr": vwap_dist_atr,
            "pdh": pdh,
            "pdl": pdl,
            "pdc": pdc,
            "orb_high": orb_high,
            "orb_low": orb_low,
            "gap_pct": gap_pct,
            "rvol": rvol,
            "in_play": in_play,
            "in_play_score": in_play_score,
            "ema9": round(ema9, 4),
            "ema20": round(ema20, 4),
            "atr": round(atr, 4),
        }

    @staticmethod
    def assess_index_bias(index_bars: Optional[List[Dict[str, Any]]], market: str = "USA") -> Dict[str, Any]:
        """Determine broader market trend bias from benchmark index bars (SPY / NIFTY 50)."""
        if not index_bars or len(index_bars) < 20:
            return {"bias": "NEUTRAL", "score": 0.0, "available": False}
        closes = [float(b["close"]) for b in index_bars]
        ema9 = IndicatorsEngine.calculate_ema(closes, 9)
        ema20 = IndicatorsEngine.calculate_ema(closes, 20)
        last_close = closes[-1]
        roc = ((last_close - closes[-min(6, len(closes))]) / max(closes[-min(6, len(closes))], 1e-6)) * 100.0
        if last_close > ema9 > ema20 and roc >= 0.0:
            return {"bias": "BULLISH", "score": min(1.0, 0.55 + abs(roc)), "available": True}
        if last_close < ema9 < ema20 and roc <= 0.0:
            return {"bias": "BEARISH", "score": -min(1.0, 0.55 + abs(roc)), "available": True}
        return {"bias": "NEUTRAL", "score": 0.0, "available": True}

    def generate_daytrade_setup(
        self,
        symbol: str,
        bars: List[Dict[str, Any]],
        regime: str = "TRENDING_UP",
        market: str = "USA",
        index_bars: Optional[List[Dict[str, Any]]] = None,
        chart_vision: Optional[Dict[str, Any]] = None,
        now_ts: Optional[float] = None,
    ) -> Optional[Dict[str, Any]]:
        """
        Evaluate institutional intraday setups (VWAP Pullback, ORB Breakout, PDH/PDL Reclaim)
        and return a sized signal dict ready for Confluence + OMS when an edge triggers.
        """
        is_crypto = "/" in symbol
        levels = self.compute_intraday_levels(bars, market=market, now_ts=now_ts)
        if not levels.get("available"):
            return None

        phase = levels["session_phase"]
        if not is_crypto and phase in ("NEAR_CLOSE", "AFTER_HOURS", "PREMARKET"):
            return None

        closes = [float(b["close"]) for b in bars]
        highs = [float(b["high"]) for b in bars]
        lows = [float(b["low"]) for b in bars]
        entry = closes[-1]
        prev_close = closes[-2] if len(closes) >= 2 else entry
        atr = max(levels["atr"], entry * 0.002)
        vwap = levels["vwap"]
        ema9 = levels["ema9"]
        ema20 = levels["ema20"]
        orb_high = levels["orb_high"]
        orb_low = levels["orb_low"]
        pdh = levels["pdh"]
        pdl = levels["pdl"]
        rvol = levels["rvol"]

        idx_info = self.assess_index_bias(index_bars, market=market)
        idx_bias = idx_info["bias"]

        cv_sups = list((chart_vision or {}).get("support_prices") or [])
        cv_ress = list((chart_vision or {}).get("resistance_prices") or [])

        setup_name = ""
        direction = ""
        stop_price = 0.0
        target_price = 0.0
        base_conf = 0.62

        # 1. VWAP Pullback Reclaim (high-probability trend continuation at dynamic mean/floor)
        near_vwap_floor = abs(lows[-1] - vwap) <= 0.55 * atr or (len(lows) >= 2 and abs(lows[-2] - vwap) <= 0.55 * atr)
        if ema9 > ema20 and entry > vwap and near_vwap_floor and entry > prev_close and idx_bias != "BEARISH":
            direction = "LONG"
            setup_name = "intraday_vwap_pullback"
            swing_low = min(lows[-3:])
            stop_price = round(min(swing_low, vwap) - 0.55 * atr, 4)
            risk = max(entry - stop_price, 0.8 * atr)
            # Aim for 2.2R or stop safely inside overhead Rekha resistance if close
            raw_target = entry + 2.2 * risk
            overhead_res = min([r for r in cv_ress + ([pdh] if pdh > entry else []) if r > entry], default=raw_target)
            target_price = round(raw_target if (overhead_res - entry) >= 1.6 * risk else max(raw_target, overhead_res), 4)
            base_conf = 0.72 + (0.06 if rvol >= 1.3 else 0.0) + (0.04 if idx_bias == "BULLISH" else 0.0)

        elif ema9 < ema20 and entry < vwap and (abs(highs[-1] - vwap) <= 0.55 * atr) and entry < prev_close and idx_bias != "BULLISH":
            direction = "SHORT"
            setup_name = "intraday_vwap_pullback"
            swing_high = max(highs[-3:])
            stop_price = round(max(swing_high, vwap) + 0.55 * atr, 4)
            risk = max(stop_price - entry, 0.8 * atr)
            raw_target = entry - 2.2 * risk
            target_price = round(raw_target, 4)
            base_conf = 0.72 + (0.06 if rvol >= 1.3 else 0.0) + (0.04 if idx_bias == "BEARISH" else 0.0)

        # 2. Opening Range Breakout with Relative Volume Confirmation
        elif orb_high > 0 and prev_close <= orb_high < entry and entry > vwap and ema9 >= ema20 and rvol >= 1.25 and idx_bias != "BEARISH":
            direction = "LONG"
            setup_name = "intraday_orb_breakout"
            stop_price = round(max(orb_high - 0.9 * atr, min(lows[-3:]) - 0.35 * atr), 4)
            risk = max(entry - stop_price, 0.8 * atr)
            target_price = round(entry + 2.1 * risk, 4)
            base_conf = 0.70 + (0.07 if rvol >= 1.6 else 0.0) + (0.04 if idx_bias == "BULLISH" else 0.0)

        elif orb_low > 0 and prev_close >= orb_low > entry and entry < vwap and ema9 <= ema20 and rvol >= 1.25 and idx_bias != "BULLISH":
            direction = "SHORT"
            setup_name = "intraday_orb_breakout"
            stop_price = round(min(orb_low + 0.9 * atr, max(highs[-3:]) + 0.35 * atr), 4)
            risk = max(stop_price - entry, 0.8 * atr)
            target_price = round(entry - 2.1 * risk, 4)
            base_conf = 0.70 + (0.07 if rvol >= 1.6 else 0.0) + (0.04 if idx_bias == "BEARISH" else 0.0)

        # 3. Structural Floor Reclaim / PDL Bounce backed by Rekha Sup
        elif pdl > 0 and lows[-1] <= pdl + 0.35 * atr and entry > pdl and entry > prev_close and idx_bias != "BEARISH":
            direction = "LONG"
            setup_name = "intraday_floor_reclaim"
            stop_price = round(min(lows[-2:]) - 0.45 * atr, 4)
            risk = max(entry - stop_price, 0.8 * atr)
            target_price = round(max(vwap, entry + 2.0 * risk), 4)
            base_conf = 0.68 + (0.06 if cv_sups else 0.0)

        if not direction:
            return None

        # Tighten confidence slightly during midday chop so only A+ confluence passes
        if phase == "MIDDAY_CHOP":
            base_conf = max(0.55, base_conf - 0.08)

        return {
            "signal_id": str(uuid.uuid4()),
            "symbol": symbol,
            "asset": symbol,
            "direction": direction,
            "strategy_name": setup_name,
            "strategy": setup_name,
            "book_type": "intraday",
            "timeframe": "5m",
            "regime": regime,
            "entry_price": round(entry, 4),
            "stop_price": stop_price,
            "target_price": target_price,
            "confidence": round(min(0.95, base_conf), 4),
            "intraday_context": {**levels, "index_bias": idx_bias},
            "indicators": {"atr": round(atr, 4), "vwap": vwap, "rvol": rvol},
        }

    def evaluate_position_management(
        self,
        position: Dict[str, Any],
        bars: List[Dict[str, Any]],
        market: str = "USA",
        now_ts: Optional[float] = None,
    ) -> Dict[str, Any]:
        """
        Inspect an open intraday position and return lifecycle action:
        HOLD | MOVE_BREAKEVEN | PARTIAL_PROFIT_AND_BREAKEVEN | TRAIL_STOP | CLOSE_STOP | CLOSE_TARGET | CLOSE_EOD.
        """
        if not bars:
            return {"action": "HOLD", "reason": "No bars"}

        symbol = str(position.get("symbol", ""))
        side = str(position.get("side", "LONG")).upper()
        entry = float(position.get("avg_entry_price", 0.0))
        qty = float(position.get("quantity", 0.0))
        cur_price = float(bars[-1]["close"])
        stop_price = float(position.get("stop_price", 0.0))
        initial_stop = float(position.get("initial_stop", 0.0)) or stop_price
        target_price = float(position.get("target_price", 0.0))
        partial_taken = bool(position.get("partial_taken", 0))
        book_type = str(position.get("book_type", "intraday")).lower()

        if entry <= 0 or qty <= 0:
            return {"action": "HOLD", "reason": "Invalid entry/qty"}

        closes = [float(b["close"]) for b in bars]
        highs = [float(b["high"]) for b in bars]
        lows = [float(b["low"]) for b in bars]
        atr = IndicatorsEngine.calculate_atr(highs, lows, closes, 14) or (entry * 0.005)
        ema9 = IndicatorsEngine.calculate_ema(closes, 9) if len(closes) >= 9 else cur_price

        is_long = side == "LONG"
        risk = abs(entry - initial_stop) if initial_stop > 0 else max(atr * 1.2, entry * 0.004)
        pnl_per_unit = (cur_price - entry) if is_long else (entry - cur_price)
        current_r = pnl_per_unit / max(risk, 1e-6)

        # 1. Forced End-of-Day Square-Off for intraday equities
        is_crypto = "/" in symbol
        if book_type == "intraday" and not is_crypto:
            tz = _market_tz(market)
            ref_dt = datetime.fromtimestamp(float(now_ts if now_ts is not None else bars[-1]["timestamp"]), tz=tz)
            phase, mins_to_close = _classify_session(ref_dt, market)
            if phase == "NEAR_CLOSE" or (mins_to_close >= 0 and mins_to_close <= 12):
                return {
                    "action": "CLOSE_EOD",
                    "reason": f"EOD square-off ({mins_to_close}m to market close)",
                    "exit_price": cur_price,
                    "current_r": round(current_r, 3),
                }

        # 2. Hard Stop / Target hits
        if stop_price > 0:
            if (is_long and cur_price <= stop_price) or ((not is_long) and cur_price >= stop_price):
                return {
                    "action": "CLOSE_STOP",
                    "reason": f"Stop loss hit ({cur_price:.2f} vs {stop_price:.2f})",
                    "exit_price": cur_price,
                    "current_r": round(current_r, 3),
                }

        if target_price > 0:
            if (is_long and cur_price >= target_price) or ((not is_long) and cur_price <= target_price):
                return {
                    "action": "CLOSE_TARGET",
                    "reason": f"Target reached ({cur_price:.2f} vs {target_price:.2f})",
                    "exit_price": cur_price,
                    "current_r": round(current_r, 3),
                }

        # 3. Take 50% partial profit at +1.25R and move stop to breakeven
        be_buffer = entry * 0.0004
        breakeven_stop = round(entry + be_buffer if is_long else entry - be_buffer, 4)

        if not partial_taken and current_r >= 1.25 and qty >= 2:
            return {
                "action": "PARTIAL_PROFIT_AND_BREAKEVEN",
                "close_fraction": 0.5,
                "new_stop": breakeven_stop,
                "reason": f"+{current_r:.2f}R reached — scale out 50% & move stop to breakeven",
                "exit_price": cur_price,
                "current_r": round(current_r, 3),
            }

        # 4. Move stop to breakeven at >= +1.0R
        if current_r >= 1.0:
            needs_be = (stop_price == 0) or (is_long and stop_price < breakeven_stop) or ((not is_long) and stop_price > breakeven_stop)
            if current_r < 1.5 and needs_be:
                return {
                    "action": "MOVE_BREAKEVEN",
                    "new_stop": breakeven_stop,
                    "reason": f"+{current_r:.2f}R reached — stop moved to breakeven",
                    "current_r": round(current_r, 3),
                }

        # 5. Trail runner behind EMA-9 / 0.8*ATR once >= +1.5R
        if current_r >= 1.5:
            trail_candidate = round(min(ema9 - 0.4 * atr, cur_price - 0.85 * atr), 4) if is_long else round(max(ema9 + 0.4 * atr, cur_price + 0.85 * atr), 4)
            floor_stop = max(breakeven_stop, trail_candidate) if is_long else min(breakeven_stop, trail_candidate)
            improves = (stop_price == 0) or (is_long and floor_stop > stop_price) or ((not is_long) and floor_stop < stop_price)
            if improves:
                return {
                    "action": "TRAIL_STOP",
                    "new_stop": floor_stop,
                    "reason": f"Trailing runner at +{current_r:.2f}R (stop -> {floor_stop:.2f})",
                    "current_r": round(current_r, 3),
                }

        return {"action": "HOLD", "reason": f"Holding ({current_r:+.2f}R)", "current_r": round(current_r, 3)}
