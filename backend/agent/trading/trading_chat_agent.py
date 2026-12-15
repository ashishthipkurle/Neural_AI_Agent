"""
Trading Chat Copilot.

Chat may:
    - Explain bias (per-timeframe + fused)
    - Explain confidence (factor breakdown)
    - Explain regime (current + history)
    - Explain sizing (Kelly + vol adjust)
    - Explain risk mode (triggers)
    - Provide screener results

Chat MUST reference deterministic numeric outputs.
Never fabricate numbers. Read from engine state only.
"""
import logging
import re
from typing import Any, Dict, List, Optional, Tuple


class TradingChatAgent:
    """
    Analytical copilot that references engine state.
    All responses are grounded in deterministic engine outputs.
    """

    def __init__(self) -> None:
        self.logger = logging.getLogger("TradingChatAgent")
        self._engine_state: Dict[str, Any] = {}

    def update_state(
        self,
        regime: Optional[Dict[str, Any]] = None,
        bias: Optional[Dict[str, Any]] = None,
        fusion: Optional[Dict[str, Any]] = None,
        confidence: Optional[Dict[str, Any]] = None,
        sizing: Optional[Dict[str, Any]] = None,
        risk: Optional[Dict[str, Any]] = None,
        lifecycle: Optional[Dict[str, Any]] = None,
        screener: Optional[list] = None,
        structure: Optional[Dict[str, Any]] = None,
        intraday: Optional[Dict[str, Any]] = None,
        calibration: Optional[Dict[str, Any]] = None,
        journal_summary: Optional[Dict[str, Any]] = None,
        backtest_result: Optional[Dict[str, Any]] = None,
        positions: Optional[list] = None,
        council: Optional[Dict[str, Any]] = None,
        ml_prediction: Optional[Dict[str, Any]] = None,
    ) -> None:
        """Update the copilot's view of current engine state."""
        if regime is not None:
            self._engine_state["regime"] = regime
        if bias is not None:
            self._engine_state["bias"] = bias
        if fusion is not None:
            self._engine_state["fusion"] = fusion
        if confidence is not None:
            self._engine_state["confidence"] = confidence
        if sizing is not None:
            self._engine_state["sizing"] = sizing
        if risk is not None:
            self._engine_state["risk"] = risk
        if lifecycle is not None:
            self._engine_state["lifecycle"] = lifecycle
        if screener is not None:
            self._engine_state["screener"] = screener
        if structure is not None:
            self._engine_state["structure"] = structure
        if intraday is not None:
            self._engine_state["intraday"] = intraday
        if calibration is not None:
            self._engine_state["calibration"] = calibration
        if journal_summary is not None:
            self._engine_state["journal_summary"] = journal_summary
        if backtest_result is not None:
            self._engine_state["backtest_result"] = backtest_result
        if positions is not None:
            self._engine_state["positions"] = positions
        if council is not None:
            self._engine_state["council"] = council
        if ml_prediction is not None:
            self._engine_state["ml_prediction"] = ml_prediction

    @staticmethod
    def _greeting_response(query: str, state: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """Handle casual greetings, identity/help prompts, and thanks without LLM telemetry dumps."""
        clean = re.sub(r"\s+", " ", (query or "").strip().lower())
        clean = re.sub(r"[!.,?~]+$", "", clean).strip()
        if not clean:
            return None

        st = state.get("structure") or {}
        sym = st.get("active_symbol") or "the active market"
        tf = st.get("timeframe") or ""
        px = st.get("latest_price")
        ctx = f"**{sym}**" + (
            f" ({tf}" + (f", last `{px}`" if px is not None else "") + ")" if tf else ""
        )

        if re.fullmatch(
            r"(?:hi+|hey+|hello+|yo+|hola|namaste|good\s+(?:morning|afternoon|evening)|how\s+are\s+you(?:\s+doing)?|what'?s\s+up|sup)(?:\s+(?:there|kubera(?:\s+copilot)?|copilot|ai))?",
            clean,
        ):
            return {
                "response": (
                    f"Hey! I'm **Kubera Copilot**, watching {ctx}.\n\n"
                    f"Ask me about directional bias, Confluence levels, the **Kubera Council** verdict, "
                    f"open positions, calibration, trade journal audits, or walk-forward backtests."
                ),
                "source": "kubera_copilot",
                "data": {},
            }

        if re.fullmatch(
            r"(?:who\s+(?:are|r)\s+you|who\s+(?:built|created|made)\s+you|what\s+(?:are|r)\s+you|what\s+is\s+your\s+name|your\s+name|"
            r"introduce\s+yourself|tell\s+me\s+about\s+yourself|what\s+is\s+kubera(?:\s+copilot)?|"
            r"what\s+can\s+you\s+do|what\s+do\s+you\s+do|how\s+can\s+you\s+help|how\s+do\s+you\s+work|"
            r"help|commands|capabilities)(?:\s+(?:please|pls|kubera|copilot))?",
            clean,
        ):
            return {
                "response": (
                    f"I'm **Kubera Copilot**, your AI quantitative trading and risk assistant inside Sutra, "
                    f"currently watching {ctx}.\n\n"
                    f"I can help you inspect:\n"
                    f"- **Bias & Levels** — VWAP, PDH/PDL, ORB, Support/Resistance, R:R, ML forecast & Confluence\n"
                    f"- **Kubera Council** — Bull/Bear debate verdict, conviction, and analyst reports\n"
                    f"- **Positions & Risk** — Open holdings, equity/cash, Kelly sizing & risk gates\n"
                    f"- **Calibration & Audit** — Live Brier drift score, Trade Journal X-Ray & backtests"
                ),
                "source": "kubera_copilot",
                "data": {},
            }

        if re.fullmatch(r"(?:thanks|thank\s+you|thx|ty|ok|okay|cool|nice|great)(?:\s+(?:kubera|copilot))?", clean):
            return {
                "response": "You're welcome! Let me know if you'd like a deeper setup breakdown or backtest.",
                "source": "kubera_copilot",
                "data": {},
            }
        return None

    @staticmethod
    def _matches_intent(q: str, stems: Tuple[str, ...] = (), words: Tuple[str, ...] = ()) -> bool:
        """Match query stems cleanly and short/ambiguous tokens on word boundaries."""
        if any(s in q for s in stems):
            return True
        if words and re.search(r"\b(?:" + "|".join(re.escape(w) for w in words) + r")\b", q):
            return True
        return False

    def _build_focused_context(self, query: str) -> Tuple[str, str]:
        """Select only the engine state slice(s) relevant to the user's question."""
        q = re.sub(r"\s+", " ", (query or "").strip().lower())
        st = self._engine_state.get("structure") or {}
        sym = st.get("active_symbol") or "Active Symbol"
        tf = st.get("timeframe") or "5m"
        px = st.get("latest_price")
        header = f"Active Chart: {sym} · {tf} · Last Price: {px if px is not None else 'N/A'}"

        if self._matches_intent(q, stems=("summary", "overview", "full status", "everything", "all data", "full report")) or q in ("status", "all"):
            full = self._full_summary().get("response") or header
            return "FULL ENGINE SUMMARY", full

        handlers: List[Any] = []
        if self._matches_intent(
            q,
            stems=("bias", "setup", "entry", "stop", "target", "support", "resist", "confluen", "bullish", "bearish", "trend", "regime", "grade", "direction", "vision", "forecast", "predict", "probab", "price", "level"),
            words=("vwap", "pdh", "pdl", "orb", "r:r", "rr", "buy", "sell", "hold", "ml"),
        ):
            handlers.extend([self._explain_regime, self._explain_bias, self._explain_structure, self._explain_ml])
        if self._matches_intent(
            q,
            stems=("council", "debate", "analyst", "news", "social", "sentiment", "fundament", "thesis", "verdict", "rating", "convict"),
            words=("bull", "bear"),
        ):
            handlers.append(self._explain_council)
        if self._matches_intent(
            q,
            stems=("position", "holding", "portfolio", "equity", "order", "sizing", "kelly", "drawdown", "expos", "margin", "capital"),
            words=("cash", "pnl", "p&l", "risk", "size", "halt"),
        ):
            handlers.extend([self._explain_positions, self._explain_risk, self._explain_sizing])
        if self._matches_intent(
            q,
            stems=("brier", "calibrat", "accurac", "hit rate", "drift", "scorecard", "reliab"),
            words=("skill",),
        ):
            handlers.append(self._explain_calibration)
        if self._matches_intent(
            q,
            stems=("journal", "audit", "shadow", "trade", "strateg", "worst", "best"),
            words=("lost", "won"),
        ):
            handlers.append(self._explain_journal)
        if self._matches_intent(
            q,
            stems=("backtest", "walk-forward", "walk forward", "benchmark", "out of sample"),
            words=("oos",),
        ):
            handlers.append(self._explain_backtest)
        if self._matches_intent(q, stems=("confiden", "factor")):
            handlers.append(self._explain_confidence)
        if self._matches_intent(q, stems=("screen", "top asset"), words=("scan", "rank")):
            handlers.append(self._explain_screener)
        if self._matches_intent(q, stems=("lifecycle", "active signal", "signal status")):
            handlers.append(self._explain_signals)

        if not handlers:
            return "ACTIVE CHART", f"{header}\nNo extra telemetry was requested for this question."

        # Deduplicate while preserving order
        seen = set()
        ordered_handlers = []
        for h in handlers:
            if h not in seen:
                seen.add(h)
                ordered_handlers.append(h)

        populated: List[str] = []
        fallbacks: List[str] = []
        for h in ordered_handlers:
            res = h()
            if res.get("data"):
                populated.append(res["response"])
            elif res.get("response"):
                fallbacks.append(res["response"])

        sections = populated if populated else fallbacks
        body = header + "\n\n" + "\n---\n".join(sections) if sections else header
        return "FOCUSED ENGINE CONTEXT", body

    def handle_query(
        self,
        query: str,
        history: Optional[List[Dict[str, str]]] = None,
        model_override: Optional[str] = None,
        provider_override: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Process a user query and return a grounded conversational response using the selected LLM.

        Args:
            query: Natural language question about current market state
            history: Recent conversation turns (`[{"role": "user"|"assistant", "content": ...}]`)
            model_override: Optional model ID selected from UI picker
            provider_override: Optional provider ID selected from UI picker

        Returns:
            dict with response text, referenced data, and source engine
        """
        greeting = self._greeting_response(query, self._engine_state)
        if greeting is not None:
            return greeting

        try:
            from agent.core.llm_provider import invoke_llm_chat
            from agent.core.llm.prompt_builder import PromptBuilder, VolatileContext
            from agent.core.llm_settings_store import get_runtime_llm_config

            ctx_label, ctx_body = self._build_focused_context(query)

            clean_history: List[Dict[str, str]] = []
            for item in (history or [])[-10:]:
                if not isinstance(item, dict):
                    continue
                role = str(item.get("role") or "").strip().lower()
                content = str(item.get("content") or "").strip()
                if role in ("user", "assistant") and content:
                    clean_history.append({"role": role, "content": content[:2000]})

            static_system = (
                "You are **Kubera Copilot**, a concise trading & risk assistant inside Sutra.\n"
                "Rules:\n"
                "1. Answer ONLY what the user asked in 2-5 short bullets or 2-4 crisp sentences using clean Markdown.\n"
                "2. Never dump or summarize unrequested sections from `<turn_context>`.\n"
                "3. Copy exact numbers (prices, VWAP, PDH/PDL, ORB, Support/Resistance, Confluence, Brier, PnL) "
                "verbatim from `<turn_context>` (keep leading decimals intact, e.g. `0.65`, `0.2878`). Never invent thresholds, patterns, or trades.\n"
                "4. Domain semantics: LOWER Brier score means higher accuracy (`0.25` = coin-flip; `>0.25` = worse than random / drift; skill `<0%` = worse than naive baseline).\n"
                "5. If a requested data point is missing from `<turn_context>`, state clearly that it is unavailable right now."
            )
            bundle = PromptBuilder.build(
                system=static_system,
                history=clean_history or None,
                user_input=query,
                volatile_context=VolatileContext(extra={ctx_label: ctx_body}),
            )
            cfg = get_runtime_llm_config()
            eff_model = (model_override or "").strip()
            if eff_model.lower() in ("auto", "inherit"):
                eff_model = ""
            eff_prov = (provider_override or "").strip()
            if eff_prov.lower() in ("auto", "inherit"):
                eff_prov = ""
            res = invoke_llm_chat(
                cfg,
                prompt_bundle=bundle,
                role="trading",
                model_override=eff_model or None,
                provider_override=eff_prov or None,
                temperature=0.15,
                max_tokens=512,
                timeout=120,
            )
            answer = (res.get("text") or "").strip()
            if answer:
                return {
                    "response": answer,
                    "source": f"{res.get('provider', 'llm')}:{res.get('model', '')}".strip(":"),
                    "data": self._engine_state,
                }
            raise RuntimeError("Empty response from trading LLM")

        except Exception as e:
            self.logger.error(f"Trading LLM Chat Error: {e}")
            
            # Fallback to deterministic router if LLM fails or is unavailable
            query_lower = query.lower().strip()
            if any(k in query_lower for k in ["council", "debate", "analyst", "news", "fundamental", "sentiment"]):
                return self._explain_council()
            elif any(k in query_lower for k in ["position", "holding", "portfolio", "equity", "cash"]):
                return self._explain_positions()
            elif any(k in query_lower for k in ["bias", "direction", "bullish", "bearish"]):
                return self._explain_bias()
            elif any(k in query_lower for k in ["confidence", "score", "quality"]):
                return self._explain_confidence()
            elif any(k in query_lower for k in ["regime", "market type", "market mode"]):
                return self._explain_regime()
            elif any(k in query_lower for k in ["size", "position size", "kelly", "allocation"]):
                return self._explain_sizing()
            elif any(k in query_lower for k in ["risk", "drawdown", "halt", "mode"]):
                return self._explain_risk()
            elif any(k in query_lower for k in ["screen", "scan", "top", "best", "rank"]):
                return self._explain_screener()
            elif any(k in query_lower for k in ["signal", "trade", "active", "lifecycle"]):
                return self._explain_signals()
            elif any(k in query_lower for k in ["structure", "support", "resistance", "pattern"]):
                return self._explain_structure()
            elif any(k in query_lower for k in ["ml", "model", "predict", "forecast"]):
                return self._explain_ml()
            elif any(k in query_lower for k in ["calibrat", "brier", "accuracy", "hit rate"]):
                return self._explain_calibration()
            elif any(k in query_lower for k in ["journal", "audit", "shadow", "lost", "won", "trades"]):
                return self._explain_journal()
            elif any(k in query_lower for k in ["backtest", "walk-forward", "benchmark"]):
                return self._explain_backtest()
            elif any(k in query_lower for k in ["summary", "overview", "status", "everything"]):
                return self._full_summary()
            else:
                return {
                    "response": (
                        "I couldn't reach the selected LLM right now (fallback active). Try a quick query like "
                        "`bias`, `positions`, `council`, `calibration`, `audit journal`, `backtest 15m`, or `summary`, "
                        "or pick Groq / Gemini in the model selector below."
                    ),
                    "source": "ROUTER_FALLBACK",
                    "data": {},
                }

    def _explain_bias(self) -> Dict[str, Any]:
        bias = self._engine_state.get("bias", {})
        fusion = self._engine_state.get("fusion", {})
        intraday = self._engine_state.get("intraday", {})
        structure = self._engine_state.get("structure", {})

        if fusion:
            response = (
                f"**Directional Bias**: {fusion.get('fusion_label', 'N/A')} "
                f"(score: {fusion.get('fusion_score', 0):.2f})\n\n"
                f"• HTF (1h/4h) average: {fusion.get('htf_score', 0):.2f}\n"
                f"• LTF (1m/5m/15m) average: {fusion.get('ltf_score', 0):.2f}\n"
                f"• HTF override active: {'Yes' if fusion.get('override_active') else 'No'}\n"
            )
            breakdown = fusion.get("timeframe_breakdown", {})
            if breakdown:
                response += "\nPer-timeframe:\n"
                for tf, score in breakdown.items():
                    response += f"  {tf}: {score:+.2f}\n"
            return {"response": response, "source": "mtf_fusion_engine", "data": fusion}

        if bias or (intraday and intraday.get("available")):
            idx_bias = intraday.get("index_bias") if isinstance(intraday, dict) else None
            idx_label = idx_bias.get("bias") if isinstance(idx_bias, dict) else (bias.get("label") or "NEUTRAL")
            conf_act = structure.get("confluence_action", "HOLD")
            vwap = intraday.get("vwap") if isinstance(intraday, dict) else None
            last_px = structure.get("latest_price")
            vwap_rel = (
                "Above VWAP (Bullish)" if (vwap and last_px and float(last_px) > float(vwap))
                else "Below VWAP (Bearish)" if (vwap and last_px and float(last_px) < float(vwap))
                else "Near VWAP"
            )
            response = (
                f"**Live Directional Bias ({structure.get('active_symbol', 'Symbol')})**:\n"
                f"• Confluence Action: {conf_act} (Grade {structure.get('setup_grade', 'N/A')})\n"
                f"• Intraday VWAP Position: {vwap_rel} (VWAP={vwap}, Last={last_px})\n"
                f"• Index Alignment: {idx_label}"
            )
            return {"response": response, "source": "intraday_bias_snapshot", "data": bias or intraday}

        return {"response": "No bias data available yet. Waiting for analysis.", "source": "bias_engine", "data": {}}

    def _explain_confidence(self) -> Dict[str, Any]:
        conf = self._engine_state.get("confidence", {})
        if not conf:
            return {"response": "No confidence data available yet.", "source": "confidence_engine", "data": {}}

        factors = conf.get("factors", {})
        response = (
            f"**Confidence Score**: {conf.get('confidence_score', 0):.3f} "
            f"(Action: {conf.get('action', 'N/A')})\n\n"
            f"Factor Breakdown:\n"
        )
        for name, value in factors.items():
            response += f"  • {name}: {value:.3f}\n"
        response += f"\nRegime adjustment: {conf.get('regime', 'N/A')}"

        return {"response": response, "source": "confidence_engine", "data": conf}

    def _explain_regime(self) -> Dict[str, Any]:
        regime = self._engine_state.get("regime", {})
        if not regime:
            return {"response": "No regime data available yet.", "source": "regime_engine", "data": {}}

        response = (
            f"**Market Regime**: {regime.get('current_regime', 'N/A')}\n\n"
            f"• Regime stable: {'Yes' if regime.get('is_stable') else 'No'}\n"
            f"• Risk multiplier: {regime.get('risk_multiplier', 1.0):.2f}\n"
        )
        return {"response": response, "source": "regime_engine", "data": regime}

    def _explain_sizing(self) -> Dict[str, Any]:
        sizing = self._engine_state.get("sizing", {})
        if not sizing:
            return {"response": "No sizing data available yet.", "source": "sizing_engine", "data": {}}

        response = (
            f"**Position Sizing**: {sizing.get('status', 'N/A')}\n\n"
            f"• Size: {sizing.get('position_size_pct', 0):.4%} of portfolio\n"
            f"• Kelly raw: {sizing.get('kelly_raw', 0):.4f}\n"
            f"• Kelly fractional: {sizing.get('kelly_fractional', 0):.4f}\n"
            f"• Vol adjustment: {sizing.get('vol_adjust', 1):.3f}\n"
            f"• Regime multiplier: {sizing.get('regime_multiplier', 1):.3f}\n"
        )
        return {"response": response, "source": "sizing_engine", "data": sizing}

    def _explain_risk(self) -> Dict[str, Any]:
        risk = self._engine_state.get("risk", {})
        if not risk:
            return {"response": "No risk data available yet.", "source": "risk_engine", "data": {}}

        response = (
            f"**Risk Mode**: {risk.get('mode', 'N/A')}\n\n"
            f"• R multiplier: {risk.get('r_multiplier', 1.0):.2f}\n"
            f"• Signals allowed: {'Yes' if risk.get('signals_allowed') else 'NO — HALTED'}\n"
        )
        if risk.get("halted_reason"):
            response += f"• Halt reason: {risk['halted_reason']}\n"

        return {"response": response, "source": "risk_engine", "data": risk}

    def _explain_screener(self) -> Dict[str, Any]:
        screener = self._engine_state.get("screener", [])
        if not screener:
            return {"response": "No screener data available yet.", "source": "screener_engine", "data": {}}

        response = "**Market Screener — Top Assets**:\n\n"
        for i, asset in enumerate(screener, 1):
            response += (
                f"{i}. **{asset.get('asset', '?')}** — "
                f"Score: {asset.get('total_score', 0):.3f}\n"
            )
        return {"response": response, "source": "screener_engine", "data": screener}

    def _explain_signals(self) -> Dict[str, Any]:
        lifecycle = self._engine_state.get("lifecycle", {})
        if not lifecycle:
            return {"response": "No active signals.", "source": "lifecycle_engine", "data": {}}

        response = (
            f"**Signal Status**:\n"
            f"• Active: {lifecycle.get('active_count', 0)}\n"
            f"• Completed: {lifecycle.get('completed_count', 0)}\n"
        )
        return {"response": response, "source": "lifecycle_engine", "data": lifecycle}

    def _explain_structure(self) -> Dict[str, Any]:
        structure = self._engine_state.get("structure", {})
        intraday = self._engine_state.get("intraday", {})
        if not structure:
            return {"response": "No structural analysis available yet.", "source": "structural_vision_engine", "data": {}}

        patterns = structure.get("detected_patterns") or (
            [structure["pattern_type"]] if structure.get("pattern_type") else ["unidentified"]
        )
        sup_lvl = structure.get("support_levels") or structure.get("support_prices") or []
        res_lvl = structure.get("resistance_levels") or structure.get("resistance_prices") or []
        tf = structure.get("timeframe", "5m")
        last_px = structure.get("latest_price")
        sup_str = ", ".join(str(x) for x in sup_lvl) if sup_lvl else "none"
        res_str = ", ".join(str(x) for x in res_lvl) if res_lvl else "none"
        response = (
            f"**Chart Structure ({structure.get('active_symbol', 'Symbol')} · {tf})**:\n"
            f"• Last Price: {last_px}\n"
            f"• Patterns: {', '.join(str(p) for p in patterns)}\n"
            f"• Supports: {sup_str}\n"
            f"• Resistances: {res_str}\n"
        )
        if structure.get("setup_grade"):
            c_score = structure.get("confluence_score")
            c_score_fmt = f"{float(c_score):.3f}" if isinstance(c_score, (int, float)) else c_score
            response += (
                f"• Confluence: {structure.get('confluence_action', 'HOLD')} "
                f"(Grade {structure.get('setup_grade')}, score={c_score_fmt}, "
                f"R:R {structure.get('rr_ratio')}:1, Entry {structure.get('entry_price')}, "
                f"Target {structure.get('target_price')}, Stop {structure.get('stop_price')})\n"
            )
        if intraday and intraday.get("available"):
            idx_bias = intraday.get("index_bias")
            idx_str = idx_bias.get("bias") if isinstance(idx_bias, dict) else idx_bias
            response += (
                f"• Intraday ({intraday.get('session_phase', 'N/A')}): "
                f"VWAP={intraday.get('vwap')}, PDH={intraday.get('pdh')}, PDL={intraday.get('pdl')}, "
                f"ORB=[{intraday.get('orb_low')}, {intraday.get('orb_high')}], "
                f"RVOL={intraday.get('rvol')}x, IndexBias={idx_str}\n"
            )
        if structure.get("chart_vision"):
            response += f"• Trained Vision AI: {structure['chart_vision']}\n"
        return {"response": response, "source": "structural_vision_engine", "data": structure}

    def _explain_calibration(self) -> Dict[str, Any]:
        cal = self._engine_state.get("calibration")
        if not cal:
            return {"response": "Live forecast calibration is initializing.", "source": "calibration_engine", "data": {}}
        brier = cal.get("brier_score")
        emp_wr = cal.get("empirical_win_rate")
        skill = cal.get("brier_skill_score")
        if brier is not None:
            bv = float(brier)
            if bv < 0.25:
                brier_str = f"{bv:.4f} (GOOD — below 0.25 coin-flip baseline; lower Brier is better)"
            elif bv > 0.25:
                brier_str = f"{bv:.4f} (DRIFT — worse than 0.25 coin-flip baseline; lower Brier is better)"
            else:
                brier_str = f"{bv:.4f} (at 0.25 coin-flip baseline; lower Brier is better)"
        else:
            brier_str = "N/A (warming up)"
        response = (
            f"**Live Forecast Calibration ({cal.get('symbol', 'ALL')} · {cal.get('status', 'WARMING_UP')})**:\n"
            f"• Graded forecasts: {cal.get('graded_count', 0)} (Pending: {cal.get('pending_count', 0)})\n"
            f"• Brier Score: {brier_str}\n"
            f"• Brier Skill vs Naive: {f'{skill:+.3f}' if skill is not None else 'N/A'}\n"
            f"• Empirical Hit Rate: {f'{emp_wr*100:.1f}%' if emp_wr is not None else 'N/A'}\n"
            f"• Calibration Safety Gate: {'PASS' if cal.get('calibration_gate_passed', True) else 'DRIFT_ALERT'}\n"
        )
        src_b = cal.get("source_brier") or {}
        if src_b:
            response += "• Component Brier: " + ", ".join(f"{k}={v:.4f}" for k, v in src_b.items()) + "\n"
        return {"response": response, "source": "calibration_engine", "data": cal}

    def _explain_journal(self) -> Dict[str, Any]:
        j = self._engine_state.get("journal_summary")
        if not j:
            return {"response": "No closed trade journal records available yet.", "source": "trade_journal", "data": {}}
        if j.get("total_trades", 0) == 0:
            return {
                "response": "Your Trade Journal has 0 closed trades so far. Execute paper/live trades or run a walk-forward backtest to evaluate setups.",
                "source": "trade_journal",
                "data": j,
            }
        lines = [
            f"**Trade Journal X-Ray ({j['total_trades']} closed trades)**:",
            f"• Overall Win Rate: {j['win_rate']*100:.1f}% ({j['wins']}W / {j['losses']}L) · Net P&L: {j['net_pnl']:+.2f}",
        ]
        if j.get("best_strategy"):
            bs = j["best_strategy"]
            lines.append(f"• Strongest Strategy: `{bs['strategy']}` ({bs['trades']} trades, Win {bs['win_rate']*100:.1f}%, Net {bs['net_pnl']:+.2f})")
        if j.get("worst_strategy") and j["worst_strategy"] != j.get("best_strategy"):
            ws = j["worst_strategy"]
            lines.append(f"• Weakest Strategy: `{ws['strategy']}` ({ws['trades']} trades, Win {ws['win_rate']*100:.1f}%, Net {ws['net_pnl']:+.2f})")
        insights = j.get("insights") or []
        for ins in insights[:3]:
            lines.append(f"• Learning Note: {ins}")
        return {"response": "\n".join(lines), "source": "trade_journal", "data": j}

    def _explain_backtest(self) -> Dict[str, Any]:
        bt = self._engine_state.get("backtest_result")
        if not bt:
            return {
                "response": "Ask e.g. `backtest AAPL 15m` or `backtest NIFTY 5m` to run a live causal walk-forward audit.",
                "source": "combined_backtester",
                "data": {},
            }
        if bt.get("status") != "OK":
            return {
                "response": f"Walk-forward backtest for {bt.get('symbol', '?')} ({bt.get('timeframe', '?')}): {bt.get('status')} ({bt.get('bars_evaluated', 0)} bars).",
                "source": "combined_backtester",
                "data": bt,
            }
        comb = bt.get("combined_pipeline") or {}
        base = bt.get("baseline_ml") or {}
        resp = (
            f"**Causal Walk-Forward Audit ({bt['symbol']} · {bt['timeframe']} · {bt['bars_evaluated']} bars)**:\n"
            f"• Combined A+ Gate: Win {comb.get('win_rate', 0)*100:.1f}% · {comb.get('trades', 0)} trades · Avg R {comb.get('avg_r', 0):+.2f} · PF {comb.get('profit_factor', 0):.2f} · Max DD {comb.get('max_drawdown_pct', 0):.1f}%\n"
            f"• ML Baseline Only: Win {base.get('win_rate', 0)*100:.1f}% · {base.get('trades', 0)} trades · PF {base.get('profit_factor', 0):.2f}\n"
            f"• Confluence Lift: {bt.get('win_rate_lift_pct', 0):+.1f}%"
        )
        return {"response": resp, "source": "combined_backtester", "data": bt}

    def _explain_council(self) -> Dict[str, Any]:
        council = self._engine_state.get("council")
        if not council:
            return {"response": "No Kubera Council report cached for this symbol yet.", "source": "kubera_council", "data": {}}
        summary = str(council.get("debate_summary") or "").strip()
        excerpt = (summary[:500] + "...") if len(summary) > 500 else summary
        resp = (
            f"**Kubera Council ({council.get('symbol', '?')})**: {council.get('direction', 'HOLD')} "
            f"(conviction: {float(council.get('conviction', 0.5))*100:.0f}% · rating: {council.get('rating') or 'N/A'})\n"
            f"• Summary: {excerpt}"
        )
        if council.get("risk_assessment"):
            resp += f"\n• Risk Judge: {str(council['risk_assessment'])[:220]}"
        return {"response": resp, "source": "kubera_council", "data": council}

    def _explain_positions(self) -> Dict[str, Any]:
        positions = self._engine_state.get("positions")
        risk = self._engine_state.get("risk") or {}
        if positions is None:
            return {"response": "Position data unavailable.", "source": "portfolio", "data": {}}
        if not positions:
            return {
                "response": f"**Portfolio & Positions**: 0 open positions · Equity {risk.get('equity', 'N/A')} · Cash {risk.get('cash', 'N/A')}.",
                "source": "portfolio",
                "data": {"positions": [], "equity": risk.get("equity")},
            }
        lines = [f"**Open Positions ({len(positions)})** · Equity {risk.get('equity', 'N/A')} · Cash {risk.get('cash', 'N/A')}:"]
        for p in positions[:10]:
            lines.append(
                f"• {p.get('symbol')} ({p.get('side', 'LONG')}) qty={p.get('quantity')} "
                f"entry={p.get('avg_entry_price')} current={p.get('current_price')} PnL={p.get('unrealized_pnl')}"
            )
        return {"response": "\n".join(lines), "source": "portfolio", "data": {"positions": positions}}

    def _explain_ml(self) -> Dict[str, Any]:
        ml = self._engine_state.get("ml_prediction")
        if not ml:
            return {"response": "No ML forecast available yet.", "source": "ml_predictor", "data": {}}
        probs = ml.get("probabilities") or {}
        resp = (
            f"**ML Predictor Forecast**: {ml.get('direction', 'HOLD')} "
            f"(confidence: {float(ml.get('confidence', 0.5))*100:.1f}%)\n"
            f"• Probabilities: BUY={probs.get('BUY', 'N/A')}, HOLD={probs.get('HOLD', 'N/A')}, SELL={probs.get('SELL', 'N/A')}"
        )
        return {"response": resp, "source": "ml_predictor", "data": ml}

    def _full_summary(self) -> Dict[str, Any]:
        parts = []
        for handler in [
            self._explain_regime,
            self._explain_bias,
            self._explain_ml,
            self._explain_council,
            self._explain_confidence,
            self._explain_structure,
            self._explain_positions,
            self._explain_calibration,
            self._explain_journal,
            self._explain_backtest,
            self._explain_risk,
            self._explain_signals,
        ]:
            result = handler()
            if result["data"]:
                parts.append(result["response"])

        if not parts:
            return {"response": "No engine data available yet. Waiting for first analysis.", "source": "summary", "data": {}}

        return {
            "response": "\n---\n".join(parts),
            "source": "summary",
            "data": self._engine_state,
        }
