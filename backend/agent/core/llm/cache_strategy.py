"""
Provider Prompt Caching Strategies — Phase 2 (LLM Adapter Layer Only).

Rule 2: All provider-specific prompt caching logic lives HERE in `agent/core/llm/`.
Agent loops (`claude_hook.py`, `coder.py`, `planner.py`, `brain.py`, etc.), tools,
subagents, and UI layers never touch `cache_control`, `prompt_cache_key`, TTLs, or
breakpoint math.

Rule 6: Never log raw prompt contents or secret material. Only structural metrics
(hashes, token estimates, breakpoint counts, TTL names, and model IDs) may be logged.
"""

from __future__ import annotations

import copy
import hashlib
import json
import logging
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from .cache_config import (
    ModelPricingSpec,
    PromptCachingPolicy,
    ProviderCacheSpec,
    get_provider_cache_spec,
    load_prompt_caching_policy,
    lookup_model_cache_spec,
    normalize_provider_key,
)

logger = logging.getLogger("core.llm.cache_strategy")

_TTL_RANK = {"1h": 3600, "60m": 3600, "24h": 86400, "5m": 300, "implicit": 300, "2h": 7200, "disk_managed": 3600}
_INELIGIBLE_BLOCK_TYPES = frozenset({"thinking", "redacted_thinking", "code_execution_tool_result"})


def build_anthropic_cache_control(ttl: str = "5m") -> Dict[str, Any]:
    """Build Anthropic `cache_control` marker omitting default `5m` TTL for maximum transport compatibility."""
    clean_ttl = (ttl or "5m").strip().lower()
    if clean_ttl == "1h":
        return {"type": "ephemeral", "ttl": "1h"}
    return {"type": "ephemeral"}


def _ttl_from_cc(cc: Any) -> str:
    if isinstance(cc, Mapping):
        raw = str(cc.get("ttl") or "5m").strip().lower()
        return "1h" if raw == "1h" else "5m"
    return "5m"


def _sha256_short(text: str, length: int = 24) -> str:
    return hashlib.sha256((text or "").encode("utf-8")).hexdigest()[:length]


def _estimate_chars(messages: Sequence[Any], tools: Sequence[Any]) -> int:
    total = 0
    for t in tools or ():
        if isinstance(t, Mapping):
            total += len(json.dumps(t, sort_keys=True, default=str, ensure_ascii=False))
        else:
            name = getattr(t, "name", "") or ""
            desc = getattr(t, "description", "") or ""
            total += len(str(name)) + len(str(desc)) + 160
    for m in messages or ():
        if isinstance(m, Mapping):
            c = m.get("content", "")
            tc = m.get("tool_calls")
            if tc:
                total += len(json.dumps(tc, default=str, ensure_ascii=False))
        else:
            c = getattr(m, "content", "")
            tc = getattr(m, "tool_calls", None)
            if tc:
                total += len(json.dumps(tc, default=str, ensure_ascii=False))
        if isinstance(c, str):
            total += len(c)
        elif isinstance(c, list):
            for part in c:
                if isinstance(part, Mapping):
                    total += len(str(part.get("text") or part.get("content") or "")) + 24
                else:
                    total += len(str(part))
        elif c is not None:
            total += len(str(c))
    return total


def estimate_prefix_tokens(messages: Sequence[Any], tools: Sequence[Any] = ()) -> int:
    """Fast character-based token estimate (~4 chars/token) used strictly for floor diagnostics."""
    chars = _estimate_chars(messages, tools)
    return max(0, (chars + 3) // 4) if chars > 0 else 0


def _is_langchain_message(msg: Any) -> bool:
    return not isinstance(msg, Mapping) and hasattr(msg, "content") and hasattr(msg, "type")


def _msg_role(msg: Any) -> str:
    if isinstance(msg, Mapping):
        return str(msg.get("role") or "user").strip().lower()
    t = str(getattr(msg, "type", "") or msg.__class__.__name__).lower()
    if "system" in t:
        return "system"
    if "ai" in t or "assistant" in t:
        return "assistant"
    if "tool" in t:
        return "tool"
    return "user"


def _clone_message(msg: Any) -> Any:
    if isinstance(msg, Mapping):
        return copy.deepcopy(dict(msg))
    if hasattr(msg, "model_copy"):
        try:
            return msg.model_copy(update={"content": copy.deepcopy(getattr(msg, "content", ""))})
        except Exception:
            pass
    return copy.deepcopy(msg)


def _content_blocks_for_inspection(content: Any) -> List[Tuple[int, Dict[str, Any]]]:
    """Return `(index, dict_block)` pairs or `[(-1, synthetic)]` when string content is non-empty."""
    if isinstance(content, str):
        return [(-1, {"type": "text", "text": content})] if content.strip() else []
    if isinstance(content, list):
        out: List[Tuple[int, Dict[str, Any]]] = []
        for idx, blk in enumerate(content):
            if isinstance(blk, Mapping):
                out.append((idx, dict(blk)))
            elif isinstance(blk, str) and blk.strip():
                out.append((idx, {"type": "text", "text": blk}))
        return out
    return []


def _is_eligible_block(blk: Mapping[str, Any], forbidden_tool_ids: set[str]) -> bool:
    btype = str(blk.get("type") or "text").strip().lower()
    if btype in _INELIGIBLE_BLOCK_TYPES or btype.startswith("code_execution"):
        return False
    if btype in ("server_tool_use", "tool_use") and str(blk.get("name") or "").startswith("code_execution"):
        return False
    if btype == "tool_result" and str(blk.get("tool_use_id") or "") in forbidden_tool_ids:
        return False
    if btype == "text":
        return bool(str(blk.get("text") or "").strip())
    if btype == "tool_result":
        c = blk.get("content")
        if isinstance(c, str):
            return bool(c.strip())
        return bool(c)
    if btype in ("tool_use", "image", "document"):
        return True
    return False


def _collect_forbidden_tool_ids(messages: Sequence[Any]) -> set[str]:
    bad: set[str] = set()
    for m in messages:
        c = m.get("content") if isinstance(m, Mapping) else getattr(m, "content", None)
        if isinstance(c, list):
            for blk in c:
                if isinstance(blk, Mapping):
                    bt = str(blk.get("type") or "").lower()
                    name = str(blk.get("name") or "")
                    if bt in ("server_tool_use", "tool_use") and name.startswith("code_execution"):
                        tid = str(blk.get("id") or "")
                        if tid:
                            bad.add(tid)
    return bad


def _attach_cc_to_message(msg: Any, cc: Dict[str, Any], forbidden_tool_ids: set[str]) -> Tuple[Any, bool]:
    """Attach `cache_control` to the last eligible non-empty block inside `msg`. Returns `(cloned_msg, ok)`."""
    cloned = _clone_message(msg)
    content = cloned.get("content") if isinstance(cloned, Mapping) else getattr(cloned, "content", None)

    if isinstance(content, str):
        if not content.strip():
            return cloned, False
        blocks: Any = [{"type": "text", "text": content, "cache_control": dict(cc)}]
    elif isinstance(content, list):
        blocks = []
        target_idx = -1
        for idx, blk in enumerate(content):
            if isinstance(blk, Mapping):
                b = copy.deepcopy(dict(blk))
                blocks.append(b)
                if _is_eligible_block(b, forbidden_tool_ids):
                    target_idx = idx
            elif isinstance(blk, str):
                b = {"type": "text", "text": blk}
                blocks.append(b)
                if blk.strip():
                    target_idx = idx
            else:
                blocks.append(copy.deepcopy(blk))
        if target_idx < 0:
            return cloned, False
        blocks[target_idx]["cache_control"] = dict(cc)
    else:
        return cloned, False

    if isinstance(cloned, Mapping):
        cloned["content"] = blocks
    elif hasattr(cloned, "model_copy"):
        try:
            cloned = cloned.model_copy(update={"content": blocks})
        except Exception:
            cloned.content = blocks
    else:
        cloned.content = blocks
    return cloned, True


def sanitize_anthropic_breakpoints(
    messages: List[Any],
    tools: Optional[List[Dict[str, Any]]] = None,
    top_level_cc: Optional[Dict[str, Any]] = None,
    *,
    max_breakpoints: int = 4,
) -> Tuple[List[Any], Optional[List[Dict[str, Any]]], Optional[Dict[str, Any]], int, List[str]]:
    """
    Validate & repair Anthropic breakpoints in exact wire order `[tools] -> [system] -> [messages] -> [top_level_cc]`:
    1. Strip `cache_control` on empty/whitespace text blocks (prevents HTTP 400).
    2. Enforce total active breakpoints (explicit + top-level auto) <= `max_breakpoints` (4).
    3. Enforce monotonic TTL ordering (`1h` strictly at/before `5m` — prevents mixed-TTL HTTP 400).
    """
    notes: List[str] = []
    clean_tools = [copy.deepcopy(t) for t in tools] if tools else None
    clean_msgs = [_clone_message(m) for m in messages]
    clean_auto = dict(top_level_cc) if isinstance(top_level_cc, Mapping) else None

    # Locate every cache_control marker in exact wire order: ("tool", ti), ("msg", mi, bi)
    positions: List[Tuple[str, int, int, str]] = []
    if clean_tools:
        for ti, td in enumerate(clean_tools):
            if isinstance(td, dict) and "cache_control" in td:
                positions.append(("tool", ti, -1, _ttl_from_cc(td["cache_control"])))

    # Walk system messages first, then remaining messages cleanly (preserve Anthropic evaluation order)
    msg_indices = [i for i, m in enumerate(clean_msgs) if _msg_role(m) == "system"] + [
        i for i, m in enumerate(clean_msgs) if _msg_role(m) != "system"
    ]
    for mi in msg_indices:
        m = clean_msgs[mi]
        c = m.get("content") if isinstance(m, Mapping) else getattr(m, "content", None)
        if isinstance(c, list):
            for bi, blk in enumerate(c):
                if isinstance(blk, dict) and "cache_control" in blk:
                    btype = str(blk.get("type") or "text").lower()
                    if (btype == "text" and not str(blk.get("text") or "").strip()) or btype in _INELIGIBLE_BLOCK_TYPES:
                        blk.pop("cache_control", None)
                        notes.append("stripped_ineligible_block_breakpoint")
                        continue
                    positions.append(("msg", mi, bi, _ttl_from_cc(blk["cache_control"])))

    # Enforce hard breakpoint cap <= max_breakpoints (including 1 slot for top_level_cc if present)
    auto_slots = 1 if clean_auto else 0
    max_explicit = max(0, max_breakpoints - auto_slots)
    if len(positions) > max_explicit:
        notes.append(f"pruned_breakpoints:{len(positions)}->{max_explicit}")
        # Keep the earliest prefix anchor (tools/system) AND newest tail anchors cleanly
        keep_indices: set[int] = set()
        if max_explicit >= 1:
            keep_indices.add(0)  # earliest static prefix anchor
        if max_explicit >= 2:
            keep_indices.add(len(positions) - 1)  # latest conversation anchor
        # Fill remaining budget prioritizing system anchor (if at idx 1) then trailing recent bridges
        for idx, pos in enumerate(positions):
            if len(keep_indices) >= max_explicit:
                break
            if pos[0] == "msg" and _msg_role(clean_msgs[pos[1]]) == "system":
                keep_indices.add(idx)
        for idx in range(len(positions) - 1, -1, -1):
            if len(keep_indices) >= max_explicit:
                break
            keep_indices.add(idx)

        new_positions: List[Tuple[str, int, int, str]] = []
        for idx, (kind, i1, i2, ttl_v) in enumerate(positions):
            if idx in keep_indices:
                new_positions.append((kind, i1, i2, ttl_v))
            else:
                if kind == "tool" and clean_tools:
                    clean_tools[i1].pop("cache_control", None)
                elif kind == "msg":
                    mc = clean_msgs[i1].get("content") if isinstance(clean_msgs[i1], Mapping) else getattr(clean_msgs[i1], "content", None)
                    if isinstance(mc, list) and 0 <= i2 < len(mc) and isinstance(mc[i2], dict):
                        mc[i2].pop("cache_control", None)
        positions = new_positions

    # Enforce monotonic TTL ordering: longer TTL (1h) must appear BEFORE shorter TTL (5m)
    min_rank_seen: Optional[int] = None
    repaired_mixed_ttl = False
    for kind, i1, i2, ttl_v in positions:
        rank = _TTL_RANK.get(ttl_v, 300)
        if min_rank_seen is not None and rank > min_rank_seen:
            # Violation: e.g. 5m followed by 1h -> downgrade later breakpoint to 5m so 400 cannot occur
            repaired_cc = build_anthropic_cache_control("5m")
            if kind == "tool" and clean_tools:
                clean_tools[i1]["cache_control"] = repaired_cc
            elif kind == "msg":
                mc = clean_msgs[i1].get("content") if isinstance(clean_msgs[i1], Mapping) else getattr(clean_msgs[i1], "content", None)
                if isinstance(mc, list) and 0 <= i2 < len(mc) and isinstance(mc[i2], dict):
                    mc[i2]["cache_control"] = repaired_cc
            repaired_mixed_ttl = True
        else:
            min_rank_seen = rank if min_rank_seen is None else min(min_rank_seen, rank)

    if clean_auto is not None and min_rank_seen is not None:
        auto_ttl = _ttl_from_cc(clean_auto)
        if _TTL_RANK.get(auto_ttl, 300) > min_rank_seen:
            clean_auto = build_anthropic_cache_control("5m")
            repaired_mixed_ttl = True

    if repaired_mixed_ttl:
        notes.append("normalized_mixed_ttl_monotonic_order")

    total_breakpoints = len(positions) + (1 if clean_auto else 0)
    return clean_msgs, clean_tools, clean_auto, total_breakpoints, notes


@dataclass
class CacheableRequest:
    """Adapter-level view of an outgoing LLM request before provider cache controls are applied."""

    provider_id: str
    model_name: str
    messages: List[Any]
    tools: Optional[List[Dict[str, Any]]] = None
    tools_are_bound: bool = False
    session_id: Optional[str] = None
    prefix_hash: Optional[str] = None
    long_idle_expected: bool = False
    shared_prefix: bool = False
    provider_transport: str = "auto"  # "direct_anthropic" | "bedrock" | "openrouter" | "openai" | "gemini" | "ollama" | "auto"
    cached_content_handle: Optional[str] = None


@dataclass
class CachedRequestPlan:
    """Adapter output containing provider-decorated messages/tools/kwargs plus structural telemetry."""

    applied: bool
    provider_id: str
    model_name: str
    strategy_name: str
    effective_ttl: str
    messages: List[Any]
    tools: Optional[List[Dict[str, Any]]] = None
    invoke_kwargs: Dict[str, Any] = field(default_factory=dict)
    model_init_kwargs: Dict[str, Any] = field(default_factory=dict)
    breakpoints_placed: int = 0
    estimated_prefix_tokens: int = 0
    below_min_cache_tokens: bool = False
    diagnostics: List[str] = field(default_factory=list)


class CacheStrategy(ABC):
    """Per-provider caching strategy interface living strictly inside `agent/core/llm/`."""

    strategy_name: str = "base"

    @abstractmethod
    def apply(
        self,
        request: CacheableRequest,
        spec: ProviderCacheSpec,
        model_spec: ModelPricingSpec,
        policy: PromptCachingPolicy,
    ) -> CachedRequestPlan:
        """Apply documented provider prompt caching without mutating semantic prompt text."""


class DisabledCacheStrategy(CacheStrategy):
    strategy_name = "disabled"

    def apply(
        self,
        request: CacheableRequest,
        spec: ProviderCacheSpec,
        model_spec: ModelPricingSpec,
        policy: PromptCachingPolicy,
    ) -> CachedRequestPlan:
        est = estimate_prefix_tokens(request.messages, request.tools or ())
        return CachedRequestPlan(
            applied=False,
            provider_id=request.provider_id,
            model_name=request.model_name,
            strategy_name=self.strategy_name,
            effective_ttl="none",
            messages=[_clone_message(m) for m in request.messages],
            tools=[copy.deepcopy(t) for t in request.tools] if request.tools else None,
            estimated_prefix_tokens=est,
            below_min_cache_tokens=False,
            diagnostics=["caching_disabled_by_policy"],
        )


def _count_eligible_blocks_in_msg(msg: Any, forbidden_tool_ids: set[str]) -> int:
    c = msg.get("content") if isinstance(msg, Mapping) else getattr(msg, "content", None)
    if isinstance(c, str):
        return 1 if c.strip() else 0
    if isinstance(c, list):
        return sum(1 for blk in c if isinstance(blk, Mapping) and _is_eligible_block(blk, forbidden_tool_ids))
    return 0


class AnthropicCacheStrategy(CacheStrategy):
    """
    Anthropic Messages API strategy:
    - Main loop automatic caching via top-level `cache_control` (direct Anthropic API).
    - Explicit prefix breakpoint at end of `[tools + system]` (or `[tools]` when `shared_prefix` warrants it).
    - 20-block lookback guard: places bridge breakpoints inside long parallel tool-call histories.
    - Hard `<= 4` breakpoint cap and monotonic TTL order guard preventing HTTP 400s.
    - Below `min_cache_tokens` detection + safe non-secret diagnostic log.
    """

    strategy_name = "anthropic"

    def __init__(self, *, allow_top_level_auto: bool = True) -> None:
        self._allow_top_level_auto = allow_top_level_auto

    def apply(
        self,
        request: CacheableRequest,
        spec: ProviderCacheSpec,
        model_spec: ModelPricingSpec,
        policy: PromptCachingPolicy,
    ) -> CachedRequestPlan:
        est_tokens = estimate_prefix_tokens(request.messages, request.tools or ())
        min_floor = (
            policy.min_tokens_floor_override
            if policy.min_tokens_floor_override is not None
            else model_spec.min_cache_tokens
        )
        below_floor = bool(min_floor > 0 and est_tokens < min_floor)
        diagnostics: List[str] = []
        if below_floor:
            diagnostics.append(f"below_min_cache_tokens:{est_tokens}<{min_floor}")
            logger.info(
                "PromptCaching[%s]: est_prefix_tokens=%d is below min_cache_tokens=%d for model=%s "
                "(API will skip caching until prefix crosses threshold).",
                spec.provider_id,
                est_tokens,
                min_floor,
                request.model_name or "default",
            )

        ttl = policy.resolve_ttl(
            spec,
            long_idle_expected=request.long_idle_expected,
            shared_multi_session=request.shared_prefix,
        )
        # System/shared static prefixes stay warm across idle gaps; trailing auto moves every turn at 5m default
        prefix_ttl = ttl if ttl in ("5m", "1h") else "5m"
        auto_ttl = "5m" if (prefix_ttl == "1h" and not request.long_idle_expected) else prefix_ttl
        # Enforce invariant: auto_ttl rank cannot exceed prefix_ttl rank
        if _TTL_RANK.get(auto_ttl, 300) > _TTL_RANK.get(prefix_ttl, 300):
            auto_ttl = prefix_ttl

        msgs = [_clone_message(m) for m in request.messages]
        tools = [copy.deepcopy(t) for t in request.tools] if request.tools else None
        forbidden_ids = _collect_forbidden_tool_ids(msgs)

        use_top_level_auto = bool(
            self._allow_top_level_auto
            and policy.anthropic_automatic_caching
            and request.provider_transport not in ("bedrock", "openrouter")
            and len(msgs) > 0
        )
        top_level_cc = build_anthropic_cache_control(auto_ttl) if use_top_level_auto else None

        max_explicit = max(0, spec.max_breakpoints - (1 if top_level_cc else 0))
        explicit_placed = 0

        sys_indices = [i for i, m in enumerate(msgs) if _msg_role(m) == "system"]
        non_sys_indices = [i for i, m in enumerate(msgs) if _msg_role(m) != "system"]

        # 1. Pin static prefix boundary (`tools` + `system`)
        if policy.anthropic_pin_prefix_breakpoint and explicit_placed < max_explicit:
            prefix_cc = build_anthropic_cache_control(prefix_ttl)
            # Only inject `cache_control` into `tools` when tools are sent in payload (not already baked in bind_tools)
            if tools and not request.tools_are_bound and (not sys_indices or (request.shared_prefix and max_explicit >= 2)):
                last_tool = tools[-1]
                if isinstance(last_tool, dict):
                    last_tool["cache_control"] = dict(prefix_cc)
                    explicit_placed += 1
                    diagnostics.append("bp_tools_end")

            if sys_indices and explicit_placed < max_explicit:
                last_sys_idx = sys_indices[-1]
                updated_sys, ok = _attach_cc_to_message(msgs[last_sys_idx], prefix_cc, forbidden_ids)
                if ok:
                    msgs[last_sys_idx] = updated_sys
                    explicit_placed += 1
                    diagnostics.append("bp_system_end")

        # 2. Lookback-window guard across non-system history (<= spec.lookback_blocks between breakpoints)
        remaining_slots = max_explicit - explicit_placed
        if remaining_slots > 0 and non_sys_indices:
            lookback_stride = max(4, (spec.lookback_blocks or 20) - 2)
            # Count total eligible blocks across non-system turns
            block_counts = [(mi, _count_eligible_blocks_in_msg(msgs[mi], forbidden_ids)) for mi in non_sys_indices]
            total_hist_blocks = sum(cnt for _, cnt in block_counts)

            if not use_top_level_auto:
                # Non-direct transports (Bedrock/OpenRouter) need explicit breakpoint on the last eligible block
                for mi, cnt in reversed(block_counts):
                    if cnt > 0 and remaining_slots > 0:
                        updated_m, ok = _attach_cc_to_message(
                            msgs[mi], build_anthropic_cache_control(auto_ttl), forbidden_ids
                        )
                        if ok:
                            msgs[mi] = updated_m
                            remaining_slots -= 1
                            diagnostics.append("bp_explicit_tail")
                            break

            if total_hist_blocks > (spec.lookback_blocks or 20) and remaining_slots > 0:
                running = 0
                for mi, cnt in block_counts[:-1]:
                    running += cnt
                    if running >= lookback_stride and remaining_slots > 0:
                        updated_m, ok = _attach_cc_to_message(
                            msgs[mi], build_anthropic_cache_control(auto_ttl), forbidden_ids
                        )
                        if ok:
                            msgs[mi] = updated_m
                            remaining_slots -= 1
                            running = 0
                            diagnostics.append(f"bp_lookback_bridge@{mi}")

        clean_msgs, clean_tools, clean_auto, total_bps, sanitize_notes = sanitize_anthropic_breakpoints(
            msgs,
            tools,
            top_level_cc,
            max_breakpoints=spec.max_breakpoints,
        )
        diagnostics.extend(sanitize_notes)

        invoke_kwargs: Dict[str, Any] = {}
        model_init_kwargs: Dict[str, Any] = {}
        if clean_auto is not None:
            invoke_kwargs["cache_control"] = clean_auto

        return CachedRequestPlan(
            applied=True,
            provider_id=request.provider_id,
            model_name=request.model_name,
            strategy_name=self.strategy_name,
            effective_ttl=ttl,
            messages=clean_msgs,
            tools=clean_tools,
            invoke_kwargs=invoke_kwargs,
            model_init_kwargs=model_init_kwargs,
            breakpoints_placed=total_bps,
            estimated_prefix_tokens=est_tokens,
            below_min_cache_tokens=below_floor,
            diagnostics=diagnostics,
        )


class OpenRouterCacheStrategy(CacheStrategy):
    """OpenRouter routes Anthropic models with block-level `cache_control` and uses automatic prefix elsewhere."""

    strategy_name = "openrouter"

    def apply(
        self,
        request: CacheableRequest,
        spec: ProviderCacheSpec,
        model_spec: ModelPricingSpec,
        policy: PromptCachingPolicy,
    ) -> CachedRequestPlan:
        low_model = (request.model_name or "").lower()
        if "claude" in low_model or "anthropic" in low_model:
            or_req = CacheableRequest(
                provider_id="anthropic",
                model_name=request.model_name,
                messages=request.messages,
                tools=request.tools,
                session_id=request.session_id,
                prefix_hash=request.prefix_hash,
                long_idle_expected=request.long_idle_expected,
                shared_prefix=request.shared_prefix,
                provider_transport="openrouter",
            )
            plan = AnthropicCacheStrategy(allow_top_level_auto=False).apply(
                or_req,
                get_provider_cache_spec("anthropic"),
                lookup_model_cache_spec("anthropic", request.model_name),
                policy,
            )
            plan.provider_id = request.provider_id
            plan.strategy_name = self.strategy_name
            plan.diagnostics.append("openrouter_anthropic_passthrough")
            return plan

        return AutomaticPrefixCacheStrategy(strategy_name=self.strategy_name).apply(request, spec, model_spec, policy)


class OpenAICacheStrategy(CacheStrategy):
    """
    OpenAI strategy:
    - Automatic >=1024-token prefix caching with deterministic non-secret `prompt_cache_key`.
    - Pre-5.6 models: `prompt_cache_key` + optional `prompt_cache_retention` (`24h` when extended).
    - GPT-5.6+ family: `prompt_cache_options` dict support alongside key/retention.
    """

    strategy_name = "openai"

    def apply(
        self,
        request: CacheableRequest,
        spec: ProviderCacheSpec,
        model_spec: ModelPricingSpec,
        policy: PromptCachingPolicy,
    ) -> CachedRequestPlan:
        est_tokens = estimate_prefix_tokens(request.messages, request.tools or ())
        min_floor = (
            policy.min_tokens_floor_override
            if policy.min_tokens_floor_override is not None
            else model_spec.min_cache_tokens
        )
        below_floor = bool(min_floor > 0 and est_tokens < min_floor)
        diagnostics: List[str] = []
        if below_floor:
            diagnostics.append(f"below_min_cache_tokens:{est_tokens}<{min_floor}")
            logger.info(
                "PromptCaching[openai]: est_prefix_tokens=%d < min_cache_tokens=%d for model=%s.",
                est_tokens,
                min_floor,
                request.model_name or "default",
            )

        seed = request.session_id or request.prefix_hash or f"{request.model_name}"
        cache_key = f"shilpi:{_sha256_short(seed)}"
        ttl_req = policy.ttl_policy.strip().lower()
        use_24h = (
            policy.openai_prompt_cache_retention == "24h"
            or (ttl_req == "1h" and (request.long_idle_expected or request.shared_prefix))
        )

        low_model = (request.model_name or "").lower()
        invoke_kwargs: Dict[str, Any] = {}
        model_init_kwargs: Dict[str, Any] = {}

        if "gpt-5.6" in low_model or "gpt-5-6" in low_model:
            opts: Dict[str, Any] = {"mode": policy.openai_prompt_cache_mode if policy.openai_prompt_cache_mode in ("implicit", "explicit") else "implicit"}
            if use_24h:
                opts["ttl"] = "24h"
            invoke_kwargs["prompt_cache_options"] = opts
            model_init_kwargs["prompt_cache_options"] = dict(opts)
            effective_ttl = opts.get("ttl", "5-10m_inactivity")
            diagnostics.append("openai_gpt56_prompt_cache_options")
        else:
            model_kwargs: Dict[str, Any] = {"prompt_cache_key": cache_key}
            if use_24h and "gpt-4.1" in low_model:
                model_kwargs["prompt_cache_retention"] = "24h"
                effective_ttl = "24h"
            else:
                effective_ttl = "5-10m_inactivity"
            invoke_kwargs.update(model_kwargs)
            model_init_kwargs["model_kwargs"] = dict(model_kwargs)
            diagnostics.append("openai_prompt_cache_key")

        return CachedRequestPlan(
            applied=True,
            provider_id=request.provider_id,
            model_name=request.model_name,
            strategy_name=self.strategy_name,
            effective_ttl=effective_ttl,
            messages=[_clone_message(m) for m in request.messages],
            tools=[copy.deepcopy(t) for t in request.tools] if request.tools else None,
            invoke_kwargs=invoke_kwargs,
            model_init_kwargs=model_init_kwargs,
            breakpoints_placed=0,
            estimated_prefix_tokens=est_tokens,
            below_min_cache_tokens=below_floor,
            diagnostics=diagnostics,
        )


class GeminiCacheStrategy(CacheStrategy):
    """Gemini strategy: relies on verified implicit prefix caching + optional explicit `cached_content` handle."""

    strategy_name = "gemini"

    def apply(
        self,
        request: CacheableRequest,
        spec: ProviderCacheSpec,
        model_spec: ModelPricingSpec,
        policy: PromptCachingPolicy,
    ) -> CachedRequestPlan:
        est_tokens = estimate_prefix_tokens(request.messages, request.tools or ())
        min_floor = (
            policy.min_tokens_floor_override
            if policy.min_tokens_floor_override is not None
            else model_spec.min_cache_tokens
        )
        below_floor = bool(min_floor > 0 and est_tokens < min_floor)
        diagnostics: List[str] = ["gemini_implicit_prefix"]
        if below_floor:
            diagnostics.append(f"below_min_cache_tokens:{est_tokens}<{min_floor}")
            logger.info(
                "PromptCaching[gemini]: est_prefix_tokens=%d < min_cache_tokens=%d for model=%s.",
                est_tokens,
                min_floor,
                request.model_name or "default",
            )

        invoke_kwargs: Dict[str, Any] = {}
        model_init_kwargs: Dict[str, Any] = {}
        handle = request.cached_content_handle or policy.gemini_cached_content
        if handle:
            invoke_kwargs["cached_content"] = handle
            model_init_kwargs["cached_content"] = handle
            effective_ttl = "custom_explicit"
            diagnostics.append("gemini_explicit_cached_content")
        else:
            effective_ttl = "implicit"

        return CachedRequestPlan(
            applied=True,
            provider_id=request.provider_id,
            model_name=request.model_name,
            strategy_name=self.strategy_name,
            effective_ttl=effective_ttl,
            messages=[_clone_message(m) for m in request.messages],
            tools=[copy.deepcopy(t) for t in request.tools] if request.tools else None,
            invoke_kwargs=invoke_kwargs,
            model_init_kwargs=model_init_kwargs,
            breakpoints_placed=0,
            estimated_prefix_tokens=est_tokens,
            below_min_cache_tokens=below_floor,
            diagnostics=diagnostics,
        )


class OllamaCacheStrategy(CacheStrategy):
    """Ollama strategy: preserves VRAM KV prefix slots via configured `keep_alive` TTL."""

    strategy_name = "ollama"

    def apply(
        self,
        request: CacheableRequest,
        spec: ProviderCacheSpec,
        model_spec: ModelPricingSpec,
        policy: PromptCachingPolicy,
    ) -> CachedRequestPlan:
        est_tokens = estimate_prefix_tokens(request.messages, request.tools or ())
        keep_alive = policy.ollama_keep_alive or "5m"
        if policy.ttl_policy in ("1h", "60m") and keep_alive == "5m":
            keep_alive = "60m"
        return CachedRequestPlan(
            applied=True,
            provider_id=request.provider_id,
            model_name=request.model_name,
            strategy_name=self.strategy_name,
            effective_ttl=keep_alive,
            messages=[_clone_message(m) for m in request.messages],
            tools=[copy.deepcopy(t) for t in request.tools] if request.tools else None,
            invoke_kwargs={"keep_alive": keep_alive},
            model_init_kwargs={"keep_alive": keep_alive},
            breakpoints_placed=0,
            estimated_prefix_tokens=est_tokens,
            below_min_cache_tokens=False,
            diagnostics=[f"ollama_keep_alive={keep_alive}"],
        )


class AutomaticPrefixCacheStrategy(CacheStrategy):
    """Implicit prefix strategy for Groq, DeepSeek, and OpenAI-compatible local/cloud endpoints."""

    def __init__(self, strategy_name: str = "automatic_prefix") -> None:
        self.strategy_name = strategy_name

    def apply(
        self,
        request: CacheableRequest,
        spec: ProviderCacheSpec,
        model_spec: ModelPricingSpec,
        policy: PromptCachingPolicy,
    ) -> CachedRequestPlan:
        est_tokens = estimate_prefix_tokens(request.messages, request.tools or ())
        min_floor = (
            policy.min_tokens_floor_override
            if policy.min_tokens_floor_override is not None
            else model_spec.min_cache_tokens
        )
        below_floor = bool(model_spec.supports_caching and min_floor > 0 and est_tokens < min_floor)
        diagnostics: List[str] = [f"implicit_prefix:{spec.provider_id}"]
        if below_floor:
            diagnostics.append(f"below_min_cache_tokens:{est_tokens}<{min_floor}")
            logger.info(
                "PromptCaching[%s]: est_prefix_tokens=%d < min_cache_tokens=%d for model=%s.",
                spec.provider_id,
                est_tokens,
                min_floor,
                request.model_name or "default",
            )
        return CachedRequestPlan(
            applied=True,
            provider_id=request.provider_id,
            model_name=request.model_name,
            strategy_name=self.strategy_name,
            effective_ttl=spec.default_ttl,
            messages=[_clone_message(m) for m in request.messages],
            tools=[copy.deepcopy(t) for t in request.tools] if request.tools else None,
            invoke_kwargs={},
            model_init_kwargs={},
            breakpoints_placed=0,
            estimated_prefix_tokens=est_tokens,
            below_min_cache_tokens=below_floor,
            diagnostics=diagnostics,
        )


def get_cache_strategy(
    provider_id: str,
    model_name: str = "",
    *,
    policy: Optional[PromptCachingPolicy] = None,
) -> CacheStrategy:
    """Resolve the single registered `CacheStrategy` implementation for `(provider_id, model_name)`."""
    if policy is not None and not policy.is_enabled_for(provider_id):
        return DisabledCacheStrategy()
    norm = normalize_provider_key(provider_id)
    if norm == "anthropic":
        return AnthropicCacheStrategy(allow_top_level_auto=True)
    if norm == "openrouter":
        return OpenRouterCacheStrategy()
    if norm == "openai":
        return OpenAICacheStrategy()
    if norm == "gemini":
        return GeminiCacheStrategy()
    if norm == "ollama":
        return OllamaCacheStrategy()
    if norm in ("groq", "deepseek"):
        return AutomaticPrefixCacheStrategy(strategy_name=norm)
    return AutomaticPrefixCacheStrategy(strategy_name="openai_compatible")


def apply_cache_strategy(
    *,
    provider_id: str,
    model_name: str,
    messages: Sequence[Any],
    tools: Optional[Sequence[Dict[str, Any]]] = None,
    tools_are_bound: bool = False,
    config: Optional[Dict[str, Any]] = None,
    policy: Optional[PromptCachingPolicy] = None,
    session_id: Optional[str] = None,
    prefix_hash: Optional[str] = None,
    long_idle_expected: bool = False,
    shared_prefix: bool = False,
    provider_transport: str = "auto",
) -> CachedRequestPlan:
    """Apply active `CacheStrategy` honoring global/per-provider feature-flag kill switches."""
    active_policy = policy or load_prompt_caching_policy(config)
    strategy = get_cache_strategy(provider_id, model_name, policy=active_policy)
    spec = get_provider_cache_spec(provider_id)
    model_spec = lookup_model_cache_spec(provider_id, model_name)
    req = CacheableRequest(
        provider_id=provider_id,
        model_name=model_name,
        messages=list(messages),
        tools=list(tools) if tools else None,
        tools_are_bound=tools_are_bound,
        session_id=session_id,
        prefix_hash=prefix_hash,
        long_idle_expected=long_idle_expected,
        shared_prefix=shared_prefix,
        provider_transport=provider_transport,
    )
    return strategy.apply(req, spec, model_spec, active_policy)


def resolve_model_init_cache_kwargs(
    provider_id: str,
    model_name: str,
    *,
    config: Optional[Dict[str, Any]] = None,
    policy: Optional[PromptCachingPolicy] = None,
    session_id: Optional[str] = None,
    prefix_hash: Optional[str] = None,
) -> Dict[str, Any]:
    """Compute provider client constructor kwargs (`keep_alive`, `prompt_cache_options`, etc.) via `CacheStrategy`."""
    plan = apply_cache_strategy(
        provider_id=provider_id,
        model_name=model_name,
        messages=(),
        tools=None,
        config=config,
        policy=policy,
        session_id=session_id,
        prefix_hash=prefix_hash,
    )
    return dict(plan.model_init_kwargs)


class CachingChatModelWrapper:
    """
    Transparent adapter-layer wrapper around LangChain chat runnables (`raw_llm` / `bound_llm`).

    Lives solely in `agent/core/llm/` so coding/chat loops (`claude_hook`, `coder_node`,
    `planner_node`, etc.) invoke `.invoke` / `.ainvoke` / `.stream` / `.astream` unchanged
    while provider-appropriate cache controls are automatically attached per call.
    """

    def __init__(
        self,
        inner: Any,
        *,
        provider_id: str,
        model_name: str,
        config: Optional[Dict[str, Any]] = None,
        policy: Optional[PromptCachingPolicy] = None,
        tools_snapshot: Optional[List[Dict[str, Any]]] = None,
        tools_are_bound: bool = False,
        provider_transport: str = "auto",
        session_id: Optional[str] = None,
    ) -> None:
        self._inner = inner
        self._provider_id = provider_id
        self._model_name = model_name
        self._config = config
        self._policy = policy
        self._tools_snapshot = tools_snapshot
        self._tools_are_bound = tools_are_bound
        self._provider_transport = provider_transport
        self._session_id = session_id
        self.last_cache_plan: Optional[CachedRequestPlan] = None
        self.last_telemetry: Optional[Any] = None

    def _prepare(self, input_: Any, kwargs: Dict[str, Any]) -> Tuple[Any, Dict[str, Any], Optional[CachedRequestPlan]]:
        if not isinstance(input_, list):
            return input_, kwargs, None
        plan = apply_cache_strategy(
            provider_id=self._provider_id,
            model_name=self._model_name,
            messages=input_,
            tools=self._tools_snapshot,
            tools_are_bound=self._tools_are_bound,
            config=self._config,
            policy=self._policy,
            session_id=self._session_id,
            provider_transport=self._provider_transport,
        )
        self.last_cache_plan = plan
        merged_kwargs = dict(plan.invoke_kwargs)
        # Preserve caller explicit kwargs if supplied
        merged_kwargs.update(kwargs)
        # Do not leak constructor-only keys into runtime invoke unless accepted cleanly
        merged_kwargs.pop("prompt_cache_key", None)
        merged_kwargs.pop("prompt_cache_retention", None)
        if plan.provider_id != "ollama":
            merged_kwargs.pop("keep_alive", None)
        if normalize_provider_key(plan.provider_id) == "gemini" and "max_tokens" in merged_kwargs:
            merged_kwargs.setdefault("max_output_tokens", merged_kwargs.pop("max_tokens"))
        return plan.messages, merged_kwargs, plan

    def _record_telemetry(
        self,
        *,
        plan: Optional[CachedRequestPlan],
        raw_input: Any,
        elapsed_ms: float,
        response_or_usage: Any = None,
        fallback_output_text: str = "",
        started_mono: Optional[float] = None,
    ) -> None:
        if plan is None:
            return
        try:
            from .cache_observability import get_default_cache_observer
            from .session_cache_manager import ttl_to_seconds

            out_txt = fallback_output_text
            if not out_txt and response_or_usage is not None and not isinstance(response_or_usage, dict):
                c = getattr(response_or_usage, "content", "")
                if isinstance(c, list):
                    out_txt = "\n".join(str(p.get("text", "")) for p in c if isinstance(p, dict))
                elif isinstance(c, str):
                    out_txt = c
            fallback_out = max(1, (len(out_txt.strip()) + 3) // 4) if out_txt.strip() else 0
            rec = get_default_cache_observer().record_call(
                provider_id=plan.provider_id,
                model_name=plan.model_name,
                ttl=plan.effective_ttl,
                latency_ms=elapsed_ms,
                messages=raw_input if isinstance(raw_input, list) else (),
                tools=self._tools_snapshot,
                response_or_usage=response_or_usage,
                fallback_input_tokens=plan.estimated_prefix_tokens,
                fallback_output_tokens=fallback_out,
                below_min_cache_tokens=plan.below_min_cache_tokens,
                session_id=self._session_id,
                policy=self._policy or load_prompt_caching_policy(self._config),
                call_started_monotonic=started_mono,
                ttl_seconds=ttl_to_seconds(plan.effective_ttl),
            )
            self.last_telemetry = rec
        except Exception as exc:
            logger.debug("PromptCaching telemetry skipped: %s", exc)

    def invoke(self, input_: Any, config: Optional[Any] = None, **kwargs: Any) -> Any:
        msgs, call_kw, plan = self._prepare(input_, kwargs)
        t0 = time.monotonic()
        res = self._inner.invoke(msgs, config=config, **call_kw) if config is not None else self._inner.invoke(msgs, **call_kw)
        self._record_telemetry(
            plan=plan,
            raw_input=input_,
            elapsed_ms=(time.monotonic() - t0) * 1000.0,
            response_or_usage=res,
            started_mono=t0,
        )
        return res

    async def ainvoke(self, input_: Any, config: Optional[Any] = None, **kwargs: Any) -> Any:
        msgs, call_kw, plan = self._prepare(input_, kwargs)
        t0 = time.monotonic()
        res = (
            await self._inner.ainvoke(msgs, config=config, **call_kw)
            if config is not None
            else await self._inner.ainvoke(msgs, **call_kw)
        )
        self._record_telemetry(
            plan=plan,
            raw_input=input_,
            elapsed_ms=(time.monotonic() - t0) * 1000.0,
            response_or_usage=res,
            started_mono=t0,
        )
        return res

    def stream(self, input_: Any, config: Optional[Any] = None, **kwargs: Any):
        msgs, call_kw, plan = self._prepare(input_, kwargs)
        t0 = time.monotonic()
        last_usage_chunk: Any = None
        chunks_text: List[str] = []
        stream_iter = self._inner.stream(msgs, config=config, **call_kw) if config is not None else self._inner.stream(msgs, **call_kw)
        try:
            for chunk in stream_iter:
                if getattr(chunk, "usage_metadata", None) or getattr(chunk, "response_metadata", None):
                    last_usage_chunk = chunk
                c = getattr(chunk, "content", None)
                if isinstance(c, str) and c:
                    chunks_text.append(c)
                yield chunk
        finally:
            self._record_telemetry(
                plan=plan,
                raw_input=input_,
                elapsed_ms=(time.monotonic() - t0) * 1000.0,
                response_or_usage=last_usage_chunk,
                fallback_output_text="".join(chunks_text),
                started_mono=t0,
            )

    async def astream(self, input_: Any, config: Optional[Any] = None, **kwargs: Any):
        msgs, call_kw, plan = self._prepare(input_, kwargs)
        t0 = time.monotonic()
        last_usage_chunk: Any = None
        chunks_text: List[str] = []
        stream_iter = (
            self._inner.astream(msgs, config=config, **call_kw)
            if config is not None
            else self._inner.astream(msgs, **call_kw)
        )
        try:
            async for chunk in stream_iter:
                if getattr(chunk, "usage_metadata", None) or getattr(chunk, "response_metadata", None):
                    last_usage_chunk = chunk
                c = getattr(chunk, "content", None)
                if isinstance(c, str) and c:
                    chunks_text.append(c)
                yield chunk
        finally:
            self._record_telemetry(
                plan=plan,
                raw_input=input_,
                elapsed_ms=(time.monotonic() - t0) * 1000.0,
                response_or_usage=last_usage_chunk,
                fallback_output_text="".join(chunks_text),
                started_mono=t0,
            )

    def bind_tools(self, tools: Any, **kwargs: Any) -> "CachingChatModelWrapper":
        from .prompt_builder import _extract_tool_schema, sort_tools_deterministically

        ordered = sort_tools_deterministically(tools)
        tool_dicts = [_extract_tool_schema(t) for t in ordered]
        bound = self._inner.bind_tools(ordered, **kwargs)
        return CachingChatModelWrapper(
            bound,
            provider_id=self._provider_id,
            model_name=self._model_name,
            config=self._config,
            policy=self._policy,
            tools_snapshot=tool_dicts,
            tools_are_bound=True,
            provider_transport=self._provider_transport,
            session_id=self._session_id,
        )

    def with_structured_output(self, schema: Any, **kwargs: Any) -> Any:
        structured = self._inner.with_structured_output(schema, **kwargs)
        return CachingChatModelWrapper(
            structured,
            provider_id=self._provider_id,
            model_name=self._model_name,
            config=self._config,
            policy=self._policy,
            tools_snapshot=self._tools_snapshot,
            tools_are_bound=self._tools_are_bound,
            provider_transport=self._provider_transport,
            session_id=self._session_id,
        )

    async def aprewarm(
        self,
        messages: List[Any],
        *,
        policy: Optional[PromptCachingPolicy] = None,
        reason: str = "session_start",
    ) -> Dict[str, Any]:
        """Sequentially pre-warm prefix using provider-supported minimal/zero-token call inside adapter."""
        pol = policy or self._policy or load_prompt_caching_policy(self._config)
        if not pol.is_enabled_for(self._provider_id):
            return {"prewarmed": False, "reason": "caching_disabled"}

        spec = get_provider_cache_spec(self._provider_id)
        mspec = lookup_model_cache_spec(self._provider_id, self._model_name)
        plan = apply_cache_strategy(
            provider_id=self._provider_id,
            model_name=self._model_name,
            messages=messages,
            tools=self._tools_snapshot,
            tools_are_bound=self._tools_are_bound,
            config=self._config,
            policy=pol,
            session_id=self._session_id,
            shared_prefix=True,
            provider_transport=self._provider_transport,
        )
        if plan.below_min_cache_tokens:
            return {
                "prewarmed": False,
                "reason": f"below_min_cache_tokens:{plan.estimated_prefix_tokens}<{mspec.min_cache_tokens}",
            }

        prewarm_kw = dict(plan.invoke_kwargs)
        prewarm_kw.pop("prompt_cache_key", None)
        prewarm_kw.pop("prompt_cache_retention", None)
        if self._provider_id != "ollama":
            prewarm_kw.pop("keep_alive", None)

        max_tok = 0 if spec.supports_prewarm_zero_tokens else 1
        max_tok_key = "max_output_tokens" if normalize_provider_key(self._provider_id) == "gemini" else "max_tokens"
        t0 = time.monotonic()
        prewarm_res: Any = None
        try:
            prewarm_res = await self._inner.ainvoke(plan.messages, **{max_tok_key: max_tok}, **prewarm_kw)
        except Exception:
            if max_tok == 0:
                max_tok = 1
                prewarm_res = await self._inner.ainvoke(plan.messages, **{max_tok_key: 1}, **prewarm_kw)
            else:
                raise
        self._record_telemetry(
            plan=plan,
            raw_input=messages,
            elapsed_ms=(time.monotonic() - t0) * 1000.0,
            response_or_usage=prewarm_res,
            started_mono=t0,
        )
        return {
            "prewarmed": True,
            "reason": reason,
            "max_tokens": max_tok,
            "estimated_tokens": plan.estimated_prefix_tokens,
        }

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)
