"""
ACP (Agent Client Protocol) Stdio JSON-RPC 2.0 Server for Shilpi.

Allows any ACP-compatible client or editor (including Shilpi's own ACP manager,
Zed, JetBrains, etc.) to launch Shilpi via:
    python -m agent.acp_server
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import uuid
from typing import Any, Dict, Optional

if os.name == "nt":
    asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())


def _write_json_line(obj: Dict[str, Any]) -> None:
    line = json.dumps(obj, ensure_ascii=False) + "\n"
    sys.stdout.write(line)
    sys.stdout.flush()


class ShilpiAcpServer:
    def __init__(self) -> None:
        self.sessions: Dict[str, Dict[str, Any]] = {}
        self.cancelled_sessions: set[str] = set()

    def _load_config(self) -> Dict[str, Any]:
        try:
            from agent.core.llm_settings_store import get_runtime_llm_config
            return get_runtime_llm_config({})
        except Exception:
            return {"llm": {}}

    async def handle_request(self, req_id: Any, method: str, params: Dict[str, Any]) -> None:
        try:
            if method == "initialize":
                _write_json_line({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "protocolVersion": 1,
                        "agentInfo": {
                            "name": "shilpi-agent",
                            "title": "Shilpi Coding Agent",
                            "version": "1.0.0",
                        },
                        "agentCapabilities": {
                            "loadSession": False,
                            "promptCapabilities": {"image": False, "embeddedContext": True},
                        },
                    },
                })
                return

            if method == "session/new":
                sid = f"shilpi-acp-{uuid.uuid4().hex[:10]}"
                self.sessions[sid] = {
                    "cwd": params.get("cwd") or os.getcwd(),
                    "mcpServers": params.get("mcpServers") or [],
                    "history": [],
                }
                _write_json_line({"jsonrpc": "2.0", "id": req_id, "result": {"sessionId": sid}})
                return

            if method == "session/prompt":
                sid = str(params.get("sessionId") or "")
                sess = self.sessions.get(sid)
                if not sess:
                    _write_json_line({
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "error": {"code": -32002, "message": f"Unknown ACP session: {sid}"},
                    })
                    return

                self.cancelled_sessions.discard(sid)
                prompt_items = params.get("prompt") or []
                text_parts = [
                    str(p.get("text") or "")
                    for p in prompt_items
                    if isinstance(p, dict) and p.get("text")
                ]
                instruction = "\n".join(text_parts).strip()

                from agent.coding.claude_hook import ClaudeCodeHookEngine

                engine = ClaudeCodeHookEngine(config=self._load_config())

                async def _emit(ev: Dict[str, Any]) -> None:
                    etype = ev.get("type")
                    if etype == "thought" and ev.get("text"):
                        _write_json_line({
                            "jsonrpc": "2.0",
                            "method": "session/update",
                            "params": {
                                "sessionId": sid,
                                "update": {
                                    "sessionUpdate": "agent_thought_chunk",
                                    "content": {"type": "text", "text": str(ev["text"])},
                                },
                            },
                        })
                    elif etype == "task_update" and isinstance(ev.get("tasks"), list):
                        _write_json_line({
                            "jsonrpc": "2.0",
                            "method": "session/update",
                            "params": {
                                "sessionId": sid,
                                "update": {
                                    "sessionUpdate": "plan",
                                    "entries": [
                                        {
                                            "content": str(t.get("title") or ""),
                                            "status": str(t.get("status") or "pending"),
                                            "priority": "medium",
                                        }
                                        for t in ev["tasks"]
                                    ],
                                },
                            },
                        })
                    elif etype == "tool_start":
                        _write_json_line({
                            "jsonrpc": "2.0",
                            "method": "session/update",
                            "params": {
                                "sessionId": sid,
                                "update": {
                                    "sessionUpdate": "tool_call",
                                    "toolCallId": str(ev.get("id") or ""),
                                    "title": str(ev.get("label") or ev.get("tool") or "Tool"),
                                    "kind": str(ev.get("tool") or "other"),
                                    "status": "in_progress",
                                    "locations": [{"path": str(ev["target"])}] if ev.get("target") else [],
                                },
                            },
                        })
                    elif etype == "tool_done":
                        _write_json_line({
                            "jsonrpc": "2.0",
                            "method": "session/update",
                            "params": {
                                "sessionId": sid,
                                "update": {
                                    "sessionUpdate": "tool_call_update",
                                    "toolCallId": str(ev.get("id") or ""),
                                    "title": str(ev.get("label") or ev.get("tool") or "Tool"),
                                    "status": "failed" if ev.get("status") == "error" else "completed",
                                },
                            },
                        })
                    elif etype == "final" and ev.get("summary"):
                        _write_json_line({
                            "jsonrpc": "2.0",
                            "method": "session/update",
                            "params": {
                                "sessionId": sid,
                                "update": {
                                    "sessionUpdate": "agent_message_chunk",
                                    "content": {"type": "text", "text": str(ev["summary"])},
                                },
                            },
                        })

                try:
                    result = await engine.run(
                        instruction=instruction,
                        workspace_root=sess["cwd"],
                        history=sess["history"],
                        auto_approve_commands=True,
                        mcp_servers=sess["mcpServers"],
                        emit=_emit,
                        is_cancelled=lambda: sid in self.cancelled_sessions,
                    )
                except asyncio.CancelledError:
                    _write_json_line({
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {"stopReason": "cancelled", "text": ""},
                    })
                    return
                sess["history"].append({"role": "user", "content": instruction[:1000]})
                sess["history"].append({"role": "assistant", "content": str(result.get("summary") or "")[:1000]})

                _write_json_line({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "stopReason": "cancelled" if sid in self.cancelled_sessions else "end_turn",
                        "text": result.get("summary") or "",
                    },
                })
                return

            _write_json_line({
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32601, "message": f"Method not found: {method}"},
            })
        except Exception as exc:
            _write_json_line({
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32000, "message": str(exc)},
            })

    async def handle_notification(self, method: str, params: Dict[str, Any]) -> None:
        if method == "session/cancel":
            sid = str(params.get("sessionId") or "")
            if sid:
                self.cancelled_sessions.add(sid)

    async def serve(self) -> None:
        loop = asyncio.get_running_loop()
        while True:
            raw_line = await loop.run_in_executor(None, sys.stdin.readline)
            if not raw_line:
                break
            line = raw_line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except Exception:
                continue
            if not isinstance(msg, dict):
                continue
            method = msg.get("method")
            params = msg.get("params") or {}
            if "id" in msg and msg["id"] is not None and isinstance(method, str):
                asyncio.create_task(self.handle_request(msg["id"], method, params))
            elif isinstance(method, str):
                await self.handle_notification(method, params)


if __name__ == "__main__":
    asyncio.run(ShilpiAcpServer().serve())
