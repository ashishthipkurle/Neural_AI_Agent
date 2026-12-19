"""
Demonstration Recorder (`recorder.py`) — Show-Me Automation Builder for Vayu.

Captures a user's real manual desktop demonstration (mouse clicks, double-clicks,
right-clicks, coalesced text input, hotkeys/special keys, and scrolls), enriches
click targets off-hook with local UIA / crop-OCR labels, scrubs sensitive text,
and compiles the demonstration directly into a runnable DAG workflow saved in
`WorkflowStore` (`computer_use_step` nodes).
"""

from __future__ import annotations

import logging
import queue
import re
import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple

from agent.computer_use.capture_worker import get_active_window_info
from agent.computer_use.safety_policy import redact_sensitive_text

try:
    from pynput import keyboard as _pynput_kb
    from pynput import mouse as _pynput_mouse

    PYNPUT_AVAILABLE = True
except ImportError:  # pragma: no cover
    _pynput_kb = None
    _pynput_mouse = None
    PYNPUT_AVAILABLE = False

try:
    import pytesseract

    PYTESSERACT_AVAILABLE = True
except ImportError:  # pragma: no cover
    pytesseract = None
    PYTESSERACT_AVAILABLE = False

logger = logging.getLogger("computer_use.recorder")

_SENSITIVE_FIELD_RE = re.compile(
    r"\b(?:password|passcode|pin\b|otp|cvv|secret|api\s*key|token)\b",
    re.IGNORECASE,
)

# Sutra / Overlay window titles that belong to our own control chrome and must
# not pollute recorded user automations (e.g., clicking "Stop" or "Save Auto").
_SELF_WINDOW_MARKERS = (
    "sutra overlay",
    "neural overlay",
    "sutra —",
    "sutra -",
)

_MODIFIER_KEY_MAP = {
    "ctrl_l": "ctrl",
    "ctrl_r": "ctrl",
    "ctrl": "ctrl",
    "control_l": "ctrl",
    "control_r": "ctrl",
    "alt_l": "alt",
    "alt_r": "alt",
    "alt_gr": "alt",
    "alt": "alt",
    "shift_l": "shift",
    "shift_r": "shift",
    "shift": "shift",
    "cmd": "win",
    "cmd_l": "win",
    "cmd_r": "win",
    "super_l": "win",
    "super_r": "win",
}

_SPECIAL_KEY_NAMES = {
    "enter",
    "return",
    "tab",
    "escape",
    "esc",
    "backspace",
    "delete",
    "space",
    "up",
    "down",
    "left",
    "right",
    "home",
    "end",
    "page_up",
    "page_down",
    "insert",
    "f1",
    "f2",
    "f3",
    "f4",
    "f5",
    "f6",
    "f7",
    "f8",
    "f9",
    "f10",
    "f11",
    "f12",
}


def _normalize_pynput_key(key: Any) -> Tuple[Optional[str], Optional[str], bool]:
    """Return (char_if_printable, special_key_name, is_modifier)."""
    if hasattr(key, "char") and key.char is not None:
        ch = str(key.char)
        if ch and ord(ch) >= 32:
            return ch, ch.lower(), False
        # Control characters such as Ctrl+C produce ord < 32
        if ch and 1 <= ord(ch) <= 26:
            letter = chr(ord(ch) + 96)
            return None, letter, False
    name = str(getattr(key, "name", "") or str(key).replace("Key.", "")).strip().lower()
    if name in _MODIFIER_KEY_MAP:
        return None, _MODIFIER_KEY_MAP[name], True
    if name == "return":
        name = "enter"
    elif name == "esc":
        name = "escape"
    return None, name or None, False


@dataclass
class RecordedStep:
    """Single captured action inside a manual user demonstration."""

    step_id: str
    seq: int
    action_type: str  # click | double_click | right_click | type_text | press_key | hotkey | scroll
    params: Dict[str, Any] = field(default_factory=dict)
    target_label: str = ""
    window_title: str = ""
    process_name: str = ""
    timestamp_utc: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    redacted: bool = False
    _mono: float = field(default_factory=time.monotonic, repr=False)

    def human_label(self) -> str:
        act = self.action_type
        if act in ("click", "double_click", "right_click"):
            verb = "Double-Click" if act == "double_click" else ("Right-Click" if act == "right_click" else "Click")
            if self.target_label:
                return f"{verb} '{self.target_label[:28]}'"
            x, y = self.params.get("x", 0), self.params.get("y", 0)
            return f"{verb} ({x}, {y})"
        if act == "type_text":
            txt = str(self.params.get("text") or "")
            if self.redacted:
                return "Type [Protected Text]"
            return f"Type '{txt[:22]}'"
        if act == "hotkey":
            keys = self.params.get("keys") or []
            return f"Hotkey {'+'.join(str(k) for k in keys)}"
        if act == "press_key":
            return f"Press {self.params.get('key', 'enter')}"
        if act == "scroll":
            return f"Scroll {self.params.get('direction', 'down')} x{self.params.get('clicks', 3)}"
        return act.replace("_", " ").title()

    def to_dict(self) -> Dict[str, Any]:
        return {
            "step_id": self.step_id,
            "seq": self.seq,
            "action_type": self.action_type,
            "params": dict(self.params),
            "target_label": self.target_label,
            "window_title": self.window_title,
            "process_name": self.process_name,
            "label": self.human_label(),
            "timestamp_utc": self.timestamp_utc,
            "redacted": self.redacted,
        }


def _compile_steps_to_dag(
    steps: List[RecordedStep],
    *,
    name: str = "",
    description: str = "",
) -> Tuple[str, str, List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Build WorkflowStore-compatible DAG nodes & edges from recorded steps."""
    ts_short = datetime.now().strftime("%b %d %H:%M")
    first_app = ""
    for st in steps:
        if st.process_name:
            first_app = st.process_name.replace(".exe", "")
            break
    wf_name = (name or "").strip() or (
        f"Vayu Auto ({first_app} · {len(steps)} steps · {ts_short})"
        if first_app
        else f"Vayu Auto ({len(steps)} steps · {ts_short})"
    )
    wf_desc = (description or "").strip() or (
        f"Auto-recorded from manual user demonstration ({len(steps)} desktop actions)."
    )

    nodes: List[Dict[str, Any]] = [
        {
            "id": "trigger_1",
            "type": "trigger",
            "tool_id": "trigger_event",
            "label": "Manual / Vayu Trigger",
            "subtitle": "Recorded demonstration start",
            "icon": "Zap",
            "category": "Triggers",
            "x": 80,
            "y": 140,
            "color": "amber",
            "config": {
                "event_type": "manual",
                "source": "vayu_demo_recorder",
                "tags": ["recorded", "vayu"],
            },
        }
    ]
    edges: List[Dict[str, Any]] = []
    prev_id = "trigger_1"

    for idx, st in enumerate(steps, start=1):
        node_id = f"step_{idx}"
        subtitle = st.window_title[:36] if st.window_title else (st.process_name or "Desktop action")
        nodes.append(
            {
                "id": node_id,
                "type": "action",
                "tool_id": "computer_use_step",
                "label": st.human_label(),
                "subtitle": subtitle,
                "icon": "Compass",
                "category": "Agents",
                "x": 80 + idx * 270,
                "y": 140,
                "color": "violet",
                "config": {
                    "action_type": st.action_type,
                    "params": dict(st.params),
                    "target_label": st.target_label,
                    "window_title": st.window_title,
                    "process_name": st.process_name,
                    "settle_ms": 350,
                },
            }
        )
        edges.append(
            {
                "id": f"e_{prev_id}_{node_id}",
                "from": prev_id,
                "to": node_id,
                "fromPort": "out",
                "toPort": "in",
            }
        )
        prev_id = node_id

    return wf_name, wf_desc, nodes, edges


class DemonstrationRecorder:
    """
    Records manual desktop demonstrations off-hook and compiles them into
    executable `WorkflowStore` workflows (`computer_use_step`).
    """

    def __init__(
        self,
        *,
        capture_worker: Any = None,
        memory_bridge: Any = None,
        on_state_change: Optional[Callable[[Dict[str, Any]], None]] = None,
        self_pid: Optional[int] = None,
    ) -> None:
        self._lock = threading.RLock()
        self._capture = capture_worker
        self._memory = memory_bridge
        self._on_state_change = on_state_change
        self._self_pid = self_pid

        self._recording: bool = False
        self._objective_hint: str = ""
        self._started_at: str = ""
        self._steps: List[RecordedStep] = []
        self._last_saved_workflow: Optional[Dict[str, Any]] = None

        # Typing & modifier tracking
        self._typing_chars: List[str] = []
        self._typing_window: Tuple[str, str] = ("", "")
        self._typing_sensitive: bool = False
        self._typing_last_mono: float = 0.0
        self._active_modifiers: set[str] = set()
        self._last_clicked_field_sensitive: bool = False

        # Background label enrichment queue (never blocks OS mouse hook)
        self._enrich_queue: queue.Queue[Optional[Tuple[str, int, int, str, str, Any]]] = queue.Queue(maxsize=64)
        self._enrich_thread: Optional[threading.Thread] = None
        self._stop_event = threading.Event()

        self._mouse_listener: Any = None
        self._kb_listener: Any = None
        self._idle_flush_timer: Optional[threading.Timer] = None

    @property
    def is_recording(self) -> bool:
        with self._lock:
            return self._recording

    def get_status(self) -> Dict[str, Any]:
        with self._lock:
            return {
                "recording": self._recording,
                "objective": self._objective_hint,
                "started_at": self._started_at,
                "step_count": len(self._steps),
                "steps": [s.to_dict() for s in self._steps[-40:]],
                "last_saved_workflow": dict(self._last_saved_workflow) if self._last_saved_workflow else None,
                "hooks_available": PYNPUT_AVAILABLE,
            }

    def start(self, *, objective: str = "", start_hooks: bool = True) -> Dict[str, Any]:
        """Begin recording a fresh user demonstration."""
        with self._lock:
            if self._recording:
                return self.get_status()
            self._recording = True
            self._objective_hint = (objective or "").strip()
            self._started_at = datetime.now(timezone.utc).isoformat()
            self._steps.clear()
            self._typing_chars.clear()
            self._active_modifiers.clear()
            self._typing_sensitive = False
            self._last_clicked_field_sensitive = False
            self._stop_event.clear()

        self._start_enrichment_worker()
        if start_hooks and PYNPUT_AVAILABLE:
            self._start_hooks()

        st = self.get_status()
        self._emit_state(st)
        return st

    def stop(
        self,
        *,
        name: str = "",
        description: str = "",
        save: bool = True,
        store: Any = None,
    ) -> Dict[str, Any]:
        """Stop recording, flush buffered keystrokes, and optionally compile & save workflow."""
        self._flush_typing_buffer()
        self._cancel_flush_timer()
        self._stop_hooks()

        with self._lock:
            was_recording = self._recording
            self._recording = False
            obj_hint = self._objective_hint
            steps_copy = list(self._steps)

        # Let any fast queued enrichment finish briefly (up to 450ms) before saving
        if was_recording:
            deadline = time.monotonic() + 0.45
            while not self._enrich_queue.empty() and time.monotonic() < deadline:
                time.sleep(0.03)
        self._stop_enrichment_worker()

        saved_wf: Optional[Dict[str, Any]] = None
        if save and steps_copy:
            saved_wf = self.compile_to_workflow(
                name=name or obj_hint,
                description=description,
                save=True,
                store=store,
            )

        with self._lock:
            if saved_wf and saved_wf.get("saved"):
                self._last_saved_workflow = saved_wf
            st = self.get_status()

        st["saved_workflow"] = saved_wf
        self._emit_state(st)
        return st

    def record_synthetic_step(
        self,
        action_type: str,
        params: Optional[Dict[str, Any]] = None,
        *,
        target_label: str = "",
        window_title: str = "",
        process_name: str = "",
    ) -> Dict[str, Any]:
        """Programmatically append a step (useful for tests & hybrid recording)."""
        p = dict(params or {})
        redacted = False
        if action_type == "type_text" and "text" in p:
            raw_txt = str(p["text"])
            scrubbed = redact_sensitive_text(raw_txt)
            if scrubbed != raw_txt or _SENSITIVE_FIELD_RE.search(f"{window_title} {target_label}"):
                p["text"] = "[REDACTED_INPUT]" if _SENSITIVE_FIELD_RE.search(f"{window_title} {target_label}") else scrubbed
                redacted = True

        with self._lock:
            step = RecordedStep(
                step_id=uuid.uuid4().hex[:10],
                seq=len(self._steps) + 1,
                action_type=action_type,
                params=p,
                target_label=target_label.strip(),
                window_title=window_title.strip(),
                process_name=process_name.strip(),
                redacted=redacted,
            )
            self._steps.append(step)
            st = self.get_status()
        self._emit_state(st)
        return step.to_dict()

    def compile_to_workflow(
        self,
        *,
        name: str = "",
        description: str = "",
        save: bool = True,
        store: Any = None,
    ) -> Dict[str, Any]:
        """Compile recorded steps into a WorkflowStore DAG & record pattern in MemoryBridge."""
        self._flush_typing_buffer()
        with self._lock:
            steps = list(self._steps)
            obj_hint = self._objective_hint

        if not steps:
            return {"ok": False, "saved": False, "reason": "No demonstration steps recorded.", "nodes": [], "edges": []}

        wf_name, wf_desc, nodes, edges = _compile_steps_to_dag(
            steps,
            name=name or obj_hint,
            description=description,
        )

        workflow_id: Optional[str] = None
        if save:
            try:
                if store is None:
                    from agent.workflow.workflow_store import WorkflowStore

                    store = WorkflowStore()
                created = store.create_workflow(
                    name=wf_name,
                    nodes=nodes,
                    edges=edges,
                    description=wf_desc,
                    config={
                        "source": "vayu_demo_recorder",
                        "tags": ["recorded", "vayu", "desktop"],
                        "step_count": len(steps),
                    },
                )
                workflow_id = created.get("id")
            except Exception as e:
                logger.warning("Failed to save compiled demonstration workflow: %s", e)
                return {
                    "ok": False,
                    "saved": False,
                    "error": str(e),
                    "name": wf_name,
                    "nodes": nodes,
                    "edges": edges,
                }

        # Mirror abstract workflow pattern into Indra KnowledgeGraph/LTM cleanly
        if self._memory is not None and steps:
            try:
                first = steps[0]
                self._memory.record_verified_workflow(
                    objective=wf_name,
                    process_name=first.process_name or "Desktop",
                    window_title=first.window_title or wf_name,
                    executed_steps=[st.to_dict() for st in steps],
                )
            except Exception:
                pass

        return {
            "ok": True,
            "saved": bool(workflow_id),
            "workflow_id": workflow_id,
            "name": wf_name,
            "description": wf_desc,
            "step_count": len(steps),
            "nodes": nodes,
            "edges": edges,
        }

    # ── Hooks & Coalescing Internals ──

    def _emit_state(self, status_payload: Dict[str, Any]) -> None:
        cb = self._on_state_change
        if cb is not None:
            try:
                cb(status_payload)
            except Exception:
                pass

    def _is_self_window(self, win: Any) -> bool:
        if win is None:
            return False
        if self._self_pid and getattr(win, "pid", None) == self._self_pid:
            return True
        title_l = str(getattr(win, "title", "") or "").lower()
        return any(m in title_l for m in _SELF_WINDOW_MARKERS)

    def _current_window_tuple(self) -> Tuple[str, str, bool]:
        try:
            win = get_active_window_info(check_responding=False)
            if win is None:
                return "", "", False
            if self._is_self_window(win):
                return win.title, win.process_name, True
            return win.title, win.process_name, False
        except Exception:
            return "", "", False

    def _start_hooks(self) -> None:
        if not PYNPUT_AVAILABLE:
            return
        try:
            if self._mouse_listener is None:
                self._mouse_listener = _pynput_mouse.Listener(
                    on_click=self._on_mouse_click,
                    on_scroll=self._on_mouse_scroll,
                )
                self._mouse_listener.daemon = True
                self._mouse_listener.start()
            if self._kb_listener is None:
                self._kb_listener = _pynput_kb.Listener(
                    on_press=self._on_key_press,
                    on_release=self._on_key_release,
                )
                self._kb_listener.daemon = True
                self._kb_listener.start()
        except Exception as e:
            logger.warning("DemonstrationRecorder failed to start pynput hooks: %s", e)

    def _stop_hooks(self) -> None:
        for attr in ("_mouse_listener", "_kb_listener"):
            listener = getattr(self, attr, None)
            if listener is not None:
                try:
                    listener.stop()
                except Exception:
                    pass
                setattr(self, attr, None)

    def _start_enrichment_worker(self) -> None:
        if self._enrich_thread is not None and self._enrich_thread.is_alive():
            return
        self._stop_event.clear()
        self._enrich_thread = threading.Thread(
            target=self._enrichment_loop,
            name="vayu-demo-enricher",
            daemon=True,
        )
        self._enrich_thread.start()

    def _stop_enrichment_worker(self) -> None:
        self._stop_event.set()
        try:
            self._enrich_queue.put_nowait(None)
        except Exception:
            pass
        if self._enrich_thread is not None:
            self._enrich_thread.join(timeout=0.5)
            self._enrich_thread = None

    def _on_mouse_click(self, x: int, y: int, button: Any, pressed: bool) -> None:
        if not pressed or not self.is_recording:
            return
        win_title, proc_name, is_self = self._current_window_tuple()
        if is_self:
            return

        # Flush any typed text before recording the next click
        self._flush_typing_buffer()

        btn_name = str(getattr(button, "name", "") or str(button).replace("Button.", "")).lower() or "left"
        if btn_name == "right":
            act_type = "right_click"
        elif btn_name == "middle":
            act_type = "middle_click"
        else:
            act_type = "click"

        ix, iy = int(x), int(y)
        now = time.monotonic()

        with self._lock:
            # Coalesce rapid left double-click on same pixel cluster
            if (
                act_type == "click"
                and self._steps
                and self._steps[-1].action_type == "click"
                and (now - self._steps[-1]._mono) <= 0.48
                and abs(int(self._steps[-1].params.get("x", -999)) - ix) <= 6
                and abs(int(self._steps[-1].params.get("y", -999)) - iy) <= 6
            ):
                self._steps[-1].action_type = "double_click"
                self._steps[-1]._mono = now
                self._emit_state(self.get_status())
                return

            step_id = uuid.uuid4().hex[:10]
            self._last_clicked_field_sensitive = bool(_SENSITIVE_FIELD_RE.search(win_title))
            step = RecordedStep(
                step_id=step_id,
                seq=len(self._steps) + 1,
                action_type=act_type,
                params={"x": ix, "y": iy, "button": btn_name},
                target_label="",
                window_title=win_title,
                process_name=proc_name,
            )
            self._steps.append(step)

        # Grab frame reference cleanly (no blocking encode) and enrich off-hook
        frame = self._capture.get_latest_frame() if self._capture is not None else None
        try:
            self._enrich_queue.put_nowait((step_id, ix, iy, win_title, proc_name, frame))
        except queue.Full:
            pass
        self._emit_state(self.get_status())

    def _on_mouse_scroll(self, x: int, y: int, dx: int, dy: int) -> None:
        if not self.is_recording:
            return
        win_title, proc_name, is_self = self._current_window_tuple()
        if is_self:
            return
        self._flush_typing_buffer()

        if dy == 0 and dx == 0:
            return
        if dy != 0:
            direction = "up" if dy > 0 else "down"
            clicks = abs(int(dy))
        else:
            direction = "right" if dx > 0 else "left"
            clicks = abs(int(dx))

        now = time.monotonic()
        with self._lock:
            if (
                self._steps
                and self._steps[-1].action_type == "scroll"
                and self._steps[-1].params.get("direction") == direction
                and (now - self._steps[-1]._mono) <= 0.65
            ):
                self._steps[-1].params["clicks"] = int(self._steps[-1].params.get("clicks", 1)) + max(1, clicks)
                self._steps[-1]._mono = now
                self._emit_state(self.get_status())
                return

            step = RecordedStep(
                step_id=uuid.uuid4().hex[:10],
                seq=len(self._steps) + 1,
                action_type="scroll",
                params={"direction": direction, "clicks": max(1, clicks), "x": int(x), "y": int(y)},
                window_title=win_title,
                process_name=proc_name,
            )
            self._steps.append(step)
        self._emit_state(self.get_status())

    def _on_key_press(self, key: Any) -> None:
        if not self.is_recording:
            return
        ch, special, is_mod = _normalize_pynput_key(key)
        if is_mod and special:
            with self._lock:
                self._active_modifiers.add(special)
            return

        win_title, proc_name, is_self = self._current_window_tuple()
        if is_self:
            return

        with self._lock:
            mods = sorted(self._active_modifiers)
        non_shift_mods = [m for m in mods if m != "shift"]

        # Hotkey combination (e.g. ctrl+c, alt+tab, win+r)
        if non_shift_mods and special:
            self._flush_typing_buffer()
            combo = mods + ([special] if special not in mods else [])
            with self._lock:
                step = RecordedStep(
                    step_id=uuid.uuid4().hex[:10],
                    seq=len(self._steps) + 1,
                    action_type="hotkey",
                    params={"keys": combo},
                    window_title=win_title,
                    process_name=proc_name,
                )
                self._steps.append(step)
            self._emit_state(self.get_status())
            return

        # Printable character buffered into coalesced type_text
        if ch is not None and not non_shift_mods:
            with self._lock:
                prev_win = self._typing_window
                if self._typing_chars and prev_win != (win_title, proc_name):
                    # Active window changed mid-typing -> flush previous string first
                    self._flush_typing_buffer_locked()
                self._typing_chars.append(ch)
                self._typing_window = (win_title, proc_name)
                self._typing_last_mono = time.monotonic()
                if self._last_clicked_field_sensitive or _SENSITIVE_FIELD_RE.search(win_title):
                    self._typing_sensitive = True
            self._schedule_idle_flush()
            return

        # Named special key (enter, tab, escape, arrows, F-keys, backspace)
        if special and special in _SPECIAL_KEY_NAMES:
            # Allow backspace to edit in-flight buffer instead of noisy extra steps
            if special == "backspace":
                with self._lock:
                    if self._typing_chars:
                        self._typing_chars.pop()
                        return
            self._flush_typing_buffer()
            with self._lock:
                step = RecordedStep(
                    step_id=uuid.uuid4().hex[:10],
                    seq=len(self._steps) + 1,
                    action_type="press_key",
                    params={"key": special, "presses": 1},
                    window_title=win_title,
                    process_name=proc_name,
                )
                self._steps.append(step)
            self._emit_state(self.get_status())

    def _on_key_release(self, key: Any) -> None:
        _, special, is_mod = _normalize_pynput_key(key)
        if is_mod and special:
            with self._lock:
                self._active_modifiers.discard(special)

    def _schedule_idle_flush(self) -> None:
        self._cancel_flush_timer()
        timer = threading.Timer(1.3, self._flush_typing_buffer)
        timer.daemon = True
        with self._lock:
            self._idle_flush_timer = timer
        timer.start()

    def _cancel_flush_timer(self) -> None:
        with self._lock:
            if self._idle_flush_timer is not None:
                try:
                    self._idle_flush_timer.cancel()
                except Exception:
                    pass
                self._idle_flush_timer = None

    def _flush_typing_buffer(self) -> None:
        with self._lock:
            changed = self._flush_typing_buffer_locked()
        if changed:
            self._emit_state(self.get_status())

    def _flush_typing_buffer_locked(self) -> bool:
        if not self._typing_chars:
            return False
        raw_text = "".join(self._typing_chars)
        win_title, proc_name = self._typing_window
        is_sensitive = self._typing_sensitive or bool(_SENSITIVE_FIELD_RE.search(win_title))
        self._typing_chars.clear()
        self._typing_sensitive = False

        scrubbed = redact_sensitive_text(raw_text)
        redacted = False
        if is_sensitive:
            text_out = "[REDACTED_INPUT]"
            redacted = True
        elif scrubbed != raw_text:
            text_out = scrubbed
            redacted = True
        else:
            text_out = raw_text

        step = RecordedStep(
            step_id=uuid.uuid4().hex[:10],
            seq=len(self._steps) + 1,
            action_type="type_text",
            params={"text": text_out},
            window_title=win_title,
            process_name=proc_name,
            redacted=redacted,
        )
        self._steps.append(step)
        return True

    def _enrichment_loop(self) -> None:
        """Off-hook worker annotating click targets with UIA / local ROI OCR text."""
        try:
            import pythoncom  # type: ignore

            pythoncom.CoInitialize()
        except Exception:
            pythoncom = None

        while not self._stop_event.is_set():
            try:
                item = self._enrich_queue.get(timeout=0.4)
            except queue.Empty:
                continue
            if item is None:
                break
            step_id, x, y, _win_title, _proc_name, frame = item
            label, is_pw = self._inspect_point_label(x, y, frame)
            if not label and not is_pw:
                continue
            with self._lock:
                if is_pw:
                    self._last_clicked_field_sensitive = True
                for st in self._steps:
                    if st.step_id == step_id:
                        if label:
                            st.target_label = redact_sensitive_text(label)[:56]
                        break
            self._emit_state(self.get_status())

        if pythoncom is not None:
            try:
                pythoncom.CoUninitialize()
            except Exception:
                pass

    def _inspect_point_label(self, x: int, y: int, frame: Any) -> Tuple[str, bool]:
        """Try UIA element under pointer first, then compact OCR crop around (x, y)."""
        is_password = False
        # 1) Fast Windows UIA element under point
        try:
            from pywinauto import Desktop  # type: ignore

            el = Desktop(backend="uia").from_point(int(x), int(y))
            if el is not None:
                ei = el.element_info
                try:
                    is_password = bool(el.iface_element.CurrentIsPassword)
                except Exception:
                    is_password = False
                name = str(getattr(ei, "name", "") or "").strip()
                if is_password or _SENSITIVE_FIELD_RE.search(name):
                    is_password = True
                if name and len(name) <= 64:
                    return name, is_password
        except Exception:
            pass

        # 2) Fast small ROI OCR around (x, y) if latest captured frame exists
        if frame is not None and PYTESSERACT_AVAILABLE and getattr(frame, "image_bgr", None) is not None:
            try:
                img = frame.image_bgr
                h, w = img.shape[:2]
                rx = int(x - getattr(frame, "origin_x", 0))
                ry = int(y - getattr(frame, "origin_y", 0))
                x1 = max(0, rx - 95)
                y1 = max(0, ry - 26)
                x2 = min(w, rx + 95)
                y2 = min(h, ry + 26)
                if x2 > x1 + 12 and y2 > y1 + 10:
                    crop = img[y1:y2, x1:x2]
                    txt = str(pytesseract.image_to_string(crop, config="--psm 7") or "").strip()
                    txt = re.sub(r"\s+", " ", txt)
                    if txt and 2 <= len(txt) <= 48:
                        return txt, is_password or bool(_SENSITIVE_FIELD_RE.search(txt))
            except Exception:
                pass

        return "", is_password
