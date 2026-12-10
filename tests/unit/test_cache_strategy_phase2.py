"""
Unit & Fake-LLM Tests for Prompt Caching Phase 2: CacheStrategy per provider,
Anthropic 4-breakpoint & 20-block lookback & mixed-TTL 400 guards, min-token
safe logging (Rule 6), and global/per-provider kill switches.
"""

from __future__ import annotations

import logging
import sys
from pathlib import Path
from typing import Any, Dict, List
from unittest.mock import MagicMock, patch

import pytest
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_ROOT = REPO_ROOT / "backend"
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from agent.core.llm.cache_config import (
    PromptCachingPolicy,
    calculate_ttl_breakeven,
    load_prompt_caching_policy,
)
from agent.core.llm.cache_strategy import (
    AnthropicCacheStrategy,
    DisabledCacheStrategy,
    GeminiCacheStrategy,
    OllamaCacheStrategy,
    OpenAICacheStrategy,
    OpenRouterCacheStrategy,
    apply_cache_strategy,
    get_cache_strategy,
    sanitize_anthropic_breakpoints,
)
from agent.core.llm_provider import invoke_llm_chat, resolve_coding_llm


def test_ttl_breakeven_math_matches_verified_multipliers() -> None:
    stats = calculate_ttl_breakeven("anthropic", "claude-sonnet-4-5")
    assert stats["write_5m_multiplier"] == 1.25
    assert stats["write_1h_multiplier"] == 2.00
    assert stats["read_multiplier"] == 0.10
    assert stats["reads_to_breakeven_5m_vs_uncached"] == pytest.approx(0.278, abs=1e-3)
    assert stats["reads_to_breakeven_1h_vs_uncached"] == pytest.approx(1.111, abs=1e-3)
    assert stats["idle_windows_1h_beats_5m"] == pytest.approx(1.652, abs=1e-3)
    assert stats["min_idle_windows_integer"] == 2


def test_all_provider_strategies_and_kill_switches() -> None:
    policy_off = PromptCachingPolicy(enabled=False)
    assert isinstance(get_cache_strategy("anthropic", "claude-sonnet-4-5", policy=policy_off), DisabledCacheStrategy)

    policy_kill_oai = PromptCachingPolicy(enabled=True, disabled_providers=("openai", "OLLAMA"))
    assert isinstance(get_cache_strategy("openai", "gpt-4.1", policy=policy_kill_oai), DisabledCacheStrategy)
    assert isinstance(get_cache_strategy("ollama", "qwen2.5:1.5b", policy=policy_kill_oai), DisabledCacheStrategy)
    assert isinstance(get_cache_strategy("anthropic", "claude-sonnet-4-5", policy=policy_kill_oai), AnthropicCacheStrategy)

    # OpenRouter chooses Anthropic block passthrough for Claude models, implicit elsewhere
    or_claude = apply_cache_strategy(
        provider_id="openrouter",
        model_name="anthropic/claude-sonnet-4",
        messages=[{"role": "system", "content": "sys " * 1200}, {"role": "user", "content": "hi"}],
        policy=PromptCachingPolicy(enabled=True),
    )
    assert or_claude.applied is True
    assert or_claude.strategy_name == "openrouter"
    assert "cache_control" not in or_claude.invoke_kwargs  # No top-level auto on OpenRouter
    assert or_claude.messages[0]["content"][0]["cache_control"] == {"type": "ephemeral"}

    # OpenAI pre-5.6 vs 5.6+
    assert isinstance(get_cache_strategy("openai", "gpt-4.1"), OpenAICacheStrategy)
    oai_41 = apply_cache_strategy(
        provider_id="openai",
        model_name="gpt-4.1",
        messages=[{"role": "system", "content": "rule " * 1200}, {"role": "user", "content": "hi"}],
        session_id="sess-1",
        long_idle_expected=True,
        policy=PromptCachingPolicy(enabled=True, ttl_policy="1h"),
    )
    assert oai_41.model_init_kwargs["model_kwargs"]["prompt_cache_key"].startswith("shilpi:")
    assert oai_41.model_init_kwargs["model_kwargs"]["prompt_cache_retention"] == "24h"

    oai_56 = apply_cache_strategy(
        provider_id="openai",
        model_name="gpt-5.6-sol",
        messages=[{"role": "system", "content": "rule " * 1200}, {"role": "user", "content": "hi"}],
        policy=PromptCachingPolicy(enabled=True, openai_prompt_cache_mode="explicit"),
    )
    assert oai_56.invoke_kwargs["prompt_cache_options"]["mode"] == "explicit"

    # Gemini implicit + optional explicit handle
    assert isinstance(get_cache_strategy("gemini", "gemini-3.8-flash"), GeminiCacheStrategy)
    gem = apply_cache_strategy(
        provider_id="gemini",
        model_name="gemini-3.8-flash",
        messages=[{"role": "system", "content": "sys"}, {"role": "user", "content": "q"}],
        policy=PromptCachingPolicy(enabled=True, gemini_cached_content="cachedContents/abc123"),
    )
    assert gem.invoke_kwargs["cached_content"] == "cachedContents/abc123"

    # Ollama keep_alive policy (5m default -> 60m under 1h TTL)
    assert isinstance(get_cache_strategy("ollama", "qwen2.5:1.5b"), OllamaCacheStrategy)
    ol_1h = apply_cache_strategy(
        provider_id="ollama",
        model_name="qwen2.5:1.5b",
        messages=[{"role": "user", "content": "hi"}],
        policy=PromptCachingPolicy(enabled=True, ttl_policy="1h", ollama_keep_alive="5m"),
    )
    assert ol_1h.invoke_kwargs["keep_alive"] == "60m"


def test_anthropic_4_breakpoint_cap_20_block_lookback_and_mixed_ttl_guards() -> None:
    # 1. Parallel tool burst with 45 non-empty messages -> places lookback bridge within 4-slot budget
    long_msgs: List[Any] = [SystemMessage(content="Static system rules\n" + ("rule " * 1200))]
    for i in range(44):
        if i % 2 == 0:
            long_msgs.append(AIMessage(content=f"Calling tool #{i}"))
        else:
            long_msgs.append(ToolMessage(content=f"Tool output #{i}: ok", tool_call_id=f"tc_{i}"))
    long_msgs.append(HumanMessage(content="Summarize tool results"))

    plan = apply_cache_strategy(
        provider_id="anthropic",
        model_name="claude-sonnet-4-5",
        messages=long_msgs,
        provider_transport="direct_anthropic",
        policy=PromptCachingPolicy(enabled=True, ttl_policy="1h"),
        long_idle_expected=False,
    )
    assert plan.applied is True
    assert plan.breakpoints_placed <= 4
    assert plan.invoke_kwargs.get("cache_control") == {"type": "ephemeral"}
    assert any(d.startswith("bp_lookback_bridge@") for d in plan.diagnostics)
    assert plan.messages[0].content[0]["cache_control"] == {"type": "ephemeral", "ttl": "1h"}

    # 2. Mixed-TTL HTTP 400 sanitizer: 5m system followed by 1h message & 1h top-level + empty block + >4 bps
    bad_msgs = [
        {"role": "system", "content": [{"type": "text", "text": "sys", "cache_control": {"type": "ephemeral"}}]},
        {"role": "user", "content": [{"type": "text", "text": "   ", "cache_control": {"type": "ephemeral"}}]},
        {"role": "assistant", "content": [{"type": "text", "text": "m1", "cache_control": {"type": "ephemeral", "ttl": "1h"}}]},
        {"role": "user", "content": [{"type": "text", "text": "m2", "cache_control": {"type": "ephemeral", "ttl": "1h"}}]},
        {"role": "assistant", "content": [{"type": "text", "text": "m3", "cache_control": {"type": "ephemeral", "ttl": "1h"}}]},
    ]
    clean_msgs, _, clean_auto, total_bps, notes = sanitize_anthropic_breakpoints(
        bad_msgs,
        top_level_cc={"type": "ephemeral", "ttl": "1h"},
        max_breakpoints=4,
    )
    assert total_bps <= 4
    assert "cache_control" not in clean_msgs[1]["content"][0]  # Empty whitespace stripped
    assert clean_auto == {"type": "ephemeral"}  # Downstream 1h downgraded to 5m cleanly
    assert "stripped_ineligible_block_breakpoint" in notes
    assert "normalized_mixed_ttl_monotonic_order" in notes


def test_below_min_cache_tokens_detection_logs_without_secrets_or_prompt_content(
    caplog: pytest.LogCaptureFixture,
) -> None:
    secret_marker = "sk-ant-DO-NOT-LOG-THIS-SECRET-999999"
    prompt_body = "UniqueSecretUserQuestionSubstring_ABC123"
    caplog.set_level(logging.INFO, logger="core.llm.cache_strategy")

    plan = apply_cache_strategy(
        provider_id="anthropic",
        model_name="claude-haiku-4-5",  # verified floor = 4096 tokens
        messages=[
            {"role": "system", "content": "Short system"},
            {"role": "user", "content": f"{prompt_body} ({secret_marker})"},
        ],
        policy=PromptCachingPolicy(enabled=True),
    )
    assert plan.below_min_cache_tokens is True
    assert any(d.startswith("below_min_cache_tokens:") for d in plan.diagnostics)
    joined_logs = "\n".join(r.getMessage() for r in caplog.records)
    assert "min_cache_tokens=4096" in joined_logs
    # Rule 6: NEVER log raw prompt text or secrets
    assert prompt_body not in joined_logs
    assert secret_marker not in joined_logs


def test_adapter_wrapper_and_ollama_path_inject_caching_via_fake_llm() -> None:
    # 1. Verify resolve_coding_llm wraps LLMs transparently so agent callers pass plain messages cleanly
    cfg_anthropic = {
        "llm": {
            "provider": "anthropic",
            "anthropic_api_key": "sk-ant-fake-key",
            "prompt_caching": {"enabled": True, "ttl_policy": "5m"},
        }
    }
    raw_llm, _, _ = resolve_coding_llm(cfg_anthropic, model_name="claude-sonnet-4-5", provider_override="anthropic")
    fake_inner = MagicMock()
    fake_inner.invoke.return_value = AIMessage(content="ok")
    raw_llm._inner = fake_inner

    out = raw_llm.invoke([SystemMessage(content="System rules\n" + ("word " * 1200)), HumanMessage(content="Hi")])
    assert out.content == "ok"
    sent_msgs = fake_inner.invoke.call_args.args[0]
    sent_kwargs = fake_inner.invoke.call_args.kwargs
    assert isinstance(sent_msgs[0].content, list)
    assert sent_msgs[0].content[0]["cache_control"] == {"type": "ephemeral"}
    assert sent_kwargs["cache_control"] == {"type": "ephemeral"}

    # 2. Verify Ollama invoke_llm_chat passes keep_alive when enabled and omits when disabled via kill switch
    captured_payloads: List[Dict[str, Any]] = []

    def fake_post(url: str, json: Dict[str, Any], timeout: int):  # noqa: A002
        captured_payloads.append(json)
        resp = MagicMock()
        resp.status_code = 200
        resp.json.return_value = {"message": {"content": "hello"}, "eval_count": 5, "eval_duration": 1_000_000}
        return resp

    with patch("requests.post", side_effect=fake_post):
        invoke_llm_chat(
            {"llm": {"provider": "ollama", "model_name": "qwen2.5:1.5b", "prompt_caching": {"enabled": True, "ttl_policy": "1h"}}},
            system_prompt="Sys",
            user_input="Hi",
            model_override="qwen2.5:1.5b",
        )
        invoke_llm_chat(
            {"llm": {"provider": "ollama", "model_name": "qwen2.5:1.5b", "prompt_caching": {"enabled": False}}},
            system_prompt="Sys",
            user_input="Hi",
            model_override="qwen2.5:1.5b",
        )

    assert captured_payloads[0]["keep_alive"] == "60m"
    assert "keep_alive" not in captured_payloads[1]


def test_env_kill_switch_overrides_config(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SHILPI_PROMPT_CACHING_DISABLED_PROVIDERS", "groq,anthropic")
    monkeypatch.setenv("SHILPI_PROMPT_CACHING_TTL", "1h")
    pol = load_prompt_caching_policy({"llm": {"prompt_caching": {"enabled": True}}})
    assert pol.is_enabled_for("anthropic") is False
    assert pol.is_enabled_for("groq") is False
    assert pol.is_enabled_for("openai") is True
    assert pol.ttl_policy == "1h"
