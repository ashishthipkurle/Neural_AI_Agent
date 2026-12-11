"""
Real OHLCV Chart Dataset Builder (yfinance + Binance ccxt -> mplfinance / Matplotlib).

Pipeline:
    1. Fetch historical OHLCV bars from yfinance (US / Indian stocks & indices)
       and/or Binance via ccxt (crypto pairs).
    2. Slide 30-candle windows across each series and label BOTH:
       - Candlestick pattern (TA-Lib CDL* when available, pure-Python geometric fallback)
       - Forward-return trading signal (BUY / HOLD / SELL over `forward_bars`)
    3. Render crisp square chart images (>=128x128, default 224x224) using mplfinance
       when installed or an Agg matplotlib OHLC renderer fallback, with realistic
       dark/light themes, volume strips, and moving-average variations.
    4. Split strictly chronologically (train / val / test) with embargo gaps so no
       overlapping bars leak across splits, writing `manifest.csv` + `dataset_meta.json`.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import logging
import os
import random
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import matplotlib
matplotlib.use("Agg")  # Non-interactive backend for headless / worker execution
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle
import numpy as np
import pandas as pd
from PIL import Image

from agent.trading.candlestick_patterns import (
    PATTERN_CLASSES,
    SIGNAL_CLASSES,
    TALIB_AVAILABLE,
    compute_forward_signal,
    compute_triple_barrier_signal,
    detect_window_pattern,
)

try:
    import mplfinance as mpf  # type: ignore
    MPLFINANCE_AVAILABLE = True
except ImportError:
    mpf = None
    MPLFINANCE_AVAILABLE = False

try:
    import ccxt  # type: ignore
    CCXT_AVAILABLE = True
except ImportError:
    ccxt = None
    CCXT_AVAILABLE = False

try:
    import yfinance as yf  # type: ignore
    YFINANCE_AVAILABLE = True
except ImportError:
    yf = None
    YFINANCE_AVAILABLE = False

logger = logging.getLogger("ChartDatasetBuilder")

DEFAULT_YFINANCE_SYMBOLS: List[str] = [
    "SPY", "QQQ", "IWM", "DIA",
    "AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "META", "GOOGL", "AMD", "NFLX", "JPM",
    "^NSEI", "^NSEBANK", "RELIANCE.NS", "TCS.NS", "HDFCBANK.NS", "INFY.NS", "ICICIBANK.NS", "SBIN.NS",
    "BTC-USD", "ETH-USD",
]

DEFAULT_BINANCE_SYMBOLS: List[str] = [
    "BTC/USDT", "ETH/USDT", "SOL/USDT", "BNB/USDT", "XRP/USDT", "ADA/USDT",
]


def _normalize_ohlcv_df(df: pd.DataFrame) -> pd.DataFrame:
    """Normalize DataFrame index (UTC DatetimeIndex) and Open/High/Low/Close/Volume columns."""
    if df is None or df.empty:
        return pd.DataFrame()
    work = df.copy()
    if isinstance(work.columns, pd.MultiIndex):
        work.columns = [str(col[0]) for col in work.columns]
    col_map = {}
    for col in work.columns:
        low = str(col).strip().lower()
        if low in ("open", "high", "low", "close", "volume"):
            col_map[col] = low.capitalize()
    work = work.rename(columns=col_map)
    for req in ("Open", "High", "Low", "Close"):
        if req not in work.columns:
            return pd.DataFrame()
    if "Volume" not in work.columns:
        work["Volume"] = 1.0
    work = work[["Open", "High", "Low", "Close", "Volume"]].dropna()
    work = work[(work["High"] >= work["Low"]) & (work["Close"] > 0) & (work["Open"] > 0)]
    if not isinstance(work.index, pd.DatetimeIndex):
        work.index = pd.to_datetime(work.index, utc=True, errors="coerce")
    else:
        if work.index.tz is None:
            work.index = work.index.tz_localize("UTC")
        else:
            work.index = work.index.tz_convert("UTC")
    work = work[~work.index.isna()]
    work = work[~work.index.duplicated(keep="last")].sort_index()
    return work


def fetch_yfinance_ohlcv(
    symbol: str,
    interval: str = "1h",
    period: Optional[str] = None,
) -> pd.DataFrame:
    """Fetch OHLCV candles from Yahoo Finance (`yfinance`)."""
    if not YFINANCE_AVAILABLE or yf is None:
        logger.warning("yfinance is not installed; skipping yfinance fetch.")
        return pd.DataFrame()
    if period is None:
        if interval in ("1m",):
            period = "7d"
        elif interval in ("5m", "15m", "30m"):
            period = "60d"
        elif interval in ("1h", "60m"):
            period = "730d"
        else:
            period = "5y"
    try:
        ticker = yf.Ticker(symbol)
        hist = ticker.history(period=period, interval=interval, auto_adjust=True)
        return _normalize_ohlcv_df(hist)
    except Exception as exc:
        logger.warning(f"yfinance fetch failed for {symbol} ({interval}): {exc}")
        return pd.DataFrame()


def fetch_binance_ohlcv_ccxt(
    symbol: str = "BTC/USDT",
    timeframe: str = "1h",
    total_bars: int = 3000,
    exchange_id: str = "binance",
) -> pd.DataFrame:
    """Fetch historical OHLCV candles from Binance (or `exchange_id`) using `ccxt`."""
    if not CCXT_AVAILABLE or ccxt is None:
        logger.warning("ccxt is not installed; skipping Binance ccxt fetch (pip install ccxt to enable).")
        return pd.DataFrame()
    try:
        ex_cls = getattr(ccxt, exchange_id)
        ex = ex_cls({"enableRateLimit": True})
        tf_ms = int(ex.parse_timeframe(timeframe)) * 1000
        now_ms = ex.milliseconds()
        since = now_ms - int(total_bars) * tf_ms
        all_rows: List[List[Any]] = []
        while len(all_rows) < total_bars and since < now_ms:
            batch = ex.fetch_ohlcv(symbol, timeframe=timeframe, since=since, limit=min(1000, total_bars - len(all_rows)))
            if not batch:
                break
            all_rows.extend(batch)
            last_ts = int(batch[-1][0])
            if last_ts < since:
                break
            since = last_ts + tf_ms
            if len(batch) < 10:
                break
            time.sleep(max(0.1, getattr(ex, "rateLimit", 200) / 1000.0))
        if not all_rows:
            return pd.DataFrame()
        df = pd.DataFrame(all_rows, columns=["Timestamp", "Open", "High", "Low", "Close", "Volume"])
        df["Timestamp"] = pd.to_datetime(df["Timestamp"], unit="ms", utc=True)
        df = df.set_index("Timestamp")
        return _normalize_ohlcv_df(df)
    except Exception as exc:
        logger.warning(f"ccxt ({exchange_id}) fetch failed for {symbol} ({timeframe}): {exc}")
        return pd.DataFrame()


def _theme_config(theme: str) -> Dict[str, Any]:
    if theme == "kubera_light":
        # Exact Kubera Desktop Chart Canvas palette (CandleChart.tsx)
        return {
            "bg": "#ffffff",
            "grid": "#eceef6",
            "up": "#0f9d74",
            "down": "#e5484d",
            "ema": "#7c4dff",
            "vol_up": "#99e2cb",
            "vol_down": "#f6b4b7",
            "mpf_style": "yahoo",
            "prefer_mpf": False,
        }
    if theme == "light":
        return {
            "bg": "#ffffff",
            "grid": "#e6e9ef",
            "up": "#089981",
            "down": "#f23645",
            "ema": "#2962ff",
            "vol_up": "#a5dcd3",
            "vol_down": "#f7b5bb",
            "mpf_style": "yahoo",
            "prefer_mpf": True,
        }
    return {
        "bg": "#131722",
        "grid": "#1e222d",
        "up": "#26a69a",
        "down": "#ef5350",
        "ema": "#2962ff",
        "vol_up": "#1c5a57",
        "vol_down": "#6e2e30",
        "mpf_style": "nightclouds",
        "prefer_mpf": True,
    }


def render_candle_window(
    window_df: pd.DataFrame,
    out_path: Path,
    image_size: int = 224,
    theme: str = "dark",
    show_volume: bool = True,
    show_ema: bool = False,
    prefer_mplfinance: bool = True,
) -> Path:
    """
    Render a window of candles (e.g., 30 bars) to an exact square PNG (`image_size >= 128`).
    Uses `mplfinance` when installed or falls back cleanly to Agg `matplotlib` OHLC patches.
    """
    image_size = max(128, int(image_size))
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    cfg = _theme_config(theme)

    if prefer_mplfinance and cfg.get("prefer_mpf", True) and MPLFINANCE_AVAILABLE and mpf is not None:
        try:
            mc = mpf.make_marketcolors(
                up=cfg["up"],
                down=cfg["down"],
                edge="inherit",
                wick="inherit",
                volume="inherit",
            )
            style = mpf.make_mpf_style(
                base_mpf_style=cfg["mpf_style"],
                marketcolors=mc,
                facecolor=cfg["bg"],
                figcolor=cfg["bg"],
                gridcolor=cfg["grid"],
                gridstyle="-",
            )
            dpi = 100
            inches = image_size / float(dpi)
            plot_kw: Dict[str, Any] = {
                "type": "candle",
                "style": style,
                "volume": bool(show_volume and float(window_df["Volume"].sum()) > 0),
                "axisoff": True,
                "figsize": (inches, inches),
                "tight_layout": True,
                "scale_padding": {"left": 0.04, "right": 0.04, "top": 0.06, "bottom": 0.06},
                "savefig": {"fname": str(out_path), "dpi": dpi, "pad_inches": 0.0},
            }
            if show_ema and len(window_df) >= 9:
                plot_kw["mav"] = (9,)
            mpf.plot(window_df, **plot_kw)
            with Image.open(out_path) as im:
                if im.size != (image_size, image_size) or im.mode != "RGB":
                    im.convert("RGB").resize((image_size, image_size), Image.Resampling.BICUBIC).save(out_path, "PNG")
            return out_path
        except Exception as exc:
            logger.debug(f"mplfinance render fallback to matplotlib ({exc})")

    # Matplotlib OHLC candlestick fallback (identical crisp styling at exact pixel size)
    has_vol = bool(show_volume and float(window_df["Volume"].sum()) > 0)
    dpi = 100
    inches = image_size / float(dpi)
    fig = plt.figure(figsize=(inches, inches), dpi=dpi, facecolor=cfg["bg"])
    if has_vol:
        gs = fig.add_gridspec(4, 1, hspace=0.04, left=0.02, right=0.98, top=0.97, bottom=0.03)
        ax_price = fig.add_subplot(gs[:3, 0])
        ax_vol = fig.add_subplot(gs[3, 0], sharex=ax_price)
    else:
        ax_price = fig.add_axes([0.02, 0.03, 0.96, 0.94])
        ax_vol = None

    ax_price.set_facecolor(cfg["bg"])
    ax_price.grid(True, color=cfg["grid"], linewidth=0.45, alpha=0.55)
    ax_price.set_xticks([])
    ax_price.set_yticks([])
    for spine in ax_price.spines.values():
        spine.set_visible(False)

    opens = window_df["Open"].to_numpy(dtype=float)
    highs = window_df["High"].to_numpy(dtype=float)
    lows = window_df["Low"].to_numpy(dtype=float)
    closes = window_df["Close"].to_numpy(dtype=float)
    vols = window_df["Volume"].to_numpy(dtype=float)
    n = len(closes)

    lo_p, hi_p = float(np.min(lows)), float(np.max(highs))
    pad = max((hi_p - lo_p) * 0.06, hi_p * 1e-4)
    min_body = max((hi_p - lo_p) * 0.008, 1e-9)

    for idx in range(n):
        o, h, l, c = opens[idx], highs[idx], lows[idx], closes[idx]
        color = cfg["up"] if c >= o else cfg["down"]
        ax_price.vlines(idx, l, h, color=color, linewidth=1.1, zorder=2)
        bot = min(o, c)
        height = max(abs(c - o), min_body)
        rect = Rectangle((idx - 0.34, bot), 0.68, height, facecolor=color, edgecolor=color, linewidth=0.6, zorder=3)
        ax_price.add_patch(rect)

    if show_ema and n >= 9:
        ema = pd.Series(closes).ewm(span=9, adjust=False).mean().to_numpy()
        ax_price.plot(np.arange(n), ema, color=cfg["ema"], linewidth=1.1, alpha=0.85, zorder=4)

    ax_price.set_xlim(-0.8, n - 0.2)
    ax_price.set_ylim(lo_p - pad, hi_p + pad)

    if ax_vol is not None:
        ax_vol.set_facecolor(cfg["bg"])
        ax_vol.set_xticks([])
        ax_vol.set_yticks([])
        for spine in ax_vol.spines.values():
            spine.set_visible(False)
        v_colors = [cfg["vol_up"] if closes[i] >= opens[i] else cfg["vol_down"] for i in range(n)]
        ax_vol.bar(np.arange(n), vols, width=0.68, color=v_colors, align="center")
        ax_vol.set_xlim(-0.8, n - 0.2)

    fig.savefig(str(out_path), dpi=dpi, facecolor=cfg["bg"])
    plt.close(fig)

    with Image.open(out_path) as im:
        if im.size != (image_size, image_size) or im.mode != "RGB":
            im.convert("RGB").resize((image_size, image_size), Image.Resampling.BICUBIC).save(out_path, "PNG")
    return out_path


def _sanitize_symbol_name(symbol: str) -> str:
    return "".join(ch if ch.isalnum() else "_" for ch in symbol).strip("_").lower()


def _trailing_atr(
    highs: np.ndarray,
    lows: np.ndarray,
    closes: np.ndarray,
    end_idx: int,
    period: int = 14,
) -> float:
    """Compute average true range over the trailing `period` bars ending at `end_idx - 1`."""
    start = max(1, end_idx - period)
    if end_idx <= start:
        return 0.0
    trs = np.maximum.reduce([
        highs[start:end_idx] - lows[start:end_idx],
        np.abs(highs[start:end_idx] - closes[start - 1 : end_idx - 1]),
        np.abs(lows[start:end_idx] - closes[start - 1 : end_idx - 1]),
    ])
    return float(np.mean(trs)) if len(trs) > 0 else 0.0


def extract_labeled_windows_from_df(
    df: pd.DataFrame,
    symbol: str,
    timeframe: str,
    source: str,
    window_size: int = 30,
    forward_bars: int = 8,
    stride: int = 1,
    signal_threshold_pct: float = 0.008,
    labeling_mode: str = "triple_barrier",
    take_profit_r: float = 2.0,
    stop_loss_r: float = 1.0,
) -> List[Dict[str, Any]]:
    """
    Create sliding-window metadata records (without rendering yet so split embargo &
    train class-balancing happen strictly before disk rendering).
    Supports `labeling_mode='triple_barrier'` (+2R target before -1R stop) or `'forward_return'`.
    """
    if df is None or len(df) < window_size + forward_bars + 2:
        return []

    opens = df["Open"].to_numpy(dtype=np.float64)
    highs = df["High"].to_numpy(dtype=np.float64)
    lows = df["Low"].to_numpy(dtype=np.float64)
    closes = df["Close"].to_numpy(dtype=np.float64)
    records: List[Dict[str, Any]] = []

    max_end = len(df) - forward_bars
    for end_idx in range(window_size, max_end + 1, max(1, stride)):
        start_idx = end_idx - window_size
        pat = detect_window_pattern(
            opens[start_idx:end_idx],
            highs[start_idx:end_idx],
            lows[start_idx:end_idx],
            closes[start_idx:end_idx],
        )
        if labeling_mode == "triple_barrier":
            atr_val = _trailing_atr(highs, lows, closes, end_idx, period=14)
            sig, fwd_ret = compute_triple_barrier_signal(
                entry_close=float(closes[end_idx - 1]),
                future_highs=highs[end_idx:end_idx + forward_bars],
                future_lows=lows[end_idx:end_idx + forward_bars],
                future_closes=closes[end_idx:end_idx + forward_bars],
                atr=atr_val,
                take_profit_r=take_profit_r,
                stop_loss_r=stop_loss_r,
                min_risk_pct=max(0.004, signal_threshold_pct * 0.65),
            )
        else:
            sig, fwd_ret = compute_forward_signal(
                entry_close=float(closes[end_idx - 1]),
                future_closes=closes[end_idx:end_idx + forward_bars],
                threshold_pct=signal_threshold_pct,
            )
        end_ts = df.index[end_idx - 1]
        records.append({
            "symbol": symbol,
            "timeframe": timeframe,
            "source": source,
            "start_idx": start_idx,
            "end_idx": end_idx,
            "end_timestamp": end_ts.isoformat(),
            "end_epoch": float(end_ts.timestamp()),
            "pattern_label": pat,
            "signal_label": sig,
            "forward_return": round(float(fwd_ret), 6),
        })
    return records


def assign_chronological_splits(
    records: List[Dict[str, Any]],
    train_ratio: float = 0.70,
    val_ratio: float = 0.15,
    embargo_windows: int = 2,
) -> List[Dict[str, Any]]:
    """
    Assign strict time-ordered `train`, `val`, `test` splits using global timestamp quantiles
    and drop `embargo_windows` adjacent bars per (symbol, timeframe) at split boundaries to
    eliminate candle/forward-return overlap leakage.
    """
    if not records:
        return []
    epochs = np.array([r["end_epoch"] for r in records], dtype=np.float64)
    q_train = float(np.quantile(epochs, train_ratio))
    q_val = float(np.quantile(epochs, train_ratio + val_ratio))

    # Group by (symbol, timeframe) ordered in time to purge boundary overlaps
    by_series: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}
    for r in records:
        by_series.setdefault((r["symbol"], r["timeframe"]), []).append(r)

    kept: List[Dict[str, Any]] = []
    for _key, series_recs in by_series.items():
        series_recs.sort(key=lambda x: x["end_epoch"])
        raw_splits: List[str] = []
        for r in series_recs:
            ep = r["end_epoch"]
            if ep < q_train:
                raw_splits.append("train")
            elif ep < q_val:
                raw_splits.append("val")
            else:
                raw_splits.append("test")

        # Purge overlapping boundary windows from the start of `val` and `test`
        # while preserving non-empty validation/test segments on short series.
        drop_mask = [False] * len(series_recs)
        split_lengths: Dict[str, int] = {}
        for sp in raw_splits:
            split_lengths[sp] = split_lengths.get(sp, 0) + 1

        for idx in range(1, len(series_recs)):
            if raw_splits[idx] != raw_splits[idx - 1]:
                new_sp = raw_splits[idx]
                sp_len = split_lengths.get(new_sp, 0)
                max_purge = max(0, sp_len - max(3, sp_len // 3))
                purge = min(max(0, embargo_windows), max_purge)
                for j in range(idx, min(len(series_recs), idx + purge)):
                    if raw_splits[j] == new_sp:
                        drop_mask[j] = True

        for r, sp, dropped in zip(series_recs, raw_splits, drop_mask):
            if dropped:
                continue
            item = dict(r)
            item["split"] = sp
            kept.append(item)

    kept.sort(key=lambda x: x["end_epoch"])
    return kept


def build_dataset_from_frames(
    series_map: Dict[Tuple[str, str, str], pd.DataFrame],
    output_dir: Path | str,
    window_size: int = 30,
    forward_bars: int = 8,
    stride: int = 1,
    image_size: int = 224,
    signal_threshold_pct: float = 0.008,
    max_none_train_ratio: float = 3.0,
    max_samples_per_split: Optional[int] = None,
    labeling_mode: str = "triple_barrier",
    take_profit_r: float = 2.0,
    stop_loss_r: float = 1.0,
    seed: int = 42,
) -> Dict[str, Any]:
    """
    Build image dataset + manifest.csv from a mapping of
    `(symbol, timeframe, source) -> OHLCV DataFrame`.
    """
    rng = random.Random(seed)
    out_root = Path(output_dir)
    out_root.mkdir(parents=True, exist_ok=True)

    all_records: List[Dict[str, Any]] = []
    for (symbol, tf, src), df in series_map.items():
        recs = extract_labeled_windows_from_df(
            df=df,
            symbol=symbol,
            timeframe=tf,
            source=src,
            window_size=window_size,
            forward_bars=forward_bars,
            stride=stride,
            signal_threshold_pct=signal_threshold_pct,
            labeling_mode=labeling_mode,
            take_profit_r=take_profit_r,
            stop_loss_r=stop_loss_r,
        )
        all_records.extend(recs)

    if not all_records:
        raise ValueError("No valid OHLCV windows could be extracted from provided market data.")

    split_records = assign_chronological_splits(
        all_records,
        train_ratio=0.70,
        val_ratio=0.15,
        embargo_windows=max(1, (window_size + forward_bars) // max(1, stride)),
    )

    # Downsample excessive `none` rows inside `train` only (keep `val` and `test` realistic)
    train_non_none = [r for r in split_records if r["split"] == "train" and r["pattern_label"] != "none"]
    train_none = [r for r in split_records if r["split"] == "train" and r["pattern_label"] == "none"]
    eval_records = [r for r in split_records if r["split"] != "train"]

    if train_non_none and max_none_train_ratio > 0:
        cap_none = max(len(train_non_none), int(len(train_non_none) * max_none_train_ratio))
        if len(train_none) > cap_none:
            rng.shuffle(train_none)
            train_none = train_none[:cap_none]

    balanced_records = train_non_none + train_none + eval_records
    balanced_records.sort(key=lambda x: x["end_epoch"])

    if max_samples_per_split:
        capped: List[Dict[str, Any]] = []
        for sp in ("train", "val", "test"):
            sp_rows = [r for r in balanced_records if r["split"] == sp]
            if len(sp_rows) > max_samples_per_split:
                step = len(sp_rows) / float(max_samples_per_split)
                sp_rows = [sp_rows[int(i * step)] for i in range(max_samples_per_split)]
            capped.extend(sp_rows)
        balanced_records = capped

    manifest_rows: List[Dict[str, Any]] = []
    split_counts: Dict[str, int] = {"train": 0, "val": 0, "test": 0}
    pattern_counts: Dict[str, int] = {lbl: 0 for lbl in PATTERN_CLASSES}
    signal_counts: Dict[str, int] = {lbl: 0 for lbl in SIGNAL_CLASSES}
    theme_cycle = ("dark", "kubera_light", "dark", "kubera_light", "light")

    for idx, rec in enumerate(balanced_records):
        key = (rec["symbol"], rec["timeframe"], rec["source"])
        df = series_map[key]
        win_df = df.iloc[rec["start_idx"]:rec["end_idx"]]
        split = rec["split"]

        safe_sym = _sanitize_symbol_name(rec["symbol"])
        uid = hashlib.md5(f"{rec['symbol']}|{rec['timeframe']}|{rec['end_timestamp']}".encode("utf-8")).hexdigest()[:10]
        rel_img = Path("images") / split / f"{safe_sym}_{rec['timeframe']}_{idx:06d}_{uid}.png"
        abs_img = out_root / rel_img

        # Vary dark TradingView, Kubera UI light, and classic light themes + indicators
        theme = theme_cycle[idx % len(theme_cycle)]
        show_vol = (idx % 4 != 3)
        show_ema = (idx % 3 == 0)

        render_candle_window(
            window_df=win_df,
            out_path=abs_img,
            image_size=image_size,
            theme=theme,
            show_volume=show_vol,
            show_ema=show_ema,
        )

        split_counts[split] = split_counts.get(split, 0) + 1
        pattern_counts[rec["pattern_label"]] = pattern_counts.get(rec["pattern_label"], 0) + 1
        signal_counts[rec["signal_label"]] = signal_counts.get(rec["signal_label"], 0) + 1

        manifest_rows.append({
            "image_path": rel_img.as_posix(),
            "symbol": rec["symbol"],
            "timeframe": rec["timeframe"],
            "source": rec["source"],
            "end_timestamp": rec["end_timestamp"],
            "pattern_label": rec["pattern_label"],
            "signal_label": rec["signal_label"],
            "forward_return": rec["forward_return"],
            "split": split,
        })

    manifest_path = out_root / "manifest.csv"
    with open(manifest_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(
            f,
            fieldnames=[
                "image_path",
                "symbol",
                "timeframe",
                "source",
                "end_timestamp",
                "pattern_label",
                "signal_label",
                "forward_return",
                "split",
            ],
        )
        writer.writeheader()
        writer.writerows(manifest_rows)

    meta = {
        "total_images": len(manifest_rows),
        "window_size": window_size,
        "forward_bars": forward_bars,
        "image_size": max(128, int(image_size)),
        "labeling_mode": labeling_mode,
        "take_profit_r": take_profit_r,
        "stop_loss_r": stop_loss_r,
        "signal_threshold_pct": signal_threshold_pct,
        "themes": ["dark", "kubera_light", "light"],
        "talib_used": TALIB_AVAILABLE,
        "mplfinance_used": MPLFINANCE_AVAILABLE,
        "pattern_classes": PATTERN_CLASSES,
        "signal_classes": SIGNAL_CLASSES,
        "split_counts": split_counts,
        "pattern_counts": pattern_counts,
        "signal_counts": signal_counts,
    }
    meta_path = out_root / "dataset_meta.json"
    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    logger.info(f"Built dataset at {out_root}: {len(manifest_rows)} images | splits={split_counts}")
    return meta


def main(argv: Optional[Sequence[str]] = None) -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(name)s - %(levelname)s - %(message)s")
    parser = argparse.ArgumentParser(description="Build 30-candle chart vision dataset from yfinance and Binance ccxt.")
    parser.add_argument("--source", choices=["both", "yfinance", "ccxt"], default="both")
    parser.add_argument("--yfinance-symbols", nargs="*", default=DEFAULT_YFINANCE_SYMBOLS)
    parser.add_argument("--binance-symbols", nargs="*", default=DEFAULT_BINANCE_SYMBOLS)
    parser.add_argument("--timeframe", default="1h")
    parser.add_argument("--timeframes", nargs="*", default=None)
    parser.add_argument("--window-size", type=int, default=30)
    parser.add_argument("--forward-bars", type=int, default=8)
    parser.add_argument("--stride", type=int, default=1)
    parser.add_argument("--image-size", type=int, default=224)
    parser.add_argument("--labeling-mode", choices=["triple_barrier", "forward_return"], default="triple_barrier")
    parser.add_argument("--take-profit-r", type=float, default=2.0)
    parser.add_argument("--stop-loss-r", type=float, default=1.0)
    parser.add_argument("--signal-threshold-pct", type=float, default=0.008)
    parser.add_argument("--max-samples-per-split", type=int, default=None)
    parser.add_argument("--output-dir", default="data/chart_dataset")
    args = parser.parse_args(argv)

    tfs = args.timeframes if args.timeframes else [args.timeframe]
    series_map: Dict[Tuple[str, str, str], pd.DataFrame] = {}
    for tf in tfs:
        if args.source in ("both", "yfinance"):
            for sym in args.yfinance_symbols:
                df = fetch_yfinance_ohlcv(sym, interval=tf)
                if not df.empty:
                    series_map[(sym, tf, "yfinance")] = df
                    logger.info(f"Fetched yfinance {sym} ({tf}): {len(df)} bars")

        if args.source in ("both", "ccxt"):
            for sym in args.binance_symbols:
                df = fetch_binance_ohlcv_ccxt(sym, timeframe=tf, total_bars=4000)
                if not df.empty:
                    series_map[(sym, tf, "binance_ccxt")] = df
                    logger.info(f"Fetched Binance ccxt {sym} ({tf}): {len(df)} bars")

    meta = build_dataset_from_frames(
        series_map=series_map,
        output_dir=args.output_dir,
        window_size=args.window_size,
        forward_bars=args.forward_bars,
        stride=args.stride,
        image_size=args.image_size,
        signal_threshold_pct=args.signal_threshold_pct,
        max_samples_per_split=args.max_samples_per_split,
        labeling_mode=args.labeling_mode,
        take_profit_r=args.take_profit_r,
        stop_loss_r=args.stop_loss_r,
    )
    print(json.dumps(meta, indent=2))


if __name__ == "__main__":
    main()
