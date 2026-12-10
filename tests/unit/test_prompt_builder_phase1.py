"""
Unit Tests for Prompt Caching Phase 1: Config Table & Deterministic PromptBuilder.
"""

from __future__ import annotations

from pathlib import Path
import sys

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_ROOT = REPO_ROOT / "backend"
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from agent.core.llm.cache_config import (
    PROVIDER_CACHE_SPECS,
    VERIFIED_ON,
    PromptCachingPolicy,
    calculate_cost_usd,
    has_secret_material,
    lookup_model_cache_spec,
    redact_secrets,
)
from agent.core.llm.prompt_builder import (
    AppendOnlyHistory,
    PromptBuilder,
    VolatileContext,
    detect_volatile_in_prefix,
    serialize_tools_deterministically,
    sort_tools_deterministically,
)


def test_verified_provider_config_table_and_cost_math() -> None:
    assert VERIFIED_ON == "2026-12-03"
    for pid in ("anthropic", "gemini", "openai", "groq", "deepseek", "openrouter", "ollama"):
        assert pid in PROVIDER_CACHE_SPECS
        assert PROVIDER_CACHE_SPECS[pid].verified_on == "2026-12-03"

    sonnet = lookup_model_cache_spec("anthropic", "claude-sonnet-4-5")
    assert sonnet.min_cache_tokens == 1024
    assert sonnet.input_per_1m == 3.00
    assert sonnet.cache_read_per_1m == 0.30

    gem = lookup_model_cache_spec("gemini", "gemini-3.8-flash")
    assert gem.min_cache_tokens == 4096
    assert gem.cache_read_per_1m == 0.075

    groq = lookup_model_cache_spec("groq", "openai/gpt-oss-120b")
    assert groq.min_cache_tokens == 1024
    assert groq.cache_read_per_1m == 0.075

    cost = calculate_cost_usd(
        "anthropic",
        "claude-sonnet-4-5",
        input_tokens=1_000_000,
        output_tokens=100_000,
        cache_read_tokens=900_000,
        cache_creation_tokens=0,
    )
    # 100k uncached * $3/1M ($0.30) + 900k cached * $0.30/1M ($0.27) + 100k out * $15/1M ($1.50) = $2.07
    assert cost == pytest.approx(2.07, rel=1e-6)

    policy = PromptCachingPolicy(enabled=True, disabled_providers=("groq",))
    assert policy.is_enabled_for("anthropic") is True
    assert policy.is_enabled_for("GROQ") is False


def test_deterministic_tool_serialization_strips_volatile_ids_and_sorts() -> None:
    tools_a = [
        {
            "name": "write_file",
            "description": "Write   a file   to disk",
            "id": "ephemeral-111",
            "parameters": {
                "type": "object",
                "required": ["path", "content"],
                "properties": {
                    "path": {"type": "string"},
                    "content": {"type": "string"},
                },
            },
        },
        {
            "name": "read_file",
            "description": "Read a file",
            "uuid": "550e8400-e29b-41d4-a716-446655440000",
            "parameters": {"type": "object", "properties": {"path": {"type": "string"}}},
        },
    ]
    tools_b = [
        {
            "parameters": {"properties": {"path": {"type": "string"}}, "type": "object"},
            "description": "Read   a file",
            "name": "read_file",
            "timestamp": 99999999,
        },
        {
            "parameters": {
                "properties": {
                    "content": {"type": "string"},
                    "path": {"type": "string"},
                },
                "required": ["content", "path"],
                "type": "object",
            },
            "name": "write_file",
            "description": "Write a file to disk",
            "call_id": "call_999",
        },
    ]

    assert serialize_tools_deterministically(tools_a) == serialize_tools_deterministically(tools_b)
    sorted_names = [t["name"] for t in sort_tools_deterministically(tools_a)]
    assert sorted_names == ["read_file", "write_file"]


def test_prompt_builder_fixed_layout_and_append_only_prefix_stability() -> None:
    history = AppendOnlyHistory()
    v1 = VolatileContext(
        date="2026-12-03",
        time="02:20 AM",
        cwd="d:/repo",
        active_file="app.py",
        git_status="M app.py",
        memories=["Prefers concise diffs"],
    )
    b1 = PromptBuilder.build(
        system="You are Shilpi.",
        stable_context="Workspace rule: always run pytest.",
        tools=[{"name": "read_file", "description": "read", "parameters": {"type": "object"}}],
        history=history,
        user_input="Inspect app.py",
        volatile_context=v1,
    )
    history.append_user(b1.new_turn_user)
    history.append_assistant("Read app.py successfully.")

    v2 = VolatileContext(
        date="2026-12-04",
        time="09:15 AM",
        cwd="d:/repo",
        active_file="tests/test_app.py",
        git_status="M app.py\nM tests/test_app.py",
        runtime_tps=42.5,
    )
    b2 = PromptBuilder.build(
        system="You are Shilpi.",
        stable_context="Workspace rule: always run pytest.",
        tools=[{"name": "read_file", "description": "read", "parameters": {"type": "object"}}],
        history=history,
        user_input="Run pytest",
        volatile_context=v2,
    )

    assert b1.segment_hashes["tools"] == b2.segment_hashes["tools"]
    assert b1.segment_hashes["system"] == b2.segment_hashes["system"]
    assert b1.segment_hashes["stable_context"] == b2.segment_hashes["stable_context"]
    # Turn 1 prefix is a byte-identical prefix of Turn 2 messages
    m1 = b1.to_dict_messages()
    m2 = b2.to_dict_messages()
    assert m1[0] == m2[0]
    assert m1[1] == m2[1]
    assert "<turn_context>" in b1.new_turn_user
    assert b1.new_turn_user.startswith("Inspect app.py")
    assert not detect_volatile_in_prefix(b2.combined_system_prompt)

    # Mid-session instruction change appends as trailing user message without mutating system
    history.append_mid_session_instruction("Switch to compact output.")
    b3 = PromptBuilder.build(
        system="You are Shilpi.",
        stable_context="Workspace rule: always run pytest.",
        history=history,
        user_input="Continue",
    )
    assert b3.segment_hashes["system"] == b1.segment_hashes["system"]
    assert b3.history[-1]["role"] == "user"
    assert "[MID-SESSION INSTRUCTION]" in b3.history[-1]["content"]


def test_frozen_session_spec_detects_cache_invalidators() -> None:
    b1 = PromptBuilder.build(
        system="Static sys",
        tools=[{"name": "a", "description": "a", "parameters": {}}],
        user_input="hi",
    )
    spec1 = PromptBuilder.freeze_session(
        session_id="s1",
        provider_id="anthropic",
        model_id="claude-sonnet-4-5",
        bundle=b1,
        thinking_enabled=True,
        thinking_budget_tokens=4096,
        reasoning_effort="high",
    )

    b_changed = PromptBuilder.build(
        system="Changed sys",
        tools=[{"name": "a", "description": "a", "parameters": {}}, {"name": "b", "description": "b", "parameters": {}}],
        user_input="hi",
    )
    spec2 = PromptBuilder.freeze_session(
        session_id="s1",
        provider_id="anthropic",
        model_id="claude-opus-4-1",
        bundle=b_changed,
        thinking_enabled=False,
        thinking_budget_tokens=1024,
        reasoning_effort="low",
    )
    diff = spec1.diff_invalidators(spec2)
    assert set(diff) >= {"tools", "system", "model", "thinking_enabled", "thinking_budget_tokens", "output_config.effort"}


def test_rule6_secret_rejection_and_redaction() -> None:
    fake_openai_key = "sk-proj-" + "A" * 24
    assert has_secret_material(fake_openai_key) is True
    assert "[REDACTED_SECRET]" in redact_secrets(f"token={fake_openai_key}")

    with pytest.raises(ValueError):
        PromptBuilder.build(system=f"Key: {fake_openai_key}", user_input="hello")

    # Volatile context automatically redacts secrets instead of leaking raw tokens
    b = PromptBuilder.build(
        system="Safe system",
        user_input="Check config",
        volatile_context=VolatileContext(user_context=f"api={fake_openai_key}"),
    )
    assert fake_openai_key not in b.new_turn_user
    assert "[REDACTED_SECRET]" in b.new_turn_user


def test_production_static_prompts_contain_zero_volatile_tokens() -> None:
    from agent.coding.claude_hook import ClaudeCodeHookEngine, WorkspaceOverlay
    from agent.graph.nodes.coder_prompts import CODER_PROMPT_COMPACT_STATIC, CODER_PROMPT_STATIC
    from agent.graph.nodes.planner import PLANNER_SYSTEM_STATIC

    for name, txt in (
        ("CODER_PROMPT_STATIC", CODER_PROMPT_STATIC),
        ("CODER_PROMPT_COMPACT_STATIC", CODER_PROMPT_COMPACT_STATIC),
        ("PLANNER_SYSTEM_STATIC", PLANNER_SYSTEM_STATIC),
    ):
        assert detect_volatile_in_prefix(txt) == [], f"Unexpected volatile token in {name}"
        assert "{date}" not in txt
        assert "{git_status}" not in txt
        assert "{directory_tree}" not in txt

    eng = ClaudeCodeHookEngine({})
    ws1 = WorkspaceOverlay(
        workspace_root=str(REPO_ROOT / "tests"),
        active_file="calc.py",
        open_files=[{"path": "calc.py", "content": "def a(): return 1"}],
    )
    ws2 = WorkspaceOverlay(
        workspace_root=str(REPO_ROOT / "backend" / "agent"),
        active_file="other.py",
        open_files=[{"path": "other.py", "content": "def b(): return 2\n" * 20}],
    )
    model_meta = {"supports_native_tools": True, "is_small_local": False}
    sp1 = eng._build_static_system_prompt(model_meta)
    sp2 = eng._build_static_system_prompt(model_meta)
    assert sp1 == sp2
    assert sp1 == eng._build_system_prompt(ws1, model_meta)
    assert sp1 == eng._build_system_prompt(ws2, model_meta)
    assert eng._build_turn_volatile_context(ws1, model_meta).active_file == "calc.py"
    assert eng._build_turn_volatile_context(ws2, model_meta).active_file == "other.py"
