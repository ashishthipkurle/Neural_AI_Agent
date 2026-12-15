"""
Kubera Trading Skill — Real Sutra BaseSkill Adapter.

Exposes Kubera's live analysis, portfolio, causal walk-forward backtester,
multi-symbol watchlist benchmark, trade-journal audit, and live Brier
calibration tracking natively inside Sutra's `SkillLoader` / `SkillRouter`.

Strict safety guard: autonomous execution via skill calls stays blocked;
order execution requires the Trading Engine (`OrderManager`) or explicit user
confirmation in the Kubera Terminal UI.
"""

from __future__ import annotations

import asyncio
import logging
import re
from typing import Any, Dict, List, Optional

from agent.skills.base_skill import BaseSkill, SkillHealth, SkillManifest, SkillResult
from agent.trading.analysis_logger import AnalysisLogger


class TradingSkill(BaseSkill):
    """Kubera Quantitative Trading & Risk Skill wired into Sutra's BaseSkill harness."""

    def __init__(self) -> None:
        super().__init__()
        self.logger = logging.getLogger("Skill.trading")
        self.audit_logger = AnalysisLogger()
        self._health = SkillHealth.READY

    @property
    def name(self) -> str:
        return "trading"

    @property
    def manifest(self) -> SkillManifest:
        return SkillManifest(
            name="trading",
            version="2.0.0",
            description="Kubera trading intelligence, portfolio status, walk-forward backtest, journal audit, and Brier calibration.",
            actions=[
                "analyze_asset",
                "view_portfolio",
                "run_backtest",
                "benchmark_watchlist",
                "audit_journal",
                "check_calibration",
                "request_execution",
            ],
            requires=[],
            permissions=["read_market_data", "write_simulation_data"],
        )

    def on_load(self) -> None:
        self.logger.info("Initializing Kubera TradingSkill...")
        try:
            self.audit_logger.log(
                event_type="MODULE_STARTUP",
                actor="SYSTEM",
                payload={"message": "Kubera TradingSkill loaded (decision-support + causal audit)."},
            )
        except Exception:
            pass
        super().on_load()

    def can_handle(self, intent: str, context: Optional[Dict] = None) -> float:
        text = str(intent or "").lower()
        keywords = (
            "analyze chart",
            "stock",
            "nifty",
            "sensex",
            "crypto",
            "btc",
            "eth",
            "trading",
            "kubera",
            "backtest",
            "portfolio",
            "calibration",
            "brier",
            "trade journal",
            "watchlist",
        )
        return 0.85 if any(k in text for k in keywords) else 0.0

    @staticmethod
    def _resolve_loop():
        try:
            from agent.trading import trading_api
            if getattr(trading_api, "_trading_loop", None) is not None:
                return trading_api._trading_loop
        except Exception:
            pass
        try:
            from agent import api_server
            if getattr(api_server, "_autonomous_loop", None) is not None:
                return api_server._autonomous_loop
        except Exception:
            pass
        return None

    async def execute(
        self, action: str, params: Optional[Dict[str, Any]] = None, context: Optional[Dict[str, Any]] = None
    ) -> SkillResult:
        p = dict(params or {})
        act = str(action or "").strip()
        act_l = act.lower()

        try:
            self.audit_logger.log(
                event_type="SKILL_INVOCATION",
                actor="AGENT",
                payload={"action": act, "params": p},
            )
        except Exception:
            pass

        if act == "analyze_asset" or "analyze" in act_l or "scan" in act_l:
            return await self._analyze_asset(p, act)
        if act == "view_portfolio" or "portfolio" in act_l or "positions" in act_l:
            return await self._view_portfolio()
        if act == "benchmark_watchlist" or "benchmark" in act_l:
            return await self._benchmark_watchlist(p)
        if act == "run_backtest" or "backtest" in act_l:
            return await self._run_backtest(p, act)
        if act == "audit_journal" or "journal" in act_l or "shadow" in act_l or "trades" in act_l:
            return await self._audit_journal(p)
        if act == "check_calibration" or "calibrat" in act_l or "brier" in act_l:
            return await self._check_calibration(p)
        if act == "request_execution":
            return self._request_execution(p)

        return SkillResult(success=False, error=f"Unknown trading action: {act}")

    @staticmethod
    def _infer_symbol_tf(params: Dict[str, Any], raw_intent: str, default_sym: str = "AAPL") -> tuple[str, str]:
        sym = str(params.get("symbol") or params.get("asset") or "").strip().upper()
        tf = str(params.get("timeframe") or "").strip().lower()
        if not sym:
            m = re.search(r"\b(NIFTY\s*50|BANKNIFTY|[A-Z]{2,6}(?:\.NS)?)\b", raw_intent.upper())
            if m and m.group(1) not in {"RUN", "TEST", "BACKTEST", "ANALYZE", "SCAN", "ON", "FOR", "WITH"}:
                sym = m.group(1)
        if not tf:
            mtf = re.search(r"\b(1m|5m|15m|30m|1h|1d)\b", raw_intent.lower())
            tf = mtf.group(1) if mtf else "15m"
        return (sym or default_sym), tf

    async def _analyze_asset(self, params: Dict[str, Any], raw_intent: str = "") -> SkillResult:
        loop = self._resolve_loop()
        if not loop:
            return SkillResult(success=False, error="Kubera AutonomousTradingLoop is not initialized yet.")

        default_sym = (loop.config.get("symbols") or ["AAPL"])[0]
        sym, tf = self._infer_symbol_tf(params, raw_intent, default_sym)
        bars = loop.data_feed.get_latest_bars(sym, tf, limit=200) or []
        if len(bars) < 25:
            try:
                await asyncio.to_thread(loop.data_feed.backfill_historical, sym, tf, 30)
                bars = loop.data_feed.get_latest_bars(sym, tf, limit=200) or []
            except Exception:
                pass
        if len(bars) < 20:
            return SkillResult(success=False, error=f"Insufficient OHLCV bars for {sym} ({tf}).")

        ohlcv = {
            "opens": [float(b.get("open", b["close"])) for b in bars],
            "highs": [float(b["high"]) for b in bars],
            "lows": [float(b["low"]) for b in bars],
            "closes": [float(b["close"]) for b in bars],
            "volumes": [float(b.get("volume", 0.0)) for b in bars],
        }
        market = str(loop.config.get("market", "USA")).upper()
        intraday_ctx = (
            loop.intraday_trader.compute_intraday_levels(bars, market=market)
            if getattr(loop, "intraday_trader", None)
            else None
        )
        ml_pred = None
        if getattr(loop, "ml_predictor", None):
            ml_pred = await asyncio.to_thread(
                loop.ml_predictor.predict,
                ohlcv["closes"],
                ohlcv["highs"],
                ohlcv["lows"],
                ohlcv["volumes"],
                ohlcv["opens"],
                symbol=sym,
                timeframe=tf,
                market="INDIA" if market == "IND" else "USA",
                intraday_context=intraday_ctx,
            )

        from agent.trading.chart_vision_bridge import evaluate_ohlcv_chart_vision

        cv_res = await asyncio.to_thread(
            evaluate_ohlcv_chart_vision,
            ohlcv,
            symbol=sym,
            timeframe=tf,
            timestamps=[int(b.get("timestamp", 0)) for b in bars],
            ml_prediction=ml_pred,
            intraday_context=intraday_ctx,
        )
        ta_cached = loop.ta_adapter.get_cached_analysis(sym) if getattr(loop, "ta_adapter", None) else None
        cal = (
            loop.calibration_engine.get_summary(symbol=sym, timeframe=tf)
            if getattr(loop, "calibration_engine", None)
            else None
        )

        conf = (cv_res or {}).get("confluence") or {}
        action = conf.get("recommended_action") or (ml_pred or {}).get("action") or "HOLD"
        data = {
            "symbol": sym,
            "timeframe": tf,
            "last_price": ohlcv["closes"][-1],
            "action": action,
            "setup_grade": conf.get("setup_grade"),
            "confluence_score": conf.get("confluence_score"),
            "entry_price": conf.get("entry_price") or (ml_pred or {}).get("entry_price"),
            "stop_price": conf.get("stop_price") or (ml_pred or {}).get("stop_price"),
            "target_price": conf.get("target_price") or (ml_pred or {}).get("target_price"),
            "ml_prediction": ml_pred,
            "chart_vision_summary": (cv_res or {}).get("summary"),
            "trading_agents": ta_cached,
            "calibration": cal,
        }
        return SkillResult(
            success=True,
            data=data,
            message=f"{sym} ({tf}) @ {ohlcv['closes'][-1]:.2f}: {action} (Grade {conf.get('setup_grade', 'N/A')})",
        )

    async def _view_portfolio(self) -> SkillResult:
        loop = self._resolve_loop()
        if not loop or not loop.database:
            return SkillResult(success=False, error="Kubera database is not initialized.")

        port = loop.database.get_portfolio_state() or {}
        positions = loop.database.get_positions() or []
        stats = loop.database.get_trade_stats() or {}
        cal = loop.calibration_engine.get_summary() if getattr(loop, "calibration_engine", None) else None
        return SkillResult(
            success=True,
            data={
                "portfolio": port,
                "open_positions": positions,
                "trade_stats": stats,
                "calibration": cal,
            },
            message=f"Equity={float(port.get('equity', 0)):.2f}, Open positions={len(positions)}, Mode={port.get('risk_mode', 'NORMAL')}",
        )

    async def _run_backtest(self, params: Dict[str, Any], raw_intent: str = "") -> SkillResult:
        loop = self._resolve_loop()
        if not loop or not loop.data_feed:
            return SkillResult(success=False, error="Kubera data feed is not initialized.")

        from agent.trading.combined_backtester import evaluate_combined_pipeline

        default_sym = (loop.config.get("symbols") or ["AAPL"])[0]
        sym, tf = self._infer_symbol_tf(params, raw_intent, default_sym)
        min_grade = str(params.get("min_grade") or "A").upper()
        limit = min(max(120, int(params.get("limit") or 600)), 2000)

        bars = loop.data_feed.get_latest_bars(sym, tf, limit=limit) or []
        if len(bars) < 90:
            try:
                await asyncio.to_thread(loop.data_feed.backfill_historical, sym, tf, 45)
                bars = loop.data_feed.get_latest_bars(sym, tf, limit=limit) or []
            except Exception:
                pass
        if len(bars) < 90:
            return SkillResult(success=False, error=f"Insufficient bars for {sym} ({tf}) backtest ({len(bars)}).")

        mkt = str(loop.config.get("market", "USA")).upper()
        bench = "NIFTY 50" if mkt == "IND" else "SPY"
        idx_bars = None if sym == bench else (loop.data_feed.get_latest_bars(bench, tf, limit=limit) or None)
        res = await asyncio.to_thread(
            evaluate_combined_pipeline,
            symbol=sym,
            bars=bars,
            timeframe=tf,
            market=mkt,
            index_bars=idx_bars,
            min_grade=min_grade,
            ml_predictor=getattr(loop, "ml_predictor", None),
        )
        comb = res.get("combined_pipeline") or {}
        return SkillResult(
            success=res.get("status") == "OK",
            data=res,
            message=(
                f"Walk-forward {sym} ({tf}, {res.get('bars_evaluated', 0)} bars): "
                f"Win {comb.get('win_rate', 0)*100:.1f}%, {comb.get('trades', 0)} trades, "
                f"PF {comb.get('profit_factor', 0):.2f}"
            ),
        )

    async def _benchmark_watchlist(self, params: Dict[str, Any]) -> SkillResult:
        loop = self._resolve_loop()
        if not loop or not loop.data_feed:
            return SkillResult(success=False, error="Kubera data feed is not initialized.")

        from agent.trading.combined_backtester import evaluate_watchlist_benchmark

        tf = str(params.get("timeframe") or "15m").lower()
        min_grade = str(params.get("min_grade") or "A").upper()
        symbols = list(params.get("symbols") or loop.config.get("symbols") or ["AAPL", "MSFT", "NVDA"])[:6]
        symbol_bars: Dict[str, List[Dict[str, Any]]] = {}
        for s in symbols:
            su = str(s).upper()
            b = loop.data_feed.get_latest_bars(su, tf, limit=600) or []
            if len(b) < 90:
                try:
                    await asyncio.to_thread(loop.data_feed.backfill_historical, su, tf, 30)
                    b = loop.data_feed.get_latest_bars(su, tf, limit=600) or []
                except Exception:
                    pass
            if len(b) >= 90:
                symbol_bars[su] = b

        mkt = str(loop.config.get("market", "USA")).upper()
        bench = "NIFTY 50" if mkt == "IND" else "SPY"
        idx_bars = loop.data_feed.get_latest_bars(bench, tf, limit=600) or None
        res = await asyncio.to_thread(
            evaluate_watchlist_benchmark,
            symbol_bars=symbol_bars,
            timeframe=tf,
            market=mkt,
            index_bars=idx_bars,
            min_grade=min_grade,
            ml_predictor=getattr(loop, "ml_predictor", None),
        )
        return SkillResult(
            success=True,
            data=res,
            message=(
                f"Benchmark ({res.get('symbols_tested', 0)} symbols, {tf}): "
                f"Avg Combined Win {res.get('avg_combined_win_rate', 0)*100:.1f}% "
                f"(Lift {res.get('avg_win_rate_lift_pct', 0):+.1f}%)"
            ),
        )

    async def _audit_journal(self, params: Dict[str, Any]) -> SkillResult:
        loop = self._resolve_loop()
        if not loop or not loop.database:
            return SkillResult(success=False, error="Kubera database is not initialized.")
        journal = loop.database.get_trade_journal_summary(limit=int(params.get("limit") or 200))
        insights = loop.learning_engine.get_insights() if getattr(loop, "learning_engine", None) else []
        cal = loop.calibration_engine.get_summary() if getattr(loop, "calibration_engine", None) else None
        return SkillResult(
            success=True,
            data={"journal": journal, "insights": insights, "calibration": cal},
            message=f"Journal: {journal['total_trades']} trades, Win {journal['win_rate']*100:.1f}%, Net PnL {journal['net_pnl']:+.2f}",
        )

    async def _check_calibration(self, params: Dict[str, Any]) -> SkillResult:
        loop = self._resolve_loop()
        if not loop or not getattr(loop, "calibration_engine", None):
            return SkillResult(success=False, error="ForecastCalibrationEngine is not initialized.")
        summary = loop.calibration_engine.get_summary(
            symbol=params.get("symbol"), timeframe=params.get("timeframe")
        )
        return SkillResult(
            success=True,
            data=summary,
            message=f"Calibration {summary.get('status')}: Brier={summary.get('brier_score')} ({summary.get('graded_count', 0)} graded)",
        )

    def _request_execution(self, params: Dict[str, Any]) -> SkillResult:
        asset = params.get("asset") or params.get("symbol")
        return SkillResult(
            success=False,
            message="AUTOMATED EXECUTION DENIED. Skill calls operate in decision-support mode strictly; confirm orders via Kubera UI or autonomous OMS gates.",
            data={"required_action": "manual_confirmation", "asset": asset},
        )
