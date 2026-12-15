"""
Kubera ML Price & Setup Precision Engine.

Upgrades from the legacy single-symbol 200-bar 50/50 direction guess to a dual-path
institutional predictor:
    1. Prefers the large Kaggle-trained Multi-Stock Signal ONNX Ensemble
       (`models/kubera_signal_ensemble.onnx` + `kubera_signal_meta.json`) when present.
    2. Falls back to an upgraded Per-(Symbol, Timeframe) Adaptive Triple-Barrier Classifier
       trained on up to 2,000 causal historical bars with 24 institutional + session +
       cross-market features, chronological 75%/25% out-of-sample holdout validation,
       and selective confidence thresholding (abstains to `HOLD` during choppy coin-flips).
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from agent.trading.candlestick_patterns import SIGNAL_CLASSES, compute_triple_barrier_signal
from agent.trading.feature_engine import (
    FeatureEngine,
    ML_FEATURE_DIM,
    ML_FEATURE_NAMES,
    build_meta_feature_matrix,
    score_meta_filter,
)

try:
    from sklearn.ensemble import GradientBoostingClassifier, GradientBoostingRegressor
    from sklearn.preprocessing import StandardScaler
    import numpy as np
    SKLEARN_AVAILABLE = True
except ImportError:
    SKLEARN_AVAILABLE = False
    np = None  # type: ignore

try:
    import onnxruntime as ort  # type: ignore
    ORT_AVAILABLE = True
except ImportError:
    ort = None
    ORT_AVAILABLE = False

DEFAULT_MODEL_DIR = Path(__file__).resolve().parent / "models"


def _softmax(logits: Sequence[float]) -> List[float]:
    arr = [float(x) for x in logits]
    m = max(arr)
    exps = [pow(2.718281828459045, x - m) for x in arr]
    tot = max(sum(exps), 1e-12)
    return [e / tot for e in exps]


class _SymbolModelSlot:
    """Isolated per-(symbol, timeframe) scaler, classifiers, metrics, and cache."""

    def __init__(self) -> None:
        self.clf: Optional[Any] = None
        self.reg: Optional[Any] = None
        self.scaler: Optional[Any] = None
        self.classes: List[int] = []
        self.last_train_count: int = 0
        self.holdout_accuracy: float = 0.0
        self.setup_precision: float = 0.0
        self.signal_coverage: float = 0.0
        self.is_trained: bool = False
        self.last_prediction: Optional[Dict[str, Any]] = None
        self.last_predict_time: float = 0.0


class MLPredictor:
    """
    Institutional Signal Predictor supporting both Kaggle-trained ONNX Ensembles
    and per-symbol adaptive Triple-Barrier Gradient Boosting models.
    """

    MIN_TRAIN_SAMPLES = 100
    RETRAIN_INTERVAL = 50
    LOOKFORWARD = 6
    TRAIN_WINDOW = 2000
    ACTION_CONF_THRESHOLD = 0.58
    MIN_ONNX_SETUP_PRECISION = 0.52
    SEQ_LEN = 24
    MODEL_DIR = DEFAULT_MODEL_DIR

    def __init__(
        self,
        model_dir: Path | str = DEFAULT_MODEL_DIR,
        min_onnx_precision: Optional[float] = None,
    ) -> None:
        self.logger = logging.getLogger("MLPredictor")
        self.feature_engine = FeatureEngine(window_size=50)
        self.model_dir = Path(model_dir)
        self.min_onnx_precision = (
            float(min_onnx_precision) if min_onnx_precision is not None else self.MIN_ONNX_SETUP_PRECISION
        )
        self._lock = threading.Lock()
        self._slots: Dict[Tuple[str, str], _SymbolModelSlot] = {}

        # Optional large Kaggle ONNX ensemble
        self._onnx_session: Optional[Any] = None
        self._onnx_meta: Dict[str, Any] = {}
        self._onnx_mtime: float = -1.0
        self._onnx_qualified: bool = False

        # Compatibility mirror of last updated slot for get_status()
        self._train_accuracy: float = 0.0
        self._setup_precision: float = 0.0
        self._is_trained: bool = False
        self._last_train_count: int = 0

        if not SKLEARN_AVAILABLE:
            self.logger.warning("scikit-learn not installed — adaptive ML fallback disabled")

    @property
    def onnx_path(self) -> Path:
        return self.model_dir / "kubera_signal_ensemble.onnx"

    @property
    def onnx_meta_path(self) -> Path:
        return self.model_dir / "kubera_signal_meta.json"

    def _ensure_onnx_loaded(self) -> bool:
        if not ORT_AVAILABLE or ort is None or not self.onnx_path.exists():
            return False
        try:
            mtime = os.path.getmtime(self.onnx_path)
        except OSError:
            return False
        with self._lock:
            if mtime == self._onnx_mtime and (self._onnx_session is not None or self._onnx_meta):
                return self._onnx_qualified
            try:
                meta: Dict[str, Any] = {}
                if self.onnx_meta_path.exists():
                    meta = json.loads(self.onnx_meta_path.read_text(encoding="utf-8"))
                setup_prec = float(meta.get("test_setup_precision") or 0.0)
                dir_win = float(meta.get("test_directional_win_rate") or 0.0)
                rec_thr = float(meta.get("recommended_threshold") or 0.0)
                mf = meta.get("meta_filter") if isinstance(meta.get("meta_filter"), dict) else {}
                meta_prec = float(mf.get("test_meta_setup_precision") or 0.0)
                meta_dir_win = float(mf.get("test_meta_directional_win_rate") or 0.0)
                has_meta_metrics = "test_setup_precision" in meta
                tp_r = max(1.0, float(meta.get("take_profit_r") or 1.25))
                sl_r = max(0.5, float(meta.get("stop_loss_r") or 1.0))
                best_prec = max(setup_prec, meta_prec)
                best_dir_win = max(dir_win, meta_dir_win)
                best_exp_r = best_prec * tp_r - (1.0 - best_prec) * sl_r
                expectancy_qualified = (
                    self.min_onnx_precision <= 0.55
                    and (
                        (setup_prec >= 0.45 and dir_win >= 0.52 and rec_thr >= 0.54)
                        or (meta_prec >= 0.45 and meta_dir_win >= 0.52)
                        or (best_prec >= 0.42 and best_dir_win >= 0.51 and best_exp_r >= 0.14)
                    )
                )
                effective_prec = max(setup_prec, meta_prec)
                if has_meta_metrics and effective_prec < self.min_onnx_precision and not expectancy_qualified:
                    self._onnx_session = None
                    self._onnx_meta = meta
                    self._onnx_mtime = mtime
                    self._onnx_qualified = False
                    self.logger.warning(
                        f"Skipping {self.onnx_path.name}: OOS setup_precision={setup_prec:.3f} "
                        f"below {self.min_onnx_precision:.2f} safety floor — using per-symbol Triple-Barrier engine."
                    )
                    return False

                sess = ort.InferenceSession(str(self.onnx_path), providers=["CPUExecutionProvider"])
                self._onnx_session = sess
                self._onnx_meta = meta
                self._onnx_mtime = mtime
                self._onnx_qualified = True
                self._train_accuracy = float(meta_dir_win or dir_win or meta.get("test_accuracy") or 0.0)
                self._setup_precision = float(effective_prec or 0.0)
                self._is_trained = True
                self._last_train_count = int(meta.get("train_samples") or 0)
                self.logger.info(
                    f"Loaded Kaggle Signal ONNX ({self.onnx_path.name}) | "
                    f"setup_precision={effective_prec:.3f} dir_win={self._train_accuracy:.3f}"
                )
                return True
            except Exception as exc:
                self.logger.warning(f"Failed loading {self.onnx_path.name}: {exc}")
                self._onnx_session = None
                self._onnx_qualified = False
                return False

    def predict(
        self,
        closes: List[float],
        highs: List[float],
        lows: List[float],
        volumes: List[float],
        opens: Optional[List[float]] = None,
        symbol: str = "DEFAULT",
        timeframe: str = "15m",
        timestamps: Optional[Sequence[float]] = None,
        market: str = "USA",
        index_bars: Optional[Sequence[Dict[str, Any]]] = None,
        htf_bars: Optional[Sequence[Dict[str, Any]]] = None,
        intraday_context: Optional[Dict[str, Any]] = None,
    ) -> Optional[Dict[str, Any]]:
        """
        Generate calibrated directional & Triple-Barrier setup prediction.
        Isolated per `(symbol, timeframe)` so multi-symbol tabs never leak state.
        """
        n = len(closes)
        if n < self.MIN_TRAIN_SAMPLES or np is None:
            return None

        key = (str(symbol or "DEFAULT").upper(), str(timeframe or "15m").lower())
        with self._lock:
            slot = self._slots.setdefault(key, _SymbolModelSlot())

        now = time.time()
        last_close = float(closes[-1])
        if (
            slot.last_prediction is not None
            and (now - slot.last_predict_time) < 2.0
            and abs(float(slot.last_prediction.get("entry_price", 0.0)) - last_close) < 1e-6
        ):
            return slot.last_prediction

        X_mat = FeatureEngine.extract_ml_matrix(
            closes=closes,
            highs=highs,
            lows=lows,
            volumes=volumes,
            opens=opens,
            timestamps=timestamps,
            market=market,
            index_bars=index_bars,
            htf_bars=htf_bars,
            intraday_context=intraday_context,
            start_idx=50,
        )
        if X_mat is None or len(X_mat) < 30:
            return None

        atr = self._estimate_atr(highs, lows, closes)

        # ── Path A: Large Pre-Trained Kaggle ONNX Ensemble (if present) ──
        if self._ensure_onnx_loaded() and self._onnx_session is not None and len(X_mat) >= int(self._onnx_meta.get("seq_len", self.SEQ_LEN)):
            pred = self._predict_onnx(X_mat, closes, highs, lows, atr)
            if pred is not None:
                slot.last_prediction = pred
                slot.last_predict_time = now
                self._train_accuracy = float(pred["holdout_accuracy"])
                self._setup_precision = float(pred["setup_precision"])
                self._is_trained = True
                self._last_train_count = n
                return pred

        # ── Path B: Adaptive Per-Symbol Triple-Barrier Ensemble ─────────
        if not SKLEARN_AVAILABLE:
            return None

        if not slot.is_trained or abs(n - slot.last_train_count) >= self.RETRAIN_INTERVAL:
            self._train_slot(slot, X_mat, closes, highs, lows)

        if not slot.is_trained or slot.clf is None or slot.scaler is None:
            return None

        try:
            x_cur = X_mat[-1:].astype(np.float64)
            x_scaled = slot.scaler.transform(x_cur)
            proba = slot.clf.predict_proba(x_scaled)[0]
            cls_probs: Dict[int, float] = {int(c): float(p) for c, p in zip(slot.classes, proba)}
            p_sell = cls_probs.get(0, 0.0)
            p_hold = cls_probs.get(1, 0.0)
            p_buy = cls_probs.get(2, 0.0)

            best_dir_prob = max(p_buy, p_sell)
            direction = "UP" if p_buy >= p_sell else "DOWN"
            threshold = self.ACTION_CONF_THRESHOLD
            abstained = not (best_dir_prob >= threshold and best_dir_prob > p_hold * 0.95)
            action = "HOLD" if abstained else ("BUY" if direction == "UP" else "SELL")

            # Calibrated confidence stays 0.50 when abstaining so downstream UI/gates treat chop cleanly
            confidence = float(best_dir_prob) if not abstained else 0.50
            magnitude = float(abs(slot.reg.predict(x_scaled)[0])) if slot.reg is not None else 0.8

            entry_px, stop_px, target_px = self._build_bracket_levels(direction, last_close, atr, magnitude)
            importances = getattr(slot.clf, "feature_importances_", None)
            top_feats = (
                sorted(zip(ML_FEATURE_NAMES, importances), key=lambda x: x[1], reverse=True)[:5]
                if importances is not None
                else []
            )

            # Prefer OOS confident setup win rate when sufficient confident OOS signals occurred
            displayed_acc = slot.setup_precision if slot.signal_coverage >= 0.05 and slot.setup_precision > 0 else slot.holdout_accuracy

            prediction = {
                "direction": direction,
                "action": action,
                "abstained": abstained,
                "confidence": round(confidence, 3),
                "raw_probabilities": {"SELL": round(p_sell, 3), "HOLD": round(p_hold, 3), "BUY": round(p_buy, 3)},
                "magnitude": round(magnitude, 4),
                "entry_price": entry_px,
                "stop_price": stop_px,
                "target_price": target_px,
                "model_accuracy": round(displayed_acc, 3),
                "holdout_accuracy": round(slot.holdout_accuracy, 3),
                "setup_precision": round(slot.setup_precision, 3),
                "signal_coverage": round(slot.signal_coverage, 3),
                "top_features": [{"name": nm, "importance": round(float(imp), 3)} for nm, imp in top_feats],
                "lookforward": self.LOOKFORWARD,
                "trained_on": slot.last_train_count,
                "engine": "adaptive_triple_barrier",
            }
            slot.last_prediction = prediction
            slot.last_predict_time = now
            self._train_accuracy = slot.holdout_accuracy
            self._setup_precision = slot.setup_precision
            self._is_trained = True
            self._last_train_count = n
            return prediction
        except Exception as exc:
            self.logger.error(f"Prediction failed for {key}: {exc}")
            return None

    def _predict_onnx(
        self,
        X_mat: "np.ndarray",
        closes: List[float],
        highs: List[float],
        lows: List[float],
        atr: float,
    ) -> Optional[Dict[str, Any]]:
        try:
            seq_len = int(self._onnx_meta.get("seq_len", self.SEQ_LEN))
            mean = np.asarray(self._onnx_meta.get("feature_mean", [0.0] * ML_FEATURE_DIM), dtype=np.float32)
            std = np.maximum(np.asarray(self._onnx_meta.get("feature_std", [1.0] * ML_FEATURE_DIM), dtype=np.float32), 1e-6)
            x_seq = ((X_mat[-seq_len:] - mean) / std).astype(np.float32)
            x_in = x_seq[np.newaxis, :, :]  # [1, T, F]

            in_name = self._onnx_session.get_inputs()[0].name
            outputs = self._onnx_session.run(None, {in_name: x_in})
            probs = _softmax(outputs[0][0])
            p_sell, p_hold, p_buy = probs[0], probs[1], probs[2]
            threshold = max(0.55, float(self._onnx_meta.get("recommended_threshold", 0.58)))

            best_dir_prob = max(p_buy, p_sell)
            direction = "UP" if p_buy >= p_sell else "DOWN"
            mag_pct = float(abs(outputs[1][0][0])) if len(outputs) > 1 else max(0.35, (atr / max(closes[-1], 1e-6)) * 200.0)

            setup_prec = float(self._onnx_meta.get("test_setup_precision", 0.0))
            dir_win = float(self._onnx_meta.get("test_directional_win_rate", 0.0))
            oos_acc = float(self._onnx_meta.get("test_accuracy", 0.0))
            cov = float(self._onnx_meta.get("test_coverage", 0.0))

            meta_cfg = self._onnx_meta.get("meta_filter")
            meta_win_prob: Optional[float] = None
            if isinstance(meta_cfg, dict) and meta_cfg.get("coef"):
                meta_vec = build_meta_feature_matrix(
                    X_mat[-1:], np.array([[p_sell, p_hold, p_buy]], dtype=np.float64), np.array([mag_pct], dtype=np.float64)
                )[0]
                meta_win_prob = score_meta_filter(meta_vec, meta_cfg)
                meta_thr = max(0.48, float(meta_cfg.get("threshold", 0.54)))
                s1_floor = max(0.42, float(meta_cfg.get("stage1_floor", 0.44)))
                abstained = not (best_dir_prob >= s1_floor and best_dir_prob > p_hold and meta_win_prob >= meta_thr)
                confidence = float(max(best_dir_prob, meta_win_prob)) if not abstained else 0.50
                if int(meta_cfg.get("test_meta_trades") or 0) > 0:
                    setup_prec = float(meta_cfg.get("test_meta_setup_precision") or setup_prec)
                    dir_win = float(meta_cfg.get("test_meta_directional_win_rate") or dir_win)
                    cov = float(meta_cfg.get("test_meta_coverage") or cov)
            else:
                abstained = not (best_dir_prob >= threshold and best_dir_prob > p_hold)
                confidence = float(best_dir_prob) if not abstained else 0.50

            action = "HOLD" if abstained else ("BUY" if direction == "UP" else "SELL")
            entry_px, stop_px, target_px = self._build_bracket_levels(direction, closes[-1], atr, mag_pct)
            displayed_acc = dir_win if dir_win >= setup_prec and dir_win > 0 else (setup_prec if setup_prec > 0 else oos_acc)

            return {
                "direction": direction,
                "action": action,
                "abstained": abstained,
                "confidence": round(confidence, 3),
                "raw_probabilities": {"SELL": round(p_sell, 3), "HOLD": round(p_hold, 3), "BUY": round(p_buy, 3)},
                "meta_win_probability": round(meta_win_prob, 3) if meta_win_prob is not None else None,
                "magnitude": round(mag_pct, 4),
                "entry_price": entry_px,
                "stop_price": stop_px,
                "target_price": target_px,
                "model_accuracy": round(displayed_acc, 3),
                "holdout_accuracy": round(oos_acc, 3),
                "setup_precision": round(setup_prec, 3),
                "directional_win_rate": round(dir_win, 3),
                "signal_coverage": round(cov, 3),
                "top_features": list(self._onnx_meta.get("top_features", [])),
                "lookforward": int(self._onnx_meta.get("lookforward", self.LOOKFORWARD)),
                "trained_on": int(self._onnx_meta.get("train_samples", len(closes))),
                "engine": "kubera_signal_onnx",
            }
        except Exception as exc:
            self.logger.debug(f"ONNX ensemble inference skipped (falling back): {exc}")
            return None

    def _build_bracket_levels(
        self, direction: str, current_price: float, atr: float, magnitude_pct: float
    ) -> Tuple[float, float, float]:
        risk_atr = max(atr * 1.35, current_price * 0.0025)
        if direction == "UP":
            stop_px = current_price - risk_atr
            raw_t = current_price + current_price * max(magnitude_pct, 0.25) / 100.0
            target_px = max(raw_t, current_price + risk_atr * 2.0)
        else:
            stop_px = current_price + risk_atr
            raw_t = current_price - current_price * max(magnitude_pct, 0.25) / 100.0
            target_px = min(raw_t, current_price - risk_atr * 2.0)
        return round(current_price, 2), round(stop_px, 2), round(target_px, 2)

    def _train_slot(
        self,
        slot: _SymbolModelSlot,
        X_mat: "np.ndarray",
        closes: List[float],
        highs: List[float],
        lows: List[float],
    ) -> None:
        """Train triple-barrier 3-class classifier + compute strict walk-forward OOS metrics."""
        start_offset = 50
        n = len(closes)
        usable = min(len(X_mat), (n - self.LOOKFORWARD) - start_offset)
        if usable < 40:
            return

        if usable > self.TRAIN_WINDOW:
            offset_shift = usable - self.TRAIN_WINDOW
            X_use = X_mat[offset_shift:usable].astype(np.float64)
            base_idx = start_offset + offset_shift
        else:
            X_use = X_mat[:usable].astype(np.float64)
            base_idx = start_offset

        y_cls = np.zeros(len(X_use), dtype=np.int64)  # 0=SELL, 1=HOLD, 2=BUY
        y_mag = np.zeros(len(X_use), dtype=np.float64)
        cls_map = {"SELL": 0, "HOLD": 1, "BUY": 2}

        for r in range(len(X_use)):
            i = base_idx + r
            atr_i = self._estimate_atr(highs[: i + 1], lows[: i + 1], closes[: i + 1])
            sig, h_ret = compute_triple_barrier_signal(
                entry_close=closes[i],
                future_highs=highs[i + 1 : i + 1 + self.LOOKFORWARD],
                future_lows=lows[i + 1 : i + 1 + self.LOOKFORWARD],
                future_closes=closes[i + 1 : i + 1 + self.LOOKFORWARD],
                atr=atr_i,
                take_profit_r=1.6,
                stop_loss_r=1.0,
                min_risk_pct=0.0025,
            )
            y_cls[r] = cls_map[sig]
            y_mag[r] = abs(h_ret) * 100.0

        # If dataset is nearly degenerate (all HOLD or 1 class), fall back to binary sign labels safely
        unique_classes = set(int(c) for c in y_cls)
        if len(unique_classes) < 2:
            for r in range(len(X_use)):
                i = base_idx + r
                pct = (closes[i + self.LOOKFORWARD] - closes[i]) / max(closes[i], 1e-6)
                y_cls[r] = 2 if pct > 0 else 0
            unique_classes = set(int(c) for c in y_cls)
            if len(unique_classes) < 2:
                return

        # Chronological 75% / 25% out-of-sample walk-forward evaluation (with purge gap = LOOKFORWARD)
        split = int(len(X_use) * 0.75)
        val_start = split + self.LOOKFORWARD
        holdout_acc = 0.50
        setup_prec = 0.50
        coverage = 0.0

        if split >= 35 and (len(X_use) - val_start) >= 12 and len(set(int(c) for c in y_cls[:split])) >= 2:
            v_scaler = StandardScaler()
            X_tr = v_scaler.fit_transform(X_use[:split])
            X_va = v_scaler.transform(X_use[val_start:])
            y_tr = y_cls[:split]
            y_va = y_cls[val_start:]

            v_clf = GradientBoostingClassifier(
                n_estimators=140,
                max_depth=3,
                learning_rate=0.06,
                min_samples_leaf=12,
                subsample=0.8,
                random_state=42,
            )
            v_clf.fit(X_tr, y_tr)
            va_proba = v_clf.predict_proba(X_va)
            va_classes = list(v_clf.classes_)
            va_preds = v_clf.predict(X_va)

            n_val = float(len(y_va))
            raw_acc = float(np.mean(va_preds == y_va))
            # Empirical-Bayes smoothing prevents 100% small-sample inflation on short series
            holdout_acc = (raw_acc * n_val + 4.0 * 0.50) / (n_val + 4.0)
            # Setup precision: win rate when predicted BUY (2) or SELL (0) clears threshold
            conf_hits: List[bool] = []
            idx_sell = va_classes.index(0) if 0 in va_classes else None
            idx_buy = va_classes.index(2) if 2 in va_classes else None
            for row_i, probs_row in enumerate(va_proba):
                pb = float(probs_row[idx_buy]) if idx_buy is not None else 0.0
                ps = float(probs_row[idx_sell]) if idx_sell is not None else 0.0
                if max(pb, ps) >= self.ACTION_CONF_THRESHOLD:
                    pred_c = 2 if pb >= ps else 0
                    conf_hits.append(int(y_va[row_i]) == pred_c)
            if conf_hits:
                coverage = len(conf_hits) / n_val
                n_conf = float(len(conf_hits))
                wins = float(sum(1 for h in conf_hits if h))
                setup_prec = (wins + 6.0 * holdout_acc) / (n_conf + 6.0)
            else:
                setup_prec = holdout_acc

        # Fit final live model across full rolling window
        scaler = StandardScaler()
        X_scaled = scaler.fit_transform(X_use)
        clf = GradientBoostingClassifier(
            n_estimators=160,
            max_depth=3,
            learning_rate=0.06,
            min_samples_leaf=12,
            subsample=0.8,
            random_state=42,
        )
        clf.fit(X_scaled, y_cls)

        reg = GradientBoostingRegressor(
            n_estimators=90,
            max_depth=3,
            learning_rate=0.08,
            min_samples_leaf=10,
            subsample=0.8,
            random_state=42,
        )
        reg.fit(X_scaled, y_mag)

        slot.scaler = scaler
        slot.clf = clf
        slot.reg = reg
        slot.classes = [int(c) for c in clf.classes_]
        slot.last_train_count = n
        slot.holdout_accuracy = holdout_acc
        slot.setup_precision = setup_prec
        slot.signal_coverage = coverage
        slot.is_trained = True

    @staticmethod
    def _estimate_atr(
        highs: Sequence[float],
        lows: Sequence[float],
        closes: Sequence[float],
        period: int = 14,
    ) -> float:
        if len(highs) < period + 1:
            return abs(float(highs[-1]) - float(lows[-1])) if highs else 0.0
        trs = []
        for i in range(-period, 0):
            h = float(highs[i])
            l = float(lows[i])
            pc = float(closes[i - 1])
            trs.append(max(h - l, abs(h - pc), abs(l - pc)))
        return sum(trs) / len(trs) if trs else 0.0

    def get_status(self) -> Dict[str, Any]:
        onnx_ready = self._ensure_onnx_loaded()
        return {
            "available": bool(SKLEARN_AVAILABLE or onnx_ready),
            "onnx_loaded": onnx_ready,
            "onnx_model": self.onnx_path.name if onnx_ready else None,
            "trained": self._is_trained or onnx_ready,
            "accuracy": round(self._train_accuracy, 3),
            "setup_precision": round(self._setup_precision, 3),
            "trained_on_bars": self._last_train_count,
            "retrain_interval": self.RETRAIN_INTERVAL,
            "lookforward": self.LOOKFORWARD,
        }
