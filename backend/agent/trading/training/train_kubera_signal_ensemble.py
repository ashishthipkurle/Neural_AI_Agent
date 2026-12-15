"""
Kubera Multi-Market Signal Ensemble Trainer (Temporal ResConv-GRU -> ONNX).

Pipeline:
    1. Pulls multi-year / max-intraday OHLCV across US equities/ETFs, Indian NSE
       equities/indices, and Crypto via `yfinance` (plus optional Binance `ccxt`).
    2. Computes the unified causal 24-dim feature sequence (`FeatureEngine.extract_ml_matrix`)
       aligned with benchmark index bias (SPY / ^NSEI / BTC-USD) and HTF trend (1h / 1d).
    3. Labels every window strictly via ATR-scaled Triple-Barrier (`BUY` / `HOLD` / `SELL`)
       from `compute_triple_barrier_signal`.
    4. Enforces strict per-timeframe chronological splits (`train < embargo < val < embargo < test`)
       and train-only feature standardization (zero future leakage).
    5. Trains `KuberaTemporalSignalNet` (Conv1D residual + 2-layer GRU + attention pool),
       calibrates the abstention probability threshold on `val`, evaluates once on untouched
       `test`, and exports `kubera_signal_ensemble.onnx` + `kubera_signal_meta.json`.
"""

from __future__ import annotations

import argparse
import json
import logging
import math
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
import pandas as pd
import torch
import torch.nn as nn
from torch.utils.data import DataLoader, TensorDataset

from agent.trading.candlestick_patterns import SIGNAL_CLASSES, compute_triple_barrier_signal
from agent.trading.feature_engine import (
    META_FEATURE_NAMES,
    ML_FEATURE_DIM,
    ML_FEATURE_NAMES,
    FeatureEngine,
    build_meta_feature_matrix,
)
from agent.trading.training.chart_dataset_builder import (
    DEFAULT_BINANCE_SYMBOLS,
    fetch_binance_ohlcv_ccxt,
    fetch_yfinance_ohlcv,
)

try:
    from sklearn.linear_model import LogisticRegression
    SKLEARN_META_AVAILABLE = True
except ImportError:
    LogisticRegression = None  # type: ignore
    SKLEARN_META_AVAILABLE = False

try:
    import onnxruntime as ort  # type: ignore
    ORT_AVAILABLE = True
except ImportError:
    ort = None
    ORT_AVAILABLE = False

logger = logging.getLogger("KuberaSignalTrainer")

SIGNAL_TO_IDX: Dict[str, int] = {name: i for i, name in enumerate(SIGNAL_CLASSES)}  # SELL=0, HOLD=1, BUY=2

KUBERA_SIGNAL_YFINANCE_SYMBOLS: List[str] = [
    # US Indices & Sector ETFs
    "SPY", "QQQ", "IWM", "DIA",
    # US Mega-Cap & Liquid Intraday Leaders
    "AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "META", "GOOGL", "AMD",
    "NFLX", "JPM", "GS", "BAC", "XOM", "AVGO",
    # India Indices & NSE Bluechips
    "^NSEI", "^NSEBANK", "RELIANCE.NS", "TCS.NS", "HDFCBANK.NS",
    "INFY.NS", "ICICIBANK.NS", "SBIN.NS", "LT.NS", "AXISBANK.NS",
    "BHARTIARTL.NS", "ITC.NS",
    # Major Crypto
    "BTC-USD", "ETH-USD", "SOL-USD",
]

DEFAULT_TIMEFRAMES: List[str] = ["15m", "1h", "1d"]

TIMEFRAME_PRESETS: Dict[str, List[str]] = {
    "high_snr": ["15m", "1h", "1d"],
    "intraday_hq": ["5m", "15m", "1h"],
    "swing": ["1d"],
    "all": ["5m", "15m", "1h", "1d"],
}

MARKET_FOCUS_CHOICES: Tuple[str, ...] = ("all", "equities", "india", "usa", "crypto")


def filter_symbols_by_market(
    symbols: Sequence[str],
    market_focus: str = "all",
) -> List[str]:
    """Filter symbol universe by target asset regime ('all', 'equities', 'india', 'usa', 'crypto')."""
    focus = str(market_focus or "all").strip().lower()
    syms = list(symbols)
    if focus == "all":
        return syms
    if focus in ("india", "ind"):
        return [s for s in syms if _infer_market(s) == "INDIA"]
    if focus == "usa":
        return [s for s in syms if _infer_market(s) == "USA" and not (s.upper().endswith("-USD") or "/USDT" in s.upper())]
    if focus == "crypto":
        return [s for s in syms if s.upper().endswith("-USD") or "/USDT" in s.upper()]
    if focus == "equities":
        return [s for s in syms if not (s.upper().endswith("-USD") or "/USDT" in s.upper())]
    return syms


def _infer_market(symbol: str) -> str:
    sym = symbol.upper()
    if sym.endswith(".NS") or sym.endswith(".BO") or sym.startswith("^NSE") or sym.startswith("^BSESN"):
        return "INDIA"
    return "USA"


def _benchmark_symbol_for(symbol: str) -> str:
    sym = symbol.upper()
    if sym.endswith("-USD") or sym.endswith("/USDT"):
        return "BTC-USD"
    if _infer_market(sym) == "INDIA":
        return "^NSEI"
    return "SPY"


def _htf_for(timeframe: str) -> Optional[str]:
    tf = timeframe.lower()
    if tf in ("1m", "5m", "15m"):
        return "1h"
    if tf in ("30m", "1h"):
        return "1d"
    return None


def _df_to_bars(df: pd.DataFrame) -> List[Dict[str, Any]]:
    if df is None or df.empty:
        return []
    epoch_sec = ((df.index - pd.Timestamp("1970-01-01", tz="UTC")).total_seconds()).to_numpy(dtype=np.int64)
    opens = df["Open"].to_numpy(dtype=np.float64)
    highs = df["High"].to_numpy(dtype=np.float64)
    lows = df["Low"].to_numpy(dtype=np.float64)
    closes = df["Close"].to_numpy(dtype=np.float64)
    vols = df["Volume"].to_numpy(dtype=np.float64)
    return [
        {
            "time": int(epoch_sec[i]),
            "timestamp": int(epoch_sec[i]),
            "open": float(opens[i]),
            "high": float(highs[i]),
            "low": float(lows[i]),
            "close": float(closes[i]),
            "volume": float(vols[i]),
        }
        for i in range(len(df))
    ]


def _causal_atr_array(highs: np.ndarray, lows: np.ndarray, closes: np.ndarray, period: int = 14) -> np.ndarray:
    n = len(closes)
    tr = np.zeros(n, dtype=np.float64)
    tr[0] = max(0.0, highs[0] - lows[0])
    if n > 1:
        hl = highs[1:] - lows[1:]
        hc = np.abs(highs[1:] - closes[:-1])
        lc = np.abs(lows[1:] - closes[:-1])
        tr[1:] = np.maximum(hl, np.maximum(hc, lc))
    atr = np.zeros(n, dtype=np.float64)
    csum = np.cumsum(tr)
    for i in range(n):
        start = max(0, i - period + 1)
        prev = csum[start - 1] if start > 0 else 0.0
        atr[i] = max(1e-6, (csum[i] - prev) / float(i - start + 1))
    return atr


def fetch_multi_market_frames(
    symbols: Sequence[str] = KUBERA_SIGNAL_YFINANCE_SYMBOLS,
    timeframes: Sequence[str] = DEFAULT_TIMEFRAMES,
    include_binance: bool = False,
    binance_symbols: Sequence[str] = DEFAULT_BINANCE_SYMBOLS,
) -> Dict[Tuple[str, str, str], pd.DataFrame]:
    """Download multi-timeframe OHLCV frames via yfinance (and optionally Binance ccxt)."""
    series_map: Dict[Tuple[str, str, str], pd.DataFrame] = {}
    for tf in timeframes:
        for sym in symbols:
            df = fetch_yfinance_ohlcv(sym, interval=tf)
            if not df.empty and len(df) >= 90:
                series_map[(sym, tf, "yfinance")] = df
                logger.info(f"yfinance {sym} ({tf}): {len(df)} bars")
        if include_binance and tf in ("5m", "15m", "1h", "1d"):
            for sym in binance_symbols:
                bars_req = 4000 if tf != "1d" else 1800
                df = fetch_binance_ohlcv_ccxt(sym, timeframe=tf, total_bars=bars_req)
                if not df.empty and len(df) >= 90:
                    series_map[(sym, tf, "binance_ccxt")] = df
                    logger.info(f"binance {sym} ({tf}): {len(df)} bars")
    return series_map


def _assign_chronological_splits(
    records: List[Tuple[np.ndarray, int, float, int, str]],
    embargo_bars: int,
    train_ratio: float = 0.70,
    val_ratio: float = 0.15,
) -> Tuple[List[int], List[int], List[int]]:
    """
    Split samples strictly chronologically per timeframe bucket with timestamp embargo
    between train -> val -> test so future bars never leak across stocks or horizons.
    """
    train_idx: List[int] = []
    val_idx: List[int] = []
    test_idx: List[int] = []

    by_tf: Dict[str, List[Tuple[int, int]]] = {}
    for idx, rec in enumerate(records):
        ts = rec[3]
        tf = rec[4]
        by_tf.setdefault(tf, []).append((ts, idx))

    for tf, pairs in by_tf.items():
        unique_ts = sorted({ts for ts, _ in pairs})
        n_ts = len(unique_ts)
        if n_ts < 20:
            # Tiny synthetic fallback: split sample order directly with small embargo
            ordered = sorted(pairs, key=lambda p: p[0])
            n = len(ordered)
            t_end = max(1, int(n * train_ratio))
            v_start = min(n, t_end + min(2, max(0, n - t_end - 2)))
            v_end = max(v_start + 1, int(n * (train_ratio + val_ratio)))
            s_start = min(n, v_end + min(2, max(0, n - v_end - 1)))
            train_idx.extend(i for _, i in ordered[:t_end])
            val_idx.extend(i for _, i in ordered[v_start:v_end])
            test_idx.extend(i for _, i in ordered[s_start:])
            continue

        embargo = min(max(1, embargo_bars), max(1, n_ts // 25))
        t_cut = max(1, int(n_ts * train_ratio) - embargo)
        v_start_pos = min(n_ts - 2, t_cut + embargo)
        v_end_pos = max(v_start_pos + 1, int(n_ts * (train_ratio + val_ratio)) - embargo)
        s_start_pos = min(n_ts - 1, v_end_pos + embargo)

        t_end_ts = unique_ts[t_cut - 1]
        v_start_ts = unique_ts[v_start_pos]
        v_end_ts = unique_ts[v_end_pos - 1]
        s_start_ts = unique_ts[s_start_pos]

        for ts, idx in pairs:
            if ts <= t_end_ts:
                train_idx.append(idx)
            elif v_start_ts <= ts <= v_end_ts:
                val_idx.append(idx)
            elif ts >= s_start_ts:
                test_idx.append(idx)

    return train_idx, val_idx, test_idx


def build_signal_dataset(
    series_map: Dict[Tuple[str, str, str], pd.DataFrame],
    seq_len: int = 24,
    lookforward: int = 10,
    take_profit_r: float = 1.25,
    stop_loss_r: float = 1.0,
    min_risk_pct: float = 0.0012,
    stride: int = 1,
    max_samples_per_series: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Build sequence arrays (X, y_signal, y_mag) split chronologically into train/val/test
    with train-only standardization statistics.
    """
    bars_cache: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}
    ordered_keys = sorted(series_map.keys())
    for sym, tf, _src in ordered_keys:
        if (sym, tf) not in bars_cache:
            bars_cache[(sym, tf)] = _df_to_bars(series_map[(sym, tf, _src)])

    raw_records: List[Tuple[np.ndarray, int, float, int, str]] = []
    start_idx = 50
    min_bar = start_idx + max(1, seq_len) - 1

    for sym, tf, src in ordered_keys:
        df = series_map[(sym, tf, src)]
        bars = bars_cache.get((sym, tf)) or _df_to_bars(df)
        n = len(bars)
        if n <= min_bar + lookforward + 2:
            continue

        bench_sym = _benchmark_symbol_for(sym)
        index_bars = bars_cache.get((bench_sym, tf)) if bench_sym != sym else None
        htf = _htf_for(tf)
        htf_bars = bars_cache.get((sym, htf)) if htf else None

        closes = np.array([b["close"] for b in bars], dtype=np.float64)
        highs = np.array([b["high"] for b in bars], dtype=np.float64)
        lows = np.array([b["low"] for b in bars], dtype=np.float64)
        volumes = np.array([b["volume"] for b in bars], dtype=np.float64)
        opens = np.array([b["open"] for b in bars], dtype=np.float64)
        timestamps = np.array([b["time"] for b in bars], dtype=np.int64)
        atr_arr = _causal_atr_array(highs, lows, closes, period=14)

        X_mat = FeatureEngine.extract_ml_matrix(
            closes=closes,
            highs=highs,
            lows=lows,
            volumes=volumes,
            opens=opens,
            timestamps=timestamps,
            market=_infer_market(sym),
            index_bars=index_bars,
            htf_bars=htf_bars,
            start_idx=start_idx,
        )
        if X_mat is None or X_mat.shape[0] != (n - start_idx) or X_mat.shape[1] != ML_FEATURE_DIM:
            continue

        indices = list(range(min_bar, n - lookforward, max(1, int(stride))))
        if max_samples_per_series and len(indices) > max_samples_per_series:
            indices = indices[-max_samples_per_series:]

        for i in indices:
            mat_end = i - start_idx + 1
            seq = X_mat[mat_end - seq_len : mat_end]
            if seq.shape != (seq_len, ML_FEATURE_DIM) or not np.isfinite(seq).all():
                continue
            sig_label, h_ret = compute_triple_barrier_signal(
                entry_close=float(closes[i]),
                future_highs=highs[i + 1 : i + 1 + lookforward],
                future_lows=lows[i + 1 : i + 1 + lookforward],
                future_closes=closes[i + 1 : i + 1 + lookforward],
                atr=float(atr_arr[i]),
                take_profit_r=take_profit_r,
                stop_loss_r=stop_loss_r,
                min_risk_pct=min_risk_pct,
            )
            cls_idx = SIGNAL_TO_IDX.get(sig_label, 1)
            mag_pct = float(min(20.0, abs(h_ret) * 100.0))
            raw_records.append((seq.astype(np.float32), cls_idx, mag_pct, int(timestamps[i]), tf))

    if len(raw_records) < 30:
        raise ValueError(f"Insufficient sequence samples constructed ({len(raw_records)}). Need >= 30.")

    train_idx, val_idx, test_idx = _assign_chronological_splits(
        raw_records, embargo_bars=seq_len + lookforward
    )
    if not train_idx:
        raise ValueError("Empty training split after chronological partitioning.")
    if not val_idx:
        val_idx = train_idx[-max(1, len(train_idx) // 6):]
    if not test_idx:
        test_idx = val_idx

    # Sort validation & test indices monotonically by timestamp so Stage-2 OOF meta split is strictly chronological
    val_idx = sorted(val_idx, key=lambda i: raw_records[i][3])
    test_idx = sorted(test_idx, key=lambda i: raw_records[i][3])

    def _gather(idxs: List[int]) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        xs = np.stack([raw_records[i][0] for i in idxs], axis=0).astype(np.float32)
        ys = np.array([raw_records[i][1] for i in idxs], dtype=np.int64)
        ym = np.array([raw_records[i][2] for i in idxs], dtype=np.float32)
        raw_last = xs[:, -1, :].copy()
        return xs, ys, ym, raw_last

    X_tr, y_tr, m_tr, raw_tr = _gather(train_idx)
    X_va, y_va, m_va, raw_va = _gather(val_idx)
    X_te, y_te, m_te, raw_te = _gather(test_idx)

    # Fit feature standardization strictly on TRAIN split only
    mean = X_tr.mean(axis=(0, 1)).astype(np.float32)
    std = np.maximum(X_tr.std(axis=(0, 1)), 1e-5).astype(np.float32)

    X_tr_norm = ((X_tr - mean) / std).astype(np.float32)
    X_va_norm = ((X_va - mean) / std).astype(np.float32)
    X_te_norm = ((X_te - mean) / std).astype(np.float32)

    return {
        "X_train": X_tr_norm,
        "y_train": y_tr,
        "mag_train": m_tr,
        "raw_last_train": raw_tr,
        "X_val": X_va_norm,
        "y_val": y_va,
        "mag_val": m_va,
        "raw_last_val": raw_va,
        "X_test": X_te_norm,
        "y_test": y_te,
        "mag_test": m_te,
        "raw_last_test": raw_te,
        "feature_mean": mean,
        "feature_std": std,
        "seq_len": seq_len,
        "lookforward": lookforward,
    }


class KuberaTemporalSignalNet(nn.Module):
    """
    Causal Multi-Scale Temporal Signal Backbone (Feature Stem + Multi-Scale
    Dilated Conv1D + 2-Layer GRU + Temporal Attention + Current-Bar Skip) with
    Signal & Magnitude Heads. Exports cleanly with ONNX opset 14.
    """

    def __init__(
        self,
        in_dim: int = ML_FEATURE_DIM,
        hidden_dim: int = 128,
        num_classes: int = len(SIGNAL_CLASSES),
        dropout: float = 0.25,
    ) -> None:
        super().__init__()
        self.stem = nn.Sequential(
            nn.Linear(in_dim, hidden_dim),
            nn.LayerNorm(hidden_dim),
            nn.GELU(),
            nn.Dropout(dropout * 0.4),
        )
        self.conv_block = nn.Sequential(
            nn.Conv1d(hidden_dim, hidden_dim, kernel_size=3, padding=1),
            nn.GELU(),
            nn.Conv1d(hidden_dim, hidden_dim, kernel_size=3, padding=1),
        )
        self.conv_dilated = nn.Sequential(
            nn.Conv1d(hidden_dim, hidden_dim, kernel_size=3, padding=3, dilation=3),
            nn.GELU(),
        )
        self.conv_norm = nn.LayerNorm(hidden_dim)
        self.gru = nn.GRU(
            input_size=hidden_dim,
            hidden_size=hidden_dim,
            num_layers=2,
            batch_first=True,
            dropout=dropout if dropout > 0 else 0.0,
        )
        self.attn_score = nn.Linear(hidden_dim, 1)
        head_in = hidden_dim * 3
        self.classifier = nn.Sequential(
            nn.Linear(head_in, hidden_dim),
            nn.LayerNorm(hidden_dim),
            nn.GELU(),
            nn.Dropout(dropout),
            nn.Linear(hidden_dim, num_classes),
        )
        self.mag_head = nn.Sequential(
            nn.Linear(head_in, hidden_dim // 2),
            nn.GELU(),
            nn.Linear(hidden_dim // 2, 1),
            nn.Softplus(),
        )

    def forward(self, x: torch.Tensor) -> Tuple[torch.Tensor, torch.Tensor]:
        # x: [B, T, F]
        h_stem = self.stem(x)  # [B, T, D]
        h_t = h_stem.transpose(1, 2)
        c1 = self.conv_block(h_t).transpose(1, 2)
        c3 = self.conv_dilated(h_t).transpose(1, 2)
        h = self.conv_norm(h_stem + 0.6 * c1 + 0.4 * c3)
        gru_out, _ = self.gru(h)  # [B, T, D]
        weights = torch.softmax(self.attn_score(gru_out), dim=1)  # [B, T, 1]
        attn_ctx = torch.sum(gru_out * weights, dim=1)  # [B, D]
        last_ctx = gru_out[:, -1, :]  # [B, D]
        last_stem = h_stem[:, -1, :]  # [B, D] direct current-bar structure/VWAP/ORB skip
        feat = torch.cat([attn_ctx, last_ctx, last_stem], dim=1)  # [B, 3D]
        return self.classifier(feat), self.mag_head(feat)


class _CalibratedSignalWrapper(nn.Module):
    """Wraps trained network with scalar temperature scaling so ONNX logits are Bayes-calibrated."""

    def __init__(self, backbone: nn.Module, temperature: float = 1.0) -> None:
        super().__init__()
        self.backbone = backbone
        self.register_buffer("inv_temp", torch.tensor([1.0 / max(0.35, float(temperature))], dtype=torch.float32))

    def forward(self, x: torch.Tensor) -> Tuple[torch.Tensor, torch.Tensor]:
        logits, mag_pct = self.backbone(x)
        return logits * self.inv_temp, mag_pct


def _compute_class_weights(y: np.ndarray, num_classes: int = 3, power: float = 0.0, max_weight: float = 4.0) -> Optional[torch.Tensor]:
    """Compute optional damped inverse-frequency weights. power=0.0 preserves true Bayes posteriors."""
    if power <= 0.0:
        return None
    counts = np.bincount(y.astype(np.int64), minlength=num_classes).astype(np.float64)
    total = float(counts.sum())
    w = np.ones(num_classes, dtype=np.float32)
    nz = counts > 0
    if nz.any():
        raw = (total / (num_classes * np.maximum(counts, 1.0))) ** float(power)
        w = np.clip(np.where(nz, raw, 1.0), 0.5, max_weight).astype(np.float32)
    return torch.tensor(w, dtype=torch.float32)


def _evaluate_probs(probs: np.ndarray, y_true: np.ndarray, threshold: float) -> Dict[str, Any]:
    """Compute honest overall accuracy, balanced accuracy, setup precision, and directional win rate."""
    preds = np.argmax(probs, axis=1)
    overall_acc = float((preds == y_true).mean()) if len(y_true) else 0.0

    recalls: List[float] = []
    for c in range(len(SIGNAL_CLASSES)):
        mask = y_true == c
        if mask.any():
            recalls.append(float((preds[mask] == c).mean()))
    bal_acc = float(np.mean(recalls)) if recalls else 0.0

    p_sell = probs[:, 0]
    p_hold = probs[:, 1]
    p_buy = probs[:, 2]
    best_dir_prob = np.maximum(p_buy, p_sell)
    dir_cls = np.where(p_buy >= p_sell, 2, 0)
    active = (best_dir_prob >= threshold) & (best_dir_prob > p_hold)
    coverage = float(active.mean()) if len(y_true) else 0.0
    trades = int(active.sum())
    if trades > 0:
        setup_prec = float((dir_cls[active] == y_true[active]).mean())
        dir_resolved = active & (y_true != 1)
        dir_win = float((dir_cls[dir_resolved] == y_true[dir_resolved]).mean()) if dir_resolved.any() else setup_prec
    else:
        setup_prec = 0.0
        dir_win = 0.0

    return {
        "accuracy": round(overall_acc, 4),
        "balanced_accuracy": round(bal_acc, 4),
        "setup_precision": round(setup_prec, 4),
        "directional_win_rate": round(dir_win, 4),
        "coverage": round(coverage, 4),
        "trades": trades,
    }


def _softmax_np(logits: np.ndarray, temp: float = 1.0) -> np.ndarray:
    scaled = logits / max(0.35, float(temp))
    shifted = scaled - scaled.max(axis=1, keepdims=True)
    exps = np.exp(shifted)
    return (exps / np.maximum(exps.sum(axis=1, keepdims=True), 1e-12)).astype(np.float32)


def fit_validation_temperature(val_logits: np.ndarray, val_y: np.ndarray) -> float:
    """Fit scalar temperature on validation logits to minimize NLL (true empirical calibration)."""
    if len(val_logits) < 20:
        return 1.0
    logits_t = torch.from_numpy(val_logits.astype(np.float32))
    y_t = torch.from_numpy(val_y.astype(np.int64))
    log_temp = torch.zeros(1, requires_grad=True)
    opt = torch.optim.Adam([log_temp], lr=0.05)
    loss_fn = nn.CrossEntropyLoss()
    for _ in range(80):
        opt.zero_grad()
        temp = torch.clamp(torch.exp(log_temp), min=0.40, max=3.50)
        loss = loss_fn(logits_t / temp, y_t)
        loss.backward()
        opt.step()
    with torch.no_grad():
        return round(float(torch.clamp(torch.exp(log_temp), min=0.40, max=3.50).item()), 4)


def _blend_fold_precision(val_probs: np.ndarray, val_y: np.ndarray, threshold: float, n_folds: int = 3) -> Tuple[float, float, int]:
    """Compute mean and lower-confidence precision across chronological validation folds."""
    n = len(val_y)
    if n < n_folds * 40:
        st = _evaluate_probs(val_probs, val_y, threshold)
        return float(st["setup_precision"]), float(st["coverage"]), int(st["trades"])

    edges = np.linspace(0, n, n_folds + 1, dtype=int)
    precs: List[float] = []
    covs: List[float] = []
    trades_total = 0
    for f in range(n_folds):
        a, b = int(edges[f]), int(edges[f + 1])
        st = _evaluate_probs(val_probs[a:b], val_y[a:b], threshold)
        trades_total += int(st["trades"])
        if st["trades"] >= 5:
            precs.append(float(st["setup_precision"]))
            covs.append(float(st["coverage"]))
    if not precs:
        st = _evaluate_probs(val_probs, val_y, threshold)
        return float(st["setup_precision"]), float(st["coverage"]), int(st["trades"])
    mean_p = float(np.mean(precs))
    std_p = float(np.std(precs))
    lcb_p = mean_p - 0.50 * std_p
    mean_c = float(np.mean(covs))
    return lcb_p, mean_c, trades_total


def calibrate_abstention_threshold(
    val_probs: np.ndarray,
    val_y: np.ndarray,
    min_coverage: float = 0.015,
    target_precision: float = 0.72,
    min_threshold: float = 0.54,
) -> float:
    """
    Sweep validation probability cutoffs (>= min_threshold=0.54) using chronological
    fold stability to select a calibrated abstention threshold without tail overfitting.
    """
    lo = max(0.50, float(min_threshold))
    candidates = np.round(np.linspace(lo, 0.88, 35), 3)
    min_trades = max(12 if len(val_y) >= 1500 else 5, int(len(val_y) * max(0.002, min_coverage)))
    passing_target: List[Tuple[float, float, float]] = []
    feasible: List[Tuple[float, float, float]] = []

    for thr in candidates:
        stats = _evaluate_probs(val_probs, val_y, float(thr))
        if stats["trades"] < min_trades or stats["coverage"] < min_coverage:
            continue
        lcb_p, _, _ = _blend_fold_precision(val_probs, val_y, float(thr))
        cov = stats["coverage"]
        feasible.append((lcb_p, cov, float(thr)))
        if lcb_p >= target_precision:
            passing_target.append((cov, lcb_p, float(thr)))

    if passing_target:
        passing_target.sort(key=lambda item: (item[0], item[1]), reverse=True)
        return round(passing_target[0][2], 3)

    if feasible:
        feasible.sort(key=lambda item: (round(item[0], 3), item[1]), reverse=True)
        return round(feasible[0][2], 3)

    sparse: List[Tuple[float, float, float]] = []
    for thr in candidates:
        stats = _evaluate_probs(val_probs, val_y, float(thr))
        if stats["trades"] >= 5:
            lcb_p, _, _ = _blend_fold_precision(val_probs, val_y, float(thr))
            sparse.append((lcb_p, stats["coverage"], float(thr)))
    if sparse:
        sparse.sort(key=lambda item: (round(item[0], 3), item[1]), reverse=True)
        return round(sparse[0][2], 3)

    return round(lo, 3)


@torch.no_grad()
def _predict_logits_and_mags(
    model: nn.Module,
    loader: DataLoader,
    device: torch.device,
) -> Tuple[np.ndarray, np.ndarray]:
    model.eval()
    all_logits: List[np.ndarray] = []
    all_mags: List[np.ndarray] = []
    for xb, _, _ in loader:
        xb = xb.to(device)
        logits, mags = model(xb)
        all_logits.append(logits.cpu().numpy())
        all_mags.append(mags.cpu().numpy().reshape(-1))
    if not all_logits:
        return np.zeros((0, len(SIGNAL_CLASSES)), dtype=np.float32), np.zeros((0,), dtype=np.float32)
    return np.concatenate(all_logits, axis=0), np.concatenate(all_mags, axis=0)


class _NumpyL2Logistic:
    """Lightweight L2-regularized binary logistic regression fallback when scikit-learn is absent."""

    def __init__(self, c_reg: float = 0.35, max_iter: int = 350, lr: float = 0.12) -> None:
        self.c_reg = float(c_reg)
        self.max_iter = int(max_iter)
        self.lr = float(lr)
        self.coef_: np.ndarray = np.zeros((1, 1), dtype=np.float64)
        self.intercept_: np.ndarray = np.zeros((1,), dtype=np.float64)

    @staticmethod
    def _sigmoid(z: np.ndarray) -> np.ndarray:
        zc = np.clip(z, -24.0, 24.0)
        return 1.0 / (1.0 + np.exp(-zc))

    def fit(self, X: np.ndarray, y: np.ndarray) -> "_NumpyL2Logistic":
        n, d = X.shape
        w = np.zeros(d, dtype=np.float64)
        b = float(np.log(max(float(y.mean()), 1e-3) / max(1.0 - float(y.mean()), 1e-3)))
        lam = 1.0 / max(self.c_reg * max(n, 1), 1e-6)
        for _ in range(self.max_iter):
            p = self._sigmoid(X @ w + b)
            err = p - y
            gw = (X.T @ err) / max(n, 1) + lam * w
            gb = float(err.mean())
            w -= self.lr * gw
            b -= self.lr * gb
        self.coef_ = w.reshape(1, -1)
        self.intercept_ = np.array([b], dtype=np.float64)
        return self

    def predict_proba(self, X: np.ndarray) -> np.ndarray:
        p1 = self._sigmoid(X @ self.coef_[0] + float(self.intercept_[0]))
        return np.stack([1.0 - p1, p1], axis=1)


def _fit_stage2_mlp(
    X_tr_scaled: np.ndarray,
    y_tr: np.ndarray,
    X_cal_scaled: np.ndarray,
    y_cal: np.ndarray,
    hidden_units: int = 24,
) -> Optional[Dict[str, Any]]:
    """Train a regularized 2-layer tanh Meta-MLP cleanly inside Stage-2 without overfitting."""
    if len(X_tr_scaled) < 40 or len(X_cal_scaled) < 15:
        return None
    torch.manual_seed(42)
    in_dim = X_tr_scaled.shape[1]
    l1 = nn.Linear(in_dim, hidden_units)
    l2 = nn.Linear(hidden_units, 1)
    net = nn.Sequential(l1, nn.Tanh(), nn.Dropout(0.25), l2)
    opt = torch.optim.AdamW(net.parameters(), lr=3e-3, weight_decay=4e-2)
    bce = nn.BCEWithLogitsLoss()

    x_tr_t = torch.from_numpy(X_tr_scaled.astype(np.float32))
    y_tr_t = torch.from_numpy(y_tr.astype(np.float32)).unsqueeze(1)
    x_cal_t = torch.from_numpy(X_cal_scaled.astype(np.float32))
    y_cal_t = torch.from_numpy(y_cal.astype(np.float32)).unsqueeze(1)

    best_loss = 1e9
    best_state = None
    for _ in range(90):
        net.train()
        opt.zero_grad()
        loss = bce(net(x_tr_t), y_tr_t)
        loss.backward()
        opt.step()
        net.eval()
        with torch.no_grad():
            c_loss = float(bce(net(x_cal_t), y_cal_t).item())
        if c_loss <= best_loss:
            best_loss = c_loss
            best_state = {
                "mlp_w1": l1.weight.detach().T.cpu().numpy().copy(),
                "mlp_b1": l1.bias.detach().cpu().numpy().copy(),
                "mlp_w2": l2.weight.detach().reshape(-1).cpu().numpy().copy(),
                "mlp_b2": float(l2.bias.detach().item()),
                "cal_bce": c_loss,
            }
    return best_state


def _score_stage2_mlp_batch(X_scaled: np.ndarray, mlp_weights: Dict[str, Any]) -> np.ndarray:
    h = np.tanh(X_scaled @ mlp_weights["mlp_w1"] + mlp_weights["mlp_b1"])
    z = np.clip(h @ mlp_weights["mlp_w2"] + float(mlp_weights["mlp_b2"]), -24.0, 24.0)
    return 1.0 / (1.0 + np.exp(-z))


def fit_stage2_meta_filter(
    raw_last_val: np.ndarray,
    val_probs: np.ndarray,
    val_mags: np.ndarray,
    y_val: np.ndarray,
    raw_last_test: np.ndarray,
    test_probs: np.ndarray,
    test_mags: np.ndarray,
    y_test: np.ndarray,
    stage1_threshold: float,
    min_meta_coverage: float = 0.004,
) -> Optional[Dict[str, Any]]:
    """
    Train an out-of-fold chronological Stage-2 Meta-Labeling Precision Stack on
    validation outputs (`55%` fit / `45%` threshold sweep), pairing linear L2
    logistic weights with a regularized 2-layer tanh Meta-MLP when it improves calibration.
    """
    if len(y_val) < 30:
        return None

    def _prep(raw_last: np.ndarray, probs: np.ndarray, mags: np.ndarray, y: np.ndarray, floor: float):
        p_sell = probs[:, 0]
        p_hold = probs[:, 1]
        p_buy = probs[:, 2]
        best_p = np.maximum(p_buy, p_sell)
        dir_cls = np.where(p_buy >= p_sell, 2, 0)
        cand = (best_p >= floor) & (best_p > p_hold)
        X_m = build_meta_feature_matrix(raw_last, probs, mags)
        y_bin = (dir_cls == y).astype(np.int64)
        return cand, best_p, p_hold, dir_cls, X_m, y_bin

    # Relax Stage-1 candidate floor so calibrated directional candidates populate cleanly
    stage1_floor = round(max(0.42, min(0.48, stage1_threshold - 0.12)), 3)
    split = int(len(y_val) * 0.55)
    cand_fit, bp_fit, ph_fit, _, X_fit, yb_fit = _prep(
        raw_last_val[:split], val_probs[:split], val_mags[:split], y_val[:split], stage1_floor
    )
    cand_cal, bp_cal, ph_cal, _, X_cal, yb_cal = _prep(
        raw_last_val[split:], val_probs[split:], val_mags[split:], y_val[split:], stage1_floor
    )

    if int(cand_fit.sum()) < 25:
        cand_fit = bp_fit > ph_fit
    if int(cand_fit.sum()) < 15:
        cand_fit = np.ones(split, dtype=bool)
    X_tr_m = X_fit[cand_fit]
    y_tr_m = yb_fit[cand_fit]
    if len(np.unique(y_tr_m)) < 2:
        X_tr_m = X_fit
        y_tr_m = yb_fit
        if len(np.unique(y_tr_m)) < 2:
            return None

    if int(cand_cal.sum()) < 10:
        cand_cal = bp_cal > ph_cal
    if int(cand_cal.sum()) < 5:
        cand_cal = np.ones(len(y_val) - split, dtype=bool)

    m_mean = X_tr_m.mean(axis=0).astype(np.float64)
    m_std = np.maximum(X_tr_m.std(axis=0), 1e-5).astype(np.float64)
    X_tr_sc = (X_tr_m - m_mean) / m_std
    X_cal_sc = (X_cal - m_mean) / m_std

    if SKLEARN_META_AVAILABLE and LogisticRegression is not None:
        clf = LogisticRegression(C=0.35, max_iter=500, random_state=42)
    else:
        clf = _NumpyL2Logistic(c_reg=0.35, max_iter=350)
    clf.fit(X_tr_sc, y_tr_m)

    cal_lin_probs = clf.predict_proba(X_cal_sc)[:, 1]
    lin_eps = np.clip(cal_lin_probs, 1e-6, 1.0 - 1e-6)
    lin_bce = float(-np.mean(yb_cal * np.log(lin_eps) + (1 - yb_cal) * np.log(1.0 - lin_eps)))

    # Fit optional nonlinear 2-layer tanh MLP and keep only if it improves cal-set log-loss
    mlp_weights = _fit_stage2_mlp(X_tr_sc, y_tr_m, X_cal_sc[cand_cal], yb_cal[cand_cal])
    use_mlp = False
    cal_win_probs = cal_lin_probs
    if mlp_weights is not None:
        cand_lin_eps = np.clip(cal_lin_probs[cand_cal], 1e-6, 1.0 - 1e-6)
        cand_lin_bce = float(-np.mean(yb_cal[cand_cal] * np.log(cand_lin_eps) + (1 - yb_cal[cand_cal]) * np.log(1.0 - cand_lin_eps)))
        if mlp_weights["cal_bce"] < cand_lin_bce - 1e-3:
            use_mlp = True
            cal_win_probs = _score_stage2_mlp_batch(X_cal_sc, mlp_weights)
        elif lin_bce < 0:
            pass

    def _predict_stage2(X_raw_m: np.ndarray) -> np.ndarray:
        sc = (X_raw_m - m_mean) / m_std
        if use_mlp and mlp_weights is not None:
            return _score_stage2_mlp_batch(sc, mlp_weights)
        return clf.predict_proba(sc)[:, 1]

    min_trades = max(6 if len(y_val[split:]) >= 500 else 3, int(len(y_val[split:]) * max(0.002, min_meta_coverage)))
    meta_thr = 0.52
    best_score = (-1.0, 0.0)
    thresholds = np.round(np.linspace(0.48, 0.84, 19), 3)
    half_cal = len(yb_cal) // 2
    for thr in thresholds:
        active = cand_cal & (cal_win_probs >= thr)
        trades = int(active.sum())
        if trades < min_trades:
            continue
        prec = float(yb_cal[active].mean())
        if half_cal >= 30 and int(active[:half_cal].sum()) >= 3 and int(active[half_cal:].sum()) >= 3:
            p1 = float(yb_cal[:half_cal][active[:half_cal]].mean())
            p2 = float(yb_cal[half_cal:][active[half_cal:]].mean())
            prec_lcb = 0.5 * (p1 + p2) - 0.5 * abs(p1 - p2)
        else:
            prec_lcb = prec
        cov = trades / float(max(1, len(y_val[split:])))
        if (round(prec_lcb, 3), cov) > best_score:
            best_score = (round(prec_lcb, 3), cov)
            meta_thr = float(thr)

    if best_score[0] < 0:
        for thr in np.round(np.linspace(0.45, 0.72, 14), 3):
            active = cand_cal & (cal_win_probs >= thr)
            trades = int(active.sum())
            if trades >= 2:
                prec = float(yb_cal[active].mean())
                cov = trades / float(max(1, len(y_val[split:])))
                if (round(prec, 3), cov) > best_score:
                    best_score = (round(prec, 3), cov)
                    meta_thr = float(thr)

    cand_val_all, _, _, _, X_val_all, yb_val_all = _prep(raw_last_val, val_probs, val_mags, y_val, stage1_floor)
    val_all_probs = _predict_stage2(X_val_all)
    val_active = cand_val_all & (val_all_probs >= meta_thr)
    val_meta_prec = float(yb_val_all[val_active].mean()) if val_active.any() else 0.0

    cand_te, _, _, dir_te, X_te_m, yb_te = _prep(raw_last_test, test_probs, test_mags, y_test, stage1_floor)
    te_probs = _predict_stage2(X_te_m)
    te_active = cand_te & (te_probs >= meta_thr)
    te_trades = int(te_active.sum())
    te_cov = te_trades / float(max(1, len(y_test)))
    if te_trades > 0:
        te_prec = float(yb_te[te_active].mean())
        te_res = te_active & (y_test != 1)
        te_dir_win = float((dir_te[te_res] == y_test[te_res]).mean()) if te_res.any() else te_prec
    else:
        te_prec = 0.0
        te_dir_win = 0.0

    out: Dict[str, Any] = {
        "feature_names": list(META_FEATURE_NAMES),
        "mean": [round(float(v), 6) for v in m_mean.tolist()],
        "std": [round(float(v), 6) for v in m_std.tolist()],
        "coef": [round(float(v), 6) for v in clf.coef_[0].tolist()],
        "intercept": round(float(clf.intercept_[0]), 6),
        "stage2_type": "mlp_2layer" if use_mlp else "linear_l2",
        "stage1_floor": stage1_floor,
        "threshold": meta_thr,
        "val_meta_precision": round(val_meta_prec, 4),
        "test_meta_setup_precision": round(te_prec, 4),
        "test_meta_directional_win_rate": round(te_dir_win, 4),
        "test_meta_coverage": round(te_cov, 4),
        "test_meta_trades": te_trades,
    }
    if use_mlp and mlp_weights is not None:
        out["mlp_w1"] = [[round(float(v), 6) for v in row] for row in mlp_weights["mlp_w1"].tolist()]
        out["mlp_b1"] = [round(float(v), 6) for v in mlp_weights["mlp_b1"].tolist()]
        out["mlp_w2"] = [round(float(v), 6) for v in mlp_weights["mlp_w2"].tolist()]
        out["mlp_b2"] = round(float(mlp_weights["mlp_b2"]), 6)
    return out


@torch.no_grad()
def _compute_permutation_importances(
    model: nn.Module,
    X_val: np.ndarray,
    y_val: np.ndarray,
    device: torch.device,
    max_samples: int = 800,
) -> List[Dict[str, Any]]:
    """Estimate feature importance cleanly by permutation sensitivity on validation data."""
    n = min(len(X_val), max_samples)
    if n < 10:
        return [{"name": ML_FEATURE_NAMES[i], "importance": round(1.0 / ML_FEATURE_DIM, 4)} for i in range(6)]

    rng = np.random.default_rng(42)
    sub_idx = rng.choice(len(X_val), size=n, replace=False) if len(X_val) > n else np.arange(n)
    x_sub = X_val[sub_idx].copy()
    y_sub = y_val[sub_idx]

    model.eval()
    x_t = torch.from_numpy(x_sub).to(device)
    base_probs = torch.softmax(model(x_t)[0], dim=1).cpu().numpy()
    base_acc = float((np.argmax(base_probs, axis=1) == y_sub).mean())

    drops = np.zeros(ML_FEATURE_DIM, dtype=np.float64)
    for col in range(ML_FEATURE_DIM):
        x_perm = x_sub.copy()
        perm = rng.permutation(n)
        x_perm[:, :, col] = x_perm[perm, :, col]
        p_probs = torch.softmax(model(torch.from_numpy(x_perm).to(device))[0], dim=1).cpu().numpy()
        p_acc = float((np.argmax(p_probs, axis=1) == y_sub).mean())
        drops[col] = max(0.0005, base_acc - p_acc)

    norm = drops / max(float(drops.sum()), 1e-8)
    ranked = sorted(range(ML_FEATURE_DIM), key=lambda i: norm[i], reverse=True)
    return [
        {"name": ML_FEATURE_NAMES[i], "importance": round(float(norm[i]), 4)}
        for i in ranked[:8]
    ]


def export_signal_onnx(
    model: nn.Module,
    out_onnx_path: Path,
    seq_len: int = 24,
    temperature: float = 1.0,
) -> Path:
    """Export calibrated signal network to CPU ONNX with dynamic batch axis."""
    out_onnx_path = Path(out_onnx_path)
    out_onnx_path.parent.mkdir(parents=True, exist_ok=True)
    cpu_backbone = model.to("cpu").eval()
    cpu_model = _CalibratedSignalWrapper(cpu_backbone, temperature=temperature).eval()
    dummy = torch.randn(1, seq_len, ML_FEATURE_DIM, dtype=torch.float32)

    export_kwargs: Dict[str, Any] = {
        "input_names": ["features"],
        "output_names": ["signal_logits", "magnitude_pct"],
        "dynamic_axes": {
            "features": {0: "batch"},
            "signal_logits": {0: "batch"},
            "magnitude_pct": {0: "batch"},
        },
        "opset_version": 14,
    }
    try:
        torch.onnx.export(cpu_model, dummy, str(out_onnx_path), dynamo=False, **export_kwargs)
    except TypeError:
        torch.onnx.export(cpu_model, dummy, str(out_onnx_path), **export_kwargs)
    return out_onnx_path


def train_signal_ensemble(
    output_dir: Path | str = "agent/trading/models",
    series_map: Optional[Dict[Tuple[str, str, str], pd.DataFrame]] = None,
    symbols: Sequence[str] = KUBERA_SIGNAL_YFINANCE_SYMBOLS,
    timeframes: Optional[Sequence[str]] = None,
    preset: str = "high_snr",
    market_focus: str = "all",
    include_binance: bool = False,
    seq_len: int = 24,
    lookforward: int = 12,
    take_profit_r: float = 1.8,
    stop_loss_r: float = 1.0,
    min_risk_pct: float = 0.0020,
    hidden_dim: int = 192,
    epochs: int = 35,
    batch_size: int = 256,
    lr: float = 8e-4,
    dropout: float = 0.30,
    class_weight_power: float = 0.0,
    label_smoothing: float = 0.03,
    target_precision: float = 0.65,
    min_coverage: float = 0.015,
    min_meta_coverage: float = 0.004,
    min_threshold: float = 0.54,
    stride: int = 1,
    max_samples_per_series: Optional[int] = 2500,
) -> Dict[str, Any]:
    """End-to-end training, Bayes calibration, Stage-2 Meta-Labeling, OOS evaluation, and ONNX export."""
    out_dir = Path(output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    active_tfs = list(timeframes) if timeframes is not None else list(TIMEFRAME_PRESETS.get(preset, DEFAULT_TIMEFRAMES))
    focused_symbols = filter_symbols_by_market(symbols, market_focus=market_focus)

    if series_map is None:
        series_map = fetch_multi_market_frames(
            symbols=focused_symbols,
            timeframes=active_tfs,
            include_binance=(include_binance and market_focus in ("all", "crypto")),
        )
    if not series_map:
        raise ValueError("No OHLCV series available for training.")

    ds = build_signal_dataset(
        series_map=series_map,
        seq_len=seq_len,
        lookforward=lookforward,
        take_profit_r=take_profit_r,
        stop_loss_r=stop_loss_r,
        min_risk_pct=min_risk_pct,
        stride=stride,
        max_samples_per_series=max_samples_per_series,
    )

    train_ds = TensorDataset(
        torch.from_numpy(ds["X_train"]),
        torch.from_numpy(ds["y_train"]),
        torch.from_numpy(ds["mag_train"]),
    )
    val_ds = TensorDataset(
        torch.from_numpy(ds["X_val"]),
        torch.from_numpy(ds["y_val"]),
        torch.from_numpy(ds["mag_val"]),
    )
    test_ds = TensorDataset(
        torch.from_numpy(ds["X_test"]),
        torch.from_numpy(ds["y_test"]),
        torch.from_numpy(ds["mag_test"]),
    )

    train_loader = DataLoader(train_ds, batch_size=batch_size, shuffle=True)
    val_loader = DataLoader(val_ds, batch_size=batch_size, shuffle=False)
    test_loader = DataLoader(test_ds, batch_size=batch_size, shuffle=False)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = KuberaTemporalSignalNet(
        in_dim=ML_FEATURE_DIM,
        hidden_dim=hidden_dim,
        num_classes=len(SIGNAL_CLASSES),
        dropout=dropout,
    ).to(device)

    cls_weights = _compute_class_weights(ds["y_train"], len(SIGNAL_CLASSES), power=class_weight_power)
    if cls_weights is not None:
        cls_weights = cls_weights.to(device)
    ce_loss_fn = nn.CrossEntropyLoss(weight=cls_weights, label_smoothing=label_smoothing)
    mag_loss_fn = nn.HuberLoss(delta=1.5)

    optimizer = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=2e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, epochs))

    best_score = -1e9
    best_ckpt = out_dir / "kubera_signal_best.pt"
    nll_eval_fn = nn.CrossEntropyLoss()

    for epoch in range(1, epochs + 1):
        model.train()
        total_loss = 0.0
        steps = 0
        for xb, yb, mb in train_loader:
            xb = xb.to(device)
            yb = yb.to(device)
            mb = mb.to(device).unsqueeze(1)
            optimizer.zero_grad()
            logits, mag_pred = model(xb)
            loss = ce_loss_fn(logits, yb) + 0.25 * mag_loss_fn(mag_pred, mb)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            optimizer.step()
            total_loss += float(loss.item())
            steps += 1
        scheduler.step()

        val_logits, _ = _predict_logits_and_mags(model, val_loader, device)
        val_probs = _softmax_np(val_logits, temp=1.0)
        val_stats = _evaluate_probs(val_probs, ds["y_val"], threshold=0.55)
        val_nll = float(
            nll_eval_fn(torch.from_numpy(val_logits), torch.from_numpy(ds["y_val"])).item()
        )
        # Empirical-Bayes shrinkage prevents lucky tiny-sample precision spikes from winning checkpoints
        n_tr = float(val_stats["trades"])
        base_bal = val_stats["balanced_accuracy"]
        shrunk_prec = ((val_stats["setup_precision"] * n_tr + 15.0 * base_bal) / (n_tr + 15.0)) if n_tr >= 5 else base_bal
        lcb_p, _, _ = _blend_fold_precision(val_probs, ds["y_val"], threshold=0.55)
        composite = -val_nll + 0.30 * shrunk_prec + 0.20 * lcb_p + 0.15 * base_bal
        avg_loss = total_loss / max(1, steps)
        logger.info(
            f"Epoch {epoch}/{epochs} | loss={avg_loss:.4f} val_nll={val_nll:.4f} | "
            f"val_acc={val_stats['accuracy']:.3f} bal={val_stats['balanced_accuracy']:.3f} "
            f"prec@55={val_stats['setup_precision']:.3f} cov={val_stats['coverage']:.3f}"
        )
        if composite >= best_score:
            best_score = composite
            torch.save(model.state_dict(), best_ckpt)

    if best_ckpt.exists():
        model.load_state_dict(torch.load(best_ckpt, map_location=device, weights_only=True))

    # Post-hoc temperature scaling + threshold calibration strictly on validation set
    val_logits, val_mags = _predict_logits_and_mags(model, val_loader, device)
    cal_temp = fit_validation_temperature(val_logits, ds["y_val"])
    val_probs = _softmax_np(val_logits, temp=cal_temp)
    recommended_thr = calibrate_abstention_threshold(
        val_probs,
        ds["y_val"],
        min_coverage=min_coverage,
        target_precision=target_precision,
        min_threshold=min_threshold,
    )
    cal_val_stats = _evaluate_probs(val_probs, ds["y_val"], threshold=recommended_thr)

    test_logits, test_mags = _predict_logits_and_mags(model, test_loader, device)
    test_probs = _softmax_np(test_logits, temp=cal_temp)
    test_stats = _evaluate_probs(test_probs, ds["y_test"], threshold=recommended_thr)

    # Stage-2 Out-of-Fold Meta-Labeling Precision Stack (fitted & thresholded strictly inside val)
    meta_filter = fit_stage2_meta_filter(
        raw_last_val=ds["raw_last_val"],
        val_probs=val_probs,
        val_mags=val_mags,
        y_val=ds["y_val"],
        raw_last_test=ds["raw_last_test"],
        test_probs=test_probs,
        test_mags=test_mags,
        y_test=ds["y_test"],
        stage1_threshold=recommended_thr,
        min_meta_coverage=min_meta_coverage,
    )

    tr_counts = np.bincount(ds["y_train"], minlength=len(SIGNAL_CLASSES))
    tr_total = max(int(tr_counts.sum()), 1)
    class_dist = {name: round(int(tr_counts[i]) / tr_total, 4) for i, name in enumerate(SIGNAL_CLASSES)}

    top_features = _compute_permutation_importances(model, ds["X_val"], ds["y_val"], device)
    param_count = int(sum(p.numel() for p in model.parameters()))

    onnx_path = export_signal_onnx(
        model, out_dir / "kubera_signal_ensemble.onnx", seq_len=seq_len, temperature=cal_temp
    )

    onnx_verified = False
    if ORT_AVAILABLE and ort is not None:
        sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
        in_name = sess.get_inputs()[0].name
        sample_in = ds["X_test"][: min(4, len(ds["X_test"]))].astype(np.float32)
        out_tensors = sess.run(None, {in_name: sample_in})
        onnx_verified = out_tensors[0].shape[1] == len(SIGNAL_CLASSES)

    test_exp_r = round(
        test_stats["setup_precision"] * take_profit_r - (1.0 - test_stats["setup_precision"]) * stop_loss_r, 4
    ) if test_stats["trades"] > 0 else 0.0
    meta_exp_r = (
        round(
            meta_filter["test_meta_setup_precision"] * take_profit_r
            - (1.0 - meta_filter["test_meta_setup_precision"]) * stop_loss_r,
            4,
        )
        if meta_filter and meta_filter.get("test_meta_trades", 0) > 0
        else None
    )

    meta = {
        "model_name": "Kubera-Signal-Ensemble",
        "trainer_version": 3,
        "trainer_revision": "3.2-market-snr-nonlinear",
        "preset": preset,
        "market_focus": market_focus,
        "timeframes": active_tfs,
        "architecture": "MultiScaleConv1D+2xGRU+AttnSkip+Stage2MetaMLP",
        "param_count": param_count,
        "seq_len": seq_len,
        "feature_dim": ML_FEATURE_DIM,
        "feature_names": ML_FEATURE_NAMES,
        "feature_mean": [round(float(v), 6) for v in ds["feature_mean"].tolist()],
        "feature_std": [round(float(v), 6) for v in ds["feature_std"].tolist()],
        "signal_classes": list(SIGNAL_CLASSES),
        "class_distribution": class_dist,
        "lookforward": lookforward,
        "take_profit_r": take_profit_r,
        "stop_loss_r": stop_loss_r,
        "min_risk_pct": min_risk_pct,
        "calibration_temperature": cal_temp,
        "train_samples": int(len(ds["y_train"])),
        "val_samples": int(len(ds["y_val"])),
        "test_samples": int(len(ds["y_test"])),
        "recommended_threshold": recommended_thr,
        "val_accuracy": cal_val_stats["accuracy"],
        "val_setup_precision": cal_val_stats["setup_precision"],
        "val_directional_win_rate": cal_val_stats["directional_win_rate"],
        "val_coverage": cal_val_stats["coverage"],
        "test_accuracy": test_stats["accuracy"],
        "test_balanced_accuracy": test_stats["balanced_accuracy"],
        "test_setup_precision": test_stats["setup_precision"],
        "test_directional_win_rate": test_stats["directional_win_rate"],
        "test_expectancy_r": test_exp_r,
        "test_coverage": test_stats["coverage"],
        "test_trades": test_stats["trades"],
        "meta_expectancy_r": meta_exp_r,
        "meta_filter": meta_filter,
        "top_features": top_features,
        "onnx_file": onnx_path.name,
        "pt_file": best_ckpt.name if best_ckpt.exists() else None,
        "onnx_verified": onnx_verified,
        "trained_at": int(time.time()),
    }
    meta_path = out_dir / "kubera_signal_meta.json"
    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    meta_log = (
        f" | Meta Precision={meta_filter['test_meta_setup_precision']:.3f} "
        f"MetaDirWin={meta_filter['test_meta_directional_win_rate']:.3f} "
        f"(Cov={meta_filter['test_meta_coverage']:.3f} @ thr={meta_filter['threshold']})"
        if meta_filter else ""
    )
    logger.info(
        f"Training complete ({param_count:,} params, T={cal_temp}) | Test OOS Acc={test_stats['accuracy']:.3f} "
        f"| Setup Precision={test_stats['setup_precision']:.3f} DirWin={test_stats['directional_win_rate']:.3f} "
        f"(Cov={test_stats['coverage']:.3f} @ thr={recommended_thr}){meta_log}"
    )
    return meta


def main(argv: Optional[Sequence[str]] = None) -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(name)s - %(levelname)s - %(message)s")
    parser = argparse.ArgumentParser(description="Train multi-stock Kubera Signal Ensemble ONNX.")
    parser.add_argument("--output-dir", default="agent/trading/models")
    parser.add_argument("--preset", choices=list(TIMEFRAME_PRESETS.keys()), default="all")
    parser.add_argument("--market-focus", choices=list(MARKET_FOCUS_CHOICES), default="all")
    parser.add_argument("--timeframes", nargs="+", default=None)
    parser.add_argument("--include-binance", action="store_true")
    parser.add_argument("--seq-len", type=int, default=24)
    parser.add_argument("--lookforward", type=int, default=12)
    parser.add_argument("--take-profit-r", type=float, default=1.8)
    parser.add_argument("--stop-loss-r", type=float, default=1.0)
    parser.add_argument("--min-risk-pct", type=float, default=0.0020)
    parser.add_argument("--hidden-dim", type=int, default=192)
    parser.add_argument("--epochs", type=int, default=35)
    parser.add_argument("--batch-size", type=int, default=256)
    parser.add_argument("--lr", type=float, default=8e-4)
    parser.add_argument("--dropout", type=float, default=0.30)
    parser.add_argument("--class-weight-power", type=float, default=0.0)
    parser.add_argument("--label-smoothing", type=float, default=0.03)
    parser.add_argument("--target-precision", type=float, default=0.65)
    parser.add_argument("--min-coverage", type=float, default=0.015)
    parser.add_argument("--min-meta-coverage", type=float, default=0.004)
    parser.add_argument("--min-threshold", type=float, default=0.54)
    parser.add_argument("--stride", type=int, default=1)
    parser.add_argument("--max-samples-per-series", type=int, default=2500)
    args = parser.parse_args(argv)

    meta = train_signal_ensemble(
        output_dir=args.output_dir,
        timeframes=args.timeframes,
        preset=args.preset,
        market_focus=args.market_focus,
        include_binance=args.include_binance,
        seq_len=args.seq_len,
        lookforward=args.lookforward,
        take_profit_r=args.take_profit_r,
        stop_loss_r=args.stop_loss_r,
        min_risk_pct=args.min_risk_pct,
        hidden_dim=args.hidden_dim,
        epochs=args.epochs,
        batch_size=args.batch_size,
        lr=args.lr,
        dropout=args.dropout,
        class_weight_power=args.class_weight_power,
        label_smoothing=args.label_smoothing,
        target_precision=args.target_precision,
        min_coverage=args.min_coverage,
        min_meta_coverage=args.min_meta_coverage,
        min_threshold=args.min_threshold,
        stride=args.stride,
        max_samples_per_series=args.max_samples_per_series,
    )
    print(json.dumps(meta, indent=2))


if __name__ == "__main__":
    main()
