"""Unit tests for triple-barrier labeling, Kubera light theme rendering, and notebook sync."""

import base64
import json
import tempfile
import zlib
from pathlib import Path

import numpy as np
import pandas as pd
from PIL import Image

from agent.trading.candlestick_patterns import compute_triple_barrier_signal
from agent.trading.training.chart_dataset_builder import (
    _normalize_ohlcv_df,
    build_dataset_from_frames,
    render_candle_window,
)
from agent.trading.training.yolo_dataset_builder import build_yolo_dataset, render_yolo_chart_and_labels


BACKEND_DIR = Path(__file__).resolve().parents[2] / "backend"
TRAIN_DIR = BACKEND_DIR / "agent" / "trading" / "training"


def test_triple_barrier_labeling_paths():
    # 1. Clean +2R BUY win before -1R stop
    sig_buy, _ = compute_triple_barrier_signal(
        entry_close=100.0,
        future_highs=[100.6, 102.3, 101.8],
        future_lows=[99.6, 99.8, 100.1],
        future_closes=[100.4, 102.0, 101.5],
        atr=1.0,
        take_profit_r=2.0,
        stop_loss_r=1.0,
        min_risk_pct=0.005,
    )
    assert sig_buy == "BUY"

    # 2. Clean -2R SELL win before +1R stop
    sig_sell, _ = compute_triple_barrier_signal(
        entry_close=100.0,
        future_highs=[100.4, 100.2, 99.5],
        future_lows=[99.4, 97.8, 98.1],
        future_closes=[99.5, 98.0, 98.4],
        atr=1.0,
        take_profit_r=2.0,
        stop_loss_r=1.0,
        min_risk_pct=0.005,
    )
    assert sig_sell == "SELL"

    # 3. Stopped out on bar 0 (-1R) before +2R hits on bar 1 -> HOLD (no fake win!)
    sig_stopped, _ = compute_triple_barrier_signal(
        entry_close=100.0,
        future_highs=[100.2, 103.5],
        future_lows=[98.5, 100.5],
        future_closes=[99.0, 103.0],
        atr=1.0,
        take_profit_r=2.0,
        stop_loss_r=1.0,
        min_risk_pct=0.005,
    )
    assert sig_stopped == "HOLD"


def test_kubera_light_theme_and_triple_barrier_dataset():
    rng = np.random.default_rng(19)
    idx = pd.date_range("2025-01-01", periods=160, freq="1h", tz="UTC")
    closes = 150.0 * np.exp(np.cumsum(rng.normal(0.0005, 0.012, size=len(idx))))
    opens = np.concatenate([[closes[0] * 0.998], closes[:-1]])
    highs = np.maximum(opens, closes) + np.abs(rng.normal(0.5, 0.25, size=len(idx)))
    lows = np.minimum(opens, closes) - np.abs(rng.normal(0.5, 0.25, size=len(idx)))
    vols = rng.integers(5000, 30000, size=len(idx)).astype(float)
    df = _normalize_ohlcv_df(pd.DataFrame({"Open": opens, "High": highs, "Low": lows, "Close": closes, "Volume": vols}, index=idx))

    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        img_out = root / "kubera_light.png"
        render_candle_window(df.iloc[:30], img_out, image_size=224, theme="kubera_light", show_ema=True)
        with Image.open(img_out) as im:
            assert im.size == (224, 224)
            # Corner pixel of kubera_light theme must be pure white (#ffffff)
            assert im.getpixel((0, 0)) == (255, 255, 255)

        y_img = root / "kubera_yolo.png"
        y_lbl = root / "kubera_yolo.txt"
        render_yolo_chart_and_labels(df.iloc[:45], y_img, y_lbl, image_size=320, theme="kubera_light", show_ema=True)
        with Image.open(y_img) as yim:
            assert yim.size == (320, 320)
            assert yim.getpixel((0, 0)) == (255, 255, 255)

        ds_dir = root / "cls_ds"
        meta = build_dataset_from_frames(
            series_map={("AAPL", "1h", "test"): df},
            output_dir=ds_dir,
            window_size=30,
            forward_bars=8,
            stride=3,
            image_size=128,
            max_samples_per_split=10,
            labeling_mode="triple_barrier",
        )
        assert meta["labeling_mode"] == "triple_barrier"
        assert "kubera_light" in meta["themes"]
        assert meta["total_images"] > 8

        yolo_dir = root / "yolo_ds"
        y_meta = build_yolo_dataset(
            output_dir=yolo_dir,
            series_map={("AAPL", "1h", "test"): df},
            window_size=40,
            stride=6,
            image_size=320,
            max_synth_per_split=6,
        )
        assert (yolo_dir / "data.yaml").exists()
        assert y_meta["total_images"]["train"] > 0


def test_kaggle_notebooks_embedded_sources_in_sync():
    for nb_name in (
        "Chart_Pattern_ResNet_EfficientNet_Colab_Kaggle.ipynb",
        "Chart_Pattern_YOLOv8_Colab_Kaggle.ipynb",
        "Kubera_Signal_Ensemble_Colab_Kaggle.ipynb",
    ):
        nb = json.loads((TRAIN_DIR / nb_name).read_text(encoding="utf-8"))
        cell3 = "".join(nb["cells"][3]["source"])
        b64_str = cell3.split("_EMBEDDED_B64 = '")[1].split("'")[0]
        files_map = json.loads(zlib.decompress(base64.b64decode(b64_str)).decode("utf-8"))
        for rel_path, embedded_content in files_map.items():
            disk_content = (BACKEND_DIR / rel_path).read_text(encoding="utf-8")
            assert embedded_content == disk_content, f"{nb_name} out of sync with {rel_path}"


def test_kubera_signal_ensemble_training_and_onnx_export(tmp_path: Path):
    import numpy as np
    import pandas as pd
    from agent.trading.ml_predictor import MLPredictor
    from agent.trading.training.train_kubera_signal_ensemble import train_signal_ensemble

    rng = np.random.default_rng(17)
    idx_5m = pd.date_range("2026-01-05 09:30", periods=250, freq="5min", tz="UTC")
    idx_1h = pd.date_range("2025-12-01 09:00", periods=140, freq="1h", tz="UTC")

    def _df(idx, base: float):
        rets = rng.normal(0.0004, 0.004, len(idx))
        closes = base * np.cumprod(1.0 + rets)
        opens = np.concatenate([[base], closes[:-1]])
        highs = np.maximum(opens, closes) * 1.0025
        lows = np.minimum(opens, closes) * 0.9975
        vols = rng.uniform(50_000, 180_000, len(idx))
        return pd.DataFrame({"Open": opens, "High": highs, "Low": lows, "Close": closes, "Volume": vols}, index=idx)

    series_map = {
        ("AAPL", "5m", "test"): _df(idx_5m, 185.0),
        ("SPY", "5m", "test"): _df(idx_5m, 510.0),
        ("AAPL", "1h", "test"): _df(idx_1h, 180.0),
    }

    meta = train_signal_ensemble(
        output_dir=tmp_path,
        series_map=series_map,
        epochs=2,
        batch_size=32,
        hidden_dim=32,
        min_coverage=0.02,
        target_precision=0.65,
    )
    assert (tmp_path / "kubera_signal_ensemble.onnx").exists()
    assert (tmp_path / "kubera_signal_meta.json").exists()
    assert meta["onnx_verified"] is True
    assert meta["trainer_version"] == 3
    assert meta["recommended_threshold"] >= 0.54
    assert meta["feature_dim"] == 24
    assert meta["seq_len"] == 24
    assert meta["train_samples"] > 0 and meta["val_samples"] > 0 and meta["test_samples"] > 0
    assert 0.0 <= meta["test_accuracy"] <= 1.0

    # Verify live inference through MLPredictor loads exported ONNX cleanly
    df_aapl = series_map[("AAPL", "5m", "test")]
    df_spy = series_map[("SPY", "5m", "test")]
    spy_bars = [
        {"time": int(ts.timestamp()), "close": float(c)}
        for ts, c in zip(df_spy.index, df_spy["Close"].to_numpy())
    ]
    ts_arr = [int(t.timestamp()) for t in df_aapl.index]
    predictor = MLPredictor(model_dir=str(tmp_path), min_onnx_precision=0.0)
    pred = predictor.predict(
        df_aapl["Close"].tolist(),
        df_aapl["High"].tolist(),
        df_aapl["Low"].tolist(),
        df_aapl["Volume"].tolist(),
        df_aapl["Open"].tolist(),
        symbol="AAPL",
        timeframe="5m",
        timestamps=ts_arr,
        market="USA",
        index_bars=spy_bars,
    )
    assert pred is not None
    assert pred["engine"] == "kubera_signal_onnx"
    assert pred["action"] in ("BUY", "SELL", "HOLD")
    probs_sum = sum(pred["raw_probabilities"].values())
    assert 0.98 <= probs_sum <= 1.02

    # Safety floor rejects under-calibrated (<0.52) ONNX metadata cleanly
    guarded = MLPredictor(model_dir=str(tmp_path), min_onnx_precision=0.999)
    assert guarded.get_status()["onnx_loaded"] is False


def test_stage2_meta_feature_builder_and_scorer():
    import numpy as np
    from agent.trading.feature_engine import META_FEATURE_DIM, build_meta_feature_matrix, score_meta_filter

    raw_last = np.zeros((2, 24), dtype=np.float32)
    raw_last[0, 2] = 0.8   # positive ema200 alignment
    raw_last[0, 23] = 0.7  # positive index/htf alignment
    raw_last[0, 11] = 0.9  # strong volume spike
    raw_last[1, 2] = 0.8   # SELL signal opposing trend
    probs = np.array([[0.10, 0.25, 0.65], [0.65, 0.25, 0.10]], dtype=np.float32)
    mags = np.array([1.5, 1.5], dtype=np.float32)

    mmat = build_meta_feature_matrix(raw_last, probs, mags)
    assert mmat.shape == (2, META_FEATURE_DIM)
    assert mmat[0, 5] > 0 and mmat[1, 5] < 0  # trend_agree reflects predicted side
    cfg = {
        "mean": [0.0] * META_FEATURE_DIM,
        "std": [1.0] * META_FEATURE_DIM,
        "coef": [1.5] + [0.0] * (META_FEATURE_DIM - 1),
        "intercept": -0.3,
    }
    p = score_meta_filter(mmat[0], cfg)
    assert 0.5 < p < 1.0
