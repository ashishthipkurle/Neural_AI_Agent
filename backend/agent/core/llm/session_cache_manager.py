"""
Phase 3 Agent-Loop Cache Behavior Utilities (Lives Strictly in `agent/core/llm/`).

Rule 1 & Rule 2: Agent loops, subagents, tools, and UIs call these provider-agnostic
primitives cleanly — all TTLs, pricing thresholds, prewarm parameters, concurrency rules,
and deferred-tool transforms are driven solely from `cache_config.py` and `cache_strategy.py`.

Covers:
1. Lossless-header tool output summarization BEFORE entering append-only history.
2. Rare, token-threshold compaction gating + immediate cache re-warm after compaction.
3. Session model invariance guard (`FrozenModelGuard`) + subagent delegation helper.
4. Shared-prefix parallel subagent fanout with sequential first-writer pre-warm gate.
5. Fixed session tool catalog + on-demand deferred tool loading (`defer_loading: True`).
6. Cost-guarded idle keep-alive (accounting for generation duration) & typing/session-start pre-warm.
"""

from __future__ import annotations

import asyncio
import copy
import logging
import re
import time
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

from .cache_config import (
    PromptCachingPolicy,
    get_provider_cache_spec,
    load_prompt_caching_policy,
    lookup_model_cache_spec,
    redact_secrets,
)
from .cache_strategy import apply_cache_strategy, estimate_prefix_tokens
from .prompt_builder import PromptBuilder, PromptBundle, VolatileContext, _extract_tool_schema, sort_tools_deterministically

logger = logging.getLogger("core.llm.session_cache")

_TTL_SECONDS_MAP: Dict[str, int] = {
    "5m": 300,
    "1h": 3600,
    "60m": 3600,
    "2h": 7200,
    "24h": 86400,
    "5-10m_inactivity": 300,
    "implicit": 300,
    "disk_managed": 3600,
    "custom_explicit": 3600,
    "-1": 86400,
}


def ttl_to_seconds(ttl: str) -> int:
    """Resolve documented TTL label into numeric seconds cleanly."""
    clean = (ttl or "5m").strip().lower()
    if clean in _TTL_SECONDS_MAP:
        return _TTL_SECONDS_MAP[clean]
    if clean.endswith("m") and clean[:-1].isdigit():
        return int(clean[:-1]) * 60
    if clean.endswith("h") and clean[:-1].isdigit():
        return int(clean[:-1]) * 3600
    return 300


# ─── 1. Tool Output Summarization Before Entering Append-Only History ────────


def summarize_tool_output_before_history(
    tool_name: str,
    raw_output: str,
    *,
    max_chars: int = 3500,
    is_error: bool = False,
) -> str:
    """
    Truncate and structurally summarize large tool output BEFORE adding to conversation history
    so the cached prefix stays compact without rewriting earlier turns.
    """
    text = redact_secrets((raw_output or "").replace("\r\n", "\n").strip())
    if not text:
        return "(empty output)"

    limit = max(300, int(max_chars))
    if len(text) <= limit:
        return text

    lines = text.splitlines()
    tlow = (tool_name or "").strip().lower()

    # Keep important signal lines for errors, tracebacks, or test assertions
    signal_lines: List[str] = []
    if is_error or tlow in ("bash", "run_command", "run_tests", "shell"):
        sig_pat = re.compile(
            r"(error|exception|traceback|failed|assert|exit=\d+|\d+\s+passed|\d+\s+failed|TS\d{4}|syntax)",
            re.IGNORECASE,
        )
        for ln in lines:
            if sig_pat.search(ln) and ln not in signal_lines:
                signal_lines.append(ln.strip()[:220])
                if len(signal_lines) >= 8:
                    break

    head_budget = int(limit * 0.52)
    tail_budget = int(limit * 0.28)
    head_txt = text[:head_budget].rstrip()
    tail_txt = text[-tail_budget:].lstrip() if tail_budget > 0 else ""

    summary_parts: List[str] = [
        f"[Summarized `{tool_name}` output: {len(text)} chars / {len(lines)} lines trimmed to <= {limit} chars before history]"
    ]
    if signal_lines:
        summary_parts.append("Key signals:\n- " + "\n- ".join(signal_lines))
    summary_parts.append("Head:\n" + head_txt)
    if tail_txt and tail_txt not in head_txt:
        summary_parts.append("Tail:\n" + tail_txt)

    combined = "\n\n".join(summary_parts)
    if len(combined) > limit:
        combined = combined[: max(120, limit - 40)].rstrip() + "\n...[trimmed to budget]"
    return combined


# ─── 2. Rare Token-Threshold Compaction Check ────────────────────────────────


def should_trigger_compaction(
    messages: Sequence[Any],
    *,
    is_small_local: bool = False,
    policy: Optional[PromptCachingPolicy] = None,
    config: Optional[Dict[str, Any]] = None,
    min_non_system_messages: int = 8,
) -> Tuple[bool, int, int]:
    """
    Decide compaction strictly by prefix token threshold (NEVER turn/round cadence).
    Returns `(should_compact, estimated_tokens, threshold_tokens)`.
    """
    pol = policy or load_prompt_caching_policy(config)
    threshold = pol.compaction_small_local_threshold if is_small_local else pol.compaction_token_threshold
    non_sys = [
        m
        for m in messages
        if (m.get("role") if isinstance(m, Mapping) else getattr(m, "type", "")).lower() != "system"
    ]
    est = estimate_prefix_tokens(messages)
    if len(non_sys) < min_non_system_messages:
        return False, est, threshold
    return est >= threshold, est, threshold


# ─── 3. Model Invariance Lock (No Mid-Session Model Switching) ───────────────


@dataclass
class _SessionModelEntry:
    provider_id: str
    model_name: str
    round_count: int = 0


class SessionModelLock:
    """Enforces fixed `(provider_id, model_name)` once a conversation commits past turn 0."""

    def __init__(self) -> None:
        self._sessions: Dict[str, _SessionModelEntry] = {}

    def lock(self, session_id: str, provider_id: str, model_name: str, *, allow_round0_override: bool = False) -> None:
        sid = (session_id or "default").strip()
        pid = (provider_id or "").strip().lower()
        mid = (model_name or "").strip()
        prev = self._sessions.get(sid)
        if prev is None:
            self._sessions[sid] = _SessionModelEntry(provider_id=pid, model_name=mid, round_count=0)
            return
        if prev.model_name == mid and prev.provider_id == pid:
            return
        if allow_round0_override and prev.round_count == 0:
            self._sessions[sid] = _SessionModelEntry(provider_id=pid, model_name=mid, round_count=0)
            return
        raise ValueError(
            f"Mid-session model switch blocked for session={sid} "
            f"({prev.provider_id}/{prev.model_name} -> {pid}/{mid}); "
            "cache is tied to the session model. Delegate subtasks to a subagent with its own prefix."
        )

    def mark_turn_committed(self, session_id: str) -> None:
        sid = (session_id or "default").strip()
        if sid in self._sessions:
            self._sessions[sid].round_count += 1

    def get(self, session_id: str) -> Optional[_SessionModelEntry]:
        return self._sessions.get((session_id or "default").strip())

    def reset(self, session_id: str) -> None:
        self._sessions.pop((session_id or "default").strip(), None)


# ─── 4. Fixed Per-Session Tool Catalog + Deferred On-Demand Tool Loading ─────


class SessionToolCatalog:
    """
    Keeps session `[tools]` fixed byte-for-byte after session start.
    When tool counts exceed threshold on supporting providers (Anthropic), marks non-core tools
    with `defer_loading: True` + includes tool-search tool so new tools load in history tail,
    NEVER altering `[tools]`.
    """

    def __init__(
        self,
        tools: Sequence[Any],
        *,
        provider_id: str = "",
        core_tool_names: Optional[Sequence[str]] = None,
        policy: Optional[PromptCachingPolicy] = None,
    ) -> None:
        self._policy = policy or load_prompt_caching_policy()
        self._provider_id = provider_id
        self._frozen_tools: List[Any] = sort_tools_deterministically(tools)
        self._core_names = {
            str(n).strip().lower()
            for n in (
                core_tool_names
                or (
                    "read_file",
                    "write_file",
                    "edit_file",
                    "patch_lines",
                    "run_command",
                    "bash",
                    "grep",
                    "list_dir",
                    "todo_write",
                )
            )
        }
        self._tool_schemas = [_extract_tool_schema(t) for t in self._frozen_tools]
        self._frozen_names = tuple(s["name"] for s in self._tool_schemas)
        self._deferred_wire_tools, self._deferred_names = self._build_wire_catalog()

    def _build_wire_catalog(self) -> Tuple[List[Dict[str, Any]], Tuple[str, ...]]:
        spec = get_provider_cache_spec(self._provider_id)
        if not spec.supports_deferred_tools or len(self._tool_schemas) <= self._policy.deferred_tool_threshold:
            return [copy.deepcopy(s) for s in self._tool_schemas], ()

        wire: List[Dict[str, Any]] = []
        deferred: List[str] = []
        if spec.deferred_tool_search_type:
            wire.append(
                {
                    "type": spec.deferred_tool_search_type,
                    "name": "tool_search",
                }
            )
        for schema in self._tool_schemas:
            entry = copy.deepcopy(schema)
            if entry["name"].strip().lower() not in self._core_names:
                entry["defer_loading"] = True
                deferred.append(entry["name"])
            wire.append(entry)
        return wire, tuple(deferred)

    @property
    def tools(self) -> List[Any]:
        return list(self._frozen_tools)

    @property
    def wire_tools(self) -> List[Dict[str, Any]]:
        return [copy.deepcopy(t) for t in self._deferred_wire_tools]

    @property
    def deferred_tool_names(self) -> Tuple[str, ...]:
        return self._deferred_names

    def verify_unchanged(self, candidate_tools: Sequence[Any]) -> bool:
        names = tuple(_extract_tool_schema(t)["name"] for t in sort_tools_deterministically(candidate_tools))
        return names == self._frozen_names

    def search_deferred_tools(self, query: str) -> List[Dict[str, Any]]:
        """Resolve matching deferred tool schemas to append inside message history (preserving `[tools]` prefix)."""
        q = (query or "").strip().lower()
        hits: List[Dict[str, Any]] = []
        for schema in self._tool_schemas:
            name = schema["name"]
            if name not in self._deferred_names:
                continue
            hay = f"{name} {schema.get('description', '')}".lower()
            if not q or any(tok in hay for tok in q.split()):
                hits.append(copy.deepcopy(schema))
        return hits[:8]


# ─── 5 & 6. Cost-Guarded Keep-Alive, Pre-Warm & Shared-Prefix Subagent Fanout ─


@dataclass
class KeepAliveCostDecision:
    allowed: bool
    reason: str
    estimated_ping_cost_usd: float
    single_miss_surcharge_usd: float
    cumulative_idle_cost_usd: float


def evaluate_keep_alive_cost_guard(
    *,
    provider_id: str,
    model_name: str,
    prefix_tokens: int,
    idle_seconds: float,
    pings_used: int,
    cumulative_idle_cost_usd: float,
    ttl_seconds: int,
    policy: PromptCachingPolicy,
    is_typing_prewarm: bool = False,
) -> KeepAliveCostDecision:
    """
    Ensure idle keep-alive / pre-warm NEVER costs more than the cache-miss write surcharge it prevents.
    All prices & minimum token floors come strictly from verified `cache_config.py`.
    """
    if not policy.is_enabled_for(provider_id):
        return KeepAliveCostDecision(False, "caching_disabled_for_provider", 0.0, 0.0, cumulative_idle_cost_usd)

    spec = get_provider_cache_spec(provider_id)
    mspec = lookup_model_cache_spec(provider_id, model_name)
    if not mspec.supports_caching:
        return KeepAliveCostDecision(False, "model_does_not_support_caching", 0.0, 0.0, cumulative_idle_cost_usd)

    min_floor = policy.min_tokens_floor_override if policy.min_tokens_floor_override is not None else mspec.min_cache_tokens
    if min_floor > 0 and prefix_tokens < min_floor:
        return KeepAliveCostDecision(False, f"below_min_cache_tokens:{prefix_tokens}<{min_floor}", 0.0, 0.0, cumulative_idle_cost_usd)

    if pings_used >= policy.max_keep_alive_pings_per_idle and not is_typing_prewarm:
        return KeepAliveCostDecision(False, "max_keep_alive_pings_reached", 0.0, 0.0, cumulative_idle_cost_usd)

    read_price_per_m = (
        mspec.cache_read_per_1m
        if mspec.cache_read_per_1m is not None
        else mspec.input_per_1m * (mspec.cache_read_multiplier if mspec.cache_read_multiplier is not None else 1.0)
    )
    ping_output_tokens = 0 if spec.supports_prewarm_zero_tokens else 1
    ping_cost = (prefix_tokens / 1_000_000.0) * read_price_per_m + (ping_output_tokens / 1_000_000.0) * mspec.output_per_1m

    # Surcharge incurred if prefix expires and gets re-written vs read-hit on next turn
    write_mult = mspec.cache_write_1h_multiplier if ttl_seconds >= 3600 else mspec.cache_write_5m_multiplier
    write_price_per_m = mspec.input_per_1m * write_mult
    miss_surcharge = max(0.0, (prefix_tokens / 1_000_000.0) * (write_price_per_m - read_price_per_m))

    # For free local Ollama, KV keep-alive refresh costs $0 and saves VRAM reload latency
    if mspec.input_per_1m == 0.0 and spec.provider_id == "ollama":
        if is_typing_prewarm or idle_seconds >= ttl_seconds * policy.keep_alive_cooldown_fraction:
            return KeepAliveCostDecision(True, "ollama_free_kv_keep_alive", 0.0, 0.0, cumulative_idle_cost_usd)
        return KeepAliveCostDecision(False, "cooldown_not_reached", 0.0, 0.0, cumulative_idle_cost_usd)

    if miss_surcharge <= 0.0:
        return KeepAliveCostDecision(False, "no_cache_savings_delta", ping_cost, miss_surcharge, cumulative_idle_cost_usd)

    # First-time typing pre-warm only writes once (1.25x or 1.0x) right before submission — guard against repeated fires
    if is_typing_prewarm:
        if pings_used >= 1 and idle_seconds < ttl_seconds * 0.5:
            return KeepAliveCostDecision(False, "typing_prewarm_cooldown_active", ping_cost, miss_surcharge, cumulative_idle_cost_usd)
        return KeepAliveCostDecision(True, "typing_prewarm_allowed", round(ping_cost, 8), round(miss_surcharge, 8), cumulative_idle_cost_usd)

    # Keep-alive must be strictly within budget AND close to TTL expiry
    budget_cap = miss_surcharge * policy.max_keep_alive_cost_fraction
    if (cumulative_idle_cost_usd + ping_cost) > budget_cap:
        return KeepAliveCostDecision(False, "cost_guard_budget_exceeded", round(ping_cost, 8), round(miss_surcharge, 8), cumulative_idle_cost_usd)

    if idle_seconds >= ttl_seconds:
        return KeepAliveCostDecision(False, "ttl_already_expired", round(ping_cost, 8), round(miss_surcharge, 8), cumulative_idle_cost_usd)

    if idle_seconds < ttl_seconds * policy.keep_alive_cooldown_fraction:
        return KeepAliveCostDecision(False, "cooldown_not_reached", round(ping_cost, 8), round(miss_surcharge, 8), cumulative_idle_cost_usd)

    return KeepAliveCostDecision(True, "keep_alive_allowed", round(ping_cost, 8), round(miss_surcharge, 8), round(cumulative_idle_cost_usd, 8))


@dataclass
class _SessionCacheClock:
    provider_id: str
    model_name: str
    prefix_hash: str
    prefix_tokens: int
    ttl_seconds: int
    last_request_started_at: float = 0.0
    last_response_finished_at: float = 0.0
    warmed_prefix_keys: set[str] = field(default_factory=set)
    idle_pings_used: int = 0
    cumulative_idle_cost_usd: float = 0.0


class SessionCacheCoordinator:
    """
    Coordinates session-start pre-warm, compaction re-warm, sequential subagent fanout gate,
    and cost-guarded idle keep-alive/typing pre-warm without placing provider logic in loops.
    """

    def __init__(self, *, now_fn: Callable[[], float] = time.monotonic) -> None:
        self._now = now_fn
        self._clocks: Dict[str, _SessionCacheClock] = {}
        self.model_lock = SessionModelLock()
        self._warm_locks: Dict[str, asyncio.Lock] = {}

    def _get_lock(self, key: str) -> asyncio.Lock:
        if key not in self._warm_locks:
            self._warm_locks[key] = asyncio.Lock()
        return self._warm_locks[key]

    def record_turn_start(
        self,
        session_id: str,
        *,
        provider_id: str,
        model_name: str,
        prefix_hash: str,
        prefix_tokens: int,
        policy: Optional[PromptCachingPolicy] = None,
        long_idle_expected: bool = False,
        shared_prefix: bool = False,
    ) -> None:
        pol = policy or load_prompt_caching_policy()
        spec = get_provider_cache_spec(provider_id)
        ttl_str = pol.resolve_ttl(spec, long_idle_expected=long_idle_expected, shared_multi_session=shared_prefix)
        ttl_sec = ttl_to_seconds(ttl_str)
        now = self._now()
        sid = (session_id or "default").strip()
        prev = self._clocks.get(sid)
        warmed = set(prev.warmed_prefix_keys) if prev else set()
        if prev and prev.prefix_hash != prefix_hash:
            warmed.clear()
        self._clocks[sid] = _SessionCacheClock(
            provider_id=provider_id,
            model_name=model_name,
            prefix_hash=prefix_hash,
            prefix_tokens=prefix_tokens,
            ttl_seconds=ttl_sec,
            last_request_started_at=now,
            last_response_finished_at=prev.last_response_finished_at if prev else 0.0,
            warmed_prefix_keys=warmed,
            idle_pings_used=0,
            cumulative_idle_cost_usd=0.0,
        )

    def record_turn_complete(self, session_id: str, *, prefix_key: Optional[str] = None) -> float:
        """
        Mark generation completion and return generation elapsed seconds (generation time
        counts against the TTL, so effective remaining TTL starts counting from request start!).
        """
        now = self._now()
        clk = self._clocks.get((session_id or "default").strip())
        if not clk:
            return 0.0
        clk.last_response_finished_at = now
        if prefix_key:
            clk.warmed_prefix_keys.add(prefix_key)
        elif clk.prefix_hash:
            clk.warmed_prefix_keys.add(clk.prefix_hash)
        return max(0.0, now - clk.last_request_started_at)

    def is_prefix_warm(self, session_id: str, prefix_hash: str) -> bool:
        clk = self._clocks.get((session_id or "default").strip())
        if not clk or prefix_hash not in clk.warmed_prefix_keys:
            return False
        elapsed_since_start = self._now() - clk.last_request_started_at
        return elapsed_since_start < clk.ttl_seconds

    async def aprewarm_prefix(
        self,
        *,
        session_id: str,
        provider_id: str,
        model_name: str,
        bundle: PromptBundle,
        invoke_prewarm_fn: Optional[Callable[[Dict[str, Any]], Awaitable[Any]]] = None,
        config: Optional[Dict[str, Any]] = None,
        policy: Optional[PromptCachingPolicy] = None,
        force: bool = False,
        reason: str = "session_start",
    ) -> Dict[str, Any]:
        """
        Pre-warm static prefix (`max_tokens=0` where provider supports zero-token generation,
        else `max_tokens=1`) sequentially and await response completion before callers fan out.
        """
        pol = policy or load_prompt_caching_policy(config)
        if not pol.is_enabled_for(provider_id):
            return {"prewarmed": False, "reason": "caching_disabled"}

        spec = get_provider_cache_spec(provider_id)
        mspec = lookup_model_cache_spec(provider_id, model_name)
        prefix_hash = bundle.segment_hashes.get("system", "") + ":" + bundle.segment_hashes.get("tools", "")
        est_tokens = estimate_prefix_tokens(bundle.to_dict_messages(), bundle.tools)
        min_floor = pol.min_tokens_floor_override if pol.min_tokens_floor_override is not None else mspec.min_cache_tokens
        if not force and min_floor > 0 and est_tokens < min_floor:
            return {
                "prewarmed": False,
                "reason": f"below_min_cache_tokens:{est_tokens}<{min_floor}",
                "estimated_tokens": est_tokens,
            }

        lock = self._get_lock(f"{session_id}:{prefix_hash}")
        async with lock:
            if not force and self.is_prefix_warm(session_id, prefix_hash):
                return {"prewarmed": False, "reason": "already_warm", "prefix_hash": prefix_hash}

            plan = apply_cache_strategy(
                provider_id=provider_id,
                model_name=model_name,
                messages=bundle.to_dict_messages(),
                tools=[_extract_tool_schema(t) for t in bundle.tools] if bundle.tools else None,
                policy=pol,
                session_id=session_id,
                prefix_hash=bundle.segment_hashes.get("system"),
                shared_prefix=True,
            )
            max_tok = 0 if spec.supports_prewarm_zero_tokens else 1
            payload = {
                "provider_id": provider_id,
                "model_name": model_name,
                "messages": plan.messages,
                "tools": plan.tools,
                "bundle": bundle,
                "max_tokens": max_tok,
                "stream": False,
                "invoke_kwargs": dict(plan.invoke_kwargs),
                "reason": reason,
                "prefix_hash": prefix_hash,
            }
            self.record_turn_start(
                session_id,
                provider_id=provider_id,
                model_name=model_name,
                prefix_hash=prefix_hash,
                prefix_tokens=est_tokens,
                policy=pol,
                shared_prefix=True,
            )
            if invoke_prewarm_fn is not None:
                try:
                    await invoke_prewarm_fn(payload)
                except Exception as exc:
                    if max_tok == 0:
                        payload["max_tokens"] = 1
                        await invoke_prewarm_fn(payload)
                    else:
                        logger.warning("PromptCaching[%s] prewarm failed (%s): %s", provider_id, reason, exc)
                        return {"prewarmed": False, "reason": f"prewarm_error:{exc}"}
            self.record_turn_complete(session_id, prefix_key=prefix_hash)
            logger.info(
                "PromptCaching[%s] prewarmed prefix_hash=%s est_tokens=%d max_tokens=%d reason=%s",
                provider_id,
                prefix_hash[:12],
                est_tokens,
                payload["max_tokens"],
                reason,
            )
            return {
                "prewarmed": True,
                "reason": reason,
                "max_tokens": payload["max_tokens"],
                "estimated_tokens": est_tokens,
                "prefix_hash": prefix_hash,
            }

    async def maybe_keep_alive(
        self,
        *,
        session_id: str,
        bundle: PromptBundle,
        invoke_ping_fn: Optional[Callable[[Dict[str, Any]], Awaitable[Any]]] = None,
        is_typing_prewarm: bool = False,
        config: Optional[Dict[str, Any]] = None,
        policy: Optional[PromptCachingPolicy] = None,
    ) -> KeepAliveCostDecision:
        """Execute idle keep-alive / typing pre-warm only if cost guard explicitly approves it."""
        pol = policy or load_prompt_caching_policy(config)
        sid = (session_id or "default").strip()
        clk = self._clocks.get(sid)
        if not clk:
            return KeepAliveCostDecision(False, "session_not_initialized", 0.0, 0.0, 0.0)
        if not is_typing_prewarm and not pol.enable_keep_alive:
            return KeepAliveCostDecision(False, "keep_alive_disabled_by_policy", 0.0, 0.0, clk.cumulative_idle_cost_usd)
        if is_typing_prewarm and not pol.prewarm_on_typing:
            return KeepAliveCostDecision(False, "typing_prewarm_disabled", 0.0, 0.0, clk.cumulative_idle_cost_usd)

        # Generation time counts against TTL -> elapsed is measured from last_request_started_at!
        elapsed = max(0.0, self._now() - clk.last_request_started_at)
        decision = evaluate_keep_alive_cost_guard(
            provider_id=clk.provider_id,
            model_name=clk.model_name,
            prefix_tokens=clk.prefix_tokens,
            idle_seconds=elapsed,
            pings_used=clk.idle_pings_used,
            cumulative_idle_cost_usd=clk.cumulative_idle_cost_usd,
            ttl_seconds=clk.ttl_seconds,
            policy=pol,
            is_typing_prewarm=is_typing_prewarm,
        )
        if not decision.allowed:
            return decision

        res = await self.aprewarm_prefix(
            session_id=sid,
            provider_id=clk.provider_id,
            model_name=clk.model_name,
            bundle=bundle,
            invoke_prewarm_fn=invoke_ping_fn,
            policy=pol,
            force=True,
            reason="typing_prewarm" if is_typing_prewarm else "idle_keep_alive",
        )
        if res.get("prewarmed"):
            clk.idle_pings_used += 1
            clk.cumulative_idle_cost_usd = round(clk.cumulative_idle_cost_usd + decision.estimated_ping_cost_usd, 8)
            decision.cumulative_idle_cost_usd = clk.cumulative_idle_cost_usd
        return decision

    async def afanout_subagents(
        self,
        *,
        session_id: str,
        provider_id: str,
        model_name: str,
        shared_system: str,
        shared_tools: Sequence[Any],
        subtasks: Sequence[str],
        worker_fn: Callable[[int, PromptBundle], Awaitable[Any]],
        stable_context: str = "",
        prewarm_fn: Optional[Callable[[Dict[str, Any]], Awaitable[Any]]] = None,
        policy: Optional[PromptCachingPolicy] = None,
        config: Optional[Dict[str, Any]] = None,
    ) -> List[Any]:
        """
        Fan out parallel subagents sharing one identical `(tools, system, stable_context)` prefix:
        1. Build canonical sorted tools & static system once (`Phase 1` invariant).
        2. Sequentially pre-warm the shared prefix once & AWAIT response start/completion
           before launching concurrent tasks (prevents N parallel cold write misses!).
        3. Execute all subagent bundles concurrently via `asyncio.gather`.
        """
        if not subtasks:
            return []
        from .cache_observability import observability_scope

        pol = policy or load_prompt_caching_policy(config)
        frozen_tools = sort_tools_deterministically(shared_tools)

        warm_bundle = PromptBuilder.build(
            system=shared_system,
            stable_context=stable_context,
            tools=frozen_tools,
            user_input="Initialize shared subagent workspace context.",
        )
        with observability_scope(session_id=f"{session_id}:subagent_shared", task_id=session_id):
            if len(subtasks) > 1 or pol.enable_prewarm:
                await self.aprewarm_prefix(
                    session_id=f"{session_id}:subagent_shared",
                    provider_id=provider_id,
                    model_name=model_name,
                    bundle=warm_bundle,
                    invoke_prewarm_fn=prewarm_fn,
                    policy=pol,
                    force=bool(prewarm_fn is not None and not self.is_prefix_warm(f"{session_id}:subagent_shared", warm_bundle.segment_hashes["system"] + ":" + warm_bundle.segment_hashes["tools"])),
                    reason="subagent_fanout_prewarm",
                )

            bundles = [
                PromptBuilder.build(
                    system=shared_system,
                    stable_context=stable_context,
                    tools=frozen_tools,
                    user_input=task_text,
                    volatile_context=VolatileContext(extra={"subagent_index": str(idx)}),
                )
                for idx, task_text in enumerate(subtasks)
            ]
            return await asyncio.gather(*(worker_fn(idx, b) for idx, b in enumerate(bundles)))


_DEFAULT_COORDINATOR: Optional[SessionCacheCoordinator] = None


def get_default_session_cache_coordinator() -> SessionCacheCoordinator:
    global _DEFAULT_COORDINATOR
    if _DEFAULT_COORDINATOR is None:
        _DEFAULT_COORDINATOR = SessionCacheCoordinator()
    return _DEFAULT_COORDINATOR
