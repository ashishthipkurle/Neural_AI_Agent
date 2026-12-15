"""
Forecast Calibration Engine — Live Out-of-Sample Brier-Score Tracker &
Adaptive Factor Weighting (inspired by Orallexa calibration gates).

Persists live forecast snapshots (`symbol`, `timeframe`, `bar_time`, probabilities,
component convictions, and bracket targets) in SQLite and automatically grades
each observation once `lookforward` subsequent candles arrive.

Computes:
    - Continuous Brier Score: mean((p_pred - outcome_win)^2)  [0.0 = perfect, 0.25 = coin-flip]
    - Brier Skill Score: 1.0 - brier_score / 0.25
    - Per-component Brier & accuracy (confluence, ml_model, chart_vision, ta_conviction)
    - Bounded ReinforcementWeighting softmax adaptation once >= MIN_GRADED_FOR_ADAPTATION
    - Hard calibration gate (`calibration_gate_passed`) when live drift exceeds threshold

No LLM. Zero lookahead.
"""

from __future__ import annotations

import logging
import threading
from bisect import bisect_right
from typing import Any, Dict, List, Optional, Sequence

from agent.trading.reinforcement_weighting import ReinforcementWeighting


DEFAULT_INTEL_WEIGHTS: Dict[str, float] = {
    "confluence": 0.25,
    "technical": 0.20,
    "ta_conviction": 0.20,
    "ml_model": 0.12,
    "chart_vision": 0.15,
    "historical": 0.08,
}


class ForecastCalibrationEngine:
    """Tracks live forecast calibration, empirical hit rate, and adaptive weights."""

    MIN_GRADED_FOR_ADAPTATION = 10
    BRIER_DRIFT_CEILING = 0.285

    def __init__(self, database=None) -> None:
        self.logger = logging.getLogger("ForecastCalibrationEngine")
        self.database = database
        self._lock = threading.Lock()
        self._seeded_keys: set[tuple[str, str]] = set()
        self._rw = ReinforcementWeighting(
            strategies=list(DEFAULT_INTEL_WEIGHTS.keys()),
            decay_factor=0.92,
        )

    def record_prediction(
        self,
        symbol: str,
        timeframe: str,
        bar_time: int,
        entry_price: float,
        stop_price: float = 0.0,
        target_price: float = 0.0,
        ml_prediction: Optional[Dict[str, Any]] = None,
        confluence: Optional[Dict[str, Any]] = None,
        chart_vision: Optional[Dict[str, Any]] = None,
        ta_conviction: Optional[float] = None,
        lookforward: int = 10,
    ) -> None:
        """Record a non-intrusive forecast snapshot for future grading."""
        if not self.database or entry_price <= 0 or bar_time <= 0:
            return

        ml = ml_prediction or {}
        rp = ml.get("raw_probabilities") or {}
        p_buy = float(rp.get("BUY", 0.33))
        p_hold = float(rp.get("HOLD", 0.34))
        p_sell = float(rp.get("SELL", 0.33))

        conf_d = confluence or {}
        conf_action = str(conf_d.get("recommended_action") or "HOLD").upper()
        conf_cand = str(conf_d.get("candidate_direction") or "").upper()
        ml_dir = str(ml.get("direction") or "").upper()

        if conf_action in ("BUY", "SELL"):
            lean_side = conf_action
            pred_action = conf_action
        elif ml.get("action") in ("BUY", "SELL") and not ml.get("abstained"):
            lean_side = str(ml["action"]).upper()
            pred_action = lean_side
        elif conf_cand in ("LONG", "SHORT"):
            lean_side = "BUY" if conf_cand == "LONG" else "SELL"
            pred_action = "HOLD"
        elif ml_dir in ("UP", "DOWN"):
            lean_side = "BUY" if ml_dir == "UP" else "SELL"
            pred_action = "HOLD"
        else:
            lean_side = "BUY" if p_buy >= p_sell else "SELL"
            pred_action = "HOLD"

        conf_score = float(conf_d.get("confluence_score", 0.5))
        cv = chart_vision or {}
        cv_sig = str(cv.get("raw_dominant_signal") or cv.get("dominant_signal") or "HOLD").upper()
        cv_conf = float(cv.get("raw_confidence") or cv.get("confidence") or 0.5)
        cv_aligned_prob = cv_conf if cv_sig == lean_side else (1.0 - cv_conf if cv_sig in ("BUY", "SELL") else 0.5)

        ml_prob = max(p_buy, p_sell) if ml else 0.5
        if ml and ml_dir in ("UP", "DOWN"):
            ml_side = "BUY" if ml_dir == "UP" else "SELL"
            ml_prob = (p_buy if lean_side == "BUY" else p_sell) if (p_buy + p_sell) > 0 else 0.5
            if lean_side == ml_side:
                ml_prob = max(0.5, min(0.95, ml_prob + 0.10))

        ta_val = float(ta_conviction) if ta_conviction is not None else 0.5
        if lean_side == "SELL" and ta_conviction is not None:
            ta_val = 1.0 - ta_val

        with self._lock:
            try:
                self.database.record_forecast_observation(
                    {
                        "symbol": symbol,
                        "timeframe": timeframe,
                        "bar_time": int(bar_time),
                        "predicted_action": pred_action,
                        "lean_side": lean_side,
                        "p_buy": round(p_buy, 4),
                        "p_hold": round(p_hold, 4),
                        "p_sell": round(p_sell, 4),
                        "confluence_score": round(max(0.0, min(1.0, conf_score)), 4),
                        "vision_score": round(max(0.0, min(1.0, cv_aligned_prob)), 4),
                        "ta_score": round(max(0.0, min(1.0, ta_val)), 4),
                        "ml_score": round(max(0.0, min(1.0, ml_prob)), 4),
                        "entry_price": float(entry_price),
                        "stop_price": float(stop_price),
                        "target_price": float(target_price),
                        "lookforward": max(3, int(lookforward)),
                    }
                )
            except Exception as exc:
                self.logger.debug(f"Forecast observation write skipped: {exc}")

    def grade_against_bars(
        self, symbol: str, timeframe: str, bars: Sequence[Dict[str, Any]]
    ) -> int:
        """
        Causally grade pending forecast rows against subsequent closed candles.
        Returns number of newly graded observations.
        """
        if not self.database or not bars or len(bars) < 5:
            return 0

        pending = self.database.get_pending_forecasts(symbol, timeframe, limit=120)
        if not pending:
            return 0

        timestamps = [int(b.get("timestamp", b.get("time", 0))) for b in bars]
        graded_count = 0

        for obs in pending:
            t0 = int(obs["bar_time"])
            idx = bisect_right(timestamps, t0) - 1
            if idx < 0 or idx >= len(bars) - 1:
                continue

            lookforward = max(3, int(obs.get("lookforward") or 10))
            future = bars[idx + 1 : idx + 1 + lookforward]
            if not future:
                continue

            entry = float(obs["entry_price"])
            stop = float(obs.get("stop_price") or 0.0)
            target = float(obs.get("target_price") or 0.0)
            side = str(obs.get("lean_side") or "BUY").upper()
            has_valid_bracket = (
                entry > 0
                and stop > 0
                and target > 0
                and ((side == "BUY" and stop < entry < target) or (side == "SELL" and target < entry < stop))
            )

            outcome_win: Optional[int] = None
            outcome_src = ""

            if has_valid_bracket:
                for fb in future:
                    hi = float(fb["high"])
                    lo = float(fb["low"])
                    if side == "BUY":
                        if lo <= stop:
                            outcome_win, outcome_src = 0, "SL_HIT"
                            break
                        if hi >= target:
                            outcome_win, outcome_src = 1, "TP_HIT"
                            break
                    else:
                        if hi >= stop:
                            outcome_win, outcome_src = 0, "SL_HIT"
                            break
                        if lo <= target:
                            outcome_win, outcome_src = 1, "TP_HIT"
                            break

            # If horizon completed without hitting SL/TP, grade by directional finish
            if outcome_win is None and len(future) >= lookforward:
                end_close = float(future[-1]["close"])
                won = (end_close > entry) if side == "BUY" else (end_close < entry)
                outcome_win = 1 if won else 0
                outcome_src = "HORIZON_WIN" if won else "HORIZON_LOSS"

            if outcome_win is not None:
                self.database.mark_forecast_graded(int(obs["id"]), outcome_win, outcome_src)
                graded_count += 1

        return graded_count

    def _effective_prob(self, obs: Dict[str, Any]) -> float:
        """Compute directional win probability predicted for the chosen `lean_side`."""
        side = str(obs.get("lean_side") or "BUY").upper()
        p_buy = float(obs.get("p_buy", 0.33))
        p_sell = float(obs.get("p_sell", 0.33))
        denom = p_buy + p_sell
        if denom > 1e-6:
            ml_dir_prob = (p_buy if side == "BUY" else p_sell) / denom
        else:
            ml_dir_prob = 0.5
        conf_s = float(obs.get("confluence_score", 0.5))
        return max(0.05, min(0.95, 0.55 * conf_s + 0.45 * ml_dir_prob))

    def get_summary(
        self, symbol: Optional[str] = None, timeframe: Optional[str] = None, limit: int = 250
    ) -> Dict[str, Any]:
        """Compute rolling Brier score, hit rate, adaptive weights, and safety gate status."""
        if not self.database:
            return {
                "available": False,
                "total_recorded": 0,
                "graded_count": 0,
                "pending_count": 0,
                "brier_score": None,
                "brier_skill_score": None,
                "empirical_win_rate": None,
                "calibration_gate_passed": True,
                "status": "NO_DATABASE",
                "source_brier": {},
                "adaptive_weights": dict(DEFAULT_INTEL_WEIGHTS),
            }

        counts = self.database.count_forecasts(symbol=symbol, timeframe=timeframe)
        graded = self.database.get_graded_forecasts(symbol=symbol, timeframe=timeframe, limit=limit)
        if not graded and symbol:
            # Fall back to global graded observations across symbols if this symbol is newly viewed
            graded = self.database.get_graded_forecasts(symbol=None, timeframe=None, limit=limit)

        n = len(graded)
        if n == 0:
            return {
                "available": True,
                "symbol": symbol.upper() if symbol else "ALL",
                "total_recorded": counts["total"],
                "graded_count": 0,
                "pending_count": counts["pending"],
                "brier_score": None,
                "brier_skill_score": None,
                "empirical_win_rate": None,
                "active_trade_win_rate": None,
                "calibration_gate_passed": True,
                "status": "WARMING_UP",
                "source_brier": {},
                "adaptive_weights": dict(DEFAULT_INTEL_WEIGHTS),
            }

        brier_sum = 0.0
        wins = 0
        active_wins = 0
        active_total = 0
        src_errs: Dict[str, float] = {"confluence": 0.0, "ml_model": 0.0, "chart_vision": 0.0, "ta_conviction": 0.0}

        for row in graded:
            y = float(int(row.get("outcome_win") or 0))
            p_eff = self._effective_prob(row)
            brier_sum += (p_eff - y) ** 2
            wins += int(y)
            if str(row.get("predicted_action") or "HOLD") in ("BUY", "SELL"):
                active_total += 1
                active_wins += int(y)

            src_errs["confluence"] += (float(row.get("confluence_score", 0.5)) - y) ** 2
            src_errs["ml_model"] += (float(row.get("ml_score", 0.5)) - y) ** 2
            src_errs["chart_vision"] += (float(row.get("vision_score", 0.5)) - y) ** 2
            src_errs["ta_conviction"] += (float(row.get("ta_score", 0.5)) - y) ** 2

        brier = brier_sum / n
        skill = 1.0 - (brier / 0.25)
        win_rate = wins / n
        source_brier = {k: round(v / n, 4) for k, v in src_errs.items()}

        adaptive_weights = dict(DEFAULT_INTEL_WEIGHTS)
        if n >= self.MIN_GRADED_FOR_ADAPTATION:
            # Convert Brier skill (lower Brier = higher reward) into gentle Softmax re-weighting
            rewards = {k: (0.25 - source_brier[k]) * 4.0 for k in source_brier}
            rewards["technical"] = rewards["confluence"] * 0.8
            rewards["historical"] = (win_rate - 0.5) * 1.5
            rw_weights = self._rw.update_weights(rewards)
            for k, base_w in DEFAULT_INTEL_WEIGHTS.items():
                blended = 0.65 * base_w + 0.35 * rw_weights.get(k, base_w)
                adaptive_weights[k] = round(max(0.06, min(0.36, blended)), 4)
            w_sum = sum(adaptive_weights.values()) or 1.0
            adaptive_weights = {k: round(v / w_sum, 4) for k, v in adaptive_weights.items()}

        gate_ok = n < self.MIN_GRADED_FOR_ADAPTATION or brier <= self.BRIER_DRIFT_CEILING
        status = "WARMING_UP" if n < self.MIN_GRADED_FOR_ADAPTATION else ("CALIBRATED" if gate_ok else "DRIFT_ALERT")

        return {
            "available": True,
            "symbol": symbol.upper() if symbol else "ALL",
            "total_recorded": counts["total"],
            "graded_count": n,
            "pending_count": counts["pending"],
            "brier_score": round(brier, 4),
            "brier_skill_score": round(skill, 4),
            "empirical_win_rate": round(win_rate, 4),
            "active_trade_win_rate": round(active_wins / active_total, 4) if active_total > 0 else None,
            "active_trades_graded": active_total,
            "calibration_gate_passed": gate_ok,
            "status": status,
            "source_brier": source_brier,
            "adaptive_weights": adaptive_weights,
        }

    def warmup_from_history(
        self,
        symbol: str,
        timeframe: str,
        bars: Sequence[Dict[str, Any]],
        intraday_trader: Any = None,
        lookforward: int = 10,
        max_checkpoints: int = 16,
    ) -> int:
        """
        Causally seed forecast_calibration from historical closed bars when graded_count < 10.
        Strictly uses only bars[:idx+1] at each checkpoint, then grades against subsequent bars.
        """
        if not self.database or not bars or len(bars) < (60 + lookforward):
            return 0
        sym_u = str(symbol or "").upper()
        tf_l = str(timeframe or "15m").lower()
        key = (sym_u, tf_l)
        counts = self.database.count_forecasts(symbol=sym_u, timeframe=tf_l)
        if counts["graded"] >= self.MIN_GRADED_FOR_ADAPTATION:
            self._seeded_keys.add(key)
            return 0
        if key in self._seeded_keys and counts["graded"] > 0:
            return 0
        self._seeded_keys.add(key)

        from agent.trading.confluence_engine import evaluate_trade_confluence

        ordered = sorted(bars, key=lambda b: int(b.get("timestamp", b.get("time", 0))))
        max_idx = len(ordered) - lookforward - 1
        start_idx = max(45, max_idx - max_checkpoints * 5)
        indices = list(range(start_idx, max_idx + 1, 5))[-max_checkpoints:]

        for idx in indices:
            win = ordered[: idx + 1]
            cur = win[-1]
            bar_t = int(cur.get("timestamp", cur.get("time", 0)))
            if bar_t <= 0:
                continue
            ohlcv = {
                "opens": [float(b.get("open", b["close"])) for b in win],
                "highs": [float(b["high"]) for b in win],
                "lows": [float(b["low"]) for b in win],
                "closes": [float(b["close"]) for b in win],
                "volumes": [float(b.get("volume", 0.0)) for b in win],
            }
            intra_ctx = None
            if intraday_trader is not None and tf_l in ("1m", "5m", "15m", "30m"):
                try:
                    intra_ctx = intraday_trader.compute_intraday_levels(win)
                except Exception:
                    intra_ctx = None
            conf = evaluate_trade_confluence(ohlcv, intraday_context=intra_ctx)
            if not conf or not conf.get("available"):
                continue
            c_score = float(conf.get("confluence_score") or 0.5)
            cand_dir = str(conf.get("candidate_direction") or "LONG").upper()
            p_dir = max(0.36, min(0.76, c_score))
            p_opp = max(0.08, (1.0 - p_dir) * 0.45)
            p_hold = max(0.08, 1.0 - p_dir - p_opp)
            raw_probs = (
                {"BUY": p_dir, "HOLD": p_hold, "SELL": p_opp}
                if cand_dir == "LONG"
                else {"BUY": p_opp, "HOLD": p_hold, "SELL": p_dir}
            )
            self.record_prediction(
                symbol=sym_u,
                timeframe=tf_l,
                bar_time=bar_t,
                entry_price=float(conf.get("entry_price") or cur["close"]),
                stop_price=float(conf.get("stop_price") or 0.0),
                target_price=float(conf.get("target_price") or 0.0),
                ml_prediction={"direction": "UP" if cand_dir == "LONG" else "DOWN", "action": conf.get("recommended_action"), "raw_probabilities": raw_probs},
                confluence=conf,
                lookforward=lookforward,
            )

        return self.grade_against_bars(sym_u, tf_l, ordered)
