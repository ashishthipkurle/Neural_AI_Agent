"""Unit tests for BrokerAdapter historical lookback and MarketDataFeed DB hydration."""

from unittest.mock import MagicMock
import pandas as pd

from agent.trading.broker_adapter import BrokerAdapter
from agent.trading.database import TradingDatabase
from agent.trading.market_data_feed import MarketDataFeed


def _make_candles(start_ts: int, count: int, step: int = 900, base_price: float = 100.0):
    candles = []
    for i in range(count):
        px = round(base_price + i * 0.2, 2)
        candles.append({
            "timestamp": float(start_ts + i * step),
            "open": px,
            "high": round(px + 0.5, 2),
            "low": round(px - 0.5, 2),
            "close": round(px + 0.1, 2),
            "volume": 1000.0 + i,
        })
    return candles


def _candles_to_alpaca_df(candles, descending: bool = False):
    rows = list(reversed(candles)) if descending else list(candles)
    idx = pd.to_datetime([c["timestamp"] for c in rows], unit="s", utc=True)
    return pd.DataFrame(
        [
            {
                "open": c["open"],
                "high": c["high"],
                "low": c["low"],
                "close": c["close"],
                "volume": c["volume"],
            }
            for c in rows
        ],
        index=idx,
    )


def test_broker_get_bars_passes_start_and_sorts_ascending():
    broker = BrokerAdapter()
    captured = {}

    class _Resp:
        def __init__(self, df):
            self.df = df

    candles = _make_candles(1796000000, 60)

    def fake_get_bars(symbol, timeframe, **kwargs):
        captured["symbol"] = symbol
        captured["timeframe"] = timeframe
        captured["kwargs"] = kwargs
        return _Resp(_candles_to_alpaca_df(candles, descending=True))

    broker.api = MagicMock()
    broker.api.get_bars = fake_get_bars
    broker._connected = True

    result = broker.get_bars("AAPL", "15Min", limit=50)
    assert len(result) == 50
    assert captured["symbol"] == "AAPL"
    assert "start" in captured["kwargs"] and captured["kwargs"]["start"].endswith("Z")
    # Returned bars must be sorted oldest -> newest and cover the tail
    assert result[0]["timestamp"] < result[-1]["timestamp"]
    assert result[-1]["timestamp"] == candles[-1]["timestamp"]


def test_market_data_feed_hydrates_db_before_returning_partial_live_bars(tmp_path):
    db = TradingDatabase(db_path=str(tmp_path / "trading_test.db"))
    inst_id = db.get_or_create_instrument("AAPL")
    hist = _make_candles(1796000000, 120)
    db.save_candles(inst_id, "15m", hist)

    broker = MagicMock()
    broker.is_connected = True
    # Live broker returns only 17 today/pre-market bars + updates the final candle close
    live_tail = _make_candles(1796000000 + 119 * 900, 17, base_price=150.0)
    live_tail[0]["close"] = 999.99  # Updated close for existing timestamp
    broker.get_bars.return_value = live_tail

    feed = MarketDataFeed(broker_adapter=broker, database=db)
    bars = feed.get_latest_bars("AAPL", "15m", limit=200)

    # Must merge 120 DB candles + 16 new live candles = 136 (not truncated to 17!)
    assert len(bars) == 136
    assert bars[0]["timestamp"] == hist[0]["timestamp"]
    assert bars[-1]["timestamp"] == live_tail[-1]["timestamp"]
    # Overlapping timestamp must take the newer live close value
    overlap_ts = live_tail[0]["timestamp"]
    matched = [b for b in bars if b["timestamp"] == overlap_ts]
    assert len(matched) == 1
    assert matched[0]["close"] == 999.99


def test_backfill_supplements_sparse_broker_bars_with_yfinance(tmp_path):
    db = TradingDatabase(db_path=str(tmp_path / "trading_backfill.db"))
    broker = MagicMock()
    broker.is_connected = True
    # Simulate Alpaca returning only 17 intraday bars despite 30-day backfill
    live_17 = _make_candles(1796900000, 17, base_price=340.0)
    broker.get_bars.return_value = live_17

    feed = MarketDataFeed(broker_adapter=broker, database=db)
    yf_hist = _make_candles(1796000000, 80, base_price=335.0)
    feed._fetch_yfinance_historical = MagicMock(return_value=yf_hist)

    count = feed.backfill_historical("AAPL", "15m", days=30)
    assert count >= 80
    bars = feed.get_latest_bars("AAPL", "15m", limit=200)
    assert len(bars) >= 80
