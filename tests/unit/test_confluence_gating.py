"""Unit tests for Kubera Multi-Confluence A+ Setup gating and OMS blocking."""

from unittest.mock import MagicMock

from agent.trading.autonomous_loop import AutonomousTradingLoop
from agent.trading.chart_vision_bridge import _derive_combined_signal
from agent.trading.confidence_engine import ConfidenceEngine
from agent.trading.confluence_engine import evaluate_trade_confluence, grade_meets_minimum
from agent.trading.order_manager import OrderManager


def _make_trending_ohlcv(bars: int = 80, bullish: bool = True):
    closes = []
    opens = []
    highs = []
    lows = []
    volumes = []
    px = 100.0 if bullish else 220.0
    for i in range(bars):
        step = 0.85 if bullish else -0.85
        # Mild constructive RSI/MACD without runaway extreme on final bar
        wiggle = 0.25 if (i % 4 != 3) else -0.35
        o = px
        c = px + step + (wiggle if bullish else -wiggle)
        h = max(o, c) + 0.45
        l = min(o, c) - 0.45
        vol = 28000.0 if i >= bars - 2 else 12000.0
        opens.append(round(o, 2))
        closes.append(round(c, 2))
        highs.append(round(h, 2))
        lows.append(round(l, 2))
        volumes.append(vol)
        px = c
    return {"opens": opens, "highs": highs, "lows": lows, "closes": closes, "volumes": volumes}


def test_aligned_bullish_setup_earns_high_confluence():
    ohlcv = _make_trending_ohlcv(80, bullish=True)
    last_close = ohlcv["closes"][-1]
    cv = {
        "available": True,
        "classifier": {"pattern_label": "hammer", "pattern_confidence": 0.88, "signal_label": "BUY", "signal_confidence": 0.84},
        "yolo": {
            "detections": [
                {"label": "hammer", "confidence": 0.91, "bar_offset_from_end": 1},
            ]
        },
        "support_prices": [round(last_close - 0.8, 2)],
        "resistance_prices": [round(last_close + 15.0, 2)],
    }
    ml = {"direction": "UP", "confidence": 0.72}
    res = evaluate_trade_confluence(ohlcv, chart_vision=cv, ml_prediction=ml, ta_conviction=0.78)
    assert res["available"] is True
    assert res["recommended_action"] == "BUY"
    assert res["setup_grade"] in ("A+", "A")
    assert res["confluence_score"] >= 0.75
    assert res["passed_count"] >= 5
    assert res["rr_ratio"] >= 2.0


def test_conflicting_patterns_veto_to_hold():
    # Exact ambiguity from user screenshot: evening star 96% + hammer 91% in recent window
    clf = {"signal_probabilities": {"BUY": 0.30, "HOLD": 0.20, "SELL": 0.50}}
    yolo = {
        "detections": [
            {"label": "evening_star", "confidence": 0.96, "bar_offset_from_end": 5},
            {"label": "hammer", "confidence": 0.91, "bar_offset_from_end": 1},
        ]
    }
    sig, _ = _derive_combined_signal(clf, yolo)
    assert sig == "HOLD"

    ohlcv = _make_trending_ohlcv(80, bullish=True)
    res = evaluate_trade_confluence(
        ohlcv,
        chart_vision={"available": True, "classifier": clf, "yolo": yolo, "support_prices": [], "resistance_prices": []},
    )
    assert res["pattern_conflict"] is True
    assert res["recommended_action"] == "HOLD"
    assert res["setup_grade"] == "C"


def test_overhead_resistance_trap_blocks_long():
    ohlcv = _make_trending_ohlcv(80, bullish=True)
    last_close = ohlcv["closes"][-1]
    res = evaluate_trade_confluence(
        ohlcv,
        direction="LONG",
        chart_vision={
            "available": True,
            "classifier": None,
            "yolo": {"detections": []},
            "support_prices": [],
            "resistance_prices": [round(last_close + 0.15, 2)],
        },
        entry_price=last_close,
        stop_price=round(last_close - 2.0, 2),
        target_price=round(last_close + 6.0, 2),
    )
    assert res["recommended_action"] == "HOLD"
    assert res["rr_ratio"] < 1.5
    rr_check = next(c for c in res["checks"] if c["key"] == "risk_reward_ok")
    assert rr_check["status"] == "fail"


def test_autonomous_enrich_and_oms_block_weak_setup():
    ohlcv = _make_trending_ohlcv(80, bullish=True)
    loop_obj = AutonomousTradingLoop.__new__(AutonomousTradingLoop)
    loop_obj.config = {"min_setup_grade": "A+"}
    loop_obj.ta_adapter = None
    loop_obj.learning_engine = None
    loop_obj.llm_reviewer = None
    loop_obj.logger = MagicMock()

    # Deliberately oppose trend + ML + conflicting patterns -> must block
    signal = {
        "signal_id": "test-sig-1",
        "symbol": "AAPL",
        "direction": "SHORT",
        "entry_price": ohlcv["closes"][-1],
        "stop_price": ohlcv["closes"][-1] + 2.0,
        "target_price": ohlcv["closes"][-1] - 4.0,
        "confidence": 0.65,
        "strategy_name": "trend_following",
    }
    enriched = AutonomousTradingLoop._enrich_signal(
        loop_obj,
        signal,
        "AAPL",
        "TRENDING_VOLATILE",
        chart_vision={"available": True, "dominant_signal": "BUY", "confidence": 0.72, "patterns": ["hammer"], "support_prices": [], "resistance_prices": [], "yolo": {"detections": [{"label": "hammer", "confidence": 0.85, "bar_offset_from_end": 1}]}},
        ohlcv=ohlcv,
        ml_prediction={"direction": "UP", "confidence": 0.71},
    )
    assert enriched["confluence_blocked"] is True

    oms = OrderManager(
        confidence_engine=ConfidenceEngine(),
        compliance_layer=None,
    )
    res = oms.process_signal(enriched)
    assert res["status"] == "REJECTED"
    assert res["code"] == "LOW_CONFIDENCE"


def test_grade_ordering_helper():
    assert grade_meets_minimum("A+", "A") is True
    assert grade_meets_minimum("A", "A") is True
    assert grade_meets_minimum("B", "A") is False
    assert grade_meets_minimum("C", "B") is False


def test_confidence_engine_allows_aligned_aplus_setup():
    ce = ConfidenceEngine()
    res = ce.compute_confidence(
        {
            "direction": "LONG",
            "confidence": 0.85,
            "ta_conviction": 0.78,
            "historical_win_rate": 0.70,
            "ml_conflict": False,
            "confluence_score": 0.88,
            "setup_grade": "A+",
            "confluence_blocked": False,
        }
    )
    assert res["action"] == "ALLOW"
    assert res["setup_grade"] == "A+"
    assert res["confidence"] >= 0.75

