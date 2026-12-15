"""Unit tests for Kubera Dual-Book Pro Intraday (5m) and Long-Term Research (1d) engines."""

from __future__ import annotations

from datetime import datetime
from unittest.mock import MagicMock, patch
from zoneinfo import ZoneInfo

import pytest

from agent.trading.autonomous_loop import AutonomousTradingLoop
from agent.trading.confluence_engine import evaluate_trade_confluence
from agent.trading.database import TradingDatabase
from agent.trading.intraday_engine import IntradayDayTrader
from agent.trading.long_term_research import LongTermResearchEngine
from agent.trading.order_manager import OrderManager


def _make_ny_5m_bars(
    year: int = 2026,
    month: int = 12,
    day: int = 10,
    prev_bars: int = 20,
    curr_bars: int = 16,
    base_price: float = 100.0,
    trend: float = 0.25,
    spike_last_vol: float = 1.0,
):
    """Build realistic two-session 5m OHLCV bars in America/New_York timezone."""
    tz = ZoneInfo("America/New_York")
    bars = []

    # Previous session (day - 1, starting 10:00 ET)
    prev_start = datetime(year, month, day - 1, 10, 0, tzinfo=tz)
    p0 = int(prev_start.timestamp())
    for i in range(prev_bars):
        px = base_price - 1.5 + i * 0.08
        bars.append({
            "timestamp": p0 + i * 300,
            "open": round(px - 0.1, 4),
            "high": round(px + 0.35, 4),
            "low": round(px - 0.35, 4),
            "close": round(px, 4),
            "volume": 1000.0,
        })

    # Current session (day, starting 09:30 ET)
    curr_start = datetime(year, month, day, 9, 30, tzinfo=tz)
    c0 = int(curr_start.timestamp())
    for i in range(curr_bars):
        px = base_price + i * trend
        vol = 1200.0 * (spike_last_vol if i == curr_bars - 1 else 1.0)
        bars.append({
            "timestamp": c0 + i * 300,
            "open": round(px - 0.12, 4),
            "high": round(px + 0.30, 4),
            "low": round(px - 0.25, 4),
            "close": round(px, 4),
            "volume": vol,
        })

    return bars


def _make_daily_bullish_bars(n: int = 220, start_price: float = 100.0, step: float = 0.45):
    t0 = 1_700_000_000
    bars = []
    px = start_price
    for i in range(n):
        if i >= n - 10 and i < n - 4:
            # Healthy 6-day consolidation pullback near the end so RSI stays ~50-62
            px = max(start_price, px - 0.85)
        elif i >= n - 4:
            px += 0.45
        else:
            px += step + (0.25 if i % 3 == 0 else -0.15)
        bars.append({
            "timestamp": t0 + i * 86400,
            "open": round(px - 0.3, 4),
            "high": round(px + 1.1, 4),
            "low": round(px - 0.9, 4),
            "close": round(px, 4),
            "volume": 500_000.0 + (i % 7) * 20_000.0,
        })
    return bars


def test_intraday_levels_session_phases_and_index_bias():
    trader = IntradayDayTrader()
    # 16 bars starting 09:30 ET -> last bar is 10:45 ET -> MORNING_TREND
    bars = _make_ny_5m_bars(curr_bars=16, spike_last_vol=2.5)
    last_ts = bars[-1]["timestamp"]
    ctx = trader.compute_intraday_levels(bars, market="USA", now_ts=last_ts)

    assert ctx["available"] is True
    assert ctx["session_phase"] == "MORNING_TREND"
    assert ctx["vwap"] > 0
    assert len(ctx["vwap_series"]) == len(bars)
    assert ctx["pdh"] > ctx["pdl"] > 0
    assert ctx["orb_high"] > ctx["orb_low"] > 0
    assert ctx["rvol"] >= 1.5
    assert ctx["minutes_to_close"] > 300

    # Check Midday Chop (~12:30 ET) & Near Close (~15:52 ET)
    tz = ZoneInfo("America/New_York")
    midday_ts = int(datetime(2026, 12, 10, 12, 30, tzinfo=tz).timestamp())
    near_close_ts = int(datetime(2026, 12, 10, 15, 52, tzinfo=tz).timestamp())
    assert trader.compute_intraday_levels(bars, market="USA", now_ts=midday_ts)["session_phase"] == "MIDDAY_CHOP"
    near_ctx = trader.compute_intraday_levels(bars, market="USA", now_ts=near_close_ts)
    assert near_ctx["session_phase"] == "NEAR_CLOSE"
    assert near_ctx["minutes_to_close"] <= 10

    # Index bias checks
    bull_idx = trader.assess_index_bias(bars, market="USA")
    assert bull_idx["bias"] == "BULLISH"

    bear_bars = _make_ny_5m_bars(curr_bars=16, base_price=120.0, trend=-0.45)
    bear_idx = trader.assess_index_bias(bear_bars, market="USA")
    assert bear_idx["bias"] == "BEARISH"


def test_intraday_orb_setup_and_confluence_session_gates():
    trader = IntradayDayTrader()
    # First 11 bars consolidate inside opening range (~100.0 - 100.5), bar 12 breaks above ORB high with 2.4x RVOL
    bars = _make_ny_5m_bars(curr_bars=12, base_price=100.0, trend=0.02, spike_last_vol=2.4)
    bars[-2]["close"] = 100.20
    bars[-1]["open"] = 100.25
    bars[-1]["high"] = 101.40
    bars[-1]["low"] = 100.20
    bars[-1]["close"] = 101.25
    bench = _make_ny_5m_bars(curr_bars=12, base_price=500.0, trend=0.35, spike_last_vol=1.5)
    now_ts = bars[-1]["timestamp"]

    setup = trader.generate_daytrade_setup(
        symbol="AAPL",
        bars=bars,
        regime="TRENDING_UP",
        market="USA",
        index_bars=bench,
        now_ts=now_ts,
    )
    assert setup is not None
    assert setup["direction"] == "LONG"
    assert setup["strategy_name"] in ("intraday_orb_breakout", "intraday_vwap_pullback")
    assert setup["book_type"] == "intraday"
    assert setup["target_price"] > setup["entry_price"] > setup["stop_price"]

    # Pullback to VWAP reclaim setup: steady rising tape whose last candle dips cleanly to session VWAP floor and closes strong above it
    pb_bars = _make_ny_5m_bars(curr_bars=14, base_price=100.0, trend=0.10, spike_last_vol=1.8)
    vwap_est = trader.compute_intraday_levels(pb_bars, market="USA", now_ts=pb_bars[-1]["timestamp"])["vwap"]
    pb_bars[-1]["low"] = round(vwap_est - 0.02, 4)
    pb_bars[-1]["open"] = round(vwap_est + 0.02, 4)
    pb_bars[-1]["close"] = round(vwap_est + 0.85, 4)
    pb_bars[-1]["high"] = round(vwap_est + 0.90, 4)
    pb_bars[-2]["close"] = round(vwap_est + 0.10, 4)
    pb_setup = trader.generate_daytrade_setup(
        symbol="MSFT",
        bars=pb_bars,
        regime="TRENDING_UP",
        market="USA",
        index_bars=bench,
        now_ts=pb_bars[-1]["timestamp"],
    )
    assert pb_setup is not None
    assert pb_setup["strategy_name"] == "intraday_vwap_pullback"

    # Near close must suppress new day-trade entries
    tz = ZoneInfo("America/New_York")
    near_close_ts = int(datetime(2026, 12, 10, 15, 55, tzinfo=tz).timestamp())
    assert trader.generate_daytrade_setup(
        symbol="AAPL", bars=bars, regime="TRENDING_UP", market="USA", index_bars=bench, now_ts=near_close_ts
    ) is None

    # Confluence engine respects NEAR_CLOSE block
    ohlcv = {
        "opens": [b["open"] for b in bars],
        "highs": [b["high"] for b in bars],
        "lows": [b["low"] for b in bars],
        "closes": [b["close"] for b in bars],
        "volumes": [b["volume"] for b in bars],
    }
    blocked = evaluate_trade_confluence(
        ohlcv=ohlcv,
        direction="LONG",
        intraday_context={"available": True, "session_phase": "NEAR_CLOSE", "vwap": 101.0, "index_bias": {"bias": "BULLISH"}},
    )
    assert blocked["recommended_action"] == "HOLD"
    assert any("close" in b.lower() for b in blocked["blockers"])


def test_intraday_position_management_and_oms_execution(tmp_path):
    db = TradingDatabase(db_path=str(tmp_path / "trading_pm.db"))
    oms = OrderManager(database=db, compliance_layer=None, confidence_engine=None)
    trader = IntradayDayTrader()

    pos_base = {
        "symbol": "AAPL",
        "side": "LONG",
        "quantity": 10.0,
        "avg_entry_price": 100.0,
        "current_price": 100.0,
        "stop_price": 99.0,
        "initial_stop": 99.0,
        "target_price": 103.0,
        "partial_taken": 0,
        "book_type": "intraday",
        "strategy_name": "intraday_vwap_pullback",
    }
    db.save_position(pos_base)

    bars = _make_ny_5m_bars(curr_bars=12, base_price=100.0, trend=0.05)
    mid_ts = bars[-1]["timestamp"]

    # 1) At +1.05R -> MOVE_BREAKEVEN
    bars_be = [dict(b) for b in bars]
    bars_be[-1]["close"] = 101.05
    bars_be[-1]["high"] = 101.10
    plan_be = trader.evaluate_position_management(pos_base, bars_be, market="USA", now_ts=mid_ts)
    assert plan_be["action"] == "MOVE_BREAKEVEN"
    res_be = oms.apply_position_management_action(pos_base, plan_be, regime="INTRADAY")
    assert res_be["status"] == "UPDATED_STOP"

    saved_pos = db.get_positions()[0]
    assert saved_pos["stop_price"] >= 100.0

    # 2) At +1.35R before partial_taken -> PARTIAL_PROFIT_AND_BREAKEVEN
    bars_partial = [dict(b) for b in bars]
    bars_partial[-1]["close"] = 101.35
    bars_partial[-1]["high"] = 101.40
    plan_part = trader.evaluate_position_management(saved_pos, bars_partial, market="USA", now_ts=mid_ts)
    assert plan_part["action"] == "PARTIAL_PROFIT_AND_BREAKEVEN"
    res_part = oms.apply_position_management_action(saved_pos, plan_part, regime="INTRADAY")
    assert res_part["status"] == "PARTIAL_CLOSED"
    assert res_part["remaining_qty"] < 10.0
    assert res_part["realized_pnl"] > 0

    # 3) Near market close -> CLOSE_EOD closes remainder and writes book_type="intraday" trade
    after_part = db.get_positions()[0]
    tz = ZoneInfo("America/New_York")
    eod_ts = int(datetime(2026, 12, 10, 15, 53, tzinfo=tz).timestamp())
    plan_eod = trader.evaluate_position_management(after_part, bars_partial, market="USA", now_ts=eod_ts)
    assert plan_eod["action"] == "CLOSE_EOD"
    res_eod = oms.apply_position_management_action(after_part, plan_eod, regime="INTRADAY")
    assert res_eod["status"] == "CLOSED"
    assert db.get_positions() == []
    trades = db.get_trade_history(limit=10)
    assert len(trades) == 1
    assert trades[0]["book_type"] == "intraday"


def test_long_term_screener_llm_research_and_persistence(tmp_path):
    db = TradingDatabase(db_path=str(tmp_path / "trading_lt.db"))
    daily_bars = _make_daily_bullish_bars(220, start_price=100.0, step=0.45)

    feed = MagicMock()
    feed.get_latest_bars.return_value = daily_bars
    feed.get_ohlcv_arrays.return_value = {
        "opens": [b["open"] for b in daily_bars],
        "highs": [b["high"] for b in daily_bars],
        "lows": [b["low"] for b in daily_bars],
        "closes": [b["close"] for b in daily_bars],
        "volumes": [b["volume"] for b in daily_bars],
    }
    feed.backfill_historical.return_value = len(daily_bars)

    engine = LongTermResearchEngine(data_feed=feed, database=db)

    fake_info = {
        "sector": "Technology",
        "revenueGrowth": 0.24,
        "earningsGrowth": 0.28,
        "returnOnEquity": 0.22,
        "operatingMargins": 0.25,
        "forwardPE": 26.0,
        "debtToEquity": 35.0,
        "marketCap": 2_500_000_000_000,
    }
    mock_ticker = MagicMock()
    mock_ticker.info = fake_info
    mock_ticker.news = [{"title": "Strong cloud growth beats expectations", "publisher": "Reuters"}]

    llm_json = (
        '{"stance": "ACCUMULATE", "conviction": 85, "horizon_months": 12, '
        '"bull_case": "Cloud margin expansion.", "bear_case": "Valuation multiple compression.", '
        '"catalysts": ["AI enterprise rollout"], "risks": ["Rate spike"], '
        '"ideal_buy_zone": "190.00 - 205.00", "invalidation_price": 170.0}'
    )

    with patch("yfinance.Ticker", return_value=mock_ticker), \
         patch("agent.core.llm_settings_store.get_runtime_llm_config", return_value={"llm": {}}), \
         patch("agent.core.llm_provider.invoke_llm_chat", return_value={"text": llm_json}):
        ranked = engine.scan_market(market="USA", symbols=["AAPL", "MSFT"], top_n=2)
        assert len(ranked) == 2
        assert ranked[0]["growth_score"] >= 60.0
        assert ranked[0]["fundamentals"]["sector"] == "Technology"

        thesis = engine.research_symbol("AAPL", market="USA")
        assert thesis["stance"] == "ACCUMULATE"
        assert thesis["conviction"] == 85.0
        assert thesis["thesis"]["llm_backed"] is True

        # Persisted in SQLite long_term_theses
        saved = db.get_long_term_theses(market="USA", limit=10)
        assert any(s["symbol"] == "AAPL" and s["thesis"]["catalysts"] == ["AI enterprise rollout"] for s in saved)

        # Signal generation builds book_type="long_term" LONG signals
        sigs = engine.generate_long_term_signals(market="USA", min_conviction=72.0, min_growth_score=60.0)
        assert len(sigs) >= 1
        assert sigs[0]["book_type"] == "long_term"
        assert sigs[0]["direction"] == "LONG"


def test_autonomous_loop_dual_book_isolation_and_status(tmp_path):
    db = TradingDatabase(db_path=str(tmp_path / "trading_loop.db"))
    loop_obj = AutonomousTradingLoop.__new__(AutonomousTradingLoop)
    loop_obj.config = {
        **AutonomousTradingLoop.DEFAULT_CONFIG,
        "max_intraday_positions": 1,
        "max_long_term_positions": 2,
    }
    loop_obj.database = db
    loop_obj.broker = MagicMock()
    loop_obj.broker.get_status.return_value = {"connected": False}
    loop_obj.llm_budget = None
    loop_obj.learning_engine = None
    loop_obj.ta_adapter = None
    loop_obj._thread = None
    loop_obj._shutdown = False
    loop_obj._bar_counter = 1
    loop_obj._latest_index_bias = {"bias": "BULLISH", "symbol": "SPY"}

    db.save_position({
        "symbol": "AAPL",
        "side": "LONG",
        "quantity": 5,
        "avg_entry_price": 200.0,
        "current_price": 202.0,
        "unrealized_pnl": 10.0,
        "book_type": "intraday",
    })

    # Intraday book reached cap (1), but Long-Term book is still open
    assert loop_obj._can_open_book_position("intraday", "MSFT") is False
    assert loop_obj._can_open_book_position("long_term", "MSFT") is True

    status = AutonomousTradingLoop.get_status(loop_obj)
    assert status["book_mode"] == "dual"
    assert status["books"]["intraday"]["open_positions"] == 1
    assert status["books"]["long_term"]["open_positions"] == 0


def test_trading_singleton_start_stop_analyze_and_manual_order(tmp_path):
    from fastapi.testclient import TestClient
    import agent.api_server as api_srv
    import agent.trading.trading_api as trading_api_mod

    db = TradingDatabase(db_path=str(tmp_path / "api_trading.db"))
    bars = _make_ny_5m_bars(curr_bars=25, base_price=150.0, trend=0.25)

    loop_stub = AutonomousTradingLoop.__new__(AutonomousTradingLoop)
    loop_stub.config = {**AutonomousTradingLoop.DEFAULT_CONFIG, "market": "USA"}
    loop_stub.database = db
    loop_stub.broker = MagicMock()
    loop_stub.broker.is_connected = False
    loop_stub.broker.get_status.return_value = {"connected": False}
    loop_stub.broker.circuit_breaker = MagicMock()
    loop_stub.broker.circuit_breaker.get_state.return_value = {"is_open": False, "failures": 0}
    loop_stub.kill_switch = MagicMock()
    loop_stub.kill_switch.is_active = False
    loop_stub.kill_switch.activation_reason = ""
    loop_stub.data_feed = MagicMock()
    loop_stub.data_feed.get_latest_bars.return_value = bars
    loop_stub.indicators = MagicMock()
    loop_stub.intraday_trader = IntradayDayTrader()
    loop_stub.order_manager = OrderManager(database=db, compliance_layer=None, confidence_engine=None)
    loop_stub.learning_engine = None
    loop_stub.llm_budget = None
    loop_stub.ta_adapter = None
    loop_stub._thread = None
    loop_stub._shutdown = False
    loop_stub._bar_counter = 0
    loop_stub._latest_index_bias = {"bias": "BULLISH", "symbol": "SPY"}

    # Fake alive thread toggle on start/stop
    fake_thread = MagicMock()
    fake_thread.is_alive.return_value = True

    def _start():
        loop_stub._thread = fake_thread
        loop_stub._shutdown = False

    def _stop():
        loop_stub._shutdown = True
        fake_thread.is_alive.return_value = False
        loop_stub._thread = None

    loop_stub.start = _start
    loop_stub.stop = _stop

    orig_loop = api_srv._autonomous_loop
    orig_ta_loop = trading_api_mod._trading_loop
    try:
        api_srv._autonomous_loop = loop_stub
        trading_api_mod.set_trading_loop(loop_stub)
        client = TestClient(api_srv.app)

        # Shared singleton Start -> System status reflects running -> Stop reflects stopped
        r_start = client.post("/api/trading/start", json={"mode": "paper", "symbols": ["AAPL"], "initial_capital": 10000})
        assert r_start.status_code == 200
        assert r_start.json()["running"] is True
        assert client.get("/api/trading/system").json()["running"] is True

        r_stop = client.post("/api/trading/stop")
        assert r_stop.status_code == 200
        assert r_stop.json()["running"] is False
        assert client.get("/api/trading/system").json()["running"] is False

        # Manual BUY opens position -> Close endpoint closes it & records trade -> equity-curve seeded
        r_buy = client.post("/api/trading/order", json={"symbol": "AAPL", "side": "BUY", "quantity": 2, "order_type": "MARKET"})
        assert r_buy.status_code == 200
        assert r_buy.json()["status"] == "FILLED"
        assert len(db.get_positions()) == 1

        r_close = client.post("/api/trading/positions/AAPL/close")
        assert r_close.status_code == 200
        assert r_close.json()["status"] == "CLOSED"
        assert len(db.get_positions()) == 0
        assert len(db.get_trade_history(limit=10)) == 1

        # Built-in fallback analysis works even when TradingAgents package is absent
        r_an = client.post("/api/trading/analyze/AAPL")
        assert r_an.status_code == 200
        assert "debate_summary" in r_an.json()["analysis"]

        # Performance endpoints return seeded equity points and strategy stats
        r_eq = client.get("/api/trading/equity-curve")
        assert r_eq.status_code == 200
        assert len(r_eq.json()["data"]) >= 2
        assert client.get("/api/trading/strategy-stats").status_code == 200
    finally:
        api_srv._autonomous_loop = orig_loop
        trading_api_mod.set_trading_loop(orig_ta_loop)


def test_ml_holdout_accuracy_live_rvol_and_copilot_structure():
    import math
    import time as _t
    from agent.trading.ml_predictor import MLPredictor, SKLEARN_AVAILABLE
    from agent.trading.trading_chat_agent import TradingChatAgent

    # 1. ML Predictor uses chronological out-of-sample holdout rather than 100% in-sample overfit
    if SKLEARN_AVAILABLE:
        n = 160
        closes = [100.0 + math.sin(i * 0.65) * 1.4 + ((i % 5) - 2) * 0.35 for i in range(n)]
        highs = [c + 0.6 for c in closes]
        lows = [c - 0.6 for c in closes]
        vols = [1000.0 + (i % 7) * 120.0 for i in range(n)]
        ml = MLPredictor()
        pred = ml.predict(closes, highs, lows, vols, closes)
        assert pred is not None
        assert 0.0 <= pred["model_accuracy"] < 0.99

    # 2. Live still-forming 5m bar (~20s old with partial volume) uses previous completed bar for RVOL
    trader = IntradayDayTrader()
    now = _t.time()
    live_bars = []
    for i in range(25):
        bar_open = now - (24 - i) * 300.0 - 20.0  # Last bar opened 20s ago
        live_bars.append({
            "timestamp": bar_open,
            "open": 100.0,
            "high": 100.5,
            "low": 99.8,
            "close": 100.2,
            "volume": 80.0 if i == 24 else 1200.0,
        })
    ctx = trader.compute_intraday_levels(live_bars, market="USA")
    assert ctx["rvol"] >= 0.8

    # 3. TradingChatAgent structure report includes active timeframe, intraday VWAP/PDH/PDL, and Confluence
    chat = TradingChatAgent()
    chat.update_state(
        structure={
            "active_symbol": "AAPL",
            "timeframe": "5m",
            "latest_price": 341.12,
            "detected_patterns": ["bullish_engulfing"],
            "support_levels": [338.21],
            "resistance_levels": [341.81],
            "setup_grade": "A",
            "confluence_action": "BUY",
            "confluence_score": 0.82,
            "rr_ratio": 2.1,
            "entry_price": 341.12,
            "target_price": 343.0,
            "stop_price": 340.2,
        },
        intraday={
            "available": True,
            "session_phase": "MORNING_TREND",
            "vwap": 340.40,
            "pdh": 341.44,
            "pdl": 340.30,
            "orb_high": 341.20,
            "orb_low": 340.12,
            "rvol": 1.35,
            "index_bias": {"bias": "BULLISH"},
        },
    )
    out = chat._explain_structure()["response"]
    assert "AAPL · 5m" in out
    assert "VWAP=340.4" in out
    assert "PDH=341.44" in out
    assert "338.21" in out
    assert "Grade A" in out


def test_ml_feature_matrix_causality_slot_isolation_and_confluence_neutral_abstain(tmp_path):
    import numpy as np
    from agent.trading.feature_engine import ML_FEATURE_DIM, FeatureEngine
    from agent.trading.ml_predictor import MLPredictor
    from agent.trading.confluence_engine import evaluate_trade_confluence

    n = 260
    base_ts = 1765000000
    ts = [base_ts + i * 300 for i in range(n)]
    closes = [100.0 + 0.08 * i + (0.6 if i % 5 < 3 else -0.4) for i in range(n)]
    highs = [c + 0.55 for c in closes]
    lows = [c - 0.55 for c in closes]
    vols = [12000.0 + (i % 9) * 800.0 for i in range(n)]
    idx_bars = [{"time": ts[i], "close": 500.0 + 0.05 * i} for i in range(n)]

    mat1 = FeatureEngine.extract_ml_matrix(
        closes=closes, highs=highs, lows=lows, volumes=vols, opens=closes,
        timestamps=ts, market="USA", index_bars=idx_bars,
    )
    assert mat1 is not None
    assert mat1.shape == (n - 50, ML_FEATURE_DIM)
    assert np.isfinite(mat1).all()

    # Mutate ONLY the very last bar (t = n - 1) and confirm earlier row (t = n - 2) is invariant (strictly causal)
    closes_future = list(closes)
    closes_future[-1] += 25.0
    highs_future = list(highs)
    highs_future[-1] += 25.0
    mat2 = FeatureEngine.extract_ml_matrix(
        closes=closes_future, highs=highs_future, lows=lows, volumes=vols, opens=closes_future,
        timestamps=ts, market="USA", index_bars=idx_bars,
    )
    assert mat2 is not None
    assert np.allclose(mat1[:-1], mat2[:-1], atol=1e-6)

    # Per-symbol isolation inside MLPredictor + valid abstention output
    ml = MLPredictor(model_dir=str(tmp_path))
    p_aapl = ml.predict(closes, highs, lows, vols, closes, symbol="AAPL", timeframe="5m", timestamps=ts, index_bars=idx_bars)
    p_tsla = ml.predict([c * 2.0 for c in closes], [h * 2.0 for h in highs], [l * 2.0 for l in lows], vols, [c * 2.0 for c in closes], symbol="TSLA", timeframe="5m", timestamps=ts, index_bars=idx_bars)
    assert p_aapl is not None and p_tsla is not None
    assert ("AAPL", "5m") in ml._slots and ("TSLA", "5m") in ml._slots
    if p_aapl["abstained"]:
        assert p_aapl["action"] == "HOLD"
        assert p_aapl["confidence"] == 0.5

    # Confluence engine must treat an abstaining ML prediction as neutral rather than conflicting
    ohlcv = {"opens": closes[-80:], "highs": highs[-80:], "lows": lows[-80:], "closes": closes[-80:], "volumes": vols[-80:]}
    conf = evaluate_trade_confluence(
        ohlcv=ohlcv,
        direction="LONG",
        ml_prediction={"direction": "DOWN", "action": "HOLD", "abstained": True, "confidence": 0.5},
    )
    assert conf["available"] is True
    assert conf["ml_conflict"] is False


def test_combined_pipeline_walkforward_backtester_and_endpoint(tmp_path):
    from fastapi.testclient import TestClient
    import agent.api_server as api_srv
    import agent.trading.trading_api as trading_api_mod
    from agent.trading.combined_backtester import evaluate_combined_pipeline
    from agent.trading.indicators_engine import IndicatorsEngine

    # Construct multi-day trending 15m NY bars for causal walk-forward test
    prev = _make_ny_5m_bars(curr_bars=0, prev_bars=75, base_price=140.0, trend=0.04)
    curr = _make_ny_5m_bars(curr_bars=75, prev_bars=0, base_price=145.0, trend=0.14)
    bars = prev + [
        {**b, "timestamp": b["timestamp"] + i * 600, "volume": b["volume"] * (1.8 if i > 10 else 1.0)}
        for i, b in enumerate(curr)
    ]
    idx_bars = [{**b, "open": b["open"] * 2.0, "high": b["high"] * 2.0, "low": b["low"] * 2.0, "close": b["close"] * 2.0} for b in bars]

    res = evaluate_combined_pipeline(
        symbol="AAPL",
        bars=bars,
        timeframe="15m",
        market="USA",
        index_bars=idx_bars,
        min_grade="B",
    )
    assert res["status"] == "OK"
    assert res["bars_evaluated"] > 20
    assert "baseline_ml" in res and "combined_pipeline" in res
    assert 0.0 <= res["combined_pipeline"]["win_rate"] <= 1.0

    # Verify /api/trading/backtest-pipeline FastAPI endpoint
    db = TradingDatabase(db_path=str(tmp_path / "bt_pipe.db"))
    loop_stub = AutonomousTradingLoop.__new__(AutonomousTradingLoop)
    loop_stub.config = {**AutonomousTradingLoop.DEFAULT_CONFIG, "symbols": ["AAPL"], "market": "USA"}
    loop_stub.database = db
    loop_stub.indicators = IndicatorsEngine()
    loop_stub.intraday_trader = IntradayDayTrader()
    loop_stub.earnings_guard = None
    loop_stub.data_feed = MagicMock()
    loop_stub.data_feed.get_latest_bars.return_value = bars

    prev_loop = api_srv._autonomous_loop
    prev_api_loop = trading_api_mod._trading_loop
    api_srv._autonomous_loop = loop_stub
    trading_api_mod.set_trading_loop(loop_stub)
    try:
        client = TestClient(api_srv.app)
        resp = client.post(
            "/api/trading/backtest-pipeline",
            json={"symbol": "AAPL", "timeframe": "15m", "limit": 200, "min_grade": "B"},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == "OK"
        assert "combined_pipeline" in body
    finally:
        api_srv._autonomous_loop = prev_loop
        trading_api_mod.set_trading_loop(prev_api_loop)


def test_trading_agents_v070_wiring_and_db_cache(tmp_path):
    from agent.trading.ta_adapter import TradingAgentsAdapter, _ensure_openai_v1_url, _normalize_ta_symbol

    db = TradingDatabase(db_path=str(tmp_path / "ta_cache.db"))
    adapter = TradingAgentsAdapter(database=db)
    assert adapter.is_available is True
    assert _normalize_ta_symbol("NIFTY 50") == "^NSEI"
    assert _normalize_ta_symbol("BTC/USDT") == "BTC-USD"
    assert _ensure_openai_v1_url("http://127.0.0.1:11434") == "http://127.0.0.1:11434/v1"

    cfg = adapter._build_runtime_graph_config()
    assert cfg.get("llm_provider")
    assert cfg.get("deep_think_llm")
    assert cfg.get("checkpoint_enabled") is False

    # Simulate v0.7.0 TradingAgentsGraph.propagate tuple return (final_state, rating)
    fake_state = {
        "market_report": "Trend bullish above VWAP and 50 EMA.",
        "sentiment_report": "Positive social momentum.",
        "news_report": "Strong AI hardware demand catalysts.",
        "fundamentals_report": "Expanding gross margins.",
        "investment_debate_state": {"judge_decision": "Bull case outweighs near-term valuation concerns."},
        "risk_debate_state": {"judge_decision": "Moderate position sizing within 1R stop."},
        "final_trade_decision": "- **Rating**: Overweight\nStrong structural setup.",
    }
    fake_graph = MagicMock()
    fake_graph.propagate.return_value = (fake_state, "Overweight")
    adapter._ta_graph_class = MagicMock(return_value=fake_graph)

    res = adapter.analyze("AAPL", trade_date="2026-12-12")
    assert res["direction"] == "BUY"
    assert res["conviction"] == 0.68
    assert res["rating"] == "Overweight"
    assert "Bull case" in res["debate_summary"]
    assert "Moderate position sizing" in res["risk_assessment"]

    # Confirm DB persistence & fixed get_ta_analysis_cache alias
    db_hit = db.get_ta_analysis_cache("AAPL")
    assert db_hit is not None
    assert db_hit["conviction"] == 0.68
    assert "Moderate position sizing" in db_hit["risk_assessment"]
    assert db_hit["analyst_reports"].get("rating") == "Overweight"
    assert "Trend bullish" in db_hit["analyst_reports"].get("technical", "")


def test_brier_calibration_skill_harness_journal_and_benchmark(tmp_path):
    import asyncio
    from agent.skills.skill_loader import SkillLoader
    from agent.trading.calibration_engine import ForecastCalibrationEngine
    from agent.trading.combined_backtester import evaluate_watchlist_benchmark
    from agent.trading.indicators_engine import IndicatorsEngine
    from agent.trading.trading_chat_agent import TradingChatAgent
    import agent.api_server as api_srv
    import agent.trading.trading_api as trading_api_mod

    db = TradingDatabase(db_path=str(tmp_path / "cal_bench.db"))
    cal = ForecastCalibrationEngine(database=db)

    # Synthetic 15m series sloping up cleanly
    bars = []
    px = 100.0
    t0 = 1770000000
    for i in range(180):
        o = px
        c = px + 0.35
        h = max(o, c) + 0.25
        l = min(o, c) - 0.10
        bars.append({"timestamp": t0 + i * 900, "open": o, "high": h, "low": l, "close": c, "volume": 100000})
        px = c

    # Record 12 past BUY predictions with valid TP/SL targets that should hit TP cleanly
    for idx in range(0, 60, 5):
        b = bars[idx]
        cal.record_prediction(
            symbol="AAPL",
            timeframe="15m",
            bar_time=b["timestamp"],
            entry_price=b["close"],
            stop_price=b["close"] - 2.0,
            target_price=b["close"] + 1.2,
            ml_prediction={"direction": "UP", "action": "BUY", "abstained": False, "raw_probabilities": {"BUY": 0.72, "HOLD": 0.18, "SELL": 0.10}},
            confluence={"recommended_action": "BUY", "candidate_direction": "LONG", "confluence_score": 0.80},
            chart_vision={"dominant_signal": "BUY", "confidence": 0.75},
            lookforward=10,
        )

    newly_graded = cal.grade_against_bars("AAPL", "15m", bars)
    assert newly_graded == 12
    # Also verify causal warmup_from_history seeds & grades >= 10 checkpoints on a fresh symbol
    seeded_graded = cal.warmup_from_history("NVDA", "15m", bars)
    assert seeded_graded >= 10
    nvda_sum = cal.get_summary("NVDA", "15m")
    assert nvda_sum["status"] == "CALIBRATED"
    assert nvda_sum["graded_count"] >= 10
    summary = cal.get_summary("AAPL", "15m")
    assert summary["status"] == "CALIBRATED"
    assert summary["empirical_win_rate"] == 1.0
    assert summary["brier_score"] < 0.25
    assert summary["calibration_gate_passed"] is True
    assert abs(sum(summary["adaptive_weights"].values()) - 1.0) < 0.02

    # Verify Trade Journal X-Ray aggregation + TradingChatAgent handlers
    db.save_trade(
        {
            "trade_id": "TR-1",
            "symbol": "AAPL",
            "direction": "LONG",
            "entry_price": 100.0,
            "exit_price": 104.0,
            "quantity": 10,
            "gross_pnl": 40.0,
            "net_pnl": 40.0,
            "r_achieved": 2.0,
            "strategy_name": "confluence_aplus",
            "opened_at": t0,
            "closed_at": t0 + 900,
        }
    )
    journal_sum = db.get_trade_journal_summary()
    assert journal_sum["total_trades"] == 1
    assert journal_sum["best_strategy"]["strategy"] == "confluence_aplus"

    chat = TradingChatAgent()
    chat.update_state(calibration=summary, journal_summary=journal_sum)
    assert "Brier Score" in chat._explain_calibration()["response"]
    assert "confluence_aplus" in chat._explain_journal()["response"]
    assert api_srv._extract_chat_backtest_target("Backtest 5m VWAP + A+ Confluence on NVDA", "AAPL", "15m", ["AAPL", "MSFT", "NVDA"]) == ("NVDA", "5m")
    assert api_srv._extract_chat_backtest_target("backtest NIFTY 50 15m", "AAPL", "5m", ["AAPL", "NIFTY 50"]) == ("NIFTY 50", "15m")

    # Verify Watchlist Benchmark runner across multiple symbols
    bench = evaluate_watchlist_benchmark(
        symbol_bars={"AAPL": bars, "MSFT": bars},
        timeframe="15m",
        market="USA",
        min_grade="B",
    )
    assert bench["status"] == "OK"
    assert bench["symbols_tested"] == 2

    # Verify TradingSkill is discovered by Sutra's native SkillLoader & executes real engines
    loader = SkillLoader()
    discovered = loader.discover()
    assert "trading" in discovered
    tr_skill = loader.load("trading")
    assert tr_skill is not None and tr_skill.name == "trading"

    loop_stub = AutonomousTradingLoop.__new__(AutonomousTradingLoop)
    loop_stub.config = {**AutonomousTradingLoop.DEFAULT_CONFIG, "symbols": ["AAPL"], "market": "USA"}
    loop_stub.database = db
    loop_stub.indicators = IndicatorsEngine()
    loop_stub.intraday_trader = IntradayDayTrader()
    loop_stub.calibration_engine = cal
    loop_stub.learning_engine = None
    loop_stub.ml_predictor = None
    loop_stub.ta_adapter = None
    loop_stub.data_feed = MagicMock()
    loop_stub.data_feed.get_latest_bars.return_value = bars

    prev_loop = api_srv._autonomous_loop
    prev_api_loop = trading_api_mod._trading_loop
    api_srv._autonomous_loop = loop_stub
    trading_api_mod.set_trading_loop(loop_stub)
    try:
        res_port = asyncio.run(tr_skill.execute("view_portfolio", {}))
        assert res_port.success is True
        res_cal = asyncio.run(tr_skill.execute("check_calibration", {"symbol": "AAPL", "timeframe": "15m"}))
        assert res_cal.success is True and res_cal.data["graded_count"] == 12
        res_j = asyncio.run(tr_skill.execute("audit_journal", {}))
        assert res_j.success is True and res_j.data["journal"]["total_trades"] == 1
        res_exec = asyncio.run(tr_skill.execute("request_execution", {"symbol": "AAPL"}))
        assert res_exec.success is False  # human confirmation guard stays strict
    finally:
        api_srv._autonomous_loop = prev_loop
        trading_api_mod.set_trading_loop(prev_api_loop)
