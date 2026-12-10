"""
Async MCP (Model Context Protocol) client for Python coding agents.

Supports both stdio child-process transports and HTTP/Streamable-HTTP/SSE endpoints
without extra third-party MCP SDK dependencies.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
from typing import Any, Dict, List, Optional, Tuple

import httpx

logger = logging.getLogger("CodingMCPClient")


def _slug(raw: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]+", "_", (raw or "").strip()).strip("_").lower()
    return cleaned or "server"


class _StdioMcpSession:
    def __init__(self, name: str, command: str, args: List[str], env: Dict[str, str], cwd: Optional[str]):
        self.name = name
        self.command = command
        self.args = args
        self.env = env
        self.cwd = cwd
        self.proc: Optional[asyncio.subprocess.Process] = None
        self._next_id = 1
        self._pending: Dict[int, asyncio.Future] = {}
        self._reader_task: Optional[asyncio.Task] = None

    async def start(self) -> None:
        merged_env = os.environ.copy()
        for k, v in (self.env or {}).items():
            if isinstance(v, str):
                merged_env[k] = v

        work_dir = self.cwd if (self.cwd and os.path.isdir(self.cwd)) else None
        self.proc = await asyncio.create_subprocess_exec(
            self.command,
            *(self.args or []),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            env=merged_env,
            cwd=work_dir,
        )
        self._reader_task = asyncio.create_task(self._read_loop())

    async def _read_loop(self) -> None:
        if not self.proc or not self.proc.stdout:
            return
        try:
            while True:
                line_bytes = await self.proc.stdout.readline()
                if not line_bytes:
                    break
                line = line_bytes.decode("utf-8", errors="replace").strip()
                if not line:
                    continue
                if line.lower().startswith("content-length:"):
                    try:
                        length = int(line.split(":", 1)[1].strip())
                        while True:
                            hdr = await self.proc.stdout.readline()
                            if not hdr or hdr in (b"\r\n", b"\n"):
                                break
                        body_bytes = await self.proc.stdout.readexactly(length)
                        line = body_bytes.decode("utf-8", errors="replace").strip()
                    except Exception:
                        continue
                try:
                    msg = json.loads(line)
                except Exception:
                    continue
                msg_id = msg.get("id")
                if msg_id is not None and msg_id in self._pending:
                    fut = self._pending.pop(msg_id)
                    if not fut.done():
                        if "error" in msg and msg["error"] is not None:
                            err = msg["error"]
                            err_msg = err.get("message") if isinstance(err, dict) else str(err)
                            fut.set_exception(RuntimeError(err_msg or "MCP error"))
                        else:
                            fut.set_result(msg.get("result"))
        except Exception:
            pass
        finally:
            for fut in self._pending.values():
                if not fut.done():
                    fut.set_exception(RuntimeError(f"MCP stdio session '{self.name}' closed"))
            self._pending.clear()

    async def request(self, method: str, params: Optional[Dict[str, Any]] = None, timeout: float = 15.0) -> Any:
        if not self.proc or not self.proc.stdin or self.proc.returncode is not None:
            raise RuntimeError(f"MCP server '{self.name}' is not running")
        req_id = self._next_id
        self._next_id += 1
        loop = asyncio.get_running_loop()
        fut: asyncio.Future = loop.create_future()
        self._pending[req_id] = fut
        payload = json.dumps({"jsonrpc": "2.0", "id": req_id, "method": method, "params": params or {}}) + "\n"
        self.proc.stdin.write(payload.encode("utf-8"))
        await self.proc.stdin.drain()
        return await asyncio.wait_for(fut, timeout=timeout)

    async def notify(self, method: str, params: Optional[Dict[str, Any]] = None) -> None:
        if not self.proc or not self.proc.stdin or self.proc.returncode is not None:
            return
        payload = json.dumps({"jsonrpc": "2.0", "method": method, "params": params or {}}) + "\n"
        self.proc.stdin.write(payload.encode("utf-8"))
        await self.proc.stdin.drain()

    async def close(self) -> None:
        for fut in self._pending.values():
            if not fut.done():
                fut.cancel()
        self._pending.clear()
        if self._reader_task and not self._reader_task.done():
            self._reader_task.cancel()
        if self.proc and self.proc.returncode is None:
            try:
                self.proc.terminate()
                await asyncio.wait_for(self.proc.wait(), timeout=2.0)
            except Exception:
                try:
                    self.proc.kill()
                except Exception:
                    pass


class _HttpMcpSession:
    def __init__(self, name: str, url: str, headers: Dict[str, str]):
        self.name = name
        self.url = url
        self.headers = headers or {}
        self._next_id = 1
        self._session_id: Optional[str] = None
        self._client = httpx.AsyncClient(timeout=20.0)

    async def request(self, method: str, params: Optional[Dict[str, Any]] = None, timeout: float = 20.0) -> Any:
        req_id = self._next_id
        self._next_id += 1
        hdrs = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            **self.headers,
        }
        if self._session_id:
            hdrs["Mcp-Session-Id"] = self._session_id
        res = await self._client.post(
            self.url,
            headers=hdrs,
            json={"jsonrpc": "2.0", "id": req_id, "method": method, "params": params or {}},
            timeout=timeout,
        )
        sid = res.headers.get("mcp-session-id")
        if sid:
            self._session_id = sid
        res.raise_for_status()
        ctype = res.headers.get("content-type", "")
        if "text/event-stream" in ctype:
            parsed = _parse_sse_jsonrpc(res.text, req_id)
            if not parsed:
                raise RuntimeError(f"Empty SSE response from '{self.name}'")
        else:
            parsed = res.json()
        if isinstance(parsed, dict) and parsed.get("error"):
            err = parsed["error"]
            raise RuntimeError(err.get("message") if isinstance(err, dict) else str(err))
        return parsed.get("result") if isinstance(parsed, dict) else parsed

    async def notify(self, method: str, params: Optional[Dict[str, Any]] = None) -> None:
        try:
            hdrs = {"Content-Type": "application/json", **self.headers}
            if self._session_id:
                hdrs["Mcp-Session-Id"] = self._session_id
            await self._client.post(
                self.url,
                headers=hdrs,
                json={"jsonrpc": "2.0", "method": method, "params": params or {}},
            )
        except Exception:
            pass

    async def close(self) -> None:
        await self._client.aclose()


def _parse_sse_jsonrpc(sse_text: str, expected_id: int) -> Optional[Dict[str, Any]]:
    fallback: Optional[Dict[str, Any]] = None
    for block in re.split(r"\r?\n\r?\n", sse_text):
        data_lines = [ln[5:].strip() for ln in block.splitlines() if ln.startswith("data:")]
        if not data_lines:
            continue
        try:
            msg = json.loads("\n".join(data_lines))
        except Exception:
            continue
        if isinstance(msg, dict) and msg.get("id") == expected_id:
            return msg
        if isinstance(msg, dict) and ("result" in msg or "error" in msg):
            fallback = msg
    return fallback


class McpToolManager:
    """Manages active MCP tool connections for a single coding agent run."""

    def __init__(self) -> None:
        self._sessions: Dict[str, Any] = {}
        self._tool_map: Dict[str, Tuple[str, str, Dict[str, Any]]] = {}  # exposed_name -> (server_key, raw_tool_name, schema)

    async def connect_servers(self, servers: List[Dict[str, Any]], cwd: Optional[str] = None) -> None:
        for srv in servers or []:
            if not isinstance(srv, dict) or srv.get("enabled") is False:
                continue
            srv_name = str(srv.get("name") or srv.get("id") or "mcp")
            srv_slug = _slug(srv_name)
            try:
                transport = str(srv.get("transport") or ("http" if srv.get("url") else "stdio")).lower()
                if transport == "http" and srv.get("url"):
                    sess = _HttpMcpSession(srv_name, str(srv["url"]), srv.get("headers") or {})
                elif srv.get("command"):
                    sess = _StdioMcpSession(
                        srv_name,
                        str(srv["command"]),
                        [str(a) for a in (srv.get("args") or [])],
                        srv.get("env") or {},
                        cwd,
                    )
                    await sess.start()
                else:
                    continue

                await sess.request(
                    "initialize",
                    {
                        "protocolVersion": "2024-11-05",
                        "capabilities": {"tools": {}},
                        "clientInfo": {"name": "Shilpi-Classic", "version": "1.0.0"},
                    },
                    timeout=10.0,
                )
                await sess.notify("notifications/initialized", {})
                tools_res = await sess.request("tools/list", {}, timeout=10.0)
                self._sessions[srv_slug] = sess

                for t in (tools_res or {}).get("tools") or []:
                    raw_tname = str(t.get("name") or "").strip()
                    if not raw_tname:
                        continue
                    exposed = f"mcp__{srv_slug}__{_slug(raw_tname)}"
                    self._tool_map[exposed] = (
                        srv_slug,
                        raw_tname,
                        {
                            "name": exposed,
                            "description": f"[MCP:{srv_name}] {t.get('description') or raw_tname}",
                            "parameters": t.get("inputSchema") or {"type": "object", "properties": {}},
                        },
                    )
            except Exception as exc:
                logger.warning("Failed connecting MCP server '%s': %s", srv_name, exc)

    def get_langchain_tool_schemas(self) -> List[Dict[str, Any]]:
        schemas: List[Dict[str, Any]] = []
        for _, _, meta in self._tool_map.values():
            schemas.append({"type": "function", "function": meta})
        return schemas

    def get_prompt_docs(self) -> str:
        if not self._tool_map:
            return ""
        lines = ["External MCP Tools available via tool calls:"]
        for exposed, (_, _, meta) in self._tool_map.items():
            lines.append(f"- `{exposed}`: {meta.get('description', '')}")
        return "\n".join(lines)

    def is_mcp_tool(self, name: str) -> bool:
        return name in self._tool_map

    async def call_tool(self, exposed_name: str, arguments: Dict[str, Any]) -> str:
        entry = self._tool_map.get(exposed_name)
        if not entry:
            raise ValueError(f"Unknown MCP tool: {exposed_name}")
        srv_slug, raw_name, _ = entry
        sess = self._sessions.get(srv_slug)
        if not sess:
            raise RuntimeError(f"MCP session '{srv_slug}' not connected")
        res = await sess.request("tools/call", {"name": raw_name, "arguments": arguments or {}}, timeout=30.0)
        if isinstance(res, dict) and isinstance(res.get("content"), list):
            parts: List[str] = []
            for item in res["content"]:
                if isinstance(item, dict) and item.get("text"):
                    parts.append(str(item["text"]))
                else:
                    parts.append(json.dumps(item, ensure_ascii=False))
            return "\n".join(parts)
        return json.dumps(res, ensure_ascii=False)

    async def close(self) -> None:
        for sess in list(self._sessions.values()):
            try:
                await sess.close()
            except Exception:
                pass
        self._sessions.clear()
        self._tool_map.clear()
