"""
Unit & Integration Tests for Prompt Caching Phase 4: Observability & Miss Diagnosis.

Covers:
1. Usage normalization across Anthropic (`input_tokens` uncached + `cache_creation_input_tokens`
   with `5m`/`1h` breakdown + `cache_read_input_tokens`), LangChain `usage_metadata`, OpenAI
   `prompt_tokens_details.cached_tokens`, Gemini `usageMetadata.cachedContentTokenCount`,
   DeepSeek `prompt_cache_hit_tokens`, and Ollama `prompt_eval_count`.
2. Per-call logging (model, TTL, input/write/read/output tokens, latency, NO prompt text or secrets).
3. Per-session and per-task rollups: `cache_hit_rate = cache_read / input`, cached cost vs
   uncached cost using verified multipliers, and low-hit-rate flag after turn 2.
4. Segment-hash miss diagnosis (`tools`, `system`, `stable_context`, `history_prefix`, `model`,
   `ttl_expired`, `below_min_cache_tokens`) + provider diagnostics tooling references.
5. Transparent automatic instrumentation through `CachingChatModelWrapper` (`.invoke` + `.stream`).
"""

from __future__ import annotations

import logging
import sys
from pathlib import Path
from typing import Any, Dict, List
from unittest.mock import MagicMock

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_ROOT = REPO_ROOT / "backend"
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from agent.core.llm.cache_config import PromptCachingPolicy, calculate_cost_usd, calculate_uncached_cost_usd
from agent.core.llm.cache_observability import (
    CacheObservabilityTracker,
    extract_usage_metrics,
    get_default_cache_observer,
    observability_scope,
)
from agent.core.llm.cache_strategy import CachingChatModelWrapper
from agent.core.llm.prompt_builder import AppendOnlyHistory, PromptBuilder, VolatileContext


def test_provider_usage_extraction_and_mixed_ttl_cost_math() -> None:
    # 1) Anthropic native usage where input_tokens is trailing uncached tokens AFTER breakpoints
    anth = extract_usage_metrics(
        "anthropic",
        {
            "usage": {
                "input_tokens": 120,
                "cache_creation_input_tokens": 1500,
                "cache_read_input_tokens": 3000,
                "output_tokens": 200,
                "cache_creation": {
                    "ephemeral_5m_input_tokens": 500,
                    "ephemeral_1h_input_tokens": 1000,
                },
            }
        },
    )
    assert anth.input_tokens == 4620
    assert anth.uncached_input_tokens == 120
    assert anth.cache_write_tokens == 1500
    assert anth.cache_write_5m_tokens == 500
    assert anth.cache_write_1h_tokens == 1000
    assert anth.cache_read_tokens == 3000
    assert anth.output_tokens == 200

    # Mixed-TTL exact cost math from cache_config.py verified table (claude-sonnet-4-5: $3/M in, $15/M out)
    cost = calculate_cost_usd(
        "anthropic",
        "claude-sonnet-4-5",
        input_tokens=anth.input_tokens,
        output_tokens=anth.output_tokens,
        cache_creation_tokens=anth.cache_write_tokens,
        cache_read_tokens=anth.cache_read_tokens,
        cache_creation_5m_tokens=500,
        cache_creation_1h_tokens=1000,
    )
    # (120*3.0 + 500*3.75 + 1000*6.0 + 3000*0.30 + 200*15.0) / 1e6 = 0.012135
    assert abs(cost - 0.012135) < 1e-7
    uncached = calculate_uncached_cost_usd("anthropic", "claude-sonnet-4-5", input_tokens=4620, output_tokens=200)
    assert uncached > cost

    # 2) OpenAI `prompt_tokens_details.cached_tokens`
    oai = extract_usage_metrics(
        "openai",
        {"usage": {"prompt_tokens": 4000, "completion_tokens": 100, "prompt_tokens_details": {"cached_tokens": 3072}}},
    )
    assert oai.input_tokens == 4000 and oai.cache_read_tokens == 3072 and oai.uncached_input_tokens == 928

    # 3) Gemini `usageMetadata.cachedContentTokenCount`
    gem = extract_usage_metrics(
        "gemini",
        {"usageMetadata": {"promptTokenCount": 8000, "candidatesTokenCount": 90, "cachedContentTokenCount": 6500}},
    )
    assert gem.input_tokens == 8000 and gem.cache_read_tokens == 6500 and gem.output_tokens == 90

    # 4) DeepSeek `prompt_cache_hit_tokens`
    ds = extract_usage_metrics(
        "deepseek",
        {"usage": {"prompt_tokens": 2000, "completion_tokens": 50, "prompt_cache_hit_tokens": 1536, "prompt_cache_miss_tokens": 464}},
    )
    assert ds.input_tokens == 2000 and ds.cache_read_tokens == 1536

    # 5) Ollama `/api/chat` payload
    ol = extract_usage_metrics("ollama", {"prompt_eval_count": 780, "eval_count": 42, "prompt_eval_duration": 15_000_000})
    assert ol.input_tokens == 780 and ol.output_tokens == 42 and ol.usage_source == "ollama_usage"


def test_session_and_task_rollups_low_hit_flag_and_miss_diagnosis(caplog) -> None:
    tracker = CacheObservabilityTracker()
    pol = PromptCachingPolicy(enabled=True, ttl_policy="5m", low_hit_rate_threshold=0.50)
    tools_v1 = [
        {"name": "read_file", "description": "Read a workspace file", "parameters": {"type": "object"}},
        {"name": "run_command", "description": "Run command", "parameters": {"type": "object"}},
    ]
    tools_v2 = [
        {"name": "read_file", "description": "Read a workspace file v2 CHANGED", "parameters": {"type": "object"}},
        {"name": "run_command", "description": "Run command", "parameters": {"type": "object"}},
    ]
    secret_sentinel = "SECRET_PROMPT_CANARY_sk-proj-" + "Q" * 24

    hist = AppendOnlyHistory()
    # Turn 1 (Task A): cold write -> 2000 write tokens, 0 read tokens, NOT flagged as miss
    b1 = PromptBuilder.build(
        system="Static rules cleanly defined.",
        stable_context="Stable repo instructions.",
        tools=tools_v1,
        history=hist,
        user_input=f"Inspect main.py ({secret_sentinel})",
        volatile_context=VolatileContext(cwd="/repo"),
    )
    hist.append_user(b1.new_turn_user)
    hist.append_assistant("Read main.py cleanly.")

    with caplog.at_level(logging.INFO, logger="core.llm.cache_observability"):
        rec1 = tracker.record_call(
            session_id="sess-obs-1",
            task_id="task-A",
            provider_id="anthropic",
            model_name="claude-sonnet-4-5",
            ttl="5m",
            latency_ms=820.0,
            messages=b1.to_dict_messages(),
            tools=tools_v1,
            prompt_bundle=b1,
            response_or_usage={"usage": {"input_tokens": 100, "cache_creation_input_tokens": 2000, "cache_read_input_tokens": 0, "output_tokens": 80}},
            policy=pol,
        )
        assert rec1.turn_index == 1
        assert rec1.miss_diagnosis.missed is False
        assert rec1.low_hit_rate_flag is False

        # Turn 2 (Task A): unchanged tools/system/stable + append-only history -> cache HIT!
        b2 = PromptBuilder.build(
            system="Static rules cleanly defined.",
            stable_context="Stable repo instructions.",
            tools=tools_v1,
            history=hist,
            user_input="Add unit test.",
            volatile_context=VolatileContext(cwd="/repo"),
        )
        hist.append_user(b2.new_turn_user)
        hist.append_assistant("Added test.")
        rec2 = tracker.record_call(
            session_id="sess-obs-1",
            task_id="task-A",
            provider_id="anthropic",
            model_name="claude-sonnet-4-5",
            ttl="5m",
            latency_ms=410.0,
            messages=b2.to_dict_messages(),
            tools=tools_v1,
            prompt_bundle=b2,
            response_or_usage={"usage": {"input_tokens": 120, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 2100, "output_tokens": 95}},
            policy=pol,
        )
        assert rec2.miss_diagnosis.missed is False
        assert rec2.cache_hit_rate > 0.90
        assert rec2.cache_savings_usd > 0.0
        assert rec2.low_hit_rate_flag is False

        # Turn 3 (Task B): deliberately mutate a tool definition -> misses & diagnoses `tools` divergence + flags low hit rate!
        b3 = PromptBuilder.build(
            system="Static rules cleanly defined.",
            stable_context="Stable repo instructions.",
            tools=tools_v2,
            history=hist,
            user_input="Verify build.",
        )
        rec3 = tracker.record_call(
            session_id="sess-obs-1",
            task_id="task-B",
            provider_id="anthropic",
            model_name="claude-sonnet-4-5",
            ttl="5m",
            latency_ms=910.0,
            messages=b3.to_dict_messages(),
            tools=tools_v2,
            prompt_bundle=b3,
            response_or_usage={"usage": {"input_tokens": 150, "cache_creation_input_tokens": 2200, "cache_read_input_tokens": 0, "output_tokens": 60}},
            policy=pol,
        )
        assert rec3.miss_diagnosis.missed is True
        assert "tools" in rec3.miss_diagnosis.diverged_segments
        assert "platform.claude.com/usage/cache" in rec3.miss_diagnosis.provider_diagnostics_tooling
        assert rec3.low_hit_rate_flag is True

        # Turn 4 (same task B): deliberately alter stable_context AND history prefix (compaction shrinkage) + exceed TTL
        b4 = PromptBuilder.build(
            system="Static rules cleanly defined.",
            stable_context="Modified CLAUDE.md!",
            tools=tools_v2,
            history=[{"role": "user", "content": "Shortened compacted summary"}],
            user_input="Run tests.",
        )
        rec4 = tracker.record_call(
            session_id="sess-obs-1",
            task_id="task-B",
            provider_id="anthropic",
            model_name="claude-sonnet-4-5",
            ttl="5m",
            latency_ms=950.0,
            messages=b4.to_dict_messages(),
            tools=tools_v2,
            prompt_bundle=b4,
            response_or_usage={"usage": {"input_tokens": 140, "cache_creation_input_tokens": 1800, "cache_read_input_tokens": 0, "output_tokens": 50}},
            policy=pol,
            call_started_monotonic=1000.0,
            ttl_seconds=300,
        )
        assert rec4.miss_diagnosis.missed is True
        assert "stable_context" in rec4.miss_diagnosis.diverged_segments
        assert "history_prefix" in rec4.miss_diagnosis.diverged_segments

    # Verify Rule 6: NEVER log raw prompt contents or secrets in logs
    log_blob = "\n".join(rec.getMessage() for rec in caplog.records)
    assert secret_sentinel not in log_blob
    assert "Static rules cleanly defined." not in log_blob
    assert "PromptCacheCall" in log_blob

    # Per-task and per-session rollups
    task_a = tracker.get_task_metrics("task-A")
    task_b = tracker.get_task_metrics("task-B")
    sess = tracker.get_session_metrics("sess-obs-1")
    assert task_a.calls == 2 and task_a.low_hit_rate_flagged is False
    assert task_a.cache_savings_usd > 0.0
    assert task_b.calls == 2 and task_b.low_hit_rate_flagged is True and task_b.miss_count == 2
    assert sess.calls == 4
    assert abs(sess.cache_hit_rate - round(2100 / sess.total_input_tokens, 4)) < 1e-4
    assert abs(sess.cache_savings_usd - (sess.uncached_cost_usd - sess.cost_usd)) < 1e-6


def test_caching_wrapper_invoke_and_stream_record_observability_automatically() -> None:
    obs = get_default_cache_observer()
    obs.reset()

    fake_inner = MagicMock()
    resp_turn1 = MagicMock()
    resp_turn1.content = "First reply."
    resp_turn1.usage_metadata = {
        "input_tokens": 2200,
        "output_tokens": 40,
        "input_token_details": {"cache_creation": 2000, "cache_read": 0},
    }
    resp_turn1.response_metadata = {}

    chunk_text = MagicMock(content="Streamed ", usage_metadata=None, response_metadata={})
    chunk_usage = MagicMock(
        content="reply.",
        usage_metadata={"input_tokens": 2350, "output_tokens": 35, "input_token_details": {"cache_creation": 0, "cache_read": 2150}},
        response_metadata={},
    )
    fake_inner.invoke = MagicMock(return_value=resp_turn1)
    fake_inner.stream = MagicMock(return_value=iter([chunk_text, chunk_usage]))

    wrapper = CachingChatModelWrapper(
        fake_inner,
        provider_id="anthropic",
        model_name="claude-sonnet-4-5",
        tools_snapshot=[{"name": "read_file", "description": "Read file", "parameters": {"type": "object"}}],
        tools_are_bound=True,
        session_id="wrap-sess",
    )

    with observability_scope(session_id="wrap-sess", task_id="wrap-task"):
        b1 = PromptBuilder.build(system="Static prompt " * 200, user_input="Step 1")
        wrapper.invoke(b1.to_dict_messages())

        b2 = PromptBuilder.build(
            system="Static prompt " * 200,
            history=[{"role": "user", "content": "Step 1"}, {"role": "assistant", "content": "First reply."}],
            user_input="Step 2",
        )
        chunks = list(wrapper.stream(b2.to_dict_messages()))
        assert "".join(c.content for c in chunks) == "Streamed reply."

    metrics = obs.get_task_metrics("wrap-task")
    assert metrics.calls == 2
    assert metrics.total_cache_write_tokens == 2000
    assert metrics.total_cache_read_tokens == 2150
    assert metrics.cache_savings_usd > 0.0
    assert metrics.miss_count == 0
