"""
TradingAgents Adapter — Bridge between local `backend/libs/TradingAgents` (v0.7.0)
multi-agent LangGraph research framework and Kubera's execution/UI engine.

Key behaviors:
    - Auto-adds `backend/libs/TradingAgents` to `sys.path` if not site-installed.
    - Dynamically translates Sutra's configured `trading` / `general` LLM provider
      (Ollama, OpenAI, Anthropic, Gemini, DeepSeek, OpenRouter, Groq, custom URL)
      into `TradingAgentsGraph` config + env keys.
    - Unpacks `TradingAgents v0.7.0`'s `(final_state, rating)` tuple and 5-tier
      ratings (`Buy`, `Overweight`, `Hold`, `Underweight`, `Sell`, `REVIEW`).
    - Caches results in memory (1h TTL) + SQLite (`ta_analysis_cache`), degrading
      cleanly to neutral (0.5) when dependencies or LLM endpoints are offline.
"""

from __future__ import annotations

import logging
import os
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Optional, Tuple


_LOCAL_TA_DIR = Path(__file__).resolve().parents[2] / "libs" / "TradingAgents"

# Maps Sutra `llm_settings_store` drivers to TradingAgents v0.7.0 provider IDs
_DRIVER_TO_TA_PROVIDER: Dict[str, str] = {
    "ollama": "ollama",
    "openai": "openai",
    "anthropic": "anthropic",
    "gemini": "google",
    "google": "google",
    "openrouter": "openrouter",
    "deepseek": "deepseek",
    "groq": "groq",
    "openai_compatible": "openai_compatible",
    "lm_studio": "openai_compatible",
    "llamacpp": "openai_compatible",
    "huggingface_api": "openai_compatible",
}

_TA_PROVIDER_KEY_ENV: Dict[str, str] = {
    "openai": "OPENAI_API_KEY",
    "anthropic": "ANTHROPIC_API_KEY",
    "google": "GOOGLE_API_KEY",
    "openrouter": "OPENROUTER_API_KEY",
    "deepseek": "DEEPSEEK_API_KEY",
    "groq": "GROQ_API_KEY",
    "openai_compatible": "OPENAI_COMPATIBLE_API_KEY",
}


def _ensure_local_ta_on_path() -> None:
    if _LOCAL_TA_DIR.exists():
        path_str = str(_LOCAL_TA_DIR)
        if path_str not in sys.path:
            sys.path.insert(0, path_str)


def _normalize_ta_symbol(symbol: str) -> str:
    """Translate broker/display tickers into yfinance/TradingAgents-compatible symbols."""
    sym = str(symbol or "").strip().upper()
    if sym in ("NIFTY 50", "NIFTY50"):
        return "^NSEI"
    if sym in ("BANKNIFTY", "NIFTY BANK"):
        return "^NSEBANK"
    if "/" in sym and sym.endswith("/USDT"):
        return f"{sym.split('/', 1)[0]}-USD"
    return sym


def _ensure_openai_v1_url(url: str) -> str:
    clean = str(url or "").strip().rstrip("/")
    if not clean:
        return "http://127.0.0.1:11434/v1"
    if clean.endswith("/v1") or clean.endswith("/openai/v1") or clean.endswith("/compatible-mode/v1"):
        return clean
    return f"{clean}/v1"


class TradingAgentsAdapter:
    """Wraps `TradingAgentsGraph` (v0.7.0) to produce symbol conviction & bull/bear debate reports."""

    CONVICTION_MAP: Dict[str, float] = {
        "strong buy": 0.90,
        "buy": 0.80,
        "overweight": 0.68,
        "hold": 0.50,
        "review": 0.50,
        "underweight": 0.32,
        "sell": 0.20,
        "strong sell": 0.10,
    }

    def __init__(self, config: Optional[Dict[str, Any]] = None, database=None, llm_budget=None) -> None:
        self.logger = logging.getLogger("TradingAgentsAdapter")
        self.database = database
        self.llm_budget = llm_budget
        self._overrides = dict(config or {})
        self._lock = threading.Lock()

        self.ta_config: Dict[str, Any] = {
            "selected_analysts": ("market", "social", "news", "fundamentals"),
            "max_debate_rounds": int(self._overrides.get("ta_max_debate_rounds", 1)),
            "max_risk_discuss_rounds": int(self._overrides.get("ta_max_risk_rounds", 1)),
            "max_tool_rounds": int(self._overrides.get("ta_max_tool_rounds", 3)),
            "max_recur_limit": int(self._overrides.get("ta_max_recur_limit", 18)),
        }

        self._cache: Dict[str, Dict[str, Any]] = {}
        self._cache_ttl = int(self._overrides.get("ta_cache_ttl", 3600))

        self._ta_available = False
        self._ta_graph_class = None
        self._default_ta_config: Optional[Dict[str, Any]] = None

        _ensure_local_ta_on_path()
        try:
            from tradingagents.default_config import DEFAULT_CONFIG
            from tradingagents.graph.trading_graph import TradingAgentsGraph

            self._ta_graph_class = TradingAgentsGraph
            self._default_ta_config = dict(DEFAULT_CONFIG)
            self._ta_available = True
            self.logger.info("TradingAgents v0.7.0 framework loaded successfully")
        except Exception as exc:
            self.logger.warning(f"TradingAgents unavailable — adapter returning neutral conviction ({exc})")

    @property
    def is_available(self) -> bool:
        return self._ta_available

    def _build_runtime_graph_config(
        self,
        model_override: Optional[str] = None,
        provider_override: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Translate Sutra active LLM settings cleanly into TradingAgents v0.7.0 config."""
        cfg = dict(self._default_ta_config or {})

        # Isolate TradingAgents logs, cache & memory inside writable runtime folder
        try:
            from agent.core.data_paths import get_runtime_data_root
            ta_root = get_runtime_data_root() / "trading_agents"
        except Exception:
            ta_root = Path("agent_data") / "trading_agents"
        ta_root.mkdir(parents=True, exist_ok=True)
        cfg["results_dir"] = str(ta_root / "logs")
        cfg["data_cache_dir"] = str(ta_root / "cache")
        cfg["memory_log_path"] = str(ta_root / "memory" / "trading_memory.md")
        cfg["checkpoint_enabled"] = False
        cfg["max_debate_rounds"] = self.ta_config["max_debate_rounds"]
        cfg["max_risk_discuss_rounds"] = self.ta_config["max_risk_discuss_rounds"]
        cfg["max_tool_rounds"] = self.ta_config["max_tool_rounds"]
        cfg["max_recur_limit"] = self.ta_config["max_recur_limit"]

        clean_model_override = str(model_override or "").strip()
        if clean_model_override.lower() in ("auto", "inherit"):
            clean_model_override = ""
        clean_prov_override = str(provider_override or "").strip()
        if clean_prov_override.lower() in ("auto", "inherit"):
            clean_prov_override = ""

        provider_id = str(self._overrides.get("ta_provider") or "").strip().lower()
        deep_model = str(self._overrides.get("ta_deep_model") or "").strip()
        quick_model = str(self._overrides.get("ta_quick_model") or "").strip()
        backend_url: Optional[str] = None
        api_key: str = ""
        driver = provider_id or "ollama"

        # Prefer active user LLM configuration (or explicit model/provider override)
        try:
            from agent.core.llm_settings_store import get_runtime_llm_config
            from agent.core.llm_provider import resolve_provider_connection

            rt = get_runtime_llm_config() or {}
            if clean_model_override or clean_prov_override:
                conn = resolve_provider_connection(
                    rt,
                    model_name=clean_model_override or None,
                    role="trading",
                    provider_override=clean_prov_override or None,
                )
                driver = str(conn.get("driver") or "ollama").strip().lower()
                ta_provider = _DRIVER_TO_TA_PROVIDER.get(driver, "openai_compatible")
                provider_id = ta_provider
                deep_model = str(conn.get("model_name") or clean_model_override).strip()
                quick_model = deep_model
                api_key = str(conn.get("api_key") or "").strip()
                raw_url = str(conn.get("base_url") or "").strip()
                if raw_url and ta_provider in ("ollama", "openai_compatible"):
                    backend_url = _ensure_openai_v1_url(raw_url)
            else:
                llm_cfg = rt.get("llm") or {}
                roles = llm_cfg.get("roles") or {}
                providers = {p.get("id"): p for p in (llm_cfg.get("providers") or []) if isinstance(p, dict) and p.get("id")}

                role_cfg = roles.get("trading") or roles.get("general") or {}
                chosen_pid = str(role_cfg.get("providerId") or llm_cfg.get("provider_id") or "ollama").strip()
                if chosen_pid.lower() in ("auto", "inherit"):
                    chosen_pid = str((roles.get("general") or {}).get("providerId") or llm_cfg.get("provider_id") or "ollama").strip()
                p_entry = providers.get(chosen_pid) or {}
                if not provider_id:
                    driver = str(p_entry.get("driver") or llm_cfg.get("provider") or "ollama").strip().lower()
                    provider_id = _DRIVER_TO_TA_PROVIDER.get(driver, "openai_compatible")
                chosen_model = str(role_cfg.get("model") or "").strip()
                if chosen_model.lower() in ("", "auto", "inherit"):
                    chosen_model = str((roles.get("general") or {}).get("model") or llm_cfg.get("model_name") or "").strip()
                if not deep_model and chosen_model:
                    deep_model = chosen_model
                if not quick_model:
                    fast_role = roles.get("fast") or {}
                    fast_pid = str(fast_role.get("providerId") or "").strip()
                    fast_m = str(fast_role.get("model") or "").strip()
                    if fast_m and fast_m.lower() not in ("auto", "inherit") and (not fast_pid or fast_pid == chosen_pid):
                        quick_model = fast_m
                    else:
                        quick_model = chosen_model or deep_model
                if p_entry:
                    api_key = str(p_entry.get("apiKey") or "").strip()
                    raw_url = str(p_entry.get("baseUrl") or "").strip()
                    if raw_url and provider_id in ("ollama", "openai_compatible"):
                        backend_url = _ensure_openai_v1_url(raw_url)
                if not api_key and driver == "gemini":
                    api_key = str(llm_cfg.get("gemini_api_key") or "")
                elif not api_key and driver == "openai":
                    api_key = str(llm_cfg.get("openai_api_key") or "")
                elif not api_key and driver == "anthropic":
                    api_key = str(llm_cfg.get("anthropic_api_key") or "")
                elif not api_key and driver == "groq":
                    api_key = str(llm_cfg.get("groq_api_key") or "")
                elif not api_key and driver == "openrouter":
                    api_key = str(llm_cfg.get("openrouter_api_key") or "")
                elif not api_key and driver == "deepseek":
                    api_key = str(llm_cfg.get("deepseek_api_key") or "")
        except Exception as cfg_err:
            self.logger.debug(f"Using default TradingAgents config fallback: {cfg_err}")

        ta_provider = _DRIVER_TO_TA_PROVIDER.get(provider_id or driver, "ollama")
        if ta_provider == "ollama" and not backend_url:
            backend_url = _ensure_openai_v1_url(os.environ.get("OLLAMA_HOST", "http://127.0.0.1:11434"))
        if not deep_model:
            deep_model = "qwen2.5:1.5b" if ta_provider == "ollama" else "gpt-4o-mini"
        if not quick_model:
            quick_model = deep_model

        if api_key and ta_provider in _TA_PROVIDER_KEY_ENV:
            os.environ[_TA_PROVIDER_KEY_ENV[ta_provider]] = api_key

        cfg["llm_provider"] = ta_provider
        cfg["deep_think_llm"] = deep_model
        cfg["quick_think_llm"] = quick_model
        cfg["quick_think_provider"] = None
        cfg["deep_think_provider"] = None
        cfg["backend_url"] = backend_url if ta_provider in ("ollama", "openai_compatible") and backend_url else None
        is_local_ollama = ta_provider == "ollama" and not (
            deep_model.lower().endswith(":cloud") or "-cloud" in deep_model.lower()
        )
        if is_local_ollama:
            cfg["max_tool_rounds"] = 1
            cfg["max_recur_limit"] = 12
        return cfg

    def analyze(
        self,
        symbol: str,
        trade_date: Optional[str] = None,
        force: bool = False,
        model_override: Optional[str] = None,
        provider_override: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Run TradingAgents analysis and return normalized conviction, direction & debate reports."""
        sym_u = str(symbol or "").strip().upper()
        if not trade_date:
            trade_date = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        clean_override = str(model_override or "").strip()
        if clean_override.lower() in ("auto", "inherit"):
            clean_override = ""
        cache_key = f"{sym_u}:{trade_date}:{clean_override or 'default'}"

        if not force:
            cached = self._cache.get(cache_key)
            if cached and (time.time() - cached.get("_cached_at", 0)) < self._cache_ttl:
                reports = cached.get("analyst_reports") or {}
                if not reports.get("_is_fallback"):
                    self.logger.debug(f"TA cache hit: {sym_u} ({trade_date})")
                    return {**cached, "cached": True}

            if self.database and not clean_override:
                db_cached = self.database.get_ta_cache(sym_u, trade_date)
                if db_cached:
                    reports = db_cached.get("analyst_reports") or {}
                    has_analysts = any(
                        isinstance(reports.get(k), str) and reports.get(k).strip()
                        for k in ("technical", "news", "sentiment", "fundamentals")
                    )
                    if not reports.get("_is_fallback") and has_analysts:
                        result = {
                            "symbol": sym_u,
                            "conviction": db_cached.get("conviction", 0.5),
                            "direction": db_cached.get("direction", "HOLD"),
                            "analyst_reports": reports,
                            "debate_summary": db_cached.get("debate_summary", ""),
                            "risk_assessment": reports.get("_risk_assessment", db_cached.get("risk_assessment", "")),
                            "cost_usd": db_cached.get("cost_usd", 0.0),
                            "cached": True,
                        }
                        self._cache[cache_key] = {**result, "_cached_at": time.time()}
                        return result

        if self.llm_budget and not self.llm_budget.can_spend(0.10):
            return self._neutral_result(sym_u, "BUDGET_EXCEEDED")

        if not self._ta_available:
            return self._neutral_result(sym_u, "TA_NOT_INSTALLED")

        try:
            result = self._run_analysis(
                sym_u,
                trade_date,
                model_override=clean_override or None,
                provider_override=provider_override,
            )
        except Exception as exc:
            err_str = str(exc)
            self.logger.error(f"TradingAgents analysis failed for {sym_u}: {err_str}")
            if "does not support tools" in err_str.lower():
                return self._neutral_result(sym_u, "MODEL_NO_TOOLS: Selected model does not support tool calling — use Groq, Gemini, or Qwen 2.5")
            return self._neutral_result(sym_u, f"ERROR: {err_str[:120]}")

        self._cache[cache_key] = {**result, "_cached_at": time.time()}
        if self.database:
            self.database.save_ta_cache(sym_u, trade_date, result)
        if self.llm_budget and result.get("cost_usd", 0) > 0:
            self.llm_budget.record_spend(result["cost_usd"], sym_u)
        try:
            from agent.trading.trading_events import trading_events
            trading_events.ta_analysis_complete(
                sym_u,
                float(result.get("conviction", 0.5)),
                str(result.get("direction", "HOLD")),
            )
        except Exception:
            pass
        return result

    def _run_analysis(
        self,
        symbol: str,
        trade_date: str,
        model_override: Optional[str] = None,
        provider_override: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Run `TradingAgentsGraph.propagate` and unpack v0.7.0 tuple & report fields."""
        ta_symbol = _normalize_ta_symbol(symbol)
        asset_type = "crypto" if ta_symbol.endswith("-USD") else "stock"
        start_time = time.time()

        with self._lock:
            runtime_cfg = self._build_runtime_graph_config(
                model_override=model_override,
                provider_override=provider_override,
            )
            self.logger.info(
                f"Running TradingAgents v0.7.0 for {symbol} ({ta_symbol}, {trade_date}) via "
                f"{runtime_cfg.get('llm_provider')}/{runtime_cfg.get('deep_think_llm')}..."
            )
            graph = self._ta_graph_class(
                selected_analysts=list(self.ta_config["selected_analysts"]),
                debug=False,
                config=runtime_cfg,
            )
        # Execute propagate() outside the setup lock (`run_config` uses ContextVar per call)
        raw_out = graph.propagate(ta_symbol, trade_date, asset_type=asset_type)

        state, rating_label = self._unpack_propagate_output(raw_out)
        decision_text = str(rating_label or state.get("final_trade_decision") or "hold").strip()
        conviction = self._normalize_conviction(decision_text)
        direction = self._decision_to_direction(decision_text)

        invest_debate = state.get("investment_debate_state") or {}
        risk_debate = state.get("risk_debate_state") or {}
        debate_summary = str(
            invest_debate.get("judge_decision")
            or invest_debate.get("current_response")
            or state.get("final_trade_decision")
            or state.get("debate_result")
            or ""
        ).strip()
        risk_assessment = str(
            risk_debate.get("judge_decision")
            or state.get("risk_report")
            or ""
        ).strip()

        elapsed = time.time() - start_time
        cost = self._estimate_cost(elapsed, str(runtime_cfg.get("llm_provider", "ollama")))
        reports: Dict[str, Any] = {
            "fundamentals": state.get("fundamentals_report", ""),
            "sentiment": state.get("sentiment_report", ""),
            "news": state.get("news_report", ""),
            "technical": state.get("market_report") or state.get("technical_report", ""),
            "rating": rating_label or decision_text,
            "provider": f"{runtime_cfg.get('llm_provider')}/{runtime_cfg.get('deep_think_llm')}",
        }
        if risk_assessment:
            reports["_risk_assessment"] = risk_assessment[:1200]

        result = {
            "symbol": symbol,
            "conviction": conviction,
            "direction": direction,
            "rating": rating_label or decision_text,
            "analyst_reports": reports,
            "debate_summary": debate_summary[:1800] if len(debate_summary) > 1800 else debate_summary,
            "risk_assessment": risk_assessment[:900] if len(risk_assessment) > 900 else risk_assessment,
            "cost_usd": cost,
            "elapsed_seconds": round(elapsed, 1),
            "cached": False,
        }
        self.logger.info(
            f"TA v0.7.0 complete: {symbol} → {direction} ({result['rating']}, "
            f"conviction={conviction:.2f}) in {elapsed:.1f}s"
        )
        return result

    @staticmethod
    def _unpack_propagate_output(raw_out: Any) -> Tuple[Dict[str, Any], Optional[str]]:
        """Handle both v0.7.0 `(final_state, rating)` tuple and legacy single dict."""
        if isinstance(raw_out, tuple) and len(raw_out) >= 2:
            state = raw_out[0] if isinstance(raw_out[0], dict) else {}
            rating = str(raw_out[1]).strip() if raw_out[1] else None
            return state, rating
        if isinstance(raw_out, dict):
            val = raw_out.get("decision") or raw_out.get("final_trade_decision")
            return raw_out, (str(val).strip() if val else None)
        return {}, None

    def _normalize_conviction(self, decision: str) -> float:
        d = decision.lower().strip()
        if d in self.CONVICTION_MAP:
            return self.CONVICTION_MAP[d]
        if "strong" in d and "buy" in d:
            return 0.90
        if "buy" in d:
            return 0.80
        if "overweight" in d:
            return 0.68
        if "strong" in d and "sell" in d:
            return 0.10
        if "sell" in d:
            return 0.20
        if "underweight" in d:
            return 0.32
        return 0.50

    def _decision_to_direction(self, decision: str) -> str:
        d = decision.lower().strip()
        if "buy" in d or "overweight" in d:
            return "BUY"
        if "sell" in d or "underweight" in d:
            return "SELL"
        return "HOLD"

    def _estimate_cost(self, elapsed_seconds: float, provider: str = "ollama") -> float:
        if provider in ("ollama", "openai_compatible"):
            return 0.0
        if provider == "openai":
            return round(0.04 + (elapsed_seconds / 60.0) * 0.02, 4)
        if provider == "anthropic":
            return round(0.06 + (elapsed_seconds / 60.0) * 0.03, 4)
        return round(0.02 + (elapsed_seconds / 60.0) * 0.01, 4)

    def _neutral_result(self, symbol: str, reason: str = "") -> Dict[str, Any]:
        return {
            "symbol": symbol,
            "conviction": 0.5,
            "direction": "HOLD",
            "analyst_reports": {},
            "debate_summary": f"Analysis unavailable: {reason}",
            "risk_assessment": "",
            "cost_usd": 0.0,
            "cached": False,
            "unavailable_reason": reason,
        }

    def get_cached_analysis(self, symbol: str) -> Optional[Dict[str, Any]]:
        """Get cached TradingAgents analysis for today (or latest stored for symbol)."""
        sym_u = str(symbol or "").strip().upper()
        today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        cache_key = f"{sym_u}:{today}"
        cached = self._cache.get(cache_key)
        if cached:
            return {k: v for k, v in cached.items() if not k.startswith("_")}
        if self.database:
            if hasattr(self.database, "get_ta_analysis_cache"):
                return self.database.get_ta_analysis_cache(sym_u)
            return self.database.get_ta_cache(sym_u, today)
        return None
