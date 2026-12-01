"""
Shilpi Python CLI (SSH-ready Interactive & Headless CLI).

Uses the shared Python Agent SDK (`sdk/python/shilpi_sdk.py`) to connect to
the local daemon, Electron Remote Control server, or ACP stdio server.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from typing import Any, Dict, Optional

_ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
_SDK_DIR = os.path.join(_ROOT_DIR, "sdk", "python")
if _SDK_DIR not in sys.path:
    sys.path.insert(0, _SDK_DIR)

from shilpi_sdk import ShilpiAgentConfig, ShilpiClient  # noqa: E402


_CLI_CFG_PATH = os.path.join(os.path.expanduser("~"), ".shilpi", "cli-remote.json")


def load_saved_remote() -> Dict[str, Any]:
    try:
        if os.path.isfile(_CLI_CFG_PATH):
            with open(_CLI_CFG_PATH, "r", encoding="utf-8") as fh:
                return json.load(fh) or {}
    except Exception:
        pass
    return {}


def save_remote_cfg(cfg: Dict[str, Any]) -> None:
    os.makedirs(os.path.dirname(_CLI_CFG_PATH), exist_ok=True)
    with open(_CLI_CFG_PATH, "w", encoding="utf-8") as fh:
        json.dump(cfg, fh, indent=2)


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="python -m agent.cli", description="Shilpi CLI (interactive & headless)")
    p.add_argument("-p", "--prompt", help="Run a one-shot prompt headlessly")
    p.add_argument("-w", "--workspace", default=os.getcwd(), help="Workspace root directory")
    p.add_argument("-m", "--model", default="auto", help="Model ID or 'auto'")
    p.add_argument("--daemon", default=os.environ.get("SHILPI_DAEMON_URL", "http://127.0.0.1:8000"))
    p.add_argument("--remote", default=None, help="Electron Remote Control URL")
    p.add_argument("--token", default=None, help="Remote Control bearer token")
    p.add_argument("--pair", default=None, help="Redeem 6-char Remote Control pairing code")
    p.add_argument("--acp", action="store_true", help="Connect via stdio ACP (python -m agent.acp_server)")
    p.add_argument("--status", action="store_true", help="Print daemon / remote status JSON")
    p.add_argument("--models", action="store_true", help="List available models JSON")
    p.add_argument("--auto-approve", action="store_true", help="Auto-approve workspace terminal commands")
    p.add_argument("--json", action="store_true", help="Output raw NDJSON events")
    return p


def _print_event(ev: Dict[str, Any], as_json: bool) -> None:
    if as_json:
        print(json.dumps(ev, ensure_ascii=False), flush=True)
        return
    et = ev.get("type")
    if et == "status":
        print(f"[status] {ev.get('text') or ev.get('phase') or ''}", flush=True)
    elif et == "tool_start":
        print(f"[tool:start] {ev.get('tool')} ({ev.get('target', '')})", flush=True)
    elif et == "tool_done":
        print(f"[tool:{ev.get('status', 'done')}] {ev.get('tool')} {ev.get('detail', '')}", flush=True)
    elif et == "command_approval":
        print(f"[approval required: {ev.get('approval_id')}] {ev.get('command')}", flush=True)
    elif et == "final":
        print(f"\n{ev.get('summary') or 'Done.'}\n", flush=True)
    elif et == "error":
        print(f"[error] {ev.get('message') or ev.get('title') or 'Error'}", file=sys.stderr, flush=True)


def main(argv: Optional[list[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    saved = load_saved_remote()
    remote_url = args.remote or saved.get("remoteUrl")
    remote_token = args.token or saved.get("token")

    client = ShilpiClient(daemon_url=args.daemon, remote_url=remote_url, remote_token=remote_token)

    if args.pair:
        if not remote_url:
            print("Error: --remote URL is required with --pair", file=sys.stderr)
            return 1
        res = client.pair_device(args.pair, remote_url=remote_url)
        save_remote_cfg({"remoteUrl": remote_url.rstrip("/"), "token": res.get("token"), "deviceName": res.get("deviceName")})
        print(json.dumps(res, indent=2))
        return 0

    if args.status:
        print(json.dumps(client.get_status(), indent=2))
        return 0

    if args.models:
        print(json.dumps(client.list_models(), indent=2))
        return 0

    ws = os.path.abspath(args.workspace)
    agent = client.create_agent(
        ShilpiAgentConfig(
            model=args.model,
            workspace_root=ws,
            auto_approve_commands=bool(args.auto_approve),
        )
    )

    if args.prompt is not None:
        if args.acp:
            res = client.run_acp_stdio(args.prompt, workspace_root=ws, on_event=lambda e: _print_event(e, args.json))
            print(json.dumps(res, indent=2))
            return 0
        events = agent.run_stream(args.prompt, on_event=lambda e: _print_event(e, args.json))
        if any(e.get("type") == "error" for e in events):
            return 1
        return 0

    print(f"Shilpi Python CLI | workspace={ws} | target={remote_url or args.daemon}")
    print("Enter instruction or /status, /models, /exit")
    while True:
        try:
            line = input("shilpi> ").strip()
        except (EOFError, KeyboardInterrupt):
            break
        if not line:
            continue
        if line in ("/exit", "/quit"):
            break
        if line == "/status":
            print(json.dumps(client.get_status(), indent=2))
            continue
        if line == "/models":
            print(json.dumps(client.list_models(), indent=2))
            continue
        agent.run_stream(line, on_event=lambda e: _print_event(e, args.json))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
