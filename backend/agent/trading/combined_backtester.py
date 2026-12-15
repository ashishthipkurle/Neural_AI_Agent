"""
Combined A+ Pipeline Walk-Forward Backtester.

Evaluates the COMPLETE Kubera multi-factor decision pipeline chronologically
without future data leakage, comparing:
    1. Baseline ML signal alone (V2/V3 ONNX or adaptive triple-barrier)
    2. Full Combined A+ Pipeline (ML + VWAP/PDH/PDL/ORB + Session Gate +
       Index/HTF Alignment + Trend/Momentum/Volume/S-R Confluence A+ Gate)

Reuses `BacktestEngine`, `IndicatorsEngine`, `IntradayDayTrader`, `RegimeSwitcher`,
`FeatureEngine`, and `evaluate_trade_confluence` directly.
"""

from __future__ import annotations

import logging
from bisect import bisect_right
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from agent.trading.backtest_engine import BacktestEngine
from agent.trading.confluence_engine import evaluate_trade_confluence, grade_meets_minimum
from agent.trading.feature_engine import (
    ML_FEATURE_DIM,
    FeatureEngine,
    build_meta_feature_matrix,
    score_meta_filter,
)
from agent.trading.intraday_engine import IntradayDayTrader
from agent.trading.ml_predictor import MLPredictor, _softmax
from agent.trading.regime_switcher import RegimeSwitcher

logger = logging.getLogger("CombinedBacktester")


def _extract_timestamps(bars: Sequence[Dict[str, Any]]) -> List[int]:
    out: List[int] = []
    for idx, b in enumerate(bars):
        raw = b.get("timestamp", b.get("time", 0))
        try:
            t = int(float(raw))
            if t > 1_000_000_000_000:
                t //= 1000
        except (TypeError, ValueError):
            t = 0
        out.append(t if t > 0 else idx * 300)
    return out


def _estimate_atr_causal(highs: Sequence[float], lows: Sequence[float], closes: Sequence[float], idx: int, period: int = 14) -> float:
    start = max(1, idx - period + 1)
    if start > idx:
        return abs(float(highs[idx]) - float(lows[idx]))
    trs: List[float] = []
    for k in range(start, idx + 1):
        h = float(highs[k])
        l = float(lows[k])
        pc = float(closes[k - 1])
        trs.append(max(h - l, abs(h - pc), abs(l - pc)))
    return max(sum(trs) / len(trs), float(closes[idx]) * 0.0015)


def _close_simulated_trade(
    trade: Dict[str, Any],
    exit_price: float,
    exit_idx: int,
    reason: str,
    slippage_bps: float,
    risk_per_trade_pct: float,
) -> Dict[str, Any]:
    slip = slippage_bps / 10_000.0
    direction = trade["direction"]
    entry = float(trade["entry_price"])
    stop = float(trade["stop_price"])
    risk_unit = abs(entry - stop)
    if risk_unit <= 1e-8:
        risk_unit = max(entry * 0.003, 1e-6)

    if direction == "LONG":
        adj_exit = exit_price * (1.0 - slip)
        r_mult = (adj_exit - entry) / risk_unit
    else:
        adj_exit = exit_price * (1.0 + slip)
        r_mult = (entry - adj_exit) / risk_unit

    pnl_pct = max(-0.08, min(0.15, r_mult * risk_per_trade_pct))
    return {
        "entry_idx": int(trade["entry_idx"]),
        "exit_idx": int(exit_idx),
        "direction": direction,
        "entry_price": round(entry, 4),
        "exit_price": round(adj_exit, 4),
        "stop_price": round(stop, 4),
        "target_price": round(float(trade["target_price"]), 4),
        "r_achieved": round(float(r_mult), 4),
        "pnl_pct": round(float(pnl_pct), 6),
        "regime": trade.get("regime", "UNKNOWN"),
        "setup_grade": trade.get("setup_grade", "C"),
        "setup_name": trade.get("setup_name", "ml_signal"),
        "reason": reason,
    }


def _check_trade_exit(
    trade: Dict[str, Any],
    high_i: float,
    low_i: float,
    close_i: float,
    idx: int,
    max_hold_bars: int,
    slippage_bps: float,
    risk_per_trade_pct: float,
) -> Optional[Dict[str, Any]]:
    """Conservative intra-bar stop-before-target check."""
    stop = float(trade["stop_price"])
    target = float(trade["target_price"])
    if trade["direction"] == "LONG":
        if low_i <= stop:
            return _close_simulated_trade(trade, stop, idx, "STOP", slippage_bps, risk_per_trade_pct)
        if high_i >= target:
            return _close_simulated_trade(trade, target, idx, "TARGET", slippage_bps, risk_per_trade_pct)
    else:
        if high_i >= stop:
            return _close_simulated_trade(trade, stop, idx, "STOP", slippage_bps, risk_per_trade_pct)
        if low_i <= target:
            return _close_simulated_trade(trade, target, idx, "TARGET", slippage_bps, risk_per_trade_pct)

    if idx - int(trade["entry_idx"]) >= max_hold_bars:
        return _close_simulated_trade(trade, close_i, idx, "HORIZON", slippage_bps, risk_per_trade_pct)
    return None


def _summarize_trades(trades: List[Dict[str, Any]], initial_capital: float) -> Dict[str, Any]:
    bt = BacktestEngine()
    res = bt.run_backtest(trades, initial_capital=initial_capital)
    wf = bt.walk_forward(trades, num_folds=4) if len(trades) >= 12 else {"consistency": None, "folds": 0}
    metrics = res.get("metrics", {})
    r_vals = [float(t.get("r_achieved", 0.0)) for t in trades]
    wins = sum(1 for r in r_vals if r > 0)
    n = len(trades)
    return {
        "trades": n,
        "wins": wins,
        "win_rate": round(wins / n, 4) if n > 0 else 0.0,
        "avg_r": round(sum(r_vals) / n, 4) if n > 0 else 0.0,
        "profit_factor": round(float(metrics.get("profit_factor", 0.0)), 3),
        "total_return_pct": round(float(metrics.get("total_return_pct", 0.0)), 2),
        "sharpe_ratio": round(float(metrics.get("sharpe_ratio", 0.0)), 3),
        "max_drawdown_pct": round(float(metrics.get("max_drawdown_pct", 0.0)), 2),
        "walk_forward_consistency": wf.get("consistency"),
        "metrics": metrics,
        "regime_breakdown": res.get("regime_breakdown", {}),
    }


def _batch_onnx_predictions(
    ml: MLPredictor,
    X_mat: np.ndarray,
    highs: List[float],
    lows: List[float],
    closes: List[float],
    start_offset: int,
) -> Tuple[str, Dict[int, Dict[str, Any]]]:
    """
    Fast vectorized/ONNX inference across causal history windows `[t - seq_len + 1 : t + 1]`.
    Returns `(engine_name, dict[bar_idx -> ml_prediction])`.
    """
    preds_by_idx: Dict[int, Dict[str, Any]] = {}
    if not ml._ensure_onnx_loaded() or ml._onnx_session is None:
        return "adaptive_triple_barrier", preds_by_idx

    meta = ml._onnx_meta
    seq_len = int(meta.get("seq_len", ml.SEQ_LEN))
    if len(X_mat) < seq_len:
        return "kubera_signal_onnx", preds_by_idx

    mean = np.asarray(meta.get("feature_mean", [0.0] * ML_FEATURE_DIM), dtype=np.float32)
    std = np.maximum(np.asarray(meta.get("feature_std", [1.0] * ML_FEATURE_DIM), dtype=np.float32), 1e-6)
    X_norm = ((X_mat - mean) / std).astype(np.float32)

    indices = list(range(seq_len - 1, len(X_mat)))
    batch_seqs = np.stack([X_norm[r - seq_len + 1 : r + 1] for r in indices], axis=0).astype(np.float32)
    in_name = ml._onnx_session.get_inputs()[0].name
    outputs = ml._onnx_session.run(None, {in_name: batch_seqs})

    logits_all = np.asarray(outputs[0], dtype=np.float64)
    mags_all = np.abs(np.asarray(outputs[1], dtype=np.float64).reshape(-1)) if len(outputs) > 1 else np.full(len(indices), 0.75)

    thr = max(0.55, float(meta.get("recommended_threshold", 0.58)))
    meta_cfg = meta.get("meta_filter") if isinstance(meta.get("meta_filter"), dict) else None
    has_meta = bool(meta_cfg and meta_cfg.get("coef"))

    for k, row_idx in enumerate(indices):
        bar_i = start_offset + row_idx
        probs = _softmax(logits_all[k])
        p_sell, p_hold, p_buy = probs[0], probs[1], probs[2]
        best_p = max(p_buy, p_sell)
        direction = "UP" if p_buy >= p_sell else "DOWN"
        mag_pct = float(mags_all[k])

        if has_meta and meta_cfg is not None:
            mvec = build_meta_feature_matrix(
                X_mat[row_idx : row_idx + 1],
                np.array([[p_sell, p_hold, p_buy]], dtype=np.float64),
                np.array([mag_pct], dtype=np.float64),
            )[0]
            meta_p = score_meta_filter(mvec, meta_cfg)
            m_thr = max(0.48, float(meta_cfg.get("threshold", 0.54)))
            s1_floor = max(0.42, float(meta_cfg.get("stage1_floor", 0.44)))
            abstained = not (best_p >= s1_floor and best_p > p_hold and meta_p >= m_thr)
            conf = max(best_p, meta_p) if not abstained else 0.50
        else:
            abstained = not (best_p >= thr and best_p > p_hold)
            conf = best_p if not abstained else 0.50

        atr_i = _estimate_atr_causal(highs, lows, closes, bar_i)
        entry_px, stop_px, target_px = ml._build_bracket_levels(direction, closes[bar_i], atr_i, mag_pct)
        preds_by_idx[bar_i] = {
            "direction": direction,
            "action": "HOLD" if abstained else ("BUY" if direction == "UP" else "SELL"),
            "abstained": abstained,
            "confidence": round(float(conf), 3),
            "raw_probabilities": {"SELL": round(p_sell, 3), "HOLD": round(p_hold, 3), "BUY": round(p_buy, 3)},
            "magnitude": round(mag_pct, 4),
            "entry_price": entry_px,
            "stop_price": stop_px,
            "target_price": target_px,
            "engine": "kubera_signal_onnx",
        }

    return "kubera_signal_onnx", preds_by_idx


def evaluate_combined_pipeline(
    symbol: str,
    bars: Sequence[Dict[str, Any]],
    timeframe: str = "15m",
    market: str = "USA",
    index_bars: Optional[Sequence[Dict[str, Any]]] = None,
    htf_bars: Optional[Sequence[Dict[str, Any]]] = None,
    min_grade: str = "A",
    initial_capital: float = 100000.0,
    slippage_bps: float = 2.0,
    risk_per_trade_pct: float = 0.01,
    max_hold_bars: int = 16,
    ml_predictor: Optional[MLPredictor] = None,
) -> Dict[str, Any]:
    """
    Run strictly causal bar-by-bar walk-forward evaluation comparing baseline ML signals
    against the full Kubera Combined A+ Confluence + Session + VWAP/ORB pipeline.
    """
    n = len(bars) if bars else 0
    if n < 90:
        return {
            "status": "INSUFFICIENT_DATA",
            "symbol": symbol,
            "timeframe": timeframe,
            "bars_evaluated": n,
        }

    sym_u = str(symbol).upper()
    mkt = str(market or "USA").upper()
    tf_l = str(timeframe or "15m").lower()
    is_intraday = tf_l in ("1m", "5m", "15m", "30m")
    is_crypto = "/" in sym_u or sym_u.endswith("-USD")

    opens = [float(b.get("open", b["close"])) for b in bars]
    highs = [float(b["high"]) for b in bars]
    lows = [float(b["low"]) for b in bars]
    closes = [float(b["close"]) for b in bars]
    volumes = [float(b.get("volume", 0.0)) for b in bars]
    timestamps = _extract_timestamps(bars)

    idx_ts = _extract_timestamps(index_bars) if index_bars else []
    htf_ts = _extract_timestamps(htf_bars) if htf_bars else []

    start_offset = 50
    X_mat = FeatureEngine.extract_ml_matrix(
        closes=closes,
        highs=highs,
        lows=lows,
        volumes=volumes,
        opens=opens,
        timestamps=timestamps,
        market="INDIA" if mkt == "IND" else "USA",
        index_bars=index_bars,
        htf_bars=htf_bars,
        start_idx=start_offset,
    )

    ml = ml_predictor or MLPredictor()
    engine_name = "adaptive_triple_barrier"
    preds_by_idx: Dict[int, Dict[str, Any]] = {}
    if X_mat is not None and len(X_mat) >= 24:
        engine_name, preds_by_idx = _batch_onnx_predictions(ml, X_mat, highs, lows, closes, start_offset)

    # Walk-forward bounds
    start_bar = max(80, start_offset + 24)
    if start_bar >= n - 5:
        start_bar = max(60, n // 3)

    intraday_trader = IntradayDayTrader()
    regime_switcher = RegimeSwitcher()

    baseline_trades: List[Dict[str, Any]] = []
    combined_trades: List[Dict[str, Any]] = []
    base_open: Optional[Dict[str, Any]] = None
    comb_open: Optional[Dict[str, Any]] = None

    slip = slippage_bps / 10_000.0

    for i in range(start_bar, n - 1):
        # 1. Check exits on active open trades first
        if base_open is not None:
            closed = _check_trade_exit(base_open, highs[i], lows[i], closes[i], i, max_hold_bars, slippage_bps, risk_per_trade_pct)
            if closed is not None:
                baseline_trades.append(closed)
                base_open = None
        if comb_open is not None:
            closed = _check_trade_exit(comb_open, highs[i], lows[i], closes[i], i, max_hold_bars, slippage_bps, risk_per_trade_pct)
            if closed is not None:
                combined_trades.append(closed)
                comb_open = None

        # 2. Obtain causal ML prediction for bar i (precomputed ONNX batch or sliding adaptive fallback)
        ml_pred = preds_by_idx.get(i)
        if ml_pred is None and engine_name != "kubera_signal_onnx" and i >= 120 and (i % 3 == 0 or comb_open is None):
            w_start = max(0, i + 1 - 400)
            ml_pred = ml.predict(
                closes[w_start : i + 1],
                highs[w_start : i + 1],
                lows[w_start : i + 1],
                volumes[w_start : i + 1],
                opens[w_start : i + 1],
                symbol=sym_u,
                timeframe=timeframe,
                timestamps=timestamps[w_start : i + 1],
                market="INDIA" if mkt == "IND" else "USA",
            )

        # Detect current causal regime
        rw_start = max(0, i + 1 - 120)
        try:
            regime = regime_switcher.detect_regime(highs[rw_start : i + 1], lows[rw_start : i + 1], closes[rw_start : i + 1])
        except Exception:
            regime = "QUIET"

        next_open = opens[i + 1]
        if next_open <= 0:
            continue

        # 3. Baseline ML entry (only when not abstained)
        if base_open is None and ml_pred and not ml_pred.get("abstained") and ml_pred.get("action") in ("BUY", "SELL"):
            b_dir = "LONG" if ml_pred["action"] == "BUY" else "SHORT"
            entry_adj = next_open * (1.0 + slip if b_dir == "LONG" else 1.0 - slip)
            atr_i = _estimate_atr_causal(highs, lows, closes, i)
            risk_d = max(abs(float(ml_pred["entry_price"]) - float(ml_pred["stop_price"])), atr_i * 1.1)
            rew_d = max(abs(float(ml_pred["target_price"]) - float(ml_pred["entry_price"])), risk_d * 1.25)
            base_open = {
                "entry_idx": i + 1,
                "direction": b_dir,
                "entry_price": entry_adj,
                "stop_price": entry_adj - risk_d if b_dir == "LONG" else entry_adj + risk_d,
                "target_price": entry_adj + rew_d if b_dir == "LONG" else entry_adj - rew_d,
                "regime": regime,
                "setup_grade": "ML",
                "setup_name": engine_name,
            }

        # 4. Combined A+ Pipeline Entry (VWAP/ORB + Session + Index + HTF + Confluence A/A+)
        if comb_open is None:
            bar_win_start = max(0, i + 1 - 180)
            hist_bars = list(bars[bar_win_start : i + 1])
            ohlcv_win = {
                "opens": opens[bar_win_start : i + 1],
                "highs": highs[bar_win_start : i + 1],
                "lows": lows[bar_win_start : i + 1],
                "closes": closes[bar_win_start : i + 1],
                "volumes": volumes[bar_win_start : i + 1],
            }

            idx_slice = None
            if index_bars and idx_ts:
                pos = bisect_right(idx_ts, timestamps[i])
                if pos >= 10:
                    idx_slice = list(index_bars[max(0, pos - 120) : pos])

            htf_ohlcv = None
            if htf_bars and htf_ts:
                hpos = bisect_right(htf_ts, timestamps[i])
                if hpos >= 25:
                    hslice = htf_bars[max(0, hpos - 120) : hpos]
                    htf_ohlcv = {
                        "opens": [float(b.get("open", b["close"])) for b in hslice],
                        "highs": [float(b["high"]) for b in hslice],
                        "lows": [float(b["low"]) for b in hslice],
                        "closes": [float(b["close"]) for b in hslice],
                        "volumes": [float(b.get("volume", 0.0)) for b in hslice],
                    }

            intraday_ctx = None
            intraday_setup = None
            if is_intraday:
                intraday_ctx = intraday_trader.compute_intraday_levels(hist_bars, market=mkt, now_ts=float(timestamps[i]))
                if idx_slice:
                    intraday_ctx["index_bias"] = intraday_trader.assess_index_bias(idx_slice, market=mkt)
                phase = str(intraday_ctx.get("session_phase") or "")
                if not is_crypto and phase in ("NEAR_CLOSE", "AFTER_HOURS", "PREMARKET"):
                    continue
                intraday_setup = intraday_trader.generate_daytrade_setup(
                    symbol=sym_u,
                    bars=hist_bars,
                    regime=regime,
                    market=mkt,
                    index_bars=idx_slice,
                    now_ts=float(timestamps[i]),
                )

            cand_dir = None
            cand_entry = closes[i]
            cand_stop = 0.0
            cand_target = 0.0
            setup_name = "confluence_aplus"
            if intraday_setup:
                cand_dir = intraday_setup["direction"]
                cand_entry = float(intraday_setup["entry_price"])
                cand_stop = float(intraday_setup["stop_price"])
                cand_target = float(intraday_setup["target_price"])
                setup_name = str(intraday_setup.get("strategy") or "intraday_setup")
            elif ml_pred and not ml_pred.get("abstained") and ml_pred.get("action") in ("BUY", "SELL"):
                cand_dir = "LONG" if ml_pred["action"] == "BUY" else "SHORT"
                cand_entry = float(ml_pred["entry_price"])
                cand_stop = float(ml_pred["stop_price"])
                cand_target = float(ml_pred["target_price"])
                setup_name = f"ml_{engine_name}"

            conf = evaluate_trade_confluence(
                ohlcv=ohlcv_win,
                direction=cand_dir,
                ml_prediction=ml_pred,
                htf_ohlcv=htf_ohlcv,
                regime=regime,
                entry_price=cand_entry,
                stop_price=cand_stop,
                target_price=cand_target,
                intraday_context=intraday_ctx,
            )
            rec = str(conf.get("recommended_action") or "HOLD").upper()
            grade = str(conf.get("setup_grade") or "C").upper()
            if (
                conf.get("available")
                and rec in ("BUY", "SELL")
                and not conf.get("pattern_conflict")
                and grade_meets_minimum(grade, min_grade)
            ):
                if is_intraday and not is_crypto and (intraday_ctx or {}).get("session_phase") == "MIDDAY_CHOP" and grade != "A+":
                    continue
                c_dir = "LONG" if rec == "BUY" else "SHORT"
                entry_adj = next_open * (1.0 + slip if c_dir == "LONG" else 1.0 - slip)
                atr_i = _estimate_atr_causal(highs, lows, closes, i)
                if cand_stop > 0 and cand_target > 0 and ((c_dir == "LONG" and cand_stop < cand_entry < cand_target) or (c_dir == "SHORT" and cand_target < cand_entry < cand_stop)):
                    r_dist = max(abs(cand_entry - cand_stop), atr_i * 0.8)
                    t_dist = max(abs(cand_target - cand_entry), r_dist * 2.0)
                else:
                    r_dist = max(atr_i * 1.25, entry_adj * 0.0025)
                    t_dist = r_dist * 2.0
                comb_open = {
                    "entry_idx": i + 1,
                    "direction": c_dir,
                    "entry_price": entry_adj,
                    "stop_price": entry_adj - r_dist if c_dir == "LONG" else entry_adj + r_dist,
                    "target_price": entry_adj + t_dist if c_dir == "LONG" else entry_adj - t_dist,
                    "regime": regime,
                    "setup_grade": grade,
                    "setup_name": setup_name,
                }

    # Close any open trade on last bar
    if base_open is not None:
        baseline_trades.append(_close_simulated_trade(base_open, closes[-1], n - 1, "EOP", slippage_bps, risk_per_trade_pct))
    if comb_open is not None:
        combined_trades.append(_close_simulated_trade(comb_open, closes[-1], n - 1, "EOP", slippage_bps, risk_per_trade_pct))

    base_sum = _summarize_trades(baseline_trades, initial_capital)
    comb_sum = _summarize_trades(combined_trades, initial_capital)
    comb_sum["recent_trades"] = combined_trades[-15:]

    return {
        "status": "OK",
        "symbol": sym_u,
        "timeframe": timeframe,
        "market": mkt,
        "bars_evaluated": n - start_bar,
        "min_grade": min_grade,
        "ml_engine": engine_name,
        "baseline_ml": base_sum,
        "combined_pipeline": comb_sum,
        "win_rate_lift_pct": round((comb_sum["win_rate"] - base_sum["win_rate"]) * 100.0, 2),
    }


def evaluate_watchlist_benchmark(
    symbol_bars: Dict[str, Sequence[Dict[str, Any]]],
    timeframe: str = "15m",
    market: str = "USA",
    index_bars: Optional[Sequence[Dict[str, Any]]] = None,
    min_grade: str = "A",
    initial_capital: float = 100_000.0,
    ml_predictor: Optional[MLPredictor] = None,
) -> Dict[str, Any]:
    """
    Run zero-lookahead walk-forward benchmark across multiple watchlist symbols
    and aggregate combined A+ pipeline metrics vs single-model ML baseline.
    """
    if not symbol_bars:
        return {
            "status": "NO_DATA",
            "timeframe": timeframe,
            "market": str(market).upper(),
            "symbols_tested": 0,
            "results": [],
        }

    shared_ml = ml_predictor or MLPredictor()
    rows: List[Dict[str, Any]] = []

    for sym, bars in symbol_bars.items():
        if not bars or len(bars) < 90:
            continue
        res = evaluate_combined_pipeline(
            symbol=sym,
            bars=bars,
            timeframe=timeframe,
            market=market,
            index_bars=None if str(sym).upper() in ("SPY", "NIFTY 50") else index_bars,
            min_grade=min_grade,
            initial_capital=initial_capital,
            ml_predictor=shared_ml,
        )
        if res.get("status") != "OK":
            continue
        comb = res["combined_pipeline"]
        base = res["baseline_ml"]
        rows.append(
            {
                "symbol": str(sym).upper(),
                "bars": res["bars_evaluated"],
                "ml_win_rate": base["win_rate"],
                "ml_trades": base["trades"],
                "combined_win_rate": comb["win_rate"],
                "combined_trades": comb["trades"],
                "avg_r": comb["avg_r"],
                "profit_factor": comb["profit_factor"],
                "max_drawdown_pct": comb["max_drawdown_pct"],
                "total_return_pct": comb["total_return_pct"],
                "win_rate_lift_pct": res["win_rate_lift_pct"],
            }
        )

    if not rows:
        return {
            "status": "INSUFFICIENT_DATA",
            "timeframe": timeframe,
            "market": str(market).upper(),
            "symbols_tested": 0,
            "results": [],
        }

    total_trades = sum(r["combined_trades"] for r in rows)
    avg_comb_wr = sum(r["combined_win_rate"] for r in rows) / len(rows)
    avg_base_wr = sum(r["ml_win_rate"] for r in rows) / len(rows)
    avg_lift = sum(r["win_rate_lift_pct"] for r in rows) / len(rows)

    return {
        "status": "OK",
        "timeframe": timeframe,
        "market": str(market).upper(),
        "min_grade": min_grade,
        "symbols_tested": len(rows),
        "total_trades": total_trades,
        "avg_combined_win_rate": round(avg_comb_wr, 4),
        "avg_baseline_win_rate": round(avg_base_wr, 4),
        "avg_win_rate_lift_pct": round(avg_lift, 2),
        "results": sorted(rows, key=lambda r: (r["combined_win_rate"], r["avg_r"]), reverse=True),
    }
