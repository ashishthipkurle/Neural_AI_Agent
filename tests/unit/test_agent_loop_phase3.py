"""
Unit & Integration Tests for Prompt Caching Phase 3: Agent-Loop Behavior.

Covers:
1. Tool output summarization before entering append-only history (+ Rule 6 redaction).
2. Rare token-threshold compaction (no arbitrary turn-interval breaks) + post-compaction re-warm.
3. Session model invariance (`SessionModelLock`) + isolated subagent delegation.
4. Shared-prefix subagent fanout with sequential first-writer pre-warm gate.
5. Fixed session tool catalog + deferred tool loading (`defer_loading: True`).
6. Cost-guarded idle keep-alive / typing pre-warm (counting generation time against TTL).
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from typing import Any, Dict, List
from unittest.mock import AsyncMock, MagicMock

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_ROOT = REPO_ROOT / "backend"
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from agent.core.llm.cache_config import PromptCachingPolicy
from agent.core.llm.cache_strategy import CachingChatModelWrapper
from agent.core.llm.prompt_builder import PromptBuilder
from agent.core.llm.session_cache_manager import (
    SessionCacheCoordinator,
    SessionModelLock,
    SessionToolCatalog,
    evaluate_keep_alive_cost_guard,
    should_trigger_compaction,
    summarize_tool_output_before_history,
)
from agent.core.multi_agent import MultiAgentOrchestrator
from agent.core.session_compaction import CompactionConfig, SessionCompactor


def test_tool_output_summarized_before_history_and_redacts_secrets() -> None:
    huge_log = "\n".join(
        ["auth header: secret=sk-proj-" + "A" * 24]
        + [f"line {i}: ok check passed" for i in range(250)]
        + ["Traceback (most recent call last):", "AssertionError: TS2304 missing foo"]
        + [f"tail {i}: cleanup done" for i in range(60)]
    )
    summarized = summarize_tool_output_before_history("bash", huge_log, max_chars=1400, is_error=True)
    assert len(summarized) <= 1400
    assert "[Summarized `bash` output:" in summarized
    assert "AssertionError: TS2304 missing foo" in summarized
    assert "sk-proj-" not in summarized
    assert "[REDACTED_SECRET]" in summarized


def test_threshold_compaction_rare_trigger_keeps_system_static_and_rewarms() -> None:
    # 10 short turns should NOT trigger compaction under threshold policy (no 8-round timer churn)
    short_msgs = [{"role": "system", "content": "Static system rules"}] + [
        {"role": "user" if i % 2 == 0 else "assistant", "content": f"Short message {i}"}
        for i in range(12)
    ]
    should, est, limit = should_trigger_compaction(
        short_msgs,
        is_small_local=False,
        policy=PromptCachingPolicy(compaction_token_threshold=24000),
    )
    assert should is False
    assert limit == 24000

    # Oversized messages trigger rare compaction -> summary enters as user message (NOT role=system)
    heavy_msgs = [{"role": "system", "content": "Static system rules"}] + [
        {"role": "user" if i % 2 == 0 else "assistant", "content": f"Turn {i}: " + ("word " * 900)}
        for i in range(14)
    ]
    should_big, _, _ = should_trigger_compaction(
        heavy_msgs,
        is_small_local=False,
        policy=PromptCachingPolicy(compaction_token_threshold=4000),
    )
    assert should_big is True

    res = SessionCompactor().compact(
        [m for m in heavy_msgs if m["role"] != "system"],
        CompactionConfig(preserve_recent_messages=4, max_estimated_tokens=3000),
    )
    assert res.tokens_saved > 0
    assert res.compacted_messages[0]["role"] == "user"
    assert "[CONTEXT SUMMARY" in res.compacted_messages[0]["content"]


def test_session_model_lock_allows_round0_failover_and_blocks_mid_session_switch() -> None:
    lock = SessionModelLock()
    lock.lock("sess-1", "anthropic", "claude-sonnet-4-5", allow_round0_override=True)
    # Round 0 auto-failover before committed turns is permitted
    lock.lock("sess-1", "anthropic", "claude-opus-4-1", allow_round0_override=True)
    lock.mark_turn_committed("sess-1")
    # Same model remains permitted
    lock.lock("sess-1", "anthropic", "claude-opus-4-1")
    # Mid-session switch throws to enforce delegating subtasks to subagents
    with pytest.raises(ValueError, match="Mid-session model switch blocked"):
        lock.lock("sess-1", "openai", "gpt-4.1", allow_round0_override=True)


def test_fixed_session_tool_catalog_and_deferred_loading() -> None:
    tools = [
        {"name": "read_file", "description": "Read file", "parameters": {"type": "object"}},
        {"name": "write_file", "description": "Write file", "parameters": {"type": "object"}},
        {"name": "run_command", "description": "Run shell", "parameters": {"type": "object"}},
        *[{"name": f"mcp_extra_tool_{i}", "description": f"Deploy/audit tool {i}", "parameters": {"type": "object"}} for i in range(14)],
    ]
    cat = SessionToolCatalog(
        tools,
        provider_id="anthropic",
        policy=PromptCachingPolicy(deferred_tool_threshold=8),
    )
    assert cat.verify_unchanged(reversed(tools)) is True
    assert cat.verify_unchanged(tools[:-1]) is False

    wire = cat.wire_tools
    assert wire[0]["type"] == "tool_search_tool_regex_20251119"
    core_entries = [t for t in wire if t.get("name") in ("read_file", "write_file", "run_command")]
    assert all("defer_loading" not in t for t in core_entries)
    assert len(cat.deferred_tool_names) == 14
    assert all(t.get("defer_loading") is True for t in wire if t.get("name", "").startswith("mcp_extra_tool_"))

    hits = cat.search_deferred_tools("extra_tool_7")
    assert len(hits) == 1 and hits[0]["name"] == "mcp_extra_tool_7"


@pytest.mark.anyio
async def test_subagent_fanout_prewarms_once_sequentially_and_shares_prefix() -> None:
    timeline_events: List[str] = []
    prewarm_payloads: List[Dict[str, Any]] = []
    worker_prefixes: List[Tuple[str, str]] = []

    async def fake_prewarm(payload: Dict[str, Any]) -> None:
        timeline_events.append("prewarm_start")
        await asyncio.sleep(0.01)
        prewarm_payloads.append(payload)
        timeline_events.append("prewarm_done")

    async def fake_worker(idx: int, bundle: Any) -> str:
        timeline_events.append(f"worker_start_{idx}")
        worker_prefixes.append((bundle.segment_hashes["tools"], bundle.segment_hashes["system"]))
        return f"result_{idx}"

    coord = SessionCacheCoordinator()
    shared_tools = [
        {"name": "read_file", "description": "Read", "parameters": {"type": "object"}},
        {"name": "grep", "description": "Grep", "parameters": {"type": "object"}},
    ]
    long_system = "Shared subagent workspace policy.\n" + ("rule " * 1200)
    results = await coord.afanout_subagents(
        session_id="fanout-1",
        provider_id="anthropic",
        model_name="claude-sonnet-4-5",
        shared_system=long_system,
        shared_tools=shared_tools,
        subtasks=["Inspect module A", "Inspect module B", "Inspect module C"],
        worker_fn=fake_worker,
        prewarm_fn=fake_prewarm,
        policy=PromptCachingPolicy(enabled=True, ttl_policy="1h"),
    )
    assert results == ["result_0", "result_1", "result_2"]
    assert len(prewarm_payloads) == 1
    assert prewarm_payloads[0]["max_tokens"] == 0  # Zero-token Anthropic pre-warm
    # Sequential pre-warm completed BEFORE any concurrent worker started
    assert timeline_events[:2] == ["prewarm_start", "prewarm_done"]
    assert all(ev.startswith("worker_start_") for ev in timeline_events[2:])
    # All parallel subagents share identical tools + system hashes
    assert len(set(worker_prefixes)) == 1

    # Also test MultiAgentOrchestrator.afanout_subtasks wrapper cleanly
    fake_llm = MagicMock()
    fake_llm.chat = MagicMock(side_effect=lambda messages: f"reply:{len(messages)}")
    orch = MultiAgentOrchestrator(fake_llm, personal_memory=MagicMock())
    orch_out = await orch.afanout_subtasks(["subtask 1", "subtask 2"], shared_system="Shared sys")
    assert len(orch_out) == 2


@pytest.mark.anyio
async def test_idle_keep_alive_counts_generation_time_and_enforces_cost_guard() -> None:
    clock = [100.0]
    coord = SessionCacheCoordinator(now_fn=lambda: clock[0])
    pol = PromptCachingPolicy(
        enabled=True,
        ttl_policy="5m",
        enable_keep_alive=True,
        prewarm_on_typing=True,
        keep_alive_cooldown_fraction=0.70,
        max_keep_alive_pings_per_idle=2,
        max_keep_alive_cost_fraction=0.50,
    )
    bundle = PromptBuilder.build(system="Static rules " * 400, user_input="hi")
    prefix_tokens = 2500

    # Turn starts at t=100s, generation takes 120s (completes at t=220s)
    coord.record_turn_start(
        "s-idle",
        provider_id="anthropic",
        model_name="claude-sonnet-4-5",
        prefix_hash=bundle.segment_hashes["system"],
        prefix_tokens=prefix_tokens,
        policy=pol,
    )
    clock[0] = 220.0
    gen_elapsed = coord.record_turn_complete("s-idle")
    assert gen_elapsed == 120.0

    ping_calls: List[Dict[str, Any]] = []

    async def fake_ping(payload: Dict[str, Any]) -> None:
        ping_calls.append(payload)

    # At t=315s (elapsed from request start = 215s >= 0.70 * 300 = 210s), keep-alive fires & saves 1.15x rewrite
    clock[0] = 315.0
    d1 = await coord.maybe_keep_alive(session_id="s-idle", bundle=bundle, invoke_ping_fn=fake_ping, policy=pol)
    assert d1.allowed is True
    assert d1.estimated_ping_cost_usd < d1.single_miss_surcharge_usd
    assert len(ping_calls) == 1

    # Immediate call right after ping is blocked by cooldown
    clock[0] = 330.0
    d2 = await coord.maybe_keep_alive(session_id="s-idle", bundle=bundle, invoke_ping_fn=fake_ping, policy=pol)
    assert d2.allowed is False and d2.reason == "cooldown_not_reached"

    # Past TTL expiration is blocked cleanly (do not pay to keep dead cache alive)
    clock[0] = 700.0
    d3 = await coord.maybe_keep_alive(session_id="s-idle", bundle=bundle, invoke_ping_fn=fake_ping, policy=pol)
    assert d3.allowed is False and d3.reason == "ttl_already_expired"

    # Cost guard blocks excessive budget spend directly
    d_budget = evaluate_keep_alive_cost_guard(
        provider_id="anthropic",
        model_name="claude-sonnet-4-5",
        prefix_tokens=2000,
        idle_seconds=250.0,
        pings_used=1,
        cumulative_idle_cost_usd=0.01,
        ttl_seconds=300,
        policy=pol,
    )
    assert d_budget.allowed is False and d_budget.reason == "cost_guard_budget_exceeded"

    # Wrapper aprewarm falls back from max_tokens=0 -> 1 cleanly if mock/provider rejects 0
    inner = MagicMock()
    calls_max_tok: List[int] = []

    async def fake_ainvoke(msgs, **kw):
        calls_max_tok.append(kw.get("max_tokens", -1))
        if kw.get("max_tokens") == 0:
            raise ValueError("0 rejected")
        return MagicMock(content="")

    inner.ainvoke = fake_ainvoke
    wrapper = CachingChatModelWrapper(inner, provider_id="anthropic", model_name="claude-sonnet-4-5", policy=pol)
    res_pw = await wrapper.aprewarm([{"role": "system", "content": "Rule " * 1200}])
    assert res_pw["prewarmed"] is True and res_pw["max_tokens"] == 1
    assert calls_max_tok == [0, 1]
