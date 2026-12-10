"""
Phase 6 Verification Suite: Settings Persistence, Shared Cost Report Command,
Adapter Call-Site Coverage, API Endpoint, and CACHING.md Documentation.
"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from agent.core.llm.cache_config import load_prompt_caching_policy
from agent.core.llm.cache_observability import (
    CacheObservabilityTracker,
    build_cost_report,
    format_cost_report_markdown,
    get_default_cache_observer,
)
from agent.core.llm.cost_report import run_cost_report_cli
from agent.core.llm.local_runtime import GenerationConfig, OllamaBackend
from agent.core.llm_settings_store import default_llm_settings, flatten_settings_to_llm_config, merge_llm_settings


def test_prompt_caching_settings_persistence_and_normalization() -> None:
    defaults_root = default_llm_settings({})
    defaults = defaults_root["prompt_caching"]
    assert defaults["enabled"] is True
    assert defaults["ttl_policy"] == "5m"
    assert defaults["compaction_token_threshold"] == 24000
    assert defaults["tool_result_max_chars"] == 3500

    merged = merge_llm_settings(
        defaults_root,
        {
            "prompt_caching": {
                "enabled": False,
                "ttl_policy": "INVALID_TTL",
                "disabled_providers": "groq, deepseek, groq",
                "ollama_keep_alive": "60m",
                "enable_prewarm": True,
                "enable_keep_alive": True,
                "prewarm_on_typing": False,
                "compaction_token_threshold": 500,  # clamped >= 2000
                "tool_result_max_chars": 50,        # clamped >= 400
                "low_hit_rate_threshold": 1.8,      # clamped <= 1.0
                "max_keep_alive_cost_fraction": 0.01,  # clamped >= 0.05
            }
        },
    )
    pc = merged["prompt_caching"]
    assert pc["enabled"] is False
    assert pc["ttl_policy"] == "5m"
    assert pc["disabled_providers"] == ["groq", "deepseek"]
    assert pc["ollama_keep_alive"] == "60m"
    assert pc["enable_prewarm"] is True
    assert pc["enable_keep_alive"] is True
    assert pc["prewarm_on_typing"] is False
    assert pc["compaction_token_threshold"] == 2000
    assert pc["tool_result_max_chars"] == 400
    assert pc["low_hit_rate_threshold"] == 1.0
    assert pc["max_keep_alive_cost_fraction"] == 0.05

    flat_cfg = {"llm": flatten_settings_to_llm_config(merged)}
    policy = load_prompt_caching_policy(flat_cfg)
    assert policy.enabled is False
    assert policy.is_enabled_for("groq") is False
    assert policy.enable_prewarm is True
    assert policy.compaction_token_threshold == 2000
    assert policy.tool_result_max_chars == 400


def test_shared_cost_report_cli_and_rule6_redaction(capsys) -> None:
    tracker = CacheObservabilityTracker()
    secret_val = "sk-ant-secret-token-should-never-log-99999"
    sys_msg = [{"role": "system", "content": "Static system instructions\n" + ("policy " * 350)}]

    # Turn 1 write + Turn 2 high hit rate (Anthropic usage: input_tokens is uncached suffix tokens)
    turn1_msgs = sys_msg + [{"role": "user", "content": f"TURN_ONE_SECRET_PROMPT {secret_val}"}]
    turn2_msgs = turn1_msgs + [
        {"role": "assistant", "content": "Done."},
        {"role": "user", "content": "TURN_TWO_FOLLOWUP"},
    ]
    turn3_msgs = turn2_msgs + [
        {"role": "assistant", "content": "Checking."},
        {"role": "user", "content": "TURN_THREE"},
    ]
    tracker.record_call(
        provider_id="anthropic",
        model_name="claude-sonnet-4-5",
        ttl="5m",
        latency_ms=420.0,
        messages=turn1_msgs,
        tools=[{"type": "function", "function": {"name": "read_file", "description": "Read"}}],
        response_or_usage={"input_tokens": 100, "cache_creation_input_tokens": 2100, "cache_read_input_tokens": 0, "output_tokens": 80},
        session_id="p6-sess",
        task_id="p6-task",
    )
    tracker.record_call(
        provider_id="anthropic",
        model_name="claude-sonnet-4-5",
        ttl="5m",
        latency_ms=210.0,
        messages=turn2_msgs,
        tools=[{"type": "function", "function": {"name": "read_file", "description": "Read"}}],
        response_or_usage={"input_tokens": 120, "cache_creation_input_tokens": 80, "cache_read_input_tokens": 2150, "output_tokens": 90},
        session_id="p6-sess",
        task_id="p6-task",
    )
    # Turn 3 deliberate tool miss (history remains append-only)
    tracker.record_call(
        provider_id="anthropic",
        model_name="claude-sonnet-4-5",
        ttl="5m",
        latency_ms=390.0,
        messages=turn3_msgs,
        tools=[{"type": "function", "function": {"name": "read_file", "description": "Read MUTATED"}}],
        response_or_usage={"input_tokens": 150, "cache_creation_input_tokens": 2350, "cache_read_input_tokens": 0, "output_tokens": 50},
        session_id="p6-sess",
        task_id="p6-task",
    )

    report = build_cost_report(tracker=tracker, session_id="p6-sess")
    assert report["summary"]["calls"] == 3
    assert report["session"]["cache_savings_usd"] > 0
    assert len(report["recent_misses"]) == 1
    assert report["recent_misses"][0]["diverged_segments"] == ["tools"]

    md = format_cost_report_markdown(report)
    assert "Prompt Caching Cost Report" in md
    assert "Cost vs Uncached Baseline" in md
    assert "tools" in md
    assert secret_val not in md
    assert "TURN_ONE_SECRET_PROMPT" not in md
    assert secret_val not in json.dumps(report)

    rc = run_cost_report_cli(["--json"])
    assert rc == 0
    out = capsys.readouterr().out
    parsed = json.loads(out)
    assert "summary" in parsed and "policy" in parsed


def test_ollama_backend_and_copilot_suggest_route_through_adapter() -> None:
    obs = get_default_cache_observer()
    obs.reset()

    backend = OllamaBackend(model_name="qwen2.5:1.5b", base_url="http://127.0.0.1:11434")
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {
        "message": {"content": "hello world"},
        "eval_count": 12,
        "eval_duration": 1_000_000_000,
        "prompt_eval_count": 48,
    }
    captured_payloads = []

    def _fake_post(url, json=None, timeout=120, **kw):
        captured_payloads.append((url, json))
        return mock_resp

    with patch("requests.post", side_effect=_fake_post):
        res = backend.generate("say hi", GenerationConfig(max_tokens=32))
    assert res.text == "hello world"
    assert len(captured_payloads) == 1
    assert captured_payloads[0][1].get("keep_alive") == "5m"
    recent = obs.recent_calls(limit=5, session_id="local_runtime")
    assert len(recent) == 1
    assert recent[0].task_id == "local_runtime_generate"


def test_fastapi_cost_report_copilot_suggest_and_docs_present() -> None:
    from fastapi.testclient import TestClient
    from agent.api_server import app

    client = TestClient(app)
    resp = client.get("/api/llm/cache-report?limit=10")
    assert resp.status_code == 200
    data = resp.json()
    assert data["ok"] is True
    assert "summary" in data["report"]
    assert "Prompt Caching Cost Report" in data["markdown"]

    obs = get_default_cache_observer()
    obs.reset()
    mock_fim_resp = SimpleNamespace(
        status_code=200,
        json=lambda: {"response": "return a + b", "prompt_eval_count": 32, "eval_count": 5},
        text="",
    )
    with (
        patch("agent.api_server._get_full_config", return_value={"llm": {}}),
        patch("agent.core.llm_provider.resolve_provider_connection", return_value={
            "driver": "ollama",
            "provider_id": "ollama",
            "model_name": "qwen2.5:1.5b",
            "base_url": "http://127.0.0.1:11434",
            "api_key": "",
        }),
        patch("httpx.AsyncClient.post", return_value=mock_fim_resp),
    ):
        sug = client.post(
            "/api/copilot/suggest",
            json={
                "active_file": "math.py",
                "file_content": "def add(a, b):\n    ",
                "cursor_line": 2,
                "cursor_column": 5,
            },
        )
        assert sug.status_code == 200
        assert sug.json()["suggestions"][0]["text"] == "return a + b"
    fim_calls = obs.recent_calls(limit=5, task_id="inline_suggest")
    assert len(fim_calls) == 1

    repo_root = Path(__file__).resolve().parents[2]
    caching_doc = (repo_root / "docs" / "benchmarks" / "CACHING.md").read_text(encoding="utf-8")
    for required in (
        "PromptBuilder",
        "What Breaks the Cache",
        "SHILPI_PROMPT_CACHING_ENABLED",
        "cost_report",
        "/cost-report",
        "BASELINE.json",
    ):
        assert required in caching_doc
