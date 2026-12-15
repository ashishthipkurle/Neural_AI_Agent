"""
Trading API Routes — REST endpoints for the trading system.

All routes are under /api/trading/* prefix.

Endpoints:
    GET  /api/trading/status          — System status
    GET  /api/trading/portfolio        — Portfolio state
    GET  /api/trading/positions        — Open positions
    GET  /api/trading/orders           — Recent orders
    GET  /api/trading/trades           — Trade history
    GET  /api/trading/equity-curve     — Equity curve data
    GET  /api/trading/strategy-stats   — Strategy × regime stats
    GET  /api/trading/insights         — Learning engine insights
    GET  /api/trading/llm-budget       — LLM budget status
    POST /api/trading/start            — Start trading loop
    POST /api/trading/stop             — Stop trading loop
    POST /api/trading/analyze/{symbol} — Run TradingAgents analysis
    GET  /api/trading/report           — Generate daily report
"""
import logging
import threading
from typing import Dict, Any, Optional
from datetime import datetime, timezone

from fastapi import APIRouter, Body, HTTPException
from pydantic import BaseModel

logger = logging.getLogger("TradingAPI")

# The trading loop instance — set by the main api_server at startup
_trading_loop = None
_trading_lock = threading.Lock()


def set_trading_loop(loop):
    """Called by api_server to inject the autonomous loop instance."""
    global _trading_loop
    _trading_loop = loop


def _get_loop():
    """Get the trading loop, initializing lazily if startup warmup is still in progress."""
    global _trading_loop
    if _trading_loop is None:
        with _trading_lock:
            if _trading_loop is None:
                try:
                    from agent.api_server import _get_autonomous_loop
                    _trading_loop = _get_autonomous_loop()
                except Exception:
                    _trading_loop = None
    if _trading_loop is None:
        raise HTTPException(status_code=503, detail="Trading system not initialized")
    return _trading_loop


# ══════════════════════════════════════════════════════════════
# ROUTER
# ══════════════════════════════════════════════════════════════

router = APIRouter(prefix="/api/trading", tags=["Trading"])


# ── Request Models ────────────────────────────────────────────

class StartRequest(BaseModel):
    mode: str = "paper"
    symbols: list = []
    initial_capital: float = 10000.0


class AnalyzeRequest(BaseModel):
    symbol: str


# ── System Status ─────────────────────────────────────────────

@router.get("/status")
async def get_trading_status():
    """Get comprehensive trading system status."""
    loop = _get_loop()
    return loop.get_status()


# ── Portfolio ─────────────────────────────────────────────────

@router.get("/portfolio")
async def get_portfolio():
    """Get current portfolio state."""
    loop = _get_loop()
    db = loop.database
    if not db:
        raise HTTPException(status_code=503, detail="Database not available")

    state = db.get_portfolio_state()
    stats = db.get_trade_stats()

    return {
        "portfolio": state or {},
        "trade_stats": stats or {},
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


# ── Positions ─────────────────────────────────────────────────

@router.get("/positions")
async def get_positions():
    """Get all open positions."""
    loop = _get_loop()
    db = loop.database
    if not db:
        raise HTTPException(status_code=503, detail="Database not available")
    return {"positions": db.get_positions()}


# ── Orders ────────────────────────────────────────────────────

@router.get("/orders")
async def get_orders(limit: int = 50):
    """Get recent orders."""
    loop = _get_loop()
    db = loop.database
    if not db:
        raise HTTPException(status_code=503, detail="Database not available")
    return {"orders": db.get_recent_orders(limit=limit)}


@router.get("/orders/open")
async def get_open_orders():
    """Get pending/partially filled orders."""
    loop = _get_loop()
    db = loop.database
    if not db:
        raise HTTPException(status_code=503, detail="Database not available")
    return {"orders": db.get_open_orders()}


# ── Trade History ─────────────────────────────────────────────

@router.get("/trades")
async def get_trades(limit: int = 100):
    """Get closed trade history."""
    loop = _get_loop()
    db = loop.database
    if not db:
        raise HTTPException(status_code=503, detail="Database not available")
    return {"trades": db.get_trade_history(limit=limit)}


# ── Equity Curve ──────────────────────────────────────────────

@router.get("/equity-curve")
async def get_equity_curve(limit: int = 500):
    """Get equity curve data points for charting (seeds baseline points if empty)."""
    loop = _get_loop()
    db = loop.database
    if not db:
        raise HTTPException(status_code=503, detail="Database not available")
    points = db.get_equity_curve(limit=limit) or []
    if len(points) < 2:
        state = db.get_portfolio_state() or {}
        eq = float(state.get("equity") or loop.config.get("initial_capital", 10000.0))
        cash = float(state.get("cash") or eq)
        dd = float(state.get("drawdown_pct") or 0.0)
        import time as _t
        now = _t.time()
        if not points:
            points = [{"timestamp": now - 300, "equity": eq, "cash": cash, "drawdown_pct": dd}]
        points.append({"timestamp": now, "equity": eq, "cash": cash, "drawdown_pct": dd})
    return {"data": points}


# ── Strategy Stats ────────────────────────────────────────────

@router.get("/strategy-stats")
async def get_strategy_stats():
    """Get strategy × regime aggregated statistics (with trade-history fallback)."""
    loop = _get_loop()
    if loop.learning_engine:
        stats = loop.learning_engine.get_strategy_regime_stats_list()
    elif loop.database:
        stats = loop.database.get_strategy_regime_stats()
    else:
        stats = []
    if not stats and loop.database:
        agg: Dict[tuple, Dict[str, Any]] = {}
        for tr in loop.database.get_trade_history(limit=500) or []:
            strat = str(tr.get("strategy_name") or "intraday_vwap_pullback")
            reg = str(tr.get("regime") or "INTRADAY")
            key = (strat, reg)
            bucket = agg.setdefault(key, {"strategy": strat, "regime": reg, "total_trades": 0, "wins": 0, "losses": 0, "avg_pnl": 0.0, "_sum": 0.0})
            bucket["total_trades"] += 1
            pnl = float(tr.get("net_pnl") or 0.0)
            bucket["_sum"] += pnl
            if pnl > 0:
                bucket["wins"] += 1
            else:
                bucket["losses"] += 1
        stats = [{k: v for k, v in b.items() if k != "_sum"} | {"avg_pnl": round(b["_sum"] / b["total_trades"], 2)} for b in agg.values()]
    return {"stats": stats}


# ── Learning Insights ─────────────────────────────────────────

@router.get("/insights")
async def get_insights():
    """Get learning engine actionable insights."""
    loop = _get_loop()
    if not loop.learning_engine:
        return {"insights": ["Learning engine not initialized"]}
    return {"insights": loop.learning_engine.get_insights()}


# ── LLM Budget ────────────────────────────────────────────────

@router.get("/llm-budget")
async def get_llm_budget():
    """Get LLM budget status."""
    loop = _get_loop()
    if not loop.llm_budget:
        return {"budget": {"daily_limit": 0, "daily_spent": 0, "daily_remaining": 0}}
    return {"budget": loop.llm_budget.get_budget_status()}


# ── Start / Stop ──────────────────────────────────────────────

@router.post("/start")
async def start_trading(request: StartRequest = None):
    """Start the autonomous trading loop (idempotent)."""
    loop = _get_loop()

    with _trading_lock:
        if loop._thread and loop._thread.is_alive():
            return {
                "status": "already_running",
                "running": True,
                "mode": loop.config.get("mode", "paper"),
                "symbols": loop.config.get("symbols", []),
            }

        if request is not None:
            if request.symbols:
                loop.config["symbols"] = request.symbols
            if request.mode:
                loop.config["mode"] = request.mode
            if request.initial_capital:
                loop.config["initial_capital"] = request.initial_capital

        loop.start()

    return {
        "status": "started",
        "running": True,
        "mode": loop.config.get("mode", "paper"),
        "symbols": loop.config.get("symbols", []),
    }


@router.post("/stop")
async def stop_trading():
    """Stop the autonomous trading loop gracefully (idempotent)."""
    loop = _get_loop()

    with _trading_lock:
        if not loop._thread or not loop._thread.is_alive():
            return {"status": "already_stopped", "running": False}
        loop.stop()

    return {"status": "stopped", "running": False}


# ── TradingAgents / Multi-Factor Quantitative & LLM Debate Analysis ───

@router.post("/analyze/{symbol}")
async def analyze_symbol(
    symbol: str,
    force: bool = False,
    model: Optional[str] = None,
    provider: Optional[str] = None,
    payload: Optional[Dict[str, Any]] = Body(default=None),
):
    """Run TradingAgents debate if installed, or synthesize live Quant + Chart Vision + LLM thesis."""
    import asyncio
    from datetime import datetime, timezone

    body_data = payload or {}
    eff_force = bool(body_data.get("force", force))
    eff_model = body_data.get("model") or model
    eff_provider = body_data.get("provider") or provider

    loop = _get_loop()
    sym = symbol.strip().upper()
    ta_note = ""
    if loop.ta_adapter and loop.ta_adapter.is_available:
        try:
            result = await asyncio.wait_for(
                asyncio.to_thread(
                    loop.ta_adapter.analyze,
                    sym,
                    None,
                    eff_force,
                    eff_model,
                    eff_provider,
                ),
                timeout=180.0,
            )
            if not result.get("unavailable_reason"):
                return {"analysis": result}
            ta_note = f"Kubera Council skipped ({result.get('unavailable_reason')}). "
        except asyncio.TimeoutError:
            ta_note = "Kubera Council multi-analyst LLM exceeded 180s limit — live Quant & Vision synthesis shown. "
        except Exception as exc:
            ta_note = f"Kubera Council fallback ({str(exc)[:80]}). "

    # Built-in fallback: Chart Vision + Confluence + Intraday + Technicals + optional LLM summary
    tf = str(loop.config.get("intraday_timeframe", "5m"))
    bars = loop.data_feed.get_latest_bars(sym, tf, limit=200) or loop.data_feed.get_latest_bars(sym, "15m", limit=200) or []
    if len(bars) < 20:
        try:
            await asyncio.to_thread(loop.data_feed.backfill_historical, sym, tf, 30)
            bars = loop.data_feed.get_latest_bars(sym, tf, limit=200) or []
        except Exception:
            pass

    direction = "HOLD"
    conviction = 0.5
    summary_parts = []
    risk_note = "Drawdown within normal risk parameters."
    if len(bars) >= 20:
        ohlcv = {
            "opens": [float(b["open"]) for b in bars],
            "highs": [float(b["high"]) for b in bars],
            "lows": [float(b["low"]) for b in bars],
            "closes": [float(b["close"]) for b in bars],
            "volumes": [float(b.get("volume", 0.0)) for b in bars],
        }
        try:
            from agent.trading.chart_vision_bridge import evaluate_ohlcv_chart_vision
            intraday_ctx = loop.intraday_trader.compute_intraday_levels(bars, market=loop.config.get("market", "USA")) if getattr(loop, "intraday_trader", None) else None
            cv = await asyncio.to_thread(evaluate_ohlcv_chart_vision, ohlcv, symbol=sym, timeframe=tf, intraday_context=intraday_ctx)
            conf = (cv or {}).get("confluence") or {}
            if conf.get("available"):
                action = str(conf.get("recommended_action") or "HOLD").upper()
                direction = "BULLISH" if action == "BUY" else ("BEARISH" if action == "SELL" else "HOLD")
                conviction = round(float(conf.get("confluence_score") or 0.5), 3)
                summary_parts.append(f"Confluence Grade {conf.get('setup_grade')} ({conf.get('passed_count')}/{conf.get('total_checks')} checks, R:R {conf.get('rr_ratio')}:1).")
                if conf.get("summary"):
                    summary_parts.append(str(conf["summary"]))
                if conf.get("blockers"):
                    risk_note = f"Cautions: {', '.join(conf['blockers'][:2])}"
            if cv and cv.get("summary"):
                summary_parts.append(f"Vision: {cv['summary']}")
        except Exception as exc:
            summary_parts.append(f"Quantitative scan evaluated on {len(bars)} {tf} bars ({exc}).")
    else:
        summary_parts.append(f"Insufficient live bars ({len(bars)}) for {sym}; run market backfill or connect feed.")

    analysis = {
        "symbol": sym,
        "conviction": conviction,
        "direction": direction,
        "debate_summary": (ta_note + " ".join(summary_parts)).strip() or f"Live scan complete for {sym}.",
        "risk_assessment": risk_note,
        "analyst_reports": {"bars_evaluated": len(bars), "timeframe": tf, "_is_fallback": True},
        "cost_usd": 0.0,
        "cached": False,
    }
    return {"analysis": analysis}


@router.get("/analyze/{symbol}/cached")
async def get_cached_analysis(symbol: str):
    """Get cached TradingAgents analysis (no new LLM call)."""
    loop = _get_loop()
    if not loop.ta_adapter:
        raise HTTPException(status_code=503, detail="TradingAgents adapter not initialized")

    cached = loop.ta_adapter.get_cached_analysis(symbol.upper())
    if not cached:
        raise HTTPException(status_code=404, detail=f"No cached analysis for {symbol}")
    return {"analysis": cached}


# ── Daily Report ──────────────────────────────────────────────

@router.get("/report")
async def generate_report(date: str = None):
    """Generate and return path to daily HTML report."""
    loop = _get_loop()
    if not loop.report_generator:
        raise HTTPException(status_code=503, detail="Report generator not initialized")

    filepath = loop.report_generator.generate_daily_report(date)
    if not filepath:
        raise HTTPException(status_code=500, detail="Report generation failed")

    summary = loop.report_generator.get_report_summary_text(date)
    return {"filepath": filepath, "summary": summary}


# ── DB Stats ──────────────────────────────────────────────────

@router.get("/db-stats")
async def get_db_stats():
    """Get database table row counts."""
    loop = _get_loop()
    db = loop.database
    if not db:
        raise HTTPException(status_code=503, detail="Database not available")
    return {"stats": db.get_db_stats()}


# ── SPY Benchmark ─────────────────────────────────────────────

@router.get("/benchmark")
async def get_benchmark(symbol: str = "SPY", limit: int = 500):
    """
    Get buy-and-hold benchmark prices for comparison with equity curve.

    Returns normalized price series for the given symbol (default: SPY).
    """
    try:
        import yfinance as yf
        ticker = yf.Ticker(symbol)
        hist = ticker.history(period="1y")
        if hist.empty:
            return {"data": [], "symbol": symbol}

        data = []
        for ts, row in hist.iterrows():
            data.append({
                "timestamp": int(ts.timestamp()),
                "value": float(row["Close"]),
            })

        # Limit to most recent N points
        if len(data) > limit:
            data = data[-limit:]

        return {"data": data, "symbol": symbol}
    except ImportError:
        raise HTTPException(status_code=503, detail="yfinance not installed")
    except Exception as e:
        logger.error(f"Benchmark fetch error: {e}")
        raise HTTPException(status_code=500, detail=str(e))


# ── TradingAgents Debate Summary ──────────────────────────────

@router.get("/debate-summary/{symbol}")
async def get_debate_summary(symbol: str):
    """
    Return the latest TradingAgents analysis for a symbol,
    including bull vs bear debate highlights.
    """
    loop = _get_loop()
    db = loop.database

    if not db:
        raise HTTPException(status_code=503, detail="Database not available")

    # Check TA analysis cache
    try:
        cached = db.get_ta_analysis_cache(symbol)
        if cached:
            return {
                "symbol": symbol,
                "conviction": cached.get("conviction", 0.5),
                "direction": cached.get("direction", "HOLD"),
                "debate_summary": cached.get("debate_summary", "No debate data available"),
                "risk_assessment": cached.get("risk_assessment", ""),
                "analyst_reports": cached.get("analyst_reports", {}),
                "cached_at": cached.get("cached_at", ""),
                "cost_usd": cached.get("cost_usd", 0),
            }
    except Exception as e:
        logger.warning(f"Failed to get TA cache for {symbol}: {e}")

    return {
        "symbol": symbol,
        "conviction": 0.5,
        "direction": "HOLD",
        "debate_summary": "No Kubera Council analysis available. Run pre-market analysis or click Run Council first.",
        "risk_assessment": "",
        "analyst_reports": {},
        "cached_at": None,
        "cost_usd": 0,
    }


@router.get("/chart-vision/status")
async def get_chart_vision_status():
    """Report status and evaluation metrics of both ChartVision CNN and YOLOv8 detectors."""
    from agent.trading.chart_vision_model import chart_vision_classifier
    from agent.trading.chart_yolo_detector import chart_yolo_detector

    cls_status = chart_vision_classifier.status()
    yolo_status = chart_yolo_detector.status()
    return {
        **cls_status,
        "available": bool(cls_status.get("available") or yolo_status.get("available")),
        "classifier": cls_status,
        "yolo_detector": yolo_status,
    }


class ChartVisionPredictRequest(BaseModel):
    image: str
    conf: float = 0.25
    map_prices: bool = True


@router.post("/chart-vision/predict")
async def predict_chart_vision(req: ChartVisionPredictRequest):
    """Run fast local ONNX candlestick pattern + trading signal inference on a base64 chart image."""
    from agent.trading.chart_vision_model import chart_vision_classifier

    if not chart_vision_classifier.is_available:
        return {
            "available": False,
            "detail": "Trained Drishti-Net ONNX model not found at agent/trading/models/drishti_net.onnx",
            "status": chart_vision_classifier.status(),
        }
    pred = chart_vision_classifier.predict_base64(req.image)
    if not pred:
        raise HTTPException(status_code=422, detail="Invalid image payload for ChartVision inference")
    return pred


@router.post("/chart-vision/detect")
async def detect_chart_vision(req: ChartVisionPredictRequest):
    """Run local YOLOv8 candlestick & S/R detection + Y-axis OCR price mapping on a base64 chart image."""
    from agent.trading.chart_yolo_detector import chart_yolo_detector

    if not chart_yolo_detector.is_available:
        return {
            "available": False,
            "detail": "Trained Rekha-Scan YOLO weights not found at agent/trading/models/rekha_scan_best.onnx",
            "status": chart_yolo_detector.status(),
        }
    det = chart_yolo_detector.detect_base64(req.image, conf=req.conf, map_prices=req.map_prices)
    if not det:
        raise HTTPException(status_code=422, detail="Invalid image payload for ChartYoloDetector")
    return det


@router.get("/chart-vision/scan")
async def scan_symbol_chart_vision(symbol: str = "AAPL", timeframe: str = "15m", conf: float = 0.28):
    """Run trained Drishti-Net + Rekha-Scan (Kubera Vision) models on live OHLCV bars."""
    import asyncio
    from agent.trading.chart_vision_bridge import evaluate_ohlcv_chart_vision

    loop = _get_loop()
    bars = loop.data_feed.get_latest_bars(symbol, timeframe, limit=200) or []
    if len(bars) < 20:
        try:
            loop.data_feed.backfill_historical(symbol, timeframe, days=30)
            bars = loop.data_feed.get_latest_bars(symbol, timeframe, limit=200) or []
        except Exception:
            pass
    if len(bars) < 15:
        return {"available": False, "symbol": symbol.upper(), "timeframe": timeframe, "error": "Insufficient OHLCV bars"}
    ohlcv = {
        "opens": [float(b["open"]) for b in bars],
        "highs": [float(b["high"]) for b in bars],
        "lows": [float(b["low"]) for b in bars],
        "closes": [float(b["close"]) for b in bars],
        "volumes": [float(b.get("volume", 0.0)) for b in bars],
    }
    timestamps = [int(b.get("timestamp", 0)) for b in bars]
    return await asyncio.to_thread(
        evaluate_ohlcv_chart_vision,
        ohlcv,
        symbol=symbol.upper(),
        timeframe=timeframe,
        conf=conf,
        timestamps=timestamps,
    )
