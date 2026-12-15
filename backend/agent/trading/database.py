"""
Trading Database — SQLite Persistence Layer.

All trading state persists here. Survives restarts, crashes, and power loss.

Tables:
    - instruments: Global tradable universe
    - candles: OHLCV time series (bulk upsert)
    - orders: Full order lifecycle with commission/fee tracking
    - positions: Live position tracking
    - trades_history: Closed trade archive with net P&L
    - portfolio_state: Singleton equity/drawdown snapshot
    - signals_archive: Signal lifecycle history

Architecture:
    - SQLite with WAL mode for concurrent reads
    - All timestamps are UTC epoch seconds
    - No ORM — raw sqlite3 for performance
    - Thread-safe via check_same_thread=False

No LLM. Fully deterministic.
"""
import sqlite3
import time
import logging
import os
from typing import Dict, Any, List, Optional, Tuple
from pathlib import Path
from agent.core.data_paths import resolve_writable_data_file


class TradingDatabase:
    """
    SQLite-backed persistence for the autonomous trading system.
    """

    def __init__(self, db_path: str = None) -> None:
        self.logger = logging.getLogger("TradingDatabase")

        if db_path is None:
            db_path = resolve_writable_data_file("trading.db")

        self.db_path = db_path
        Path(self.db_path).parent.mkdir(parents=True, exist_ok=True)

        self.conn = sqlite3.connect(
            self.db_path,
            check_same_thread=False,
            timeout=30.0,
        )
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute("PRAGMA synchronous=NORMAL")
        self.conn.execute("PRAGMA busy_timeout=10000")

        self._create_tables()
        self.logger.info(f"TradingDatabase initialized at {self.db_path}")

    # ══════════════════════════════════════════════════════════════
    # TABLE CREATION
    # ══════════════════════════════════════════════════════════════

    def _create_tables(self) -> None:
        """Create all tables if they don't exist."""
        cursor = self.conn.cursor()

        cursor.executescript("""
            -- Instruments (global tradable universe)
            CREATE TABLE IF NOT EXISTS instruments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                symbol TEXT NOT NULL,
                exchange TEXT NOT NULL DEFAULT 'US',
                asset_type TEXT NOT NULL DEFAULT 'EQUITY',
                sector TEXT DEFAULT '',
                liquidity_score REAL DEFAULT 0.0,
                avg_daily_volume REAL DEFAULT 0.0,
                market_cap REAL DEFAULT 0.0,
                volatility_30d REAL DEFAULT 0.0,
                active INTEGER DEFAULT 1,
                created_at REAL NOT NULL,
                UNIQUE(symbol, exchange)
            );

            -- Candles (OHLCV time series)
            CREATE TABLE IF NOT EXISTS candles (
                instrument_id INTEGER NOT NULL,
                timeframe TEXT NOT NULL,
                timestamp REAL NOT NULL,
                open REAL NOT NULL,
                high REAL NOT NULL,
                low REAL NOT NULL,
                close REAL NOT NULL,
                volume REAL DEFAULT 0.0,
                PRIMARY KEY (instrument_id, timeframe, timestamp)
            );
            CREATE INDEX IF NOT EXISTS idx_candles_lookup
                ON candles (instrument_id, timeframe, timestamp DESC);

            -- Orders (full lifecycle with commission tracking)
            CREATE TABLE IF NOT EXISTS orders (
                order_id TEXT PRIMARY KEY,
                instrument_id INTEGER NOT NULL,
                symbol TEXT NOT NULL,
                side TEXT NOT NULL,
                order_type TEXT NOT NULL DEFAULT 'MARKET',
                quantity REAL NOT NULL,
                price REAL DEFAULT 0.0,
                stop_price REAL DEFAULT 0.0,
                take_profit_price REAL DEFAULT 0.0,
                status TEXT NOT NULL DEFAULT 'PENDING',
                broker_order_id TEXT DEFAULT '',
                filled_quantity REAL DEFAULT 0.0,
                filled_price REAL DEFAULT 0.0,
                commission REAL DEFAULT 0.0,
                fees REAL DEFAULT 0.0,
                slippage_pct REAL DEFAULT 0.0,
                strategy_name TEXT DEFAULT '',
                signal_id TEXT DEFAULT '',
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_orders_status
                ON orders (status);
            CREATE INDEX IF NOT EXISTS idx_orders_symbol
                ON orders (symbol, created_at DESC);

            -- Positions (live position tracking)
            CREATE TABLE IF NOT EXISTS positions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                instrument_id INTEGER NOT NULL,
                symbol TEXT NOT NULL UNIQUE,
                side TEXT NOT NULL DEFAULT 'LONG',
                quantity REAL NOT NULL DEFAULT 0.0,
                avg_entry_price REAL NOT NULL DEFAULT 0.0,
                current_price REAL DEFAULT 0.0,
                unrealized_pnl REAL DEFAULT 0.0,
                realized_pnl REAL DEFAULT 0.0,
                sector TEXT DEFAULT '',
                opened_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );

            -- Trades History (closed trade archive)
            CREATE TABLE IF NOT EXISTS trades_history (
                trade_id TEXT PRIMARY KEY,
                instrument_id INTEGER NOT NULL,
                symbol TEXT NOT NULL,
                direction TEXT NOT NULL,
                entry_price REAL NOT NULL,
                exit_price REAL NOT NULL,
                quantity REAL NOT NULL,
                gross_pnl REAL DEFAULT 0.0,
                pnl_pct REAL DEFAULT 0.0,
                commission_total REAL DEFAULT 0.0,
                net_pnl REAL DEFAULT 0.0,
                net_pnl_pct REAL DEFAULT 0.0,
                r_achieved REAL DEFAULT 0.0,
                regime TEXT DEFAULT '',
                strategy_name TEXT DEFAULT '',
                signal_id TEXT DEFAULT '',
                opened_at REAL NOT NULL,
                closed_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_trades_closed
                ON trades_history (closed_at DESC);

            -- Portfolio State (singleton snapshot)
            CREATE TABLE IF NOT EXISTS portfolio_state (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                equity REAL NOT NULL DEFAULT 0.0,
                cash REAL NOT NULL DEFAULT 0.0,
                total_exposure REAL DEFAULT 0.0,
                drawdown_pct REAL DEFAULT 0.0,
                peak_equity REAL DEFAULT 0.0,
                risk_mode TEXT DEFAULT 'NORMAL',
                open_positions_count INTEGER DEFAULT 0,
                total_trades INTEGER DEFAULT 0,
                winning_trades INTEGER DEFAULT 0,
                total_pnl REAL DEFAULT 0.0,
                updated_at REAL NOT NULL
            );

            -- Signals Archive (signal lifecycle history)
            CREATE TABLE IF NOT EXISTS signals_archive (
                signal_id TEXT PRIMARY KEY,
                asset TEXT NOT NULL,
                direction TEXT NOT NULL,
                entry_price REAL DEFAULT 0.0,
                stop_price REAL DEFAULT 0.0,
                target_price REAL DEFAULT 0.0,
                state TEXT NOT NULL DEFAULT 'GENERATED',
                confidence REAL DEFAULT 0.0,
                strategy_name TEXT DEFAULT '',
                regime TEXT DEFAULT '',
                resolution_reason TEXT DEFAULT '',
                created_at REAL NOT NULL,
                resolved_at REAL DEFAULT 0.0
            );
            CREATE INDEX IF NOT EXISTS idx_signals_state
                ON signals_archive (state);

            -- Per-trade outcome with full context (for Learning Engine)
            CREATE TABLE IF NOT EXISTS trade_lessons (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                trade_id TEXT NOT NULL,
                strategy TEXT NOT NULL,
                regime TEXT NOT NULL,
                confidence_bucket TEXT NOT NULL,
                symbol TEXT NOT NULL,
                direction TEXT NOT NULL,
                entry_price REAL,
                exit_price REAL,
                pnl_pct REAL,
                pnl_dollars REAL,
                win INTEGER,
                sentiment_score REAL,
                ta_conviction REAL,
                ta_direction TEXT,
                ml_agreed INTEGER,
                holding_period_bars INTEGER,
                exit_reason TEXT,
                risk_mode_at_entry TEXT,
                created_at REAL DEFAULT (strftime('%s', 'now'))
            );
            CREATE INDEX IF NOT EXISTS idx_trade_lessons_strategy_regime
                ON trade_lessons (strategy, regime);

            -- Aggregated stats per strategy x regime (for fast lookup)
            CREATE TABLE IF NOT EXISTS strategy_regime_stats (
                strategy TEXT NOT NULL,
                regime TEXT NOT NULL,
                total_trades INTEGER DEFAULT 0,
                wins INTEGER DEFAULT 0,
                losses INTEGER DEFAULT 0,
                avg_pnl REAL DEFAULT 0.0,
                avg_confidence REAL DEFAULT 0.0,
                avg_holding_bars REAL DEFAULT 0.0,
                best_pnl REAL DEFAULT 0.0,
                worst_pnl REAL DEFAULT 0.0,
                last_updated REAL,
                PRIMARY KEY (strategy, regime)
            );

            -- Equity curve snapshots (for charting)
            CREATE TABLE IF NOT EXISTS equity_snapshots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp REAL NOT NULL,
                equity REAL NOT NULL,
                cash REAL NOT NULL,
                drawdown_pct REAL DEFAULT 0.0,
                open_positions INTEGER DEFAULT 0,
                risk_mode TEXT DEFAULT 'NORMAL',
                created_at REAL DEFAULT (strftime('%s', 'now'))
            );
            CREATE INDEX IF NOT EXISTS idx_equity_snapshots_ts
                ON equity_snapshots (timestamp DESC);

            -- TradingAgents analysis cache
            CREATE TABLE IF NOT EXISTS ta_analysis_cache (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                symbol TEXT NOT NULL,
                analysis_date TEXT NOT NULL,
                conviction REAL,
                direction TEXT,
                analyst_reports TEXT,
                debate_summary TEXT,
                cost_usd REAL DEFAULT 0.0,
                created_at REAL DEFAULT (strftime('%s', 'now')),
                UNIQUE(symbol, analysis_date)
            );

            -- LLM spend tracking
            CREATE TABLE IF NOT EXISTS llm_spend (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date TEXT NOT NULL,
                symbol TEXT,
                cost_usd REAL NOT NULL,
                provider TEXT DEFAULT 'ollama',
                operation TEXT DEFAULT 'analysis',
                created_at REAL DEFAULT (strftime('%s', 'now'))
            );
            CREATE INDEX IF NOT EXISTS idx_llm_spend_date
                ON llm_spend (date);

            -- Long-Term Equity Screener & LLM Research Theses
            CREATE TABLE IF NOT EXISTS long_term_theses (
                symbol TEXT PRIMARY KEY,
                market TEXT DEFAULT 'USA',
                growth_score REAL DEFAULT 0.0,
                tech_score REAL DEFAULT 0.0,
                fundamental_score REAL DEFAULT 0.0,
                conviction REAL DEFAULT 0.0,
                stance TEXT DEFAULT 'HOLD',
                horizon_months INTEGER DEFAULT 12,
                ideal_buy_zone TEXT DEFAULT '',
                invalidation_price REAL DEFAULT 0.0,
                bull_case TEXT DEFAULT '',
                bear_case TEXT DEFAULT '',
                fundamentals_json TEXT DEFAULT '{}',
                thesis_json TEXT DEFAULT '{}',
                updated_at REAL NOT NULL
            );

            -- Live Forecast Calibration & Brier-Score Outcome Log (Orallexa-inspired)
            CREATE TABLE IF NOT EXISTS forecast_calibration (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                symbol TEXT NOT NULL,
                timeframe TEXT NOT NULL,
                bar_time INTEGER NOT NULL,
                predicted_action TEXT NOT NULL,
                lean_side TEXT NOT NULL,
                p_buy REAL DEFAULT 0.33,
                p_hold REAL DEFAULT 0.34,
                p_sell REAL DEFAULT 0.33,
                confluence_score REAL DEFAULT 0.5,
                vision_score REAL DEFAULT 0.5,
                ta_score REAL DEFAULT 0.5,
                ml_score REAL DEFAULT 0.5,
                entry_price REAL NOT NULL,
                stop_price REAL DEFAULT 0.0,
                target_price REAL DEFAULT 0.0,
                lookforward INTEGER DEFAULT 10,
                graded INTEGER DEFAULT 0,
                outcome_win INTEGER,
                outcome_source TEXT DEFAULT '',
                graded_at REAL,
                created_at REAL DEFAULT (strftime('%s', 'now')),
                UNIQUE(symbol, timeframe, bar_time)
            );
            CREATE INDEX IF NOT EXISTS idx_forecast_cal_sym_tf
                ON forecast_calibration (symbol, timeframe, graded, bar_time DESC);
        """)

        self._ensure_column("positions", "book_type", "TEXT DEFAULT 'intraday'")
        self._ensure_column("positions", "stop_price", "REAL DEFAULT 0.0")
        self._ensure_column("positions", "target_price", "REAL DEFAULT 0.0")
        self._ensure_column("positions", "initial_stop", "REAL DEFAULT 0.0")
        self._ensure_column("positions", "partial_taken", "INTEGER DEFAULT 0")
        self._ensure_column("positions", "strategy_name", "TEXT DEFAULT ''")
        self._ensure_column("trades_history", "book_type", "TEXT DEFAULT 'intraday'")

        self.conn.commit()
        self.logger.debug("All tables created/verified.")

    def _ensure_column(self, table: str, column: str, ddl: str) -> None:
        """Add missing columns idempotently on existing SQLite databases."""
        cursor = self.conn.cursor()
        cursor.execute(f"PRAGMA table_info({table})")
        existing = {row["name"] for row in cursor.fetchall()}
        if column not in existing:
            cursor.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")

    # ══════════════════════════════════════════════════════════════
    # INSTRUMENTS
    # ══════════════════════════════════════════════════════════════

    def get_or_create_instrument(
        self, symbol: str, exchange: str = "US", asset_type: str = "EQUITY"
    ) -> int:
        """Get instrument_id, creating the record if it doesn't exist."""
        cursor = self.conn.cursor()
        cursor.execute(
            "SELECT id FROM instruments WHERE symbol = ? AND exchange = ?",
            (symbol, exchange),
        )
        row = cursor.fetchone()
        if row:
            return row["id"]

        cursor.execute(
            """INSERT INTO instruments (symbol, exchange, asset_type, created_at)
               VALUES (?, ?, ?, ?)""",
            (symbol, exchange, asset_type, time.time()),
        )
        self.conn.commit()
        instrument_id = cursor.lastrowid
        self.logger.debug(f"Created instrument: {symbol}:{exchange} → id={instrument_id}")
        return instrument_id

    def get_instruments(self, active_only: bool = True) -> List[Dict[str, Any]]:
        """Get all instruments."""
        cursor = self.conn.cursor()
        if active_only:
            cursor.execute("SELECT * FROM instruments WHERE active = 1")
        else:
            cursor.execute("SELECT * FROM instruments")
        return [dict(row) for row in cursor.fetchall()]

    # ══════════════════════════════════════════════════════════════
    # CANDLES
    # ══════════════════════════════════════════════════════════════

    def save_candles(
        self, instrument_id: int, timeframe: str, candles: List[Dict[str, Any]]
    ) -> int:
        """Bulk upsert candles. Returns count saved."""
        if not candles:
            return 0

        cursor = self.conn.cursor()
        cursor.executemany(
            """INSERT OR REPLACE INTO candles
               (instrument_id, timeframe, timestamp, open, high, low, close, volume)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            [
                (
                    instrument_id,
                    timeframe,
                    c["timestamp"],
                    c["open"],
                    c["high"],
                    c["low"],
                    c["close"],
                    c.get("volume", 0.0),
                )
                for c in candles
            ],
        )
        self.conn.commit()
        count = len(candles)
        self.logger.debug(f"Saved {count} candles for instrument {instrument_id}/{timeframe}")
        return count

    def get_candles(
        self, instrument_id: int, timeframe: str, limit: int = 500
    ) -> List[Dict[str, Any]]:
        """Get most recent candles, ordered oldest→newest."""
        cursor = self.conn.cursor()
        cursor.execute(
            """SELECT * FROM candles
               WHERE instrument_id = ? AND timeframe = ?
               ORDER BY timestamp DESC
               LIMIT ?""",
            (instrument_id, timeframe, limit),
        )
        rows = [dict(row) for row in cursor.fetchall()]
        rows.reverse()  # oldest first
        return rows

    def get_candle_count(self, instrument_id: int, timeframe: str) -> int:
        """Get total candle count for an instrument/timeframe pair."""
        cursor = self.conn.cursor()
        cursor.execute(
            "SELECT COUNT(*) as cnt FROM candles WHERE instrument_id = ? AND timeframe = ?",
            (instrument_id, timeframe),
        )
        return cursor.fetchone()["cnt"]

    # ══════════════════════════════════════════════════════════════
    # ORDERS
    # ══════════════════════════════════════════════════════════════

    def save_order(self, order: Dict[str, Any]) -> None:
        """Insert a new order record."""
        now = time.time()
        cursor = self.conn.cursor()
        cursor.execute(
            """INSERT OR REPLACE INTO orders
               (order_id, instrument_id, symbol, side, order_type, quantity, price,
                stop_price, take_profit_price, status, broker_order_id,
                filled_quantity, filled_price, commission, fees, slippage_pct,
                strategy_name, signal_id, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                order.get("order_id", ""),
                order.get("instrument_id", 0),
                order.get("symbol", ""),
                order.get("side", "BUY"),
                order.get("order_type", "MARKET"),
                order.get("quantity", 0.0),
                order.get("price", 0.0),
                order.get("stop_price", 0.0),
                order.get("take_profit_price", 0.0),
                order.get("status", "PENDING"),
                order.get("broker_order_id", ""),
                order.get("filled_quantity", 0.0),
                order.get("filled_price", 0.0),
                order.get("commission", 0.0),
                order.get("fees", 0.0),
                order.get("slippage_pct", 0.0),
                order.get("strategy_name", ""),
                order.get("signal_id", ""),
                order.get("created_at", now),
                now,
            ),
        )
        self.conn.commit()

    def update_order(self, order_id: str, updates: Dict[str, Any]) -> None:
        """Update specific fields of an order."""
        if not updates:
            return
        updates["updated_at"] = time.time()
        set_clause = ", ".join(f"{k} = ?" for k in updates.keys())
        values = list(updates.values()) + [order_id]
        self.conn.execute(
            f"UPDATE orders SET {set_clause} WHERE order_id = ?", values
        )
        self.conn.commit()

    def get_open_orders(self) -> List[Dict[str, Any]]:
        """Get all orders with status PENDING or PARTIALLY_FILLED."""
        cursor = self.conn.cursor()
        cursor.execute(
            "SELECT * FROM orders WHERE status IN ('PENDING', 'PARTIALLY_FILLED') ORDER BY created_at DESC"
        )
        return [dict(row) for row in cursor.fetchall()]

    def get_orders_by_symbol(self, symbol: str, limit: int = 50) -> List[Dict[str, Any]]:
        """Get recent orders for a symbol."""
        cursor = self.conn.cursor()
        cursor.execute(
            "SELECT * FROM orders WHERE symbol = ? ORDER BY created_at DESC LIMIT ?",
            (symbol, limit),
        )
        return [dict(row) for row in cursor.fetchall()]

    def get_recent_orders(self, limit: int = 50) -> List[Dict[str, Any]]:
        """Get recent orders across all symbols."""
        cursor = self.conn.cursor()
        cursor.execute(
            "SELECT * FROM orders ORDER BY created_at DESC LIMIT ?",
            (limit,),
        )
        return [dict(row) for row in cursor.fetchall()]

    # ══════════════════════════════════════════════════════════════
    # POSITIONS
    # ══════════════════════════════════════════════════════════════

    def save_position(self, position: Dict[str, Any]) -> None:
        """Upsert a position by symbol while preserving metadata defaults if omitted."""
        now = time.time()
        cursor = self.conn.cursor()
        cursor.execute("SELECT * FROM positions WHERE symbol = ?", (position["symbol"],))
        existing_row = cursor.fetchone()
        prev = dict(existing_row) if existing_row else {}
        self.conn.execute(
            """INSERT OR REPLACE INTO positions
               (instrument_id, symbol, side, quantity, avg_entry_price,
                current_price, unrealized_pnl, realized_pnl, sector,
                book_type, stop_price, target_price, initial_stop,
                partial_taken, strategy_name, opened_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                position.get("instrument_id", prev.get("instrument_id", 0)),
                position["symbol"],
                position.get("side", prev.get("side", "LONG")),
                position.get("quantity", prev.get("quantity", 0.0)),
                position.get("avg_entry_price", prev.get("avg_entry_price", 0.0)),
                position.get("current_price", prev.get("current_price", 0.0)),
                position.get("unrealized_pnl", prev.get("unrealized_pnl", 0.0)),
                position.get("realized_pnl", prev.get("realized_pnl", 0.0)),
                position.get("sector", prev.get("sector", "")),
                position.get("book_type", prev.get("book_type", "intraday")),
                position.get("stop_price", prev.get("stop_price", 0.0)),
                position.get("target_price", prev.get("target_price", 0.0)),
                position.get("initial_stop", prev.get("initial_stop", 0.0)),
                int(bool(position.get("partial_taken", prev.get("partial_taken", 0)))),
                position.get("strategy_name", prev.get("strategy_name", "")),
                position.get("opened_at", prev.get("opened_at", now)),
                now,
            ),
        )
        self.conn.commit()

    def get_positions(self) -> List[Dict[str, Any]]:
        """Get all open positions."""
        cursor = self.conn.cursor()
        cursor.execute("SELECT * FROM positions WHERE quantity > 0 ORDER BY opened_at")
        return [dict(row) for row in cursor.fetchall()]

    def remove_position(self, symbol: str) -> None:
        """Remove a closed position."""
        self.conn.execute("DELETE FROM positions WHERE symbol = ?", (symbol,))
        self.conn.commit()

    def clear_positions(self) -> None:
        """Clear all positions (used during reconciliation)."""
        self.conn.execute("DELETE FROM positions")
        self.conn.commit()

    # ══════════════════════════════════════════════════════════════
    # TRADES HISTORY
    # ══════════════════════════════════════════════════════════════

    def save_trade(self, trade: Dict[str, Any]) -> None:
        """Record a closed trade with net P&L (after commissions)."""
        self.conn.execute(
            """INSERT OR REPLACE INTO trades_history
               (trade_id, instrument_id, symbol, direction, entry_price, exit_price,
                quantity, gross_pnl, pnl_pct, commission_total, net_pnl, net_pnl_pct,
                r_achieved, regime, strategy_name, signal_id, book_type, opened_at, closed_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                trade["trade_id"],
                trade.get("instrument_id", 0),
                trade["symbol"],
                trade["direction"],
                trade["entry_price"],
                trade["exit_price"],
                trade["quantity"],
                trade.get("gross_pnl", 0.0),
                trade.get("pnl_pct", 0.0),
                trade.get("commission_total", 0.0),
                trade.get("net_pnl", 0.0),
                trade.get("net_pnl_pct", 0.0),
                trade.get("r_achieved", 0.0),
                trade.get("regime", ""),
                trade.get("strategy_name", ""),
                trade.get("signal_id", ""),
                trade.get("book_type", "intraday"),
                trade["opened_at"],
                trade["closed_at"],
            ),
        )
        self.conn.commit()

    def get_trade_history(self, limit: int = 100) -> List[Dict[str, Any]]:
        """Get most recent closed trades."""
        cursor = self.conn.cursor()
        cursor.execute(
            "SELECT * FROM trades_history ORDER BY closed_at DESC LIMIT ?",
            (limit,),
        )
        return [dict(row) for row in cursor.fetchall()]

    def get_trade_stats(self) -> Dict[str, Any]:
        """Compute aggregate trade statistics."""
        cursor = self.conn.cursor()
        cursor.execute("SELECT COUNT(*) as total FROM trades_history")
        total = cursor.fetchone()["total"]
        if total == 0:
            return {"total": 0, "wins": 0, "losses": 0, "win_rate": 0.0,
                    "total_net_pnl": 0.0, "avg_r": 0.0}

        cursor.execute("SELECT COUNT(*) as wins FROM trades_history WHERE net_pnl > 0")
        wins = cursor.fetchone()["wins"]

        cursor.execute("SELECT SUM(net_pnl) as total_pnl FROM trades_history")
        total_pnl = cursor.fetchone()["total_pnl"] or 0.0

        cursor.execute("SELECT AVG(r_achieved) as avg_r FROM trades_history")
        avg_r = cursor.fetchone()["avg_r"] or 0.0

        return {
            "total": total,
            "wins": wins,
            "losses": total - wins,
            "win_rate": round(wins / total * 100, 1) if total > 0 else 0.0,
            "total_net_pnl": round(total_pnl, 2),
            "avg_r": round(avg_r, 3),
        }

    # ══════════════════════════════════════════════════════════════
    # PORTFOLIO STATE
    # ══════════════════════════════════════════════════════════════

    def save_portfolio_state(self, state: Dict[str, Any]) -> None:
        """Upsert the singleton portfolio state row."""
        now = time.time()
        self.conn.execute(
            """INSERT OR REPLACE INTO portfolio_state
               (id, equity, cash, total_exposure, drawdown_pct, peak_equity,
                risk_mode, open_positions_count, total_trades, winning_trades,
                total_pnl, updated_at)
               VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                state.get("equity", 0.0),
                state.get("cash", 0.0),
                state.get("total_exposure", 0.0),
                state.get("drawdown_pct", 0.0),
                state.get("peak_equity", 0.0),
                state.get("risk_mode", "NORMAL"),
                state.get("open_positions_count", 0),
                state.get("total_trades", 0),
                state.get("winning_trades", 0),
                state.get("total_pnl", 0.0),
                now,
            ),
        )
        self.conn.commit()

    def get_portfolio_state(self) -> Optional[Dict[str, Any]]:
        """Get the current portfolio state."""
        cursor = self.conn.cursor()
        cursor.execute("SELECT * FROM portfolio_state WHERE id = 1")
        row = cursor.fetchone()
        return dict(row) if row else None

    # ══════════════════════════════════════════════════════════════
    # SIGNALS
    # ══════════════════════════════════════════════════════════════

    def save_signal(self, signal: Dict[str, Any]) -> None:
        """Archive a signal."""
        self.conn.execute(
            """INSERT OR REPLACE INTO signals_archive
               (signal_id, asset, direction, entry_price, stop_price, target_price,
                state, confidence, strategy_name, regime, resolution_reason,
                created_at, resolved_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                signal["signal_id"],
                signal.get("asset", ""),
                signal.get("direction", ""),
                signal.get("entry_price", 0.0),
                signal.get("stop_price", 0.0),
                signal.get("target_price", 0.0),
                signal.get("state", "GENERATED"),
                signal.get("confidence", 0.0),
                signal.get("strategy_name", ""),
                signal.get("regime", ""),
                signal.get("resolution_reason", ""),
                signal.get("created_at", time.time()),
                signal.get("resolved_at", 0.0),
            ),
        )
        self.conn.commit()

    def get_active_signals(self) -> List[Dict[str, Any]]:
        """Get all signals that are not yet CLOSED or RESET."""
        cursor = self.conn.cursor()
        cursor.execute(
            "SELECT * FROM signals_archive WHERE state NOT IN ('CLOSED', 'RESET') ORDER BY created_at"
        )
        return [dict(row) for row in cursor.fetchall()]

    def resolve_signal(self, signal_id: str, reason: str) -> None:
        """Mark a signal as resolved."""
        self.conn.execute(
            "UPDATE signals_archive SET state = 'CLOSED', resolution_reason = ?, resolved_at = ? WHERE signal_id = ?",
            (reason, time.time(), signal_id),
        )
        self.conn.commit()

    # ══════════════════════════════════════════════════════════════
    # UTILITIES
    # ══════════════════════════════════════════════════════════════

    def test_write(self) -> bool:
        """Pre-flight check: verify database is writable without clobbering existing state."""
        try:
            # Test write using a harmless operation — update the timestamp on existing row
            # If no row exists, insert a placeholder that startup_sequence will overwrite
            existing = self.get_portfolio_state()
            if existing:
                # Just touch the updated_at timestamp
                self.conn.execute(
                    "UPDATE portfolio_state SET updated_at = ? WHERE id = 1",
                    (time.time(),),
                )
            else:
                # No state yet — insert a minimal row (startup_sequence will set real values)
                self.conn.execute(
                    "INSERT OR REPLACE INTO portfolio_state (id, equity, cash, total_exposure, drawdown_pct, peak_equity, risk_mode, open_positions_count, total_trades, winning_trades, total_pnl, updated_at) VALUES (1, 0, 0, 0, 0, 0, 'NORMAL', 0, 0, 0, 0, ?)",
                    (time.time(),),
                )
            self.conn.commit()
            return True
        except Exception as e:
            self.logger.error(f"Database write test failed: {e}")
            return False

    def get_db_stats(self) -> Dict[str, Any]:
        """Get overview statistics of the database."""
        cursor = self.conn.cursor()
        stats = {}
        for table in ["instruments", "candles", "orders", "positions",
                       "trades_history", "portfolio_state", "signals_archive"]:
            cursor.execute(f"SELECT COUNT(*) as cnt FROM {table}")
            stats[table] = cursor.fetchone()["cnt"]
        return stats

    def close(self) -> None:
        """Close the database connection."""
        if self.conn:
            self.conn.close()
            self.logger.info("Database connection closed.")

    # ══════════════════════════════════════════════════════════════
    # TRADE LESSONS (Learning Engine)
    # ══════════════════════════════════════════════════════════════

    def save_trade_lesson(self, lesson: Dict[str, Any]) -> None:
        """Record a trade outcome for the learning engine."""
        self.conn.execute(
            """INSERT INTO trade_lessons
               (trade_id, strategy, regime, confidence_bucket, symbol, direction,
                entry_price, exit_price, pnl_pct, pnl_dollars, win,
                sentiment_score, ta_conviction, ta_direction, ml_agreed,
                holding_period_bars, exit_reason, risk_mode_at_entry)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                lesson.get("trade_id", ""),
                lesson.get("strategy", ""),
                lesson.get("regime", ""),
                lesson.get("confidence_bucket", "MED"),
                lesson.get("symbol", ""),
                lesson.get("direction", ""),
                lesson.get("entry_price", 0.0),
                lesson.get("exit_price", 0.0),
                lesson.get("pnl_pct", 0.0),
                lesson.get("pnl_dollars", 0.0),
                1 if lesson.get("pnl_pct", 0) > 0 else 0,
                lesson.get("sentiment_score"),
                lesson.get("ta_conviction"),
                lesson.get("ta_direction"),
                lesson.get("ml_agreed"),
                lesson.get("holding_period_bars"),
                lesson.get("exit_reason", ""),
                lesson.get("risk_mode_at_entry", "NORMAL"),
            ),
        )
        self.conn.commit()

    def get_trade_lessons(
        self, strategy: str = None, regime: str = None, limit: int = 200
    ) -> List[Dict[str, Any]]:
        """Get trade lessons, optionally filtered by strategy and/or regime."""
        query = "SELECT * FROM trade_lessons WHERE 1=1"
        params = []
        if strategy:
            query += " AND strategy = ?"
            params.append(strategy)
        if regime:
            query += " AND regime = ?"
            params.append(regime)
        query += " ORDER BY created_at DESC LIMIT ?"
        params.append(limit)

        cursor = self.conn.cursor()
        cursor.execute(query, params)
        return [dict(row) for row in cursor.fetchall()]

    # ══════════════════════════════════════════════════════════════
    # STRATEGY REGIME STATS
    # ══════════════════════════════════════════════════════════════

    def save_strategy_regime_stat(self, stat: Dict[str, Any]) -> None:
        """Upsert aggregated stats for a strategy×regime combination."""
        self.conn.execute(
            """INSERT OR REPLACE INTO strategy_regime_stats
               (strategy, regime, total_trades, wins, losses,
                avg_pnl, avg_confidence, avg_holding_bars,
                best_pnl, worst_pnl, last_updated)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                stat["strategy"],
                stat["regime"],
                stat.get("total_trades", 0),
                stat.get("wins", 0),
                stat.get("losses", 0),
                stat.get("avg_pnl", 0.0),
                stat.get("avg_confidence", 0.0),
                stat.get("avg_holding_bars", 0.0),
                stat.get("best_pnl", 0.0),
                stat.get("worst_pnl", 0.0),
                time.time(),
            ),
        )
        self.conn.commit()

    def get_strategy_regime_stats(self) -> List[Dict[str, Any]]:
        """Get all strategy×regime aggregated stats."""
        cursor = self.conn.cursor()
        cursor.execute("SELECT * FROM strategy_regime_stats ORDER BY strategy, regime")
        return [dict(row) for row in cursor.fetchall()]

    # ══════════════════════════════════════════════════════════════
    # EQUITY SNAPSHOTS
    # ══════════════════════════════════════════════════════════════

    def save_equity_snapshot(self, snapshot: Dict[str, Any]) -> None:
        """Save a point-in-time equity snapshot for charting."""
        self.conn.execute(
            """INSERT INTO equity_snapshots
               (timestamp, equity, cash, drawdown_pct, open_positions, risk_mode)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (
                snapshot.get("timestamp", time.time()),
                snapshot.get("equity", 0.0),
                snapshot.get("cash", 0.0),
                snapshot.get("drawdown_pct", 0.0),
                snapshot.get("open_positions", 0),
                snapshot.get("risk_mode", "NORMAL"),
            ),
        )
        self.conn.commit()

    def get_equity_curve(
        self, start: float = None, end: float = None, limit: int = 1000
    ) -> List[Dict[str, Any]]:
        """Get equity curve snapshots within a time range."""
        query = "SELECT * FROM equity_snapshots WHERE 1=1"
        params = []
        if start:
            query += " AND timestamp >= ?"
            params.append(start)
        if end:
            query += " AND timestamp <= ?"
            params.append(end)
        query += " ORDER BY timestamp ASC LIMIT ?"
        params.append(limit)

        cursor = self.conn.cursor()
        cursor.execute(query, params)
        return [dict(row) for row in cursor.fetchall()]

    # ══════════════════════════════════════════════════════════════
    # TA ANALYSIS CACHE
    # ══════════════════════════════════════════════════════════════

    def save_ta_cache(
        self, symbol: str, analysis_date: str, data: Dict[str, Any]
    ) -> None:
        """Cache TradingAgents analysis result."""
        import json as _json
        self.conn.execute(
            """INSERT OR REPLACE INTO ta_analysis_cache
               (symbol, analysis_date, conviction, direction,
                analyst_reports, debate_summary, cost_usd)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (
                symbol,
                analysis_date,
                data.get("conviction", 0.5),
                data.get("direction", "HOLD"),
                _json.dumps(data.get("analyst_reports", {})),
                data.get("debate_summary", ""),
                data.get("cost_usd", 0.0),
            ),
        )
        self.conn.commit()

    def get_ta_cache(
        self, symbol: str, analysis_date: str
    ) -> Optional[Dict[str, Any]]:
        """Get cached TradingAgents analysis for a symbol and date."""
        import json as _json
        cursor = self.conn.cursor()
        cursor.execute(
            "SELECT * FROM ta_analysis_cache WHERE symbol = ? AND analysis_date = ?",
            (symbol, analysis_date),
        )
        row = cursor.fetchone()
        if row:
            result = dict(row)
            try:
                reports = _json.loads(result.get("analyst_reports", "{}"))
            except Exception:
                reports = {}
            result["analyst_reports"] = reports if isinstance(reports, dict) else {}
            if "risk_assessment" not in result and isinstance(result["analyst_reports"], dict):
                result["risk_assessment"] = result["analyst_reports"].get("_risk_assessment", "")
            return result
        return None

    def get_ta_analysis_cache(self, symbol: str, analysis_date: Optional[str] = None) -> Optional[Dict[str, Any]]:
        """Get latest non-fallback TradingAgents/Analyze debate entry for `symbol`."""
        import json as _json
        sym_u = str(symbol or "").strip().upper()
        if analysis_date:
            return self.get_ta_cache(sym_u, analysis_date)
        cursor = self.conn.cursor()
        cursor.execute(
            "SELECT * FROM ta_analysis_cache WHERE symbol = ? ORDER BY analysis_date DESC, created_at DESC LIMIT 5",
            (sym_u,),
        )
        rows = cursor.fetchall()
        for row in rows:
            result = dict(row)
            try:
                reports = _json.loads(result.get("analyst_reports", "{}"))
            except Exception:
                reports = {}
            reports = reports if isinstance(reports, dict) else {}
            if reports.get("_is_fallback"):
                continue
            has_analysts = any(
                isinstance(reports.get(k), str) and reports.get(k).strip()
                for k in ("technical", "news", "sentiment", "fundamentals")
            )
            if not has_analysts and "exceeded" in str(result.get("debate_summary", "")).lower():
                continue
            result["analyst_reports"] = reports
            result["risk_assessment"] = reports.get("_risk_assessment", "")
            result["cached_at"] = result.get("analysis_date")
            return result
        return None

    # ══════════════════════════════════════════════════════════════
    # LLM SPEND TRACKING
    # ══════════════════════════════════════════════════════════════

    def record_llm_spend(
        self, cost_usd: float, symbol: str = "",
        provider: str = "ollama", operation: str = "analysis"
    ) -> None:
        """Record an LLM API cost."""
        from datetime import datetime, timezone
        date_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        self.conn.execute(
            """INSERT INTO llm_spend (date, symbol, cost_usd, provider, operation)
               VALUES (?, ?, ?, ?, ?)""",
            (date_str, symbol, cost_usd, provider, operation),
        )
        self.conn.commit()

    def get_daily_llm_spend(self, date_str: str = None) -> float:
        """Get total LLM spend for a given date (default: today)."""
        if not date_str:
            from datetime import datetime, timezone
            date_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        cursor = self.conn.cursor()
        cursor.execute(
            "SELECT COALESCE(SUM(cost_usd), 0) as total FROM llm_spend WHERE date = ?",
            (date_str,),
        )
        return cursor.fetchone()["total"]

    # ══════════════════════════════════════════════════════════════
    # LONG-TERM THESES & DUAL-BOOK SUMMARIES
    # ══════════════════════════════════════════════════════════════

    def save_long_term_thesis(self, thesis: Dict[str, Any]) -> None:
        """Upsert a long-term stock screener score + deep LLM research thesis."""
        import json as _json
        self.conn.execute(
            """INSERT OR REPLACE INTO long_term_theses
               (symbol, market, growth_score, tech_score, fundamental_score,
                conviction, stance, horizon_months, ideal_buy_zone,
                invalidation_price, bull_case, bear_case,
                fundamentals_json, thesis_json, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                str(thesis["symbol"]).upper(),
                str(thesis.get("market", "USA")).upper(),
                float(thesis.get("growth_score", 0.0)),
                float(thesis.get("tech_score", 0.0)),
                float(thesis.get("fundamental_score", 0.0)),
                float(thesis.get("conviction", 0.0)),
                str(thesis.get("stance", "HOLD")).upper(),
                int(thesis.get("horizon_months", 12)),
                str(thesis.get("ideal_buy_zone", "")),
                float(thesis.get("invalidation_price", 0.0)),
                str(thesis.get("bull_case", "")),
                str(thesis.get("bear_case", "")),
                _json.dumps(thesis.get("fundamentals", {})),
                _json.dumps(thesis.get("thesis", {})),
                float(thesis.get("updated_at", time.time())),
            ),
        )
        self.conn.commit()

    def _hydrate_thesis_row(self, row: Any) -> Dict[str, Any]:
        import json as _json
        item = dict(row)
        for jcol, out_key in (("fundamentals_json", "fundamentals"), ("thesis_json", "thesis")):
            try:
                item[out_key] = _json.loads(item.get(jcol) or "{}")
            except Exception:
                item[out_key] = {}
        return item

    def get_long_term_theses(self, market: Optional[str] = None, limit: int = 30) -> List[Dict[str, Any]]:
        """List stored long-term screener + research theses ordered by growth/conviction."""
        cursor = self.conn.cursor()
        if market:
            cursor.execute(
                """SELECT * FROM long_term_theses
                   WHERE market = ?
                   ORDER BY MAX(conviction, growth_score) DESC, updated_at DESC
                   LIMIT ?""",
                (market.upper(), limit),
            )
        else:
            cursor.execute(
                """SELECT * FROM long_term_theses
                   ORDER BY MAX(conviction, growth_score) DESC, updated_at DESC
                   LIMIT ?""",
                (limit,),
            )
        return [self._hydrate_thesis_row(r) for r in cursor.fetchall()]

    def get_long_term_thesis(self, symbol: str) -> Optional[Dict[str, Any]]:
        """Fetch the latest stored long-term thesis for one symbol."""
        cursor = self.conn.cursor()
        cursor.execute("SELECT * FROM long_term_theses WHERE symbol = ?", (symbol.upper(),))
        row = cursor.fetchone()
        return self._hydrate_thesis_row(row) if row else None

    def get_book_positions(self, book_type: str) -> List[Dict[str, Any]]:
        """Get open positions filtered by portfolio book ('intraday' or 'long_term')."""
        cursor = self.conn.cursor()
        cursor.execute(
            "SELECT * FROM positions WHERE quantity > 0 AND COALESCE(book_type, 'intraday') = ? ORDER BY opened_at",
            (book_type,),
        )
        return [dict(row) for row in cursor.fetchall()]

    # ══════════════════════════════════════════════════════════════
    # FORECAST CALIBRATION & TRADE JOURNAL DIAGNOSTICS
    # ══════════════════════════════════════════════════════════════

    def record_forecast_observation(self, obs: Dict[str, Any]) -> None:
        """Persist a causal live forecast snapshot (idempotent per symbol, timeframe, bar_time)."""
        self.conn.execute(
            """INSERT OR IGNORE INTO forecast_calibration
               (symbol, timeframe, bar_time, predicted_action, lean_side,
                p_buy, p_hold, p_sell, confluence_score, vision_score,
                ta_score, ml_score, entry_price, stop_price, target_price, lookforward)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                str(obs["symbol"]).upper(),
                str(obs.get("timeframe", "15m")).lower(),
                int(obs["bar_time"]),
                str(obs.get("predicted_action", "HOLD")).upper(),
                str(obs.get("lean_side", "BUY")).upper(),
                float(obs.get("p_buy", 0.33)),
                float(obs.get("p_hold", 0.34)),
                float(obs.get("p_sell", 0.33)),
                float(obs.get("confluence_score", 0.5)),
                float(obs.get("vision_score", 0.5)),
                float(obs.get("ta_score", 0.5)),
                float(obs.get("ml_score", 0.5)),
                float(obs["entry_price"]),
                float(obs.get("stop_price", 0.0)),
                float(obs.get("target_price", 0.0)),
                int(obs.get("lookforward", 10)),
            ),
        )
        self.conn.commit()

    def get_pending_forecasts(self, symbol: str, timeframe: str, limit: int = 100) -> List[Dict[str, Any]]:
        """Fetch ungraded forecast observations ordered oldest-first."""
        cursor = self.conn.cursor()
        cursor.execute(
            """SELECT * FROM forecast_calibration
               WHERE symbol = ? AND timeframe = ? AND graded = 0
               ORDER BY bar_time ASC LIMIT ?""",
            (str(symbol).upper(), str(timeframe).lower(), limit),
        )
        return [dict(row) for row in cursor.fetchall()]

    def mark_forecast_graded(self, obs_id: int, outcome_win: int, outcome_source: str) -> None:
        """Record actual out-of-sample outcome (`1=win`, `0=loss`) for a past forecast."""
        self.conn.execute(
            """UPDATE forecast_calibration
               SET graded = 1, outcome_win = ?, outcome_source = ?, graded_at = ?
               WHERE id = ?""",
            (int(outcome_win), str(outcome_source), time.time(), int(obs_id)),
        )
        self.conn.commit()

    def get_graded_forecasts(
        self, symbol: Optional[str] = None, timeframe: Optional[str] = None, limit: int = 250
    ) -> List[Dict[str, Any]]:
        """Fetch recently graded forecasts for rolling Brier-score calculation."""
        query = "SELECT * FROM forecast_calibration WHERE graded = 1"
        params: List[Any] = []
        if symbol:
            query += " AND symbol = ?"
            params.append(str(symbol).upper())
        if timeframe:
            query += " AND timeframe = ?"
            params.append(str(timeframe).lower())
        query += " ORDER BY bar_time DESC LIMIT ?"
        params.append(limit)
        cursor = self.conn.cursor()
        cursor.execute(query, params)
        return [dict(row) for row in cursor.fetchall()]

    def count_forecasts(self, symbol: Optional[str] = None, timeframe: Optional[str] = None) -> Dict[str, int]:
        """Count total, graded, and pending forecast observations."""
        query = "SELECT COUNT(*) as total, COALESCE(SUM(graded), 0) as graded FROM forecast_calibration WHERE 1=1"
        params: List[Any] = []
        if symbol:
            query += " AND symbol = ?"
            params.append(str(symbol).upper())
        if timeframe:
            query += " AND timeframe = ?"
            params.append(str(timeframe).lower())
        row = self.conn.cursor().execute(query, params).fetchone()
        total = int(row["total"] or 0) if row else 0
        graded = int(row["graded"] or 0) if row else 0
        return {"total": total, "graded": graded, "pending": max(0, total - graded)}

    def get_trade_journal_summary(self, limit: int = 200) -> Dict[str, Any]:
        """Aggregate closed trades & lessons for Shadow-Strategy / Trade-Journal diagnostics."""
        trades = self.get_trade_history(limit=limit)
        if not trades:
            return {
                "total_trades": 0,
                "wins": 0,
                "losses": 0,
                "win_rate": 0.0,
                "net_pnl": 0.0,
                "best_strategy": None,
                "worst_strategy": None,
                "by_strategy": [],
                "by_symbol": [],
                "recent_trades": [],
            }

        strat_buckets: Dict[str, Dict[str, Any]] = {}
        sym_buckets: Dict[str, Dict[str, Any]] = {}
        wins = 0
        net_pnl = 0.0

        for t in trades:
            pnl = float(t.get("net_pnl") or 0.0)
            net_pnl += pnl
            is_win = pnl > 0
            if is_win:
                wins += 1
            strat = str(t.get("strategy_name") or "manual_or_unspecified")
            sym = str(t.get("symbol") or "UNKNOWN").upper()

            sb = strat_buckets.setdefault(strat, {"strategy": strat, "trades": 0, "wins": 0, "net_pnl": 0.0})
            sb["trades"] += 1
            sb["wins"] += 1 if is_win else 0
            sb["net_pnl"] += pnl

            yb = sym_buckets.setdefault(sym, {"symbol": sym, "trades": 0, "wins": 0, "net_pnl": 0.0})
            yb["trades"] += 1
            yb["wins"] += 1 if is_win else 0
            yb["net_pnl"] += pnl

        by_strategy = sorted(
            (
                {
                    **v,
                    "win_rate": round(v["wins"] / max(1, v["trades"]), 3),
                    "net_pnl": round(v["net_pnl"], 2),
                }
                for v in strat_buckets.values()
            ),
            key=lambda x: x["net_pnl"],
            reverse=True,
        )
        by_symbol = sorted(
            (
                {
                    **v,
                    "win_rate": round(v["wins"] / max(1, v["trades"]), 3),
                    "net_pnl": round(v["net_pnl"], 2),
                }
                for v in sym_buckets.values()
            ),
            key=lambda x: x["net_pnl"],
            reverse=True,
        )
        total = len(trades)
        return {
            "total_trades": total,
            "wins": wins,
            "losses": total - wins,
            "win_rate": round(wins / max(1, total), 3),
            "net_pnl": round(net_pnl, 2),
            "best_strategy": by_strategy[0] if by_strategy else None,
            "worst_strategy": by_strategy[-1] if by_strategy else None,
            "by_strategy": by_strategy[:6],
            "by_symbol": by_symbol[:6],
            "recent_trades": trades[:5],
        }
