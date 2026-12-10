"""
Shilpi Python Agent SDK.

Zero-dependency (stdlib-only) SDK for creating agents, registering custom tools,
spawning parallel subagents, subscribing to live events, pairing with Remote Control,
and running over HTTP daemon, Remote Control SSE, or ACP stdio.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, Generator, List, Optional


EventHandler = Callable[[Dict[str, Any]], None]
ToolHandler = Callable[[Dict[str, Any]], Any]


@dataclass
class RegisteredTool:
    name: str
    description: str
    parameters: Dict[str, Any]
    handler: ToolHandler


@dataclass
class ShilpiAgentConfig:
    name: str = "shilpi-sdk-agent"
    model: str = "auto"
    provider: Optional[str] = None
    api_key: Optional[str] = None
    base_url: Optional[str] = None
    workspace_root: Optional[str] = None
    system_prompt: Optional[str] = None
    ask_before_editing: bool = False
    auto_approve_commands: bool = False
    mcp_servers: List[Dict[str, Any]] = field(default_factory=list)
    hooks: List[Dict[str, Any]] = field(default_factory=list)


class ShilpiSdkAgent:
    """Configured agent handle bound to a ShilpiClient."""

    def __init__(self, client: "ShilpiClient", config: ShilpiAgentConfig) -> None:
        self.client = client
        self.config = config
        self.tools: Dict[str, RegisteredTool] = {}

    def register_tool(
        self,
        name: str,
        description: str,
        parameters: Optional[Dict[str, Any]] = None,
        handler: Optional[ToolHandler] = None,
    ) -> RegisteredTool:
        def _default_handler(args: Dict[str, Any]) -> Dict[str, Any]:
            return {"ok": True, "tool": name, "args": args}

        tool = RegisteredTool(
            name=name,
            description=description,
            parameters=parameters or {"type": "object", "properties": {}},
            handler=handler or _default_handler,
        )
        self.tools[name] = tool
        return tool

    def invoke_registered_tool(self, name: str, args: Optional[Dict[str, Any]] = None) -> Any:
        tool = self.tools.get(name) or self.client.tools.get(name)
        if not tool:
            raise KeyError(f"Registered tool '{name}' not found")
        return tool.handler(args or {})

    def build_context_instructions(self) -> Optional[str]:
        parts: List[str] = []
        if self.config.system_prompt:
            parts.append(self.config.system_prompt)
        merged = {**self.client.tools, **self.tools}
        if merged:
            lines = ["Registered SDK Tools:"]
            for t in merged.values():
                lines.append(f"- `{t.name}`: {t.description}")
            parts.append("\n".join(lines))
        return "\n\n".join(parts) if parts else None

    def run_stream(
        self,
        instruction: str,
        *,
        on_event: Optional[EventHandler] = None,
        workspace_root: Optional[str] = None,
        history: Optional[List[Dict[str, str]]] = None,
    ) -> List[Dict[str, Any]]:
        ws = workspace_root or self.config.workspace_root or os.getcwd()
        if self.client.remote_url and self.client.remote_token:
            return self.client.run_remote_stream(
                instruction,
                workspace_root=ws,
                model=self.config.model,
                on_event=on_event,
            )

        events: List[Dict[str, Any]] = []
        for ev in self.client.iter_daemon_stream(
            instruction=instruction,
            model=self.config.model,
            provider=self.config.provider,
            api_key=self.config.api_key,
            base_url=self.config.base_url,
            workspace_root=ws,
            history=history or [],
            ask_before_editing=self.config.ask_before_editing,
            auto_approve_commands=self.config.auto_approve_commands,
            context_instructions=self.build_context_instructions(),
            mcp_servers=self.config.mcp_servers,
            hooks=self.config.hooks,
        ):
            events.append(ev)
            if on_event:
                on_event(ev)
        return events

    def run(
        self,
        instruction: str,
        *,
        workspace_root: Optional[str] = None,
    ) -> Dict[str, Any]:
        events = self.run_stream(instruction, workspace_root=workspace_root)
        for ev in reversed(events):
            if ev.get("type") in ("final", "error", "aborted", "run_finished"):
                return ev
        return events[-1] if events else {"type": "error", "message": "No events received"}

    def spawn_subagents(
        self,
        tasks: List[str],
        *,
        workspace_root: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        results: List[Optional[Dict[str, Any]]] = [None] * len(tasks)
        threads: List[threading.Thread] = []

        def _worker(idx: int, task_prompt: str) -> None:
            try:
                results[idx] = self.run(task_prompt, workspace_root=workspace_root)
            except Exception as exc:
                results[idx] = {"type": "error", "message": str(exc)}

        for idx, task_prompt in enumerate(tasks):
            th = threading.Thread(target=_worker, args=(idx, task_prompt), daemon=True)
            th.start()
            threads.append(th)

        for th in threads:
            th.join()

        return [r or {"type": "error", "message": "Empty result"} for r in results]


class ShilpiClient:
    """Client connecting to the local Shilpi daemon, Remote Control server, or ACP stdio."""

    def __init__(
        self,
        daemon_url: str = "http://127.0.0.1:8000",
        remote_url: Optional[str] = None,
        remote_token: Optional[str] = None,
        timeout_sec: float = 120.0,
    ) -> None:
        self.daemon_url = daemon_url.rstrip("/")
        self.remote_url = remote_url.rstrip("/") if remote_url else None
        self.remote_token = remote_token
        self.timeout_sec = timeout_sec
        self.tools: Dict[str, RegisteredTool] = {}

    def register_tool(
        self,
        name: str,
        description: str,
        parameters: Optional[Dict[str, Any]] = None,
        handler: Optional[ToolHandler] = None,
    ) -> RegisteredTool:
        tool = RegisteredTool(
            name=name,
            description=description,
            parameters=parameters or {"type": "object", "properties": {}},
            handler=handler or (lambda a: {"ok": True, "tool": name, "args": a}),
        )
        self.tools[name] = tool
        return tool

    def create_agent(self, config: Optional[ShilpiAgentConfig] = None, **kwargs: Any) -> ShilpiSdkAgent:
        cfg = config or ShilpiAgentConfig(**kwargs)
        return ShilpiSdkAgent(self, cfg)

    def _http_json(
        self,
        url: str,
        method: str = "GET",
        payload: Optional[Dict[str, Any]] = None,
        headers: Optional[Dict[str, str]] = None,
    ) -> Any:
        data = json.dumps(payload).encode("utf-8") if payload is not None else None
        hdrs = {"Accept": "application/json", **(headers or {})}
        if data is not None:
            hdrs["Content-Type"] = "application/json"
        if self.remote_token and self.remote_url and url.startswith(self.remote_url):
            hdrs["Authorization"] = f"Bearer {self.remote_token}"
        req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_sec) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw) if raw.strip() else {}
        except urllib.error.HTTPError as exc:
            err_body = exc.read().decode("utf-8", errors="replace")
            raise RuntimeError(f"HTTP {exc.code} from {url}: {err_body}") from exc

    def pair_device(self, code: str, device_name: str = "Shilpi Python CLI", remote_url: Optional[str] = None) -> Dict[str, Any]:
        target = (remote_url or self.remote_url or "").rstrip("/")
        if not target:
            raise ValueError("remote_url must be provided to pair_device")
        res = self._http_json(
            f"{target}/api/remote/pair",
            method="POST",
            payload={"code": code.strip(), "deviceName": device_name},
        )
        if res.get("token"):
            self.remote_url = target
            self.remote_token = str(res["token"])
        return res

    def get_status(self) -> Dict[str, Any]:
        if self.remote_url and self.remote_token:
            return self._http_json(f"{self.remote_url}/api/remote/status")
        return self._http_json(f"{self.daemon_url}/api/health")

    def list_models(self) -> List[Dict[str, Any]]:
        res = self._http_json(f"{self.daemon_url}/api/coding/models")
        return list(res.get("models") or [])

    def approve_command(self, approval_id: str, decision: str = "allow") -> Dict[str, Any]:
        if self.remote_url and self.remote_token:
            return self._http_json(
                f"{self.remote_url}/api/remote/approve",
                method="POST",
                payload={"approvalId": approval_id, "decision": decision},
            )
        return self._http_json(
            f"{self.daemon_url}/api/coding/command-decision",
            method="POST",
            payload={"approval_id": approval_id, "decision": decision},
        )

    def iter_daemon_stream(
        self,
        *,
        instruction: str,
        model: str = "auto",
        provider: Optional[str] = None,
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
        workspace_root: Optional[str] = None,
        history: Optional[List[Dict[str, str]]] = None,
        ask_before_editing: bool = False,
        auto_approve_commands: bool = False,
        context_instructions: Optional[str] = None,
        mcp_servers: Optional[List[Dict[str, Any]]] = None,
        hooks: Optional[List[Dict[str, Any]]] = None,
    ) -> Generator[Dict[str, Any], None, None]:
        body: Dict[str, Any] = {
            "instruction": instruction,
            "model_name": model,
            "workspace_root": workspace_root,
            "history": history or [],
            "ask_before_editing": ask_before_editing,
            "auto_approve_commands": auto_approve_commands,
            "mcp_servers": mcp_servers or [],
            "hooks": hooks or [],
        }
        if provider:
            body["provider"] = provider
        if api_key:
            body["api_key"] = api_key
        if base_url:
            body["base_url"] = base_url
        if context_instructions:
            body["context_instructions"] = context_instructions

        req = urllib.request.Request(
            f"{self.daemon_url}/api/coding/run-stream",
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=self.timeout_sec) as resp:
            for raw_line in resp:
                line = raw_line.decode("utf-8", errors="replace").strip()
                if not line:
                    continue
                try:
                    yield json.loads(line)
                except Exception:
                    continue

    def run_remote_stream(
        self,
        instruction: str,
        *,
        workspace_root: Optional[str] = None,
        model: str = "auto",
        on_event: Optional[EventHandler] = None,
        poll_interval_sec: float = 0.4,
        max_wait_sec: float = 300.0,
    ) -> List[Dict[str, Any]]:
        if not self.remote_url or not self.remote_token:
            raise ValueError("Remote URL and token required")
        status_before = self.get_status()
        seen_seq = max((e.get("seq", 0) for e in (status_before.get("recentEvents") or [])), default=0)

        started = self._http_json(
            f"{self.remote_url}/api/remote/run",
            method="POST",
            payload={
                "instruction": instruction,
                "workspaceRoot": workspace_root,
                "model": model,
            },
        )
        run_id = started.get("runId")
        collected: List[Dict[str, Any]] = []
        deadline = time.time() + max_wait_sec

        while time.time() < deadline:
            snap = self._http_json(f"{self.remote_url}/api/remote/status?since={seen_seq}")
            for pkt in snap.get("recentEvents") or []:
                seq = int(pkt.get("seq", 0))
                if seq > seen_seq:
                    seen_seq = seq
                ev = pkt.get("event") or {}
                if run_id and ev.get("runId") and ev.get("runId") != run_id:
                    continue
                collected.append(ev)
                if on_event:
                    on_event(ev)
                if ev.get("type") in ("run_finished", "final", "aborted"):
                    return collected
            runs = snap.get("activeRuns") or []
            cur = next((r for r in runs if r.get("runId") == run_id), None)
            if cur and cur.get("status") in ("completed", "failed", "aborted"):
                return collected
            time.sleep(poll_interval_sec)

        return collected

    def run_acp_stdio(
        self,
        instruction: str,
        *,
        command: Optional[List[str]] = None,
        workspace_root: Optional[str] = None,
        on_event: Optional[EventHandler] = None,
    ) -> Dict[str, Any]:
        cmd = command or [sys.executable, "-m", "agent.acp_server"]
        cwd = workspace_root or os.getcwd()
        env = os.environ.copy()
        repo_backend = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "backend"))
        if os.path.isdir(os.path.join(repo_backend, "agent")):
            existing_pp = env.get("PYTHONPATH", "")
            env["PYTHONPATH"] = f"{repo_backend}{os.pathsep}{existing_pp}" if existing_pp else repo_backend
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            cwd=cwd if os.path.isdir(cwd) else None,
            env=env,
            text=True,
            encoding="utf-8",
        )
        assert proc.stdin is not None and proc.stdout is not None
        next_id = 1

        def _rpc(method: str, params: Dict[str, Any]) -> Any:
            nonlocal next_id
            req_id = next_id
            next_id += 1
            proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": req_id, "method": method, "params": params}) + "\n")
            proc.stdin.flush()
            while True:
                line = proc.stdout.readline()
                if not line:
                    raise RuntimeError("ACP server exited before responding")
                line = line.strip()
                if not line:
                    continue
                msg = json.loads(line)
                if msg.get("method") == "session/update" and on_event:
                    on_event(msg.get("params") or {})
                if msg.get("id") == req_id:
                    if msg.get("error"):
                        raise RuntimeError(msg["error"].get("message") or str(msg["error"]))
                    return msg.get("result")

        try:
            _rpc("initialize", {"protocolVersion": 1, "clientInfo": {"name": "shilpi-python-sdk", "version": "1.0.0"}})
            sess = _rpc("session/new", {"cwd": cwd, "mcpServers": []})
            sid = sess["sessionId"]
            return _rpc("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": instruction}]})
        finally:
            try:
                proc.terminate()
                proc.wait(timeout=2)
            except Exception:
                proc.kill()
