"""
Prompt Caching Observability & Miss Diagnosis — Phase 4 (LLM Adapter Layer Only).

Rule 1: Provider pricing multipliers, min-cache thresholds, and documented diagnostics
tooling live strictly in `cache_config.py` (`VERIFIED_ON = "2026-12-03"`).
Rule 2: Observability lives in ONE place inside `agent/core/llm/`. Agent loops,
tools, subagents, and UIs only open `observability_scope(...)` or read summaries.
Rule 6: NEVER log raw prompt text or secret material. Store/log only SHA-256 segment
hashes, structural lengths, token metrics, latencies, costs, and divergence labels.
"""

from __future__ import annotations

import contextlib
import contextvars
import hashlib
import json
import logging
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from threading import Lock
from typing import Any, Dict, Iterator, List, Mapping, Optional, Sequence, Tuple

from .cache_config import (
    PromptCachingPolicy,
    calculate_cost_usd,
    calculate_uncached_cost_usd,
    get_provider_cache_spec,
    load_prompt_caching_policy,
    lookup_model_cache_spec,
    normalize_provider_key,
)

logger = logging.getLogger("core.llm.cache_observability")

_OBS_SESSION_ID: contextvars.ContextVar[str] = contextvars.ContextVar("shilpi_obs_session_id", default="")
_OBS_TASK_ID: contextvars.ContextVar[str] = contextvars.ContextVar("shilpi_obs_task_id", default="")


@contextlib.contextmanager
def observability_scope(
    *,
    session_id: Optional[str] = None,
    task_id: Optional[str] = None,
) -> Iterator[None]:
    """Attach active `(session_id, task_id)` to nested LLM adapter calls cleanly."""
    tok_s = _OBS_SESSION_ID.set((session_id or "").strip()) if session_id is not None else None
    tok_t = _OBS_TASK_ID.set((task_id or "").strip()) if task_id is not None else None
    try:
        yield
    finally:
        if tok_t is not None:
            _OBS_TASK_ID.reset(tok_t)
        if tok_s is not None:
            _OBS_SESSION_ID.reset(tok_s)


def current_observability_scope() -> Tuple[str, str]:
    return _OBS_SESSION_ID.get(), _OBS_TASK_ID.get()


def _sha256_hex(text: str, length: int = 24) -> str:
    return hashlib.sha256((text or "").encode("utf-8")).hexdigest()[:length]


def _int_or_zero(val: Any) -> int:
    try:
        if val is None or isinstance(val, bool):
            return 0
        return max(0, int(val))
    except (TypeError, ValueError):
        return 0


def _strip_cache_control(obj: Any) -> Any:
    """Remove transient `cache_control` markers so moving breakpoints don't look like content edits."""
    if isinstance(obj, Mapping):
        return {k: _strip_cache_control(v) for k, v in obj.items() if k != "cache_control"}
    if isinstance(obj, list):
        return [_strip_cache_control(x) for x in obj]
    return obj


def _msg_to_canonical_dict(msg: Any) -> Dict[str, Any]:
    if isinstance(msg, Mapping):
        role = str(msg.get("role") or msg.get("type") or "user").lower()
        content = _strip_cache_control(msg.get("content", ""))
        entry: Dict[str, Any] = {"role": role, "content": content}
        if msg.get("tool_calls"):
            entry["tool_calls"] = _strip_cache_control(msg["tool_calls"])
        if msg.get("tool_call_id"):
            entry["tool_call_id"] = str(msg["tool_call_id"])
        return entry

    mtype = str(getattr(msg, "type", "") or "").lower()
    role = "system" if "system" in mtype else ("assistant" if mtype in ("ai", "assistant") else ("tool" if "tool" in mtype else "user"))
    content = _strip_cache_control(getattr(msg, "content", ""))
    entry = {"role": role, "content": content}
    tc = getattr(msg, "tool_calls", None)
    if tc:
        entry["tool_calls"] = _strip_cache_control(tc)
    tc_id = getattr(msg, "tool_call_id", None)
    if tc_id:
        entry["tool_call_id"] = str(tc_id)
    return entry


def _canonical_json(obj: Any) -> str:
    return json.dumps(obj, sort_keys=True, default=str, ensure_ascii=False)


def _content_to_text(content: Any) -> str:
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts: List[str] = []
        for blk in content:
            if isinstance(blk, Mapping) and "text" in blk:
                parts.append(str(blk.get("text") or ""))
            else:
                parts.append(str(blk))
        return "\n".join(parts).strip()
    return str(content or "").strip()


@dataclass(frozen=True)
class PromptSegmentSnapshot:
    """Secret-free SHA-256 hashes of every prompt segment `[tools, system, stable_context, history_prefix]`."""

    tools_hash: str
    system_hash: str
    stable_context_hash: str
    history_prefix_hash: str
    history_item_hashes: Tuple[str, ...]
    new_turn_as_history_hash: str = ""
    estimated_prefix_tokens: int = 0

    def to_segment_dict(self) -> Dict[str, str]:
        return {
            "tools": self.tools_hash,
            "system": self.system_hash,
            "stable_context": self.stable_context_hash,
            "history_prefix": self.history_prefix_hash,
        }


def compute_segment_snapshot(
    messages: Sequence[Any] = (),
    tools: Optional[Sequence[Any]] = None,
    *,
    prompt_bundle: Optional[Any] = None,
    estimated_prefix_tokens: int = 0,
) -> PromptSegmentSnapshot:
    """Hash `[tools, system, stable_context, history_prefix]` without mutating inputs or storing raw text."""
    norm_msgs = [_msg_to_canonical_dict(m) for m in (messages or ())]
    sys_msgs = [m for m in norm_msgs if m["role"] == "system"]
    non_sys = [m for m in norm_msgs if m["role"] != "system"]

    if non_sys and non_sys[-1]["role"] == "user":
        history_msgs = non_sys[:-1]
        new_turn_msg: Optional[Dict[str, Any]] = non_sys[-1]
    else:
        history_msgs = non_sys
        new_turn_msg = None

    hist_item_hashes = tuple(_sha256_hex(_canonical_json(m)) for m in history_msgs)
    hist_prefix_hash = _sha256_hex(_canonical_json(history_msgs))
    new_turn_hash = _sha256_hex(_canonical_json(new_turn_msg)) if new_turn_msg is not None else ""

    if prompt_bundle is not None and isinstance(getattr(prompt_bundle, "segment_hashes", None), Mapping):
        sh = prompt_bundle.segment_hashes
        tools_h = str(sh.get("tools") or _sha256_hex("[]"))[:24]
        sys_h = str(sh.get("system") or _sha256_hex(""))[:24]
        stable_h = str(sh.get("stable_context") or _sha256_hex(""))[:24]
        return PromptSegmentSnapshot(
            tools_hash=tools_h,
            system_hash=sys_h,
            stable_context_hash=stable_h,
            history_prefix_hash=hist_prefix_hash,
            history_item_hashes=hist_item_hashes,
            new_turn_as_history_hash=new_turn_hash,
            estimated_prefix_tokens=estimated_prefix_tokens,
        )

    from .prompt_builder import _extract_tool_schema, serialize_tools_deterministically, sort_tools_deterministically

    clean_tools = _strip_cache_control([_extract_tool_schema(t) for t in sort_tools_deterministically(tools or ())])
    tools_serialized = serialize_tools_deterministically(clean_tools) if clean_tools else "[]"
    tools_h = _sha256_hex(tools_serialized)

    combined_sys = "\n\n".join(filter(None, (_content_to_text(m.get("content")) for m in sys_msgs))).strip()
    stable_marker = "\n\n## Project Context"
    if stable_marker in combined_sys:
        base_sys, stable_part = combined_sys.split(stable_marker, 1)
        sys_txt = base_sys.strip()
        stable_txt = ("## Project Context" + stable_part).strip()
    else:
        sys_txt = combined_sys
        stable_txt = ""

    return PromptSegmentSnapshot(
        tools_hash=tools_h,
        system_hash=_sha256_hex(sys_txt),
        stable_context_hash=_sha256_hex(stable_txt),
        history_prefix_hash=hist_prefix_hash,
        history_item_hashes=hist_item_hashes,
        new_turn_as_history_hash=new_turn_hash,
        estimated_prefix_tokens=estimated_prefix_tokens,
    )


@dataclass(frozen=True)
class ExtractedTokenUsage:
    """Provider-normalized token usage including cache write/read breakdown."""

    input_tokens: int
    uncached_input_tokens: int
    cache_write_tokens: int
    cache_write_5m_tokens: int
    cache_write_1h_tokens: int
    cache_read_tokens: int
    output_tokens: int
    usage_source: str = "estimated"
    provider_diagnostics_raw: Dict[str, Any] = field(default_factory=dict)


def _extract_raw_usage_dict(response_or_usage: Any) -> Tuple[Optional[Mapping[str, Any]], Optional[Mapping[str, Any]]]:
    """Return `(langchain_usage_metadata, raw_provider_usage_or_metadata)` cleanly."""
    if response_or_usage is None:
        return None, None
    if isinstance(response_or_usage, Mapping):
        if "usage_metadata" in response_or_usage and isinstance(response_or_usage["usage_metadata"], Mapping):
            lc_u = response_or_usage["usage_metadata"]
            return (lc_u if "input_token_details" in lc_u else None), response_or_usage.get("usage") or response_or_usage
        if isinstance(response_or_usage.get("usage"), Mapping):
            return None, response_or_usage["usage"]
        if isinstance(response_or_usage.get("usageMetadata"), Mapping):
            return None, response_or_usage["usageMetadata"]
        return (response_or_usage if "input_token_details" in response_or_usage else None), response_or_usage

    lc_meta = getattr(response_or_usage, "usage_metadata", None)
    resp_meta = getattr(response_or_usage, "response_metadata", None)
    raw_dict: Optional[Mapping[str, Any]] = None
    if isinstance(resp_meta, Mapping):
        for key in ("usage", "token_usage", "usageMetadata", "usage_metadata"):
            cand = resp_meta.get(key)
            if isinstance(cand, Mapping):
                raw_dict = cand
                break
        if raw_dict is None and any(k in resp_meta for k in ("prompt_eval_count", "eval_count", "prompt_tokens", "input_tokens")):
            raw_dict = resp_meta
    return (lc_meta if isinstance(lc_meta, Mapping) else None), raw_dict


def extract_usage_metrics(
    provider_id: str,
    response_or_usage: Any = None,
    *,
    fallback_input_tokens: int = 0,
    fallback_output_tokens: int = 0,
    ttl: str = "5m",
) -> ExtractedTokenUsage:
    """
    Normalize usage tokens across Anthropic, OpenAI, Gemini, DeepSeek, Groq, OpenRouter, and Ollama.
    Verified rules (`2026-12-03`):
    - Raw Anthropic `usage.input_tokens` counts ONLY uncached tokens AFTER the last breakpoint; total input is
      `input_tokens + cache_creation_input_tokens + cache_read_input_tokens`.
    - LangChain `usage_metadata.input_tokens` already sums total input tokens when `input_token_details` is present.
    - OpenAI / Groq / DeepSeek `prompt_tokens` and Gemini `promptTokenCount` already include cached tokens.
    """
    norm_prov = normalize_provider_key(provider_id)
    lc_meta, raw = _extract_raw_usage_dict(response_or_usage)
    raw_diag: Dict[str, Any] = {}

    if isinstance(raw, Mapping):
        for k in (
            "cache_creation_input_tokens",
            "cache_read_input_tokens",
            "cache_creation",
            "prompt_tokens_details",
            "input_tokens_details",
            "cachedContentTokenCount",
            "cacheTokensDetails",
            "prompt_cache_hit_tokens",
            "prompt_cache_miss_tokens",
            "cache_discount",
            "prompt_eval_count",
            "prompt_eval_duration",
            "eval_duration",
            "load_duration",
        ):
            if k in raw and raw[k] is not None:
                raw_diag[k] = raw[k]

    # 1. Extract cache creation/read breakdown from raw provider dict if present
    raw_c5m = 0
    raw_c1h = 0
    raw_write = 0
    raw_read = 0
    if isinstance(raw, Mapping):
        cc_obj = raw.get("cache_creation")
        if isinstance(cc_obj, Mapping):
            raw_c5m = _int_or_zero(cc_obj.get("ephemeral_5m_input_tokens"))
            raw_c1h = _int_or_zero(cc_obj.get("ephemeral_1h_input_tokens"))
        raw_write = _int_or_zero(raw.get("cache_creation_input_tokens") or raw.get("cache_write_tokens"))
        if raw_write == 0 and (raw_c5m > 0 or raw_c1h > 0):
            raw_write = raw_c5m + raw_c1h

        ptd = raw.get("prompt_tokens_details") or raw.get("input_tokens_details") or {}
        if not isinstance(ptd, Mapping):
            ptd = {}
        raw_read = _int_or_zero(
            raw.get("cache_read_input_tokens")
            or ptd.get("cached_tokens")
            or raw.get("cachedContentTokenCount")
            or raw.get("prompt_cache_hit_tokens")
        )
        if isinstance(raw.get("cache"), Mapping):
            raw_read = max(raw_read, _int_or_zero(raw["cache"].get("read")))
            raw_write = max(raw_write, _int_or_zero(raw["cache"].get("write")))

    # 2. Prefer LangChain normalized `usage_metadata` when `input_token_details` is populated cleanly
    if lc_meta is not None and (
        "input_tokens" in lc_meta or "output_tokens" in lc_meta or "input_token_details" in lc_meta
    ):
        det = lc_meta.get("input_token_details") if isinstance(lc_meta.get("input_token_details"), Mapping) else {}
        cw = max(raw_write, _int_or_zero(det.get("cache_creation")))
        cr = max(raw_read, _int_or_zero(det.get("cache_read")))
        c5m = max(raw_c5m, _int_or_zero(det.get("ephemeral_5m_input_tokens")))
        c1h = max(raw_c1h, _int_or_zero(det.get("ephemeral_1h_input_tokens")))
        if cw > 0 and c5m == 0 and c1h == 0:
            if ttl == "1h":
                c1h = cw
            else:
                c5m = cw
        tot_in = _int_or_zero(lc_meta.get("input_tokens"))
        tot_in = max(tot_in, cw + cr)
        out_tok = _int_or_zero(lc_meta.get("output_tokens"))
        uncached = max(0, tot_in - cw - cr)
        if tot_in > 0 or out_tok > 0:
            return ExtractedTokenUsage(
                input_tokens=tot_in,
                uncached_input_tokens=uncached,
                cache_write_tokens=cw,
                cache_write_5m_tokens=c5m,
                cache_write_1h_tokens=c1h,
                cache_read_tokens=cr,
                output_tokens=out_tok,
                usage_source="langchain_usage_metadata",
                provider_diagnostics_raw=raw_diag,
            )

    # 3. Raw provider JSON formats
    if isinstance(raw, Mapping):
        # Anthropic raw usage (`cache_creation_input_tokens` / `cache_read_input_tokens`, OR `norm_prov == 'anthropic'` with `input_tokens`)
        if (
            "cache_creation_input_tokens" in raw
            or "cache_read_input_tokens" in raw
            or (norm_prov == "anthropic" and "input_tokens" in raw and "prompt_tokens" not in raw)
        ):
            uncached = _int_or_zero(raw.get("input_tokens"))
            c5m = raw_c5m
            c1h = raw_c1h
            if raw_write > 0 and c5m == 0 and c1h == 0:
                if ttl == "1h":
                    c1h = raw_write
                else:
                    c5m = raw_write
            tot_in = uncached + raw_write + raw_read
            out_tok = _int_or_zero(raw.get("output_tokens"))
            return ExtractedTokenUsage(
                input_tokens=tot_in,
                uncached_input_tokens=uncached,
                cache_write_tokens=raw_write,
                cache_write_5m_tokens=c5m,
                cache_write_1h_tokens=c1h,
                cache_read_tokens=raw_read,
                output_tokens=out_tok,
                usage_source="anthropic_usage",
                provider_diagnostics_raw=raw_diag,
            )

        # Gemini `usageMetadata`
        if "promptTokenCount" in raw or "cachedContentTokenCount" in raw or "candidatesTokenCount" in raw:
            tot_in = _int_or_zero(raw.get("promptTokenCount"))
            tot_in = max(tot_in, raw_read)
            out_tok = _int_or_zero(raw.get("candidatesTokenCount"))
            return ExtractedTokenUsage(
                input_tokens=tot_in,
                uncached_input_tokens=max(0, tot_in - raw_read),
                cache_write_tokens=0,
                cache_write_5m_tokens=0,
                cache_write_1h_tokens=0,
                cache_read_tokens=raw_read,
                output_tokens=out_tok,
                usage_source="gemini_usage",
                provider_diagnostics_raw=raw_diag,
            )

        # OpenAI / Groq / DeepSeek / OpenRouter chat completions usage
        if "prompt_tokens" in raw or "input_tokens" in raw or "prompt_cache_hit_tokens" in raw:
            tot_in = _int_or_zero(raw.get("prompt_tokens") or raw.get("input_tokens"))
            tot_in = max(tot_in, raw_read + raw_write)
            out_tok = _int_or_zero(raw.get("completion_tokens") or raw.get("output_tokens"))
            source = "deepseek_usage" if "prompt_cache_hit_tokens" in raw else "openai_usage"
            return ExtractedTokenUsage(
                input_tokens=tot_in,
                uncached_input_tokens=max(0, tot_in - raw_read - raw_write),
                cache_write_tokens=raw_write,
                cache_write_5m_tokens=raw_write if ttl != "1h" else 0,
                cache_write_1h_tokens=raw_write if ttl == "1h" else 0,
                cache_read_tokens=raw_read,
                output_tokens=out_tok,
                usage_source=source,
                provider_diagnostics_raw=raw_diag,
            )

        # Ollama `/api/chat` response (`prompt_eval_count`, `eval_count`, durations)
        if "prompt_eval_count" in raw or "eval_count" in raw:
            tot_in = _int_or_zero(raw.get("prompt_eval_count")) or max(0, int(fallback_input_tokens))
            out_tok = _int_or_zero(raw.get("eval_count")) or max(0, int(fallback_output_tokens))
            return ExtractedTokenUsage(
                input_tokens=tot_in,
                uncached_input_tokens=tot_in,
                cache_write_tokens=0,
                cache_write_5m_tokens=0,
                cache_write_1h_tokens=0,
                cache_read_tokens=0,
                output_tokens=out_tok,
                usage_source="ollama_usage",
                provider_diagnostics_raw=raw_diag,
            )

    est_in = max(0, int(fallback_input_tokens))
    est_out = max(0, int(fallback_output_tokens))
    return ExtractedTokenUsage(
        input_tokens=est_in,
        uncached_input_tokens=est_in,
        cache_write_tokens=0,
        cache_write_5m_tokens=0,
        cache_write_1h_tokens=0,
        cache_read_tokens=0,
        output_tokens=est_out,
        usage_source="estimated",
        provider_diagnostics_raw=raw_diag,
    )


@dataclass(frozen=True)
class MissDiagnosis:
    """Exact segment diff explaining WHERE a cache prefix diverged when a call misses."""

    missed: bool
    reason: str
    diverged_segments: Tuple[str, ...] = ()
    details: Dict[str, Any] = field(default_factory=dict)
    provider_diagnostics_tooling: str = ""


def _diff_segment_snapshots(
    prev: PromptSegmentSnapshot,
    cur: PromptSegmentSnapshot,
) -> Tuple[List[str], Dict[str, Any]]:
    diverged: List[str] = []
    details: Dict[str, Any] = {}

    if cur.tools_hash != prev.tools_hash:
        diverged.append("tools")
        details["tools"] = {"prev": prev.tools_hash, "cur": cur.tools_hash}
    if cur.system_hash != prev.system_hash:
        diverged.append("system")
        details["system"] = {"prev": prev.system_hash, "cur": cur.system_hash}
    if cur.stable_context_hash != prev.stable_context_hash:
        diverged.append("stable_context")
        details["stable_context"] = {"prev": prev.stable_context_hash, "cur": cur.stable_context_hash}

    prev_len = len(prev.history_item_hashes)
    cur_len = len(cur.history_item_hashes)
    if cur_len < prev_len:
        diverged.append("history_prefix")
        details["history_prefix"] = {"cause": "compacted_or_truncated", "prev_len": prev_len, "cur_len": cur_len}
    else:
        first_mismatch: Optional[int] = None
        for idx in range(prev_len):
            if cur.history_item_hashes[idx] != prev.history_item_hashes[idx]:
                first_mismatch = idx
                break
        if first_mismatch is not None:
            diverged.append("history_prefix")
            details["history_prefix"] = {
                "cause": "earlier_message_modified_or_reordered",
                "first_mismatch_index": first_mismatch,
                "prev_item": prev.history_item_hashes[first_mismatch],
                "cur_item": cur.history_item_hashes[first_mismatch],
            }
        elif (
            cur_len > prev_len
            and prev.new_turn_as_history_hash
            and cur.history_item_hashes[prev_len] != prev.new_turn_as_history_hash
        ):
            diverged.append("history_prefix")
            details["history_prefix"] = {
                "cause": "prior_new_turn_rewritten",
                "index": prev_len,
                "prev_turn": prev.new_turn_as_history_hash,
                "cur_item": cur.history_item_hashes[prev_len],
            }

    return diverged, details


def diagnose_cache_miss(
    *,
    prev_record: Optional["ModelCallTelemetry"],
    prev_snapshot: Optional[PromptSegmentSnapshot],
    cur_snapshot: PromptSegmentSnapshot,
    provider_id: str,
    model_name: str,
    ttl: str,
    turn_index: int,
    usage: ExtractedTokenUsage,
    below_min_cache_tokens: bool,
    elapsed_since_prev_start_sec: Optional[float] = None,
    ttl_seconds: Optional[int] = None,
    policy: Optional[PromptCachingPolicy] = None,
) -> MissDiagnosis:
    """Compare current segment hashes against the previous call to pinpoint cache misses."""
    spec = get_provider_cache_spec(provider_id)
    pol = policy or load_prompt_caching_policy()

    if turn_index <= 1 or prev_record is None or prev_snapshot is None:
        return MissDiagnosis(
            missed=False,
            reason="initial_turn_cache_populate",
            provider_diagnostics_tooling=spec.diagnostics_tooling,
        )

    diverged, details = _diff_segment_snapshots(prev_snapshot, cur_snapshot)
    if normalize_provider_key(prev_record.provider_id) != normalize_provider_key(provider_id) or (
        prev_record.model_name and model_name and prev_record.model_name != model_name
    ):
        diverged.append("model")
        details["model"] = {"prev": prev_record.model_name, "cur": model_name}

    if elapsed_since_prev_start_sec is not None and ttl_seconds and ttl_seconds > 0:
        if elapsed_since_prev_start_sec >= ttl_seconds:
            diverged.append("ttl_expired")
            details["ttl_expired"] = {
                "elapsed_sec": round(elapsed_since_prev_start_sec, 2),
                "ttl_seconds": ttl_seconds,
            }

    if below_min_cache_tokens:
        mspec = lookup_model_cache_spec(provider_id, model_name)
        if not spec.supports_usage_cache_telemetry or usage.cache_read_tokens == 0:
            diverged.append("below_min_cache_tokens")
            details["below_min_cache_tokens"] = {
                "estimated_tokens": cur_snapshot.estimated_prefix_tokens,
                "min_cache_tokens": mspec.min_cache_tokens,
            }
        else:
            details["below_min_cache_tokens_estimate"] = {
                "estimated_tokens": cur_snapshot.estimated_prefix_tokens,
                "min_cache_tokens": mspec.min_cache_tokens,
            }

    if usage.provider_diagnostics_raw:
        details["provider_usage_diagnostics"] = dict(usage.provider_diagnostics_raw)

    if spec.supports_usage_cache_telemetry:
        is_miss = (usage.cache_read_tokens == 0) or (len(diverged) > 0)
    else:
        # Local Ollama lacks explicit `cache_read_tokens` telemetry — structural prefix divergence reveals KV invalidation
        is_miss = len(diverged) > 0

    if not is_miss:
        return MissDiagnosis(
            missed=False,
            reason="cache_hit",
            details=details,
            provider_diagnostics_tooling=spec.diagnostics_tooling,
        )

    if not diverged:
        diverged.append("provider_eviction_or_settings")
        details["hint"] = (
            "All prompt segment hashes matched previous call; inspect non-prompt cache invalidators "
            f"({', '.join(spec.cache_invalidators)}) or upstream TTL/LRU eviction via {spec.diagnostics_tooling}"
        )

    miss_prefix = "partial_cache_miss" if usage.cache_read_tokens > 0 else "prefix_diverged"
    return MissDiagnosis(
        missed=True,
        reason=f"{miss_prefix}:" + ",".join(diverged),
        diverged_segments=tuple(diverged),
        details=details,
        provider_diagnostics_tooling=spec.diagnostics_tooling,
    )


@dataclass
class ModelCallTelemetry:
    """Single logged LLM invocation metric record (strictly secret-free)."""

    call_id: str
    timestamp_utc: str
    session_id: str
    task_id: str
    turn_index: int
    provider_id: str
    model_name: str
    ttl: str
    input_tokens: int
    cache_write_tokens: int
    cache_read_tokens: int
    output_tokens: int
    latency_ms: float
    cache_hit_rate: float
    cost_usd: float
    uncached_cost_usd: float
    cache_savings_usd: float
    low_hit_rate_flag: bool
    segment_hashes: Dict[str, str]
    miss_diagnosis: MissDiagnosis
    usage_source: str = "estimated"


@dataclass
class AggregateCacheMetrics:
    """Per-session, per-task, or global rollup with hit rate and caching savings."""

    scope: str
    scope_id: str
    calls: int
    turn_count: int
    total_input_tokens: int
    total_cache_write_tokens: int
    total_cache_read_tokens: int
    total_output_tokens: int
    total_latency_ms: float
    cache_hit_rate: float
    cost_usd: float
    uncached_cost_usd: float
    cache_savings_usd: float
    savings_pct: float
    low_hit_rate_flagged: bool
    low_hit_rate_calls: int
    miss_count: int
    diverged_segment_counts: Dict[str, int] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "scope": self.scope,
            "scope_id": self.scope_id,
            "calls": self.calls,
            "turn_count": self.turn_count,
            "total_input_tokens": self.total_input_tokens,
            "total_cache_write_tokens": self.total_cache_write_tokens,
            "total_cache_read_tokens": self.total_cache_read_tokens,
            "total_output_tokens": self.total_output_tokens,
            "total_latency_ms": round(self.total_latency_ms, 2),
            "cache_hit_rate": round(self.cache_hit_rate, 4),
            "cost_usd": round(self.cost_usd, 8),
            "uncached_cost_usd": round(self.uncached_cost_usd, 8),
            "cache_savings_usd": round(self.cache_savings_usd, 8),
            "savings_pct": round(self.savings_pct, 2),
            "low_hit_rate_flagged": self.low_hit_rate_flagged,
            "low_hit_rate_calls": self.low_hit_rate_calls,
            "miss_count": self.miss_count,
            "diverged_segment_counts": dict(self.diverged_segment_counts),
        }


def _aggregate_records(scope: str, scope_id: str, records: Sequence[ModelCallTelemetry]) -> AggregateCacheMetrics:
    total_in = sum(r.input_tokens for r in records)
    total_cw = sum(r.cache_write_tokens for r in records)
    total_cr = sum(r.cache_read_tokens for r in records)
    total_out = sum(r.output_tokens for r in records)
    total_lat = sum(r.latency_ms for r in records)
    cost = sum(r.cost_usd for r in records)
    uncached = sum(r.uncached_cost_usd for r in records)
    savings = uncached - cost
    savings_pct = ((savings / uncached) * 100.0) if uncached > 0 else 0.0
    hit_rate = (total_cr / total_in) if total_in > 0 else 0.0
    low_calls = sum(1 for r in records if r.low_hit_rate_flag)
    miss_cnt = sum(1 for r in records if r.miss_diagnosis.missed)
    div_counts: Dict[str, int] = {}
    for r in records:
        for seg in r.miss_diagnosis.diverged_segments:
            div_counts[seg] = div_counts.get(seg, 0) + 1

    return AggregateCacheMetrics(
        scope=scope,
        scope_id=scope_id,
        calls=len(records),
        turn_count=max((r.turn_index for r in records), default=0),
        total_input_tokens=total_in,
        total_cache_write_tokens=total_cw,
        total_cache_read_tokens=total_cr,
        total_output_tokens=total_out,
        total_latency_ms=round(total_lat, 2),
        cache_hit_rate=round(hit_rate, 4),
        cost_usd=round(cost, 8),
        uncached_cost_usd=round(uncached, 8),
        cache_savings_usd=round(savings, 8),
        savings_pct=round(savings_pct, 2),
        low_hit_rate_flagged=low_calls > 0,
        low_hit_rate_calls=low_calls,
        miss_count=miss_cnt,
        diverged_segment_counts=div_counts,
    )


class CacheObservabilityTracker:
    """
    Thread-safe central store logging per-call cache telemetry, hit rate, costs vs uncached
    baseline, low-hit-rate flags after turn 2, and segment-hash miss diagnosis (Phase 4).
    """

    def __init__(self, *, max_recent_calls: int = 1000) -> None:
        self._lock = Lock()
        self._max_recent = max(50, int(max_recent_calls))
        self._records: List[ModelCallTelemetry] = []
        self._last_by_session: Dict[str, Tuple[ModelCallTelemetry, PromptSegmentSnapshot, float]] = {}

    def record_call(
        self,
        *,
        provider_id: str,
        model_name: str,
        ttl: str,
        latency_ms: float,
        messages: Sequence[Any] = (),
        tools: Optional[Sequence[Any]] = None,
        prompt_bundle: Optional[Any] = None,
        response_or_usage: Any = None,
        fallback_input_tokens: int = 0,
        fallback_output_tokens: int = 0,
        below_min_cache_tokens: bool = False,
        session_id: Optional[str] = None,
        task_id: Optional[str] = None,
        policy: Optional[PromptCachingPolicy] = None,
        call_started_monotonic: Optional[float] = None,
        ttl_seconds: Optional[int] = None,
    ) -> ModelCallTelemetry:
        ctx_sess, ctx_task = current_observability_scope()
        eff_session = (session_id or ctx_sess or "default").strip()
        eff_task = (task_id or ctx_task or eff_session).strip()
        pol = policy or load_prompt_caching_policy()
        spec = get_provider_cache_spec(provider_id)

        usage = extract_usage_metrics(
            provider_id,
            response_or_usage,
            fallback_input_tokens=fallback_input_tokens,
            fallback_output_tokens=fallback_output_tokens,
            ttl=ttl,
        )
        est_pref = max(usage.input_tokens, int(fallback_input_tokens or 0))
        cur_snap = compute_segment_snapshot(
            messages=messages,
            tools=tools,
            prompt_bundle=prompt_bundle,
            estimated_prefix_tokens=est_pref,
        )

        with self._lock:
            prev_entry = self._last_by_session.get(eff_session)
            prev_rec = prev_entry[0] if prev_entry else None
            prev_snap = prev_entry[1] if prev_entry else None
            prev_ts = prev_entry[2] if prev_entry else None
            turn_idx = (prev_rec.turn_index + 1) if prev_rec else 1

            elapsed_sec = (
                max(0.0, float(call_started_monotonic) - prev_ts)
                if (call_started_monotonic is not None and prev_ts is not None)
                else None
            )
            miss_diag = diagnose_cache_miss(
                prev_record=prev_rec,
                prev_snapshot=prev_snap,
                cur_snapshot=cur_snap,
                provider_id=provider_id,
                model_name=model_name,
                ttl=ttl,
                turn_index=turn_idx,
                usage=usage,
                below_min_cache_tokens=below_min_cache_tokens,
                elapsed_since_prev_start_sec=elapsed_sec,
                ttl_seconds=ttl_seconds,
                policy=pol,
            )

            hit_rate = round(usage.cache_read_tokens / max(1, usage.input_tokens), 4) if usage.input_tokens > 0 else 0.0
            cost_usd = calculate_cost_usd(
                provider_id,
                model_name,
                input_tokens=usage.input_tokens,
                output_tokens=usage.output_tokens,
                cache_creation_tokens=usage.cache_write_tokens,
                cache_read_tokens=usage.cache_read_tokens,
                ttl=ttl,
                cache_creation_5m_tokens=usage.cache_write_5m_tokens or None,
                cache_creation_1h_tokens=usage.cache_write_1h_tokens or None,
            )
            uncached_cost = calculate_uncached_cost_usd(
                provider_id,
                model_name,
                input_tokens=usage.input_tokens,
                output_tokens=usage.output_tokens,
            )
            savings_usd = round(uncached_cost - cost_usd, 8)

            low_hit_flag = bool(
                turn_idx >= 2
                and (
                    (spec.supports_usage_cache_telemetry and hit_rate < pol.low_hit_rate_threshold)
                    or miss_diag.missed
                )
            )

            rec = ModelCallTelemetry(
                call_id=uuid.uuid4().hex[:12],
                timestamp_utc=datetime.now(timezone.utc).isoformat(),
                session_id=eff_session,
                task_id=eff_task,
                turn_index=turn_idx,
                provider_id=provider_id,
                model_name=model_name,
                ttl=ttl,
                input_tokens=usage.input_tokens,
                cache_write_tokens=usage.cache_write_tokens,
                cache_read_tokens=usage.cache_read_tokens,
                output_tokens=usage.output_tokens,
                latency_ms=round(float(latency_ms), 2),
                cache_hit_rate=hit_rate,
                cost_usd=cost_usd,
                uncached_cost_usd=uncached_cost,
                cache_savings_usd=savings_usd,
                low_hit_rate_flag=low_hit_flag,
                segment_hashes=cur_snap.to_segment_dict(),
                miss_diagnosis=miss_diag,
                usage_source=usage.usage_source,
            )
            self._records.append(rec)
            if len(self._records) > self._max_recent:
                del self._records[: len(self._records) - self._max_recent]
            now_mono = call_started_monotonic if call_started_monotonic is not None else 0.0
            self._last_by_session[eff_session] = (rec, cur_snap, now_mono)

        # Rule 6 compliant logging: structural fields and hashes only, NEVER prompt text or secrets
        logger.info(
            "PromptCacheCall session=%s task=%s turn=%d provider=%s model=%s ttl=%s "
            "in=%d cache_w=%d cache_r=%d out=%d hit_rate=%.3f latency_ms=%.1f "
            "cost=$%.6f uncached=$%.6f low_hit=%s miss=%s diverged=%s",
            rec.session_id,
            rec.task_id,
            rec.turn_index,
            rec.provider_id,
            rec.model_name,
            rec.ttl,
            rec.input_tokens,
            rec.cache_write_tokens,
            rec.cache_read_tokens,
            rec.output_tokens,
            rec.cache_hit_rate,
            rec.latency_ms,
            rec.cost_usd,
            rec.uncached_cost_usd,
            rec.low_hit_rate_flag,
            rec.miss_diagnosis.missed,
            ",".join(rec.miss_diagnosis.diverged_segments) or "none",
        )
        if rec.low_hit_rate_flag or (rec.turn_index >= 2 and rec.miss_diagnosis.missed):
            logger.warning(
                "PromptCacheLowHitOrMiss session=%s task=%s turn=%d hit_rate=%.3f reason=%s tooling=%s",
                rec.session_id,
                rec.task_id,
                rec.turn_index,
                rec.cache_hit_rate,
                rec.miss_diagnosis.reason,
                rec.miss_diagnosis.provider_diagnostics_tooling,
            )
        return rec

    def get_session_metrics(self, session_id: str) -> AggregateCacheMetrics:
        sid = (session_id or "default").strip()
        with self._lock:
            rows = [r for r in self._records if r.session_id == sid]
        return _aggregate_records("session", sid, rows)

    def get_task_metrics(self, task_id: str) -> AggregateCacheMetrics:
        tid = (task_id or "").strip()
        with self._lock:
            rows = [r for r in self._records if r.task_id == tid]
        return _aggregate_records("task", tid, rows)

    def get_summary(self) -> AggregateCacheMetrics:
        with self._lock:
            rows = list(self._records)
        return _aggregate_records("global", "all", rows)

    def recent_calls(self, limit: int = 50, *, session_id: Optional[str] = None, task_id: Optional[str] = None) -> List[ModelCallTelemetry]:
        with self._lock:
            rows = list(self._records)
        if session_id:
            rows = [r for r in rows if r.session_id == session_id.strip()]
        if task_id:
            rows = [r for r in rows if r.task_id == task_id.strip()]
        return rows[-max(1, int(limit)) :]

    def reset(self) -> None:
        with self._lock:
            self._records.clear()
            self._last_by_session.clear()


_DEFAULT_OBSERVER: Optional[CacheObservabilityTracker] = None


def get_default_cache_observer() -> CacheObservabilityTracker:
    global _DEFAULT_OBSERVER
    if _DEFAULT_OBSERVER is None:
        _DEFAULT_OBSERVER = CacheObservabilityTracker()
    return _DEFAULT_OBSERVER


def build_cost_report(
    tracker: Optional[CacheObservabilityTracker] = None,
    *,
    session_id: Optional[str] = None,
    task_id: Optional[str] = None,
    limit: int = 20,
    config: Optional[Dict[str, Any]] = None,
    metrics_dir: Optional[Any] = None,
) -> Dict[str, Any]:
    """
    Build a Rule-6-safe prompt caching cost & miss-diagnosis report (never includes prompt text or secrets).
    Combines live in-process telemetry, active policy configuration, and saved eval artifacts if present.
    """
    from pathlib import Path

    obs = tracker or get_default_cache_observer()
    pol = load_prompt_caching_policy(config)
    calls = obs.recent_calls(limit=1000, session_id=session_id, task_id=task_id)

    seen_sessions = sorted({r.session_id for r in calls if r.session_id})
    seen_tasks = sorted({r.task_id for r in calls if r.task_id})

    by_session = {sid: obs.get_session_metrics(sid).to_dict() for sid in seen_sessions}
    by_task = {tid: obs.get_task_metrics(tid).to_dict() for tid in seen_tasks}

    recent_misses: List[Dict[str, Any]] = []
    for rec in calls[-max(1, int(limit)) :]:
        if rec.miss_diagnosis.missed or rec.low_hit_rate_flag:
            recent_misses.append(
                {
                    "timestamp_utc": rec.timestamp_utc,
                    "session_id": rec.session_id,
                    "task_id": rec.task_id,
                    "turn_index": rec.turn_index,
                    "provider_id": rec.provider_id,
                    "model_name": rec.model_name,
                    "ttl": rec.ttl,
                    "input_tokens": rec.input_tokens,
                    "cache_write_tokens": rec.cache_write_tokens,
                    "cache_read_tokens": rec.cache_read_tokens,
                    "cache_hit_rate": rec.cache_hit_rate,
                    "reason": rec.miss_diagnosis.reason,
                    "diverged_segments": list(rec.miss_diagnosis.diverged_segments),
                    "provider_diagnostics_tooling": rec.miss_diagnosis.provider_diagnostics_tooling,
                }
            )

    root_dir = Path(metrics_dir) if metrics_dir is not None else Path(__file__).resolve().parents[3]
    eval_comparison: Optional[Dict[str, Any]] = None
    phase5_path = root_dir / "PHASE5_METRICS.json"
    if phase5_path.is_file():
        try:
            p5 = json.loads(phase5_path.read_text(encoding="utf-8"))
            if isinstance(p5.get("baseline_comparison"), dict):
                eval_comparison = dict(p5["baseline_comparison"])
                eval_comparison["metrics_file"] = "PHASE5_METRICS.json"
        except Exception:
            eval_comparison = None

    return {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "summary": obs.get_summary().to_dict(),
        "session": obs.get_session_metrics(session_id).to_dict() if session_id else None,
        "task": obs.get_task_metrics(task_id).to_dict() if task_id else None,
        "by_session": by_session,
        "by_task": by_task,
        "recent_misses": recent_misses,
        "policy": {
            "enabled": pol.enabled,
            "ttl_policy": pol.ttl_policy,
            "disabled_providers": list(pol.disabled_providers),
            "ollama_keep_alive": pol.ollama_keep_alive,
            "enable_prewarm": pol.enable_prewarm,
            "enable_keep_alive": pol.enable_keep_alive,
            "prewarm_on_typing": pol.prewarm_on_typing,
            "compaction_token_threshold": pol.compaction_token_threshold,
            "tool_result_max_chars": pol.tool_result_max_chars,
            "low_hit_rate_threshold": pol.low_hit_rate_threshold,
            "max_keep_alive_cost_fraction": pol.max_keep_alive_cost_fraction,
        },
        "eval_comparison": eval_comparison,
    }


def format_cost_report_markdown(report: Mapping[str, Any]) -> str:
    """Format `build_cost_report` output into a concise markdown cost & miss-diagnosis report."""
    summary = report.get("session") or report.get("task") or report.get("summary") or {}
    pol = report.get("policy") or {}
    calls = int(summary.get("calls", 0) or 0)
    hit_pct = float(summary.get("cache_hit_rate", 0.0) or 0.0) * 100.0
    cost_usd = float(summary.get("cost_usd", 0.0) or 0.0)
    uncached_usd = float(summary.get("uncached_cost_usd", 0.0) or 0.0)
    savings_usd = float(summary.get("cache_savings_usd", 0.0) or 0.0)
    savings_pct = float(summary.get("savings_pct", 0.0) or 0.0)

    lines: List[str] = [
        "### Prompt Caching Cost Report",
        "",
        f"- **Policy:** `enabled={pol.get('enabled', True)}`, `ttl={pol.get('ttl_policy', '5m')}`, "
        f"`ollama_keep_alive={pol.get('ollama_keep_alive', '5m')}`, `prewarm={pol.get('enable_prewarm', False)}`, "
        f"`keep_alive_ping={pol.get('enable_keep_alive', False)}`, `compaction_threshold={pol.get('compaction_token_threshold', 24000)}`",
        f"- **Runtime Calls ({summary.get('scope', 'global')}):** `{calls}` calls "
        f"| Input: `{summary.get('total_input_tokens', 0):,}` tok "
        f"| Cache Write: `{summary.get('total_cache_write_tokens', 0):,}` tok "
        f"| Cache Read: `{summary.get('total_cache_read_tokens', 0):,}` tok "
        f"| Hit Rate: `{hit_pct:.2f}%`",
        f"- **Cost vs Uncached Baseline:** Cached `${cost_usd:.6f}` vs Uncached `${uncached_usd:.6f}` "
        f"(Saved `${savings_usd:.6f}` / `{savings_pct:.2f}%`)",
    ]

    by_task = report.get("by_task") or {}
    if isinstance(by_task, Mapping) and by_task:
        lines.append("")
        lines.append("#### By Task")
        lines.append("| Task | Calls | Hit Rate | Cached USD | Uncached USD | Savings % | Misses |")
        lines.append("| --- | ---: | ---: | ---: | ---: | ---: | ---: |")
        for tid, row in list(by_task.items())[:15]:
            lines.append(
                f"| `{tid}` | {int(row.get('calls', 0))} | "
                f"{float(row.get('cache_hit_rate', 0.0)) * 100.0:.1f}% | "
                f"${float(row.get('cost_usd', 0.0)):.6f} | "
                f"${float(row.get('uncached_cost_usd', 0.0)):.6f} | "
                f"{float(row.get('savings_pct', 0.0)):.1f}% | "
                f"{int(row.get('miss_count', 0))} |"
            )

    misses = report.get("recent_misses") or []
    if misses:
        lines.append("")
        lines.append("#### Recent Low-Hit / Miss Diagnoses")
        for m in misses[-10:]:
            segs = ", ".join(m.get("diverged_segments") or []) or "none"
            lines.append(
                f"- `{m.get('provider_id')}/{m.get('model_name')}` session=`{m.get('session_id')}` "
                f"turn={m.get('turn_index')} hit=`{float(m.get('cache_hit_rate', 0.0)) * 100.0:.1f}%` "
                f"reason=`{m.get('reason')}` diverged=`[{segs}]`"
            )

    ev = report.get("eval_comparison")
    if isinstance(ev, Mapping):
        pr = ev.get("pass_rate") or {}
        pm = ev.get("mean_turn2plus_prefix_match_rate") or {}
        lat = ev.get("latency_ms") or {}
        lines.extend(
            [
                "",
                "#### Verified Eval Benchmark vs `BASELINE.json`",
                f"- Pass Rate: `{pr.get('baseline')}` -> `{pr.get('current')}` (non_regression=`{pr.get('non_regression')}`)",
                f"- Mean Turn-2+ Prefix Match: `{pm.get('baseline')}` -> `{pm.get('current')}` (`+{pm.get('delta')}`)",
                f"- Eval Latency: `{lat.get('baseline')} ms` -> `{lat.get('current')} ms` (`-{abs(float(lat.get('delta_ms', 0.0))):.2f} ms` / `{lat.get('reduction_pct')}%` faster)",
            ]
        )
    return "\n".join(lines)
