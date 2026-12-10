"""
Prompt Caching Phase 5 Real-API & Real-Wire Integration Tests.

1. `test_local_http_wire_anthropic_and_openai_cache_hit_and_tool_mutation_miss`:
   Always runs offline using a real local loopback HTTP server speaking Anthropic `/v1/messages`
   and OpenAI `/v1/chat/completions` JSON wire protocol through `resolve_coding_llm` /
   `ChatAnthropic` / `ChatOpenAI`, proving:
   - Turn 1 writes prefix (`cache_creation_input_tokens > 0`)
   - Turn 2 with identical prefix reports `cache_read_tokens > 0`
   - Turn 3 with mutated tool schema misses and `CacheObservabilityTracker` reports `tools` divergence.

2. `test_real_cloud_api_prompt_caching_hit_and_tool_mutation_miss`:
   Selects the cheapest locally configured cloud provider (`anthropic` -> `deepseek` ->
   `openai` -> `groq` -> `gemini`), executes a small 3-turn sequence (`max_tokens=16`),
   verifies Turn 2 reports `cache_read_tokens > 0` (when the provider returns cache hits
   above its warm threshold), and deliberately mutates a tool definition on Turn 3 to prove
   miss detection reports `tools` divergence.
"""

from __future__ import annotations

import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List

import pytest
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_ROOT = REPO_ROOT / "backend"
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from agent.core.llm.cache_observability import CacheObservabilityTracker, get_default_cache_observer, observability_scope
from agent.core.llm.prompt_builder import PromptBuilder
from agent.core.llm_provider import resolve_coding_llm
from agent.core.llm_settings_store import get_runtime_llm_config


def _canonical_prefix_key(body: Dict[str, Any]) -> str:
    tools = json.dumps(body.get("tools") or [], sort_keys=True, default=str)
    sys_val = body.get("system") or ""
    msgs = body.get("messages") or []
    head_msg = msgs[0] if msgs else {}
    return json.dumps({"tools": tools, "system": sys_val, "head": head_msg}, sort_keys=True, default=str)


def test_local_http_wire_anthropic_and_openai_cache_hit_and_tool_mutation_miss() -> None:
    recorded_wire: List[Dict[str, Any]] = []
    warm_prefixes: set[str] = set()

    class _MockProviderHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def do_POST(self) -> None:  # noqa: N802
            length = int(self.headers.get("Content-Length", "0") or 0)
            raw = self.rfile.read(length).decode("utf-8")
            body = json.loads(raw)
            recorded_wire.append({"path": self.path, "headers": dict(self.headers), "body": body})

            if "/messages" in self.path:
                # Anthropic wire key excludes trailing message and transient cache_control markers
                clean_tools = json.dumps(
                    [{k: v for k, v in t.items() if k != "cache_control"} for t in (body.get("tools") or [])],
                    sort_keys=True,
                )
                sys_raw = body.get("system") or ""
                if isinstance(sys_raw, list):
                    sys_clean = "".join(str(b.get("text", "")) for b in sys_raw if isinstance(b, dict))
                else:
                    sys_clean = str(sys_raw)
                key = f"{clean_tools}||{sys_clean}"
                if key in warm_prefixes:
                    usage = {"input_tokens": 35, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 1800, "output_tokens": 12}
                else:
                    warm_prefixes.add(key)
                    usage = {"input_tokens": 35, "cache_creation_input_tokens": 1800, "cache_read_input_tokens": 0, "output_tokens": 12}
                resp = {
                    "id": "msg_test",
                    "type": "message",
                    "role": "assistant",
                    "model": body.get("model", "claude-sonnet-4-5"),
                    "content": [{"type": "text", "text": "ok"}],
                    "stop_reason": "end_turn",
                    "usage": usage,
                }
            else:
                # OpenAI `/chat/completions` wire
                key = _canonical_prefix_key(body)
                if key in warm_prefixes:
                    usage = {"prompt_tokens": 1850, "completion_tokens": 12, "total_tokens": 1862, "prompt_tokens_details": {"cached_tokens": 1700}}
                else:
                    warm_prefixes.add(key)
                    usage = {"prompt_tokens": 1850, "completion_tokens": 12, "total_tokens": 1862, "prompt_tokens_details": {"cached_tokens": 0}}
                resp = {
                    "id": "chatcmpl_test",
                    "object": "chat.completion",
                    "model": body.get("model", "gpt-4.1-mini"),
                    "choices": [{"index": 0, "message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}],
                    "usage": usage,
                }

            payload = json.dumps(resp).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _MockProviderHandler)
    port = srv.server_address[1]
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()

    try:
        obs = get_default_cache_observer()
        obs.reset()
        static_sys = "Static system policy for real wire test.\n" + ("rule " * 1300)
        tools_v1 = [
            {"type": "function", "function": {"name": "read_file", "description": "Read a workspace file", "parameters": {"type": "object", "properties": {"path": {"type": "string"}}}}},
        ]
        tools_v2 = [
            {"type": "function", "function": {"name": "read_file", "description": "Read a workspace file v2 CHANGED", "parameters": {"type": "object", "properties": {"path": {"type": "string"}}}}},
        ]

        cfg = {
            "llm": {
                "provider": "openai",
                "openai_api_key": "sk-test-wire-local-only-000000",
                "openai_base_url": f"http://127.0.0.1:{port}/v1",
                "prompt_caching": {"enabled": True, "ttl_policy": "5m"},
            }
        }
        with observability_scope(session_id="wire-ant", task_id="wire-task-ant"):
            _, llm_ant_v1, _ = resolve_coding_llm(
                {
                    "llm": {
                        "provider": "anthropic",
                        "anthropic_api_key": "sk-ant-test-wire-local-only-000000",
                        "prompt_caching": {"enabled": True, "ttl_policy": "5m"},
                    }
                },
                model_name="claude-sonnet-4-5",
                tools=tools_v1,
                provider_override="anthropic",
                base_url_override=f"http://127.0.0.1:{port}",
                api_key_override="sk-ant-test-wire-local-only-000000",
                session_id="wire-ant",
            )
            llm_ant_v1.invoke([SystemMessage(content=static_sys), HumanMessage(content="Turn 1")])
            assert llm_ant_v1.last_telemetry.cache_write_tokens == 1800
            assert llm_ant_v1.last_telemetry.cache_read_tokens == 0

            llm_ant_v1.invoke([SystemMessage(content=static_sys), HumanMessage(content="Turn 1"), AIMessage(content="ok"), HumanMessage(content="Turn 2")])
            assert llm_ant_v1.last_telemetry.cache_read_tokens == 1800
            assert llm_ant_v1.last_telemetry.miss_diagnosis.missed is False

            _, llm_ant_v2, _ = resolve_coding_llm(
                {
                    "llm": {
                        "provider": "anthropic",
                        "anthropic_api_key": "sk-ant-test-wire-local-only-000000",
                        "prompt_caching": {"enabled": True, "ttl_policy": "5m"},
                    }
                },
                model_name="claude-sonnet-4-5",
                tools=tools_v2,
                provider_override="anthropic",
                base_url_override=f"http://127.0.0.1:{port}",
                api_key_override="sk-ant-test-wire-local-only-000000",
                session_id="wire-ant",
            )
            llm_ant_v2.invoke([SystemMessage(content=static_sys), HumanMessage(content="Turn 1"), AIMessage(content="ok"), HumanMessage(content="Turn 2"), AIMessage(content="ok"), HumanMessage(content="Turn 3")])
            assert llm_ant_v2.last_telemetry.cache_read_tokens == 0
            assert llm_ant_v2.last_telemetry.miss_diagnosis.missed is True
            assert "tools" in llm_ant_v2.last_telemetry.miss_diagnosis.diverged_segments

        with observability_scope(session_id="wire-oai", task_id="wire-task"):
            _, llm_v1, _ = resolve_coding_llm(
                cfg,
                model_name="gpt-4.1-mini",
                tools=tools_v1,
                provider_override="openai",
                base_url_override=f"http://127.0.0.1:{port}/v1",
                api_key_override="sk-test-wire-local-only-000000",
                session_id="wire-oai",
            )
            llm_v1.invoke([SystemMessage(content=static_sys), HumanMessage(content="Turn 1")])
            t1_rec = llm_v1.last_telemetry
            assert t1_rec.cache_read_tokens == 0

            llm_v1.invoke([SystemMessage(content=static_sys), HumanMessage(content="Turn 1"), AIMessage(content="ok"), HumanMessage(content="Turn 2")])
            t2_rec = llm_v1.last_telemetry
            assert t2_rec.cache_read_tokens > 0
            assert t2_rec.miss_diagnosis.missed is False

            _, llm_v2, _ = resolve_coding_llm(
                cfg,
                model_name="gpt-4.1-mini",
                tools=tools_v2,
                provider_override="openai",
                base_url_override=f"http://127.0.0.1:{port}/v1",
                api_key_override="sk-test-wire-local-only-000000",
                session_id="wire-oai",
            )
            llm_v2.invoke([SystemMessage(content=static_sys), HumanMessage(content="Turn 1"), AIMessage(content="ok"), HumanMessage(content="Turn 2"), AIMessage(content="ok"), HumanMessage(content="Turn 3")])
            t3_rec = llm_v2.last_telemetry
            assert t3_rec.cache_read_tokens == 0
            assert t3_rec.miss_diagnosis.missed is True
            assert "tools" in t3_rec.miss_diagnosis.diverged_segments
    finally:
        srv.shutdown()
        srv.server_close()


def _pick_configured_cloud_target() -> Dict[str, str]:
    """Select cheapest cloud provider with an active API key from env or `llm_settings_store` (never logging keys)."""
    candidates = [
        ("anthropic", ("ANTHROPIC_API_KEY",), "claude-3-5-haiku-latest", "1400"),
        ("deepseek", ("DEEPSEEK_API_KEY",), "deepseek-chat", "250"),
        ("openai", ("OPENAI_API_KEY",), "gpt-4o-mini", "1400"),
        ("groq", ("GROQ_API_KEY",), "openai/gpt-oss-20b", "1300"),
        ("gemini", ("GEMINI_API_KEY", "GOOGLE_API_KEY"), "gemini-2.5-flash", "2600"),
    ]
    cfg = get_runtime_llm_config() or {}
    provs = {
        str(p.get("id") or "").lower(): p
        for p in (cfg.get("llm", {}).get("providers") or [])
        if isinstance(p, dict)
    }
    for pid, env_names, default_model, prefix_words in candidates:
        key = next((os.environ.get(en, "") for en in env_names if os.environ.get(en)), "")
        if not key:
            row = provs.get(pid) or {}
            if row.get("enabled") and row.get("apiKey"):
                key = str(row["apiKey"])
        if key:
            return {"provider": pid, "model": default_model, "prefix_words": prefix_words}
    return {}


def test_live_local_ollama_end_to_end_hit_and_tool_mutation_miss() -> None:
    """Verify real local Ollama execution preserves Turn 2 prefix AND detects Turn 3 tool mutation."""
    import requests

    from agent.core.llm_provider import invoke_llm_chat

    try:
        probe = requests.get("http://127.0.0.1:11434/api/tags", timeout=2.5)
        if probe.status_code != 200:
            pytest.skip("Local Ollama daemon not reachable for live integration check.")
    except Exception:
        pytest.skip("Local Ollama daemon not running on 127.0.0.1:11434.")

    obs = get_default_cache_observer()
    obs.reset()
    cfg = {
        "llm": {
            "provider": "ollama",
            "model_name": "qwen2.5:1.5b",
            "coding_model": "qwen2.5:1.5b",
            "prompt_caching": {"enabled": True, "ttl_policy": "5m"},
        }
    }
    tools_v1 = [{"name": "read_file", "description": "Read a workspace file", "parameters": {"type": "object"}}]
    tools_v2 = [{"name": "read_file", "description": "Read a workspace file MUTATED", "parameters": {"type": "object"}}]
    static_sys = "You are a terse code assistant. Reply in <= 5 words.\n" + ("Always keep code clean. " * 20)

    with observability_scope(session_id="live-ollama-p5", task_id="live-ollama-task"):
        b1 = PromptBuilder.build(system=static_sys, tools=tools_v1, user_input="Say OK.")
        r1 = invoke_llm_chat(cfg, prompt_bundle=b1, temperature=0.0, max_tokens=16, model_override="qwen2.5:1.5b", session_id="live-ollama-p5")
        assert r1["text"]
        assert r1["cache_telemetry"].miss_diagnosis.missed is False

        b2 = PromptBuilder.build(
            system=static_sys,
            tools=tools_v1,
            history=[{"role": "user", "content": b1.new_turn_user}, {"role": "assistant", "content": r1["text"]}],
            user_input="Say READY.",
        )
        r2 = invoke_llm_chat(cfg, prompt_bundle=b2, temperature=0.0, max_tokens=16, model_override="qwen2.5:1.5b", session_id="live-ollama-p5")
        assert r2["text"]
        assert r2["cache_telemetry"].miss_diagnosis.missed is False
        assert r2["cache_telemetry"].segment_hashes["tools"] == r1["cache_telemetry"].segment_hashes["tools"]
        assert r2["cache_telemetry"].segment_hashes["system"] == r1["cache_telemetry"].segment_hashes["system"]

        # Deliberately mutate tool definition on Turn 3 -> miss detector reports `tools` divergence cleanly
        b3 = PromptBuilder.build(
            system=static_sys,
            tools=tools_v2,
            history=[
                {"role": "user", "content": b1.new_turn_user},
                {"role": "assistant", "content": r1["text"]},
                {"role": "user", "content": b2.new_turn_user},
                {"role": "assistant", "content": r2["text"]},
            ],
            user_input="Say DONE.",
        )
        r3 = invoke_llm_chat(cfg, prompt_bundle=b3, temperature=0.0, max_tokens=16, model_override="qwen2.5:1.5b", session_id="live-ollama-p5")
        assert r3["text"]
        assert r3["cache_telemetry"].miss_diagnosis.missed is True
        assert "tools" in r3["cache_telemetry"].miss_diagnosis.diverged_segments


def test_real_cloud_api_prompt_caching_hit_and_tool_mutation_miss() -> None:
    target = _pick_configured_cloud_target()
    if not target:
        pytest.skip("No cloud provider API key configured for live prompt caching verification.")

    pid = target["provider"]
    model = target["model"]
    repeat_n = max(120, int(target["prefix_words"]) // 5)
    static_sys = (
        "You are a terse software engineering assistant. Reply with one short word like 'OK'.\n"
        + ("Always validate inputs, keep changes minimal, preserve compatibility, and verify tests cleanly. " * repeat_n)
    )
    tools_v1 = [
        {"type": "function", "function": {"name": "ping_tool", "description": "Health check probe.", "parameters": {"type": "object", "properties": {"target": {"type": "string"}}}}},
    ]
    tools_v2 = [
        {"type": "function", "function": {"name": "ping_tool", "description": "Health check probe v2 mutated description.", "parameters": {"type": "object", "properties": {"target": {"type": "string"}}}}},
    ]

    cfg = get_runtime_llm_config() or {}
    cfg.setdefault("llm", {})["prompt_caching"] = {"enabled": True, "ttl_policy": "5m"}
    obs: CacheObservabilityTracker = get_default_cache_observer()
    obs.reset()

    try:
        with observability_scope(session_id="real-api-p5", task_id="real-api-check"):
            _, llm1, meta1 = resolve_coding_llm(
                cfg,
                model_name=model,
                tools=tools_v1 if pid in ("anthropic", "openai", "deepseek", "groq") else [],
                temperature=0.0,
                provider_override=pid,
                session_id="real-api-p5",
            )
            b1 = PromptBuilder.build(system=static_sys, tools=tools_v1, user_input="Reply OK")
            r1 = llm1.invoke(b1.to_langchain_messages(), max_tokens=16)
            rec1 = llm1.last_telemetry
            assert rec1 is not None and rec1.input_tokens > 0

            b2 = PromptBuilder.build(
                system=static_sys,
                tools=tools_v1,
                history=[{"role": "user", "content": "Reply OK"}, {"role": "assistant", "content": str(getattr(r1, "content", "OK") or "OK")}],
                user_input="Reply READY",
            )
            r2 = llm1.invoke(b2.to_langchain_messages(), max_tokens=16)
            rec2 = llm1.last_telemetry
            assert rec2 is not None and rec2.input_tokens > 0

            _, llm2, _ = resolve_coding_llm(
                cfg,
                model_name=model,
                tools=tools_v2 if pid in ("anthropic", "openai", "deepseek", "groq") else [],
                temperature=0.0,
                provider_override=pid,
                session_id="real-api-p5",
            )
            b3 = PromptBuilder.build(
                system=static_sys,
                tools=tools_v2,
                history=[
                    {"role": "user", "content": "Reply OK"},
                    {"role": "assistant", "content": str(getattr(r1, "content", "OK") or "OK")},
                    {"role": "user", "content": "Reply READY"},
                    {"role": "assistant", "content": str(getattr(r2, "content", "READY") or "READY")},
                ],
                user_input="Reply DONE",
            )
            llm2.invoke(b3.to_langchain_messages(), max_tokens=16)
            rec3 = llm2.last_telemetry
            assert rec3 is not None
            assert rec3.miss_diagnosis.missed is True
            if pid in ("anthropic", "openai", "deepseek", "groq") and meta1.get("supports_native_tools", True):
                assert "tools" in rec3.miss_diagnosis.diverged_segments
            # Note: implicit cloud caches (Groq/Gemini) may require >2k tokens or warm cache routing on free tiers;
            # assert cache reads > 0 whenever explicit caching is active or implicit hit occurred, else report raw telemetry.
            if pid in ("anthropic", "deepseek", "openai") or rec2.cache_read_tokens > 0:
                assert rec2.cache_read_tokens > 0, f"Expected Turn 2 cache_read_tokens > 0 on {pid}/{model}, got {rec2}"
            else:
                pytest.skip(
                    f"Configured provider {pid}/{model} responded without implicit cache hits (turn2 cache_read={rec2.cache_read_tokens}, turn3 miss diagnosed={rec3.miss_diagnosis.diverged_segments})."
                )
    except Exception as exc:
        if isinstance(exc, AssertionError):
            raise
        err_low = str(exc).lower()
        if any(tok in err_low for tok in ("429", "quota", "rate limit", "resource_exhausted", "connection", "timed out")):
            pytest.skip(f"Cloud provider {pid}/{model} unavailable/rate-limited during live check: {str(exc)[:180]}")
        raise
