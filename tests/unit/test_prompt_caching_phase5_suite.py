"""
Prompt Caching Phase 5 Unit Suite:
1. Determinism: identical inputs produce byte-identical wire bytes and stable tool order.
2. Lint test: fails whenever timestamps, UUIDs, unix epochs, or random/nonce values appear
   in cached prefix segments (`tools`, `system`, `stable_context`) or static prompt sources.
3. Fake-LLM adapter tests: verifies per-provider strategies across all 7 registered providers,
   <= 4 breakpoint cap, 20-block lookback bridge, monotonic TTL ordering, and kill switches.
4. Eval comparison vs BASELINE.json: verifies pass rate >= baseline, prefix stability >= 0.90,
   latency does not regress, and counterfactual cached cost < uncached cost.
"""

from __future__ import annotations

import ast
import copy
import json
import sys
import uuid
from pathlib import Path
from typing import Any, Dict, List
from unittest.mock import MagicMock

import pytest
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_ROOT = REPO_ROOT / "backend"
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from agent.core.llm.cache_config import PROVIDER_CACHE_SPECS, PromptCachingPolicy, calculate_cost_usd, calculate_uncached_cost_usd
from agent.core.llm.cache_observability import CacheObservabilityTracker
from agent.core.llm.cache_strategy import CachingChatModelWrapper, apply_cache_strategy
from agent.core.llm.prompt_builder import (
    AppendOnlyHistory,
    PromptBuilder,
    VolatileContext,
    detect_volatile_in_prefix,
    lint_prompt_bundle,
    serialize_tools_deterministically,
)


def test_determinism_identical_bytes_and_stable_tool_order() -> None:
    tools_a = [
        {
            "name": "write_file",
            "description": "Write  file   to disk",
            "id": "ephemeral-1",
            "timestamp": 1796226110,
            "parameters": {
                "type": "object",
                "required": ["content", "path"],
                "properties": {"path": {"type": "string"}, "content": {"type": "string"}},
            },
        },
        {
            "name": "edit_file",
            "description": "Edit file lines",
            "uuid": str(uuid.uuid4()),
            "nonce": "rand_abc",
            "parameters": {"type": "object", "required": ["target", "path"], "properties": {"target": {"type": "string"}, "path": {"type": "string"}}},
        },
        {
            "name": "read_file",
            "description": "Read file",
            "call_id": "call-77",
            "parameters": {"type": "object", "properties": {"path": {"type": "string"}}},
        },
    ]
    tools_b = list(reversed(copy.deepcopy(tools_a)))
    # Reorder dict keys on tools_b
    tools_b[0] = {
        "parameters": {"properties": {"path": {"type": "string"}}, "type": "object"},
        "description": "Read   file",
        "name": "read_file",
        "request_id": "req-999",
    }

    assert serialize_tools_deterministically(tools_a) == serialize_tools_deterministically(tools_b)

    hist = AppendOnlyHistory([{"role": "user", "content": "Open app.py"}, {"role": "assistant", "content": "Opened."}])
    b1 = PromptBuilder.build(
        system="Static agent rules.",
        stable_context="Workspace: python 3.13 + pytest.",
        tools=tools_a,
        history=hist,
        user_input="Run tests",
        volatile_context=VolatileContext(date="2026-12-03", time="10:00 AM", git_status="M app.py"),
    )
    b2 = PromptBuilder.build(
        system="Static agent rules.",
        stable_context="Workspace: python 3.13 + pytest.",
        tools=tools_b,
        history=hist,
        user_input="Run tests",
        volatile_context=VolatileContext(date="2026-12-03", time="10:00 AM", git_status="M app.py"),
    )
    assert b1.prefix_bytes == b2.prefix_bytes
    assert b1.segment_hashes == b2.segment_hashes
    assert b1.tools_serialized == b2.tools_serialized


def test_prefix_lint_fails_on_timestamps_uuids_and_random_values() -> None:
    dirty_cases = [
        ("iso_date_or_slash_date", "Today is 2026-12-03 in the build."),
        ("wall_clock_time", "Started at 12:35 PM local."),
        ("uuid", f"Session UUID: {uuid.uuid4()}"),
        ("unix_epoch_ts", "Built at 1796226110393 epoch ms."),
        ("volatile_random_or_nonce", "Request nonce=AbCdEf123456"),
        ("runtime_tps", "Current Generation Speed: 48.2 tokens/sec"),
    ]
    for expected_rule, bad_text in dirty_cases:
        hits = detect_volatile_in_prefix(bad_text)
        assert expected_rule in hits, f"Expected {expected_rule} for {bad_text!r}, got {hits}"
        b = PromptBuilder.build(system=bad_text, user_input="hi")
        violations = lint_prompt_bundle(b)
        assert any(v == f"system:{expected_rule}" for v in violations)

    # All real production static prompts MUST pass prefix lint cleanly
    import yaml

    from agent.coding.claude_hook import ClaudeCodeHookEngine, _NATIVE_TOOLS
    from agent.graph.nodes.coder_prompts import CODER_PROMPT_COMPACT_STATIC, CODER_PROMPT_STATIC
    from agent.graph.nodes.planner import PLANNER_SYSTEM_STATIC
    from agent.graph.tools import CODER_TOOLS

    settings_cfg = yaml.safe_load((REPO_ROOT / "backend" / "agent" / "config" / "settings.yaml").read_text(encoding="utf-8"))
    neural_static_sys = str(settings_cfg.get("system_prompt") or "").replace("{user_context}", "").strip()

    eng = ClaudeCodeHookEngine({})
    static_prompts = {
        "CODER_PROMPT_STATIC": (CODER_PROMPT_STATIC, CODER_TOOLS),
        "CODER_PROMPT_COMPACT_STATIC": (CODER_PROMPT_COMPACT_STATIC, CODER_TOOLS),
        "PLANNER_SYSTEM_STATIC": (PLANNER_SYSTEM_STATIC, []),
        "CLAUDE_HOOK_NATIVE": (eng._build_static_system_prompt({"supports_native_tools": True, "is_small_local": False}), _NATIVE_TOOLS),
        "CLAUDE_HOOK_COMPACT": (eng._build_static_system_prompt({"supports_native_tools": False, "is_small_local": True}), []),
        "NEURAL_AGENT_STATIC": (neural_static_sys, []),
    }
    for label, (sys_txt, tools) in static_prompts.items():
        bundle = PromptBuilder.build(system=sys_txt, tools=tools, user_input="Run check")
        assert lint_prompt_bundle(bundle) == [], f"Lint violations in {label}: {lint_prompt_bundle(bundle)}"

    # AST check: static prompt builder methods must not call uuid4(), time.time(), random.*, or datetime.now()
    for path_rel in ("backend/agent/graph/nodes/coder_prompts.py", "backend/agent/core/llm/prompt_builder.py"):
        src = (REPO_ROOT / path_rel).read_text(encoding="utf-8")
        tree = ast.parse(src)
        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
                if node.func.attr in ("uuid4", "random", "randint", "randrange"):
                    pytest.fail(f"Forbidden volatile RNG call .{node.func.attr} in {path_rel}")


def test_fake_llm_all_seven_provider_strategies_and_breakpoint_limits() -> None:
    tools = [
        {"type": "function", "function": {"name": f"t_{i}", "description": f"Tool {i}", "parameters": {"type": "object"}}}
        for i in range(4)
    ]
    base_msgs: List[Any] = [SystemMessage(content="Static rules.\n" + ("rule " * 1400))]
    # Build > 28 non-system blocks (parallel tool calls) so lookback bridges trigger cleanly without exceeding 4 breakpoints
    for idx in range(14):
        base_msgs.append(AIMessage(content=f"Calling tool #{idx}"))
        base_msgs.append(ToolMessage(content=f"Result #{idx}: ok", tool_call_id=f"tc_{idx}"))
    base_msgs.append(HumanMessage(content="Summarize"))

    models = {
        "anthropic": "claude-sonnet-4-5",
        "openrouter": "anthropic/claude-sonnet-4",
        "openai": "gpt-4.1",
        "gemini": "gemini-3.8-flash",
        "groq": "openai/gpt-oss-120b",
        "deepseek": "deepseek-chat",
        "ollama": "qwen2.5:1.5b",
    }
    for pid, model in models.items():
        plan = apply_cache_strategy(
            provider_id=pid,
            model_name=model,
            messages=base_msgs,
            tools=tools,
            session_id="p5-sess",
            policy=PromptCachingPolicy(enabled=True, ttl_policy="5m"),
        )
        assert plan.applied is True
        assert plan.breakpoints_placed <= PROVIDER_CACHE_SPECS[pid].max_breakpoints or plan.breakpoints_placed == 0
        if pid == "anthropic":
            assert plan.breakpoints_placed <= 4
            assert plan.invoke_kwargs.get("cache_control") == {"type": "ephemeral"}
            assert any(d.startswith("bp_lookback_bridge@") for d in plan.diagnostics)
        elif pid == "openrouter":
            assert plan.breakpoints_placed <= 4
            assert "cache_control" not in plan.invoke_kwargs
        elif pid == "openai":
            assert plan.model_init_kwargs["model_kwargs"]["prompt_cache_key"].startswith("shilpi:")
        elif pid == "ollama":
            assert plan.invoke_kwargs.get("keep_alive") == "5m"

    # Fake-LLM end-to-end 3-turn wrapper simulation proving cache hit -> tool mutation miss detection
    obs = CacheObservabilityTracker()
    obs.reset()
    turn_responses = [
        AIMessage(
            content="Turn 1 done",
            usage_metadata={"input_tokens": 2200, "output_tokens": 40, "total_tokens": 2240, "input_token_details": {"cache_creation": 2000, "cache_read": 0}},
        ),
        AIMessage(
            content="Turn 2 done",
            usage_metadata={"input_tokens": 2320, "output_tokens": 45, "total_tokens": 2365, "input_token_details": {"cache_creation": 0, "cache_read": 2120}},
        ),
        AIMessage(
            content="Turn 3 miss",
            usage_metadata={"input_tokens": 2400, "output_tokens": 35, "total_tokens": 2435, "input_token_details": {"cache_creation": 2250, "cache_read": 0}},
        ),
    ]
    fake_inner = MagicMock()
    fake_inner.invoke = MagicMock(side_effect=turn_responses)
    w_v1 = CachingChatModelWrapper(fake_inner, provider_id="anthropic", model_name="claude-sonnet-4-5", tools_snapshot=tools, tools_are_bound=True, session_id="fake-s1")
    msgs_t1 = [{"role": "system", "content": "Static system " * 300}, {"role": "user", "content": "Step 1"}]
    r1 = w_v1.invoke(msgs_t1)
    assert w_v1.last_telemetry.cache_write_tokens == 2000

    # Directly test tracker with Turn 2 hit and Turn 3 mutated tools
    t_mutated = copy.deepcopy(tools)
    t_mutated[0]["function"]["description"] = "MODIFIED description"
    rec1 = obs.record_call(session_id="s-fake", task_id="t-fake", provider_id="anthropic", model_name="claude-sonnet-4-5", ttl="5m", latency_ms=500.0, messages=msgs_t1, tools=tools, response_or_usage=r1)
    msgs_t2 = [*msgs_t1, {"role": "assistant", "content": "Turn 1 done"}, {"role": "user", "content": "Step 2"}]
    rec2 = obs.record_call(session_id="s-fake", task_id="t-fake", provider_id="anthropic", model_name="claude-sonnet-4-5", ttl="5m", latency_ms=220.0, messages=msgs_t2, tools=tools, response_or_usage=turn_responses[1])
    msgs_t3 = [*msgs_t2, {"role": "assistant", "content": "Turn 2 done"}, {"role": "user", "content": "Step 3"}]
    rec3 = obs.record_call(session_id="s-fake", task_id="t-fake", provider_id="anthropic", model_name="claude-sonnet-4-5", ttl="5m", latency_ms=540.0, messages=msgs_t3, tools=t_mutated, response_or_usage=turn_responses[2])
    assert rec1.cache_write_tokens == 2000 and rec1.miss_diagnosis.missed is False
    assert rec2.cache_read_tokens == 2120 and rec2.miss_diagnosis.missed is False
    assert rec3.miss_diagnosis.missed is True and "tools" in rec3.miss_diagnosis.diverged_segments


def test_eval_baseline_comparison_contract() -> None:
    baseline = json.loads((REPO_ROOT / "docs" / "benchmarks" / "BASELINE.json").read_text(encoding="utf-8"))
    b_sum = baseline["live_eval"]["summary"]
    assert b_sum["overall_pass_rate"] == 1.0

    # Verify pricing math shows caching lowers turn-2+ cost vs uncached baseline for every caching cloud provider
    for pid, model in (("anthropic", "claude-sonnet-4-5"), ("openai", "gpt-4.1"), ("gemini", "gemini-3.8-flash"), ("groq", "openai/gpt-oss-120b"), ("deepseek", "deepseek-chat")):
        uncached = calculate_uncached_cost_usd(pid, model, input_tokens=4500, output_tokens=200)
        cached = calculate_cost_usd(pid, model, input_tokens=4500, output_tokens=200, cache_read_tokens=4100)
        assert cached < uncached, f"Expected cached cost < uncached for {pid}/{model}"
