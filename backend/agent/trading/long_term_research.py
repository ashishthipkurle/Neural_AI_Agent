"""
Long-Term Multi-Stock Screener & Big-LLM Equity Research Engine (1d/1w Horizon).

Two-stage institutional funnel:
    Stage 1 (Fast Quantitative + Fundamental Screener):
        Scans a broad USA / IND stock universe using daily OHLCV trend/momentum
        (ScreenerEngine + 50/200-DMA) and fundamental growth/quality metrics
        (revenue growth, EPS growth, ROE, margins, leverage, valuation).
    Stage 2 (Big-LLM Deep Equity Research Analyst):
        Runs on ONLY the top shortlisted finalists (or on demand for any stock),
        combining fundamentals, recent headlines, and Rekha-Scan daily S/R levels
        to synthesize a structured Bull/Bear Investment Thesis, Conviction (0-100),
        Stance (ACCUMULATE/HOLD/AVOID), Buy Zone, and Invalidation Price.

Gracefully degrades to deterministic quantitative scoring & thesis synthesis when
offline or when no LLM provider is configured.
"""

from __future__ import annotations

import json
import logging
import re
import time
import uuid
from typing import Any, Dict, List, Optional

from agent.trading.indicators_engine import IndicatorsEngine
from agent.trading.screener_engine import ScreenerEngine

logger = logging.getLogger("LongTermResearch")

USA_MARKET_UNIVERSE: List[str] = [
    "AAPL", "MSFT", "NVDA", "GOOGL", "AMZN", "META", "AVGO", "LLY",
    "JPM", "V", "MA", "UNH", "COST", "HD", "NFLX", "AMD",
    "CRM", "ORCL", "ADBE", "QCOM", "PEP", "XOM", "CAT", "GS", "SPY",
]

IND_MARKET_UNIVERSE: List[str] = [
    "RELIANCE", "TCS", "HDFCBANK", "INFY", "ICICIBANK", "SBIN",
    "BHARTIARTL", "ITC", "LT", "AXISBANK", "KOTAKBANK", "HINDUNILVR",
    "BAJFINANCE", "MARUTI", "TITAN", "SUNPHARMA", "HCLTECH",
    "TATASTEEL", "NTPC", "NIFTY 50",
]


def _clamp(v: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return max(lo, min(hi, float(v)))


def _score_fundamentals(info: Dict[str, Any]) -> Dict[str, Any]:
    """Compute a 0-100 fundamental quality & growth score from yfinance ticker.info dict."""
    if not info:
        return {"available": False, "score": 50.0, "metrics": {}}

    rev_g = info.get("revenueGrowth")
    eps_g = info.get("earningsGrowth")
    roe = info.get("returnOnEquity")
    op_margin = info.get("operatingMargins")
    dte = info.get("debtToEquity")
    fwd_pe = info.get("forwardPE")
    mcap = info.get("marketCap")
    sector = info.get("sector") or ""
    long_name = info.get("longName") or info.get("shortName") or ""

    has_any = any(x is not None for x in (rev_g, eps_g, roe, op_margin))
    if not has_any:
        return {
            "available": False,
            "score": 50.0,
            "metrics": {"sector": sector, "name": long_name, "marketCap": mcap},
        }

    # Normalize each factor onto 0..100
    rev_score = _clamp(50.0 + float(rev_g) * 160.0) if isinstance(rev_g, (int, float)) else 50.0
    eps_score = _clamp(50.0 + float(eps_g) * 120.0) if isinstance(eps_g, (int, float)) else 50.0
    roe_score = _clamp(float(roe) * 260.0) if isinstance(roe, (int, float)) else 50.0
    margin_score = _clamp(20.0 + float(op_margin) * 200.0) if isinstance(op_margin, (int, float)) else 50.0

    # Leverage & valuation sanity
    health_score = 70.0
    if isinstance(dte, (int, float)):
        if dte > 200:
            health_score -= 25.0
        elif dte > 100:
            health_score -= 10.0
        elif dte < 60:
            health_score += 12.0
    if isinstance(fwd_pe, (int, float)) and fwd_pe > 0:
        if fwd_pe > 75:
            health_score -= 15.0
        elif fwd_pe <= 30:
            health_score += 12.0
    health_score = _clamp(health_score)

    composite = round(
        rev_score * 0.30
        + eps_score * 0.25
        + roe_score * 0.20
        + margin_score * 0.15
        + health_score * 0.10,
        1,
    )

    metrics = {
        "name": long_name,
        "sector": sector,
        "marketCap": mcap,
        "revenueGrowthPct": round(float(rev_g) * 100.0, 2) if isinstance(rev_g, (int, float)) else None,
        "earningsGrowthPct": round(float(eps_g) * 100.0, 2) if isinstance(eps_g, (int, float)) else None,
        "roePct": round(float(roe) * 100.0, 2) if isinstance(roe, (int, float)) else None,
        "operatingMarginPct": round(float(op_margin) * 100.0, 2) if isinstance(op_margin, (int, float)) else None,
        "debtToEquity": round(float(dte), 1) if isinstance(dte, (int, float)) else None,
        "forwardPE": round(float(fwd_pe), 2) if isinstance(fwd_pe, (int, float)) else None,
    }
    return {"available": True, "score": composite, "metrics": metrics}


def _score_daily_technicals(ohlcv: Dict[str, List[float]], screener: ScreenerEngine) -> Dict[str, Any]:
    """Evaluate long-term daily trend (50/200-DMA), multi-month return, RSI health, and 52w proximity."""
    closes = ohlcv.get("closes") or []
    highs = ohlcv.get("highs") or []
    lows = ohlcv.get("lows") or []
    volumes = ohlcv.get("volumes") or []
    if len(closes) < 50:
        return {"available": False, "score": 0.0, "metrics": {}}

    last = float(closes[-1])
    sma50 = IndicatorsEngine.calculate_sma(closes, 50)
    sma200 = IndicatorsEngine.calculate_sma(closes, min(200, len(closes)))
    rsi = IndicatorsEngine.calculate_rsi(closes, 14)
    atr = IndicatorsEngine.calculate_atr(highs, lows, closes, 14) or (last * 0.02)

    screener_res = screener.score_asset(closes, highs, lows, volumes)
    base_tech = float(screener_res.get("total_score", 0.5)) * 100.0

    # Long-term structure bonuses/penalties
    trend_pts = 50.0
    above_200 = sma200 > 0 and last > sma200
    above_50 = sma50 > 0 and last > sma50
    if above_200 and above_50 and sma50 >= sma200:
        trend_pts = 85.0
    elif above_200:
        trend_pts = 68.0
    elif not above_50 and not above_200:
        trend_pts = 25.0

    ret_3m = ((last - closes[-min(63, len(closes))]) / max(closes[-min(63, len(closes))], 1e-6)) * 100.0
    high_52w = max(highs[-min(252, len(highs)):])
    drawdown_from_high = ((high_52w - last) / max(high_52w, 1e-6)) * 100.0

    # Sweet spot: constructive pullbacks (-3% to -14% off highs) without collapsing
    pullback_pts = 75.0 if 2.0 <= drawdown_from_high <= 15.0 else (55.0 if drawdown_from_high < 2.0 else 40.0)
    rsi_pts = 80.0 if 42.0 <= rsi <= 66.0 else (50.0 if rsi < 42.0 else 45.0)

    tech_score = round(_clamp(trend_pts * 0.40 + base_tech * 0.25 + pullback_pts * 0.20 + rsi_pts * 0.15), 1)
    return {
        "available": True,
        "score": tech_score,
        "metrics": {
            "last_close": round(last, 2),
            "sma50": round(sma50, 2),
            "sma200": round(sma200, 2),
            "above_200dma": above_200,
            "above_50dma": above_50,
            "rsi14": round(rsi, 1),
            "atr14": round(atr, 2),
            "return3mPct": round(ret_3m, 2),
            "off52wHighPct": round(drawdown_from_high, 2),
            "screener_score": round(float(screener_res.get("total_score", 0.0)), 3),
        },
    }


def _extract_json_block(raw: str) -> Optional[Dict[str, Any]]:
    if not raw:
        return None
    cleaned = raw.strip()
    m = re.search(r"\{.*\}", cleaned, flags=re.S)
    if not m:
        return None
    try:
        parsed = json.loads(m.group(0))
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


class LongTermResearchEngine:
    """Orchestrates Stage 1 market screening + Stage 2 Big-LLM deep equity research."""

    def __init__(self, data_feed=None, database=None, earnings_guard=None) -> None:
        self.logger = logging.getLogger("LongTermResearch")
        self.data_feed = data_feed
        self.database = database
        self.earnings_guard = earnings_guard
        self.screener = ScreenerEngine()
        self._info_cache: Dict[str, Dict[str, Any]] = {}
        self._news_cache: Dict[str, Dict[str, Any]] = {}

    def get_universe(self, market: str = "USA") -> List[str]:
        return list(IND_MARKET_UNIVERSE if str(market).upper() == "IND" else USA_MARKET_UNIVERSE)

    def _fetch_fundamentals_and_news(self, symbol: str) -> tuple[Dict[str, Any], List[str]]:
        cached = self._info_cache.get(symbol)
        info: Dict[str, Any] = {}
        headlines: List[str] = []

        if cached and (time.time() - cached.get("ts", 0.0)) < 43200.0:
            info = cached.get("info") or {}
        else:
            try:
                import yfinance as yf
                yf_sym = self.data_feed._resolve_yf_symbol(symbol) if self.data_feed else symbol
                ticker = yf.Ticker(yf_sym)
                info = dict(getattr(ticker, "info", {}) or {})
                self._info_cache[symbol] = {"info": info, "ts": time.time()}
                raw_news = list(getattr(ticker, "news", []) or [])
                parsed_news = []
                for item in raw_news[:5]:
                    title = item.get("title") or (item.get("content") or {}).get("title") or ""
                    if title:
                        parsed_news.append(str(title).strip())
                self._news_cache[symbol] = {"headlines": parsed_news, "ts": time.time()}
            except Exception as exc:
                self.logger.debug(f"Fundamental/news fetch skipped for {symbol}: {exc}")

        if symbol in self._news_cache:
            headlines = list(self._news_cache[symbol].get("headlines") or [])
        return info, headlines

    def _get_daily_ohlcv(self, symbol: str) -> Dict[str, List[float]]:
        if not self.data_feed:
            return {"opens": [], "highs": [], "lows": [], "closes": [], "volumes": []}
        ohlcv = self.data_feed.get_ohlcv_arrays(symbol, "1d", limit=260)
        closes = ohlcv.get("closes") if isinstance(ohlcv, dict) else None
        if not isinstance(closes, list) or len(closes) < 50:
            bars = self.data_feed.get_latest_bars(symbol, "1d", limit=260)
            if isinstance(bars, list) and len(bars) >= 50:
                return {
                    "opens": [float(b["open"]) for b in bars],
                    "highs": [float(b["high"]) for b in bars],
                    "lows": [float(b["low"]) for b in bars],
                    "closes": [float(b["close"]) for b in bars],
                    "volumes": [float(b.get("volume", 0.0)) for b in bars],
                }
        if not isinstance(closes, list) or len(closes) < 60:
            try:
                self.data_feed.backfill_historical(symbol, "1d", days=365)
                ohlcv = self.data_feed.get_ohlcv_arrays(symbol, "1d", limit=260)
            except Exception as exc:
                self.logger.debug(f"1d backfill skipped for {symbol}: {exc}")
        return ohlcv if isinstance(ohlcv, dict) else {"opens": [], "highs": [], "lows": [], "closes": [], "volumes": []}

    def scan_market(
        self,
        market: str = "USA",
        symbols: Optional[List[str]] = None,
        top_n: int = 12,
    ) -> List[Dict[str, Any]]:
        """
        Stage 1: Screen the broad universe using daily trend + fundamental quality/growth.
        Returns ranked candidates ordered by `growth_score` descending.
        """
        mkt = str(market or "USA").upper()
        universe = symbols or self.get_universe(mkt)
        results: List[Dict[str, Any]] = []

        for sym in universe:
            try:
                ohlcv = self._get_daily_ohlcv(sym)
                tech = _score_daily_technicals(ohlcv, self.screener)
                if not tech["available"]:
                    continue

                info, headlines = self._fetch_fundamentals_and_news(sym)
                fund = _score_fundamentals(info)

                tech_score = float(tech["score"])
                fund_score = float(fund["score"])
                growth_score = round(
                    (fund_score * 0.55 + tech_score * 0.45) if fund["available"] else tech_score,
                    1,
                )

                existing = self.database.get_long_term_thesis(sym) if self.database else None
                stance = existing.get("stance", "HOLD") if existing else ("ACCUMULATE" if growth_score >= 72.0 else "HOLD")
                conviction = float(existing.get("conviction") or 0.0) if existing and existing.get("conviction") else growth_score

                merged_fundamentals = {
                    **fund.get("metrics", {}),
                    **tech.get("metrics", {}),
                    "headlines": headlines[:3],
                }
                row = {
                    "symbol": sym.upper(),
                    "market": mkt,
                    "growth_score": growth_score,
                    "tech_score": tech_score,
                    "fundamental_score": fund_score,
                    "conviction": round(conviction, 1),
                    "stance": stance,
                    "horizon_months": int(existing.get("horizon_months", 12)) if existing else 12,
                    "ideal_buy_zone": (existing or {}).get("ideal_buy_zone") or f"Near 50-DMA {tech['metrics'].get('sma50', 0):.2f}",
                    "invalidation_price": float((existing or {}).get("invalidation_price") or round(tech["metrics"].get("sma200", 0.0) * 0.96, 2)),
                    "bull_case": (existing or {}).get("bull_case") or "",
                    "bear_case": (existing or {}).get("bear_case") or "",
                    "fundamentals": merged_fundamentals,
                    "thesis": (existing or {}).get("thesis") or {},
                    "updated_at": time.time(),
                }
                if self.database:
                    self.database.save_long_term_thesis(row)
                results.append(row)
            except Exception as exc:
                self.logger.debug(f"Screener failed on {sym}: {exc}")

        results.sort(key=lambda r: (r["growth_score"], r["conviction"]), reverse=True)
        return results[:max(1, top_n)]

    def research_symbol(self, symbol: str, market: str = "USA") -> Dict[str, Any]:
        """
        Stage 2: Deep equity research analyst on a single stock combining fundamentals,
        headlines, Rekha-Scan daily S/R levels, and configured Big LLM reasoning.
        """
        sym = symbol.upper()
        mkt = str(market or ("IND" if sym.endswith((".NS", ".BO")) or sym == "NIFTY 50" else "USA")).upper()

        ohlcv = self._get_daily_ohlcv(sym)
        tech = _score_daily_technicals(ohlcv, self.screener)
        info, headlines = self._fetch_fundamentals_and_news(sym)
        fund = _score_fundamentals(info)

        tech_score = float(tech["score"]) if tech["available"] else 50.0
        fund_score = float(fund["score"]) if fund["available"] else 50.0
        growth_score = round((fund_score * 0.55 + tech_score * 0.45) if fund["available"] else tech_score, 1)

        # Daily Drishti-Net + Rekha-Scan structural check
        rekha_sups: List[float] = []
        rekha_ress: List[float] = []
        cv_summary = ""
        if len(ohlcv.get("closes", [])) >= 30:
            try:
                from agent.trading.chart_vision_bridge import evaluate_ohlcv_chart_vision
                cv = evaluate_ohlcv_chart_vision(ohlcv, symbol=sym, timeframe="1d")
                if cv and cv.get("available"):
                    rekha_sups = list(cv.get("support_prices") or [])
                    rekha_ress = list(cv.get("resistance_prices") or [])
                    cv_summary = str(cv.get("summary") or "")
            except Exception as cv_err:
                self.logger.debug(f"1d Chart Vision skipped for {sym}: {cv_err}")

        last_px = float(tech.get("metrics", {}).get("last_close") or (ohlcv["closes"][-1] if ohlcv.get("closes") else 0.0))
        sma50 = float(tech.get("metrics", {}).get("sma50") or 0.0)
        sma200 = float(tech.get("metrics", {}).get("sma200") or 0.0)
        buy_anchor = max([s for s in rekha_sups if s <= last_px] + ([sma50] if 0 < sma50 <= last_px else []), default=round(last_px * 0.95, 2))
        default_invalidation = round(min([s for s in ([sma200 * 0.95] + rekha_sups) if s > 0], default=last_px * 0.85), 2)

        # Default deterministic thesis (enhanced below when Big LLM responds)
        llm_used = False
        stance = "ACCUMULATE" if growth_score >= 70.0 and tech.get("metrics", {}).get("above_200dma", False) else ("AVOID" if growth_score < 42.0 else "HOLD")
        conviction = round(growth_score, 1)
        horizon_months = 12
        bull_case = (
            f"Growth Score {growth_score}/100 (Fundamentals {fund_score}, Technicals {tech_score}). "
            f"Price {last_px:.2f} vs 50-DMA {sma50:.2f} & 200-DMA {sma200:.2f}."
        )
        bear_case = (
            f"Monitor valuation/macro volatility; setup invalidated below {default_invalidation:.2f}."
        )
        catalysts = headlines[:3]
        risks = ["Macro rate/sector rotation risk", "Earnings execution risk"]
        ideal_buy_zone = f"{buy_anchor:.2f} – {last_px:.2f}" if last_px > 0 else ""
        invalidation_price = default_invalidation

        llm_parsed = self._query_big_llm_thesis(sym, mkt, fund, tech, headlines, cv_summary, buy_anchor, default_invalidation)
        if llm_parsed:
            llm_used = True
            stance_cand = str(llm_parsed.get("stance") or stance).upper()
            if stance_cand in ("ACCUMULATE", "HOLD", "AVOID"):
                stance = stance_cand
            if isinstance(llm_parsed.get("conviction"), (int, float)):
                conviction = round(_clamp(float(llm_parsed["conviction"]), 0.0, 100.0), 1)
            if isinstance(llm_parsed.get("horizon_months"), (int, float)):
                horizon_months = max(1, min(60, int(llm_parsed["horizon_months"])))
            bull_case = str(llm_parsed.get("bull_case") or bull_case)
            bear_case = str(llm_parsed.get("bear_case") or bear_case)
            if isinstance(llm_parsed.get("catalysts"), list):
                catalysts = [str(x) for x in llm_parsed["catalysts"][:4]]
            if isinstance(llm_parsed.get("risks"), list):
                risks = [str(x) for x in llm_parsed["risks"][:4]]
            if llm_parsed.get("ideal_buy_zone"):
                ideal_buy_zone = str(llm_parsed["ideal_buy_zone"])
            if isinstance(llm_parsed.get("invalidation_price"), (int, float)) and llm_parsed["invalidation_price"] > 0:
                invalidation_price = round(float(llm_parsed["invalidation_price"]), 2)

        record = {
            "symbol": sym,
            "market": mkt,
            "growth_score": growth_score,
            "tech_score": tech_score,
            "fundamental_score": fund_score,
            "conviction": conviction,
            "stance": stance,
            "horizon_months": horizon_months,
            "ideal_buy_zone": ideal_buy_zone,
            "invalidation_price": invalidation_price,
            "bull_case": bull_case,
            "bear_case": bear_case,
            "fundamentals": {
                **fund.get("metrics", {}),
                **tech.get("metrics", {}),
                "rekha_supports": rekha_sups[:2],
                "rekha_resistances": rekha_ress[:2],
                "headlines": headlines[:4],
            },
            "thesis": {
                "llm_backed": llm_used,
                "catalysts": catalysts,
                "risks": risks,
                "vision_summary": cv_summary,
            },
            "updated_at": time.time(),
        }
        if self.database:
            self.database.save_long_term_thesis(record)
        return record

    def _query_big_llm_thesis(
        self,
        symbol: str,
        market: str,
        fund: Dict[str, Any],
        tech: Dict[str, Any],
        headlines: List[str],
        vision_summary: str,
        buy_anchor: float,
        default_invalidation: float,
    ) -> Optional[Dict[str, Any]]:
        try:
            from agent.core.llm_provider import invoke_llm_chat
            from agent.core.llm_settings_store import get_runtime_llm_config

            cfg = get_runtime_llm_config()
            prompt = (
                f"You are Kubera, an institutional long-term equity research analyst ({market}).\n"
                f"Analyze {symbol} using ONLY the verified metrics below and return pure JSON:\n"
                f"Fundamentals: {json.dumps(fund.get('metrics', {}))}\n"
                f"Technical 1d Snapshot: {json.dumps(tech.get('metrics', {}))}\n"
                f"Chart Vision (Drishti-Net + Rekha-Scan): {vision_summary or 'N/A'}\n"
                f"Recent Headlines: {json.dumps(headlines[:4])}\n"
                f"Suggested Support Anchor: {buy_anchor}, Baseline Invalidation: {default_invalidation}\n\n"
                f"Respond with STRICT JSON keys ONLY:\n"
                f'{{"stance": "ACCUMULATE|HOLD|AVOID", "conviction": 0-100, '
                f'"horizon_months": 6-36, "bull_case": "2 concise sentences", '
                f'"bear_case": "2 concise sentences", "catalysts": ["..."], '
                f'"risks": ["..."], "ideal_buy_zone": "...", "invalidation_price": number}}'
            )
            res = invoke_llm_chat(
                cfg,
                user_input=prompt,
                role="trading",
                temperature=0.2,
                max_tokens=550,
                timeout=22,
            )
            raw_txt = (res or {}).get("text") if isinstance(res, dict) else None
            if not raw_txt and isinstance(res, dict):
                raw_txt = res.get("response")
            return _extract_json_block(str(raw_txt or ""))
        except Exception as exc:
            self.logger.debug(f"Big-LLM research call skipped for {symbol}: {exc}")
            return None

    def research_top_candidates(self, market: str = "USA", top_k: int = 5, run_scan: bool = True) -> List[Dict[str, Any]]:
        """Run Stage 1 market scan (if requested) then Stage 2 deep research on the top K finalists."""
        if run_scan:
            candidates = self.scan_market(market=market, top_n=max(top_k, 10))
        else:
            candidates = self.database.get_long_term_theses(market=market, limit=top_k) if self.database else []
        deep_results = []
        for item in candidates[:top_k]:
            deep_results.append(self.research_symbol(item["symbol"], market=market))
        return deep_results

    def generate_long_term_signals(
        self,
        market: str = "USA",
        min_conviction: float = 72.0,
        min_growth_score: float = 65.0,
    ) -> List[Dict[str, Any]]:
        """Build 1d accumulation signals for top ACCUMULATE theses currently in healthy daily pullbacks."""
        if not self.database:
            return []
        theses = self.database.get_long_term_theses(market=market, limit=15)
        open_syms = {p["symbol"] for p in (self.database.get_positions() or [])}
        signals: List[Dict[str, Any]] = []

        for th in theses:
            sym = th["symbol"]
            if sym in open_syms:
                continue
            if th.get("stance") != "ACCUMULATE":
                continue
            if float(th.get("conviction") or 0) < min_conviction or float(th.get("growth_score") or 0) < min_growth_score:
                continue
            if self.earnings_guard:
                try:
                    eg = self.earnings_guard.check(sym)
                    if not eg.get("safe", True):
                        continue
                except Exception:
                    pass

            ohlcv = self._get_daily_ohlcv(sym)
            closes = ohlcv.get("closes") or []
            highs = ohlcv.get("highs") or []
            lows = ohlcv.get("lows") or []
            if len(closes) < 50:
                continue

            entry = float(closes[-1])
            sma200 = IndicatorsEngine.calculate_sma(closes, min(200, len(closes)))
            rsi = IndicatorsEngine.calculate_rsi(closes, 14)
            atr = IndicatorsEngine.calculate_atr(highs, lows, closes, 14) or (entry * 0.025)

            # Avoid chasing stretched peaks; accumulate in constructive trend
            if entry < sma200 * 0.98 or rsi > 74.0:
                continue

            stop_px = round(min(float(th.get("invalidation_price") or (entry - 2.5 * atr)), entry - 2.2 * atr), 4)
            if stop_px >= entry:
                stop_px = round(entry - 2.5 * atr, 4)
            risk = max(entry - stop_px, atr)
            target_px = round(entry + 2.6 * risk, 4)

            signals.append({
                "signal_id": str(uuid.uuid4()),
                "symbol": sym,
                "asset": sym,
                "direction": "LONG",
                "strategy_name": "long_term_growth_thesis",
                "strategy": "long_term_growth_thesis",
                "book_type": "long_term",
                "timeframe": "1d",
                "regime": "TRENDING_UP",
                "entry_price": round(entry, 4),
                "stop_price": stop_px,
                "target_price": target_px,
                "confidence": round(min(0.95, max(0.65, float(th["conviction"]) / 100.0)), 4),
                "ta_conviction": round(float(th["conviction"]) / 100.0, 3),
                "thesis_summary": th.get("bull_case", ""),
                "indicators": {"atr": round(atr, 4), "rsi": round(rsi, 1), "sma200": round(sma200, 2)},
            })

        return signals
