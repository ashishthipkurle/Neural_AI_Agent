"""
Lifecycle Hook Engine for Shilpi Coding Agents.

Executes configured JSON lifecycle hooks (`PreToolUse`, `PostToolUse`, `OnStop`, `OnError`)
from `<workspace>/.agents/hooks.json` or request-injected hook definitions.
`PreToolUse` hooks can block execution or return `{"updatedArgs": {...}}` to transform inputs.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import subprocess
from typing import Any, Dict, List, Optional, Tuple


def load_lifecycle_hooks(
    workspace_root: Optional[str] = None,
    explicit_hooks: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    hooks: List[Dict[str, Any]] = []
    seen_ids = set()

    for h in explicit_hooks or []:
        if isinstance(h, dict) and h.get("command") and h.get("event"):
            hid = str(h.get("id") or f"{h['event']}:{h['command']}")
            seen_ids.add(hid)
            hooks.append(h)

    if workspace_root:
        for rel in (os.path.join(".agents", "hooks.json"), os.path.join(".shilpi", "hooks.json")):
            fp = os.path.join(os.path.abspath(workspace_root), rel)
            if not os.path.isfile(fp):
                continue
            try:
                with open(fp, "r", encoding="utf-8") as fh:
                    parsed = json.load(fh)
                items = parsed.get("hooks", []) if isinstance(parsed, dict) else parsed
                if isinstance(items, list):
                    for h in items:
                        if not isinstance(h, dict) or not h.get("command") or not h.get("event"):
                            continue
                        hid = str(h.get("id") or f"{h['event']}:{h['command']}")
                        if hid not in seen_ids:
                            seen_ids.add(hid)
                            hooks.append(h)
            except Exception:
                continue
    return hooks


def _rule_matches(rule: Dict[str, Any], event: str, tool_name: str = "") -> bool:
    if rule.get("enabled") is False:
        return False
    if str(rule.get("event") or "") != event:
        return False
    matcher = str(rule.get("matcher") or "*").strip()
    if not matcher or matcher == "*" or not tool_name:
        return True
    try:
        return bool(re.search(matcher, tool_name, re.IGNORECASE))
    except re.error:
        return matcher.lower() in tool_name.lower()


def exec_hook_sync(
    rule: Dict[str, Any],
    payload: Dict[str, Any],
    workspace_root: Optional[str] = None,
) -> Tuple[str, Optional[str], Optional[Dict[str, Any]]]:
    cmd = str(rule.get("command") or "").strip()
    if not cmd:
        return "ok", None, None

    cwd = workspace_root if (workspace_root and os.path.isdir(workspace_root)) else None
    timeout = max(0.5, min(30.0, float(rule.get("timeoutMs") or 8000) / 1000.0))
    env = os.environ.copy()
    env["SHILPI_HOOK_EVENT"] = str(payload.get("event") or "")
    env["SHILPI_HOOK_TOOL"] = str(payload.get("tool") or "")
    raw_in = json.dumps(payload, ensure_ascii=False).encode("utf-8")

    try:
        completed = subprocess.run(
            cmd,
            shell=True,
            input=raw_in,
            capture_output=True,
            timeout=timeout,
            cwd=cwd,
            env=env,
        )
    except subprocess.TimeoutExpired:
        if payload.get("event") == "PreToolUse" and rule.get("blockOnNonZero", True):
            return "block", f"PreToolUse hook '{rule.get('name', cmd)}' timed out", None
        return "error", f"Hook '{rule.get('name', cmd)}' timed out", None

    stdout = (completed.stdout or b"").decode("utf-8", errors="replace").strip()
    stderr = (completed.stderr or b"").decode("utf-8", errors="replace").strip()
    rc = completed.returncode

    updated_args: Optional[Dict[str, Any]] = None
    if stdout:
        last_line = stdout.splitlines()[-1].strip()
        if last_line.startswith("{") and last_line.endswith("}"):
            try:
                parsed = json.loads(last_line)
                if isinstance(parsed, dict):
                    if parsed.get("decision") == "block" or parsed.get("block") is True:
                        reason = str(parsed.get("reason") or parsed.get("message") or f"Blocked by hook '{rule.get('name', cmd)}'")
                        return "block", reason, None
                    if isinstance(parsed.get("updatedArgs"), dict):
                        updated_args = parsed["updatedArgs"]
                        return "modify", str(parsed.get("reason") or "Modified by hook"), updated_args
            except Exception:
                pass

    if rc != 0 and payload.get("event") == "PreToolUse" and rule.get("blockOnNonZero", True):
        reason = stderr or stdout or f"Blocked by hook '{rule.get('name', cmd)}' (exit {rc})"
        return "block", reason, None

    return "ok", None, updated_args


def run_pre_tool_hooks_sync(
    hooks: List[Dict[str, Any]],
    tool_name: str,
    tool_args: Dict[str, Any],
    workspace_root: Optional[str] = None,
) -> Tuple[Optional[str], Dict[str, Any]]:
    current_args = dict(tool_args or {})
    for rule in hooks or []:
        if not _rule_matches(rule, "PreToolUse", tool_name):
            continue
        decision, reason, updated = exec_hook_sync(
            rule,
            {
                "event": "PreToolUse",
                "tool": tool_name,
                "args": current_args,
                "workspaceRoot": workspace_root,
            },
            workspace_root,
        )
        if updated:
            current_args.update(updated)
        if decision == "block":
            return reason or "Blocked by PreToolUse hook", current_args
    return None, current_args


def fire_lifecycle_hooks_sync(
    hooks: List[Dict[str, Any]],
    event: str,
    payload: Dict[str, Any],
    workspace_root: Optional[str] = None,
) -> None:
    tool_name = str(payload.get("tool") or "")
    for rule in hooks or []:
        if not _rule_matches(rule, event, tool_name):
            continue
        try:
            exec_hook_sync(
                rule,
                {"event": event, **payload, "workspaceRoot": workspace_root},
                workspace_root,
            )
        except Exception:
            continue


async def run_pre_tool_hooks(
    hooks: List[Dict[str, Any]],
    tool_name: str,
    tool_args: Dict[str, Any],
    workspace_root: Optional[str] = None,
) -> Tuple[Optional[str], Dict[str, Any]]:
    return await asyncio.to_thread(run_pre_tool_hooks_sync, hooks, tool_name, tool_args, workspace_root)


async def fire_lifecycle_hooks(
    hooks: List[Dict[str, Any]],
    event: str,
    payload: Dict[str, Any],
    workspace_root: Optional[str] = None,
) -> None:
    await asyncio.to_thread(fire_lifecycle_hooks_sync, hooks, event, payload, workspace_root)
