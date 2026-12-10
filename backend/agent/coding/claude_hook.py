"""
Universal Claude-Code Coding Hook & Agentic Harness.

Runs a Claude-Code-style tool & lifecycle hook loop (UserPromptSubmit -> PreToolUse ->
Tools -> PostToolUse -> PostEdit Verification -> Summary) that works cleanly with ANY LLM
(Ollama local/cloud 1.5B..70B+, Anthropic Claude, OpenAI, Google Gemini).
"""

from __future__ import annotations

import asyncio
import difflib
import hashlib
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional, Tuple

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.tools import tool as lc_tool

from agent.core.llm_provider import (
    discover_coding_models,
    pick_best_auto_coding_model,
    resolve_coding_llm,
)
from agent.coding.mcp_client import McpToolManager
from agent.security.prompt_guard import (
    evaluate_terminal_command as sec_eval_cmd,
    get_sandbox_env as sec_sandbox_env,
    guard_untrusted_text as sec_guard_text,
    is_path_inside_workspace as sec_in_workspace,
)

logger = logging.getLogger("coding.claude_hook")

EventCallback = Callable[[Dict[str, Any]], Awaitable[None]]

VIRTUAL_PREFIXES = ("unsaved/", "untitled", "scratch:")

_PENDING_COMMAND_APPROVALS: Dict[str, Dict[str, Any]] = {}


def resolve_command_approval(approval_id: str, decision: str) -> bool:
    """Resolve an interactive terminal permission prompt triggered by Shilpi."""
    entry = _PENDING_COMMAND_APPROVALS.get((approval_id or "").strip())
    if not entry:
        return False
    norm = (decision or "").strip().lower()
    if norm not in ("allow", "always", "reject"):
        norm = "reject"
    entry["decision"] = norm
    ev = entry.get("event")
    if isinstance(ev, asyncio.Event):
        ev.set()
    return True


_SHELL_FENCE_LANGS = frozenset({
    "bash", "sh", "shell", "zsh", "powershell", "pwsh", "cmd", "console", "text", "output", "terminal", "txt"
})

_INSTALL_OR_MUTATING_CMD_RE = re.compile(
    r"\b(?:npm\s+(?:i|install|ci|init|uninstall|update|run)|npx|pnpm\s+(?:i|add|install|remove)|"
    r"yarn\s+(?:add|install|remove)|pip\s+install|conda\s+install|mkdir|rmdir|chmod|chown|"
    r"rm\s+|del\s+|winget|choco)\b",
    re.IGNORECASE,
)


def _is_install_or_mutating_cmd(cmd: str) -> bool:
    return bool(_INSTALL_OR_MUTATING_CMD_RE.search(cmd or ""))


def _quote_unquoted_runner_path(cmd_str: str) -> str:
    """Wrap unquoted Windows file paths containing spaces after common script runners."""
    s = (cmd_str or "").strip()
    m = re.match(
        r"^(node|python3?|py|tsx|ts-node|nodemon|npx\s+tsx)\s+([a-zA-Z]:[\\/][^\"'\r\n]+?\.(?:js|mjs|cjs|py|ts|tsx))(?:\s+(.*))?$",
        s,
        re.IGNORECASE,
    )
    if m and " " in m.group(2):
        runner, fpath, rest = m.group(1), m.group(2).strip(), (m.group(3) or "").strip()
        return f'{runner} "{fpath}"' + (f" {rest}" if rest else "")
    return s


def _normalize_shell_command(raw_cmd: Any, raw_args: Any = None) -> Tuple[Optional[str], Optional[str]]:
    """Unwrap nested JSON or placeholder `run_command` shapes into a clean shell string."""
    cmd_val: Any = raw_cmd
    args_val: Any = raw_args
    for _ in range(4):
        if isinstance(cmd_val, dict):
            inner = (
                cmd_val.get("arguments")
                or cmd_val.get("args")
                or cmd_val.get("parameters")
                or cmd_val.get("params")
                or cmd_val
            )
            if isinstance(inner, str):
                try:
                    inner = json.loads(inner)
                except Exception:
                    try:
                        inner = json.loads(re.sub(r'\\(?!["\\/bfnrtu])', r'\\\\', inner))
                    except Exception:
                        pass
            if isinstance(inner, dict):
                if inner.get("args") is not None and args_val is None:
                    args_val = inner.get("args")
                cmd_val = inner.get("command") or inner.get("cmd") or ""
                continue
        if isinstance(cmd_val, str):
            stripped = cmd_val.strip()
            stripped = re.sub(
                r"^(?:\$\s+|(?:run_command|execute_command|shell_command|bash|shell|exec|terminal|sh|cmd)\s*:\s*(?=\{))",
                "",
                stripped,
                flags=re.IGNORECASE,
            ).strip()
            if stripped.startswith("{") and stripped.endswith("}"):
                parsed = None
                try:
                    parsed = json.loads(stripped)
                except Exception:
                    try:
                        parsed = json.loads(re.sub(r'\\(?!["\\/bfnrtu])', r'\\\\', stripped))
                    except Exception:
                        parsed = None
                if isinstance(parsed, dict):
                    cmd_val = parsed
                    continue
            cmd_val = stripped
        break

    cmd_str = "" if isinstance(cmd_val, dict) else str(cmd_val or "").strip()
    if isinstance(args_val, str):
        args_list = [args_val.strip()] if args_val.strip() else []
    elif isinstance(args_val, (list, tuple)):
        args_list = [str(a).strip() for a in args_val if str(a).strip()]
    else:
        args_list = []

    placeholders = {"shell_cmd", "shell", "bash", "sh", "cmd", "command", "<shell_cmd>", "<command>", "<cmd>"}
    if cmd_str.lower() in placeholders or not cmd_str:
        if args_list:
            cmd_str = " ".join(args_list)
        else:
            return None, "Provide an actual shell command (e.g. `node index.js`), not a placeholder like `shell_cmd`."
    elif args_list:
        joined_args = " ".join(args_list)
        if joined_args and joined_args not in cmd_str:
            cmd_str = f"{cmd_str} {joined_args}"

    if (
        cmd_str.lstrip().startswith(("{", "["))
        or re.search(r'"name"\s*:\s*"run_command"', cmd_str)
        or re.match(r"^(?:run_command|execute_command|shell_command)\s*:", cmd_str, re.IGNORECASE)
    ):
        return None, "Invalid JSON tool wrapper passed as shell command; pass plain shell text like `node index.js`."
    return _quote_unquoted_runner_path(cmd_str), None


def _extract_shell_commands_from_markdown(text: str) -> List[str]:
    """Extract runnable terminal commands suggested in markdown bash/shell/powershell code blocks."""
    cmds: List[str] = []
    for m in re.finditer(r"```(bash|sh|shell|zsh|powershell|pwsh|cmd)\r?\n(.*?)```", text or "", re.DOTALL | re.IGNORECASE):
        body = (m.group(2) or "").strip()
        lines: List[str] = []
        for raw_ln in body.splitlines():
            ln = raw_ln.strip()
            if not ln or ln.startswith("#") or "/path_to_your" in ln or "path/to/" in ln:
                continue
            norm_ln, _ = _normalize_shell_command(ln)
            if norm_ln:
                lines.append(norm_ln)
        if not lines:
            continue
        joined = " && ".join(lines[:3])
        if joined and len(joined) <= 260 and joined not in cmds:
            cmds.append(joined)
    return cmds

_BLOCKED_BASH_RE = re.compile(
    r"(?:rm\s+-rf\s+[/\\](?:\s|$)|format\s+[a-z]:|del\s+/s\s+/q\s+[a-z]:\\(?:\s|$)|shutdown\b|mkfs\b)",
    re.IGNORECASE,
)


def _is_virtual_path(path_str: str) -> bool:
    norm = (path_str or "").replace("\\", "/").strip().lower()
    return norm.startswith(VIRTUAL_PREFIXES)


def _norm_key(path_str: str) -> str:
    p = (path_str or "").strip()
    if _is_virtual_path(p):
        return p.replace("\\", "/")
    return os.path.normcase(os.path.abspath(p))


def compute_file_change(
    file_path: str,
    original_content: Optional[str],
    new_content: str,
    *,
    display_root: Optional[str] = None,
) -> Dict[str, Any]:
    """Compute exact unified diff, +added/-removed counts, and 1-based changed lines."""
    is_new = original_content is None
    orig_text = original_content or ""
    orig_lines = orig_text.splitlines(keepends=True)
    new_lines = new_content.splitlines(keepends=True)

    diff_lines = list(
        difflib.unified_diff(
            orig_lines,
            new_lines,
            fromfile=f"a/{os.path.basename(file_path)}",
            tofile=f"b/{os.path.basename(file_path)}",
        )
    )
    diff_text = "".join(diff_lines)

    added = 0
    removed = 0
    changed_lines: List[int] = []

    matcher = difflib.SequenceMatcher(None, orig_text.splitlines(), new_content.splitlines())
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            continue
        if tag in ("replace", "insert"):
            added += (j2 - j1)
            changed_lines.extend(range(j1 + 1, j2 + 1))
        if tag in ("replace", "delete"):
            removed += (i2 - i1)

    name = file_path.replace("\\", "/").split("/")[-1] or file_path
    rel_path = file_path
    if display_root and not _is_virtual_path(file_path):
        try:
            rel_path = os.path.relpath(file_path, display_root).replace("\\", "/")
        except Exception:
            rel_path = file_path

    return {
        "file_path": file_path,
        "name": name,
        "rel_path": rel_path,
        "is_new": is_new,
        "original_content": orig_text,
        "new_content": new_content,
        "diff": diff_text,
        "added": added,
        "removed": removed,
        "changed_lines": changed_lines[:400],
    }


@dataclass
class HookRegistry:
    """Extensible lifecycle hooks inspired by Claude Code."""

    pre_tool_hooks: List[Callable[[str, Dict[str, Any], "WorkspaceOverlay"], Optional[str]]] = field(default_factory=list)
    post_edit_hooks: List[Callable[[str, str], Optional[str]]] = field(default_factory=list)

    @classmethod
    def with_defaults(cls) -> "HookRegistry":
        reg = cls()
        reg.pre_tool_hooks.append(_default_safety_pre_tool_hook)
        reg.post_edit_hooks.append(_default_syntax_verify_hook)
        return reg


def _default_safety_pre_tool_hook(
    tool_name: str, args: Dict[str, Any], workspace: "WorkspaceOverlay"
) -> Optional[str]:
    """Return an error string to block unsafe tool arguments, or None to allow."""
    if tool_name == "run_command":
        cmd = str(args.get("command") or "").strip()
        if not cmd:
            return "Blocked: empty command."
        if _BLOCKED_BASH_RE.search(cmd):
            return "Blocked unsafe destructive command by PreToolUse security hook."
    if tool_name in ("write_file", "edit_file") and workspace.workspace_root:
        target = workspace.resolve_path(str(args.get("file_path") or ""))
        if not _is_virtual_path(target):
            try:
                root_abs = os.path.abspath(workspace.workspace_root)
                targ_abs = os.path.abspath(target)
                if os.path.commonpath([root_abs, targ_abs]) != root_abs:
                    # Allow only if that exact file was explicitly passed as an open editor tab
                    if _norm_key(target) not in workspace.initial_open_keys:
                        return f"Blocked: target '{target}' is outside workspace '{root_abs}'."
            except ValueError:
                if _norm_key(target) not in workspace.initial_open_keys:
                    return f"Blocked: target '{target}' is on a different drive than workspace."
    return None


_NODE_BUILTIN_MODULES = frozenset({
    "assert", "async_hooks", "buffer", "child_process", "cluster", "console", "constants",
    "crypto", "dgram", "diagnostics_channel", "dns", "domain", "events", "fs", "http",
    "http2", "https", "inspector", "module", "net", "os", "path", "perf_hooks",
    "process", "punycode", "querystring", "readline", "repl", "stream", "string_decoder",
    "sys", "timers", "tls", "trace_events", "tty", "url", "util", "v8", "vm",
    "worker_threads", "zlib",
})


def _find_missing_node_packages(
    content: str,
    workspace: Optional["WorkspaceOverlay"],
) -> List[str]:
    """Detect non-builtin npm packages imported in JS/MJS when node_modules is absent."""
    if not content:
        return []
    pkgs: List[str] = []
    patterns = (
        r"""\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)""",
        r"""\bimport\s+[^;\n]+?\bfrom\s+['"]([^'"]+)['"]""",
        r"""^\s*import\s+['"]([^'"]+)['"]""",
    )
    for pat in patterns:
        for m in re.finditer(pat, content, re.MULTILINE):
            spec = (m.group(1) or "").strip()
            if not spec or spec.startswith((".", "/", "node:")):
                continue
            pkg_root = "/".join(spec.split("/")[:2]) if spec.startswith("@") else spec.split("/")[0]
            if pkg_root.lower() in _NODE_BUILTIN_MODULES:
                continue
            if pkg_root not in pkgs:
                pkgs.append(pkg_root)

    if not pkgs:
        return []

    ws_root = workspace.workspace_root if workspace else None
    if ws_root and os.path.isdir(os.path.join(ws_root, "node_modules")):
        return [
            p for p in pkgs
            if not os.path.exists(os.path.join(ws_root, "node_modules", *p.split("/")))
        ]
    # Scratch workspace (`ws_root is None`) or disk workspace without node_modules yet
    if not ws_root or not os.path.isfile(os.path.join(ws_root, "package.json")):
        return pkgs
    return []


def _format_run_output_advice(out_text: str, workspace: Optional["WorkspaceOverlay"]) -> str:
    """Append concise, Windows/workspace-accurate remediation notes for common runtime failures."""
    text = out_text or ""
    m_mod = re.search(r"Cannot find module\s+['\"]([^'\"]+)['\"]", text)
    if m_mod:
        mod = m_mod.group(1)
        if not (workspace and workspace.workspace_root):
            return (
                f"\n\n**Why it failed:** `{mod}` is an external npm package, and this scratch workspace has no `package.json` or `node_modules` installed.\n"
                f"**How to fix:** Ask Shilpi to rewrite this app using Node's built-in `http` module (no external packages needed), or open/create a project folder on disk and run `npm install {mod}`."
            )
        return (
            f"\n\n**Why it failed:** Package `{mod}` is not installed in `node_modules`.\n"
            f"**How to fix:** Run `npm install {mod}` in the project folder, or ask Shilpi to rewrite using Node's built-in `http` module."
        )
    m_port = re.search(r"EADDRINUSE.*?(?:[:\s](\d{2,5}))\b", text, re.IGNORECASE)
    if m_port:
        port = m_port.group(1)
        return (
            f"\n\n**Why it failed:** Port `{port}` is already in use by an existing server process.\n"
            f"**How to fix:** Open `http://localhost:{port}` if your server is already running, or stop the old process holding port `{port}`."
        )
    return ""


def _extract_error_line(err_text: str, file_path: str = "") -> Optional[int]:
    """Extract 1-based error line number from compiler, Python, JSON, or Node stderr."""
    base = os.path.basename((file_path or "").replace("\\", "/"))
    patterns = [
        rf"{re.escape(base)}:(\d+)(?::\d+)?" if base else "",
        r":(\d+)(?::\d+)?(?:\r?\n|$)",
        r"\bline\s+(\d+)\b",
    ]
    for pat in patterns:
        if not pat:
            continue
        m = re.search(pat, err_text or "", re.IGNORECASE)
        if m:
            try:
                ln = int(m.group(1))
                if ln >= 1:
                    return ln
            except ValueError:
                pass
    return None


def _format_numbered_code(
    content: str,
    start_line: int = 1,
    end_line: Optional[int] = None,
    highlight_line: Optional[int] = None,
) -> str:
    """Format source lines with 1-based line numbers so any model can inspect or patch exact lines."""
    lines = (content or "").splitlines()
    if not lines:
        return ""
    s = max(1, start_line)
    e = min(len(lines), end_line if end_line is not None else len(lines))
    return "\n".join(
        f"{'>>' if highlight_line and ln == highlight_line else '  '}{ln:4d} | {lines[ln - 1]}"
        for ln in range(s, e + 1)
    )


def _format_numbered_error_window(content: str, err_line: Optional[int], radius: int = 7) -> str:
    """Return a compact numbered snippet centered around `err_line` (or EOF if unknown)."""
    lines = (content or "").splitlines()
    if not lines:
        return ""
    target = err_line if (err_line and 1 <= err_line <= len(lines)) else len(lines)
    start = max(1, target - radius)
    end = min(len(lines), target + radius)
    snippet = _format_numbered_code(content, start, end, highlight_line=err_line)
    return f"Code around line {target} (total {len(lines)} lines):\n{snippet}" if snippet else ""


def _scan_js_lexical_issues(content: str) -> Tuple[List[str], List[str]]:
    """Lexically scan JS/TS source for unbalanced {}/()/[]/templates, catch..else, run_command, and '${}' in quotes."""
    issues: List[str] = []
    warnings: List[str] = []
    lines = (content or "").splitlines()

    # Track bracket openers across normal code and `${...}` template expressions:
    # each item is (kind, lineno, snippet) where kind is '{', '(', '[', or '${'
    bracket_stack: List[Tuple[str, int, str]] = []
    # For each nested backtick template literal: True when currently inside template text, False while inside ${...}
    tmpl_text_modes: List[bool] = []

    in_block = False
    in_sq = False
    in_dq = False
    in_regex = False
    regex_char_class = False
    lit_buf: List[str] = []
    lit_start_line = 0
    can_start_regex = True

    _REGEX_PREFIX_KW = ("return", "case", "throw", "typeof", "void", "delete", "in", "of", "await", "yield", "else", "do", "new")
    _CLOSE_TO_OPEN = {"}": "{", ")": "(", "]": "["}

    for lineno, line in enumerate(lines, 1):
        if re.search(r"\brun_command\s*\(\s*\{", line):
            issues.append(f"Line {lineno}: Remove raw tool call `run_command(...)` from JavaScript source.")
        i = 0
        n = len(line)
        esc = False
        while i < n:
            ch = line[i]
            nxt = line[i + 1] if i + 1 < n else ""

            if in_block:
                if ch == "*" and nxt == "/":
                    in_block = False
                    i += 2
                    continue
                i += 1
                continue

            if in_regex:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == "[":
                    regex_char_class = True
                elif ch == "]" and regex_char_class:
                    regex_char_class = False
                elif ch == "/" and not regex_char_class:
                    in_regex = False
                    can_start_regex = False
                i += 1
                continue

            if in_sq:
                if esc:
                    lit_buf.append(ch)
                    esc = False
                elif ch == "\\":
                    lit_buf.append(ch)
                    esc = True
                elif ch == "'":
                    in_sq = False
                    can_start_regex = False
                    lit = "".join(lit_buf)
                    if re.search(r"\$\{[a-zA-Z_$][a-zA-Z0-9_$.]*\}", lit):
                        warnings.append(
                            f"Line {lit_start_line}: String literal `'...'` contains `${{...}}` — use backticks (`` `...` ``) for interpolation."
                        )
                    lit_buf = []
                else:
                    lit_buf.append(ch)
                i += 1
                continue

            if in_dq:
                if esc:
                    lit_buf.append(ch)
                    esc = False
                elif ch == "\\":
                    lit_buf.append(ch)
                    esc = True
                elif ch == '"':
                    in_dq = False
                    can_start_regex = False
                    lit = "".join(lit_buf)
                    if re.search(r"\$\{[a-zA-Z_$][a-zA-Z0-9_$.]*\}", lit):
                        warnings.append(
                            f'Line {lit_start_line}: String literal `"..."` contains `${{...}}` — use backticks (`` `...` ``) for interpolation.'
                        )
                    lit_buf = []
                else:
                    lit_buf.append(ch)
                i += 1
                continue

            # Template literal string text (not currently inside ${ ... })
            if tmpl_text_modes and tmpl_text_modes[-1]:
                if esc:
                    esc = False
                    i += 1
                    continue
                if ch == "\\":
                    esc = True
                    i += 1
                    continue
                if ch == "`":
                    tmpl_text_modes.pop()
                    can_start_regex = False
                    i += 1
                    continue
                if ch == "$" and nxt == "{":
                    tmpl_text_modes[-1] = False
                    bracket_stack.append(("${", lineno, line.strip()[:64]))
                    can_start_regex = True
                    i += 2
                    continue
                i += 1
                continue

            # Normal JS/TS code mode
            if ch.isspace():
                i += 1
                continue
            if ch == "/" and nxt == "/":
                break
            if ch == "/" and nxt == "*":
                in_block = True
                i += 2
                continue
            if ch == "/" and can_start_regex:
                in_regex = True
                regex_char_class = False
                i += 1
                continue
            if ch == "'":
                in_sq = True
                lit_buf = []
                lit_start_line = lineno
                i += 1
                continue
            if ch == '"':
                in_dq = True
                lit_buf = []
                lit_start_line = lineno
                i += 1
                continue
            if ch == "`":
                tmpl_text_modes.append(True)
                i += 1
                continue

            if ch in ("{", "(", "["):
                bracket_stack.append((ch, lineno, line.strip()[:64]))
                can_start_regex = True
                i += 1
                continue

            if ch in ("}", ")", "]"):
                if ch == "}" and bracket_stack and bracket_stack[-1][0] == "${":
                    bracket_stack.pop()
                    if tmpl_text_modes:
                        tmpl_text_modes[-1] = True
                    can_start_regex = False
                    i += 1
                    continue
                expected = _CLOSE_TO_OPEN[ch]
                if not bracket_stack:
                    issues.append(f"Line {lineno}: Extra closing '{ch}' with no matching '{expected}'.")
                elif bracket_stack[-1][0] == expected:
                    bracket_stack.pop()
                else:
                    top_ch, top_ln, top_snip = bracket_stack[-1]
                    issues.append(
                        f"Line {lineno}: Unexpected '{ch}' while '{top_ch}' opened at line {top_ln} (`{top_snip}`) is still unclosed."
                    )
                    # Unwind back to matching opener if present to suppress noise on subsequent lines
                    for rev_idx in range(len(bracket_stack) - 1, -1, -1):
                        if bracket_stack[rev_idx][0] == expected:
                            del bracket_stack[rev_idx:]
                            break
                can_start_regex = ch == "}"
                i += 1
                continue

            if ch.isalpha() or ch == "_" or ch == "$":
                j = i + 1
                while j < n and (line[j].isalnum() or line[j] in ("_", "$")):
                    j += 1
                word = line[i:j]
                can_start_regex = word in _REGEX_PREFIX_KW
                i = j
                continue

            if ch.isdigit():
                while i < n and (line[i].isalnum() or line[i] in (".", "_")):
                    i += 1
                can_start_regex = False
                continue

            can_start_regex = ch in (",", "=", ":", ";", "!", "&", "|", "?", "+", "-", "*", "%", "~", "^", "<", ">")
            i += 1

        # End of line resets unclosed single-line quoted strings — record root line for repair diagnostics
        if (in_sq or in_dq) and not line.rstrip().endswith("\\"):
            if len([x for x in issues if "Unclosed" in x]) < 2:
                qname = "single quote (`'`)" if in_sq else 'double quote (`"`)'
                issues.append(
                    f"Line {lit_start_line}: Unclosed {qname} string literal — use backticks (`` `...` ``) for multi-line HTML/strings instead of `{line.strip()[:40]}`."
                )
        in_sq = False
        in_dq = False
        in_regex = False
        lit_buf = []

    if re.search(r"catch\s*(?:\([^)]*\))?\s*\{[\s\S]*?\}\s*else\s*\{", content or ""):
        issues.append("Invalid JS syntax: `try { ... } catch (...) { ... } else { ... }` (`else` cannot follow `catch`).")

    unclosed_braces = [(ln, snip) for ch, ln, snip in bracket_stack if ch in ("{", "${")]
    unclosed_parens = [(ln, snip) for ch, ln, snip in bracket_stack if ch == "("]
    unclosed_brackets = [(ln, snip) for ch, ln, snip in bracket_stack if ch == "["]
    if unclosed_braces:
        opened = ", ".join(f"line {ln} (`{snip}`)" for ln, snip in unclosed_braces[-4:])
        issues.append(f"Unclosed '{{' brace(s) opened at: {opened}")
    if unclosed_parens:
        opened = ", ".join(f"line {ln} (`{snip}`)" for ln, snip in unclosed_parens[-3:])
        issues.append(f"Unclosed '(' parenthesis opened at: {opened}")
    if unclosed_brackets:
        opened = ", ".join(f"line {ln} (`{snip}`)" for ln, snip in unclosed_brackets[-3:])
        issues.append(f"Unclosed '[' bracket opened at: {opened}")
    if tmpl_text_modes:
        issues.append("Unclosed template literal backtick (`` ` ``).")

    return issues[:4], warnings[:3]


def _locate_js_structural_issues(content: str) -> List[str]:
    """Scan JS code for unclosed braces/parens/brackets, catch..else, or pasted run_command calls."""
    issues, _ = _scan_js_lexical_issues(content)
    return issues


def _default_syntax_verify_hook(
    file_path: str,
    content: str,
    workspace: Optional["WorkspaceOverlay"] = None,
) -> Optional[str]:
    """Run fast, dependency-light syntax verification with exact numbered failure context after any edit."""
    ext = Path(file_path.replace("\\", "/")).suffix.lower()
    if not content.strip():
        return None
    try:
        if ext == ".json":
            json.loads(content)
            return "JSON syntax valid"
        if ext == ".py":
            compile(content, file_path, "exec")
            return "Python syntax valid (compile check passed)"
        if ext in (".c", ".cpp", ".cc", ".h"):
            compiler = shutil.which("gcc" if ext in (".c", ".h") else "g++") or shutil.which("clang")
            if compiler:
                with tempfile.TemporaryDirectory(prefix="shilpi_chk_") as tmpdir:
                    norm_fp = file_path.replace("\\", "/")
                    rel_name = os.path.basename(norm_fp) or f"main{ext}"
                    if workspace is not None:
                        for k, buf in workspace.buffers.items():
                            dp = workspace.display_paths.get(k, k).replace("\\", "/")
                            rel = dp
                            for pfx in VIRTUAL_PREFIXES:
                                if rel.lower().startswith(pfx):
                                    rel = rel[len(pfx):].lstrip("/")
                                    break
                            if workspace.workspace_root and os.path.isabs(dp):
                                try:
                                    rel = os.path.relpath(dp, workspace.workspace_root).replace("\\", "/")
                                except ValueError:
                                    rel = os.path.basename(dp)
                            rel = rel.lstrip("/")
                            dest = os.path.abspath(os.path.join(tmpdir, rel))
                            if os.path.commonpath([tmpdir, dest]) == tmpdir:
                                Path(dest).parent.mkdir(parents=True, exist_ok=True)
                                with open(dest, "w", encoding="utf-8") as wf:
                                    wf.write(buf)
                        if workspace.workspace_root and os.path.isabs(file_path):
                            try:
                                rel_name = os.path.relpath(file_path, workspace.workspace_root).replace("\\", "/")
                            except ValueError:
                                rel_name = os.path.basename(norm_fp)
                        else:
                            for pfx in VIRTUAL_PREFIXES:
                                if norm_fp.lower().startswith(pfx):
                                    rel_name = norm_fp[len(pfx):].lstrip("/") or rel_name
                                    break

                    target_check = os.path.abspath(os.path.join(tmpdir, rel_name))
                    if os.path.commonpath([tmpdir, target_check]) != tmpdir:
                        target_check = os.path.join(tmpdir, os.path.basename(norm_fp))
                    Path(target_check).parent.mkdir(parents=True, exist_ok=True)
                    with open(target_check, "w", encoding="utf-8") as tf:
                        tf.write(content)

                    cmd = [compiler, "-fsyntax-only", "-I", tmpdir]
                    if workspace and workspace.workspace_root and os.path.isdir(workspace.workspace_root):
                        cmd.extend(["-I", workspace.workspace_root])
                    cmd.append(target_check)
                    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=6)
                    if proc.returncode == 0:
                        return f"Syntax valid ({os.path.basename(compiler)} -fsyntax-only passed)"
                    err_lines = (
                        (proc.stderr or proc.stdout or "")
                        .replace(tmpdir + os.sep, "")
                        .replace(tmpdir + "/", "")
                        .replace(target_check, os.path.basename(file_path))
                        .strip()
                    )
                    err_ln = _extract_error_line(err_lines, file_path)
                    ctx_win = _format_numbered_error_window(content, err_ln)
                    first_c = next(
                        (ln.strip() for ln in err_lines.splitlines() if "error:" in ln.lower()),
                        err_lines.splitlines()[0].strip() if err_lines else "Compiler syntax error",
                    )
                    return (
                        f"Compiler syntax issue (line {err_ln or '?'}): {first_c}\n{err_lines[:600]}"
                        + (f"\n\n{ctx_win}" if ctx_win else "")
                    )
        if ext in (".js", ".mjs", ".cjs"):
            struct_issues, quote_tmpl_warnings = _scan_js_lexical_issues(content)
            node_bin = shutil.which("node")
            if node_bin:
                with tempfile.NamedTemporaryFile(mode="w", suffix=ext, encoding="utf-8", delete=False) as tf:
                    tf.write(content)
                    tmp_path = tf.name
                try:
                    proc = subprocess.run(
                        [node_bin, "--check", tmp_path],
                        capture_output=True,
                        text=True,
                        timeout=5,
                    )
                    if proc.returncode != 0:
                        raw_err = (proc.stderr or "").replace(tmp_path, os.path.basename(file_path))
                        # Strip internal Node loader frames & version banner so root cause and hints stay visible
                        cleaned_err_lines = [
                            ln for ln in raw_err.splitlines()
                            if not re.match(r"^\s*at\s+(?:wrapSafe|checkSyntax|compileSourceTextModule)\b", ln)
                            and not re.fullmatch(r"\s*Node\.js\s+v[\d.]+\s*", ln)
                        ]
                        err_lines = "\n".join(cleaned_err_lines).strip()
                        err_ln = _extract_error_line(err_lines, file_path)
                        hints = struct_issues + quote_tmpl_warnings
                        hint_lns = [
                            ln_num for h in hints
                            for ln_num in ([_extract_error_line(h, file_path)] if _extract_error_line(h, file_path) else [])
                        ]
                        root_ln = min([x for x in (hint_lns + ([err_ln] if err_ln else [])) if x], default=err_ln)
                        first_summary = (hints[0] if hints else "").strip()
                        if first_summary:
                            first_summary = re.sub(r"^Line\s+\d+:\s*", "", first_summary)
                        if not first_summary:
                            for ln in err_lines.splitlines():
                                if "SyntaxError:" in ln or "Error:" in ln:
                                    first_summary = ln.strip()
                                    break
                        header_ln = (
                            f"Syntax check error (line {root_ln or '?'}): {first_summary}"
                            if first_summary
                            else f"Syntax check error (line {root_ln or '?'}):"
                        )
                        ctx_win = _format_numbered_error_window(content, root_ln)
                        hint_block = ("\nHint: " + " | ".join(hints)) if hints else ""
                        ctx_block = f"\n\n{ctx_win}" if ctx_win else ""
                        return f"{header_ln}\n{err_lines[:340]}{hint_block}{ctx_block}"
                    missing_pkgs = _find_missing_node_packages(content, workspace)
                    if missing_pkgs:
                        pkg_list = ", ".join(f"`{p}`" for p in missing_pkgs[:4])
                        return (
                            f"Missing dependency issue: External npm package(s) {pkg_list} are not installed in this workspace (`node_modules` missing). "
                            "Rewrite using ONLY Node.js built-in modules (`http`, `fs`, `path`, `url`) with complete inline HTML/CSS/JS inside `res.end(...)` — NO `express`, `body-parser`, or `ejs`."
                        )
                    if quote_tmpl_warnings:
                        err_ln = _extract_error_line(quote_tmpl_warnings[0], file_path)
                        ctx_win = _format_numbered_error_window(content, err_ln, radius=4)
                        first_tmpl = re.sub(r"^Line\s+\d+:\s*", "", quote_tmpl_warnings[0]).strip()
                        return (
                            f"Template syntax issue (line {err_ln or '?'}): {first_tmpl}\n"
                            + "\n".join(quote_tmpl_warnings)
                            + (f"\n\n{ctx_win}" if ctx_win else "")
                        )
                    return "JavaScript syntax valid (node --check passed)"
                finally:
                    try:
                        os.remove(tmp_path)
                    except OSError:
                        pass
            else:
                if struct_issues:
                    err_ln = _extract_error_line(struct_issues[0], file_path)
                    first_js = re.sub(r"^Line\s+\d+:\s*", "", struct_issues[0]).strip()
                    return f"Syntax check error (line {err_ln or '?'}): {first_js}\n" + "\n".join(struct_issues)
                missing_pkgs = _find_missing_node_packages(content, workspace)
                if missing_pkgs:
                    pkg_list = ", ".join(f"`{p}`" for p in missing_pkgs[:4])
                    return (
                        f"Missing dependency issue: External npm package(s) {pkg_list} are not installed in this workspace (`node_modules` missing). "
                        "Rewrite using ONLY Node.js built-in modules (`http`, `fs`, `path`, `url`) with complete inline HTML/CSS/JS."
                    )
        if ext in (".jsx", ".ts", ".tsx"):
            struct_issues, quote_tmpl_warnings = _scan_js_lexical_issues(content)
            all_issues = struct_issues + quote_tmpl_warnings
            if all_issues:
                err_ln = _extract_error_line(all_issues[0], file_path)
                first_ts = re.sub(r"^Line\s+\d+:\s*", "", all_issues[0]).strip()
                ctx_win = _format_numbered_error_window(content, err_ln, radius=5)
                return f"Syntax check error (line {err_ln or '?'}): {first_ts}\n" + "\n".join(all_issues) + (f"\n\n{ctx_win}" if ctx_win else "")
            return f"{ext.upper().lstrip('.')} structural syntax valid"
    except SyntaxError as se:
        ctx_win = _format_numbered_error_window(content, se.lineno)
        return f"Syntax error at line {se.lineno}: {se.msg}" + (f"\n\n{ctx_win}" if ctx_win else "")
    except json.JSONDecodeError as je:
        ctx_win = _format_numbered_error_window(content, je.lineno)
        return f"JSON syntax error at line {je.lineno} col {je.colno}: {je.msg}" + (f"\n\n{ctx_win}" if ctx_win else "")
    except Exception as exc:
        logger.debug(f"Syntax verify skipped for {file_path}: {exc}")
    return None


def _is_explicit_disk_abs(path_str: str, workspace_root: Optional[str] = None) -> bool:
    """Distinguish true OS filesystem roots (e.g. D:\\proj\\file.js) from LLM virtual root paths like /lib/index.js."""
    p = (path_str or "").strip()
    if not p:
        return False
    if re.match(r"^[a-zA-Z]:[\\/]", p) or p.startswith("\\\\"):
        return True
    if os.name != "nt" and p.startswith("/"):
        return True
    if workspace_root and workspace_root.startswith("/"):
        norm_root = workspace_root.rstrip("/")
        if p == norm_root or p.startswith(norm_root + "/"):
            return True
    return False


def _cmd_sig(cmd: str) -> str:
    """Canonical signature for deduplicating equivalent shell commands like `node "a.js"` and `node a.js`."""
    no_quotes = re.sub(r"[\"']", "", (cmd or ""))
    return re.sub(r"\s+", " ", no_quotes).strip().lower()


_MANAGED_SERVERS: Dict[str, Dict[str, Any]] = {}
_SERVER_READY_RE = re.compile(
    r"(?:https?://(?:localhost|127\.0\.0\.1|0\.0\.0\.0):\d+|"
    r"\blistening\s+(?:on|at)\b|\bserver\s+(?:running|started|listening)\b|"
    r"\brunning\s+(?:at|on)\s*[: ]|\bready\s+in\b|\bavailable\s+endpoints\b|"
    r"\bapi\s+endpoints\b|\bserving\s+(?:at|on)\b|\bstarted\s+(?:on|at)\s+port\b|"
    r"\blocalhost:\d+\b)",
    re.IGNORECASE,
)
_LOCAL_URL_RE = re.compile(r"(https?://(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d+)(?:/[^\s\"'<>]*)?)", re.IGNORECASE)


def _get_pid_tree(root_pid: int) -> List[int]:
    """Return `[root_pid, ...descendants]` in BFS order on Windows via CreateToolhelp32Snapshot."""
    if not root_pid:
        return []
    if os.name != "nt":
        return [root_pid]
    try:
        import ctypes

        TH32CS_SNAPPROCESS = 0x00000002

        class _PE32(ctypes.Structure):
            _fields_ = [
                ("dwSize", ctypes.c_uint32),
                ("cntUsage", ctypes.c_uint32),
                ("th32ProcessID", ctypes.c_uint32),
                ("th32DefaultHeapID", ctypes.c_size_t),
                ("th32ModuleID", ctypes.c_uint32),
                ("cntThreads", ctypes.c_uint32),
                ("th32ParentProcessID", ctypes.c_uint32),
                ("pcPriClassBase", ctypes.c_int32),
                ("dwFlags", ctypes.c_uint32),
                ("szExeFile", ctypes.c_char * 260),
            ]

        k32 = ctypes.WinDLL("kernel32")
        snap = k32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
        if snap == ctypes.c_void_p(-1).value:
            return [root_pid]

        children: Dict[int, List[int]] = {}
        pe = _PE32()
        pe.dwSize = ctypes.sizeof(_PE32)
        if k32.Process32First(snap, ctypes.byref(pe)):
            while True:
                children.setdefault(pe.th32ParentProcessID, []).append(pe.th32ProcessID)
                if not k32.Process32Next(snap, ctypes.byref(pe)):
                    break
        k32.CloseHandle(snap)

        tree: List[int] = []
        queue = [root_pid]
        visited: set = set()
        while queue:
            p = queue.pop(0)
            if p in visited:
                continue
            visited.add(p)
            tree.append(p)
            queue.extend(children.get(p, []))
        return tree
    except Exception:
        return [root_pid]


def _get_listening_ports_for_pids(root_pid: int) -> Optional[List[int]]:
    """Return active TCP listening ports owned by *root_pid* tree, or `None` if OS query is restricted."""
    if not root_pid or os.name != "nt":
        return None
    pids = set(_get_pid_tree(root_pid))
    if not pids:
        return []
    try:
        import ctypes

        iphlp = ctypes.WinDLL("iphlpapi")
        TCP_TABLE_OWNER_PID_LISTENER = 3
        ports: List[int] = []
        any_accessible = False
        for af in (2, 23):  # AF_INET, AF_INET6
            size = ctypes.c_uint32(0)
            r1 = iphlp.GetExtendedTcpTable(None, ctypes.byref(size), False, af, TCP_TABLE_OWNER_PID_LISTENER, 0)
            if r1 == 5 or size.value == 0:
                continue
            buf = (ctypes.c_ubyte * size.value)()
            r2 = iphlp.GetExtendedTcpTable(buf, ctypes.byref(size), False, af, TCP_TABLE_OWNER_PID_LISTENER, 0)
            if r2 != 0 or size.value < 4:
                continue
            any_accessible = True
            num = ctypes.c_uint32.from_buffer(buf, 0).value
            if af == 2:
                for i in range(num):
                    off = 4 + i * 24
                    if off + 24 > size.value:
                        break
                    row = (ctypes.c_uint32 * 6).from_buffer(buf, off)
                    if row[5] in pids and row[0] == 2:
                        p = ((row[2] & 0xFF) << 8) | ((row[2] >> 8) & 0xFF)
                        if p:
                            ports.append(p)
            else:
                for i in range(num):
                    base = 4 + i * 56
                    if base + 56 > size.value:
                        break
                    lport_nbo = ctypes.c_uint32.from_buffer(buf, base + 20).value
                    state = ctypes.c_uint32.from_buffer(buf, base + 48).value
                    owner = ctypes.c_uint32.from_buffer(buf, base + 52).value
                    if owner in pids and state == 2:
                        p = ((lport_nbo & 0xFF) << 8) | ((lport_nbo >> 8) & 0xFF)
                        if p:
                            ports.append(p)
        return sorted(set(ports)) if any_accessible else None
    except Exception:
        return None


def _kill_pid_tree(pid: int) -> None:
    """Terminate a process and all its descendant processes across platforms."""
    if not pid:
        return
    if os.name == "nt":
        for p in reversed(_get_pid_tree(pid)):
            try:
                os.kill(p, 9)
            except (ProcessLookupError, PermissionError, OSError):
                pass
    else:
        try:
            import signal
            os.killpg(os.getpgid(pid), signal.SIGKILL)
        except Exception:
            try:
                os.kill(pid, 9)
            except Exception:
                pass


def _extract_candidate_ports_for_cmd(cmd: str, workspace: Optional[Any]) -> List[int]:
    """Scan the target script referenced by *cmd* (or active buffer) for server listen ports."""
    ports: List[int] = []
    texts: List[str] = [cmd or ""]
    if workspace is not None:
        m_file = re.search(r'["\']?([^\s"\']+\.(?:js|mjs|cjs|ts|py))["\']?', cmd or "", re.IGNORECASE)
        cand_path = m_file.group(1) if m_file else getattr(workspace, "active_file", None)
        if cand_path:
            try:
                content, _, _ = workspace.read_file(cand_path)
                if content:
                    texts.append(content)
            except Exception:
                pass
    port_patterns = (
        r"\.listen\s*\(\s*(\d{2,5})\b",
        r"\b(?:PORT|port)\s*[:=]\s*(?:process\.env\.[A-Z0-9_]+\s*\|\|\s*)?(\d{2,5})\b",
        r"--port(?:=|\s+)(\d{2,5})\b",
    )
    for txt in texts:
        for pat in port_patterns:
            for p_str in re.findall(pat, txt):
                try:
                    p = int(p_str)
                    if 80 <= p <= 65535 and p not in ports:
                        ports.append(p)
                except ValueError:
                    pass
    return ports[:6]


def _probe_local_http_url(
    text: str,
    candidate_ports: Optional[List[int]] = None,
) -> Tuple[Optional[Tuple[str, int, int]], bool]:
    """Probe localhost URLs from output or candidate ports; return `(hit_tuple_or_None, was_socket_blocked)`."""
    targets: List[Tuple[str, int, str]] = []
    seen_probe: set = set()
    for raw_url, port_str in _LOCAL_URL_RE.findall(text or ""):
        try:
            port = int(port_str)
        except Exception:
            port = 0
        for probe_url in (
            re.sub(r"://(?:0\.0\.0\.0|localhost):", "://127.0.0.1:", raw_url, flags=re.IGNORECASE),
            re.sub(r"://0\.0\.0\.0:", "://127.0.0.1:", raw_url, flags=re.IGNORECASE),
        ):
            if probe_url not in seen_probe:
                seen_probe.add(probe_url)
                targets.append((probe_url, port, raw_url))

    for cp in candidate_ports or []:
        u = f"http://127.0.0.1:{cp}/"
        if u not in seen_probe:
            seen_probe.add(u)
            targets.append((u, cp, f"http://localhost:{cp}"))

    blocked = False
    for probe_url, port, disp_url in targets:
        try:
            with urllib.request.urlopen(probe_url, timeout=1.0) as resp:
                return (disp_url, port, int(getattr(resp, "status", 200) or 200)), False
        except urllib.error.HTTPError as exc:
            return (disp_url, port, int(getattr(exc, "code", 200) or 200)), False
        except urllib.error.URLError as exc:
            if isinstance(getattr(exc, "reason", None), PermissionError):
                blocked = True
        except PermissionError:
            blocked = True
        except Exception:
            continue
    return None, blocked


def _is_server_launch_cmd(cmd: str) -> bool:
    low = (cmd or "").strip().lower()
    if re.match(r"^(?:node|python3?|py|tsx|npx|npm\s+(?:start|run\s+(?:dev|start|serve))|yarn\s+(?:start|dev)|pnpm\s+(?:start|dev)|uvicorn|flask|fastapi)\b", low):
        if any(flag in low for flag in (" -v", " --version", " -c ", " --check", " -e ")):
            return False
        return True
    return False


def _cleanup_managed_server(cwd: str) -> None:
    """Stop any prior Shilpi-managed dev server spawned in the same workspace before re-launching."""
    key = _norm_key(cwd)
    entry = _MANAGED_SERVERS.pop(key, None)
    if entry and entry.get("pid"):
        _kill_pid_tree(int(entry["pid"]))
        time.sleep(0.15)
    cdir = entry.get("cleanup_dir") if entry else None
    if cdir and os.path.isdir(cdir):
        shutil.rmtree(cdir, ignore_errors=True)


class WorkspaceOverlay:
    """Unified disk + virtual buffer store so unsaved editor files (e.g. unsaved/ashish.c) and disk workspaces work identically."""

    def __init__(
        self,
        *,
        workspace_root: Optional[str] = None,
        active_file: Optional[str] = None,
        open_files: Optional[List[Dict[str, Any]]] = None,
        write_to_disk: bool = True,
        network_off: bool = False,
    ):
        self.workspace_root = (
            os.path.abspath(workspace_root)
            if workspace_root and workspace_root.strip() and os.path.isdir(workspace_root.strip())
            else None
        )
        self.active_file = active_file.strip() if active_file and active_file.strip() else None
        self.write_to_disk = bool(write_to_disk)
        self.network_off = bool(network_off)

        self.buffers: Dict[str, str] = {}           # canonical_key -> latest content
        self.display_paths: Dict[str, str] = {}     # canonical_key -> caller path
        self.original_contents: Dict[str, Optional[str]] = {}  # canonical_key -> pre-edit snapshot
        self.staged_drafts: Dict[str, str] = {}     # canonical_key -> unverified repair draft (not committed to disk/buffers)
        self.initial_open_keys: set[str] = set()
        self.attached_context_keys: set[str] = set()
        self.touched_keys: List[str] = []

        for item in open_files or []:
            p = (item.get("path") or "").strip()
            if not p:
                continue
            k = _norm_key(p)
            self.display_paths[k] = p
            self.buffers[k] = str(item.get("content") or "")
            self.initial_open_keys.add(k)

    def attach_context_file(self, raw_path: str, content: str) -> Optional[str]:
        """Register an explicitly attached context file in the workspace overlay."""
        cleaned = (raw_path or "").strip()
        if not cleaned:
            return None
        resolved = self.resolve_path(cleaned)
        if not resolved:
            return None
        k = _norm_key(resolved)
        self.display_paths.setdefault(k, resolved)
        self.buffers.setdefault(k, str(content or ""))
        self.initial_open_keys.add(k)
        self.attached_context_keys.add(k)
        return self.display_paths[k]

    def resolve_path(self, raw_path: str) -> str:
        """Resolve a relative, basename, or absolute file reference to the exact workspace/virtual path."""
        cleaned = (raw_path or "").strip().strip('"').strip("'").lstrip("@")
        if not cleaned:
            return self.active_file or ""

        # Convert accidental LLM POSIX-leading-slash paths like `/lib/index.js` into workspace-relative `lib/index.js`
        # unless it explicitly targets an existing absolute filesystem root (e.g. `D:\...` or Linux workspace prefix).
        if cleaned.startswith("/") and not cleaned.startswith("//") and not _is_explicit_disk_abs(cleaned, self.workspace_root):
            cleaned = cleaned.lstrip("/")
            if not cleaned:
                return self.active_file or ""

        # 1. Exact key match in open/modified buffers
        cleaned_key = _norm_key(cleaned) if (_is_explicit_disk_abs(cleaned, self.workspace_root) or _is_virtual_path(cleaned)) else ""
        if cleaned_key and cleaned_key in self.display_paths:
            return self.display_paths[cleaned_key]

        # 2. Match against open editor tabs by suffix or basename (e.g. "ashish.c" -> "unsaved/ashish.c")
        norm_clean = cleaned.replace("\\", "/").lstrip("./")
        base_clean = norm_clean.split("/")[-1].lower()
        for k, dp in self.display_paths.items():
            dp_norm = dp.replace("\\", "/")
            if dp_norm.lower() == norm_clean.lower() or dp_norm.lower().endswith("/" + norm_clean.lower()):
                return dp
        if "/" not in norm_clean:
            matches = [dp for dp in self.display_paths.values() if dp.replace("\\", "/").split("/")[-1].lower() == base_clean]
            if len(matches) == 1:
                return matches[0]
            if len(matches) > 1 and self.active_file in matches:
                return self.active_file

        # 3. Absolute path or explicit virtual prefix outside buffers
        if _is_explicit_disk_abs(cleaned, self.workspace_root) or _is_virtual_path(cleaned):
            return cleaned

        # 4. Relative to disk workspace_root, else virtual unsaved/
        if self.workspace_root:
            return os.path.abspath(os.path.join(self.workspace_root, norm_clean))
        return f"unsaved/{norm_clean}"

    def read_file(self, raw_path: str) -> Tuple[Optional[str], str, Optional[str]]:
        """Return `(content_or_none, resolved_path, error_or_none)`."""
        resolved = self.resolve_path(raw_path)
        if not resolved:
            return None, "", "No file path provided."
        key = _norm_key(resolved)
        if key in self.buffers:
            return self.buffers[key], self.display_paths.get(key, resolved), None
        if not _is_virtual_path(resolved) and os.path.isfile(resolved):
            for enc in ("utf-8", "utf-16", "cp1252", "latin-1"):
                try:
                    with open(resolved, "r", encoding=enc) as f:
                        data = f.read()
                    self.display_paths[key] = resolved
                    self.buffers[key] = data
                    return data, resolved, None
                except UnicodeDecodeError:
                    continue
            return None, resolved, f"Could not decode binary file '{resolved}'."
        return None, resolved, f"File not found: '{raw_path}'."

    def stage_draft(self, raw_path: str, content: str) -> str:
        """Hold an unverified draft in memory without overwriting buffers or disk."""
        resolved = self.resolve_path(raw_path)
        if not resolved:
            return ""
        key = _norm_key(resolved)
        self.display_paths.setdefault(key, resolved)
        self.staged_drafts[key] = content
        return self.display_paths[key]

    def clear_draft(self, raw_path: str) -> None:
        """Discard any pending unverified repair draft for `raw_path`."""
        resolved = self.resolve_path(raw_path)
        if resolved:
            self.staged_drafts.pop(_norm_key(resolved), None)

    def read_working_file(self, raw_path: str) -> Tuple[Optional[str], str, Optional[str]]:
        """Read current repair draft if staged, else active buffer or disk file."""
        resolved = self.resolve_path(raw_path)
        if not resolved:
            return None, "", "No file path provided."
        key = _norm_key(resolved)
        if key in self.staged_drafts:
            return self.staged_drafts[key], self.display_paths.get(key, resolved), None
        return self.read_file(raw_path)

    def write_file(self, raw_path: str, content: str) -> Tuple[Dict[str, Any], Optional[str]]:
        """Write/stage full content cleanly and return `(change_record, error)`."""
        resolved = self.resolve_path(raw_path)
        if not resolved:
            return {}, "No file path specified."
        key = _norm_key(resolved)
        self.display_paths.setdefault(key, resolved)
        self.staged_drafts.pop(key, None)

        if key not in self.original_contents:
            if key in self.buffers:
                self.original_contents[key] = self.buffers[key]
            elif not _is_virtual_path(resolved) and os.path.isfile(resolved):
                existing, _, _ = self.read_file(resolved)
                self.original_contents[key] = existing
            else:
                self.original_contents[key] = None

        self.buffers[key] = content
        if key not in self.touched_keys:
            self.touched_keys.append(key)

        if self.write_to_disk and not _is_virtual_path(resolved):
            try:
                Path(resolved).parent.mkdir(parents=True, exist_ok=True)
                with open(resolved, "w", encoding="utf-8") as f:
                    f.write(content)
            except Exception as exc:
                return {}, f"Disk write failed for {resolved}: {exc}"

        rec = compute_file_change(
            self.display_paths[key],
            self.original_contents[key],
            content,
            display_root=self.workspace_root,
        )
        return rec, None

    def apply_line_patch(
        self,
        content: str,
        start_line: int,
        end_line: int,
        replacement: str,
    ) -> Tuple[Optional[str], Optional[str]]:
        """Replace 1-based inclusive `[start_line..end_line]` cleanly with `replacement`."""
        eol = "\r\n" if "\r\n" in content else "\n"
        lines = content.replace("\r\n", "\n").splitlines(keepends=True)
        total = len(lines)
        if total == 0:
            return replacement, None
        try:
            s_ln = int(start_line)
            e_ln = int(end_line)
        except (TypeError, ValueError):
            return None, f"Invalid line range {start_line}-{end_line}."
        if s_ln < 1 or e_ln < s_ln or s_ln > total:
            return None, f"Line range {s_ln}-{e_ln} out of bounds (file has {total} lines)."
        e_ln = min(e_ln, total)
        rep_norm = (replacement or "").replace("\r\n", "\n")
        if rep_norm and not rep_norm.endswith("\n") and (e_ln < total or (lines[-1].endswith("\n"))):
            rep_norm += "\n"
        rebuilt = "".join(lines[: s_ln - 1]) + rep_norm + "".join(lines[e_ln:])
        if eol == "\r\n":
            rebuilt = rebuilt.replace("\n", "\r\n")
        return rebuilt, None

    def patch_lines(self, raw_path: str, start_line: int, end_line: int, replacement: str) -> Tuple[Dict[str, Any], Optional[str]]:
        """Apply a 1-based line-range replacement and commit cleanly."""
        content, resolved, err = self.read_working_file(raw_path)
        if err or content is None:
            return {}, err or f"File not found: {raw_path}"
        updated, patch_err = self.apply_line_patch(content, start_line, end_line, replacement)
        if patch_err or updated is None:
            return {}, f"{patch_err} (in '{resolved}')"
        return self.write_file(resolved, updated)

    def apply_text_replacement(
        self,
        content: str,
        old_string: str,
        new_string: str,
        replace_all: bool = False,
    ) -> Tuple[Optional[str], Optional[str]]:
        """Replace target block with exact match, CRLF-normalized fallback, or unique trimmed-line fallback."""
        if not old_string:
            return new_string, None

        count = content.count(old_string)
        if count == 1 or (count > 1 and replace_all):
            return (content.replace(old_string, new_string) if replace_all else content.replace(old_string, new_string, 1)), None
        if count > 1:
            return None, f"old_string matched {count} places. Provide more context or set replace_all=True."

        # CRLF-normalized fallback
        eol = "\r\n" if "\r\n" in content else "\n"
        norm_c = content.replace("\r\n", "\n")
        norm_o = old_string.replace("\r\n", "\n")
        norm_n = new_string.replace("\r\n", "\n")
        norm_cnt = norm_c.count(norm_o)
        if norm_cnt == 1 or (norm_cnt > 1 and replace_all):
            replaced = norm_c.replace(norm_o, norm_n) if replace_all else norm_c.replace(norm_o, norm_n, 1)
            if eol == "\r\n":
                replaced = replaced.replace("\n", "\r\n")
            return replaced, None

        # Unique trimmed-line span fallback (handles 2-space vs 4-space indentation drift cleanly)
        old_lines = [ln.strip() for ln in norm_o.splitlines()]
        if old_lines and any(old_lines):
            c_lines = norm_c.splitlines(keepends=True)
            matches: List[int] = []
            span = len(old_lines)
            for idx in range(0, len(c_lines) - span + 1):
                if all(c_lines[idx + off].strip() == old_lines[off] for off in range(span)):
                    matches.append(idx)
            if len(matches) == 1:
                pos = matches[0]
                suffix = "\n" if (c_lines[pos + span - 1].endswith("\n") and not norm_n.endswith("\n")) else ""
                rebuilt = "".join(c_lines[:pos]) + norm_n + suffix + "".join(c_lines[pos + span:])
                if eol == "\r\n":
                    rebuilt = rebuilt.replace("\n", "\r\n")
                return rebuilt, None

        return None, "old_string not found. Re-read the file carefully or use write_file."

    def edit_file(self, raw_path: str, old_string: str, new_string: str, replace_all: bool = False) -> Tuple[Dict[str, Any], Optional[str]]:
        """Replace exact target block cleanly in virtual or disk workspace."""
        content, resolved, err = self.read_file(raw_path)
        if err or content is None:
            return {}, err or f"File not found: {raw_path}"
        updated, match_err = self.apply_text_replacement(content, old_string, new_string, replace_all=replace_all)
        if match_err or updated is None:
            return {}, f"{match_err} (in '{resolved}')"
        return self.write_file(resolved, updated)

    def create_dir(self, raw_path: str) -> Tuple[str, Optional[str]]:
        """Ensure a directory exists inside workspace_root or virtual tree."""
        cleaned = (raw_path or "").strip().strip('"').strip("'")
        if not cleaned:
            return "", "No directory path specified."
        top_part = cleaned.replace("\\", "/").strip("/").split("/")[0].lower()
        if top_part in {"node_modules", ".git", "__pycache__", ".venv", "venv"}:
            return "", (
                f"Blocked creating `{cleaned}` directly: do NOT create `{top_part}` manually. "
                "Use built-in Node.js modules (`http`, `fs`, `path`) or run `npm install` if needed."
            )
        resolved = self.resolve_path(cleaned)
        if not _is_virtual_path(resolved) and self.write_to_disk:
            try:
                Path(resolved).mkdir(parents=True, exist_ok=True)
            except Exception as exc:
                return "", f"Could not create directory '{resolved}': {exc}"
        return resolved, None

    def list_dir(self, path: Optional[str] = None) -> List[str]:
        """List workspace files & subfolders cleanly (depth <= 2), combining open virtual tabs and disk files."""
        entries: List[str] = []
        seen: set[str] = set()
        for dp in self.display_paths.values():
            if dp not in seen:
                seen.add(dp)
                entries.append(dp)
        target_dir = None
        if path and not _is_virtual_path(path):
            cand = self.resolve_path(path)
            if os.path.isdir(cand):
                target_dir = cand
        elif self.workspace_root and os.path.isdir(self.workspace_root):
            target_dir = self.workspace_root

        if target_dir:
            ignores = {".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "build", "out"}
            try:
                for p in sorted(Path(target_dir).iterdir(), key=lambda x: (x.is_file(), x.name.lower())):
                    if p.name in ignores or p.name.startswith("."):
                        continue
                    rel_top = p.name + ("/" if p.is_dir() else "")
                    if str(p) not in seen and rel_top not in seen:
                        entries.append(rel_top)
                        seen.add(rel_top)
                    if p.is_dir() and len(entries) < 80:
                        try:
                            for sub in sorted(p.iterdir(), key=lambda x: (x.is_file(), x.name.lower()))[:12]:
                                if sub.name in ignores or sub.name.startswith("."):
                                    continue
                                rel_sub = f"{p.name}/{sub.name}" + ("/" if sub.is_dir() else "")
                                if rel_sub not in seen:
                                    entries.append(rel_sub)
                                    seen.add(rel_sub)
                        except Exception:
                            pass
            except Exception:
                pass
        return entries[:80]

    def grep_files(self, pattern: str, path: Optional[str] = None) -> str:
        """Search pattern across open buffers and workspace disk files."""
        if not pattern:
            return "Empty search pattern."
        try:
            rx = re.compile(pattern, re.IGNORECASE)
        except re.error:
            rx = re.compile(re.escape(pattern), re.IGNORECASE)

        hits: List[str] = []
        for k, buf in self.buffers.items():
            dp = self.display_paths.get(k, k)
            for ln, line in enumerate(buf.splitlines(), 1):
                if rx.search(line):
                    hits.append(f"{dp}:{ln}: {line.strip()[:120]}")
                    if len(hits) >= 40:
                        return "\n".join(hits)

        search_root = self.workspace_root
        if path and not _is_virtual_path(path):
            resolved = self.resolve_path(path)
            if os.path.isdir(resolved):
                search_root = resolved

        if search_root and os.path.isdir(search_root):
            ignores = {".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "build", "out"}
            for root, dirs, files in os.walk(search_root):
                dirs[:] = [d for d in dirs if d not in ignores and not d.startswith(".")]
                for fn in files:
                    fp = os.path.join(root, fn)
                    if _norm_key(fp) in self.buffers:
                        continue
                    if Path(fn).suffix.lower() in (".png", ".jpg", ".exe", ".dll", ".pyc", ".woff2", ".ttf"):
                        continue
                    try:
                        with open(fp, "r", encoding="utf-8", errors="ignore") as f:
                            for ln, line in enumerate(f, 1):
                                if rx.search(line):
                                    rel = os.path.relpath(fp, search_root).replace("\\", "/")
                                    hits.append(f"{rel}:{ln}: {line.strip()[:120]}")
                                    if len(hits) >= 40:
                                        return "\n".join(hits)
                    except Exception:
                        continue
        return "\n".join(hits) if hits else "No matches found."

    def _run_subprocess(
        self,
        cmd: str,
        exec_cwd: str,
        display_cwd: str,
        timeout: int,
        *,
        allow_persist: bool = True,
        cleanup_dir: Optional[str] = None,
    ) -> Tuple[int, str, str]:
        """Execute a command cleanly, auto-verifying live local HTTP/dev servers without false timeouts."""
        is_srv_cmd = _is_server_launch_cmd(cmd)
        if is_srv_cmd and allow_persist:
            _cleanup_managed_server(display_cwd)

        def _cleanup_overlay_dir() -> None:
            if cleanup_dir and os.path.isdir(cleanup_dir):
                shutil.rmtree(cleanup_dir, ignore_errors=True)

        kept_background = False
        try:
            popen_kwargs: Dict[str, Any] = {
                "shell": True,
                "cwd": exec_cwd,
                "env": sec_sandbox_env(os.environ, network_off=self.network_off),
                "stdin": subprocess.DEVNULL,
                "stdout": subprocess.PIPE,
                "stderr": subprocess.PIPE,
                "text": True,
                "encoding": "utf-8",
                "errors": "replace",
                "bufsize": 1,
            }
            if os.name == "nt":
                popen_kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
            else:
                popen_kwargs["start_new_session"] = True

            proc = subprocess.Popen(cmd, **popen_kwargs)
            out_lines: deque = deque(maxlen=400)
            err_lines: deque = deque(maxlen=200)
            lock = threading.Lock()

            def _reader(stream: Any, target: deque) -> None:
                try:
                    for ln in stream:
                        with lock:
                            target.append(ln)
                except Exception:
                    pass

            t_out = threading.Thread(target=_reader, args=(proc.stdout, out_lines), daemon=True)
            t_err = threading.Thread(target=_reader, args=(proc.stderr, err_lines), daemon=True)
            t_out.start()
            t_err.start()

            def _collect_text() -> str:
                with lock:
                    s_out = "".join(out_lines)
                    s_err = "".join(err_lines)
                combined = (s_out + ("\n" + s_err if s_err.strip() else "")).strip()
                if exec_cwd != display_cwd:
                    combined = combined.replace(exec_cwd + os.sep, "").replace(exec_cwd + "/", "")
                return combined

            def _stop_proc_and_wait() -> None:
                _kill_pid_tree(proc.pid)
                try:
                    proc.wait(timeout=3)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass

            cand_ports = _extract_candidate_ports_for_cmd(cmd, self) if is_srv_cmd else []
            start_t = time.monotonic()
            deadline = start_t + max(3, int(timeout))
            while True:
                rc = proc.poll()
                if rc is not None:
                    t_out.join(timeout=0.5)
                    t_err.join(timeout=0.5)
                    return rc, _collect_text(), display_cwd

                elapsed = time.monotonic() - start_t
                if elapsed >= 1.8:
                    partial = _collect_text()
                    listen_ports = _get_listening_ports_for_pids(proc.pid) if is_srv_cmd else None
                    has_ready_text = bool(_SERVER_READY_RE.search(partial))
                    if listen_ports:
                        probe_ports = list(dict.fromkeys(listen_ports + cand_ports))
                    elif listen_ports is None:
                        probe_ports = cand_ports
                    else:
                        probe_ports = []

                    probe_hit, probe_blocked = _probe_local_http_url(partial, candidate_ports=probe_ports)
                    srv_live = bool(
                        listen_ports
                        or probe_hit
                        or (has_ready_text and (elapsed >= 2.5 or probe_blocked))
                        or (is_srv_cmd and listen_ports is None and cand_ports and probe_blocked and elapsed >= 2.8)
                    )
                    if srv_live:
                        if probe_hit:
                            url_str, port_num, status_code = probe_hit
                        elif listen_ports:
                            port_num = listen_ports[0]
                            url_str, status_code = f"http://localhost:{port_num}", 0
                        else:
                            url_str, port_num, status_code = "", (cand_ports[0] if cand_ports else 0), 0

                        if allow_persist:
                            kept_background = True
                            _MANAGED_SERVERS[_norm_key(display_cwd)] = {
                                "pid": proc.pid,
                                "port": port_num,
                                "cmd": cmd,
                                "cleanup_dir": cleanup_dir,
                            }
                            if probe_hit:
                                live_note = (
                                    f"[Live Server Verified] Listening cleanly (PID {proc.pid}) — "
                                    f"verified {url_str} (HTTP {status_code})."
                                )
                            elif port_num:
                                live_note = (
                                    f"[Live Server Verified] Listening cleanly on port {port_num} (PID {proc.pid}) — "
                                    f"open http://localhost:{port_num} in your browser."
                                )
                            else:
                                live_note = f"[Live Server Verified] Running in background (PID {proc.pid})."
                        else:
                            _stop_proc_and_wait()
                            if probe_hit:
                                live_note = (
                                    f"[Live Server Verified] Server started cleanly and responded at {url_str} (HTTP {status_code})."
                                )
                            elif port_num:
                                live_note = (
                                    f"[Live Server Verified] Server started cleanly on port {port_num} in scratch test."
                                )
                            else:
                                live_note = "[Live Server Verified] Server started cleanly in scratch test."
                        out_txt = f"{partial}\n\n{live_note}".strip()
                        return 0, out_txt, display_cwd

                if time.monotonic() >= deadline:
                    partial = _collect_text()
                    _stop_proc_and_wait()
                    hint = f"\n\nPartial output:\n{partial[:1500]}" if partial else ""
                    return (
                        124,
                        f"Command timed out after {timeout}s — the program likely starts a long-running server without ready output or waits for stdin input.{hint}",
                        display_cwd,
                    )
                time.sleep(0.15)
        except Exception as exc:
            return 1, f"Command failed: {exc}", display_cwd
        finally:
            if not kept_background:
                _cleanup_overlay_dir()

    def run_shell_command(self, cmd: str, *, timeout: int = 15) -> Tuple[int, str, str]:
        """Run a command inside workspace_root (overlaying unsaved buffers cleanly) or a scratch temp dir."""
        if self.workspace_root and os.path.isdir(self.workspace_root):
            ws_abs = os.path.abspath(self.workspace_root)
            dirty_rel_files: Dict[str, str] = {}
            for key in self.initial_open_keys:
                dp = self.display_paths.get(key, "")
                if not dp or _is_virtual_path(dp):
                    continue
                abs_p = os.path.abspath(dp if os.path.isabs(dp) else os.path.join(ws_abs, dp))
                try:
                    if os.path.commonpath([ws_abs, abs_p]) != ws_abs:
                        continue
                except ValueError:
                    continue
                buf_val = self.buffers.get(key, "")
                disk_val: Optional[str] = None
                if os.path.isfile(abs_p):
                    try:
                        with open(abs_p, "r", encoding="utf-8", errors="replace") as f:
                            disk_val = f.read()
                    except Exception:
                        disk_val = None
                if disk_val != buf_val:
                    dirty_rel_files[os.path.relpath(abs_p, ws_abs)] = buf_val

            if not dirty_rel_files:
                return self._run_subprocess(cmd, ws_abs, ws_abs, timeout, allow_persist=True)

            # Materialize lightweight overlay with unsaved editor buffers so user disk stays untouched under Review mode
            overlay_dir = tempfile.mkdtemp(prefix="shilpi_ws_run_")
            try:
                skip_dirs = {".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "out", "build"}
                for dirpath, dirnames, filenames in os.walk(ws_abs):
                    rel_dir = os.path.relpath(dirpath, ws_abs)
                    if rel_dir == ".":
                        rel_dir = ""
                    # Junction node_modules / venv if present instead of copying thousands of files
                    for dname in list(dirnames):
                        if dname in skip_dirs:
                            dirnames.remove(dname)
                            if not rel_dir and dname in ("node_modules", ".venv", "venv"):
                                src_sub = os.path.join(dirpath, dname)
                                dst_sub = os.path.join(overlay_dir, dname)
                                try:
                                    os.symlink(src_sub, dst_sub, target_is_directory=True)
                                except Exception:
                                    pass
                    dest_dir = os.path.join(overlay_dir, rel_dir) if rel_dir else overlay_dir
                    Path(dest_dir).mkdir(parents=True, exist_ok=True)
                    for fname in filenames:
                        src_f = os.path.join(dirpath, fname)
                        try:
                            if os.path.getsize(src_f) <= 5 * 1024 * 1024:
                                shutil.copy2(src_f, os.path.join(dest_dir, fname))
                        except Exception:
                            pass

                for rel_p, buf_val in dirty_rel_files.items():
                    dest_p = os.path.abspath(os.path.join(overlay_dir, rel_p))
                    if os.path.commonpath([overlay_dir, dest_p]) != overlay_dir:
                        continue
                    Path(dest_p).parent.mkdir(parents=True, exist_ok=True)
                    with open(dest_p, "w", encoding="utf-8") as f:
                        f.write(buf_val)

                ws_alt = ws_abs.replace("\\", "/")
                run_cmd = re.sub(
                    rf"(?:{re.escape(ws_abs)}|{re.escape(ws_alt)})",
                    lambda _: overlay_dir,
                    cmd,
                    flags=re.IGNORECASE,
                )
                rc, out, disp = self._run_subprocess(
                    run_cmd,
                    overlay_dir,
                    ws_abs,
                    timeout,
                    allow_persist=True,
                    cleanup_dir=overlay_dir,
                )
                dirty_list = ", ".join(sorted(dirty_rel_files.keys())[:3])
                note = f"[Note: Used unsaved editor buffer for {dirty_list} — press Ctrl+S to save to disk]"
                return rc, (f"{out}\n\n{note}".strip() if out else note), disp
            except Exception:
                shutil.rmtree(overlay_dir, ignore_errors=True)
                return self._run_subprocess(cmd, ws_abs, ws_abs, timeout, allow_persist=True)

        with tempfile.TemporaryDirectory(prefix="shilpi_run_", ignore_cleanup_errors=True) as tmpdir:
            for key, buf in self.buffers.items():
                dp = self.display_paths.get(key, key).replace("\\", "/")
                rel = dp
                for pfx in VIRTUAL_PREFIXES:
                    if rel.lower().startswith(pfx):
                        rel = rel[len(pfx):].lstrip("/")
                        break
                rel = rel.lstrip("/") or "main.txt"
                dest = os.path.abspath(os.path.join(tmpdir, rel))
                if os.path.commonpath([tmpdir, dest]) != tmpdir:
                    continue
                Path(dest).parent.mkdir(parents=True, exist_ok=True)
                with open(dest, "w", encoding="utf-8") as f:
                    f.write(buf)
            return self._run_subprocess(cmd, tmpdir, "unsaved", timeout, allow_persist=False)

    def final_changes(self) -> List[Dict[str, Any]]:
        """Return deduplicated list of real non-noop file changes."""
        changes: List[Dict[str, Any]] = []
        for key in self.touched_keys:
            orig = self.original_contents.get(key)
            curr = self.buffers.get(key, "")
            if orig is not None and orig == curr:
                continue
            changes.append(
                compute_file_change(
                    self.display_paths.get(key, key),
                    orig,
                    curr,
                    display_root=self.workspace_root,
                )
            )
        return changes


def _build_native_tools_schema() -> List[Any]:
    """Minimal clean LangChain tool definitions for tool-capable models."""

    @lc_tool
    def read_file(file_path: str) -> str:
        """Read the contents of a file in the workspace or open editor tabs."""
        return ""

    @lc_tool
    def write_file(file_path: str, content: str) -> str:
        """Create or completely overwrite a file with the exact new content."""
        return ""

    @lc_tool
    def edit_file(file_path: str, old_string: str, new_string: str, replace_all: bool = False) -> str:
        """Replace an exact substring inside an existing file."""
        return ""

    @lc_tool
    def patch_lines(file_path: str, start_line: int, end_line: int, new_content: str) -> str:
        """Replace 1-based inclusive line range [start_line..end_line] inside an existing file."""
        return ""

    @lc_tool
    def list_dir(path: Optional[str] = None) -> str:
        """List files in the workspace directory."""
        return ""

    @lc_tool
    def grep_files(pattern: str, path: Optional[str] = None) -> str:
        """Search for regex or text pattern across workspace files."""
        return ""

    @lc_tool
    def create_dir(dir_path: str) -> str:
        """Create a new folder in the workspace for modular code organization."""
        return ""

    @lc_tool
    def run_command(command: str, tab_name: Optional[str] = None, new_tab: bool = False) -> str:
        """Execute a terminal command inside the workspace (compile, run tests, check status). Pass tab_name or new_tab=True to open a separate terminal tab."""
        return ""

    @lc_tool
    def todo_write(todos: List[Dict[str, Any]]) -> str:
        """Update the active task checklist shown to the user."""
        return ""

    return [read_file, write_file, edit_file, patch_lines, list_dir, grep_files, create_dir, run_command, todo_write]


_NATIVE_TOOLS = _build_native_tools_schema()

_TOOL_NAME_ALIASES = {
    "read": "read_file",
    "read_file": "read_file",
    "write": "write_file",
    "write_file": "write_file",
    "create_file": "write_file",
    "edit": "edit_file",
    "edit_file": "edit_file",
    "replace_file_content": "edit_file",
    "patch": "patch_lines",
    "patch_lines": "patch_lines",
    "replace_lines": "patch_lines",
    "ls": "list_dir",
    "list_dir": "list_dir",
    "list_files": "list_dir",
    "grep": "grep_files",
    "grep_files": "grep_files",
    "mkdir": "create_dir",
    "create_dir": "create_dir",
    "bash": "run_command",
    "run_command": "run_command",
    "todo_write": "todo_write",
}


def _strip_file_tag_wrappers(raw_body: str) -> Tuple[Optional[str], str]:
    """Strip accidental leading `<file path="...">` and trailing `</file>` / fence markers from a code body."""
    text = raw_body or ""
    if text.startswith("\r\n"):
        text = text[2:]
    elif text.startswith("\n"):
        text = text[1:]

    explicit_path: Optional[str] = None
    lines = text.splitlines()
    if lines:
        m_open = re.match(r'^\s*<file\s+(?:path|file_path|name)=["\']([^"\']+)["\']\s*>\s*$', lines[0], re.IGNORECASE)
        if m_open:
            explicit_path = m_open.group(1).strip()
            lines = lines[1:]
    while lines and re.match(r"^\s*(?:</file>|```)\s*$", lines[-1], re.IGNORECASE):
        lines.pop()

    cleaned = "\n".join(lines).rstrip("\r\n")
    if cleaned:
        cleaned += "\n"
    fence = re.match(r"^\s*```[a-zA-Z0-9_+-]*\r?\n(.*?)(?:\r?\n```\s*)?$", cleaned, re.DOTALL)
    if fence and fence.group(1).strip():
        cleaned = fence.group(1).rstrip("\r\n") + "\n"
    return explicit_path, cleaned


def parse_universal_tool_calls(text: str) -> List[Dict[str, Any]]:
    """Extract tool calls from `<patch>`, `<edit>`, `<file>`, `<tool_call>`, or JSON blocks emitted by any LLM."""
    calls: List[Dict[str, Any]] = []
    if not text:
        return calls

    # 0. Surgical <patch path="..." lines="S-E">...</patch> and <edit path="..."><old>...</old><new>...</new></edit> tags
    for idx, m in enumerate(
        re.finditer(
            r'<patch\s+[^>]*?(?:path|file_path|name)=["\']([^"\']+)["\'][^>]*?(?:lines=["\'](\d+)\s*[-:]\s*(\d+)["\']|start=["\'](\d+)["\']\s+end=["\'](\d+)["\'])[^>]*>(.*?)</patch>',
            text,
            re.DOTALL | re.IGNORECASE,
        )
    ):
        fpath = (m.group(1) or "").strip()
        s_ln = int(m.group(2) or m.group(4))
        e_ln = int(m.group(3) or m.group(5))
        _, body = _strip_file_tag_wrappers(m.group(6) or "")
        if fpath:
            calls.append({
                "id": f"patch_tag_{idx}",
                "name": "patch_lines",
                "args": {"file_path": fpath, "start_line": s_ln, "end_line": e_ln, "new_content": body},
            })

    for idx, m in enumerate(
        re.finditer(
            r'<edit\s+(?:path|file_path|name)=["\']([^"\']+)["\']\s*>\s*<(?:old|search)>(.*?)</(?:old|search)>\s*<(?:new|replace)>(.*?)</(?:new|replace)>\s*</edit>',
            text,
            re.DOTALL | re.IGNORECASE,
        )
    ):
        fpath = (m.group(1) or "").strip()
        _, old_s = _strip_file_tag_wrappers(m.group(2) or "")
        _, new_s = _strip_file_tag_wrappers(m.group(3) or "")
        if fpath and old_s.strip():
            calls.append({
                "id": f"edit_tag_{idx}",
                "name": "edit_file",
                "args": {"file_path": fpath, "old_string": old_s.rstrip("\n"), "new_string": new_s.rstrip("\n")},
            })

    # 1. Explicit <file path="...">...</file> tags (including closed tags or truncated unclosed tags inside fences)
    consumed_spans: List[Tuple[int, int]] = []
    for idx, m in enumerate(re.finditer(r'<file\s+(?:path|file_path|name)=["\']([^"\']+)["\']\s*>(.*?)</file>', text, re.DOTALL | re.IGNORECASE)):
        fpath = m.group(1).strip()
        _, fcontent = _strip_file_tag_wrappers(m.group(2))
        consumed_spans.append((m.start(), m.end()))
        if fpath and fcontent.strip():
            calls.append({
                "id": f"file_tag_{idx}",
                "name": "write_file",
                "args": {"file_path": fpath, "content": fcontent},
            })

    # Recover unclosed <file path="..."> blocks (e.g. small model hit token limit or put `<file ...>` inside ```js without </file>)
    open_pattern = re.compile(r'<file\s+(?:path|file_path|name)=["\']([^"\']+)["\']\s*>', re.IGNORECASE)
    open_matches = [
        m for m in open_pattern.finditer(text)
        if not any(s <= m.start() < e for s, e in consumed_spans)
    ]
    for o_idx, m in enumerate(open_matches):
        fpath = m.group(1).strip()
        start_body = m.end()
        next_tag = open_matches[o_idx + 1].start() if o_idx + 1 < len(open_matches) else len(text)
        next_close_fence = re.search(r"^\s*```\s*$", text[start_body:next_tag], re.MULTILINE)
        end_body = start_body + next_close_fence.start() if next_close_fence else next_tag
        _, fcontent = _strip_file_tag_wrappers(text[start_body:end_body])
        if fpath and len([ln for ln in fcontent.splitlines() if ln.strip()]) >= 2:
            calls.append({
                "id": f"file_open_{o_idx}",
                "name": "write_file",
                "args": {"file_path": fpath, "content": fcontent},
            })
    if calls:
        return calls

    # 2. <tool_call>...</tool_call> XML blocks
    for idx, block in enumerate(re.findall(r"<tool_call>\s*(\{.*?\})\s*</tool_call>", text, re.DOTALL | re.IGNORECASE)):
        try:
            try:
                obj = json.loads(block)
            except json.JSONDecodeError:
                obj = json.loads(re.sub(r'\\(?!["\\/bfnrtu])', r'\\\\', block))
            raw_name = str(obj.get("name") or obj.get("tool") or "").strip().lower()
            canon = _TOOL_NAME_ALIASES.get(raw_name)
            if canon:
                args = obj.get("arguments") or obj.get("args") or obj.get("parameters") or obj.get("params") or {}
                if isinstance(args, str):
                    args = json.loads(args)
                calls.append({"id": obj.get("id") or f"xml_{idx}", "name": canon, "args": args})
        except Exception:
            continue
    if calls:
        return calls

    # 2b. Prefixed single-line tool syntax like `run_command: {"command": "node index.js"}`
    for idx, m in enumerate(
        re.finditer(r"(?:^|\n)\s*([a-zA-Z_]+)\s*:\s*(\{[^\r\n]+\})", text)
    ):
        raw_name = (m.group(1) or "").strip().lower()
        canon = _TOOL_NAME_ALIASES.get(raw_name)
        if not canon:
            continue
        raw_obj_txt = m.group(2)
        try:
            try:
                obj = json.loads(raw_obj_txt)
            except json.JSONDecodeError:
                obj = json.loads(re.sub(r'\\(?!["\\/bfnrtu])', r'\\\\', raw_obj_txt))
            if isinstance(obj, dict):
                args = obj.get("arguments") or obj.get("args") or obj.get("parameters") or obj.get("params") or obj
                if isinstance(args, str):
                    args = json.loads(args)
                if isinstance(args, dict):
                    calls.append({"id": obj.get("id") or f"pref_{idx}", "name": canon, "args": args})
        except Exception:
            continue
    if calls:
        return calls

    # 3. Balanced JSON objects inside fenced ```json``` or bare text
    candidates = re.findall(r"```(?:json)?\s*(\{.*?\})\s*```", text, re.DOTALL)
    if not candidates and "{" in text:
        idx = 0
        while idx < len(text):
            start = text.find("{", idx)
            if start == -1:
                break
            depth = 0
            in_str = False
            esc = False
            end = -1
            for j in range(start, len(text)):
                ch = text[j]
                if esc:
                    esc = False
                    continue
                if ch == "\\" and in_str:
                    esc = True
                    continue
                if ch == '"':
                    in_str = not in_str
                    continue
                if not in_str:
                    if ch == "{":
                        depth += 1
                    elif ch == "}":
                        depth -= 1
                        if depth == 0:
                            end = j + 1
                            break
            if end != -1:
                candidates.append(text[start:end])
                idx = end
            else:
                idx = start + 1

    for idx, raw_json in enumerate(candidates):
        try:
            try:
                obj = json.loads(raw_json)
            except json.JSONDecodeError:
                obj = json.loads(re.sub(r'\\(?!["\\/bfnrtu])', r'\\\\', raw_json))
            if not isinstance(obj, dict):
                continue
            raw_name = str(obj.get("name") or obj.get("tool") or "").strip().lower()
            canon = _TOOL_NAME_ALIASES.get(raw_name)
            if canon:
                args = obj.get("arguments") or obj.get("args") or obj.get("parameters") or obj.get("params") or {}
                if isinstance(args, str):
                    args = json.loads(args)
                if isinstance(args, dict):
                    calls.append({"id": obj.get("id") or f"json_{idx}", "name": canon, "args": args})
        except Exception:
            continue

    return calls


def extract_fenced_code_blocks(text: str) -> List[Tuple[str, str]]:
    """Return list of `(lang_or_hint, code_text)` from closed or trailing unclosed markdown fenced blocks."""
    blocks: List[Tuple[str, str]] = []
    src = text or ""
    last_end = 0
    for m in re.finditer(r"```([^\r\n`]*)\r?\n(.*?)```", src, re.DOTALL):
        hint = (m.group(1) or "").strip()
        tag_path, body = _strip_file_tag_wrappers(m.group(2) or "")
        if tag_path and ":" not in hint and "=" not in hint:
            hint = f"{hint}:{tag_path}" if hint else f"code:{tag_path}"
        if len(body.strip().splitlines()) >= 2:
            blocks.append((hint, body))
        last_end = m.end()

    tail = src[last_end:]
    m_unclosed = re.search(r"```([^\r\n`]*)\r?\n(.+)$", tail, re.DOTALL)
    if m_unclosed:
        hint = (m_unclosed.group(1) or "").strip()
        tag_path, body = _strip_file_tag_wrappers(m_unclosed.group(2) or "")
        if tag_path and ":" not in hint and "=" not in hint:
            hint = f"{hint}:{tag_path}" if hint else f"code:{tag_path}"
        if len(body.strip().splitlines()) >= 3:
            blocks.append((hint, body))
    return blocks


def is_code_run_request(instruction: str) -> bool:
    """Detect requests asking Shilpi to run, execute, compile, build, or test code."""
    low = (instruction or "").strip().lower()
    if not low:
        return False
    if low.startswith(("/explain", "explain ", "what is ", "what does ", "how does ", "why does ")):
        return False
    return bool(
        re.search(
            r"\b(?:run(?:\s+the\s+code|\s+this|\s+it|\s+program|\s+file|\s+tests?)?|execute|compile(?:\s+and\s+run)?|build\s+and\s+run)\b",
            low,
        )
    )


def _build_default_run_command(target_path: Optional[str], workspace: "WorkspaceOverlay") -> Optional[str]:
    """Infer a concrete shell command to compile/run the active or workspace target file."""
    raw = (target_path or workspace.active_file or "").strip()
    if not raw and workspace.buffers:
        raw = next(iter(workspace.display_paths.values()), "")
    if not raw:
        return None
    norm = raw.replace("\\", "/")
    if not workspace.workspace_root:
        for pfx in VIRTUAL_PREFIXES:
            if norm.lower().startswith(pfx):
                norm = norm[len(pfx):].lstrip("/")
                break
    elif os.path.isabs(raw) and workspace.workspace_root:
        try:
            norm = os.path.relpath(raw, workspace.workspace_root).replace("\\", "/")
        except ValueError:
            pass

    ext = Path(norm).suffix.lower()
    out_bin = "shilpi_out.exe" if os.name == "nt" else "./shilpi_out"
    run_bin = ".\\shilpi_out.exe" if os.name == "nt" else "./shilpi_out"
    if ext == ".c":
        compiler = shutil.which("gcc") or shutil.which("clang")
        cc = os.path.basename(compiler) if compiler else "gcc"
        return f'{cc} "{norm}" -o "{out_bin}" && {run_bin}'
    if ext in (".cpp", ".cc", ".cxx"):
        compiler = shutil.which("g++") or shutil.which("clang++")
        cxx = os.path.basename(compiler) if compiler else "g++"
        return f'{cxx} "{norm}" -o "{out_bin}" && {run_bin}'
    if ext == ".py":
        return f'"{sys.executable}" "{norm}"'
    if ext in (".js", ".mjs"):
        return f'node "{norm}"'
    if ext == ".ts":
        return f'npx tsx "{norm}"'
    return None


def is_code_edit_request(instruction: str, *, has_images: bool = False) -> bool:
    """Detect whether the user wants to create/write/edit code rather than purely ask a question."""
    low = (instruction or "").strip().lower()
    if not low:
        return bool(has_images)
    if low.startswith(("/explain", "explain ", "what is ", "what does ", "how does ", "why does ", "summarize ")):
        if not any(v in low for v in ("fix ", "edit ", "write ", "create ", "add ", "implement ", "refactor ", "update ", "modify ")):
            return False
    explicit_non_build_edits = (
        "write", "right", "create", "make", "implement", "fix", "solve", "resolve", "repair",
        "refactor", "edit", "update", "modify", "add", "change", "rewrite",
        "generate", "complete", "insert", "replace", "debug", "/fix", "/refactor",
    )
    if (has_images or any(re.search(rf"(?:^|\b){re.escape(v)}(?:\b|$)", low) for v in ("solve", "resolve", "repair", "fix", "debug"))) and any(
        re.search(rf"(?:^|\b){re.escape(t)}(?:\b|$)", low)
        for t in ("help", "error", "bug", "issue", "problem", "solve", "resolve", "wrong", "broken", "failing", "failed", "repair", "diagnose", "check")
    ):
        return True
    if is_code_run_request(low) and not any(
        re.search(rf"(?:^|\b){re.escape(t)}(?:\b|$)", low) for t in explicit_non_build_edits
    ):
        return False
    edit_triggers = explicit_non_build_edits + ("build",)
    return any(re.search(rf"(?:^|\b){re.escape(t)}(?:\b|$)", low) for t in edit_triggers)


_INTRA_FILE_CONSTRUCT_RE = re.compile(
    r"\b(?:function|method|class|struct|enum|route|endpoint|handler|"
    r"feature|option|setting|button|input|tab|field|property|column|row|test|"
    r"unit\s+test|case|line|import|variable|constant|comment|section|helper)\b",
    re.IGNORECASE,
)

_GREENFIELD_NOUN_RE = re.compile(
    r"\b(?:app|application|program|script|server|game|calculator|todo|to-do|quiz|"
    r"chat|timer|clock|converter|dashboard|website|web\s*app|page|tracker|manager|"
    r"bot|api|cli|tool|system|project|widget|utility|clone|portal)\b",
    re.IGNORECASE,
)

_WHOLE_ARTIFACT_NOUN_RE = re.compile(
    r"\b(?:file|app|application|program|script|server|game|website|web\s*app|project|system|tool)\b",
    re.IGNORECASE,
)


def _targets_whole_artifact(text: str) -> bool:
    """True unless text describes an intra-file addition (route/endpoint/function) without a whole-app noun."""
    return bool(text) and (not _INTRA_FILE_CONSTRUCT_RE.search(text) or bool(_WHOLE_ARTIFACT_NOUN_RE.search(text)))


def is_new_file_request(instruction: str, workspace: Optional["WorkspaceOverlay"] = None) -> bool:
    """Detect requests asking Shilpi to build a brand-new standalone file/app rather than modify active_file."""
    low = (instruction or "").strip().lower()
    if not low:
        return False

    # 1. Explicit phrase mentioning a separate/new file always wins
    if re.search(
        r"\b(?:in\s+(?:a\s+|an\s+|another|different|separate|new|its\s+own)\s+file|another\s+file|new\s+file|separate\s+file|different\s+file|create\s+(?:a\s+)?file)\b",
        low,
    ):
        return True

    # 2. Explicit references to the current active file mean edit in place
    if re.search(
        r"\b(?:in\s+(?:this|the\s+same|current)\s+file|this\s+(?:file|code|script|program|app)|current\s+(?:file|code|script|program)|same\s+file|here|above|to\s+it|in\s+it|for\s+it|existing\s+(?:file|code|app))\b",
        low,
    ):
        return False

    active_stem = ""
    active_buf = ""
    if workspace is not None and workspace.active_file:
        active_base = workspace.active_file.replace("\\", "/").split("/")[-1].lower()
        if active_base and active_base in low:
            return False
        active_stem = re.sub(r"\.[a-z0-9]+$", "", active_base)
        if active_stem and len(active_stem) >= 3 and re.search(rf"\b{re.escape(active_stem)}\b", low):
            return False
        try:
            content, _, _ = workspace.read_file(workspace.active_file)
            active_buf = content or ""
            for sym in _extract_code_symbols_detail(active_buf):
                if len(sym) >= 3 and re.search(rf"\b{re.escape(sym.lower())}\b", low):
                    return False
        except Exception:
            active_buf = ""

    # 3. Explicit "make/create/build/want ... a new/another/separate/fresh/standalone <app/project/tool>"
    for m in re.finditer(
        r"\b(?:make|create|build|write|start|generate|design|develop|want|need)\s+(?:me\s+)?(?:to\s+make\s+(?:me\s+)?)?(?:a\s+|an\s+)?(?:brand[- ]?new|new|another|separate|fresh|standalone)\s+([a-z0-9\s-]{1,45})",
        low,
    ):
        tail = (m.group(1) or "").strip()
        if _targets_whole_artifact(tail):
            return True

    m_qual = re.search(
        r"\b(?:brand[- ]?new|another|separate|standalone)\s+([a-z0-9\s-]{0,30})" + _GREENFIELD_NOUN_RE.pattern,
        low,
    )
    if m_qual and _targets_whole_artifact(m_qual.group(0) or ""):
        return True

    # 4. Topic shift: user says "make me a <todo list app>" (even without "new") while active_file already has unrelated working code
    if active_buf:
        has_edit_verb = bool(
            re.search(
                r"\b(?:fix|update|edit|refactor|modify|debug|repair|improve|enhance|upgrade|convert|rewrite|extend|integrate|change)\b",
                low,
            )
        )
        has_greenfield_build = bool(
            re.search(r"\b(?:make|create|build|write|generate|develop)\s+(?:me\s+)?(?:a|an)\b", low)
            and _GREENFIELD_NOUN_RE.search(low)
            and _targets_whole_artifact(low)
        )
        if not has_edit_verb and has_greenfield_build:
            orig_lines = _count_non_comment_code_lines(active_buf)
            orig_syms = _extract_code_symbols_detail(active_buf)
            if orig_lines >= 15 and orig_syms:
                return True

    return False


def _infer_new_file_path(
    instruction: str,
    workspace: "WorkspaceOverlay",
    code_hint: str = "",
) -> str:
    """Generate a clean unique filename from the prompt topic + target language."""
    low = (instruction or "").lower()
    hint_low = (code_hint or "").split(":")[0].split("=")[0].strip().lower()
    ext = ""
    if re.search(r"\b(?:python|py)\b", low) or hint_low in ("py", "python"):
        ext = ".py"
    elif re.search(r"\b(?:c\+\+|cpp)\b", low) or hint_low in ("cpp", "c++", "cc"):
        ext = ".cpp"
    elif re.search(r"\b(?:typescript|tsx)\b", low) or hint_low in ("ts", "tsx", "typescript"):
        ext = ".ts"
    elif re.search(r"\b(?:node\.?js|node\s+js|javascript|js|express|react)\b", low) or hint_low in ("js", "jsx", "javascript", "mjs", "node"):
        ext = ".js"
    elif re.search(r"\bhtml\b", low) or hint_low == "html":
        ext = ".html"
    elif re.search(r"\bcss\b", low) or hint_low == "css":
        ext = ".css"
    elif re.search(r"\b(?:in\s+c|c\s+language|c\s+code|c\s+program)\b", low) or hint_low == "c":
        ext = ".c"
    elif workspace.active_file:
        active_ext = Path(workspace.active_file.replace("\\", "/")).suffix.lower()
        if active_ext in (".c", ".cpp", ".py", ".js", ".ts", ".java", ".go", ".rs"):
            ext = active_ext
    if not ext:
        ext = ".c"

    stopwords = {
        "make", "create", "write", "right", "build", "generate", "implement", "add",
        "want", "would", "like", "need", "help", "give", "show", "could", "should", "will",
        "just", "only", "also", "some", "something", "my", "your", "this", "that", "it",
        "in", "a", "an", "the", "to", "for", "with", "of", "and", "or", "by", "on", "me",
        "into", "from", "about", "new", "another", "separate", "different", "standalone",
        "brand", "file", "code", "program", "script", "system", "managment", "management",
        "please", "pls", "can", "you", "using", "own", "fresh", "ok", "okay", "nice",
        "good", "modern", "simple", "basic", "ui", "gui", "interface", "app",
        "application", "project", "web", "website",
        "c", "cpp", "python", "js", "ts", "node", "nodejs", "javascript", "typescript", "express", "react",
    }
    words = [w for w in re.findall(r"[a-zA-Z][a-zA-Z0-9]*", low) if w not in stopwords and len(w) >= 2]
    stem = "_".join(words[:2]) if words else ("index" if ext in (".js", ".ts", ".html") else "new_program")
    stem = re.sub(r"[^a-zA-Z0-9_]+", "_", stem).strip("_")[:32] or "new_program"

    existing_low = {dp.replace("\\", "/").split("/")[-1].lower() for dp in workspace.display_paths.values()}
    candidate = f"{stem}{ext}"
    idx = 2
    while candidate.lower() in existing_low or (
        workspace.workspace_root and os.path.exists(os.path.join(workspace.workspace_root, candidate))
    ):
        candidate = f"{stem}_{idx}{ext}"
        idx += 1

    if workspace.workspace_root:
        return os.path.abspath(os.path.join(workspace.workspace_root, candidate))
    return f"unsaved/{candidate}"


def infer_target_file_from_prompt(
    instruction: str,
    workspace: WorkspaceOverlay,
    code_hint: str = "",
) -> Optional[str]:
    """Resolve the explicit file mentioned in prompt/fence header, synthesize a new filename if requested, or fall back to active_file."""
    # Check fence header like ```c:ashish.c or ```c file=ashish.c
    if code_hint:
        m_hint = re.search(r"[:=]\s*([a-zA-Z0-9_.\-/\\]+\.[a-zA-Z0-9]{1,8})", code_hint)
        if m_hint:
            return workspace.resolve_path(m_hint.group(1))

    # Extract explicit file names like ashish.c, src/main.py, app.tsx from prompt
    file_matches = re.findall(r"(?:^|[\s'\"`(])([a-zA-Z0-9_.\-/\\]+\.[a-zA-Z0-9]{1,8})\b", instruction or "")
    for cand in file_matches:
        low_cand = cand.lower()
        if (
            low_cand.startswith(("http", "www."))
            or low_cand in ("e.g.", "i.e.", "node.js", "next.js", "vue.js", "react.js", "express.js")
            or re.fullmatch(r"[\d.]+", cand)
        ):
            continue
        return workspace.resolve_path(cand)

    if is_new_file_request(instruction, workspace):
        return _infer_new_file_path(instruction, workspace, code_hint=code_hint)

    if workspace.active_file:
        return workspace.active_file

    # Empty workspace / no open active file: synthesize a clean starter file so code creation never dumps raw chat cards
    if is_code_edit_request(instruction) or bool(code_hint):
        return _infer_new_file_path(instruction, workspace, code_hint=code_hint)
    return None


def strip_large_code_blocks_for_summary(text: str, files_changed: List[Dict[str, Any]]) -> str:
    """When code was written to files, strip large code dumps while preserving diagnostic output blocks."""
    if not files_changed:
        return text.strip()
    cleaned = re.sub(r"<file\s+[^>]+>.*?</file>", "", text or "", flags=re.DOTALL | re.IGNORECASE)
    cleaned = re.sub(r"<file\s+[^>]+>.*$", "", cleaned, flags=re.DOTALL | re.IGNORECASE)
    cleaned = re.sub(r"<patch\s+[^>]+>.*?</patch>", "", cleaned, flags=re.DOTALL | re.IGNORECASE)
    cleaned = re.sub(r"<edit\s+[^>]+>.*?</edit>", "", cleaned, flags=re.DOTALL | re.IGNORECASE)
    cleaned = re.sub(r"<tool_call>.*?</tool_call>", "", cleaned, flags=re.DOTALL | re.IGNORECASE)

    # Scan matched code fences left-to-right so closing ``` delimiters never match as trailing unclosed openers
    output_fence_langs = {"output", "text", "txt", "log", "stderr", "stdout", "console", "diagnostics"}
    parts: List[str] = []
    pos = 0
    fence_re = re.compile(r"```([^\r\n`]*)\r?\n(.*?)```", re.DOTALL)
    for m in fence_re.finditer(cleaned):
        parts.append(cleaned[pos:m.start()])
        lang = (m.group(1) or "").strip().lower()
        body = m.group(2) or ""
        if lang in output_fence_langs or len(body.splitlines()) < 4:
            parts.append(m.group(0))
        pos = m.end()
    tail = re.sub(r"```[^\r\n`]*\r?\n.*$", "", cleaned[pos:], flags=re.DOTALL)
    parts.append(tail)
    return re.sub(r"\n{3,}", "\n\n", "".join(parts)).strip()


def _extract_code_symbols_detail(code: str) -> List[str]:
    """Identify structs, typedefs, classes, and functions defined in source code."""
    items: List[str] = []
    if not code:
        return items
    patterns = [
        r"typedef\s+struct\s*\{[^}]*\}\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*;",
        r"^(?:typedef\s+)?(?:struct|enum|union|class|interface|type)\s+([a-zA-Z_][a-zA-Z0-9_]*)",
        r"^(?:async\s+)?(?:def|function|export\s+(?:async\s+)?function)\s+([a-zA-Z_][a-zA-Z0-9_]*)",
        r"^[ \t]*(?:(?:static|inline|const|unsigned|signed|struct|extern)\s+)*[a-zA-Z_][a-zA-Z0-9_]*(?:\s*\*+)?\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\([^;\n]*\)\s*(?:\{|//|/\*|$)",
    ]
    skip = {"if", "while", "for", "switch", "else", "return", "sizeof", "catch"}
    for pat in patterns:
        flags = re.MULTILINE | (re.DOTALL if "\\{[^}]*\\}" in pat else 0)
        for m in re.finditer(pat, code, flags):
            name = m.group(1)
            if name and name not in skip and name not in items:
                items.append(name)
    return items[:30]


def _extract_code_symbols_summary(code: str) -> List[str]:
    """Quickly identify key functions/structs/classes written for a grounded summary fallback."""
    return _extract_code_symbols_detail(code)[:10]


def _count_non_comment_code_lines(code: str) -> int:
    count = 0
    in_block = False
    for raw in (code or "").splitlines():
        s = raw.strip()
        if not s:
            continue
        if in_block:
            if "*/" in s:
                in_block = False
            continue
        if s.startswith("/*"):
            if "*/" not in s:
                in_block = True
            continue
        if s.startswith(("//", "# ", "#!", "*")):
            continue
        count += 1
    return count


def _has_omission_placeholder(code: str) -> Optional[str]:
    non_comment_lines = _count_non_comment_code_lines(code)
    for raw in (code or "").splitlines():
        s = raw.strip()
        if re.fullmatch(r"(?:\.\.\.|//\s*\.\.\.|#\s*\.\.\.|/\*\s*\.\.\.\s*\*/)", s):
            return f"Code contains ellipsis omission placeholder `{s}` instead of full implementation."
        if re.match(
            r"^(?://|#|/\*)\s*(?:\.\.\.\s*)?(?:existing|previous|remaining|other|rest\s+of|unchanged|same\s+as\s+before)\s+(?:code|functions?|logic|implementation|methods?|definitions?|library)\b",
            s,
            re.IGNORECASE,
        ):
            return f"Code contains omitted-logic comment `{s[:70]}` instead of keeping full working code."
        if non_comment_lines < 5 and re.search(r"(?://|#)\s+[^\n]*\.\.\.\s*$", s):
            return f"Code contains incomplete trailing `...` comment `{s[:70]}` instead of full implementation."
    return None


def _find_stub_functions(code: str, file_path: str) -> List[str]:
    """Detect functions whose bodies contain only placeholder/TODO comments and no real implementation."""
    ext = Path(file_path.replace("\\", "/")).suffix.lower()
    stubs: List[str] = []
    if ext == ".py":
        lines = (code or "").splitlines()
        i = 0
        while i < len(lines):
            m = re.match(r"^([ \t]*)(?:async\s+)?def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(", lines[i])
            if not m:
                i += 1
                continue
            indent = len(m.group(1))
            fname = m.group(2)
            body: List[str] = []
            j = i + 1
            while j < len(lines) and not lines[j].rstrip().endswith(":"):
                j += 1
            j += 1
            while j < len(lines):
                raw = lines[j]
                if raw.strip() and (len(raw) - len(raw.lstrip())) <= indent:
                    break
                if raw.strip():
                    body.append(raw.strip())
                j += 1
            has_stub_marker = any(
                b in ("pass", "...") or re.match(r"^#\s*(?:todo|code\s+to|implement|placeholder)", b, re.IGNORECASE)
                for b in body
            )
            exec_lines = [b for b in body if not b.startswith("#") and b not in ("pass", "...")]
            if has_stub_marker and not exec_lines:
                stubs.append(fname)
            i = max(i + 1, j)
        return stubs[:8]

    if ext in (".c", ".cpp", ".cc", ".h", ".js", ".ts", ".jsx", ".tsx"):
        fn_re = re.compile(
            r"(?:^[ \t]*(?:export\s+)?(?:async\s+)?function\s+([a-zA-Z_]\w*)\s*\([^)]*\)|"
            r"^[ \t]*(?:(?:static|inline|const|unsigned|signed|struct)\s+)*[a-zA-Z_]\w*(?:\s*\*+)?\s+([a-zA-Z_]\w*)\s*\([^;\n]*\))\s*\{",
            re.MULTILINE,
        )
        for m in fn_re.finditer(code or ""):
            fname = m.group(1) or m.group(2)
            if not fname or fname in ("if", "while", "for", "switch", "else"):
                continue
            start = m.end()
            depth = 1
            pos = start
            in_str = False
            quote = ""
            while pos < len(code) and depth > 0:
                ch = code[pos]
                if in_str:
                    if ch == "\\" and pos + 1 < len(code):
                        pos += 2
                        continue
                    if ch == quote:
                        in_str = False
                else:
                    if ch in ('"', "'", "`"):
                        in_str = True
                        quote = ch
                    elif ch == "{":
                        depth += 1
                    elif ch == "}":
                        depth -= 1
                pos += 1
            body_txt = (code[start:pos - 1] if depth == 0 else "")
            non_empty = [ln.strip() for ln in body_txt.splitlines() if ln.strip()]
            comment_lines = [
                ln for ln in non_empty
                if ln.startswith(("//", "/*", "*"))
            ]
            real_lines = [
                ln for ln in non_empty
                if not ln.startswith(("//", "/*", "*"))
                and not re.fullmatch(r"return(?:\s+(?:0|NULL|nullptr|false|true))?;", ln)
            ]
            has_stub_comment = any(
                re.search(r"\b(?:code\s+(?:to|that|for)|implement(?:ation)?|todo|placeholder|function\s+to|here)\b", c, re.IGNORECASE)
                for c in comment_lines
            )
            if has_stub_comment and not real_lines:
                stubs.append(fname)
    return stubs[:8]


def _is_destructive_request(instruction: str) -> bool:
    low = (instruction or "").lower()
    return any(
        k in low
        for k in (
            "delete",
            "remove all",
            "clear file",
            "wipe",
            "start over",
            "from scratch",
            "replace everything",
            "discard old",
        )
    )


_CPP_ONLY_IN_C_RE = re.compile(
    r"#\s*include\s*<(?:iostream|vector|string|map|set|unordered_map|algorithm|memory)>|\busing\s+namespace\s+std\b|\bstd::|\bclass\s+[a-zA-Z_]\w*\s*\{",
    re.MULTILINE,
)


_ESM_SYNTAX_RE = re.compile(
    r"^\s*(?:import\s+(?:[\w*{}\s,]+\s+from\s+)?['\"][^'\"]+['\"]|export\s+(?:default|function|class|const|let|var|\{))",
    re.MULTILINE,
)

_IMPORT_ONLY_STMT_RE = re.compile(
    r"^(?:"
    r"import\s+.+|"
    r"from\s+\S+\s+import\s+.+|"
    r"(?:const|let|var)\s+[^=]+\s*=\s*require\s*\([^)]+\)|"
    r"#\s*include\s*[<\"][^>\"]+[>\"]|"
    r"using\s+namespace\s+\w+"
    r")$"
)


def _workspace_uses_esm(workspace: "WorkspaceOverlay") -> bool:
    for key, buf in (workspace.buffers or {}).items():
        if key.endswith("package.json") and buf:
            if re.search(r'"type"\s*:\s*"module"', buf, re.IGNORECASE):
                return True
    if workspace.workspace_root:
        pkg_path = os.path.join(workspace.workspace_root, "package.json")
        if os.path.isfile(pkg_path):
            try:
                with open(pkg_path, "r", encoding="utf-8", errors="replace") as f:
                    if re.search(r'"type"\s*:\s*"module"', f.read(16384), re.IGNORECASE):
                        return True
            except Exception:
                pass
    return False


def _is_import_only_stub(code: str, ext: str) -> bool:
    if ext not in (".js", ".ts", ".jsx", ".tsx", ".py", ".c", ".cpp", ".cc"):
        return False
    if _count_non_comment_code_lines(code) > 3 or _extract_code_symbols_detail(code):
        return False
    stmts: List[str] = []
    for raw in (code or "").splitlines():
        no_cmt = re.sub(r"\s+(?://|#).*$", "", raw).strip()
        if not no_cmt or no_cmt.startswith(("//", "#", "/*", "*")):
            continue
        for part in no_cmt.split(";"):
            p = part.strip()
            if p:
                stmts.append(p)
    return bool(stmts) and all(_IMPORT_ONLY_STMT_RE.match(st) for st in stmts)


def validate_edit_integrity(
    file_path: str,
    original_content: Optional[str],
    new_content: str,
    instruction: str,
    workspace: "WorkspaceOverlay",
) -> Optional[str]:
    """Prevent partial snippets, omission placeholders ('...'), stub comments, C++-in-.c / ESM-in-CJS mismatches, and accidental deletion of working logic."""
    text = (new_content or "").strip()
    destructive = _is_destructive_request(instruction)

    if not text:
        if original_content and not destructive:
            return f"Blocked empty overwrite of existing file `{file_path}`."
        if original_content is None and is_code_edit_request(instruction):
            return f"Blocked empty file creation for `{os.path.basename(file_path)}` (0 lines). Write the complete runnable implementation."
        return None

    omission = _has_omission_placeholder(new_content)
    if omission:
        return (
            f"INTEGRITY HOOK REJECTED EDIT to `{os.path.basename(file_path)}`: {omission} "
            "Output complete runnable code without `...` or omitted-code comments."
        )

    stub_fns = _find_stub_functions(new_content, file_path)
    if stub_fns:
        return (
            f"INTEGRITY HOOK REJECTED STUB IMPLEMENTATION in `{os.path.basename(file_path)}`: "
            f"functions `{', '.join(stub_fns)}` only contain placeholder comments without executable logic. "
            "Write full working code inside every function."
        )

    ext = Path(file_path.replace("\\", "/")).suffix.lower()
    if _is_import_only_stub(new_content, ext):
        return (
            f"INTEGRITY HOOK REJECTED IMPORT-ONLY STUB in `{os.path.basename(file_path)}`: "
            "file only declares imports/includes with zero implementation logic. Write the complete runnable implementation."
        )

    if ext == ".js" and _ESM_SYNTAX_RE.search(new_content) and not _workspace_uses_esm(workspace):
        return (
            f"INTEGRITY HOOK REJECTED ESM SYNTAX in CommonJS `.js` file `{os.path.basename(file_path)}`: "
            "Do NOT use `import ... from` or `export default` when `package.json` does not set `\"type\": \"module\"`. "
            "Use CommonJS (`const http = require('http');`, `module.exports = ...`) instead."
        )

    if ext == ".c" and _CPP_ONLY_IN_C_RE.search(new_content):
        return (
            f"INTEGRITY HOOK REJECTED C++ SYNTAX in `.c` file `{os.path.basename(file_path)}`: "
            "Do NOT use C++ headers/syntax (`<iostream>`, `<vector>`, `<string>`, `class`, `std::`) inside a `.c` file. "
            "Write pure standard C (`<stdio.h>`, `<stdlib.h>`, `<string.h>`, `typedef struct`, functions) that compiles cleanly with `gcc`."
        )

    if ext in (".c", ".cpp", ".cc", ".h") and os.name == "nt":
        added_ncurses = re.search(r"#\s*include\s*[<\"](?:n?curses\.h)[>\"]", new_content)
        had_ncurses = bool(original_content and re.search(r"#\s*include\s*[<\"](?:n?curses\.h)[>\"]", original_content))
        if added_ncurses and not had_ncurses and shutil.which("gcc"):
            return (
                f"INTEGRITY HOOK REJECTED `<ncurses.h>` in `{os.path.basename(file_path)}`: "
                "`ncurses.h` is unavailable on Windows MinGW/GCC. Use portable standard C (`<stdio.h>`, `<stdlib.h>`, `<string.h>`) with ANSI terminal styling and interactive `printf`/`scanf` menus instead."
            )

    if original_content and not destructive:
        orig_is_stub = bool(
            _has_omission_placeholder(original_content)
            or _find_stub_functions(original_content, file_path)
            or (ext == ".c" and _CPP_ONLY_IN_C_RE.search(original_content))
            or (
                ext in (".c", ".cpp", ".cc", ".h")
                and os.name == "nt"
                and re.search(r"#\s*include\s*[<\"](?:n?curses\.h)[>\"]", original_content)
            )
        )
        if not orig_is_stub:
            orig_verif = _default_syntax_verify_hook(file_path, original_content, workspace)
            orig_has_syntax_err = bool(
                orig_verif and ("error" in orig_verif.lower() or "issue" in orig_verif.lower())
            )
            new_is_clean = False
            if orig_has_syntax_err:
                new_verif = _default_syntax_verify_hook(file_path, new_content, workspace)
                new_is_clean = not bool(
                    new_verif and ("error" in new_verif.lower() or "issue" in new_verif.lower())
                )

            if not (orig_has_syntax_err and new_is_clean):
                orig_code_lines = _count_non_comment_code_lines(original_content)
                new_code_lines = _count_non_comment_code_lines(new_content)

                # Collect symbols across new_content AND any sibling files in workspace (allows clean modular refactoring)
                surviving_text = new_content + "\n" + "\n".join(
                    buf for k, buf in workspace.buffers.items() if k != _norm_key(file_path)
                )
                orig_syms = _extract_code_symbols_detail(original_content)
                dropped_syms = [
                    s for s in orig_syms
                    if not re.search(rf"\b{re.escape(s)}\b", surviving_text)
                ]

                if orig_code_lines >= 6 and dropped_syms:
                    return (
                        f"INTEGRITY HOOK REJECTED DESTRUCTIVE OVERWRITE of `{os.path.basename(file_path)}`: "
                        f"your edit removed existing working definitions (`{', '.join(dropped_syms[:8])}`). "
                        "When upgrading/modifying an existing file, preserve ALL existing structs, data structures, and working functions, and integrate new features cleanly with them."
                    )

                if orig_code_lines >= 10 and new_code_lines < int(orig_code_lines * 0.55) and len(workspace.touched_keys) <= 1:
                    return (
                        f"INTEGRITY HOOK REJECTED TRUNCATION of `{os.path.basename(file_path)}`: "
                        f"non-comment code dropped from {orig_code_lines} lines to {new_code_lines} lines. "
                        "Keep all existing working logic intact unless splitting into new modular files."
                    )

    return None


def _build_grounded_summary(
    files_changed: List[Dict[str, Any]],
    verification_notes: List[str],
    model_prose: str,
    staged_for_review: bool = False,
) -> str:
    """Build a concise summary explaining why, what changed, how it was fixed, and line totals."""
    if not files_changed:
        return model_prose.strip() or "Completed."

    tot_added = sum(int(fc.get("added", 0) or 0) for fc in files_changed)
    tot_removed = sum(int(fc.get("removed", 0) or 0) for fc in files_changed)
    file_noun = "file" if len(files_changed) == 1 else "files"

    lines: List[str] = []
    if model_prose and len(model_prose.strip()) >= 15 and "here is the" not in model_prose.lower()[:40]:
        lines.append(model_prose.strip())
    else:
        file_list = ", ".join(f"`{fc['name']}`" for fc in files_changed)
        if staged_for_review:
            lines.append(f"Prepared {file_list} for review (click **Accept all** below or **Accept** to apply).")
        else:
            lines.append(f"Updated {file_list} directly in your workspace.")

    lines.append("")
    lines.append("**What changed & how:**")
    for fc in files_changed:
        verb = "Created" if fc["is_new"] else "Updated"
        syms = _extract_code_symbols_summary(fc.get("new_content") or "")
        sym_part = f" implementing `{', '.join(syms[:6])}`" if syms else ""
        lines.append(f"- {verb} `{fc['name']}` (`+{fc['added']} -{fc['removed']}`){sym_part}.")

    if verification_notes:
        lines.append(f"- **Verification:** {verification_notes[-1].splitlines()[0]}")

    lines.append(f"- **Total changes:** `+{tot_added} -{tot_removed}` lines across {len(files_changed)} {file_noun}.")

    return "\n".join(lines).strip()


def _normalize_image_attachments(images: Optional[List[Dict[str, Any]]]) -> List[Dict[str, str]]:
    """Normalize incoming image attachments into clean base64/data_uri dictionaries."""
    normalized: List[Dict[str, str]] = []
    for idx, raw in enumerate(images or []):
        if not isinstance(raw, dict):
            continue
        name = str(raw.get("name") or f"image_{idx + 1}.png").strip() or f"image_{idx + 1}.png"
        mime = str(raw.get("mime_type") or raw.get("mimeType") or "image/png").strip() or "image/png"
        blob = str(raw.get("data_base64") or raw.get("dataUrl") or raw.get("url") or "").strip()
        if not blob:
            continue
        if blob.startswith("data:") and "," in blob:
            header, b64 = blob.split(",", 1)
            mime_match = re.search(r"data:([^;]+);", header)
            if mime_match:
                mime = mime_match.group(1)
            clean_b64 = b64.strip()
            data_uri = blob
        else:
            clean_b64 = blob
            data_uri = f"data:{mime};base64,{clean_b64}"
        if clean_b64:
            normalized.append({
                "name": name,
                "mime_type": mime,
                "clean_base64": clean_b64,
                "data_uri": data_uri,
            })
    return normalized


def _format_tool_label(tool_name: str, args: Dict[str, Any]) -> Tuple[str, str]:
    """Produce concise UI-friendly present-continuous `(action_verb, target_display)` for tool rows."""
    target = str(args.get("file_path") or args.get("dir_path") or args.get("path") or args.get("pattern") or args.get("command") or "").strip()
    if ("/" in target or "\\" in target) and tool_name != "run_command":
        cleaned_t = target.replace("\\", "/").strip("/")
        short_target = cleaned_t.split("/")[-1] if cleaned_t else target
    else:
        short_target = target
    mapping = {
        "inspect_workspace": "Checking",
        "vision": "Inspecting",
        "read_file": "Reading",
        "write_file": "Writing",
        "edit_file": "Editing",
        "patch_lines": "Patching",
        "list_dir": "Listing",
        "grep_files": "Searching",
        "create_dir": "Creating folder",
        "run_command": "Running",
        "todo_write": "Planning",
        "verify": "Checking syntax",
    }
    if tool_name.startswith("mcp__"):
        parts = tool_name.split("__", 2)
        if len(parts) == 3:
            return "Calling MCP", f"{parts[1]}/{parts[2]}"
        return "Calling MCP", tool_name
    return mapping.get(tool_name, tool_name), short_target or "workspace"


_KNOWN_EXTENSIONLESS_FILES = frozenset({
    "makefile", "dockerfile", "license", "readme", "procfile", "rakefile", "gemfile", "vagrantfile",
})


def _target_exists_in_workspace(target_path: Optional[str], workspace: "WorkspaceOverlay") -> bool:
    if not target_path:
        return bool(workspace.active_file)
    buf, _, _ = workspace.read_file(target_path)
    return buf is not None


def _format_rejection_failure_message(
    target_name: str,
    existed_before: bool,
    errors: List[str],
    model_name: str = "",
) -> str:
    """Format an honest error explanation distinguishing existing-file protection from failed new-file generation."""
    uniq = list(dict.fromkeys(errors))[:3]
    details = ("\n\n" + "\n".join(f"- {r}" for r in uniq)) if uniq else ""
    if existed_before:
        return (
            "Kept your existing code untouched because the generated edit removed working definitions or left incomplete placeholders."
            f"{details}"
            "\n\nTip: Switch to another working model in the dropdown or configure an API model for complex multi-function refactoring."
        )
    model_part = f" (`{model_name}` returned incomplete stubs/placeholders instead of runnable code)" if model_name else ""
    return (
        f"Did not create `{target_name}` because no complete working implementation was generated{model_part}."
        f"{details}"
        "\n\nTip: Click **Use Auto** above or switch to a working coding model and click **Redo**."
    )


def _format_syntax_stop_message(
    target_name: str,
    check_count: int,
    model_name: str,
    staged_for_review: bool,
    verification_notes: List[str],
    fallback_errors: Optional[List[str]] = None,
) -> str:
    """Format a clear final summary when auto-repair halts after repeated syntax failures."""
    draft_note = (
        "(the draft remains open in the editor so you can inspect or reject it)."
        if staged_for_review
        else "(preserved your existing file without saving syntax errors)."
    )
    raw_issue = (verification_notes[-1] if verification_notes else "").strip()
    if not raw_issue and fallback_errors:
        raw_issue = "\n".join(fallback_errors[:2]).strip()
    issue_block = ""
    if raw_issue:
        safe_issue = raw_issue[:550].replace("```", "'''").strip()
        issue_block = f"\n\n**Latest issue:**\n```output\n{safe_issue}\n```"
    return (
        f"Stopped syntax auto-repair for `{target_name}` after {max(1, check_count)} failed syntax checks on `{model_name}` "
        f"{draft_note}"
        f"{issue_block}\n\n"
        "Tip: Click **Use Auto** above or switch to another working coding model and click **Redo**."
    )


def _clamp_hallucinated_path_to_workspace(
    raw_path: str,
    workspace: "WorkspaceOverlay",
    fallback_hint: Optional[str] = None,
) -> str:
    """Keep compact-model invented/hallucinated paths inside workspace_root without weakening real external-file guards."""
    cleaned = (raw_path or "").strip()
    if not cleaned or _is_virtual_path(cleaned):
        return cleaned
    if not workspace.workspace_root:
        return cleaned

    abs_root = os.path.abspath(workspace.workspace_root)
    resolved = workspace.resolve_path(cleaned)
    abs_res = os.path.abspath(resolved)
    try:
        in_ws = os.path.commonpath([abs_root, abs_res]) == abs_root
    except ValueError:
        in_ws = False

    if not in_ws:
        # Leave existing real files on disk untouched so _default_safety_pre_tool_hook still blocks unauthorized external edits
        if os.path.exists(abs_res) or _norm_key(abs_res) in workspace.initial_open_keys:
            return cleaned
        base = os.path.basename(abs_res)
        if not base or ("." not in base and base.lower() not in _KNOWN_EXTENSIONLESS_FILES):
            return fallback_hint or base or cleaned
        return base

    # Clamp single mangled extensionless tokens (e.g. "TestinLibraryManagement") to inferred target (e.g. "library.js")
    if (
        "/" not in cleaned
        and "\\" not in cleaned
        and "." not in cleaned
        and cleaned.lower() not in _KNOWN_EXTENSIONLESS_FILES
        and fallback_hint
    ):
        return fallback_hint
    return cleaned


class ClaudeCodeHookEngine:
    """Model-agnostic Claude Code coding harness with streaming hooks and virtual+disk workspace support."""

    def __init__(
        self,
        config: Optional[Dict[str, Any]] = None,
        hooks: Optional[HookRegistry] = None,
    ):
        self.config = config or {}
        self.hooks = hooks or HookRegistry.with_defaults()

    def _build_static_system_prompt(
        self,
        model_meta: Dict[str, Any],
        *,
        mcp_docs: Optional[str] = None,
        auto_learn_knowledge: bool = False,
    ) -> str:
        """Build 100% static session system prompt (no files, buffers, tabs, diagnostics, or volatile context)."""
        if model_meta.get("supports_native_tools"):
            tool_doc = (
                "Available tools: `read_file`, `write_file`, `edit_file`, `patch_lines`, `list_dir`, "
                "`grep_files`, `create_dir`, `run_command`, `todo_write`.\n"
                "- For multi-step tasks, call `todo_write` early with 2-5 short, specific task items tailored to the user's exact request (never generic templates), mark the current item `in_progress`, and update statuses to `completed` as each step finishes.\n"
                "- Prefer `edit_file` or `patch_lines` (1-based line range) for targeted changes to existing files, or `write_file` ONLY with COMPLETE file contents.\n"
                "- Use `create_dir` / `write_file` with nested paths (e.g. `ui/styles.css`, `src/helpers.c`) whenever creating clean modular files/folders.\n"
                "- When asked to run, compile, or test code, ALWAYS invoke `run_command` with the exact shell command.\n"
                "- NEVER paste full code in chat instead of calling a tool."
            )
        elif model_meta.get("is_small_local"):
            tool_doc = (
                "To create a new file or replace the whole file, emit ONE `<file path=\"TARGET_PATH\">` block containing the ENTIRE runnable program followed by `</file>`.\n"
                "- To fix specific lines in an existing file WITHOUT risking breaking working lines, prefer:\n"
                "  `<patch path=\"TARGET_PATH\" lines=\"START-END\">...fixed lines...</patch>` OR `<edit path=\"TARGET_PATH\"><old>...exact lines...</old><new>...fixed lines...</new></edit>`.\n"
                "- Do NOT call `create_dir` or `list_dir` — parent directories are created automatically when writing the file.\n"
                "- To execute/compile/run code in the terminal, emit: `<tool_call>{\"name\": \"run_command\", \"arguments\": {\"command\": \"node index.js\"}}</tool_call>`.\n"
                "IMPORTANT: Implement every function, route, and UI in full. NEVER skip code with ellipsis or placeholder comments like `// rest of implementation`."
            )
        else:
            tool_doc = (
                "To create or modify files, emit `<file path=\"TARGET_PATH\">...</file>`, surgical `<patch path=\"TARGET_PATH\" lines=\"START-END\">...</patch>`, `<edit path=\"TARGET_PATH\">...</edit>`, OR `<tool_call>` JSON blocks.\n"
                "Available tool_call names: read_file, write_file, edit_file, patch_lines, list_dir, grep_files, create_dir, run_command.\n"
                "- To execute/compile/run code in the terminal, emit: `<tool_call>{\"name\": \"run_command\", \"arguments\": {\"command\": \"node index.js\"}}</tool_call>`.\n"
                "- To organize code cleanly across modules/folders, emit multiple `<file path=\"folder/name.ext\">` blocks.\n"
                "- When modifying an existing file, prefer `edit_file` / `patch_lines` / `<patch>` OR output the COMPLETE updated file (ALL existing definitions preserved).\n"
                "IMPORTANT: NEVER omit code with ellipsis, NEVER write comment-only stub functions, and NEVER paste code in plain markdown instead of `<file>` / `<patch>` / `<edit>`."
            )

        os_hint = (
            "Language & OS Rules:\n"
            "- For `.c` files use pure standard C (`<stdio.h>`, `<stdlib.h>`, `<string.h>`), NEVER C++ (`<iostream>`, `<vector>`, `class`, `std::`).\n"
            "- For `.js` files in Node.js without `\"type\": \"module\"` in `package.json`, ALWAYS use CommonJS (`const http = require('http');`, `module.exports = ...`) — NEVER ESM `import ... from`.\n"
            "- For Node.js/JS scripts in workspaces without installed `node_modules`, use ONLY built-in Node.js modules (`http`, `fs`, `path`, `url`, `crypto`) with complete inline HTML/CSS/JS inside `res.end(...)` — NEVER `require('express')`, `body-parser`, or `ejs`, and NEVER treat package names as local files.\n"
            + (
                "- Target OS is Windows: do NOT use unavailable `<ncurses.h>` unless already in the project; use standard stdio/ANSI styling.\n"
                if os.name == "nt"
                else ""
            )
        )

        mcp_section = f"\n{mcp_docs.strip()}\n\n" if (mcp_docs and mcp_docs.strip()) else ""
        knowledge_note = (
            "\nOptional Workspace Knowledge Learning:\n"
            "If during this task you verify an important, non-obvious architectural convention, build command, or codebase pitfall "
            "worth remembering for future turns, you may append up to 2 concise `<knowledge topic=\"Short Title\" category=\"architecture|conventions|pitfalls|commands|general\">Fact here.</knowledge>` tags at the end of your reply.\n"
            if auto_learn_knowledge
            else ""
        )

        return (
            "You are Shilpi, an autonomous Claude-Code-grade software engineering agent.\n"
            "Live workspace files, open tabs, active editor contents, syntax diagnostics, and turn rules are provided inside `<turn_context>` at the end of each user turn.\n\n"
            f"{os_hint}\n"
            f"{mcp_section}"
            f"{tool_doc}\n\n"
            f"{knowledge_note}"
            "Strict Engineering Rules:\n"
            "1. UNDERSTAND INTENT: Read existing project files first. Preserve ALL existing working data structures, logic, and functions unless explicitly told to delete them.\n"
            "2. NO STUBS / NO TRUNCATION: Every function MUST be fully implemented with real runnable statements and compile/parse cleanly. Never leave `...`, `// existing code`, or placeholder comments.\n"
            "3. CLEAN ARCHITECTURE: If the task calls for new components/modules/headers/styles, create cleanly named folders and files (`write_file` / `<file path=\"...\">`) and wire imports/includes properly.\n"
            "4. RUN & VERIFY: When asked to run or test code, execute via `run_command` in the terminal. Do not claim edits succeeded unless the file write & syntax checks passed. End with a crisp completion summary explaining WHY the issue occurred (when solving errors), HOW you fixed or implemented it, WHAT changed/ran, and verification results."
        )

    def _build_turn_volatile_context(
        self,
        workspace: WorkspaceOverlay,
        model_meta: Dict[str, Any],
        is_run: bool = False,
        target_hint: Optional[str] = None,
        is_new_file: bool = False,
        context_instructions: Optional[str] = None,
    ) -> Any:
        """Assemble volatile per-turn files, tabs, active buffers, and diagnostics for tail placement."""
        from agent.core.llm.prompt_builder import VolatileContext

        open_list = [workspace.display_paths[k] for k in workspace.buffers]
        files_preview = ", ".join(workspace.list_dir()[:35]) or "(empty workspace)"
        active_info = workspace.active_file or "(none)"

        prompt_target = target_hint
        if prompt_target and model_meta.get("is_small_local") and workspace.workspace_root and os.path.isabs(prompt_target):
            try:
                rel_t = os.path.relpath(prompt_target, workspace.workspace_root).replace("\\", "/")
                if not rel_t.startswith(".."):
                    prompt_target = rel_t
            except ValueError:
                pass

        active_snippet = ""
        preserve_note = ""
        if is_new_file and prompt_target:
            preserve_note = (
                f"NEW FILE MODE: Create a standalone, complete implementation in `{prompt_target}`. "
                "Do NOT overwrite other open tabs unless explicitly requested.\n"
            )
        elif workspace.active_file:
            content, _, _ = workspace.read_file(workspace.active_file)
            if content is not None and content.strip():
                numbered = _format_numbered_code(content)
                preview = numbered if len(numbered) <= 6500 else numbered[:6500] + "\n...[truncated]"
                active_snippet = f"Active file (`{workspace.active_file}`, line-numbered):\n```\n{preview}\n```"
                ext = Path(workspace.active_file.replace("\\", "/")).suffix.lower()
                is_stub_baseline = bool(
                    _has_omission_placeholder(content)
                    or _find_stub_functions(content, workspace.active_file)
                    or (ext == ".c" and _CPP_ONLY_IN_C_RE.search(content))
                    or (ext in (".c", ".cpp", ".cc", ".h") and os.name == "nt" and re.search(r"#\s*include\s*[<\"](?:n?curses\.h)[>\"]", content))
                )
                active_verif = _default_syntax_verify_hook(workspace.active_file, content, workspace)
                active_has_syntax_err = bool(
                    active_verif and ("error" in active_verif.lower() or "issue" in active_verif.lower())
                )
                if is_stub_baseline:
                    preserve_note = (
                        f"ACTIVE FILE STATUS FOR `{workspace.active_file}`: Currently contains incomplete stubs/placeholders (`...`, `// Code to ...`), `<ncurses.h>`, or C++ headers inside a `.c` file. "
                        "Do NOT imitate or repeat those errors — replace the entire file with complete, compiling pure code.\n"
                    )
                else:
                    existing_syms = _extract_code_symbols_detail(content)
                    if existing_syms:
                        preserve_note = (
                            f"EXISTING DEFINITIONS IN `{workspace.active_file}` THAT MUST KEEP WORKING: "
                            f"{', '.join(existing_syms)}\n"
                        )
                    if active_has_syntax_err and active_verif:
                        preserve_note += (
                            f"CURRENT SYNTAX DIAGNOSTIC IN `{workspace.active_file}` (fix cleanly):\n"
                            f"{active_verif[:550]}\n"
                        )

        retrieved_files: List[Tuple[str, str]] = []
        if workspace.attached_context_keys:
            budget = 4500 if model_meta.get("is_small_local") else 14000
            used = 0
            for key in workspace.attached_context_keys:
                dp = workspace.display_paths.get(key, key)
                if dp == workspace.active_file:
                    continue
                buf = workspace.buffers.get(key, "")
                if not buf:
                    continue
                snip = buf[: max(500, budget - used)]
                retrieved_files.append((dp, snip))
                used += len(snip)
                if used >= budget:
                    break

        root_desc = workspace.workspace_root or "Virtual Scratch Workspace (supports paths like unsaved/file.c or sub/folder/file.c)"
        active_label = (
            f"{active_info} (unrelated — do NOT overwrite or edit this tab)"
            if is_new_file and prompt_target and active_info != "(none)"
            else active_info
        )

        extra_blocks: Dict[str, str] = {"Workspace Files": files_preview}
        if context_instructions and context_instructions.strip():
            extra_blocks["Project Rules & Knowledge"] = context_instructions.strip()
        if is_run:
            extra_blocks["Execution Mode"] = (
                "You HAVE full shell/terminal access via `run_command`. "
                "Never tell the user that commands were not provided — build and run the target file now."
            )

        return VolatileContext(
            cwd=root_desc,
            open_tabs=open_list,
            active_file=active_label,
            diagnostics=preserve_note.strip() or None,
            active_buffer=active_snippet or None,
            retrieved_files=retrieved_files or None,
            extra=extra_blocks,
        )

    def _build_system_prompt(
        self,
        workspace: WorkspaceOverlay,
        model_meta: Dict[str, Any],
        is_run: bool = False,
        target_hint: Optional[str] = None,
        is_new_file: bool = False,
        context_instructions: Optional[str] = None,
        mcp_docs: Optional[str] = None,
        auto_learn_knowledge: bool = False,
    ) -> str:
        """Backwards-compatible accessor returning ONLY the static cacheable system prompt."""
        del workspace, is_run, target_hint, is_new_file, context_instructions
        return self._build_static_system_prompt(
            model_meta,
            mcp_docs=mcp_docs,
            auto_learn_knowledge=auto_learn_knowledge,
        )

    async def _execute_terminal_command(
        self,
        workspace: WorkspaceOverlay,
        cmd: str,
        emit_fn: EventCallback,
        tab_name: Optional[str] = None,
        new_tab: bool = False,
    ) -> Tuple[int, str, str]:
        """Run a shell command in the active/materialized workspace and stream its output to Terminal."""
        rc, out, exec_cwd = await asyncio.to_thread(workspace.run_shell_command, cmd, timeout=15)
        resolved_tab = (tab_name or "").strip() or ("server" if _is_server_launch_cmd(cmd) else None)
        ev_payload: Dict[str, Any] = {
            "type": "terminal_cmd",
            "command": cmd,
            "cwd": exec_cwd,
            "output": out[:8000],
            "exit_code": rc,
        }
        if resolved_tab:
            ev_payload["tab_name"] = resolved_tab[:18]
            ev_payload["create_new_tab"] = True
        elif new_tab:
            ev_payload["create_new_tab"] = True
        await emit_fn(ev_payload)
        return rc, out, exec_cwd

    async def _run_fallback_command(
        self,
        workspace: WorkspaceOverlay,
        target_hint: Optional[str],
        round_idx: int,
        emit_fn: EventCallback,
        verification_notes: List[str],
    ) -> Tuple[Optional[str], Optional[int]]:
        """Compile/run the active file directly in terminal when the LLM omits run_command."""
        default_cmd = _build_default_run_command(target_hint, workspace)
        if not default_cmd:
            return None, None
        call_id = f"auto_run_{round_idx}"
        t_cmd = time.time()
        await emit_fn({"type": "status", "phase": "reading", "text": f"Shilpi is running `{default_cmd[:48]}`..."})
        await emit_fn({
            "type": "tool_start",
            "id": call_id,
            "tool": "run_command",
            "label": "Running",
            "target": default_cmd,
        })
        rc, out, _ = await self._execute_terminal_command(workspace, default_cmd, emit_fn)
        cmd_ms = int((time.time() - t_cmd) * 1000)
        run_output = (out or "(no output)").strip()
        if len(run_output) > 2000:
            run_output = run_output[:2000] + "\n...[truncated]"
        await emit_fn({
            "type": "tool_done",
            "id": call_id,
            "tool": "run_command",
            "label": "Running",
            "target": default_cmd,
            "status": "error" if rc != 0 else "done",
            "detail": f"exit={rc}\n{run_output[:400]}".strip(),
            "duration_ms": cmd_ms,
        })
        verification_notes.append(f"Terminal command `{default_cmd}` exited with code {rc}")
        if rc == 0:
            return f"Executed `{default_cmd}` in the terminal (exit code `0`).\n\n**Output:**\n```text\n{run_output}\n```", rc
        advice = _format_run_output_advice(out, workspace)
        return f"Ran `{default_cmd}` in the terminal — exited with code `{rc}`.\n\n**Terminal output / errors:**\n```text\n{run_output}\n```{advice}", rc

    async def _extract_vision_context(
        self,
        norm_images: List[Dict[str, str]],
        instruction: str,
        emit_fn: EventCallback,
    ) -> Optional[str]:
        """Analyze attached images using an available vision model when the active coding model is text-only."""
        if not norm_images:
            return None
        targets = ", ".join(img["name"] for img in norm_images[:3])
        call_id = f"vision_{int(time.time() * 1000)}"
        t_vis = time.time()
        await emit_fn({"type": "status", "phase": "reading", "text": f"Shilpi is inspecting {targets}..."})
        await emit_fn({"type": "tool_start", "id": call_id, "tool": "vision", "label": "Inspecting", "target": targets})

        candidates: List[str] = []
        try:
            models = await discover_coding_models(self.config)
            prefs = ("qwen3-vl", "kimi-k2.5", "claude-sonnet-4", "gpt-4o", "gemini-2.5-pro", "llava")
            for p in prefs:
                for m in models:
                    if p in m["id"].lower() and m.get("vision") and m["id"] not in candidates:
                        candidates.append(m["id"])
            for m in models:
                if m.get("vision") and m["id"] not in candidates:
                    candidates.append(m["id"])
        except Exception:
            candidates = []

        if not candidates:
            await emit_fn({
                "type": "tool_done",
                "id": call_id,
                "tool": "vision",
                "label": "Inspecting",
                "target": targets,
                "status": "done",
                "detail": "Passed image filenames (no vision model available for pixel inspection)",
                "duration_ms": int((time.time() - t_vis) * 1000),
            })
            return f"User attached {len(norm_images)} image(s): {targets} (text-only model active; pixel vision helper unavailable)."

        last_err: Optional[Exception] = None
        for vision_model_id in candidates[:3]:
            try:
                vis_llm, _, _ = resolve_coding_llm(self.config, model_name=vision_model_id, tools=[], temperature=0.1)
                parts: List[Dict[str, Any]] = [{
                    "type": "text",
                    "text": (
                        "Examine the attached image(s) for a software engineer. Transcribe EVERY compiler error, "
                        "missing header, line number, filename, command output, stack trace, or UI layout issue verbatim.\n"
                        f"User request context: {instruction[:500]}"
                    ),
                }]
                for img in norm_images[:4]:
                    parts.append({"type": "image_url", "image_url": {"url": img["data_uri"]}})
                resp = await vis_llm.ainvoke([HumanMessage(content=parts)])
                vis_text = (resp.content if isinstance(resp.content, str) else str(resp.content or "")).strip()
                if vis_text:
                    await emit_fn({
                        "type": "tool_done",
                        "id": call_id,
                        "tool": "vision",
                        "label": "Inspecting",
                        "target": targets,
                        "status": "done",
                        "detail": f"Analyzed via {vision_model_id}: {vis_text[:240]}",
                        "duration_ms": int((time.time() - t_vis) * 1000),
                    })
                    return f"[Visual analysis via `{vision_model_id}` of {targets}]\n{vis_text[:3000]}"
            except Exception as exc:
                last_err = exc
                continue

        await emit_fn({
            "type": "tool_done",
            "id": call_id,
            "tool": "vision",
            "label": "Inspecting",
            "target": targets,
            "status": "error",
            "detail": f"Vision inspection failed: {last_err}",
            "duration_ms": int((time.time() - t_vis) * 1000),
        })
        return f"User attached image(s) ({targets}), but vision inspection encountered an error: {last_err}."

    async def run(
        self,
        *,
        instruction: str,
        model_name: Optional[str] = None,
        workspace_root: Optional[str] = None,
        active_file: Optional[str] = None,
        open_files: Optional[List[Dict[str, Any]]] = None,
        images: Optional[List[Dict[str, Any]]] = None,
        context_files: Optional[List[Dict[str, Any]]] = None,
        history: Optional[List[Dict[str, str]]] = None,
        ask_before_editing: bool = False,
        auto_approve_commands: bool = False,
        context_instructions: Optional[str] = None,
        mcp_servers: Optional[List[Dict[str, Any]]] = None,
        auto_learn_knowledge: bool = False,
        security_policy: Optional[Dict[str, Any]] = None,
        hooks: Optional[List[Dict[str, Any]]] = None,
        provider_override: Optional[str] = None,
        api_key_override: Optional[str] = None,
        base_url_override: Optional[str] = None,
        emit: Optional[EventCallback] = None,
        is_cancelled: Optional[Callable[[], bool]] = None,
    ) -> Dict[str, Any]:
        mcp_mgr: Optional[McpToolManager] = McpToolManager() if mcp_servers else None
        try:
            if mcp_mgr is not None and mcp_servers:
                await mcp_mgr.connect_servers(mcp_servers, cwd=workspace_root)
            return await self._run_inner(
                instruction=instruction,
                model_name=model_name,
                workspace_root=workspace_root,
                active_file=active_file,
                open_files=open_files,
                images=images,
                context_files=context_files,
                history=history,
                ask_before_editing=ask_before_editing,
                auto_approve_commands=auto_approve_commands,
                context_instructions=context_instructions,
                mcp_mgr=mcp_mgr,
                auto_learn_knowledge=auto_learn_knowledge,
                security_policy=security_policy,
                hooks=hooks,
                provider_override=provider_override,
                api_key_override=api_key_override,
                base_url_override=base_url_override,
                emit=emit,
                is_cancelled=is_cancelled,
            )
        finally:
            if mcp_mgr is not None:
                await mcp_mgr.close()

    async def _run_inner(
        self,
        *,
        instruction: str,
        model_name: Optional[str] = None,
        workspace_root: Optional[str] = None,
        active_file: Optional[str] = None,
        open_files: Optional[List[Dict[str, Any]]] = None,
        images: Optional[List[Dict[str, Any]]] = None,
        context_files: Optional[List[Dict[str, Any]]] = None,
        history: Optional[List[Dict[str, str]]] = None,
        ask_before_editing: bool = False,
        auto_approve_commands: bool = False,
        context_instructions: Optional[str] = None,
        mcp_mgr: Optional[McpToolManager] = None,
        auto_learn_knowledge: bool = False,
        security_policy: Optional[Dict[str, Any]] = None,
        hooks: Optional[List[Dict[str, Any]]] = None,
        provider_override: Optional[str] = None,
        api_key_override: Optional[str] = None,
        base_url_override: Optional[str] = None,
        emit: Optional[EventCallback] = None,
        is_cancelled: Optional[Callable[[], bool]] = None,
    ) -> Dict[str, Any]:
        """Execute a complete Antigravity/Claude-Code coding session and emit structured timeline events."""
        started_at = time.time()
        allow_terminal_always = bool(auto_approve_commands)

        async def _emit(ev: Dict[str, Any]) -> None:
            if emit:
                await emit(ev)

        async def _ask_command_permission(cmd_str: str, reason_text: str = "") -> str:
            """Pause and ask the user via chat UI permission bar (`allow` / `always` / `reject`)."""
            if allow_terminal_always or emit is None:
                return "allow"
            approval_id = f"cmd_{uuid.uuid4().hex[:10]}"
            wait_ev = asyncio.Event()
            _PENDING_COMMAND_APPROVALS[approval_id] = {"event": wait_ev, "decision": "reject"}
            await _emit({
                "type": "status",
                "phase": "thinking",
                "text": "Waiting for terminal command permission...",
            })
            await _emit({
                "type": "command_approval",
                "approval_id": approval_id,
                "command": cmd_str,
                "cwd": workspace.workspace_root or "(scratch workspace)",
                "reason": reason_text or "Shilpi wants to run this command in the workspace terminal.",
                "is_scratch": workspace.workspace_root is None,
            })
            deadline = time.time() + 600.0
            try:
                while not wait_ev.is_set():
                    if is_cancelled and is_cancelled():
                        raise asyncio.CancelledError("Stopped by user")
                    if time.time() > deadline:
                        return "reject"
                    try:
                        await asyncio.wait_for(wait_ev.wait(), timeout=0.25)
                    except asyncio.TimeoutError:
                        continue
                return str(_PENDING_COMMAND_APPROVALS[approval_id].get("decision") or "reject")
            finally:
                _PENDING_COMMAND_APPROVALS.pop(approval_id, None)

        sec_policy = security_policy or {}
        inj_guard_enabled = bool(sec_policy.get("promptInjectionGuard", True))
        ws_only_fs = bool(sec_policy.get("workspaceOnlyFs", True))
        try:
            from agent.coding.lifecycle_hooks import load_lifecycle_hooks, run_pre_tool_hooks, fire_lifecycle_hooks
            lifecycle_rules = load_lifecycle_hooks(workspace_root, hooks)
        except Exception:
            lifecycle_rules = []
            run_pre_tool_hooks = None  # type: ignore
            fire_lifecycle_hooks = None  # type: ignore
        workspace = WorkspaceOverlay(
            workspace_root=workspace_root,
            active_file=active_file,
            open_files=open_files,
            write_to_disk=not ask_before_editing,
            network_off=bool(sec_policy.get("sandboxNetworkOff", False)),
        )
        for cf in context_files or []:
            if isinstance(cf, dict):
                workspace.attach_context_file(str(cf.get("path") or cf.get("name") or ""), str(cf.get("content") or ""))

        norm_images = _normalize_image_attachments(images)
        is_new_file = is_new_file_request(instruction, workspace)
        is_edit = is_code_edit_request(instruction, has_images=bool(norm_images))
        is_run = is_code_run_request(instruction)
        target_hint = infer_target_file_from_prompt(instruction, workspace)
        target_exists = bool(target_hint and workspace.read_working_file(target_hint)[0] is not None)
        is_creating_separate = bool(
            target_hint
            and workspace.active_file
            and _norm_key(target_hint) != _norm_key(workspace.active_file)
            and is_new_file
        )
        is_create_mode = bool(
            is_edit
            and target_hint
            and not target_exists
            and (is_creating_separate or not workspace.active_file)
        )

        resolved_model_arg = model_name
        eff_provider_override = provider_override
        if (not resolved_model_arg or resolved_model_arg.strip().lower() == "auto") and not eff_provider_override:
            coding_role = ((self.config or {}).get("llm", {}).get("roles") or {}).get("coding") or {}
            role_pid = str(coding_role.get("providerId") or "").strip()
            role_mod = str(coding_role.get("model") or "").strip()
            if role_pid and role_pid.lower() not in ("auto", "inherit") and role_mod and role_mod.lower() != "auto":
                eff_provider_override = role_pid
                resolved_model_arg = role_mod
            elif role_pid.lower() == "inherit":
                gen_role = ((self.config or {}).get("llm", {}).get("roles") or {}).get("general") or {}
                eff_provider_override = str(gen_role.get("providerId") or "").strip() or None
                resolved_model_arg = str(gen_role.get("model") or "").strip() or None
            else:
                try:
                    auto_pick = await pick_best_auto_coding_model(self.config, has_images=bool(norm_images))
                    if auto_pick:
                        resolved_model_arg = auto_pick
                except Exception:
                    pass

        from agent.core.llm.cache_config import load_prompt_caching_policy
        from agent.core.llm.cache_observability import observability_scope
        from agent.core.llm.session_cache_manager import (
            SessionToolCatalog,
            get_default_session_cache_coordinator,
            should_trigger_compaction,
            summarize_tool_output_before_history,
        )

        caching_policy = load_prompt_caching_policy(self.config)
        cache_coordinator = get_default_session_cache_coordinator()
        cache_session_id = hashlib.sha256(
            f"{workspace_root or 'scratch'}::{resolved_model_arg or 'auto'}".encode("utf-8")
        ).hexdigest()[:16]
        cache_task_id = hashlib.sha256(
            f"{cache_session_id}::{instruction[:120]}::{int(time.time() * 1000)}".encode("utf-8")
        ).hexdigest()[:16]

        raw_tools_list: List[Any] = list(_NATIVE_TOOLS)
        if mcp_mgr:
            raw_tools_list.extend(mcp_mgr.get_langchain_tool_schemas())
        tool_catalog = SessionToolCatalog(
            raw_tools_list,
            provider_id=str(eff_provider_override or ""),
            policy=caching_policy,
        )
        all_tools: List[Any] = tool_catalog.tools
        mcp_docs = mcp_mgr.get_prompt_docs() if mcp_mgr else ""

        raw_llm, active_llm, model_meta = resolve_coding_llm(
            self.config,
            model_name=resolved_model_arg,
            tools=all_tools,
            temperature=0.1,
            provider_override=eff_provider_override,
            api_key_override=api_key_override,
            base_url_override=base_url_override,
            role="coding",
            session_id=cache_session_id,
        )
        cache_coordinator.model_lock.lock(
            cache_session_id,
            str(model_meta.get("provider_id") or ""),
            str(model_meta.get("model_name") or ""),
            allow_round0_override=True,
        )

        # Initial task checklist emitted immediately so UI looks alive right away
        tasks: List[Dict[str, Any]] = []
        if is_edit:
            tname = (target_hint or "target file").replace("\\", "/").split("/")[-1]
            tasks = [
                {"id": 1, "title": f"Inspect {'new file plan' if is_create_mode else tname} & workspace context", "status": "in_progress"},
                {"id": 2, "title": f"{'Create' if is_create_mode else 'Implement changes in'} {tname}", "status": "pending"},
                {"id": 3, "title": "Verify syntax & review diff", "status": "pending"},
            ]
        elif is_run:
            tname = (target_hint or "code").replace("\\", "/").split("/")[-1]
            tasks = [
                {"id": 1, "title": f"Inspect {tname} & build environment", "status": "in_progress"},
                {"id": 2, "title": f"Compile / run {tname} in terminal", "status": "pending"},
                {"id": 3, "title": "Summarize execution output", "status": "pending"},
            ]
        else:
            tasks = [
                {"id": 1, "title": "Inspect workspace context", "status": "in_progress"},
                {"id": 2, "title": "Formulate answer", "status": "pending"},
            ]

        ws_label = os.path.basename(workspace.workspace_root) if workspace.workspace_root else "workspace"
        active_exists = bool(
            active_file
            and (
                _norm_key(active_file) in workspace.buffers
                or (not _is_virtual_path(workspace.resolve_path(active_file)) and os.path.isfile(workspace.resolve_path(active_file)))
            )
        )
        if is_edit and not is_create_mode and active_exists and active_file:
            inspect_verb = "Reading"
            inspect_target = active_file.replace("\\", "/").split("/")[-1] or ws_label
        else:
            inspect_verb = "Checking"
            inspect_target = ws_label

        await _emit({"type": "status", "phase": "thinking", "text": "Thinking"})
        model_controls_todos = False
        emitted_tasks = False
        if not model_meta.get("supports_native_tools"):
            emitted_tasks = True
            await _emit({"type": "task_update", "tasks": tasks})

        t_inspect = time.time()
        inspect_id = f"inspect_{int(t_inspect * 1000)}"
        await _emit({"type": "tool_start", "id": inspect_id, "tool": "inspect_workspace", "label": inspect_verb, "target": inspect_target})
        visible_files = workspace.list_dir()
        inspect_summary = f"Indexed {len(visible_files)} file(s), {len(workspace.buffers)} open buffer(s), {len(norm_images)} image(s) using {model_meta['model_name']}"
        await _emit({
            "type": "tool_done",
            "id": inspect_id,
            "tool": "inspect_workspace",
            "label": inspect_verb,
            "target": inspect_target,
            "status": "done",
            "detail": inspect_summary,
            "duration_ms": max(1, int((time.time() - t_inspect) * 1000)),
        })

        from agent.core.llm.prompt_builder import AppendOnlyHistory, PromptBuilder

        static_sys = self._build_static_system_prompt(
            model_meta,
            mcp_docs=mcp_docs,
            auto_learn_knowledge=auto_learn_knowledge,
        )
        volatile_ctx = self._build_turn_volatile_context(
            workspace,
            model_meta,
            is_run=is_run,
            target_hint=target_hint,
            is_new_file=is_create_mode,
            context_instructions=context_instructions,
        )

        append_hist = AppendOnlyHistory()
        _BAD_HIST_MARKERS = (
            "integrity hook rejected",
            "execution and integrity",
            "kept your existing code untouched",
            "tip: switch to",
            "i'm sorry, but i can't assist",
        )
        for h in (history or [])[-6:]:
            role = (h.get("role") or "").lower()
            content = str(h.get("content") or "").strip()
            if not content:
                continue
            low_h = content.lower()
            if role in ("assistant", "turn") and any(m in low_h for m in _BAD_HIST_MARKERS):
                continue
            if role == "user":
                append_hist.append_user(content[:1200])
            elif role in ("assistant", "turn"):
                if "**what changed & how:**" in low_h:
                    content = content.split("**What changed & how:**")[0].strip() or "Completed previous step."
                append_hist.append_assistant(content[:1000])

        prompt_target = target_hint
        if prompt_target and model_meta.get("is_small_local") and workspace.workspace_root and os.path.isabs(prompt_target):
            try:
                rel_t = os.path.relpath(prompt_target, workspace.workspace_root).replace("\\", "/")
                if not rel_t.startswith(".."):
                    prompt_target = rel_t
            except ValueError:
                pass

        user_prompt = instruction.strip()
        has_nm = bool(
            workspace.workspace_root and os.path.isdir(os.path.join(workspace.workspace_root, "node_modules"))
        )
        if is_edit and prompt_target:
            action_verb = "Create new file at path" if is_creating_separate else "Target file path to modify/create"
            user_prompt += f"\n\n{action_verb}: {prompt_target}"
            if not model_meta.get("supports_native_tools"):
                js_hint = ""
                if (
                    model_meta.get("is_small_local")
                    and Path(prompt_target.replace("\\", "/")).suffix.lower() == ".js"
                    and not has_nm
                ):
                    js_hint = (
                        "\nWrite ONE complete self-contained Node.js script (around 40-80 lines) using CommonJS (`require('http')`) "
                        "with an in-memory data array, working request handlers, and complete inline HTML/JS UI inside `res.end(...)`. "
                        "ALWAYS wrap multi-line HTML strings in backticks (`` ` ``) — NEVER single quotes `'...'` or double quotes `\"...\"` — "
                        "and do NOT put backticks or `${...}` inside `'...'`."
                    )
                user_prompt += (
                    f'{js_hint}\nRespond ONLY with `<file path="{prompt_target}">` containing the FULL working source code and `</file>`, '
                    "followed by a 1-sentence summary."
                )
        if is_run:
            suggested_cmd = _build_default_run_command(target_hint, workspace)
            if suggested_cmd:
                user_prompt += f"\n\nRun this in terminal via `run_command`: {suggested_cmd}"
        ref_file = target_hint or workspace.active_file
        if ref_file and not is_create_mode:
            ref_buf, ref_disp, _ = workspace.read_working_file(ref_file)
            if ref_buf is not None and (
                (norm_images and model_meta.get("is_small_local") and not is_creating_separate)
                or not is_edit
                or not model_meta.get("supports_native_tools")
            ):
                disp_ref = (ref_disp or ref_file).replace("\\", "/")
                user_prompt += f"\n\nCurrent contents of `{disp_ref}`:\n```\n{ref_buf[:4000]}\n```"

        turn_payload: Any = user_prompt
        if norm_images and model_meta.get("supports_vision"):
            img_names = ", ".join(img["name"] for img in norm_images[:4])
            vis_id = f"vision_native_{int(time.time() * 1000)}"
            await _emit({"type": "tool_start", "id": vis_id, "tool": "vision", "label": "Inspecting", "target": img_names})
            await _emit({
                "type": "tool_done",
                "id": vis_id,
                "tool": "vision",
                "label": "Inspecting",
                "target": img_names,
                "status": "done",
                "detail": f"Attached {len(norm_images)} image(s) natively for {model_meta['model_name']}",
                "duration_ms": 1,
            })
            content_parts: List[Dict[str, Any]] = [{"type": "text", "text": user_prompt}]
            for img in norm_images[:4]:
                content_parts.append({"type": "image_url", "image_url": {"url": img["data_uri"]}})
            turn_payload = content_parts
        elif norm_images:
            vision_notes = await self._extract_vision_context(norm_images, instruction, _emit)
            if vision_notes:
                user_prompt += f"\n\n{vision_notes}"
                turn_payload = user_prompt

        initial_bundle = PromptBuilder.build(
            system=static_sys,
            tools=all_tools,
            history=append_hist,
            user_input=turn_payload,
            volatile_context=volatile_ctx,
        )
        messages: List[Any] = initial_bundle.to_langchain_messages()
        if caching_policy.enable_prewarm and hasattr(active_llm, "aprewarm"):
            try:
                await active_llm.aprewarm(messages[:1], policy=caching_policy, reason="session_start")
            except Exception:
                pass

        max_rounds = 6 if model_meta["is_small_local"] else 16
        nudged_for_tools = False
        ran_command = False
        run_attempts = 0
        failed_shell_cmds: set[str] = set()
        last_had_repair = False
        last_run_rc: Optional[int] = None
        last_run_cmd: str = ""
        last_run_output: str = ""
        consecutive_integrity_rejections = 0
        consecutive_syntax_errors = 0
        consecutive_identical_syntax_errors = 0
        consecutive_non_edit_rounds = 0
        pre_turn_valid: Dict[str, bool] = {}
        staged_draft_info: Dict[str, Tuple[str, str, str]] = {}
        last_failed_hashes: Dict[str, str] = {}
        last_syntax_sigs: Dict[str, Tuple[str, int]] = {}
        rejection_reasons: List[str] = []
        verification_notes: List[str] = []
        thought_fragments: List[str] = []
        final_prose = ""

        def _capture_pre_turn_validity(resolved_path: str) -> str:
            key = _norm_key(resolved_path)
            if key not in pre_turn_valid:
                orig_buf, _, _ = workspace.read_file(resolved_path)
                if orig_buf is None or not orig_buf.strip():
                    pre_turn_valid[key] = False
                else:
                    orig_note = _default_syntax_verify_hook(resolved_path, orig_buf, workspace)
                    pre_turn_valid[key] = not bool(
                        orig_note and ("error" in orig_note.lower() or "issue" in orig_note.lower())
                    )
            return key

        async def _stage_or_commit_edit(
            target_path: str,
            new_code: str,
            call_id: str,
            tname: str,
            verb: str,
            disp_target: str,
            t_started: float,
        ) -> Dict[str, Any]:
            resolved_fp = workspace.resolve_path(target_path)
            if not resolved_fp:
                err_msg = "No file path specified."
                await _emit({
                    "type": "tool_done",
                    "id": call_id,
                    "tool": tname,
                    "label": verb,
                    "target": disp_target,
                    "status": "error",
                    "detail": err_msg,
                    "duration_ms": max(1, int((time.time() - t_started) * 1000)),
                })
                return {"ok": False, "integrity_err": err_msg, "verif_err": None, "identical": False}

            key = _capture_pre_turn_validity(resolved_fp)
            committed_orig = (
                workspace.original_contents[key]
                if key in workspace.original_contents
                else workspace.read_file(resolved_fp)[0]
            )
            integrity_err = validate_edit_integrity(resolved_fp, committed_orig, new_code, instruction, workspace)
            if integrity_err:
                rejection_reasons.append(integrity_err)
                await _emit({
                    "type": "tool_done",
                    "id": call_id,
                    "tool": tname,
                    "label": verb,
                    "target": disp_target,
                    "status": "error",
                    "detail": integrity_err[:220],
                    "duration_ms": max(1, int((time.time() - t_started) * 1000)),
                })
                return {"ok": False, "integrity_err": integrity_err, "verif_err": None, "identical": False}

            vnote = await self._run_post_edit_hooks(resolved_fp, new_code, _emit, verification_notes, workspace)
            verif_failed = bool(vnote and ("error" in vnote.lower() or "issue" in vnote.lower()))
            if verif_failed:
                code_hash = hashlib.sha256(new_code.encode("utf-8")).hexdigest()[:16]
                raw_sig = (vnote or "").splitlines()[0].strip().lower()
                verif_sig = re.sub(r"\d+", "#", raw_sig)
                prev_sig, sig_repeats = last_syntax_sigs.get(key, ("", 0))
                sig_repeats = (sig_repeats + 1) if (verif_sig and verif_sig == prev_sig) else 1
                last_syntax_sigs[key] = (verif_sig, sig_repeats)
                identical = (last_failed_hashes.get(key) == code_hash) or (
                    model_meta.get("is_small_local") and sig_repeats >= 3
                )
                last_failed_hashes[key] = code_hash
                staged_fp = workspace.stage_draft(resolved_fp, new_code) or resolved_fp
                staged_draft_info[key] = (staged_fp, new_code, vnote or "Syntax verification failed.")
                await _emit({
                    "type": "tool_done",
                    "id": call_id,
                    "tool": tname,
                    "label": verb,
                    "target": disp_target,
                    "status": "error",
                    "detail": f"Syntax check failed (repairing draft):\n{(vnote or '')[:380]}",
                    "duration_ms": max(1, int((time.time() - t_started) * 1000)),
                })
                return {
                    "ok": False,
                    "integrity_err": None,
                    "verif_err": vnote or "Syntax verification failed.",
                    "identical": identical,
                    "resolved_fp": staged_fp,
                }

            rec, werr = workspace.write_file(resolved_fp, new_code)
            if werr:
                rejection_reasons.append(werr)
                await _emit({
                    "type": "tool_done",
                    "id": call_id,
                    "tool": tname,
                    "label": verb,
                    "target": disp_target,
                    "status": "error",
                    "detail": werr[:160],
                    "duration_ms": max(1, int((time.time() - t_started) * 1000)),
                })
                return {"ok": False, "integrity_err": werr, "verif_err": None, "identical": False}

            staged_draft_info.pop(key, None)
            last_failed_hashes.pop(key, None)
            detail_msg = f"{verb} {rec['file_path']} (+{rec['added']} -{rec['removed']})"
            await _emit({
                "type": "tool_done",
                "id": call_id,
                "tool": tname,
                "label": verb,
                "target": disp_target,
                "status": "done",
                "detail": detail_msg,
                "duration_ms": max(1, int((time.time() - t_started) * 1000)),
                "added": rec["added"],
                "removed": rec["removed"],
            })
            await _emit({"type": "file_change", "file": rec})
            return {"ok": True, "rec": rec, "integrity_err": None, "verif_err": None, "identical": False}

        def _build_syntax_repair_feedback(fallback_tgt: str, err_items: List[str]) -> str:
            repair_tgt = fallback_tgt
            snippet_section = ""
            patch_guide = ""
            if staged_draft_info:
                _, (s_fp, s_code, s_note) = list(staged_draft_info.items())[-1]
                repair_tgt = s_fp
                if model_meta.get("is_small_local") and workspace.workspace_root and os.path.isabs(s_fp):
                    try:
                        rel_s = os.path.relpath(s_fp, workspace.workspace_root).replace("\\", "/")
                        if not rel_s.startswith(".."):
                            repair_tgt = rel_s
                    except ValueError:
                        pass
                err_ln = _extract_error_line(s_note, s_fp)
                tot_lns = len(s_code.splitlines())
                if err_ln and tot_lns > 0:
                    if tot_lns <= 95:
                        w_s, w_e = 1, tot_lns
                    else:
                        w_s = max(1, err_ln - 10)
                        w_e = min(tot_lns, err_ln + 10)
                    numbered_win = _format_numbered_code(s_code, w_s, w_e, highlight_line=err_ln)
                    snippet_section = f"\nCurrent failing lines in `{repair_tgt}` (lines {w_s}-{w_e} of {tot_lns}):\n```\n{numbered_win}\n```\n"
                    patch_guide = (
                        f"Option A (FASTEST & SAFEST — patch only the broken lines without breaking working code):\n"
                        f'<patch path="{repair_tgt}" lines="{w_s}-{w_e}">\n...fixed lines {w_s}..{w_e}...\n</patch>\n'
                        f"Option B: Output complete fixed code in `<file path=\"{repair_tgt}\">...</file>`."
                    )
            if not patch_guide:
                patch_guide = (
                    f'Fix ALL syntax errors cleanly inside `<file path="{repair_tgt}">` and `</file>` '
                    f'or patch lines with `<patch path="{repair_tgt}" lines="START-END">...</patch>`.'
                )
            diag_block = "\n".join(err_items[:2])[:850]
            return (
                f"SYSTEM SYNTAX REPAIR — fix ALL syntax errors cleanly in `{repair_tgt}`:\n"
                f"{diag_block}\n"
                f"{snippet_section}\n"
                f"{patch_guide}\n"
                "Rules: Check EVERY `{`/`}`, `(`/`)`, `[`/`]` balance, use backticks (`` ` ``) for `${...}` templates, "
                "never write `try { ... } catch { ... } else {`, and never call `run_command(...)` inside JS."
            )

        async def _finalize_failed_drafts() -> Tuple[bool, bool]:
            any_staged_review = False
            any_preserved_clean = False
            for k, (fp, bad_code, _vnote) in list(staged_draft_info.items()):
                workspace.clear_draft(fp)
                if pre_turn_valid.get(k):
                    any_preserved_clean = True
                elif ask_before_editing:
                    rec, werr = workspace.write_file(fp, bad_code)
                    if not werr and rec:
                        await _emit({"type": "file_change", "file": rec})
                        any_staged_review = True
                else:
                    any_preserved_clean = True
            staged_draft_info.clear()
            return any_staged_review, any_preserved_clean

        # Mark step 1 done as planning/implementation begins (fallback only when model didn't provide todo_write)
        if tasks and emitted_tasks and not model_controls_todos:
            tasks[0]["status"] = "completed"
            if len(tasks) > 1:
                tasks[1]["status"] = "in_progress"
            await _emit({
                "type": "task_update",
                "tasks": tasks,
                "note": f"Completed: {tasks[0]['title']}; starting implementation.",
            })

        fast_run_done = False
        is_simple_run_req = bool(
            is_run
            and not is_edit
            and not norm_images
            and re.match(
                r"^\s*(?:please\s+)?(?:run|execute|start|launch)(?:\s+(?:the|this|my|current))?\s*(?:project|app|server|script|code|program|file|it)?[.!?]*\s*$",
                instruction or "",
                re.IGNORECASE,
            )
        )
        if is_simple_run_req:
            direct_cmd = _build_default_run_command(target_hint, workspace)
            if direct_cmd:
                allow_direct = True
                if not allow_terminal_always and _is_install_or_mutating_cmd(direct_cmd):
                    decision = await _ask_command_permission(
                        direct_cmd,
                        "Shilpi wants to run this command in the workspace terminal.",
                    )
                    if decision == "always":
                        allow_terminal_always = True
                    allow_direct = decision != "reject"

                if allow_direct:
                    if not model_controls_todos and not emitted_tasks and tasks:
                        emitted_tasks = True
                        tasks[0]["status"] = "completed"
                        if len(tasks) > 1:
                            tasks[1]["status"] = "in_progress"
                        await _emit({"type": "task_update", "tasks": tasks})
                    call_id = "fast_run_0"
                    t_cmd = time.time()
                    await _emit({"type": "status", "phase": "reading", "text": f"Shilpi is running `{direct_cmd[:48]}`..."})
                    await _emit({
                        "type": "tool_start",
                        "id": call_id,
                        "tool": "run_command",
                        "label": "Running",
                        "target": direct_cmd,
                    })
                    rc, out, _ = await self._execute_terminal_command(workspace, direct_cmd, _emit)
                    ran_command = True
                    run_attempts += 1
                    last_run_cmd = direct_cmd
                    last_run_rc = rc
                    last_run_output = out or ""
                    clean_fast_out = (out or "(no output)").strip()
                    if len(clean_fast_out) > 2000:
                        clean_fast_out = clean_fast_out[:2000] + "\n...[truncated]"
                    verification_notes.append(f"Terminal command `{direct_cmd}` exited with code {rc}")
                    await _emit({
                        "type": "tool_done",
                        "id": call_id,
                        "tool": "run_command",
                        "label": "Running",
                        "target": direct_cmd,
                        "status": "error" if rc != 0 else "done",
                        "detail": f"exit={rc}\n{clean_fast_out[:400]}".strip(),
                        "duration_ms": max(1, int((time.time() - t_cmd) * 1000)),
                    })
                    if rc == 0:
                        final_prose = (
                            f"Executed `{direct_cmd}` in the terminal (exit code `0`).\n\n"
                            f"**Output:**\n```text\n{clean_fast_out}\n```"
                        )
                        fast_run_done = True
                    else:
                        failed_shell_cmds.add(_cmd_sig(direct_cmd))
                        if model_meta["is_small_local"] or rc == 124 or not raw_llm:
                            advice = _format_run_output_advice(out or "", workspace)
                            final_prose = (
                                f"Ran `{direct_cmd}` in the terminal — exited with code `{rc}`.\n\n"
                                f"**Terminal output / errors:**\n```text\n{clean_fast_out}\n```{advice}"
                            )
                            fast_run_done = True
                        else:
                            messages.append(
                                HumanMessage(
                                    content=(
                                        f"SYSTEM HOOK: Direct execution of `{direct_cmd}` failed (exit={rc}).\n"
                                        f"Terminal output:\n{clean_fast_out}\n\n"
                                        "Diagnose the real error concisely in 2-4 sentences (do NOT edit files unless asked, and do NOT emit `run_command:` prefixes)."
                                    )
                                )
                            )

        effective_max_rounds = 1 if is_simple_run_req else (3 if (is_run and not is_edit) else max_rounds)
        for round_idx in ([] if fast_run_done else range(effective_max_rounds)):
            if is_cancelled and is_cancelled():
                raise asyncio.CancelledError("Stopped by user")

            curr_target = (target_hint or active_file or (os.path.basename(workspace.workspace_root) if workspace.workspace_root else "code")).replace("\\", "/").split("/")[-1] or "code"
            if last_had_repair:
                gen_verb, gen_target, status_txt = "Fixing", curr_target, f"Shilpi is fixing issues in {curr_target}..."
            elif is_create_mode:
                gen_verb, gen_target, status_txt = "Creating", curr_target, f"Shilpi is writing {curr_target}..."
            elif is_edit:
                gen_verb, gen_target, status_txt = "Updating", curr_target, f"Shilpi is updating {curr_target}..."
            elif is_run:
                gen_verb, gen_target, status_txt = "Preparing", f"command for {curr_target}", f"Shilpi is preparing command for {curr_target}..."
            else:
                gen_verb, gen_target, status_txt = "Thinking", "response", "Shilpi is formulating answer..."

            last_had_repair = False
            gen_id = f"gen_{round_idx}_{int(time.time() * 1000)}"
            await _emit({"type": "status", "phase": "editing" if is_edit else "thinking", "text": status_txt})
            await _emit({"type": "tool_start", "id": gen_id, "tool": "generate", "label": gen_verb, "target": gen_target})

            t_round = time.time()
            # Rare deliberate token-threshold compaction (preserve static SystemMessage + append-only summary message)
            should_cmp, cmp_tokens, _ = should_trigger_compaction(
                messages,
                is_small_local=bool(model_meta.get("is_small_local")),
                policy=caching_policy,
            )
            if round_idx > 0 and should_cmp and len(messages) > 6:
                from agent.core.session_compaction import CompactionConfig, SessionCompactor

                sys_head = [m for m in messages if isinstance(m, SystemMessage)]
                conv_tail = [
                    {"role": ("assistant" if isinstance(m, AIMessage) else "user"), "content": str(getattr(m, "content", "") or "")}
                    for m in messages
                    if not isinstance(m, SystemMessage)
                ]
                cmp_res = SessionCompactor().compact(
                    conv_tail,
                    CompactionConfig(preserve_recent_messages=4, max_estimated_tokens=cmp_tokens - 1),
                )
                if cmp_res.tokens_saved > 0 and cmp_res.compacted_messages:
                    rebuilt_tail: List[Any] = []
                    for cm in cmp_res.compacted_messages:
                        rebuilt_tail.append(
                            AIMessage(content=str(cm.get("content") or ""))
                            if cm.get("role") == "assistant"
                            else HumanMessage(content=str(cm.get("content") or ""))
                        )
                    messages = [*sys_head, *rebuilt_tail]
                    if caching_policy.rewarm_after_compaction and hasattr(active_llm, "aprewarm"):
                        try:
                            await active_llm.aprewarm(messages[:2], policy=caching_policy, reason="post_compaction")
                        except Exception:
                            pass

            cache_coordinator.record_turn_start(
                cache_session_id,
                provider_id=str(model_meta.get("provider_id") or ""),
                model_name=str(model_meta.get("model_name") or ""),
                prefix_hash=initial_bundle.segment_hashes.get("system", ""),
                prefix_tokens=cmp_tokens,
                policy=caching_policy,
            )
            try:
                with observability_scope(session_id=cache_session_id, task_id=cache_task_id):
                    response = await active_llm.ainvoke(messages)
                cache_coordinator.record_turn_complete(cache_session_id)
                cache_coordinator.model_lock.mark_turn_committed(cache_session_id)
            except Exception as exc:
                msg_low = str(exc).lower()
                if active_llm is not raw_llm and ("does not support tools" in msg_low or "tool" in msg_low or "400" in msg_low):
                    logger.warning(f"Native tool calling unsupported by {model_meta['model_name']} ({exc}); falling back to prompt protocol.")
                    active_llm = raw_llm
                    model_meta["supports_native_tools"] = False
                    # Phase 1 rule: mid-session instruction changes append as a new trailing message, never editing SystemMessage
                    messages.append(
                        HumanMessage(
                            content=(
                                "[MID-SESSION PROTOCOL UPDATE]\n"
                                "Native JSON tool binding is disabled for this session. "
                                "Emit edits/runs using `<file path=\"TARGET\">...</file>`, `<patch path=\"TARGET\" lines=\"START-END\">...</patch>`, "
                                "or `<tool_call>{\"name\":\"run_command\",\"arguments\":{\"command\":\"...\"}}</tool_call>`."
                            )
                        )
                    )
                    response = await active_llm.ainvoke(messages)
                elif (
                    round_idx == 0
                    and not workspace.touched_keys
                    and (not model_name or model_name.strip().lower() == "auto")
                    and any(
                        tok in msg_low
                        for tok in (
                            "410",
                            "retired",
                            "402",
                            "payment",
                            "credits",
                            "403",
                            "permission_denied",
                            "free tier",
                            "billing",
                            "429",
                            "quota",
                            "rate limit",
                            "resource_exhausted",
                            "404",
                            "not found",
                            "more system memory",
                            "insufficient memory",
                            "out of memory",
                        )
                    )
                ):
                    from agent.core.llm_provider import mark_coding_model_unavailable

                    excluded_auto: set[str] = set()
                    cur_exc: Exception = exc
                    switched_ok = False
                    for _attempt in range(4):
                        cur_low = str(cur_exc).lower()
                        if "410" in cur_low or "retired" in cur_low:
                            reason = "retired"
                        elif "402" in cur_low or "payment" in cur_low or "credits" in cur_low:
                            reason = "payment_required"
                        elif "403" in cur_low or "permission_denied" in cur_low or "free tier" in cur_low or "billing" in cur_low:
                            reason = "permission_denied"
                        elif "429" in cur_low or "quota" in cur_low or "rate limit" in cur_low or "resource_exhausted" in cur_low:
                            reason = "rate_limited"
                        elif "memory" in cur_low:
                            reason = "insufficient_memory"
                        else:
                            reason = "not_found"
                        failed_name = model_meta.get("model_name") or ""
                        if failed_name:
                            excluded_auto.add(failed_name.strip().lower())
                            mark_coding_model_unavailable(failed_name, reason)
                        fallback_pick = await pick_best_auto_coding_model(
                            self.config,
                            has_images=bool(norm_images),
                            exclude_models=excluded_auto,
                        )
                        if not fallback_pick or fallback_pick.strip().lower() in excluded_auto:
                            break
                        await _emit({
                            "type": "thought",
                            "text": f"`{failed_name}` is unavailable ({reason}); switching Auto to `{fallback_pick}`.",
                            "duration_ms": max(1, int((time.time() - t_round) * 1000)),
                        })
                        raw_llm, active_llm, model_meta = resolve_coding_llm(
                            self.config,
                            model_name=fallback_pick,
                            tools=all_tools,
                            temperature=0.1,
                            provider_override=provider_override,
                            api_key_override=api_key_override,
                            base_url_override=base_url_override,
                            role="coding",
                            session_id=cache_session_id,
                        )
                        cache_coordinator.model_lock.lock(
                            cache_session_id,
                            str(model_meta.get("provider_id") or ""),
                            str(model_meta.get("model_name") or ""),
                            allow_round0_override=True,
                        )
                        new_static_sys = self._build_static_system_prompt(
                            model_meta,
                            mcp_docs=mcp_docs,
                            auto_learn_knowledge=auto_learn_knowledge,
                        )
                        failover_bundle = PromptBuilder.build(
                            system=new_static_sys,
                            tools=all_tools if model_meta.get("supports_native_tools") else [],
                            history=append_hist,
                            user_input=turn_payload,
                            volatile_context=volatile_ctx,
                        )
                        messages = failover_bundle.to_langchain_messages()
                        try:
                            response = await active_llm.ainvoke(messages)
                            switched_ok = True
                            break
                        except Exception as fb_exc:
                            cur_exc = fb_exc
                    if not switched_ok:
                        await _emit({
                            "type": "tool_done",
                            "id": gen_id,
                            "tool": "generate",
                            "label": gen_verb,
                            "target": gen_target,
                            "status": "error",
                            "detail": str(cur_exc)[:200],
                            "duration_ms": max(1, int((time.time() - t_round) * 1000)),
                        })
                        raise cur_exc
                else:
                    await _emit({
                        "type": "tool_done",
                        "id": gen_id,
                        "tool": "generate",
                        "label": gen_verb,
                        "target": gen_target,
                        "status": "error",
                        "detail": str(exc)[:200],
                        "duration_ms": max(1, int((time.time() - t_round) * 1000)),
                    })
                    raise

            raw_text = response.content if isinstance(response.content, str) else str(response.content or "")
            raw_text = raw_text.strip()
            round_ms = int((time.time() - t_round) * 1000)
            await _emit({
                "type": "tool_done",
                "id": gen_id,
                "tool": "generate",
                "label": gen_verb,
                "target": gen_target,
                "status": "done",
                "duration_ms": max(1, round_ms),
            })

            tc_list = list(getattr(response, "tool_calls", None) or [])
            if not tc_list and raw_text:
                tc_list = parse_universal_tool_calls(raw_text)

            messages.append(response)

            if tc_list:
                # Capture any brief thought text outside tool calls
                pre_thought = re.sub(
                    r"<(?:file|patch|edit)\s+[^>]+>.*?</(?:file|patch|edit)>|<tool_call>.*?</tool_call>",
                    "",
                    raw_text,
                    flags=re.DOTALL | re.IGNORECASE,
                ).strip()
                if pre_thought and len(pre_thought) < 400 and "```" not in pre_thought:
                    thought_fragments.append(pre_thought)
                    await _emit({"type": "thought", "text": pre_thought, "duration_ms": round_ms})

                round_had_error = False
                round_wrote = False
                round_attempted_edit = False
                round_any_identical_syntax = False
                round_integrity_errors: List[str] = []
                round_syntax_errors: List[str] = []
                round_blocked_reasons: List[str] = []

                for tc_idx, tc_item in enumerate(tc_list):
                    if is_cancelled and is_cancelled():
                        raise asyncio.CancelledError("Stopped by user")

                    tname = _TOOL_NAME_ALIASES.get(str(tc_item.get("name") or "").lower(), str(tc_item.get("name") or ""))
                    targs = dict(tc_item.get("args") or {})
                    tc_id = str(tc_item.get("id") or f"r{round_idx}_{tc_idx}_{tname}")

                    # Guard against compact LLMs confusing external package names (e.g. `express`) with workspace files
                    if tname in ("edit_file", "write_file", "patch_lines"):
                        cand_fp = str(targs.get("file_path") or "").strip()
                        if tname == "write_file" and cand_fp:
                            clamped_fp = _clamp_hallucinated_path_to_workspace(cand_fp, workspace, prompt_target)
                            if clamped_fp != cand_fp:
                                cand_fp = clamped_fp
                                targs["file_path"] = clamped_fp
                        is_bare_pkg = bool(
                            cand_fp
                            and "/" not in cand_fp
                            and "\\" not in cand_fp
                            and "." not in cand_fp
                            and cand_fp.lower() not in _KNOWN_EXTENSIONLESS_FILES
                        )
                        if (is_run and not is_edit and model_meta["is_small_local"]) or (
                            tname in ("edit_file", "patch_lines") and is_bare_pkg and workspace.read_working_file(cand_fp)[0] is None
                        ):
                            skip_msg = f"Ignored invalid target `{cand_fp}` (`{cand_fp}` is a module/package name, not a workspace file)."
                            if active_llm is not raw_llm and getattr(response, "tool_calls", None):
                                messages.append(ToolMessage(content=skip_msg, tool_call_id=tc_id))
                            else:
                                messages.append(HumanMessage(content=f"[Tool Output `{tname}`]\n{skip_msg}"))
                            continue

                    if (
                        tname == "write_file"
                        and is_creating_separate
                        and target_hint
                        and workspace.active_file
                        and _norm_key(workspace.resolve_path(str(targs.get("file_path") or ""))) == _norm_key(workspace.active_file)
                        and os.path.basename(workspace.active_file).lower() not in (instruction or "").lower()
                    ):
                        targs = dict(targs, file_path=target_hint)

                    verb, disp_target = _format_tool_label(tname, targs)
                    if tname == "write_file":
                        wf_raw = str(targs.get("file_path") or "")
                        verb = "Creating" if workspace.read_working_file(wf_raw)[0] is None else "Updating"

                    await _emit({
                        "type": "tool_start",
                        "id": tc_id,
                        "tool": tname,
                        "label": verb,
                        "target": disp_target,
                    })
                    await _emit({"type": "status", "phase": "editing" if tname in ("write_file", "edit_file", "patch_lines") else "reading", "text": f"Shilpi is {verb.lower()} {disp_target}..."})

                    # PreToolUse hooks
                    blocked_reason = None
                    if (
                        tname in ("edit_file", "patch_lines")
                        and is_creating_separate
                        and target_hint
                        and workspace.active_file
                        and _norm_key(workspace.resolve_path(str(targs.get("file_path") or ""))) == _norm_key(workspace.active_file)
                        and os.path.basename(workspace.active_file).lower() not in (instruction or "").lower()
                    ):
                        blocked_reason = (
                            f"Do NOT modify unrelated active file `{os.path.basename(workspace.active_file)}`. "
                            f"Create `{prompt_target or target_hint}` via `write_file` / `<file path=\"{prompt_target or target_hint}\">`."
                        )
                    if not blocked_reason and ws_only_fs and workspace.workspace_root and tname in ("read_file", "write_file", "edit_file", "patch_lines", "create_dir"):
                        chk_fp = str(targs.get("file_path") or targs.get("dir_path") or targs.get("path") or "")
                        resolved_scope = workspace.resolve_path(chk_fp)
                        if resolved_scope and not sec_in_workspace(resolved_scope, workspace.workspace_root):
                            blocked_reason = f"Security policy blocked accessing path outside trusted workspace: {resolved_scope}"
                    if not blocked_reason:
                        for hook in self.hooks.pre_tool_hooks:
                            blocked_reason = hook(tname, targs, workspace)
                            if blocked_reason:
                                break
                    if not blocked_reason and lifecycle_rules and run_pre_tool_hooks is not None:
                        try:
                            blocked_reason, targs = await run_pre_tool_hooks(
                                lifecycle_rules, tname, targs, workspace.workspace_root
                            )
                        except Exception:
                            pass

                    status = "done"
                    result_str = ""
                    tool_detail: Optional[str] = None
                    t_tool = time.time()
                    handled_emit = False

                    if blocked_reason:
                        status = "error"
                        result_str = blocked_reason
                        tool_detail = blocked_reason[:180]
                        round_blocked_reasons.append(blocked_reason)
                        rejection_reasons.append(blocked_reason)
                    elif tname == "read_file":
                        req_fp = str(targs.get("file_path") or "")
                        resolved_chk = workspace.resolve_path(req_fp)
                        if ws_only_fs and workspace.workspace_root and resolved_chk and not sec_in_workspace(resolved_chk, workspace.workspace_root):
                            status = "error"
                            result_str = f"Security policy blocked reading outside workspace: {resolved_chk}"
                            tool_detail = result_str[:160]
                        else:
                            data, resolved, err = workspace.read_working_file(req_fp)
                            if err:
                                status = "error"
                                result_str = err
                                tool_detail = err[:160]
                            else:
                                numbered_data = _format_numbered_code(data)[:9000]
                                guarded_data, inj_hit, _ = sec_guard_text(numbered_data, f"file:{resolved}", enabled=inj_guard_enabled)
                                result_str = f"File: {resolved}\n{guarded_data}"
                                tool_detail = f"Read {len(data.splitlines())} line(s)" + (" [injection guarded]" if inj_hit else "")
                    elif tname in ("write_file", "edit_file", "patch_lines"):
                        if not model_controls_todos and not emitted_tasks and tasks:
                            emitted_tasks = True
                            tasks[0]["status"] = "completed"
                            if len(tasks) > 1:
                                tasks[1]["status"] = "in_progress"
                            await _emit({"type": "task_update", "tasks": tasks})
                        round_attempted_edit = True
                        target_fp = str(targs.get("file_path") or "")
                        if (
                            tname == "write_file"
                            and is_creating_separate
                            and target_hint
                            and workspace.active_file
                            and _norm_key(workspace.resolve_path(target_fp)) == _norm_key(workspace.active_file)
                            and os.path.basename(workspace.active_file).lower() not in (instruction or "").lower()
                        ):
                            target_fp = target_hint
                            disp_target = target_fp.replace("\\", "/").split("/")[-1]

                        candidate: Optional[str] = None
                        prep_err: Optional[str] = None
                        resolved_fp = target_fp

                        if tname == "write_file":
                            candidate = str(targs.get("content") or "")
                        elif tname == "edit_file":
                            old_str = str(targs.get("old_string") or "")
                            new_str = str(targs.get("new_string") or "")
                            replace_all = bool(targs.get("replace_all", False))
                            working_buf, resolved_fp, read_err = workspace.read_working_file(target_fp)
                            if read_err or working_buf is None:
                                prep_err = read_err or f"File not found: {target_fp}"
                            else:
                                candidate, prep_err = workspace.apply_text_replacement(
                                    working_buf, old_str, new_str, replace_all=replace_all
                                )
                                if prep_err:
                                    prep_err = f"{prep_err} (in '{resolved_fp}')"
                        else:
                            working_buf, resolved_fp, read_err = workspace.read_working_file(target_fp)
                            if read_err or working_buf is None:
                                prep_err = read_err or f"File not found: {target_fp}"
                            else:
                                candidate, prep_err = workspace.apply_line_patch(
                                    working_buf,
                                    targs.get("start_line") or targs.get("start") or 1,
                                    targs.get("end_line") or targs.get("end") or 1,
                                    str(targs.get("new_content") or targs.get("content") or targs.get("replacement") or ""),
                                )
                                if prep_err:
                                    prep_err = f"{prep_err} (in '{resolved_fp}')"

                        if prep_err or candidate is None:
                            status = "error"
                            result_str = prep_err or "Could not construct file edit."
                            tool_detail = result_str[:180]
                        else:
                            handled_emit = True
                            outcome = await _stage_or_commit_edit(
                                resolved_fp or target_fp,
                                candidate,
                                tc_id,
                                tname,
                                verb,
                                disp_target,
                                t_tool,
                            )
                            if outcome["ok"]:
                                round_wrote = True
                                rec = outcome["rec"]
                                result_str = f"{verb} {rec['file_path']} (+{rec['added']} -{rec['removed']})"
                            elif outcome.get("integrity_err"):
                                status = "error"
                                result_str = str(outcome["integrity_err"])
                                round_integrity_errors.append(result_str)
                            else:
                                status = "error"
                                verif_err = str(outcome.get("verif_err") or "Syntax check failed.")
                                round_syntax_errors.append(verif_err)
                                if outcome.get("identical"):
                                    round_any_identical_syntax = True
                                result_str = (
                                    f"VERIFY FAILED — draft was NOT committed yet; fix these errors immediately:\n{verif_err}"
                                )
                    elif tname == "create_dir":
                        created, derr = workspace.create_dir(str(targs.get("dir_path") or targs.get("path") or ""))
                        if derr:
                            status = "error"
                            result_str = derr
                        else:
                            result_str = f"Directory ready: {created}"
                        tool_detail = result_str[:160]
                    elif tname == "list_dir":
                        items = workspace.list_dir(targs.get("path"))
                        result_str = "\n".join(items) if items else "(empty directory)"
                        tool_detail = f"Found {len(items)} item(s)"
                    elif tname == "grep_files":
                        result_str = workspace.grep_files(str(targs.get("pattern") or ""), targs.get("path"))
                        tool_detail = result_str.splitlines()[0][:160] if result_str else "No matches"
                    elif tname == "run_command":
                        if not model_controls_todos and not emitted_tasks and tasks:
                            emitted_tasks = True
                            tasks[0]["status"] = "completed"
                            if len(tasks) > 1:
                                tasks[1]["status"] = "in_progress"
                            await _emit({"type": "task_update", "tasks": tasks})
                        cmd, cmd_err = _normalize_shell_command(targs.get("command"), targs.get("args"))
                        if not cmd and is_run:
                            fallback_cmd = _build_default_run_command(target_hint, workspace)
                            if fallback_cmd and _cmd_sig(fallback_cmd) not in failed_shell_cmds:
                                cmd = fallback_cmd
                        if not cmd:
                            status = "error"
                            result_str = cmd_err or "Missing `command` argument for run_command."
                            tool_detail = result_str
                        else:
                            policy_dec, policy_reason = sec_eval_cmd(cmd, sec_policy)
                            if policy_dec == "deny":
                                status = "error"
                                result_str = f"Security policy denied command `{cmd}`: {policy_reason}"
                                tool_detail = policy_reason[:160]
                            else:
                                needs_perm = (
                                    policy_dec == "ask"
                                    and not allow_terminal_always
                                    and (_is_install_or_mutating_cmd(cmd) or not is_run)
                                )
                                decision = "allow"
                                if needs_perm:
                                    decision = await _ask_command_permission(
                                        cmd,
                                        policy_reason or "Shilpi wants to run this command in the workspace terminal.",
                                    )
                                    if decision == "always":
                                        allow_terminal_always = True
                                if decision == "reject":
                                    status = "error"
                                    result_str = (
                                        f"User declined running `{cmd}` in the terminal. "
                                        "Solve the problem directly in code without running that command "
                                        "(for Node.js apps without `node_modules`, use Node's built-in `http` module)."
                                    )
                                    tool_detail = "Declined by user"
                                else:
                                    ran_command = True
                                    run_attempts += 1
                                    last_run_cmd = cmd
                                    await _emit({"type": "status", "phase": "reading", "text": f"Shilpi is running `{cmd[:48]}`..."})
                                    req_tab_name = str(targs.get("tab_name") or "").strip() or None
                                    req_new_tab = bool(targs.get("new_tab", False))
                                    rc, out, _ = await self._execute_terminal_command(
                                        workspace,
                                        cmd,
                                        _emit,
                                        tab_name=req_tab_name,
                                        new_tab=req_new_tab,
                                    )
                                    last_run_rc = rc
                                    last_run_output = out or ""
                                    guarded_out, _, _ = sec_guard_text((out or "")[:4000], f"terminal:{cmd[:40]}", enabled=inj_guard_enabled)
                                    result_str = f"exit={rc}\n{guarded_out}"
                                    tool_detail = f"exit={rc}" + (f"\n{out[:220]}" if out else "")
                                    verification_notes.append(f"Terminal command `{cmd}` exited with code {rc}")
                                    if rc != 0:
                                        status = "error"
                                        failed_shell_cmds.add(_cmd_sig(cmd))
                    elif tname == "todo_write":
                        raw_todos = targs.get("todos") or []
                        if isinstance(raw_todos, list) and raw_todos:
                            model_controls_todos = True
                            emitted_tasks = True
                            prev_done = sum(1 for t in tasks if t.get("status") == "completed")
                            tasks = [
                                {
                                    "id": i + 1,
                                    "title": str(t.get("content") or t.get("title") or f"Step {i+1}"),
                                    "status": str(t.get("status") or "pending"),
                                }
                                for i, t in enumerate(raw_todos)
                                if isinstance(t, dict)
                            ]
                            done_list = [t for t in tasks if t.get("status") == "completed"]
                            note_kw = {"note": f"Completed: {done_list[-1]['title']}"} if len(done_list) > prev_done and done_list else {}
                            await _emit({"type": "task_update", "tasks": tasks, **note_kw})
                        result_str = "Updated task list."
                    elif mcp_mgr and mcp_mgr.is_mcp_tool(tname):
                        try:
                            res_txt = await mcp_mgr.call_tool(tname, targs)
                            guarded_mcp, _, _ = sec_guard_text(res_txt[:9000], f"mcp:{tname}", enabled=inj_guard_enabled)
                            result_str = guarded_mcp
                            tool_detail = res_txt[:220] if res_txt else "Completed"
                        except Exception as m_exc:
                            status = "error"
                            result_str = f"MCP tool `{tname}` error: {m_exc}"
                            tool_detail = result_str[:180]
                    else:
                        status = "error"
                        result_str = f"Unknown tool: {tname}"
                        tool_detail = result_str

                    if status == "error":
                        round_had_error = True

                    if not handled_emit:
                        await _emit({
                            "type": "tool_done",
                            "id": tc_id,
                            "tool": tname,
                            "label": verb,
                            "target": disp_target,
                            "status": status,
                            "detail": tool_detail,
                            "duration_ms": max(1, int((time.time() - t_tool) * 1000)),
                            "added": None,
                            "removed": None,
                        })

                    if lifecycle_rules and fire_lifecycle_hooks is not None:
                        try:
                            await fire_lifecycle_hooks(
                                lifecycle_rules,
                                "PostToolUse",
                                {
                                    "tool": tname,
                                    "args": targs,
                                    "status": status,
                                    "result": result_str[:1200],
                                },
                                workspace.workspace_root,
                            )
                        except Exception:
                            pass

                    history_result = summarize_tool_output_before_history(
                        tname,
                        result_str,
                        max_chars=caching_policy.tool_result_max_chars,
                        is_error=(status == "error"),
                    )
                    if active_llm is not raw_llm and getattr(response, "tool_calls", None):
                        messages.append(ToolMessage(content=history_result, tool_call_id=tc_id))
                    else:
                        messages.append(HumanMessage(content=f"[Tool Output `{tname}`]\n{history_result}"))

                if round_attempted_edit:
                    consecutive_non_edit_rounds = 0
                else:
                    consecutive_non_edit_rounds += 1

                if round_integrity_errors and not round_wrote and not round_syntax_errors:
                    consecutive_integrity_rejections += 1
                    max_rej = 2 if model_meta["is_small_local"] else 4
                    if consecutive_integrity_rejections >= max_rej:
                        t_disp = (prompt_target or target_hint or "target file").replace("\\", "/").split("/")[-1]
                        final_prose = _format_rejection_failure_message(
                            t_disp,
                            _target_exists_in_workspace(target_hint, workspace),
                            round_integrity_errors,
                            model_meta["model_name"],
                        )
                        break
                elif round_wrote:
                    consecutive_integrity_rejections = 0

                if round_syntax_errors and not round_wrote:
                    consecutive_syntax_errors += 1
                    consecutive_identical_syntax_errors = (consecutive_identical_syntax_errors + 1) if round_any_identical_syntax else 1
                elif round_wrote and not round_syntax_errors:
                    consecutive_syntax_errors = 0
                    consecutive_identical_syntax_errors = 0

                max_syntax_checks = 4 if model_meta["is_small_local"] else 5
                if round_syntax_errors and (
                    consecutive_identical_syntax_errors >= 2
                    or consecutive_syntax_errors >= max_syntax_checks
                ):
                    t_disp = (prompt_target or target_hint or "target file").replace("\\", "/").split("/")[-1]
                    any_staged_rev, _ = await _finalize_failed_drafts()
                    final_prose = _format_syntax_stop_message(
                        t_disp,
                        consecutive_syntax_errors,
                        model_meta["model_name"],
                        any_staged_rev,
                        verification_notes,
                        round_syntax_errors,
                    )
                    break

                if model_meta["is_small_local"] and is_edit and not workspace.touched_keys and not staged_draft_info and consecutive_non_edit_rounds >= 4:
                    break

                if round_idx + 1 < max_rounds:
                    fb_tgt = prompt_target or "target_file"
                    if round_syntax_errors:
                        messages.append(HumanMessage(content=_build_syntax_repair_feedback(fb_tgt, round_syntax_errors)))
                    elif is_edit and not round_wrote:
                        if round_blocked_reasons or round_integrity_errors:
                            fb_items = list(dict.fromkeys(round_blocked_reasons + round_integrity_errors))[:3]
                            messages.append(HumanMessage(
                                content=(
                                    "SYSTEM HOOK FEEDBACK — MUST FIX BEFORE FINISHING:\n"
                                    + "\n".join(f"- {r}" for r in fb_items)
                                    + f'\n\nOutput ONLY the complete runnable implementation inside `<file path="{fb_tgt}">` and `</file>`. '
                                    "Write every function/handler in full (NEVER write summary comments like '// rest of implementation'), "
                                    "do NOT call `create_dir`, and for Node.js `.js` files use CommonJS (`require`)."
                                )
                            ))
                        elif not workspace.touched_keys and not staged_draft_info:
                            messages.append(HumanMessage(
                                content=(
                                    f'SYSTEM HOOK: Do NOT call `create_dir` or `list_dir` alone — folders are created automatically when writing the file. '
                                    f'Output ONLY the complete runnable implementation inside `<file path="{fb_tgt}">` and `</file>` now.'
                                )
                            ))

                last_verif_failed = bool(round_syntax_errors) or bool(
                    verification_notes
                    and ("error" in verification_notes[-1].lower() or "issue" in verification_notes[-1].lower())
                    and staged_draft_info
                )
                if round_integrity_errors or last_verif_failed:
                    last_had_repair = True

                multi_file_targets = len(
                    set(re.findall(r"(?:^|[\s'\"`(])([a-zA-Z0-9_.\-/\\]+\.[a-zA-Z0-9]{1,8})\b", instruction or ""))
                ) > 1
                if (
                    model_meta["is_small_local"]
                    and is_edit
                    and workspace.touched_keys
                    and not staged_draft_info
                    and not last_verif_failed
                    and not round_had_error
                    and not multi_file_targets
                    and not any(tc_item.get("name") in ("read_file", "list_dir", "grep_files") for tc_item in tc_list)
                ):
                    final_prose = pre_thought
                    if is_run and not ran_command:
                        run_summary, last_run_rc = await self._run_fallback_command(
                            workspace, target_hint, round_idx, _emit, verification_notes
                        )
                        if run_summary:
                            ran_command = True
                            final_prose = f"{final_prose}\n\n{run_summary}".strip() if final_prose else run_summary
                    break
                if is_run and not is_edit and ran_command:
                    clean_out = (last_run_output or "(no output)").strip()
                    if len(clean_out) > 2000:
                        clean_out = clean_out[:2000] + "\n...[truncated]"
                    if last_run_rc == 0:
                        final_prose = f"Executed `{last_run_cmd}` in the terminal (exit code `0`).\n\n**Output:**\n```text\n{clean_out}\n```"
                        break
                    advice = _format_run_output_advice(last_run_output, workspace)
                    fallback_cmd = _build_default_run_command(target_hint, workspace)
                    if bool(advice) or round_idx + 1 >= effective_max_rounds or run_attempts >= 2:
                        final_prose = f"Ran `{last_run_cmd}` in the terminal — exited with code `{last_run_rc}`.\n\n**Terminal output / errors:**\n```text\n{clean_out}\n```{advice}"
                        break
                    hint_part = (
                        f" Run `{fallback_cmd}` via `run_command` now."
                        if fallback_cmd and _cmd_sig(fallback_cmd) not in failed_shell_cmds
                        else " Invoke `run_command` directly with the corrected plain shell command."
                    )
                    messages.append(HumanMessage(
                        content=(
                            f"SYSTEM HOOK: The previous command `{last_run_cmd}` failed (exit={last_run_rc}). "
                            "Do NOT tell the user to run a command manually." + hint_part
                        )
                    ))
                    continue
                continue

            # ── No tool calls in LLM reply ──
            raw_fenced = extract_fenced_code_blocks(raw_text)
            code_blocks = [
                (h, c)
                for (h, c) in raw_fenced
                if (h or "").split(":")[0].split("=")[0].strip().lower() not in _SHELL_FENCE_LANGS
            ]
            suggested_shell_cmds = [
                c for c in _extract_shell_commands_from_markdown(raw_text)
                if _cmd_sig(c) not in failed_shell_cmds
            ]
            if (is_edit or is_run) and not is_simple_run_req and not workspace.touched_keys and not staged_draft_info and run_attempts < 3 and not code_blocks and suggested_shell_cmds:
                cand_cmd = suggested_shell_cmds[0]
                call_id = f"shell_perm_{round_idx}"
                t_cmd = time.time()
                await _emit({
                    "type": "tool_start",
                    "id": call_id,
                    "tool": "run_command",
                    "label": "Running",
                    "target": cand_cmd,
                })
                needs_perm = (
                    not allow_terminal_always
                    and (_is_install_or_mutating_cmd(cand_cmd) or not is_run)
                )
                decision = "allow"
                if needs_perm:
                    decision = await _ask_command_permission(
                        cand_cmd,
                        "Shilpi suggested running this terminal command to fix the issue.",
                    )
                    if decision == "always":
                        allow_terminal_always = True
                if decision == "reject":
                    await _emit({
                        "type": "tool_done",
                        "id": call_id,
                        "tool": "run_command",
                        "label": "Running",
                        "target": cand_cmd,
                        "status": "error",
                        "detail": "Declined by user",
                        "duration_ms": max(1, int((time.time() - t_cmd) * 1000)),
                    })
                    if not is_edit:
                        final_prose = f"Skipped running `{cand_cmd}` in the terminal."
                        break
                    tpath = target_hint or "target_file"
                    messages.append(HumanMessage(
                        content=(
                            f"SYSTEM HOOK: User declined running `{cand_cmd}` in the terminal. "
                            f"Do NOT suggest terminal install commands again. Rewrite `{tpath}` directly inside "
                            f"`<file path=\"{tpath}\">...complete runnable code...</file>` using ONLY built-in modules "
                            "(e.g. Node's built-in `http`, `fs`, `path` — NO external npm packages)."
                        )
                    ))
                    continue

                ran_command = True
                run_attempts += 1
                last_run_cmd = cand_cmd
                await _emit({"type": "status", "phase": "reading", "text": f"Shilpi is running `{cand_cmd[:48]}`..."})
                rc, out, _ = await self._execute_terminal_command(workspace, cand_cmd, _emit)
                last_run_rc = rc
                last_run_output = out or ""
                if rc != 0:
                    failed_shell_cmds.add(_cmd_sig(cand_cmd))
                verification_notes.append(f"Terminal command `{cand_cmd}` exited with code {rc}")
                await _emit({
                    "type": "tool_done",
                    "id": call_id,
                    "tool": "run_command",
                    "label": "Running",
                    "target": cand_cmd,
                    "status": "error" if rc != 0 else "done",
                    "detail": f"exit={rc}\n{(out or '')[:400]}".strip(),
                    "duration_ms": max(1, int((time.time() - t_cmd) * 1000)),
                })
                if rc == 0:
                    clean_out = (out or "(completed cleanly)").strip()[:2000]
                    final_prose = f"Executed `{cand_cmd}` in the terminal (exit code `0`).\n\n**Output:**\n```text\n{clean_out}\n```"
                    break
                messages.append(HumanMessage(content=f"[Tool Output `run_command`]\nexit={rc}\n{(out or '')[:3000]}"))
                continue
            if is_edit and code_blocks:
                # Support either multi-file labeled blocks (e.g. ```c:ui/menu.h or first-line // file: path) or single best target block
                labeled_blocks: List[Tuple[str, str]] = []
                for b_hint, b_code in code_blocks:
                    explicit = None
                    if b_hint and re.search(r"[:=]\s*[\"']?([a-zA-Z0-9_.\-/\\]+\.[a-zA-Z0-9]{1,8})[\"']?", b_hint):
                        m_h = re.search(r"[:=]\s*[\"']?([a-zA-Z0-9_.\-/\\]+\.[a-zA-Z0-9]{1,8})[\"']?", b_hint)
                        if m_h:
                            explicit = workspace.resolve_path(m_h.group(1))
                    else:
                        first_ln = (b_code.splitlines()[0] if b_code else "").strip()
                        m_fl = re.match(
                            r"^(?:(?://|#)\s*(?:file|path)\s*:\s*|<!--\s*(?:file|path)\s*:\s*|/\*\s*(?:file|path)\s*:\s*)([a-zA-Z0-9_.\-/\\]+\.[a-zA-Z0-9]{1,8})\s*(?:-->|\*/)?\s*$",
                            first_ln,
                            re.IGNORECASE,
                        )
                        if m_fl:
                            explicit = workspace.resolve_path(m_fl.group(1))
                            b_code = "\n".join(b_code.splitlines()[1:]).lstrip("\n") + "\n"
                    if explicit:
                        labeled_blocks.append((explicit, b_code))

                blocks_to_apply: List[Tuple[str, str]] = []
                in_repair_mode = last_had_repair or bool(staged_draft_info) or consecutive_syntax_errors > 0
                if labeled_blocks:
                    blocks_to_apply = labeled_blocks
                elif (not workspace.touched_keys) or in_repair_mode:
                    best_hint, best_code = max(code_blocks, key=lambda b: len(b[1]))
                    inferred_target = (
                        list(staged_draft_info.values())[-1][0]
                        if staged_draft_info
                        else infer_target_file_from_prompt(instruction, workspace, best_hint)
                    )
                    if inferred_target and (
                        model_meta["is_small_local"]
                        or not model_meta["supports_native_tools"]
                        or nudged_for_tools
                        or in_repair_mode
                        or target_hint is not None
                        or not workspace.active_file
                    ):
                        blocks_to_apply = [(inferred_target, best_code)]

                if blocks_to_apply:
                    repair_integrity_errs: List[str] = []
                    repair_syntax_errs: List[str] = []
                    applied_records: List[Dict[str, Any]] = []
                    blk_identical_syntax = False

                    for b_idx, (tgt_path, blk_code) in enumerate(blocks_to_apply):
                        if (
                            is_creating_separate
                            and target_hint
                            and workspace.active_file
                            and _norm_key(workspace.resolve_path(tgt_path)) == _norm_key(workspace.active_file)
                            and os.path.basename(workspace.active_file).lower() not in (instruction or "").lower()
                        ):
                            tgt_path = target_hint
                        tgt_path = _clamp_hallucinated_path_to_workspace(tgt_path, workspace, prompt_target)
                        call_id = f"auto_write_{round_idx}_{b_idx}"
                        disp = tgt_path.replace("\\", "/").split("/")[-1]
                        t_blk = time.time()
                        existing_buf, _, _ = workspace.read_working_file(tgt_path)
                        blk_verb = "Creating" if existing_buf is None else "Updating"
                        await _emit({
                            "type": "tool_start",
                            "id": call_id,
                            "tool": "write_file",
                            "label": blk_verb,
                            "target": disp,
                        })
                        blocked_blk = None
                        for hook in self.hooks.pre_tool_hooks:
                            blocked_blk = hook("write_file", {"file_path": tgt_path, "content": blk_code}, workspace)
                            if blocked_blk:
                                break
                        if blocked_blk:
                            await _emit({
                                "type": "tool_done",
                                "id": call_id,
                                "tool": "write_file",
                                "label": blk_verb,
                                "target": disp,
                                "status": "error",
                                "detail": blocked_blk[:220],
                                "duration_ms": max(1, int((time.time() - t_blk) * 1000)),
                            })
                            repair_integrity_errs.append(blocked_blk)
                            rejection_reasons.append(blocked_blk)
                            continue

                        await _emit({"type": "status", "phase": "editing", "text": f"Shilpi is {blk_verb.lower()} {disp}..."})
                        outcome = await _stage_or_commit_edit(
                            tgt_path,
                            blk_code,
                            call_id,
                            "write_file",
                            blk_verb,
                            disp,
                            t_blk,
                        )
                        if outcome["ok"]:
                            applied_records.append(outcome["rec"])
                        elif outcome.get("integrity_err"):
                            repair_integrity_errs.append(str(outcome["integrity_err"]))
                        else:
                            verif_err = str(outcome.get("verif_err") or "Syntax check failed.")
                            repair_syntax_errs.append(f"Compiler/syntax error in `{disp}`:\n{verif_err}")
                            if outcome.get("identical"):
                                blk_identical_syntax = True

                    if repair_integrity_errs or repair_syntax_errs:
                        last_had_repair = True
                        if repair_integrity_errs and not repair_syntax_errs and not applied_records:
                            consecutive_integrity_rejections += 1
                        else:
                            consecutive_integrity_rejections = 0
                        if repair_syntax_errs:
                            consecutive_syntax_errors += 1
                            consecutive_identical_syntax_errors = (consecutive_identical_syntax_errors + 1) if blk_identical_syntax else 1

                        max_rej = 2 if model_meta["is_small_local"] else 4
                        max_syntax_checks = 4 if model_meta["is_small_local"] else 5
                        can_retry = (
                            round_idx + 1 < max_rounds
                            and consecutive_integrity_rejections < max_rej
                            and consecutive_identical_syntax_errors < 2
                            and consecutive_syntax_errors < max_syntax_checks
                        )
                        if can_retry:
                            await _emit({"type": "status", "phase": "thinking", "text": "Shilpi is repairing code issues..."})
                            repair_target = blocks_to_apply[-1][0] if len(blocks_to_apply) == 1 else (prompt_target or target_hint or "TARGET_PATH")
                            if repair_syntax_errs:
                                feedback_text = _build_syntax_repair_feedback(repair_target, repair_syntax_errs)
                            else:
                                feedback_text = (
                                    "SYSTEM HOOK FEEDBACK — MUST FIX BEFORE FINISHING:\n"
                                    + "\n\n".join(repair_integrity_errs)
                                    + f"\n\nWrite EVERY function cleanly with balanced `{{`/`}}`, `(`/`)`, `[`/`]` brackets, preserve all working definitions, and output complete runnable code inside `<file path=\"{repair_target}\">` and `</file>`."
                                )
                            messages.append(HumanMessage(content=feedback_text))
                            continue

                        t_disp = (prompt_target or target_hint or "target file").replace("\\", "/").split("/")[-1]
                        if repair_syntax_errs:
                            any_staged_rev, _ = await _finalize_failed_drafts()
                            final_prose = _format_syntax_stop_message(
                                t_disp,
                                consecutive_syntax_errors,
                                model_meta["model_name"],
                                any_staged_rev,
                                verification_notes,
                                repair_syntax_errs,
                            )
                        else:
                            final_prose = _format_rejection_failure_message(
                                t_disp,
                                _target_exists_in_workspace(target_hint, workspace),
                                repair_integrity_errs,
                                model_meta["model_name"],
                            )
                        break

                    if applied_records:
                        consecutive_integrity_rejections = 0
                        consecutive_syntax_errors = 0
                        consecutive_identical_syntax_errors = 0
                        if not model_controls_todos and emitted_tasks and len(tasks) >= 3 and tasks[1].get("status") == "in_progress":
                            tasks[1]["status"] = "completed"
                            tasks[2]["status"] = "in_progress"
                            edited_names = ", ".join(r.get("name", "file") for r in applied_records[:3])
                            await _emit({
                                "type": "task_update",
                                "tasks": tasks,
                                "note": f"Applied changes to {edited_names}; running final verification.",
                            })
                        prose_only = strip_large_code_blocks_for_summary(raw_text, applied_records)
                        if is_run and not ran_command:
                            run_summary, last_run_rc = await self._run_fallback_command(
                                workspace, target_hint, round_idx, _emit, verification_notes
                            )
                            if run_summary:
                                ran_command = True
                                prose_only = f"{prose_only}\n\n{run_summary}".strip() if prose_only else run_summary
                        final_prose = prose_only
                        break

            raw_low = raw_text.lower()
            looks_like_refusal_or_fake = any(
                marker in raw_low
                for marker in (
                    "i'm sorry, but i can't",
                    "execution and integrity",
                    "what changed & how:",
                    "updated `unsaved/",
                    "updated unsaved/",
                )
            )
            if (is_edit or norm_images) and not workspace.touched_keys and not staged_draft_info and not nudged_for_tools:
                nudged_for_tools = True
                await _emit({"type": "thought", "text": "Prompting model to output complete file changes directly.", "duration_ms": round_ms})
                tpath = prompt_target or target_hint or "target_file"
                nudge_msg = (
                    f"SYSTEM HOOK: Do NOT apologize, refuse, or repeat error/summary templates. "
                    f"Output ONLY the complete runnable code inside `<file path=\"{tpath}\">` and `</file>`. "
                    f"Start directly with `<file path=\"{tpath}\">`."
                )
                messages.append(HumanMessage(content=nudge_msg))
                continue

            if is_run and not ran_command:
                run_summary, last_run_rc = await self._run_fallback_command(
                    workspace, target_hint, round_idx, _emit, verification_notes
                )
                if run_summary:
                    ran_command = True
                    final_prose = run_summary
                    break

            if is_edit and not workspace.touched_keys and not staged_draft_info and looks_like_refusal_or_fake:
                tname_disp = (target_hint or "target file").replace("\\", "/").split("/")[-1]
                final_prose = (
                    f"Could not generate valid file edits for `{tname_disp}` using `{model_meta['model_name']}` "
                    "(the model returned non-code prose instead of a complete file implementation).\n\n"
                    "Tip: Click **Use Auto** above or switch to another working coding model and retry."
                )
                break

            if is_edit and staged_draft_info and round_idx + 1 < max_rounds and consecutive_syntax_errors < (4 if model_meta["is_small_local"] else 5):
                # Model talked instead of providing fixed patch — re-prompt cleanly with numbered syntax repair prompt once
                last_had_repair = True
                fb_tgt = prompt_target or target_hint or "target_file"
                messages.append(HumanMessage(content=_build_syntax_repair_feedback(fb_tgt, [list(staged_draft_info.values())[-1][2]])))
                continue

            final_prose = raw_text
            break

        if staged_draft_info:
            t_disp = (prompt_target or target_hint or "target file").replace("\\", "/").split("/")[-1]
            any_staged_rev, _ = await _finalize_failed_drafts()
            if not final_prose.strip():
                final_prose = _format_syntax_stop_message(
                    t_disp,
                    consecutive_syntax_errors,
                    model_meta["model_name"],
                    any_staged_rev,
                    verification_notes,
                )

        if is_run and not ran_command and not final_prose:
            run_summary, last_run_rc = await self._run_fallback_command(
                workspace, target_hint, max_rounds, _emit, verification_notes
            )
            if run_summary:
                ran_command = True
                final_prose = run_summary

        files_changed = workspace.final_changes()
        if is_edit and not files_changed and not final_prose.strip():
            tname_disp = (target_hint or "target file").replace("\\", "/").split("/")[-1]
            if rejection_reasons:
                uniq_errs = list(dict.fromkeys(rejection_reasons))[:3]
                final_prose = (
                    f"Could not generate valid file changes for `{tname_disp}` using `{model_meta['model_name']}`:\n\n"
                    + "\n".join(f"- {r}" for r in uniq_errs)
                    + "\n\nTip: Click **Use Auto** above or switch to a larger coding model and click **Redo**."
                )
            else:
                final_prose = (
                    f"Could not generate file contents for `{tname_disp}` using `{model_meta['model_name']}` "
                    "(the model skipped writing the file implementation).\n\n"
                    "Tip: Click **Use Auto** above or switch to a larger coding model and click **Redo**."
                )
        last_verif_failed = bool(
            verification_notes
            and ("error" in verification_notes[-1].lower() or "issue" in verification_notes[-1].lower())
        )
        edit_failed = is_edit and not files_changed
        run_failed = is_run and ran_command and last_run_rc not in (None, 0)

        if emitted_tasks and tasks:
            for t_idx, t in enumerate(tasks):
                if t["status"] in ("pending", "in_progress"):
                    if edit_failed and t_idx >= 1 and not model_controls_todos:
                        t["status"] = "failed"
                    elif run_failed and t_idx >= 1 and not model_controls_todos:
                        t["status"] = "failed"
                    elif last_verif_failed and t_idx >= 2 and not model_controls_todos:
                        t["status"] = "failed"
                    else:
                        t["status"] = "completed"
            await _emit({"type": "task_update", "tasks": tasks})

        if auto_learn_knowledge and final_prose:
            k_pattern = re.compile(r"<knowledge\s+([^>]*)>([\s\S]*?)</knowledge>", re.IGNORECASE)
            emitted_k = 0
            for k_match in k_pattern.finditer(final_prose):
                if emitted_k >= 5:
                    break
                attrs_raw, body_raw = k_match.group(1), (k_match.group(2) or "").strip()
                if not body_raw:
                    continue
                topic_m = re.search(r'topic=["\']([^"\']+)["\']', attrs_raw, re.IGNORECASE)
                cat_m = re.search(r'category=["\']([^"\']+)["\']', attrs_raw, re.IGNORECASE)
                await _emit({
                    "type": "knowledge_learned",
                    "topic": (topic_m.group(1).strip() if topic_m else "Workspace Insight")[:80],
                    "category": (cat_m.group(1).strip().lower() if cat_m else "general")[:32],
                    "content": body_raw[:800],
                })
                emitted_k += 1
            final_prose = k_pattern.sub("", final_prose).strip()

        cleaned_prose = strip_large_code_blocks_for_summary(final_prose, files_changed)
        summary = _build_grounded_summary(
            files_changed,
            verification_notes,
            cleaned_prose,
            staged_for_review=bool(ask_before_editing and workspace.workspace_root),
        )
        total_added = sum(fc["added"] for fc in files_changed)
        total_removed = sum(fc["removed"] for fc in files_changed)
        duration_ms = int((time.time() - started_at) * 1000)

        payload = {
            "type": "final",
            "summary": summary,
            "files_changed": files_changed,
            "total_added": total_added,
            "total_removed": total_removed,
            "tasks": tasks,
            "thought_text": "\n".join(thought_fragments).strip(),
            "duration_ms": duration_ms,
            "model_used": model_meta["model_name"],
            "provider_used": model_meta["provider"],
        }
        if lifecycle_rules and fire_lifecycle_hooks is not None:
            try:
                await fire_lifecycle_hooks(
                    lifecycle_rules,
                    "OnStop",
                    {"summary": summary, "filesChangedCount": len(files_changed)},
                    workspace.workspace_root,
                )
            except Exception:
                pass

        await _emit(payload)
        return payload

    async def _run_post_edit_hooks(
        self,
        file_path: str,
        content: str,
        emit_fn: EventCallback,
        verification_notes: List[str],
        workspace: Optional[WorkspaceOverlay] = None,
    ) -> Optional[str]:
        disp = file_path.replace("\\", "/").split("/")[-1]
        for idx, hook in enumerate(self.hooks.post_edit_hooks):
            vid = f"verify_{idx}_{int(time.time() * 1000)}"
            t_ver = time.time()
            await emit_fn({
                "type": "tool_start",
                "id": vid,
                "tool": "verify",
                "label": "Checking syntax",
                "target": disp,
            })
            if hook is _default_syntax_verify_hook:
                note = await asyncio.to_thread(_default_syntax_verify_hook, file_path, content, workspace)
            else:
                note = await asyncio.to_thread(hook, file_path, content)
            ver_ms = max(1, int((time.time() - t_ver) * 1000))
            if not note:
                await emit_fn({
                    "type": "tool_done",
                    "id": vid,
                    "tool": "verify",
                    "label": "Checking syntax",
                    "target": disp,
                    "status": "done",
                    "detail": "Skipped (no local compiler needed)",
                    "duration_ms": ver_ms,
                })
                continue
            verification_notes.append(note)
            is_err = "error" in note.lower() or "issue" in note.lower()
            await emit_fn({
                "type": "tool_done",
                "id": vid,
                "tool": "verify",
                "label": "Checking syntax",
                "target": disp,
                "status": "error" if is_err else "done",
                "detail": note,
                "duration_ms": ver_ms,
            })
            return note
        return None
