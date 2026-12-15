"""
Autonomous Trading Loop — 24/7 Main Orchestrator.

Wires ALL engines together into a single, self-running trading system.
Candle-close-aligned scheduling (fires at :00, :15, :30, :45).

Startup: pre-flight → backtest validation → sync → pattern load → go.
Loop: fetch → regime → strategies → OMS 16-gate → sync → reconcile.
Shutdown: save state → save patterns → notify → exit.

No LLM. Fully deterministic.
"""
import os
import time
import logging
import logging.handlers
import threading
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional
from pathlib import Path

try:
    from agent.trading.trading_events import trading_events as _trading_events
except ImportError:
    _trading_events = None


class AutonomousTradingLoop:
    """
    24/7 autonomous trading orchestrator.
    """

    DEFAULT_CONFIG = {
        "mode": "paper",
        "market": "USA", # "USA" or "IND"
        "symbols": ["AAPL", "MSFT", "GOOGL", "AMZN", "TSLA", "SPY", "QQQ"],
        "usa_symbols": ["AAPL", "MSFT", "GOOGL", "AMZN", "TSLA", "SPY", "QQQ"],
        "ind_symbols": ["NIFTY 50", "RELIANCE", "TCS", "HDFCBANK", "INFY", "SBIN"],
        "timeframes": ["15m"],
        "book_mode": "dual",  # "dual", "intraday", or "long_term"
        "intraday_timeframe": "5m",
        "intraday_allocation_pct": 0.30,
        "long_term_allocation_pct": 0.70,
        "max_positions": 3,
        "max_intraday_positions": 3,
        "max_long_term_positions": 5,
        "long_term_scan_interval_bars": 24,  # ~2 hours on 5m loop + daily close
        "min_long_term_conviction": 72.0,
        "min_long_term_growth": 65.0,
        "max_risk_per_trade": 0.02,
        "max_portfolio_exposure": 0.25,
        "initial_capital": 10000,
        "strategies_enabled": ["trend_following", "mean_reversion", "breakout", "faiss_pattern"],
        "min_setup_grade": "A",  # Multi-Confluence A+ gate minimum ('A+', 'A', or 'B')
        "demo_mode": False,  # Fast loop for live demos only (separate from paper mode)
    }

    def __init__(self, config: Dict[str, Any] = None) -> None:
        self.logger = logging.getLogger("AutonomousLoop")
        self.config = {**self.DEFAULT_CONFIG, **(config or {})}
        self._load_prefs()

        self._shutdown = False
        self._thread: Optional[threading.Thread] = None
        self._bar_counter = 0  # Global bar counter for anti-whipsaw

        # ── Setup file logging ──────────────────────────────────
        self._setup_file_logging()

        # ── Initialize all subsystems ───────────────────────────
        self._init_subsystems()

        self.logger.info(f"AutonomousTradingLoop initialized | Mode: {self.config['mode']} | Market: {self.config['market']}")

    def _prefs_path(self) -> Path:
        try:
            from agent.core.data_paths import get_runtime_data_root
            return get_runtime_data_root() / "trading_prefs.json"
        except Exception:
            return Path("data") / "runtime" / "trading_prefs.json"

    def _load_prefs(self) -> None:
        """Restore persisted market, book_mode, and timeframe across restarts."""
        try:
            import json
            p = self._prefs_path()
            if not p.exists():
                return
            data = json.loads(p.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                return
            mkt = str(data.get("market") or "").upper()
            if mkt in ("USA", "IND"):
                self.config["market"] = mkt
                self.config["symbols"] = list(self.config.get(f"{mkt.lower()}_symbols") or self.config["symbols"])
            book_mode = str(data.get("book_mode") or "").lower()
            if book_mode in ("dual", "intraday", "long_term"):
                self.config["book_mode"] = book_mode
            tf = str(data.get("intraday_timeframe") or "").lower()
            if tf in ("1m", "5m", "15m", "30m", "1h", "1d"):
                self.config["intraday_timeframe"] = tf
        except Exception as exc:
            self.logger.debug(f"Could not load trading prefs: {exc}")

    def save_prefs(self, **updates: Any) -> None:
        """Persist trading UI/loop preferences to disk."""
        try:
            import json
            p = self._prefs_path()
            p.parent.mkdir(parents=True, exist_ok=True)
            cur: Dict[str, Any] = {}
            if p.exists():
                try:
                    loaded = json.loads(p.read_text(encoding="utf-8"))
                    if isinstance(loaded, dict):
                        cur = loaded
                except Exception:
                    cur = {}
            for k, v in updates.items():
                if v is not None:
                    cur[k] = v
            p.write_text(json.dumps(cur, indent=2), encoding="utf-8")
        except Exception as exc:
            self.logger.debug(f"Could not save trading prefs: {exc}")

    def set_market(self, market: str) -> None:
        """Switch the active market and symbol list."""
        market = market.upper()
        if market not in ["USA", "IND"]:
            return
        
        self.config["market"] = market
        self.config["symbols"] = self.config[f"{market.lower()}_symbols"]
        self.save_prefs(market=market)
        self.logger.info(f"Market switched to {market}. Tracking {len(self.config['symbols'])} symbols.")
        
        # Sync market context to data feed for proper routing
        if hasattr(self, 'data_feed'):
            self.data_feed.set_active_market(market)
        
        # Trigger an immediate background backfill for the new symbols so the UI loads quickly
        if hasattr(self, 'data_feed'):
            import threading
            def bg_backfill():
                intraday_tf = str(self.config.get("intraday_timeframe", "5m"))
                for sym in self.config["symbols"]:
                    self.data_feed.backfill_historical(sym, intraday_tf, days=58)
                    self.data_feed.backfill_historical(sym, "1d", days=365)
            threading.Thread(target=bg_backfill, daemon=True).start()

    def _setup_file_logging(self) -> None:
        """Persistent rotating file log (50MB × 5 backups)."""
        from agent.core.data_paths import get_runtime_data_root
        log_dir = get_runtime_data_root() / "logs"
        log_dir.mkdir(parents=True, exist_ok=True)
        log_file = log_dir / "trading.log"

        handler = logging.handlers.RotatingFileHandler(
            str(log_file), maxBytes=50_000_000, backupCount=5, encoding="utf-8"
        )
        handler.setLevel(logging.DEBUG)
        formatter = logging.Formatter(
            "%(asctime)s | %(name)-20s | %(levelname)-7s | %(message)s",
            datefmt="%Y-%m-%d %H:%M:%S",
        )
        handler.setFormatter(formatter)
        logging.getLogger("").addHandler(handler)

    def _init_subsystems(self) -> None:
        """Initialize all trading subsystems with graceful fallbacks."""

        # Phase 1: Database
        from agent.trading.database import TradingDatabase
        self.database = TradingDatabase()

        # Phase 2: Broker + Data
        from agent.trading.broker_adapter import BrokerAdapter
        self.broker = BrokerAdapter()

        # Phase 2b: Upstox Adapter (Indian Market)
        self.upstox = None
        try:
            from agent.trading.upstox_adapter import UpstoxAdapter
            self.upstox = UpstoxAdapter()
            if self.upstox.is_connected:
                self.logger.info("UpstoxAdapter connected — Indian market data available")
            else:
                self.logger.info(
                    f"UpstoxAdapter initialized — awaiting OAuth login. "
                    f"Visit: {self.upstox.get_login_url()}"
                )
        except Exception as e:
            self.logger.warning(f"UpstoxAdapter init failed (Indian data unavailable): {e}")

        from agent.trading.market_data_feed import MarketDataFeed
        self.data_feed = MarketDataFeed(
            broker_adapter=self.broker,
            database=self.database,
            upstox_adapter=self.upstox,
        )
        # Sync market context
        self.data_feed.set_active_market(self.config.get("market", "USA"))

        # Existing engines (all imports are safe — they exist)
        from agent.trading.indicators_engine import IndicatorsEngine
        from agent.trading.regime_switcher import RegimeSwitcher
        from agent.trading.kill_switch import KillSwitch
        from agent.trading.macro_filter import MacroFilter
        from agent.trading.risk_engine import RiskEngine
        from agent.trading.compliance_layer import ComplianceLayer
        from agent.trading.confidence_engine import ConfidenceEngine
        from agent.trading.exposure_engine import ExposureEngine
        from agent.trading.slippage_engine import SlippageEngine
        from agent.trading.sizing_engine import SizingEngine
        from agent.trading.capital_allocator import CapitalAllocator
        from agent.trading.capital_preservation import CapitalPreservation
        from agent.trading.lifecycle_engine import LifecycleEngine

        self.indicators = IndicatorsEngine()
        self.regime_switcher = RegimeSwitcher()
        self.kill_switch = KillSwitch()
        self.macro_filter = MacroFilter()
        self.risk_engine = RiskEngine()
        self.compliance = ComplianceLayer()
        self.confidence_engine = ConfidenceEngine()
        self.exposure_engine = ExposureEngine()
        self.slippage_engine = SlippageEngine()
        self.sizing_engine = SizingEngine()
        self.capital_allocator = CapitalAllocator()
        self.capital_preservation = CapitalPreservation()
        self.lifecycle_engine = LifecycleEngine(
            event_emitter=lambda event: self.logger.debug(f"Lifecycle event: {event.get('event_type', '?')}")
        )

        # Optional engines (may fail to import)
        self.feature_engine = None
        self.similarity_engine = None
        self.pattern_store = None
        self.probability_engine = None
        self.mtf_fusion = None
        self.bias_engine = None
        self.performance_monitor = None
        self.universe_manager = None
        self.screener = None
        self.ml_predictor = None
        self.learning_engine = None
        self.earnings_guard = None
        self.ta_adapter = None
        self.llm_budget = None
        self.llm_reviewer = None
        self.report_generator = None
        self.intraday_trader = None
        self.long_term_research = None
        self._latest_vision_by_symbol: Dict[str, Dict[str, Any]] = {}
        self._latest_intraday_context: Dict[str, Dict[str, Any]] = {}
        self._latest_index_bias: Dict[str, Any] = {}

        try:
            from agent.trading.feature_engine import FeatureEngine
            self.feature_engine = FeatureEngine()
        except Exception:
            pass

        try:
            from agent.trading.similarity_engine import SimilarityEngine
            self.similarity_engine = SimilarityEngine()
        except Exception:
            pass

        try:
            from agent.trading.pattern_store import PatternStore
            self.pattern_store = PatternStore()
        except Exception:
            pass

        try:
            from agent.trading.probability_engine import ProbabilityEngine
            self.probability_engine = ProbabilityEngine()
        except Exception:
            pass

        try:
            from agent.trading.performance_monitor import PerformanceMonitor
            self.performance_monitor = PerformanceMonitor(max_faiss_ram_gb=8.0)
        except Exception:
            pass

        try:
            from agent.trading.universe_manager import UniverseManager
            self.universe_manager = UniverseManager()
        except Exception:
            pass

        try:
            from agent.trading.screener_engine import ScreenerEngine
            self.screener = ScreenerEngine()
        except Exception:
            pass

        try:
            from agent.trading.ml_predictor import MLPredictor
            self.ml_predictor = MLPredictor()
            self.logger.info("MLPredictor initialized")
        except Exception as e:
            self.logger.warning(f"MLPredictor init failed (continuing without ML): {e}")

        try:
            from agent.trading.learning_engine import LearningEngine
            self.learning_engine = LearningEngine(database=self.database)
            self.logger.info("LearningEngine initialized")
        except Exception as e:
            self.logger.warning(f"LearningEngine init failed: {e}")

        try:
            from agent.trading.calibration_engine import ForecastCalibrationEngine
            self.calibration_engine = ForecastCalibrationEngine(database=self.database)
            self.logger.info("ForecastCalibrationEngine initialized")
        except Exception as e:
            self.calibration_engine = None
            self.logger.warning(f"ForecastCalibrationEngine init failed: {e}")

        try:
            from agent.trading.earnings_guard import EarningsGuard
            self.earnings_guard = EarningsGuard()
            self.logger.info("EarningsGuard initialized")
        except Exception as e:
            self.logger.warning(f"EarningsGuard init failed: {e}")

        try:
            from agent.trading.llm_budget import LLMBudget
            self.llm_budget = LLMBudget(database=self.database)
            self.logger.info("LLMBudget initialized")
        except Exception as e:
            self.logger.warning(f"LLMBudget init failed: {e}")

        try:
            from agent.trading.ta_adapter import TradingAgentsAdapter
            self.ta_adapter = TradingAgentsAdapter(
                config=self.config, database=self.database, llm_budget=self.llm_budget
            )
            self.logger.info("TradingAgentsAdapter initialized")
        except Exception as e:
            self.logger.warning(f"TradingAgentsAdapter init failed: {e}")

        try:
            from agent.trading.llm_reviewer import LLMPreTradeReviewer
            self.llm_reviewer = LLMPreTradeReviewer()
            self.logger.info("LLMPreTradeReviewer initialized")
        except Exception as e:
            self.logger.warning(f"LLMPreTradeReviewer init failed: {e}")

        try:
            from agent.trading.report_generator import ReportGenerator
            self.report_generator = ReportGenerator(
                database=self.database, learning_engine=self.learning_engine
            )
            self.logger.info("ReportGenerator initialized")
        except Exception as e:
            self.logger.warning(f"ReportGenerator init failed: {e}")

        try:
            from agent.trading.intraday_engine import IntradayDayTrader
            self.intraday_trader = IntradayDayTrader()
            self.logger.info("IntradayDayTrader initialized (5m VWAP/ORB/PDH-PDL)")
        except Exception as e:
            self.logger.warning(f"IntradayDayTrader init failed: {e}")

        try:
            from agent.trading.long_term_research import LongTermResearchEngine
            self.long_term_research = LongTermResearchEngine(
                data_feed=self.data_feed,
                database=self.database,
                earnings_guard=self.earnings_guard,
            )
            self.logger.info("LongTermResearchEngine initialized (1d Screener + LLM Research)")
        except Exception as e:
            self.logger.warning(f"LongTermResearchEngine init failed: {e}")

        # Phase 3: Strategy Engine
        from agent.trading.strategy_engine import StrategyEngine
        self.strategy_engine = StrategyEngine(
            indicators_engine=self.indicators,
            regime_switcher=self.regime_switcher,
            feature_engine=self.feature_engine,
            similarity_engine=self.similarity_engine,
            pattern_store=self.pattern_store,
            probability_engine=self.probability_engine,
        )

        # Phase 4: Telegram + Pattern Builder
        from agent.trading.telegram_trading import TelegramTradingNotifier
        self.telegram = TelegramTradingNotifier(
            database=self.database,
            kill_switch=self.kill_switch,
        )

        from agent.trading.pattern_builder import PatternDatabaseBuilder
        self.pattern_builder = PatternDatabaseBuilder(
            market_data_feed=self.data_feed,
            feature_engine=self.feature_engine,
            pattern_store=self.pattern_store,
            similarity_engine=self.similarity_engine,
            regime_switcher=self.regime_switcher,
            indicators_engine=self.indicators,
        )

        # Phase 3: Order Manager (needs everything above)
        from agent.trading.order_manager import OrderManager
        self.order_manager = OrderManager(
            broker_adapter=self.broker,
            database=self.database,
            market_data_feed=self.data_feed,
            kill_switch=self.kill_switch,
            macro_filter=self.macro_filter,
            risk_engine=self.risk_engine,
            compliance_layer=self.compliance,
            confidence_engine=self.confidence_engine,
            exposure_engine=self.exposure_engine,
            slippage_engine=self.slippage_engine,
            sizing_engine=self.sizing_engine,
            capital_allocator=self.capital_allocator,
            capital_preservation=self.capital_preservation,
            lifecycle_engine=self.lifecycle_engine,
            strategy_engine=self.strategy_engine,
            telegram_notifier=self.telegram,
            ml_predictor=self.ml_predictor,
            earnings_guard=self.earnings_guard,
        )

        # Wire order manager back into telegram
        self.telegram.order_manager = self.order_manager

        if self.config.get("book_mode", "dual") == "dual" and hasattr(self.order_manager, "MAX_CONCURRENT_POSITIONS"):
            dual_cap = int(self.config.get("max_intraday_positions", 3)) + int(self.config.get("max_long_term_positions", 5))
            self.order_manager.MAX_CONCURRENT_POSITIONS = max(
                int(self.order_manager.MAX_CONCURRENT_POSITIONS),
                dual_cap,
            )

    # ══════════════════════════════════════════════════════════════
    # PRE-FLIGHT CHECKS
    # ══════════════════════════════════════════════════════════════

    def _preflight_checks(self) -> bool:
        """Validate all systems before starting to trade."""
        self.logger.info("Running pre-flight checks...")
        checks = {}

        # 1. Database writable
        checks["database"] = self.database.test_write()

        # 2. Broker reachable
        acct = self.broker.get_account()
        checks["broker"] = not acct.get("error", True) if isinstance(acct, dict) else False

        # 3. Telegram reachable
        checks["telegram"] = self.telegram.send_test()

        # 4. Sufficient buying power
        if checks["broker"]:
            checks["buying_power"] = acct.get("buying_power", 0) > 100
        else:
            checks["buying_power"] = False

        # 5. Memory OK
        if self.performance_monitor:
            mem = self.performance_monitor.enforce_memory_budget()
            checks["memory"] = not mem.get("breached", False)
        else:
            checks["memory"] = True

        # Log results
        failed = [k for k, v in checks.items() if not v]
        passed = [k for k, v in checks.items() if v]

        self.logger.info(f"Pre-flight PASSED: {passed}")
        if failed:
            self.logger.error(f"Pre-flight FAILED: {failed}")
            self.telegram.send_error(f"Pre-flight FAILED: {failed}")
            return False

        self.logger.info("All pre-flight checks passed ✅")
        return True

    # ══════════════════════════════════════════════════════════════
    # STARTUP
    # ══════════════════════════════════════════════════════════════

    def start(self) -> None:
        """Start the autonomous trading loop in a daemon thread."""
        if self._thread and self._thread.is_alive():
            self.logger.warning("Trading loop already running")
            return

        self._shutdown = False
        self._thread = threading.Thread(target=self._run, daemon=True, name="TradingLoop")
        self._thread.start()
        self.logger.info("Autonomous trading loop started")

    def _run(self) -> None:
        """Main execution — startup sequence then infinite loop."""
        try:
            self._startup_sequence()
            self._main_loop()
        except Exception as e:
            self.logger.critical(f"Trading loop crashed: {e}", exc_info=True)
            self.telegram.send_error(f"CRASH: {str(e)}")
        finally:
            self._shutdown_sequence()

    def _startup_sequence(self) -> None:
        """Initialize state before entering the main loop."""
        self.logger.info("═══ STARTUP SEQUENCE ═══")

        # 1. Load portfolio state & ensure an initial equity snapshot exists for Performance chart
        state = self.database.get_portfolio_state()
        if not state or state.get("equity", 0) == 0:
            self.database.save_portfolio_state({
                "equity": self.config["initial_capital"],
                "cash": self.config["initial_capital"],
                "peak_equity": self.config["initial_capital"],
                "risk_mode": "NORMAL",
            })
            state = self.database.get_portfolio_state() or {}
            self.logger.info(f"Initialized portfolio: ${self.config['initial_capital']}")

        try:
            existing_curve = self.database.get_equity_curve(limit=2)
            if len(existing_curve) < 2 and state:
                now_ts = time.time()
                eq = float(state.get("equity", self.config["initial_capital"]))
                cash = float(state.get("cash", eq))
                if not existing_curve:
                    self.database.save_equity_snapshot({
                        "timestamp": now_ts - 60,
                        "equity": eq,
                        "cash": cash,
                        "drawdown_pct": float(state.get("drawdown_pct", 0.0)),
                        "open_positions": int(state.get("open_positions_count", 0)),
                        "risk_mode": state.get("risk_mode", "NORMAL"),
                    })
                self.database.save_equity_snapshot({
                    "timestamp": now_ts,
                    "equity": eq,
                    "cash": cash,
                    "drawdown_pct": float(state.get("drawdown_pct", 0.0)),
                    "open_positions": int(state.get("open_positions_count", 0)),
                    "risk_mode": state.get("risk_mode", "NORMAL"),
                })
        except Exception as eq_err:
            self.logger.debug(f"Initial equity snapshot skipped: {eq_err}")

        # 2. Sync + reconcile positions
        self.order_manager.sync_positions()
        recon = self.order_manager.reconcile_positions()
        self.logger.info(f"Reconciliation: {recon}")

        # 3. Register symbols in universe
        if self.universe_manager:
            for sym in self.config["symbols"]:
                asset_type = "CRYPTO" if "/" in sym else "EQUITY"
                self.universe_manager.add_instrument(
                    symbol=sym, exchange="US", asset_type=asset_type
                )

        # 4. Resume active signals
        active_signals = self.database.get_active_signals()
        for sig in active_signals:
            self.strategy_engine.register_active_position(sig["asset"], sig["direction"])
        self.logger.info(f"Resumed {len(active_signals)} active signals")

        # 5. Pre-flight checks
        if not self._preflight_checks():
            self.logger.warning("Pre-flight failed — continuing in degraded mode")

        # 6. Send startup notification
        state = self.database.get_portfolio_state()
        equity = state.get("equity", self.config["initial_capital"]) if state else self.config["initial_capital"]
        self.telegram.send_startup(self.config["mode"], equity)

        self.logger.info("=== STARTUP COMPLETE ===")

        # 7. Pre-market TradingAgents analysis (runs asynchronously so 5m engine starts immediately)
        if getattr(self, "ta_adapter", None) and self.ta_adapter.is_available:
            threading.Thread(
                target=self._pre_market_analysis,
                name="ta-premarket",
                daemon=True,
            ).start()

    # ══════════════════════════════════════════════════════════════
    # PRE-MARKET ANALYSIS
    # ══════════════════════════════════════════════════════════════

    def _pre_market_analysis(self) -> None:
        """
        Run TradingAgents analysis on all monitored symbols at startup.

        This provides initial conviction scores that are cached for the day.
        If TA adapter is not available (TradingAgents not installed), this
        is a no-op and signals will use default neutral conviction.
        """
        if not self.ta_adapter or not self.ta_adapter.is_available:
            self.logger.info("Pre-market analysis: TA adapter not available, skipping")
            return

        symbols = list(self.config.get("symbols", []))
        self.logger.info(f"Pre-market analysis: analyzing {len(symbols)} symbols via TradingAgents...")

        for symbol in symbols:
            if self._shutdown:
                break
            try:
                result = self.ta_adapter.analyze(symbol)
                if result:
                    conviction = result.get("conviction", 0.5)
                    direction = result.get("direction", "HOLD")
                    self.logger.info(
                        f"  {symbol}: conviction={conviction:.2f} direction={direction}"
                    )
                    if _trading_events:
                        _trading_events.ta_analysis_complete(symbol, conviction, direction)
            except Exception as e:
                self.logger.warning(f"  {symbol}: TA analysis failed: {e}")

        self.logger.info("Pre-market analysis complete")

    # ══════════════════════════════════════════════════════════════
    # MAIN LOOP (candle-close-aligned)
    # ══════════════════════════════════════════════════════════════

    def _main_loop(self) -> None:
        """
        Infinite trading loop, aligned to candle close times.
        Runs first evaluation immediately upon Start so signals/scans respond right away.
        """
        self.logger.info("Entering main trading loop...")
        first_cycle = True

        while not self._shutdown:
            try:
                intraday_on = self._book_enabled("intraday")
                loop_tf = str(self.config.get("intraday_timeframe", "5m") if intraday_on else "15m")
                if first_cycle:
                    first_cycle = False
                else:
                    sleep_s = self.data_feed.seconds_until_next_candle_close(loop_tf)
                    if self.config.get("demo_mode"):
                        sleep_s = 30
                    else:
                        sleep_s = max(sleep_s, 5)
                        sleep_s = min(sleep_s, 300 if loop_tf == "5m" else 900)

                    self.logger.debug(f"Sleeping {sleep_s}s until next {loop_tf} candle close")

                    # Interruptible sleep
                    for _ in range(sleep_s):
                        if self._shutdown:
                            return
                        time.sleep(1)

                # Memory guard
                if self.performance_monitor:
                    mem = self.performance_monitor.enforce_memory_budget()
                    if mem.get("breached"):
                        self.order_manager.emergency_close_all("MEMORY_LIMIT_BREACH")
                        self.logger.critical("Memory budget breached — halting")
                        return

                # Increment bar counter
                self._bar_counter += 1

                # Manage open intraday & long-term positions (breakeven, partials, trail, EOD exit)
                self._manage_open_positions()

                # Evaluate intraday book on 5m/15m bars
                if intraday_on:
                    self._process_symbols()

                # Evaluate long-term investment book periodically
                lt_interval = max(1, int(self.config.get("long_term_scan_interval_bars", 24)))
                if self._book_enabled("long_term") and (self._bar_counter == 1 or self._bar_counter % lt_interval == 0):
                    self._process_long_term_book()

                # Sync positions with broker
                self.order_manager.sync_positions()

                # Periodic reconciliation (every 5th cycle)
                if self._bar_counter % 5 == 0:
                    self.order_manager.reconcile_positions()

                # Hourly tasks (12 × 5m or 4 × 15m)
                hourly_mod = 12 if loop_tf == "5m" else 4
                if self._bar_counter % hourly_mod == 0:
                    self._hourly_tasks()

                if self._is_daily_close():
                    self._daily_tasks()

            except Exception as e:
                self.logger.error(f"Main loop error: {e}", exc_info=True)
                time.sleep(30)  # Backoff on error

    def _book_enabled(self, book_type: str) -> bool:
        mode = str(self.config.get("book_mode", "dual")).lower()
        return mode == "dual" or mode == str(book_type).lower()

    def _get_book_positions(self, book_type: str) -> List[Dict[str, Any]]:
        if not self.database:
            return []
        if hasattr(self.database, "get_book_positions"):
            return self.database.get_book_positions(book_type)
        all_pos = self.database.get_positions() or []
        return [p for p in all_pos if str(p.get("book_type") or "intraday").lower() == book_type]

    def _can_open_book_position(self, book_type: str, symbol: str) -> bool:
        existing = self._get_book_positions(book_type)
        sym_u = str(symbol).upper()
        if any(str(p.get("symbol", "")).upper() == sym_u for p in existing):
            return False
        cap = int(
            self.config.get("max_intraday_positions", 3)
            if book_type == "intraday"
            else self.config.get("max_long_term_positions", 5)
        )
        return len(existing) < cap

    def _get_benchmark_index_bias(self, market: str) -> tuple[Dict[str, Any], List[Dict[str, Any]]]:
        bench_sym = "NIFTY 50" if str(market).upper() == "IND" else "SPY"
        intraday_tf = str(self.config.get("intraday_timeframe", "5m"))
        bench_bars = self.data_feed.get_latest_bars(bench_sym, intraday_tf, limit=400) or []
        if len(bench_bars) < 20:
            bench_bars = self.data_feed.get_latest_bars(bench_sym, "15m", limit=400) or bench_bars
        bias: Dict[str, Any] = {"bias": "NEUTRAL", "symbol": bench_sym}
        if getattr(self, "intraday_trader", None) and bench_bars:
            try:
                bias = self.intraday_trader.assess_index_bias(bench_bars[-120:], market=market)
            except Exception as exc:
                self.logger.debug(f"Index bias calculation skipped ({bench_sym}): {exc}")
        self._latest_index_bias = bias
        return bias, bench_bars

    def _manage_open_positions(self) -> None:
        """Apply active intraday management (+1R BE, partial profit, trailing stop, EOD exit) and long-term stops."""
        if not self.database or not self.order_manager:
            return
        positions = self.database.get_positions() or []
        if not positions:
            return

        market = str(self.config.get("market", "USA")).upper()
        intraday_tf = str(self.config.get("intraday_timeframe", "5m"))

        for pos in positions:
            symbol = str(pos.get("symbol", "")).strip()
            if not symbol:
                continue
            book_type = str(pos.get("book_type") or "intraday").lower()
            try:
                if book_type == "intraday" and getattr(self, "intraday_trader", None):
                    bars = self.data_feed.get_latest_bars(symbol, intraday_tf, limit=120) or []
                    if not bars:
                        bars = self.data_feed.get_latest_bars(symbol, "15m", limit=120) or []
                    if not bars:
                        continue
                    plan = self.intraday_trader.evaluate_position_management(pos, bars, market=market)
                    if plan.get("action") and plan["action"] != "HOLD":
                        res = self.order_manager.apply_position_management_action(pos, plan, regime="INTRADAY")
                        self.logger.info(f"Intraday PM {symbol}: {plan['action']} -> {res.get('status')}")
                        if res.get("status") == "CLOSED" and _trading_events:
                            _trading_events.trade_closed(res)
                elif book_type == "long_term":
                    daily_bars = self.data_feed.get_latest_bars(symbol, "1d", limit=30) or []
                    stop_px = float(pos.get("stop_price") or 0.0)
                    if daily_bars and stop_px > 0:
                        last_close = float(daily_bars[-1].get("close") or 0.0)
                        side = str(pos.get("side") or "LONG").upper()
                        hit_stop = (last_close <= stop_px) if side == "LONG" else (last_close >= stop_px)
                        if hit_stop:
                            res = self.order_manager.apply_position_management_action(
                                pos,
                                {"action": "CLOSE_STOP", "exit_price": last_close, "reason": "Long-term thesis stop hit"},
                                regime="LONG_TERM",
                            )
                            self.logger.info(f"Long-term stop triggered for {symbol} @ {last_close:.2f}")
                            if res.get("status") == "CLOSED" and _trading_events:
                                _trading_events.trade_closed(res)
            except Exception as exc:
                self.logger.warning(f"Position management failed for {symbol}: {exc}")

    def _process_symbols(self) -> None:
        """Evaluate all symbols through the Pro Intraday 5m + strategy + 16-gate OMS pipeline."""
        market = str(self.config.get("market", "USA")).upper()
        intraday_tf = str(self.config.get("intraday_timeframe", "5m"))
        index_bias, bench_bars = self._get_benchmark_index_bias(market)

        for symbol in self.config["symbols"]:
            try:
                asset_type = "CRYPTO" if "/" in symbol else "EQUITY"
                if not self.data_feed.should_trade(symbol, asset_type, mode=self.config.get("mode", "paper")):
                    continue

                active_tf = intraday_tf
                bars = self.data_feed.get_latest_bars(symbol, active_tf, limit=200)
                if not bars or len(bars) < 30:
                    active_tf = "15m"
                    bars = self.data_feed.get_latest_bars(symbol, active_tf, limit=200)
                if not bars or len(bars) < 30:
                    continue

                ohlcv = self.data_feed.get_ohlcv_arrays(symbol, active_tf, limit=200)
                if not ohlcv.get("closes") or len(ohlcv["closes"]) < 30:
                    continue

                regime = "QUIET"
                try:
                    regime = self.regime_switcher.detect_regime(
                        highs=ohlcv["highs"],
                        lows=ohlcv["lows"],
                        closes=ohlcv["closes"],
                    )
                except Exception:
                    pass

                intraday_ctx = None
                if getattr(self, "intraday_trader", None):
                    try:
                        intraday_ctx = self.intraday_trader.compute_intraday_levels(bars, market=market)
                        intraday_ctx["index_bias"] = index_bias
                        self._latest_intraday_context[symbol] = intraday_ctx
                    except Exception as ic_err:
                        self.logger.debug(f"Intraday context skipped for {symbol}: {ic_err}")

                ml_prediction = None
                if self.ml_predictor:
                    try:
                        ml_bars = self.data_feed.get_latest_bars(symbol, active_tf, limit=1500) or bars
                        if len(ml_bars) >= 60:
                            ml_ohlcv = self.data_feed.get_ohlcv_arrays(symbol, active_tf, limit=len(ml_bars))
                            if len(ml_ohlcv.get("closes") or []) != len(ml_bars):
                                ml_ohlcv = {
                                    "opens": [b["open"] for b in ml_bars],
                                    "highs": [b["high"] for b in ml_bars],
                                    "lows": [b["low"] for b in ml_bars],
                                    "closes": [b["close"] for b in ml_bars],
                                    "volumes": [b.get("volume", 0.0) for b in ml_bars],
                                }
                            htf_tf = "1h" if active_tf in ("1m", "5m", "15m") else ("1d" if active_tf in ("30m", "1h") else None)
                            htf_bars = self.data_feed.get_latest_bars(symbol, htf_tf, limit=240) if htf_tf else None
                            ml_ts = [int(b.get("timestamp", b.get("time", 0))) for b in ml_bars]
                            ml_prediction = self.ml_predictor.predict(
                                ml_ohlcv["closes"],
                                ml_ohlcv["highs"],
                                ml_ohlcv["lows"],
                                ml_ohlcv.get("volumes", []),
                                ml_ohlcv.get("opens", ml_ohlcv["closes"]),
                                symbol=symbol,
                                timeframe=active_tf,
                                timestamps=ml_ts,
                                market="INDIA" if market == "IND" else "USA",
                                index_bars=bench_bars,
                                htf_bars=htf_bars,
                                intraday_context=intraday_ctx,
                            )
                    except Exception as ml_err:
                        self.logger.debug(f"ML prediction skipped for {symbol}: {ml_err}")

                chart_vision = None
                try:
                    from agent.trading.chart_vision_bridge import evaluate_ohlcv_chart_vision

                    ts_list = [int(b.get("timestamp", 0)) for b in bars]
                    chart_vision = evaluate_ohlcv_chart_vision(
                        ohlcv,
                        symbol=symbol,
                        timeframe=active_tf,
                        timestamps=ts_list,
                        ml_prediction=ml_prediction,
                        regime=regime,
                        intraday_context=intraday_ctx,
                    )
                    if chart_vision and chart_vision.get("available"):
                        self._latest_vision_by_symbol[symbol] = chart_vision
                except Exception as cv_err:
                    self.logger.debug(f"Chart vision evaluation skipped for {symbol}: {cv_err}")

                # Grade previous forecasts & log current live forecast for rolling Brier calibration
                if getattr(self, "calibration_engine", None) and bars:
                    try:
                        self.calibration_engine.grade_against_bars(symbol, active_tf, bars)
                        last_bar = bars[-1]
                        bar_ts = int(last_bar.get("timestamp", last_bar.get("time", 0)))
                        conf_res = (chart_vision or {}).get("confluence") or {}
                        e_px = float(conf_res.get("entry_price") or (ml_prediction or {}).get("entry_price") or last_bar.get("close") or 0.0)
                        s_px = float(conf_res.get("stop_price") or (ml_prediction or {}).get("stop_price") or 0.0)
                        t_px = float(conf_res.get("target_price") or (ml_prediction or {}).get("target_price") or 0.0)
                        ta_cached = self.ta_adapter.get_cached_analysis(symbol) if getattr(self, "ta_adapter", None) else None
                        self.calibration_engine.record_prediction(
                            symbol=symbol,
                            timeframe=active_tf,
                            bar_time=bar_ts,
                            entry_price=e_px,
                            stop_price=s_px,
                            target_price=t_px,
                            ml_prediction=ml_prediction,
                            confluence=conf_res,
                            chart_vision=chart_vision,
                            ta_conviction=ta_cached.get("conviction") if ta_cached else None,
                            lookforward=int((ml_prediction or {}).get("lookforward") or 10),
                        )
                    except Exception as cal_err:
                        self.logger.debug(f"Calibration tracking skipped for {symbol}: {cal_err}")

                signals = list(
                    self.strategy_engine.evaluate_all_strategies(
                        symbol=symbol,
                        ohlcv=ohlcv,
                        regime=regime,
                        current_bar_index=self._bar_counter,
                        strategies_enabled=self.config["strategies_enabled"],
                    )
                    or []
                )

                if getattr(self, "intraday_trader", None):
                    try:
                        id_setup = self.intraday_trader.generate_daytrade_setup(
                            symbol=symbol,
                            bars=bars,
                            regime=regime,
                            market=market,
                            index_bars=bench_bars,
                            chart_vision=chart_vision,
                        )
                        if id_setup:
                            signals.append(id_setup)
                    except Exception as id_err:
                        self.logger.debug(f"Intraday setup skipped for {symbol}: {id_err}")

                for signal in signals:
                    if not self._can_open_book_position("intraday", symbol):
                        break
                    signal.setdefault("book_type", "intraday")
                    signal.setdefault("timeframe", active_tf)
                    signal = self._enrich_signal(
                        signal,
                        symbol,
                        regime,
                        chart_vision=chart_vision,
                        ohlcv=ohlcv,
                        ml_prediction=ml_prediction,
                        intraday_context=intraday_ctx,
                    )

                    result = self.order_manager.process_signal(signal)
                    if result.get("status") == "EXECUTED":
                        self.logger.info(f"Intraday trade executed: {symbol} {signal['direction']} ({signal.get('strategy_name')})")
                        if _trading_events:
                            _trading_events.signal_fired(signal)
                            _trading_events.trade_executed(result)

            except Exception as e:
                self.logger.error(f"Error processing {symbol}: {e}")

    def _process_long_term_book(self) -> None:
        """Scan broad market + run Big-LLM investment thesis research + execute qualified long-term entries."""
        if not getattr(self, "long_term_research", None) or not self._book_enabled("long_term"):
            return
        market = str(self.config.get("market", "USA")).upper()
        try:
            min_conv = float(self.config.get("min_long_term_conviction", 72.0))
            min_growth = float(self.config.get("min_long_term_growth", 65.0))
            lt_signals = self.long_term_research.generate_long_term_signals(
                market=market,
                min_conviction=min_conv,
                min_growth_score=min_growth,
            )
            for sig in lt_signals:
                sym = str(sig.get("symbol", "")).upper()
                if not sym or not self._can_open_book_position("long_term", sym):
                    continue
                sig["book_type"] = "long_term"
                sig.setdefault("timeframe", "1d")
                daily_ohlcv = self.data_feed.get_ohlcv_arrays(sym, "1d", limit=120) if self.data_feed else None
                enriched = self._enrich_signal(
                    sig,
                    sym,
                    "TRENDING_UP",
                    ohlcv=daily_ohlcv if (daily_ohlcv and len(daily_ohlcv.get("closes") or []) >= 20) else None,
                )
                result = self.order_manager.process_signal(enriched)
                if result.get("status") == "EXECUTED":
                    self.logger.info(f"Long-term investment executed: {sym} (conviction={sig.get('conviction')})")
                    if _trading_events:
                        _trading_events.signal_fired(enriched)
                        _trading_events.trade_executed(result)
        except Exception as exc:
            self.logger.error(f"Long-term book processing failed: {exc}")

    def _hourly_tasks(self) -> None:
        """Tasks that run every hour."""
        try:
            # Incremental pattern update
            for sym in self.config["symbols"][:3]:
                self.pattern_builder.update_incremental(sym, "15m")
        except Exception as e:
            self.logger.error(f"Hourly pattern update error: {e}")

        # Equity snapshot for charting
        try:
            state = self.database.get_portfolio_state()
            if state and self.database:
                self.database.save_equity_snapshot({
                    "timestamp": time.time(),
                    "equity": state.get("equity", 0),
                    "cash": state.get("cash", 0),
                    "drawdown_pct": state.get("drawdown_pct", 0),
                    "open_positions": state.get("open_positions_count", 0),
                    "risk_mode": state.get("risk_mode", "NORMAL"),
                })
        except Exception as e:
            self.logger.error(f"Equity snapshot error: {e}")

        # Process closed trades through learning engine
        try:
            self._process_closed_trades_for_learning()
        except Exception as e:
            self.logger.error(f"Learning engine update error: {e}")

    def _daily_tasks(self) -> None:
        """Tasks that run at market close."""
        try:
            state = self.database.get_portfolio_state()
            stats = self.database.get_trade_stats()
            if state and stats:
                self.telegram.send_daily_summary(state, stats)
        except Exception as e:
            self.logger.error(f"Daily summary error: {e}")

        # Generate daily HTML report
        try:
            if self.report_generator:
                filepath = self.report_generator.generate_daily_report()
                if filepath:
                    self.logger.info(f"Daily report saved: {filepath}")
                    # Send text summary via telegram
                    summary = self.report_generator.get_report_summary_text()
                    self.telegram.send_message(summary)
        except Exception as e:
            self.logger.error(f"Daily report error: {e}")

        # Log learning insights
        try:
            if self.learning_engine:
                insights = self.learning_engine.get_insights()
                for insight in insights[:5]:
                    self.logger.info(f"Learning insight: {insight}")
        except Exception as e:
            self.logger.error(f"Learning insights error: {e}")

        # Log LLM budget status
        try:
            if self.llm_budget:
                budget = self.llm_budget.get_budget_status()
                self.logger.info(f"LLM budget: spent=${budget['daily_spent']:.4f}, remaining=${budget['daily_remaining']:.4f}")
        except Exception as e:
            self.logger.error(f"Budget status error: {e}")

        # Check holdings near earnings and send Telegram alert
        try:
            if self.earnings_guard:
                positions = self.database.get_positions()
                held = [p.get("symbol", "") for p in positions if p.get("symbol")]
                if held:
                    at_risk = self.earnings_guard.alert_holdings_near_earnings(
                        held, self.telegram
                    )
                    if at_risk:
                        self.logger.warning(
                            f"Earnings alert: {len(at_risk)} positions near earnings"
                        )
        except Exception as e:
            self.logger.error(f"Earnings alert error: {e}")

        # Refresh long-term stock research at market close
        if self._book_enabled("long_term"):
            self._process_long_term_book()

    def _is_daily_close(self) -> bool:
        """Check if it's near market close for active market (4:00 PM ET or 3:30 PM IST)."""
        try:
            from zoneinfo import ZoneInfo
            market = str(self.config.get("market", "USA")).upper()
            if market == "IND":
                now_ist = datetime.now(ZoneInfo("Asia/Kolkata"))
                return now_ist.weekday() < 5 and now_ist.hour == 15 and 30 <= now_ist.minute < 45
            now_et = datetime.now(ZoneInfo("America/New_York"))
            return now_et.weekday() < 5 and now_et.hour == 16 and now_et.minute < 15
        except Exception:
            try:
                now = datetime.now(timezone.utc)
                return now.hour == 20 and now.minute < 15
            except Exception:
                return False

    # ══════════════════════════════════════════════════════════════
    # SHUTDOWN
    # ══════════════════════════════════════════════════════════════

    def stop(self) -> None:
        """Signal the loop to stop gracefully."""
        self.logger.info("Stop requested...")
        self._shutdown = True
        if self._thread:
            self._thread.join(timeout=30)
            self.logger.info("Trading loop stopped")

    def _shutdown_sequence(self) -> None:
        """Save all state and notify."""
        self.logger.info("═══ SHUTDOWN SEQUENCE ═══")
        try:
            self.order_manager.sync_positions()
            self.database.save_portfolio_state(
                self.database.get_portfolio_state() or {}
            )
            self.telegram.send_shutdown()
        except Exception as e:
            self.logger.error(f"Shutdown error: {e}")
        self.logger.info("═══ SHUTDOWN COMPLETE ═══")

    # ══════════════════════════════════════════════════════════════
    # STATUS
    # ══════════════════════════════════════════════════════════════

    def get_status(self) -> Dict[str, Any]:
        """Get current system status."""
        intraday_pos = self._get_book_positions("intraday")
        long_term_pos = self._get_book_positions("long_term")
        status = {
            "running": self._thread.is_alive() if self._thread else False,
            "shutdown_requested": self._shutdown,
            "mode": self.config["mode"],
            "market": self.config.get("market", "USA"),
            "book_mode": self.config.get("book_mode", "dual"),
            "intraday_timeframe": self.config.get("intraday_timeframe", "5m"),
            "bar_counter": self._bar_counter,
            "symbols": self.config["symbols"],
            "strategies": self.config["strategies_enabled"],
            "broker": self.broker.get_status() if self.broker else {},
            "portfolio": self.database.get_portfolio_state() if self.database else {},
            "db_stats": self.database.get_db_stats() if self.database else {},
            "index_bias": self._latest_index_bias,
            "books": {
                "intraday": {
                    "allocation_pct": float(self.config.get("intraday_allocation_pct", 0.30)),
                    "open_positions": len(intraday_pos),
                    "max_positions": int(self.config.get("max_intraday_positions", 3)),
                },
                "long_term": {
                    "allocation_pct": float(self.config.get("long_term_allocation_pct", 0.70)),
                    "open_positions": len(long_term_pos),
                    "max_positions": int(self.config.get("max_long_term_positions", 5)),
                },
            },
        }

        # Add new engine statuses
        if self.llm_budget:
            status["llm_budget"] = self.llm_budget.get_budget_status()
        if self.learning_engine:
            status["learning_insights"] = self.learning_engine.get_insights()[:3]
        if self.ta_adapter:
            status["ta_available"] = self.ta_adapter.is_available

        return status

    # ══════════════════════════════════════════════════════════════
    # SIGNAL ENRICHMENT
    # ══════════════════════════════════════════════════════════════

    def _enrich_signal(
        self,
        signal: Dict[str, Any],
        symbol: str,
        regime: str,
        chart_vision: Optional[Dict[str, Any]] = None,
        ohlcv: Optional[Dict[str, Any]] = None,
        ml_prediction: Optional[Dict[str, Any]] = None,
        intraday_context: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """
        Enrich a raw strategy signal with:
        1. TradingAgents conviction score
        2. Learning Engine historical win rate
        3. Trained Chart Vision (YOLOv8s + EfficientNet-B0) confirmation
        4. Multi-Confluence A+ Setup gating (trend, S/R, momentum, volume, ML, R:R)
        5. LLM Pre-Trade Reviewer advisory
        """
        direction = signal.get("direction", "LONG")
        strategy = signal.get("strategy_name", "")

        # 1. TradingAgents conviction (cache-first so fast 5m execution is never stalled)
        if getattr(self, "ta_adapter", None) and self.ta_adapter.is_available:
            try:
                is_long_term = str(signal.get("book_type") or "").lower() == "long_term"
                ta_result = self.ta_adapter.get_cached_analysis(symbol)
                if ta_result is None and is_long_term:
                    ta_result = self.ta_adapter.analyze(symbol)
                elif ta_result is None and not getattr(self, "_ta_bg_pending", set()).__contains__(symbol):
                    pending = getattr(self, "_ta_bg_pending", set())
                    self._ta_bg_pending = pending
                    pending.add(symbol)
                    def _bg_refresh(sym=symbol):
                        try:
                            self.ta_adapter.analyze(sym)
                        finally:
                            pending.discard(sym)
                    threading.Thread(target=_bg_refresh, daemon=True).start()
                if ta_result:
                    signal["ta_conviction"] = ta_result.get("conviction", 0.5)
                    signal["ta_direction"] = ta_result.get("direction", "HOLD")
            except Exception as e:
                self.logger.debug(f"TA enrichment failed: {e}")

        # 2. Historical win rate & live Brier calibration weights
        if getattr(self, "learning_engine", None):
            try:
                win_rate = self.learning_engine.get_historical_win_rate(strategy, regime)
                signal["historical_win_rate"] = win_rate
            except Exception as e:
                self.logger.debug(f"Learning engine lookup failed: {e}")

        if getattr(self, "calibration_engine", None):
            try:
                cal_summary = self.calibration_engine.get_summary(symbol=symbol, timeframe=signal.get("timeframe"))
                signal["calibration_weights"] = cal_summary.get("adaptive_weights")
                signal["calibration_gate_passed"] = bool(cal_summary.get("calibration_gate_passed", True))
                signal["calibration_brier"] = cal_summary.get("brier_score")
            except Exception as cal_exc:
                self.logger.debug(f"Calibration enrichment skipped: {cal_exc}")

        # 3. Chart Vision confirmation (YOLOv8s + EfficientNet-B0)
        if chart_vision and chart_vision.get("available"):
            cv_sig = str(chart_vision.get("dominant_signal") or "HOLD").upper()
            cv_conf = float(chart_vision.get("confidence", 0.5))
            signal["chart_vision_signal"] = cv_sig
            signal["chart_vision_confidence"] = cv_conf
            signal["chart_vision_patterns"] = list(chart_vision.get("patterns") or [])
            signal["vision_support_prices"] = list(chart_vision.get("support_prices") or [])
            signal["vision_resistance_prices"] = list(chart_vision.get("resistance_prices") or [])
            want_buy = str(direction).upper() in ("LONG", "BUY")
            aligned = (want_buy and cv_sig == "BUY") or ((not want_buy) and cv_sig == "SELL")
            opposed = (want_buy and cv_sig == "SELL") or ((not want_buy) and cv_sig == "BUY")
            old_conf = float(signal.get("confidence", 0.5))
            if aligned:
                signal["confidence"] = round(min(1.0, old_conf + 0.06 * cv_conf), 4)
            elif opposed:
                signal["confidence"] = round(max(0.0, old_conf - 0.06 * cv_conf), 4)

        # 4. Multi-Confluence A+ Setup Gate (when OHLCV context is supplied)
        if ohlcv and len(ohlcv.get("closes") or []) >= 20:
            try:
                from agent.trading.confluence_engine import evaluate_trade_confluence, grade_meets_minimum

                conf_res = evaluate_trade_confluence(
                    ohlcv=ohlcv,
                    direction=direction,
                    chart_vision=chart_vision,
                    ml_prediction=ml_prediction,
                    ta_conviction=signal.get("ta_conviction"),
                    regime=regime,
                    entry_price=float(signal.get("entry_price") or 0.0),
                    stop_price=float(signal.get("stop_price") or 0.0),
                    target_price=float(signal.get("target_price") or 0.0),
                    intraday_context=intraday_context,
                )
                if conf_res.get("available"):
                    signal["confluence_score"] = conf_res["confluence_score"]
                    signal["setup_grade"] = conf_res["setup_grade"]
                    signal["confluence_checks"] = conf_res["checks"]
                    signal["confluence_summary"] = conf_res["summary"]
                    signal["rr_ratio"] = conf_res["rr_ratio"]
                    if ml_prediction and ml_prediction.get("direction"):
                        signal["ml_evaluated"] = True
                        signal["ml_conflict"] = bool(conf_res.get("ml_conflict", False))
                        signal["ml_agreed"] = not signal["ml_conflict"]

                    base_conf = float(signal.get("confidence", 0.5))
                    signal["confidence"] = round(
                        max(0.0, min(1.0, base_conf * 0.40 + conf_res["confluence_score"] * 0.60)),
                        4,
                    )

                    min_grade = str((getattr(self, "config", None) or {}).get("min_setup_grade", "A")).upper()
                    if (
                        conf_res.get("recommended_action") == "HOLD"
                        or conf_res.get("pattern_conflict")
                        or not grade_meets_minimum(conf_res["setup_grade"], min_grade)
                    ):
                        signal["confluence_blocked"] = True
                        block_reasons = list(conf_res.get("blockers") or [])
                        signal["confluence_block_reason"] = (
                            f"Setup {conf_res['setup_grade']} below {min_grade} gate: "
                            + (block_reasons[0] if block_reasons else conf_res["summary"])
                        )
                    else:
                        signal["confluence_blocked"] = False
            except Exception as conf_err:
                self.logger.debug(f"Confluence gate skipped for {symbol}: {conf_err}")

        # 5. LLM Pre-Trade Reviewer (advisory only)
        if getattr(self, "llm_reviewer", None):
            try:
                review = self.llm_reviewer.review(
                    signal,
                    ta_reports=self.ta_adapter.get_cached_analysis(symbol) if self.ta_adapter else None
                )
                if not review.get("skipped") and review.get("adjustment", 0) != 0:
                    old_conf = signal.get("confidence", 0.5)
                    signal["confidence"] = max(0, old_conf + review["adjustment"])
                    signal["llm_review"] = review.get("review_text", "")
                    self.logger.info(
                        f"LLM reviewer adjusted confidence: {old_conf:.2f} → {signal['confidence']:.2f}"
                    )
            except Exception as e:
                self.logger.debug(f"LLM review failed: {e}")

        return signal

    def _process_closed_trades_for_learning(self) -> None:
        """Check for recently closed trades and feed them to the learning engine."""
        if not self.learning_engine or not self.database:
            return

        trades = self.database.get_trade_history(limit=10)
        already_learned = set()

        # Get existing lessons to avoid duplicates
        existing_lessons = self.database.get_trade_lessons(limit=100)
        for lesson in existing_lessons:
            already_learned.add(lesson.get("trade_id", ""))

        for trade in trades:
            trade_id = trade.get("trade_id", "")
            if trade_id and trade_id not in already_learned:
                try:
                    self.learning_engine.record_outcome(trade)
                    # Clear active position in StrategyEngine so new signals can fire
                    symbol = trade.get("symbol", "")
                    if symbol and self.strategy_engine:
                        self.strategy_engine.clear_active_position(symbol)
                    if _trading_events:
                        _trading_events.trade_closed(trade)
                except Exception as e:
                    self.logger.error(f"Failed to record outcome for {trade_id}: {e}")
