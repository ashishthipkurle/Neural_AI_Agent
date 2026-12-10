"""
Canonical Deterministic PromptBuilder — Prompt Caching Phase 1.

Enforces fixed wire layout across all agent, tool, subagent, and chat call sites:
  [tools] -> [system] -> [stable_context] -> [conversation_history] -> [new_turn + volatile_tail]

Guarantees:
1. Static content first, growing/volatile content last.
2. Deterministic tool definition serialization (sorted names, sorted keys, no generated IDs).
3. Volatile values (date/time, cwd, git status, memory snippets, retrieved/open files,
   diagnostics, TPS stats, changing preferences) NEVER enter [system] or [stable_context].
4. Session-frozen configuration (`FrozenSessionSpec`) detects mid-session cache invalidators.
5. Append-only conversation history (`AppendOnlyHistory`) never edits or reorders earlier turns.
6. Rule 6: Refuses secret tokens in the cached prefix and never logs raw prompt content.
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple, Union

from .cache_config import get_provider_cache_spec, has_secret_material, redact_secrets

_VOLATILE_SCHEMA_KEYS = frozenset(
    {
        "id",
        "call_id",
        "tool_call_id",
        "uuid",
        "timestamp",
        "created_at",
        "updated_at",
        "ephemeral_id",
        "request_id",
        "nonce",
    }
)

_VOLATILE_PREFIX_LINT_PATTERNS: Tuple[Tuple[str, re.Pattern[str]], ...] = (
    ("iso_date_or_slash_date", re.compile(r"\b20\d{2}[-/]\d{2}[-/]\d{2}\b")),
    ("wall_clock_time", re.compile(r"\b(?:0?\d|1\d|2[0-3]):[0-5]\d(?:\s?(?:AM|PM))?\b", re.IGNORECASE)),
    ("uuid", re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b", re.IGNORECASE)),
    ("unix_epoch_ts", re.compile(r"\b1[7-9]\d{8}(?:\d{3})?\b")),
    ("volatile_random_or_nonce", re.compile(r"\b(?:nonce|request_id|trace_id|rand_seed)\s*[:=]\s*[A-Za-z0-9_-]{6,}", re.IGNORECASE)),
    ("runtime_tps", re.compile(r"Current Generation Speed:\s*[\d.]+", re.IGNORECASE)),
)


def detect_volatile_in_prefix(text: str) -> List[str]:
    """Return rule names if volatile timestamps/UUIDs/random values/telemetry appear inside static prefix text."""
    hits: List[str] = []
    sample = text or ""
    for label, pat in _VOLATILE_PREFIX_LINT_PATTERNS:
        if pat.search(sample):
            hits.append(label)
    return hits


def lint_prompt_bundle(bundle: "PromptBundle") -> List[str]:
    """Verify no timestamps, UUIDs, random values, or volatile telemetry leaked into `[tools, system, stable_context]`."""
    violations: List[str] = []
    for seg_name, txt in (
        ("tools", bundle.tools_serialized),
        ("system", bundle.system),
        ("stable_context", bundle.stable_context),
    ):
        for rule in detect_volatile_in_prefix(txt):
            violations.append(f"{seg_name}:{rule}")
    return violations


def _normalize_schema_value(val: Any) -> Any:
    if isinstance(val, Mapping):
        clean: Dict[str, Any] = {}
        for k in sorted(val.keys(), key=lambda x: str(x)):
            ks = str(k)
            if ks in _VOLATILE_SCHEMA_KEYS:
                continue
            clean[ks] = _normalize_schema_value(val[k])
        return clean
    if isinstance(val, (list, tuple)):
        return [_normalize_schema_value(item) for item in val]
    return val


def _extract_tool_schema(tool: Any) -> Dict[str, Any]:
    """Extract canonical `{name, description, parameters}` from a LangChain tool or raw schema dict."""
    if isinstance(tool, Mapping):
        if "function" in tool and isinstance(tool["function"], Mapping):
            fn = tool["function"]
            name = str(fn.get("name") or "")
            desc = str(fn.get("description") or "")
            params = fn.get("parameters") or {"type": "object", "properties": {}}
        else:
            name = str(tool.get("name") or "")
            desc = str(tool.get("description") or "")
            params = tool.get("parameters") or tool.get("input_schema") or {"type": "object", "properties": {}}
    else:
        name = str(getattr(tool, "name", getattr(tool, "__name__", "")) or "")
        desc = str(getattr(tool, "description", "") or "")
        params: Any = {"type": "object", "properties": {}}
        args_schema = getattr(tool, "args_schema", None)
        if args_schema is not None:
            if hasattr(args_schema, "model_json_schema"):
                params = args_schema.model_json_schema()
            elif hasattr(args_schema, "schema"):
                params = args_schema.schema()
        elif hasattr(tool, "args") and isinstance(getattr(tool, "args"), Mapping):
            props = dict(getattr(tool, "args"))
            params = {"type": "object", "properties": props}

    norm_params = _normalize_schema_value(params if isinstance(params, Mapping) else {"type": "object", "properties": {}})
    if isinstance(norm_params, dict) and isinstance(norm_params.get("required"), list):
        norm_params["required"] = sorted(str(x) for x in norm_params["required"])

    return {
        "name": name.strip(),
        "description": " ".join(desc.split()),
        "parameters": norm_params,
    }


def serialize_tools_deterministically(tools: Optional[Sequence[Any]]) -> str:
    """Serialize tool definitions with sorted names, sorted JSON keys, and zero volatile IDs."""
    if not tools:
        return "[]"
    extracted = [_extract_tool_schema(t) for t in tools]
    extracted.sort(key=lambda t: (t["name"], json.dumps(t, sort_keys=True, ensure_ascii=False)))
    return json.dumps(extracted, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def sort_tools_deterministically(tools: Optional[Sequence[Any]]) -> List[Any]:
    """Return tool objects/dicts ordered canonically by serialized tool name + schema."""
    if not tools:
        return []
    keyed = [
        (
            _extract_tool_schema(t)["name"],
            json.dumps(_extract_tool_schema(t), sort_keys=True, ensure_ascii=False),
            t,
        )
        for t in tools
    ]
    keyed.sort(key=lambda item: (item[0], item[1]))
    return [item[2] for item in keyed]


def _sha256(text: str) -> str:
    return hashlib.sha256((text or "").encode("utf-8")).hexdigest()


def _content_to_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        chunks: List[str] = []
        for part in content:
            if isinstance(part, dict):
                if part.get("type") == "text":
                    chunks.append(str(part.get("text") or ""))
                else:
                    chunks.append(json.dumps(_normalize_schema_value(part), sort_keys=True, ensure_ascii=False))
            else:
                chunks.append(str(part))
        return "\n".join(chunks)
    if content is None:
        return ""
    return json.dumps(_normalize_schema_value(content), sort_keys=True, ensure_ascii=False) if isinstance(content, Mapping) else str(content)


def _normalize_message_dict(msg: Any) -> Dict[str, Any]:
    if isinstance(msg, Mapping):
        role = str(msg.get("role") or "user").strip().lower()
        out: Dict[str, Any] = {"role": role, "content": msg.get("content", "")}
        if msg.get("tool_calls"):
            out["tool_calls"] = _normalize_schema_value(msg["tool_calls"])
        if msg.get("tool_call_id"):
            out["tool_call_id"] = str(msg["tool_call_id"])
        if msg.get("name"):
            out["name"] = str(msg["name"])
        if msg.get("images"):
            out["images"] = list(msg["images"])
        return out

    msg_type = (getattr(msg, "type", "") or msg.__class__.__name__).lower()
    if "system" in msg_type:
        role = "system"
    elif "ai" in msg_type or "assistant" in msg_type:
        role = "assistant"
    elif "tool" in msg_type:
        role = "tool"
    else:
        role = "user"

    out = {"role": role, "content": getattr(msg, "content", "")}
    tc = getattr(msg, "tool_calls", None)
    if tc:
        out["tool_calls"] = _normalize_schema_value(tc)
    tc_id = getattr(msg, "tool_call_id", None)
    if tc_id:
        out["tool_call_id"] = str(tc_id)
    name = getattr(msg, "name", None)
    if name:
        out["name"] = str(name)
    return out


class AppendOnlyHistory:
    """Append-only conversation history container; earlier entries are immutable once recorded."""

    def __init__(self, initial: Optional[Iterable[Any]] = None) -> None:
        self._items: List[Dict[str, Any]] = []
        if initial:
            for item in initial:
                self.append_raw(item)

    def append_raw(self, message: Any) -> None:
        norm = _normalize_message_dict(message)
        # Keep non-system turns strictly append-only; system instructions never move into history mutations silently
        if norm["role"] == "system":
            norm = {"role": "user", "content": f"[INSTRUCTION UPDATE]\n{_content_to_text(norm['content'])}"}
        self._items.append(norm)

    def append_user(self, content: Any) -> None:
        self._items.append({"role": "user", "content": content})

    def append_assistant(self, content: Any, tool_calls: Optional[List[Dict[str, Any]]] = None) -> None:
        entry: Dict[str, Any] = {"role": "assistant", "content": content}
        if tool_calls:
            entry["tool_calls"] = _normalize_schema_value(tool_calls)
        self._items.append(entry)

    def append_tool_result(self, tool_call_id: str, content: str, name: Optional[str] = None) -> None:
        entry: Dict[str, Any] = {"role": "tool", "tool_call_id": str(tool_call_id), "content": str(content)}
        if name:
            entry["name"] = str(name)
        self._items.append(entry)

    def append_mid_session_instruction(self, instruction: str) -> None:
        """Record mid-session instruction changes as new trailing user context instead of mutating system prompt."""
        clean = (instruction or "").strip()
        if clean:
            self._items.append({"role": "user", "content": f"[MID-SESSION INSTRUCTION]\n{clean}"})

    def snapshot(self) -> List[Dict[str, Any]]:
        """Return a shallow defensive copy preserving exact append-only message order."""
        return [dict(m) for m in self._items]

    def prefix_hash(self) -> str:
        return _sha256(json.dumps(self._items, sort_keys=True, ensure_ascii=False))

    def __len__(self) -> int:
        return len(self._items)


@dataclass
class VolatileContext:
    """Dynamic per-turn context placed strictly at the END of the newest turn."""

    date: Optional[str] = None
    time: Optional[str] = None
    cwd: Optional[str] = None
    platform_info: Optional[str] = None
    git_branch: Optional[str] = None
    git_status: Optional[str] = None
    recent_commits: Optional[str] = None
    directory_tree: Optional[str] = None
    open_tabs: Optional[List[str]] = None
    active_file: Optional[str] = None
    active_buffer: Optional[str] = None
    unsaved_buffers: Optional[List[Tuple[str, str]]] = None
    retrieved_files: Optional[List[Tuple[str, str]]] = None
    diagnostics: Optional[str] = None
    memories: Optional[List[str]] = None
    user_context: Optional[str] = None
    runtime_tps: Optional[float] = None
    mid_session_delta: Optional[str] = None
    extra: Dict[str, str] = field(default_factory=dict)

    def render(self) -> str:
        sections: List[str] = []
        env_lines: List[str] = []
        if self.cwd:
            env_lines.append(f"cwd: {self.cwd}")
        if self.platform_info:
            env_lines.append(f"platform: {self.platform_info}")
        if self.date:
            env_lines.append(f"date: {self.date}")
        if self.time:
            env_lines.append(f"time: {self.time}")
        if self.runtime_tps and self.runtime_tps > 0:
            env_lines.append(f"generation_speed_tps: {self.runtime_tps:.2f}")
        if env_lines:
            sections.append("[Environment]\n" + "\n".join(env_lines))

        if self.git_branch or self.git_status or self.recent_commits:
            git_lines: List[str] = []
            if self.git_branch:
                git_lines.append(f"branch: {self.git_branch}")
            if self.git_status:
                git_lines.append(f"status:\n{self.git_status}")
            if self.recent_commits:
                git_lines.append(f"recent_commits:\n{self.recent_commits}")
            sections.append("[Git State]\n" + "\n".join(git_lines))

        if self.directory_tree:
            sections.append(f"[Workspace Tree]\n{self.directory_tree}")
        if self.open_tabs:
            sections.append("[Open Tabs]\n" + ", ".join(self.open_tabs))
        if self.active_file:
            sections.append(f"[Active File]\n{self.active_file}")
        if self.diagnostics:
            sections.append(f"[Diagnostics]\n{self.diagnostics}")
        if self.active_buffer:
            sections.append(f"[Active Buffer]\n{self.active_buffer}")
        if self.unsaved_buffers:
            buf_blocks = [f"--- {p} ---\n{c}" for p, c in self.unsaved_buffers]
            sections.append("[Unsaved Buffers]\n" + "\n\n".join(buf_blocks))
        if self.retrieved_files:
            file_blocks = [f"--- {p} ---\n{c}" for p, c in self.retrieved_files]
            sections.append("[Retrieved Files]\n" + "\n\n".join(file_blocks))
        if self.memories:
            mem_lines = [f"- {m.strip()}" for m in self.memories if (m or "").strip()]
            if mem_lines:
                sections.append("[Relevant Memory]\n" + "\n".join(mem_lines))
        if self.user_context and self.user_context.strip():
            sections.append(f"[User Context]\n{self.user_context.strip()}")
        if self.mid_session_delta and self.mid_session_delta.strip():
            sections.append(f"[Mid-Session Updates]\n{self.mid_session_delta.strip()}")
        if self.extra:
            for k in sorted(self.extra.keys()):
                v = (self.extra[k] or "").strip()
                if v:
                    sections.append(f"[{k}]\n{v}")

        rendered = "\n\n".join(sections).strip()
        return redact_secrets(rendered) if rendered else ""


@dataclass(frozen=True)
class FrozenSessionSpec:
    """Session-frozen parameters calibrated from official cache-invalidation docs."""

    session_id: str
    provider_id: str
    model_id: str
    tools_hash: str
    system_hash: str
    stable_context_hash: str
    thinking_enabled: Optional[bool] = None
    thinking_budget_tokens: Optional[int] = None
    reasoning_effort: Optional[str] = None
    temperature: Optional[float] = None
    tool_choice: Optional[str] = None

    def diff_invalidators(self, current: "FrozenSessionSpec") -> List[str]:
        """Return documented settings that changed vs the frozen session spec."""
        spec = get_provider_cache_spec(self.provider_id)
        changes: List[str] = []
        if current.tools_hash != self.tools_hash:
            changes.append("tools")
        if current.system_hash != self.system_hash or current.stable_context_hash != self.stable_context_hash:
            changes.append("system")
        if current.model_id != self.model_id:
            changes.append("model")
        if current.thinking_enabled != self.thinking_enabled:
            changes.append("thinking_enabled")
        if current.thinking_budget_tokens != self.thinking_budget_tokens:
            changes.append("thinking_budget_tokens")
        if current.reasoning_effort != self.reasoning_effort:
            changes.append("output_config.effort")
        if current.tool_choice != self.tool_choice:
            changes.append("tool_choice")
        # Include any provider-documented metadata note cleanly
        return [c for c in changes if c in spec.cache_invalidators or c in ("tools", "system", "model")]


@dataclass
class PromptBundle:
    """Built canonical request in fixed wire order `[tools] -> [system] -> [stable_context] -> [history] -> [new_turn]`."""

    tools: List[Any]
    tools_serialized: str
    system: str
    stable_context: str
    history: List[Dict[str, Any]]
    new_turn_user: Any
    segment_hashes: Dict[str, str]
    prefix_bytes: str
    volatile_tail_rendered: str = ""

    @property
    def combined_system_prompt(self) -> str:
        if self.system and self.stable_context:
            return f"{self.system}\n\n{self.stable_context}"
        return self.system or self.stable_context

    def to_dict_messages(self, include_system: bool = True) -> List[Dict[str, Any]]:
        msgs: List[Dict[str, Any]] = []
        sys_txt = self.combined_system_prompt
        if include_system and sys_txt:
            msgs.append({"role": "system", "content": sys_txt})
        for h in self.history:
            msgs.append(dict(h))
        if self.new_turn_user is not None:
            msgs.append({"role": "user", "content": self.new_turn_user})
        return msgs

    def to_langchain_messages(self, include_system: bool = True) -> List[Any]:
        from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage

        msgs: List[Any] = []
        sys_txt = self.combined_system_prompt
        if include_system and sys_txt:
            msgs.append(SystemMessage(content=sys_txt))
        for h in self.history:
            role = h.get("role", "user")
            content = h.get("content", "")
            if role == "assistant":
                kw: Dict[str, Any] = {"content": content}
                if h.get("tool_calls"):
                    kw["tool_calls"] = h["tool_calls"]
                msgs.append(AIMessage(**kw))
            elif role == "tool":
                msgs.append(ToolMessage(content=str(content), tool_call_id=str(h.get("tool_call_id") or "")))
            else:
                msgs.append(HumanMessage(content=content))
        if self.new_turn_user is not None:
            msgs.append(HumanMessage(content=self.new_turn_user))
        return msgs


class PromptBuilder:
    """Single deterministic builder assembling every LLM call in static-first / volatile-last order."""

    @staticmethod
    def build(
        *,
        system: str = "",
        stable_context: str = "",
        tools: Optional[Sequence[Any]] = None,
        history: Optional[Union[AppendOnlyHistory, Sequence[Any]]] = None,
        user_input: Union[str, List[Dict[str, Any]], None] = "",
        volatile_context: Optional[VolatileContext] = None,
        strict_secret_check: bool = True,
    ) -> PromptBundle:
        static_sys = (system or "").strip()
        static_ctx = (stable_context or "").strip()

        if strict_secret_check and (has_secret_material(static_sys) or has_secret_material(static_ctx)):
            raise ValueError("Secret material must never be placed in cached system or stable_context prefix (Rule 6).")

        sorted_tools = sort_tools_deterministically(tools)
        tools_serialized = serialize_tools_deterministically(sorted_tools)

        if isinstance(history, AppendOnlyHistory):
            hist_msgs = history.snapshot()
        else:
            hist_tmp = AppendOnlyHistory(history or [])
            hist_msgs = hist_tmp.snapshot()

        volatile_text = volatile_context.render() if volatile_context else ""

        new_turn_content: Any
        if user_input is None and not volatile_text:
            new_turn_content = None
        elif isinstance(user_input, list):
            parts = list(user_input)
            if volatile_text:
                parts.append({"type": "text", "text": f"<turn_context>\n{volatile_text}\n</turn_context>"})
            new_turn_content = parts
        else:
            base_user = str(user_input or "").strip()
            if base_user and volatile_text:
                new_turn_content = f"{base_user}\n\n<turn_context>\n{volatile_text}\n</turn_context>"
            elif volatile_text:
                new_turn_content = f"<turn_context>\n{volatile_text}\n</turn_context>"
            else:
                new_turn_content = base_user

        hist_json = json.dumps(hist_msgs, sort_keys=True, ensure_ascii=False)
        seg_hashes = {
            "tools": _sha256(tools_serialized),
            "system": _sha256(static_sys),
            "stable_context": _sha256(static_ctx),
            "history_prefix": _sha256(hist_json),
            "new_turn": _sha256(_content_to_text(new_turn_content)),
        }

        combined_sys = f"{static_sys}\n\n{static_ctx}" if (static_sys and static_ctx) else (static_sys or static_ctx)
        prefix_blob = "\n---\n".join(
            [
                f"TOOLS:{tools_serialized}",
                f"[system]\n{combined_sys}",
                *[f"[{m.get('role', 'user')}]\n{_content_to_text(m.get('content', ''))}" for m in hist_msgs],
            ]
        )

        return PromptBundle(
            tools=sorted_tools,
            tools_serialized=tools_serialized,
            system=static_sys,
            stable_context=static_ctx,
            history=hist_msgs,
            new_turn_user=new_turn_content,
            segment_hashes=seg_hashes,
            prefix_bytes=prefix_blob,
            volatile_tail_rendered=volatile_text,
        )

    @staticmethod
    def freeze_session(
        *,
        session_id: str,
        provider_id: str,
        model_id: str,
        bundle: PromptBundle,
        thinking_enabled: Optional[bool] = None,
        thinking_budget_tokens: Optional[int] = None,
        reasoning_effort: Optional[str] = None,
        temperature: Optional[float] = None,
        tool_choice: Optional[str] = None,
    ) -> FrozenSessionSpec:
        return FrozenSessionSpec(
            session_id=session_id,
            provider_id=provider_id,
            model_id=model_id,
            tools_hash=bundle.segment_hashes["tools"],
            system_hash=bundle.segment_hashes["system"],
            stable_context_hash=bundle.segment_hashes["stable_context"],
            thinking_enabled=thinking_enabled,
            thinking_budget_tokens=thinking_budget_tokens,
            reasoning_effort=reasoning_effort,
            temperature=temperature,
            tool_choice=tool_choice,
        )
