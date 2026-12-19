"""
Computer Use Session Coordinator (`manager.py`).

Unifies capture, physical input, hardware user takeover, mode safety,
latency tracking, and real backend activity timeline without tight coupling
to any specific LLM provider.
"""

from __future__ import annotations

import asyncio
import logging
import re
import threading
import time
import uuid
from collections import deque
from datetime import datetime, timezone
from typing import Any, Deque, Dict, List, Optional

from agent.computer_use.action_verifier import ActionVerifier, VerificationOutcome
from agent.computer_use.app_notes import AppNotesStore, parse_app_note_command
from agent.computer_use.capture_worker import (
    DesktopCaptureWorker,
    get_active_window_info,
    list_monitors,
    list_windows,
)
from agent.computer_use.diagnostics import LatencyDiagnostics
from agent.computer_use.freefall_brain import FreefallScreenAgent, parse_open_and_snap, parse_snap_command
from agent.computer_use.grounding_engine import VisualGroundingEngine
from agent.computer_use.input_controller import (
    ComputerInputController,
    ControlModeViolation,
    UserTakeoverInterrupted,
    UserTakeoverMonitor,
)
from agent.computer_use.instant_commands import InstantCommandEngine
from agent.computer_use.memory_bridge import ComputerUseMemoryBridge
from agent.computer_use.models import (
    ActionState,
    ControlMode,
    CursorSpeedMode,
    GroundedTarget,
    TakeoverEvent,
)
from agent.computer_use.overlay_engine import OverlayEngine
from agent.computer_use.perception_worker import HybridPerceptionEngine, PerceivedScreenState
from agent.computer_use.planner import ComputerUsePlanner, PlannedStep
from agent.computer_use.recorder import DemonstrationRecorder
from agent.computer_use.safety_policy import SafetyPolicyEngine
from agent.computer_use.voice_collab import VoiceCollabController, VoiceInterruptKind, classify_voice_interrupt

logger = logging.getLogger("computer_use.manager")


class ComputerUseCoordinator:
    """Central runtime owner for desktop observation, input dispatch, and safety pause."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self.takeover = UserTakeoverMonitor(on_takeover=self._on_takeover_event)
        self.capture = DesktopCaptureWorker(fps=15.0, monitor_index=0, max_stream_width=1280, jpeg_quality=68)
        self.input = ComputerInputController(
            takeover_monitor=self.takeover,
            control_mode=ControlMode.ASSIST,
            speed_mode=CursorSpeedMode.NORMAL,
        )
        self.perception = HybridPerceptionEngine()
        self.grounding = VisualGroundingEngine()
        self.verifier = ActionVerifier()
        self.safety = SafetyPolicyEngine()
        self.memory = ComputerUseMemoryBridge()
        self.app_notes = AppNotesStore()
        self.planner = ComputerUsePlanner()
        self.planner.app_notes = self.app_notes
        self.instant = InstantCommandEngine()
        self.freefall = FreefallScreenAgent(self)
        self.overlay = OverlayEngine()
        self.voice_collab = VoiceCollabController()
        self.diagnostics = LatencyDiagnostics()
        self.recorder = DemonstrationRecorder(
            capture_worker=self.capture,
            memory_bridge=self.memory,
            on_state_change=self._on_recorder_state,
        )

        self._live_camera_frame_b64: Optional[str] = None
        self._live_camera_updated_at: float = 0.0
        self._live_camera_active: bool = False

        self._session_state: str = "stopped"  # stopped | observing | paused_user | emergency_stopped | acting | awaiting_approval
        self._current_objective: str = ""
        self._task_status: str = "idle"
        self._completed_steps: List[PlannedStep] = []
        self._current_step: Optional[PlannedStep] = None
        self._pending_steps: List[PlannedStep] = []
        self._pending_steer_instruction: Optional[str] = None
        self._prepared_early_action: Optional[Dict[str, Any]] = None
        self._approved_followup_actions: Dict[str, tuple[str, Dict[str, Any]]] = {}
        self._timeline: Deque[Dict[str, Any]] = deque(maxlen=150)
        self._action_history: Deque[Dict[str, Any]] = deque(maxlen=50)

        self._agent_ref: Any = None
        self._event_loop: Optional[asyncio.AbstractEventLoop] = None
        self._ws_manager: Any = None
        self._active_task_lock = threading.Lock()
        self._active_command_future: Any = None

    def bind_runtime(self, *, agent: Any = None, event_loop: Optional[asyncio.AbstractEventLoop] = None, ws_manager: Any = None) -> None:
        """Optionally attach NeuralAgent, FastAPI loop, and main WebSocket manager."""
        with self._lock:
            if agent is not None:
                self._agent_ref = agent
            if event_loop is not None:
                self._event_loop = event_loop
            if ws_manager is not None:
                self._ws_manager = ws_manager
        self.overlay.bind_ws(ws_manager=ws_manager, event_loop=event_loop)

    # ── Session Lifecycle ──

    def start_session(self, *, permission_granted: bool = True, fps: Optional[float] = None) -> Dict[str, Any]:
        """Grant screen permission and start continuous capture + pynput safety hooks."""
        stats = self.capture.start(permission_granted=permission_granted, fps=fps)
        hook_started = self.takeover.start()
        self.takeover.clear_interruption()
        with self._lock:
            self._session_state = "observing"
        res_detail = f"{stats.resolution[0]}x{stats.resolution[1]}" if stats.resolution[0] > 0 and stats.resolution[1] > 0 else ""
        self.overlay.set_status("observing", res_detail)
        self._append_timeline(
            "session_started",
            f"Continuous capture active ({stats.resolution[0]}x{stats.resolution[1] or '?'}) "
            f"[hooks={'on' if hook_started else 'off'}]",
        )
        self._broadcast_state()
        return self.get_status()

    def stop_session(self) -> Dict[str, Any]:
        """Stop capture, release input automation, scrub image buffers."""
        self.safety.cancel_all_pending()
        self.takeover.trigger_manual_stop(reason="manual_stop", detail="Session stopped by user")
        self.takeover.stop()
        self.capture.stop(clear_buffers=True)
        self.memory.clear_session_stm()
        self.overlay.clear_annotations()
        self.overlay.set_status("stopped")
        self._cancel_agent_runtime()
        with self._lock:
            self._session_state = "stopped"
            self._task_status = "idle"
            self._current_objective = ""
            self._completed_steps.clear()
            self._current_step = None
            self._pending_steps.clear()
            self._pending_steer_instruction = None
        self._append_timeline("session_stopped", "Capture stopped and temporary frame/STM buffers cleared")
        self._broadcast_state()
        return self.get_status()

    def pause_session(self, reason: str = "User requested pause") -> Dict[str, Any]:
        self.takeover.trigger_manual_stop(reason="manual_pause", detail=reason)
        with self._lock:
            if self.capture.is_running:
                self._session_state = "paused_user"
        self.overlay.set_status("paused", reason)
        self._append_timeline("paused", reason)
        self._broadcast_state()
        return self.get_status()

    def resume_session(self) -> Dict[str, Any]:
        """Clear user takeover flags and re-observe the desktop before continuing."""
        self.takeover.clear_interruption()
        if self._agent_ref is not None and hasattr(self._agent_ref, "clear_cancel"):
            try:
                self._agent_ref.clear_cancel()
            except Exception:
                pass
        prev_app = str(self.memory.stm.get_task_state("active_app") or "")
        observed_note = ""
        if self.capture.permission_granted:
            if not self.capture.is_running:
                self.capture.start(permission_granted=True)
            else:
                self.capture.capture_once(force_jpeg=True)
            obs = self.perceive_now(include_uia=True, include_ocr=False, include_cv=False)
            curr_win = (obs.get("active_window") or {}).get("title", "")
            if prev_app and curr_win and prev_app.lower() not in curr_win.lower():
                observed_note = f" (desktop changed while paused: now '{curr_win}')"
                self.memory.add_observation_summary(f"Desktop changed during pause -> {curr_win}")
            self.takeover.start()
            with self._lock:
                self._session_state = "observing"
            self.overlay.set_status("observing", "Resumed")
        else:
            with self._lock:
                self._session_state = "stopped"
            self.overlay.set_status("stopped")
        self._append_timeline("resumed", f"Desktop re-observed; automation ready{observed_note}")
        self._broadcast_state()
        return self.get_status()

    def emergency_stop(self, reason: str = "Emergency stop button pressed") -> Dict[str, Any]:
        """Immediately halt automation and cancel active agent tasks."""
        self.safety.cancel_all_pending()
        ev = self.takeover.trigger_manual_stop(reason="manual_stop", detail=reason)
        self._cancel_agent_runtime()
        with self._lock:
            self._session_state = "emergency_stopped"
            self._task_status = "stopped"
        self.overlay.clear_annotations()
        self.overlay.set_status("stopped", "Emergency stop")
        self._append_timeline("emergency_stop", ev.detail, metadata=ev.to_dict())
        self._broadcast_state()
        return self.get_status()

    def shutdown(self) -> None:
        try:
            self.takeover.stop()
        except Exception:
            pass
        try:
            self.capture.stop(clear_buffers=True)
        except Exception:
            pass
        try:
            self.perception.close()
        except Exception:
            pass
        try:
            self.recorder.stop(save=False)
        except Exception:
            pass
        with self._lock:
            self._live_camera_frame_b64 = None
            self._live_camera_active = False

    # ── Callbacks & State Sync ──

    def _on_takeover_event(self, ev: TakeoverEvent) -> None:
        self.diagnostics.record("user_interruption_ms", ev.latency_ms)
        self.safety.cancel_all_pending()
        self._cancel_agent_runtime()
        with self._lock:
            self._session_state = "emergency_stopped" if ev.reason in ("double_escape", "manual_stop") else "paused_user"
            if ev.reason in ("double_escape", "manual_stop"):
                self._task_status = "stopped"
            elif self._task_status == "running":
                self._task_status = "paused_user"
        self._append_timeline("user_takeover", f"{ev.reason}: {ev.detail}", metadata=ev.to_dict())
        self._broadcast_state()

    def _cancel_agent_runtime(self) -> None:
        if self._agent_ref is not None and hasattr(self._agent_ref, "request_cancel"):
            try:
                self._agent_ref.request_cancel()
            except Exception:
                pass

    def _append_timeline(self, kind: str, message: str, *, metadata: Optional[Dict[str, Any]] = None) -> None:
        entry = {
            "id": uuid.uuid4().hex[:10],
            "kind": kind,
            "message": message,
            "timestamp_utc": datetime.now(timezone.utc).isoformat(),
            "metadata": metadata or {},
        }
        with self._lock:
            self._timeline.append(entry)

    def _broadcast_event(self, payload: Dict[str, Any]) -> None:
        mgr = self._ws_manager
        loop = self._event_loop
        if mgr is None or loop is None or loop.is_closed():
            return
        try:
            asyncio.run_coroutine_threadsafe(mgr.broadcast(payload), loop)
        except Exception:
            pass

    def _broadcast_state(self) -> None:
        self._broadcast_event({"type": "computer_use_state", **self.get_status()})

    # ── Configuration ──

    def configure(
        self,
        *,
        control_mode: Optional[str] = None,
        speed_mode: Optional[str] = None,
        fps: Optional[float] = None,
        monitor_index: Optional[int] = None,
        target_hwnd: Optional[int] = None,
        clear_target_hwnd: bool = False,
        max_stream_width: Optional[int] = None,
        jpeg_quality: Optional[int] = None,
    ) -> Dict[str, Any]:
        if control_mode is not None:
            new_mode = self.input.set_control_mode(ControlMode(control_mode))
            self._append_timeline("mode_changed", f"Control mode set to {new_mode.value}")
        if speed_mode is not None:
            new_speed = self.input.set_speed_mode(CursorSpeedMode(speed_mode))
            self._append_timeline("speed_changed", f"Cursor speed set to {new_speed.value}")
        self.capture.configure(
            fps=fps,
            monitor_index=monitor_index,
            target_hwnd=target_hwnd,
            clear_target_hwnd=clear_target_hwnd,
            max_stream_width=max_stream_width,
            jpeg_quality=jpeg_quality,
        )
        self._broadcast_state()
        return self.get_status()

    # ── Direct Verified Action Dispatch (Phase 3 Baseline) ──

    def execute_action(
        self,
        action_type: str,
        params: Optional[Dict[str, Any]] = None,
        *,
        approved: bool = False,
        bypass_safety: bool = False,
        target_label: str = "",
        fast_dispatch: bool = False,
    ) -> Dict[str, Any]:
        """
        Execute a concrete mouse, keyboard, or window action synchronously with full
        lifecycle tracking (`CREATED -> VALIDATED -> AUTHORIZED -> DISPATCHED -> EXECUTING -> OBSERVED -> VERIFIED -> COMPLETED`).
        """
        params = dict(params or {})
        action_id = f"act-{uuid.uuid4().hex[:8]}"
        t0 = time.perf_counter()
        record: Dict[str, Any] = {
            "id": action_id,
            "action_type": action_type,
            "params": params,
            "state": ActionState.CREATED.value,
            "started_at": datetime.now(timezone.utc).isoformat(),
            "latency_ms": 0.0,
            "result": None,
            "error": None,
        }

        def _set_state(st: ActionState) -> None:
            record["state"] = st.value

        try:
            _set_state(ActionState.VALIDATED)
            mode = self.input.control_mode
            if mode == ControlMode.OBSERVE:
                _set_state(ActionState.BLOCKED)
                raise ControlModeViolation("Action blocked: switched to Observe-only mode.")
            if mode == ControlMode.ASSIST and not approved:
                _set_state(ActionState.NEEDS_USER_INPUT)
                record["error"] = "Approval required in Assist mode."
                with self._lock:
                    self._action_history.append(record)
                self._append_timeline("approval_needed", f"Assist mode awaiting approval for '{action_type}'", metadata=record)
                self._broadcast_state()
                return record

            # Deterministic SafetyPolicy gate (Spec Part M §28 — runs even if approved in Assist/Autonomous!)
            active_w = get_active_window_info(check_responding=False)
            safety_eval = self.safety.evaluate_proposed_action(
                action_type=action_type,
                params=params,
                target_label=target_label,
                window_title=active_w.title if active_w else "",
                process_name=active_w.process_name if active_w else "",
                objective=self._current_objective,
            )
            record["safety"] = safety_eval.to_dict()
            if safety_eval.requires_approval and not bypass_safety:
                req = self.safety.create_approval_request(
                    category=safety_eval.category,
                    action_type=action_type,
                    summary=f"{action_type}: {target_label or params.get('query') or params.get('text') or params}",
                    reason=safety_eval.reason,
                    params=params,
                    target_label=target_label or str(params.get("query") or ""),
                    window_title=active_w.title if active_w else "",
                )
                with self._lock:
                    self._approved_followup_actions[req.request_id] = (action_type, dict(params))
                _set_state(ActionState.NEEDS_USER_INPUT)
                record["approval_request"] = req.to_dict()
                record["error"] = safety_eval.reason
                with self._lock:
                    self._action_history.append(record)
                    if self.capture.is_running:
                        self._session_state = "awaiting_approval"
                self._append_timeline("approval_needed", f"Safety review required ({safety_eval.category.value}): {req.summary}", metadata=req.to_dict())
                self._broadcast_state()
                return record

            _set_state(ActionState.AUTHORIZED)
            pre_frame = self.capture.get_latest_frame() or self.capture.capture_once(force_jpeg=False)
            with self._lock:
                if self.capture.is_running:
                    self._session_state = "acting"
            _set_state(ActionState.DISPATCHED)
            _set_state(ActionState.EXECUTING)
            t_dispatch_start = time.perf_counter()

            result: Any = None
            act = action_type.strip().lower()
            allow = True
            if act == "move_to":
                tx, ty = int(params["x"]), int(params["y"])
                self.overlay.set_cursor_indicator(x=tx, y=ty, target_x=tx, target_y=ty, active=True)
                result = {"cursor": list(self.input.move_to(tx, ty, allow_in_assist=allow))}
            elif act == "move_relative":
                result = {"cursor": list(self.input.move_relative(int(params.get("dx", 0)), int(params.get("dy", 0)), allow_in_assist=allow))}
            elif act == "hover":
                hx, hy = int(params["x"]), int(params["y"])
                self._highlight_pointer_action(hx, hy, label=str(params.get("target_label") or target_label or "Hover"), bounds=params.get("bounds"))
                result = {"cursor": list(self.input.hover(hx, hy, float(params.get("settle_sec", 0.25)), allow_in_assist=allow))}
            elif act in ("click", "left_click", "double_click", "right_click", "middle_click"):
                x = params.get("x")
                y = params.get("y")
                if x is not None and y is not None:
                    self._highlight_pointer_action(
                        int(x),
                        int(y),
                        label=str(params.get("target_label") or target_label or act),
                        bounds=params.get("bounds"),
                    )
                button = "right" if act == "right_click" else ("middle" if act == "middle_click" else str(params.get("button", "left")))
                clicks = 2 if act == "double_click" else int(params.get("clicks", 1))
                pos = self.input.click(
                    int(x) if x is not None else None,
                    int(y) if y is not None else None,
                    button=button,
                    clicks=clicks,
                    allow_in_assist=allow,
                )
                result = {"cursor": list(pos)}
                self.overlay.add_annotation(kind="click", x1=int(pos[0]), y1=int(pos[1]), radius=24, duration_sec=1.6)
            elif act == "drag":
                result = {
                    "cursor": list(
                        self.input.drag(
                            int(params["start_x"]),
                            int(params["start_y"]),
                            int(params["end_x"]),
                            int(params["end_y"]),
                            button=str(params.get("button", "left")),
                            allow_in_assist=allow,
                        )
                    )
                }
            elif act == "scroll":
                self.input.scroll(
                    int(params.get("clicks", 3)),
                    direction=str(params.get("direction", "down")),
                    x=params.get("x"),
                    y=params.get("y"),
                    allow_in_assist=allow,
                )
                result = {"scrolled": params.get("direction", "down"), "clicks": int(params.get("clicks", 3))}
            elif act == "type_text":
                text = str(params.get("text", ""))
                self.input.type_text(text, allow_in_assist=allow)
                result = {"typed_chars": len(text)}
            elif act == "press_key":
                key = str(params.get("key", "enter"))
                self.input.press_key(key, presses=int(params.get("presses", 1)), allow_in_assist=allow)
                result = {"pressed": key}
            elif act == "hotkey":
                keys = params.get("keys", [])
                self.input.hotkey(keys, allow_in_assist=allow)
                result = {"hotkey": keys}
            elif act == "launch_app":
                result = self.input.launch_application(str(params.get("app", "")), args=params.get("args"), allow_in_assist=allow)
            elif act == "snap_window":
                snap_res = self.freefall._snap_target_window(
                    str(params.get("position") or "right"),
                    params.get("target") or None,
                    attempts=int(params.get("attempts", 4)),
                )
                if not snap_res.get("ok"):
                    raise LookupError(snap_res.get("error") or "Window snap failed")
                result = snap_res
            elif act == "activate_window":
                win = self.input.activate_window(
                    hwnd=int(params["hwnd"]) if params.get("hwnd") is not None else None,
                    title_contains=params.get("title"),
                    allow_in_assist=allow,
                )
                result = win.to_dict()
            elif act == "minimize_window":
                self.input.minimize_window(hwnd=params.get("hwnd"), allow_in_assist=allow)
                result = {"minimized": True}
            elif act == "maximize_window":
                self.input.maximize_window(hwnd=params.get("hwnd"), allow_in_assist=allow)
                result = {"maximized": True}
            elif act == "restore_window":
                self.input.restore_window(hwnd=params.get("hwnd"), allow_in_assist=allow)
                result = {"restored": True}
            elif act == "move_resize_window":
                self.input.move_resize_window(
                    params.get("hwnd"),
                    int(params.get("x", 0)),
                    int(params.get("y", 0)),
                    int(params.get("width", 1024)),
                    int(params.get("height", 768)),
                    allow_in_assist=allow,
                )
                result = {"moved_resized": True}
            elif act == "find_and_click":
                query = str(params.get("query") or params.get("target") or "").strip()
                if not query:
                    raise ValueError("find_and_click requires params.query")
                target, pre_frame, check_res = self._resolve_and_verify_target(query)
                if not target or not check_res.ok:
                    raise LookupError(check_res.reason if check_res else f"Target '{query}' not found.")
                cx, cy = target.center
                self._highlight_pointer_action(cx, cy, label=target.label, bounds=target.bounds)
                result = {
                    "target": target.to_dict(),
                    "recalculated": check_res.recalculated,
                    "cursor": list(
                        self.input.click(
                            cx,
                            cy,
                            button=str(params.get("button", "left")),
                            clicks=int(params.get("clicks", 1)),
                            allow_in_assist=allow,
                        )
                    ),
                }
                self.overlay.add_annotation(kind="click", x1=cx, y1=cy, radius=20, duration_sec=1.2)
                record["grounded_target"] = target.to_dict()
            elif act == "find_and_type":
                query = str(params.get("query") or params.get("target") or "").strip()
                text = str(params.get("text") or "")
                if not query:
                    raise ValueError("find_and_type requires params.query")
                target, pre_frame, check_res = self._resolve_and_verify_target(query)
                if not target or not check_res.ok:
                    raise LookupError(check_res.reason if check_res else f"Input target '{query}' not found.")
                cx, cy = target.center
                self.input.click(cx, cy, button="left", clicks=1, allow_in_assist=allow)
                self.input.type_text(text, allow_in_assist=allow)
                result = {
                    "target": target.to_dict(),
                    "typed_chars": len(text),
                }
                record["grounded_target"] = target.to_dict()
            elif act == "describe_screen":
                desc = self.describe_screen(
                    prompt=params.get("prompt"),
                    prefer_vlm=bool(params.get("prefer_vlm", True)),
                )
                result = desc
            else:
                raise ValueError(f"Unsupported action_type '{action_type}'.")

            # Post-action observation & verification (Spec Part P §32-33)
            self.diagnostics.record("action_dispatch_ms", (time.perf_counter() - t_dispatch_start) * 1000.0)
            if act not in ("describe_screen", "perceive", "screenshot", "move_to", "move_relative", "hover"):
                self.perception.invalidate_change_gate()
            if fast_dispatch:
                post_frame = self.capture.get_latest_frame() or pre_frame
                post_state = None
            else:
                time.sleep(0.08)
                post_frame = self.capture.capture_once(force_jpeg=True)
                post_state: Optional[PerceivedScreenState] = None
                if post_frame is not None and act in ("type_text", "find_and_type", "launch_app", "activate_window"):
                    post_state = self.perception.analyze_frame(post_frame, include_uia=True, include_ocr=True, include_cv=False, force=True)

            _set_state(ActionState.OBSERVED)
            pre_frame_ref = pre_frame if "pre_frame" in locals() else None
            grounded_ref: Optional[GroundedTarget] = locals().get("target")
            outcome = self.verifier.verify_outcome(
                action_type=act,
                params=params,
                pre_frame=pre_frame_ref,
                post_frame=post_frame,
                post_state=post_state,
                target=grounded_ref,
            )

            # Bounded focus-loss recovery: re-activate expected window cleanly without blind duplicate action
            if not outcome.verified and outcome.recovery_hint == "focus_lost" and grounded_ref and grounded_ref.window_hwnd:
                try:
                    self.input.activate_window(hwnd=grounded_ref.window_hwnd, allow_in_assist=allow)
                    self._append_timeline("recovery", f"Restored focus to window {grounded_ref.window_hwnd}")
                except Exception:
                    pass

            record["verification"] = outcome.to_dict()
            _set_state(ActionState.VERIFIED)
            _set_state(ActionState.COMPLETED)

            record["result"] = result
            if post_frame is not None:
                record["observed_window"] = post_frame.active_window_title
                record["observed_change_ratio"] = round(post_frame.change_ratio, 4)

            with self._lock:
                if self.capture.is_running and not self.takeover.is_interrupted():
                    self._session_state = "observing"
            self._append_timeline("action_completed", f"{action_type} completed", metadata=record)
        except UserTakeoverInterrupted as exc:
            _set_state(ActionState.CANCELLED)
            record["error"] = str(exc)
            self._append_timeline("action_cancelled", str(exc), metadata=record)
        except ControlModeViolation as exc:
            _set_state(ActionState.BLOCKED)
            record["error"] = str(exc)
            self._append_timeline("action_blocked", str(exc), metadata=record)
        except Exception as exc:
            _set_state(ActionState.FAILED)
            record["error"] = str(exc)
            self._append_timeline("action_failed", f"{action_type} failed: {exc}", metadata=record)
        finally:
            record["latency_ms"] = round((time.perf_counter() - t0) * 1000.0, 2)
            self.diagnostics.record("action_completion_ms", record["latency_ms"])
            with self._lock:
                self._action_history.append(record)
            self._broadcast_state()
        return record

    def approve_request(self, request_id: str, approved: bool, *, dispatch_if_standalone: bool = True) -> Dict[str, Any]:
        """Approve or reject a pending sensitive action review request."""
        req = self.safety.resolve_approval(request_id, approved)
        if req is None:
            raise KeyError(f"Approval request '{request_id}' not found.")

        self._append_timeline(
            "approval_resolved",
            f"{'Approved' if approved else 'Rejected'} sensitive action: {req.summary}",
            metadata=req.to_dict(),
        )
        with self._lock:
            followup = self._approved_followup_actions.pop(request_id, None) if self._task_status != "awaiting_approval" else None
            if self.capture.is_running and not self.takeover.is_interrupted():
                self._session_state = "observing"

        if approved and dispatch_if_standalone and followup is not None:
            act_type, act_params = followup
            self.execute_action(act_type, act_params, approved=True, bypass_safety=True)

        self._broadcast_state()
        return {"request": req.to_dict(), "status": self.get_status()}

    def _highlight_pointer_action(
        self,
        x: int,
        y: int,
        *,
        label: str = "",
        bounds: Optional[Any] = None,
    ) -> None:
        """Display subtle cursor target ring and status without drawing distracting arrows while moving."""
        try:
            if bounds and len(bounds) == 4:
                bx = (int(bounds[0]), int(bounds[1]), int(bounds[2]), int(bounds[3]))
            else:
                bx = (int(x) - 16, int(y) - 16, int(x) + 16, int(y) + 16)
            lbl = (label or "Click")[:64]
            self.overlay.set_status("interacting", f"Moving cursor to {lbl}")
            self.overlay.highlight_target(bounds=bx, label=lbl, duration_sec=1.8, clear_previous=True, include_arrow=False)
            self.overlay.set_cursor_indicator(x=int(x), y=int(y), target_x=int(x), target_y=int(y), active=True)
        except Exception:
            pass

    def _clear_cursor_indicator(self) -> None:
        try:
            cx, cy = self.input.get_position()
            self.overlay.set_cursor_indicator(x=int(cx), y=int(cy), active=False)
        except Exception:
            pass

    def steer_objective(self, new_instruction: str) -> Dict[str, Any]:
        """Apply a mid-task user correction preserving completed steps."""
        clean = (new_instruction or "").strip()
        if not clean:
            raise ValueError("Steering instruction cannot be empty.")
        with self._lock:
            self._pending_steer_instruction = clean
            self._current_objective = f"{self._current_objective} -> {clean}".strip(" ->")
        self._append_timeline("user_steered", f"Mid-task correction queued: {clean}")
        self._broadcast_state()
        return self.get_status()

    async def run_command(self, command: str, *, prefer_llm: bool = True) -> Dict[str, Any]:
        """
        Execute a desktop instruction concurrently with continuous perception,
        ActionVerifier feedback, SafetyPolicy approvals, and Memory continuity.
        """
        clean = (command or "").strip()
        if not clean:
            raise ValueError("Command cannot be empty.")

        pending_choice = str(getattr(self, "_pending_choice_objective", "") or "").strip()
        if pending_choice:
            clean = f"{pending_choice} (User selected: {clean})"
            self._pending_choice_objective = ""

        t_e2e_start = time.perf_counter()

        # 0a) Per-app notes voice/text management ("note for chrome: always use incognito", etc.)
        note_cmd = parse_app_note_command(clean)
        if note_cmd is not None:
            action = note_cmd["action"]
            if action == "add":
                ok, msg = self.app_notes.add_note(note_cmd["app"], note_cmd["text"])
            elif action == "clear":
                ok, msg = self.app_notes.remove_note(note_cmd["app"])
            else:
                notes = self.app_notes.list_notes(app=note_cmd.get("app"))
                ok = True
                if notes:
                    msg = "Saved app notes: " + "; ".join(f"{k}: {' | '.join(v)}" for k, v in notes.items())
                else:
                    msg = "No per-app notes saved yet."
            self._append_timeline("app_notes", msg, metadata={"note_command": note_cmd, "ok": ok})
            with self._lock:
                self._current_objective = clean
                self._completed_steps = []
                self._current_step = None
                self._pending_steps = []
                self._task_status = "completed" if ok else "failed"
            self._broadcast_state()
            return {"status": "completed" if ok else "failed", "response": msg, "notes": self.app_notes.list_notes()}

        # 0b) Context-sensitive ~1ms zero-LLM instant grammar ("scroll down", "again", "next tab", browser "find", etc.)
        if self.input.control_mode != ControlMode.OBSERVE and not self.takeover.is_interrupted() and not self.planner.is_screen_query(clean):
            win_inst = get_active_window_info(check_responding=False)
            cur_x, cur_y = self.input.get_position()
            inst = self.instant.match(
                clean,
                process_name=win_inst.process_name if win_inst else "",
                window_title=win_inst.title if win_inst else "",
                cursor_pos=(cur_x, cur_y),
            )
            if inst is not None:
                step = PlannedStep(
                    step_id=f"inst-{uuid.uuid4().hex[:6]}",
                    title=inst.description,
                    action_type=inst.action_type,
                    params=dict(inst.params),
                    expected_outcome=inst.expected_outcome,
                    status="running",
                )
                with self._lock:
                    self._current_objective = clean
                    self._completed_steps = []
                    self._current_step = step
                    self._pending_steps = []
                    self._pending_steer_instruction = None
                    self._task_status = "running"
                    if self.capture.is_running and not self.takeover.is_interrupted():
                        self._session_state = "acting"
                self._append_timeline("instant_command", f"{inst.name}: {inst.description}", metadata={"params": inst.params})
                self._broadcast_state()
                rec = await asyncio.to_thread(
                    self.execute_action,
                    inst.action_type,
                    dict(inst.params),
                    approved=True,
                    bypass_safety=False,
                    target_label=inst.description,
                )
                st_val = str(rec.get("state") or "")
                if st_val == ActionState.NEEDS_USER_INPUT.value:
                    with self._lock:
                        step.status = "awaiting_approval"
                        self._task_status = "awaiting_approval"
                    self._broadcast_state()
                    return {
                        "status": "awaiting_approval",
                        "response": "Sensitive action requires your explicit approval before dispatch.",
                        "approval_request": rec.get("approval_request"),
                        "actions": [rec],
                    }
                if st_val == ActionState.CANCELLED.value:
                    with self._lock:
                        step.status = "skipped"
                        self._current_step = None
                        self._task_status = "paused_user"
                    self._broadcast_state()
                    return {"status": "paused", "response": str(rec.get("error") or "Paused."), "actions": [rec]}
                ok_inst = st_val == ActionState.COMPLETED.value
                with self._lock:
                    step.status = "completed" if ok_inst else "failed"
                    if ok_inst:
                        self._completed_steps.append(step)
                    self._current_step = None
                    self._task_status = "completed" if ok_inst else "failed"
                    if self.capture.is_running and not self.takeover.is_interrupted():
                        self._session_state = "observing"
                e2e_ms = round((time.perf_counter() - t_e2e_start) * 1000.0, 2)
                self.diagnostics.record("end_to_end_ms", e2e_ms)
                self._broadcast_state()
                return {
                    "status": "completed" if ok_inst else "failed",
                    "instant": inst.name,
                    "response": inst.description if ok_inst else str(rec.get("error") or f"{inst.name} failed."),
                    "actions": [rec],
                    "e2e_ms": e2e_ms,
                }

        # 0c) Freefall positional launch+tile ("Okay now open calculator on the side"), window snap, & Freefall Guide/Draw/Copy
        if parse_open_and_snap(clean) is not None or parse_snap_command(clean) is not None or re.match(
            r"^(?:draw\s+(?:a\s+)?(?:box|circle|arrow|line|step|label)|copy\s+(?:region|screenshot)|zoom\s+in\s+on|erase\s+annotation)\b",
            clean,
            re.IGNORECASE,
        ):
            ff_res = await self.freefall.run(clean, prefer_llm=prefer_llm)
            self.diagnostics.record("end_to_end_ms", (time.perf_counter() - t_e2e_start) * 1000.0)
            return ff_res

        # 0d) Active Sharing Screen runs full Freefall multi-turn engine for GUI/account/Guide tasks
        # whenever a multimodal Vision model is ready; deterministic/offline turns fall back cleanly.
        _is_account_or_search_flow = bool(
            re.search(
                r"\b(?:account(?:ing)?|profile|channel|switch\s+to|search\s*bar|address\s*bar|find\s*bar)\b",
                clean,
                re.IGNORECASE,
            )
        )
        _has_live_vlm = self.freefall.has_vision_model()
        _is_fixed_macro = bool(
            not prefer_llm
            or (_is_account_or_search_flow and not _has_live_vlm)
            or (self.planner.is_screen_query(clean) and self.input.control_mode != ControlMode.OBSERVE)
            or re.match(r"^(?:open|launch|start)\s+[a-z0-9_.\- ]+?\s+(?:and|then)\s+(?:type|write|enter)\s+", clean, re.IGNORECASE)
            or re.match(r"^(?:open|launch)\s+(?:chrome|edge|firefox|brave)\b[, ]*(?:and\s+|then\s+)?search(?:\s+for)?\s+", clean, re.IGNORECASE)
            or re.match(r"^(?:prepare|draft|write)\s+(?:a\s+)?(?:message|email)\b", clean, re.IGNORECASE)
        )
        if self.capture.is_running and not _is_fixed_macro:
            ff_res = await self.freefall.run(clean, prefer_llm=prefer_llm)
            if ff_res.get("status") in ("completed", "awaiting_approval", "paused", "stopped") and (
                ff_res.get("commands_run", 0) > 0 or ff_res.get("drawings") or ff_res.get("response")
            ):
                self.diagnostics.record("end_to_end_ms", (time.perf_counter() - t_e2e_start) * 1000.0)
                return ff_res

        # Dynamic multi-step UI tasks (menus/accounts/dropdowns) run closed-loop Observe -> Act -> Re-observe
        # without doing a redundant heavy UIA+OCR perceive pass beforehand.
        if self.planner.is_dynamic_ui_objective(clean) and not self.planner.is_screen_query(clean):
            win_fast = get_active_window_info(check_responding=False)
            return await self._run_closed_loop_command(
                clean,
                prefer_llm=prefer_llm,
                active_win=win_fast.title if win_fast else "",
                active_proc=win_fast.process_name if win_fast else "",
                t_e2e_start=t_e2e_start,
            )

        # Observe current desktop before planning
        latest_state = await asyncio.to_thread(self.perceive_now, True, True, False, False)
        active_win = (latest_state.get("active_window") or {}).get("title", "")
        active_proc = (latest_state.get("active_window") or {}).get("process_name", "")
        ocr_excerpt = str(latest_state.get("ocr_text") or "")[:1200]
        kg_hints = self.memory.recall_app_workflows(clean)

        # Pure visual query ("What is displayed on screen?") runs immediately in ANY mode!
        if self.planner.is_screen_query(clean):
            with self._lock:
                self._current_objective = clean
                self._completed_steps = []
                self._pending_steps = []
                self._pending_steer_instruction = None
            desc = await asyncio.to_thread(self.describe_screen, clean, prefer_vlm=True)
            with self._lock:
                self._task_status = "completed"
                self._session_state = "observing" if self.capture.is_running else "stopped"
            self.memory.add_observation_summary(desc.get("description", "")[:180])
            self._broadcast_state()
            return {"status": "completed", "response": desc.get("description", ""), "source": desc.get("source")}

        t_plan = time.perf_counter()
        steps = await asyncio.to_thread(
            self.planner.plan_objective,
            clean,
            active_window_title=active_win,
            screen_ocr_excerpt=ocr_excerpt,
            kg_hints=kg_hints,
            prefer_llm=prefer_llm,
        )
        self.diagnostics.record("llm_planning_ms", (time.perf_counter() - t_plan) * 1000.0)

        with self._lock:
            self._current_objective = clean
            self._completed_steps = []
            self._current_step = None
            self._pending_steps = list(steps)
            self._pending_steer_instruction = None
            self._task_status = "running"
            if self.capture.is_running and not self.takeover.is_interrupted():
                self._session_state = "acting"

        self.memory.record_session_context(
            objective=clean,
            mode=self.input.control_mode.value,
            active_app=active_proc,
            window_title=active_win,
            completed_steps=[],
            pending_steps=[s.to_dict() for s in steps],
        )
        self._append_timeline("user_instruction", clean, metadata={"planned_steps": [s.title for s in steps]})
        self._broadcast_state()

        # Pure visual query ("What is displayed on screen?") runs immediately in ANY mode!
        if len(steps) == 1 and steps[0].action_type == "describe_screen":
            step = steps[0]
            with self._lock:
                self._current_step = step
                self._pending_steps = []
            step.status = "running"
            desc = await asyncio.to_thread(self.describe_screen, step.params.get("prompt"), prefer_vlm=True)
            step.status = "completed"
            with self._lock:
                self._completed_steps.append(step)
                self._current_step = None
                self._task_status = "completed"
                self._session_state = "observing" if self.capture.is_running else "stopped"
            self.memory.add_observation_summary(desc.get("description", "")[:180])
            self._broadcast_state()
            return {"status": "completed", "response": desc.get("description", ""), "source": desc.get("source")}

        if self.input.control_mode == ControlMode.OBSERVE:
            msg = "Session is in Observe-only mode. Planned steps were generated without dispatching OS input."
            with self._lock:
                self._task_status = "paused_user"
            self._append_timeline("observation_only", msg)
            self._broadcast_state()
            return {"status": "blocked", "response": msg, "planned_steps": [s.to_dict() for s in steps]}

        if self.takeover.is_interrupted():
            last = self.takeover.get_last_takeover()
            msg = f"Paused after user takeover ({last.reason if last else 'paused'}). Click Resume first."
            with self._lock:
                self._task_status = "paused_user"
            self._append_timeline("paused_blocked", msg)
            self._broadcast_state()
            return {"status": "paused", "response": msg}

        executed_summaries: List[str] = []
        verified_trace: List[Dict[str, Any]] = []
        final_status = "completed"

        try:
            while True:
                # Apply any mid-task user correction preserving completed steps!
                steer = None
                with self._lock:
                    if self._pending_steer_instruction:
                        steer = self._pending_steer_instruction
                        self._pending_steer_instruction = None
                if steer:
                    curr_state = await asyncio.to_thread(self.perceive_now, True, True, False, False)
                    new_steps = await asyncio.to_thread(
                        self.planner.plan_objective,
                        steer,
                        active_window_title=(curr_state.get("active_window") or {}).get("title", ""),
                        screen_ocr_excerpt=str(curr_state.get("ocr_text") or "")[:1200],
                        kg_hints=self.memory.recall_app_workflows(steer),
                        completed_summary=[s.title for s in self._completed_steps],
                        prefer_llm=prefer_llm,
                    )
                    with self._lock:
                        self._pending_steps = list(new_steps)

                with self._lock:
                    if not self._pending_steps:
                        self._current_step = None
                        break
                    step = self._pending_steps.pop(0)
                    step.status = "running"
                    self._current_step = step
                self._broadcast_state()

                if self.takeover.is_interrupted():
                    step.status = "skipped"
                    with self._lock:
                        self._pending_steps.insert(0, step)
                        self._current_step = None
                        self._task_status = "paused_user"
                    final_status = "paused"
                    break

                # Built-in async wait_window (lets perception observe window appear without speculative clicks)
                if step.action_type == "wait_window":
                    title_q = str(step.params.get("title") or "").lower().strip()
                    timeout_s = float(step.params.get("timeout_sec", 5.0))
                    deadline = time.monotonic() + timeout_s
                    matched = False
                    while time.monotonic() < deadline and not self.takeover.is_interrupted():
                        wins = list_windows(include_minimized=False)
                        matched_win = next(
                            (w for w in wins if title_q in w.title.lower() or title_q in w.process_name.lower()),
                            None,
                        )
                        if matched_win is not None:
                            matched = True
                            if not matched_win.is_active and self.input.control_mode != ControlMode.OBSERVE:
                                try:
                                    await asyncio.to_thread(self.input.activate_window, hwnd=matched_win.hwnd, allow_in_assist=True)
                                except Exception:
                                    pass
                            break
                        await asyncio.sleep(0.20)
                    step.status = "completed" if matched else "failed"
                    if not matched:
                        step.error = f"Timed out waiting for window '{title_q}'."
                        final_status = "failed"
                        with self._lock:
                            self._current_step = None
                        break
                    with self._lock:
                        self._completed_steps.append(step)
                        self._current_step = None
                    executed_summaries.append(step.title)
                    continue

                rec = await asyncio.to_thread(
                    self.execute_action,
                    step.action_type,
                    step.params,
                    approved=True,
                    bypass_safety=False,
                    target_label=str(step.params.get("query") or step.title),
                )

                if rec.get("state") == ActionState.NEEDS_USER_INPUT.value and rec.get("approval_request"):
                    req_id = rec["approval_request"]["request_id"]
                    step.status = "awaiting_approval"
                    with self._lock:
                        self._task_status = "awaiting_approval"
                        self._session_state = "awaiting_approval"
                    self._broadcast_state()

                    approved_decision = await asyncio.to_thread(self.safety.wait_for_approval, req_id, 120.0)
                    if not approved_decision or self.takeover.is_interrupted():
                        step.status = "rejected"
                        step.error = "Sensitive action was not approved by user."
                        with self._lock:
                            self._current_step = None
                            self._task_status = "stopped"
                        final_status = "stopped"
                        break

                    # Pop queued standalone entry since runner itself dispatches now
                    with self._lock:
                        self._approved_followup_actions.pop(req_id, None)
                        self._task_status = "running"
                        if self.capture.is_running:
                            self._session_state = "acting"
                    rec = await asyncio.to_thread(
                        self.execute_action,
                        step.action_type,
                        step.params,
                        approved=True,
                        bypass_safety=True,
                        target_label=str(step.params.get("query") or step.title),
                    )

                if rec.get("state") != ActionState.COMPLETED.value:
                    step.status = "failed"
                    step.error = rec.get("error") or "Step did not complete"
                    with self._lock:
                        self._current_step = None
                        self._task_status = "failed"
                    final_status = "failed"
                    break

                step.status = "completed"
                with self._lock:
                    self._completed_steps.append(step)
                    self._current_step = None
                executed_summaries.append(step.title)
                verified_trace.append({
                    "action_type": step.action_type,
                    "target_label": str(step.params.get("query") or step.title),
                })

                # Persist STM checkpoints between steps
                self.memory.record_session_context(
                    objective=self._current_objective,
                    mode=self.input.control_mode.value,
                    window_title=str(rec.get("observed_window") or active_win),
                    completed_steps=[s.to_dict() for s in self._completed_steps],
                    pending_steps=[s.to_dict() for s in self._pending_steps],
                )

            if final_status == "completed" and verified_trace:
                end_win = get_active_window_info(check_responding=False)
                self.memory.record_verified_workflow(
                    objective=clean,
                    process_name=end_win.process_name if end_win else active_proc,
                    window_title=end_win.title if end_win else active_win,
                    executed_steps=verified_trace,
                )
                with self._lock:
                    self._task_status = "completed"

            summary_msg = (
                f"Completed ({len(executed_summaries)} steps): " + "; ".join(executed_summaries)
                if final_status == "completed"
                else f"Task {final_status}: " + (step.error if "step" in locals() and step.error else "; ".join(executed_summaries))
            )
            self._append_timeline("task_completed" if final_status == "completed" else "task_stopped", summary_msg[:240])
            return {"status": final_status, "response": summary_msg, "completed_steps": [s.to_dict() for s in self._completed_steps]}
        except Exception as exc:
            with self._lock:
                self._task_status = "failed"
                self._current_step = None
            self._append_timeline("error", str(exc))
            return {"status": "error", "response": str(exc)}
        finally:
            self._clear_cursor_indicator()
            self.diagnostics.record("end_to_end_ms", (time.perf_counter() - t_e2e_start) * 1000.0)
            with self._lock:
                if self.takeover.is_interrupted():
                    self._session_state = "emergency_stopped" if self.takeover.is_emergency_stopped() else "paused_user"
                elif self.capture.is_running:
                    self._session_state = "observing"
                else:
                    self._session_state = "stopped"
            self._broadcast_state()

    def _touch_voice_watchdog(self) -> None:
        if self._agent_ref is None:
            return
        try:
            vs = getattr(self._agent_ref, "_voice_session", None)
            if vs is not None and hasattr(vs, "touch_acting"):
                vs.touch_acting()
        except Exception:
            pass

    async def _run_closed_loop_command(
        self,
        clean: str,
        *,
        prefer_llm: bool,
        active_win: str,
        active_proc: str,
        t_e2e_start: float,
        max_steps: int = 8,
    ) -> Dict[str, Any]:
        """
        Execute adaptive multi-step UI tasks using closed-loop Observe -> Decide -> Move Cursor ->
        Click/Type -> Settle -> Re-Observe so dynamic menus and account switchers work live.
        """
        from agent.computer_use.planner import PlannedStep

        with self._lock:
            self._current_objective = clean
            self._completed_steps = []
            self._current_step = None
            self._pending_steps = []
            self._pending_steer_instruction = None
            self._task_status = "running"
            if self.capture.is_running and not self.takeover.is_interrupted():
                self._session_state = "acting"

        self._append_timeline("user_instruction", clean, metadata={"mode": "closed_loop"})
        self._broadcast_state()

        if self.input.control_mode == ControlMode.OBSERVE:
            msg = "Session is in Observe-only mode. Live reactive automation will not dispatch mouse/keyboard input."
            with self._lock:
                self._task_status = "paused_user"
            self._append_timeline("observation_only", msg)
            self._broadcast_state()
            return {"status": "blocked", "response": msg}

        if self.takeover.is_interrupted():
            last = self.takeover.get_last_takeover()
            msg = f"Paused after user takeover ({last.reason if last else 'paused'}). Click Resume first."
            with self._lock:
                self._task_status = "paused_user"
            self._append_timeline("paused_blocked", msg)
            self._broadcast_state()
            return {"status": "paused", "response": msg}

        active_objective = clean
        step_history: List[Dict[str, Any]] = []
        executed_summaries: List[str] = []
        verified_trace: List[Dict[str, Any]] = []
        final_status = "completed"
        final_message = ""
        last_error = ""

        try:
            for step_idx in range(1, max_steps + 1):
                self._touch_voice_watchdog()
                with self._lock:
                    if self._pending_steer_instruction:
                        steer = self._pending_steer_instruction
                        self._pending_steer_instruction = None
                        active_objective = f"{active_objective} -> {steer}".strip(" ->")

                if self.takeover.is_interrupted():
                    with self._lock:
                        self._current_step = None
                        self._task_status = "paused_user"
                    final_status = "paused"
                    last_error = "Interrupted by user takeover or emergency stop."
                    break

                frame = await asyncio.to_thread(self._fresh_frame, 0.15)
                if frame is None:
                    final_status = "failed"
                    last_error = "Could not capture screen frame for closed-loop observation."
                    break

                want_cv = not bool(
                    re.search(
                        r"\b(?:1st|first|2nd|second|3rd|third|4th|fourth|5th|fifth|6th|sixth|7th|seventh|8th|eighth|9th|ninth|10th|tenth|who's\s+using\s+chrome)\b",
                        active_objective,
                        re.IGNORECASE,
                    )
                )
                state = await asyncio.to_thread(
                    self.perception.analyze_frame,
                    frame,
                    include_uia=True,
                    include_ocr=True,
                    include_cv=want_cv,
                )

                t_plan = time.perf_counter()
                decision = await asyncio.to_thread(
                    self.planner.decide_next_step,
                    objective=active_objective,
                    state=state,
                    frame=frame,
                    history=step_history,
                    prefer_llm=prefer_llm,
                )
                self.diagnostics.record("llm_planning_ms", (time.perf_counter() - t_plan) * 1000.0)

                if decision.status == "done":
                    final_status = "completed"
                    final_message = decision.message or (
                        f"Completed ({len(executed_summaries)} steps): " + "; ".join(executed_summaries)
                        if executed_summaries
                        else "Screen already matches your request."
                    )
                    break

                if decision.status == "ask_user":
                    final_status = "needs_user_input"
                    final_message = decision.message or "Multiple options are visible on screen. Which one should I select?"
                    with self._lock:
                        self._pending_choice_objective = active_objective
                        self._current_step = None
                        self._task_status = "awaiting_choice"
                        if self.capture.is_running:
                            self._session_state = "observing"
                    self.overlay.set_status("waiting", final_message[:100])
                    self._append_timeline("user_question", final_message)
                    self._broadcast_state()
                    return {
                        "status": "needs_user_input",
                        "response": final_message,
                        "completed_steps": [s.to_dict() for s in self._completed_steps],
                    }

                if decision.status == "fail" or not decision.action_type:
                    final_status = "failed"
                    last_error = decision.message or "Could not identify the next UI action."
                    break

                step_title = f"{decision.action_type}: {decision.target_label or decision.thought or 'step'}"[:90]
                step = PlannedStep(
                    step_id=f"loop-{step_idx}-{uuid.uuid4().hex[:6]}",
                    title=step_title,
                    action_type=decision.action_type,
                    params=dict(decision.params),
                    expected_outcome=decision.expected_outcome or decision.thought,
                    status="running",
                )
                with self._lock:
                    self._current_step = step
                self._append_timeline(
                    "step_decided",
                    decision.thought or step_title,
                    metadata={"step": step_idx, "action": decision.action_type, "target": decision.target_label},
                )
                self._broadcast_state()

                rec = await asyncio.to_thread(
                    self.execute_action,
                    step.action_type,
                    step.params,
                    approved=True,
                    bypass_safety=False,
                    target_label=decision.target_label or step.title,
                )

                if rec.get("state") == ActionState.NEEDS_USER_INPUT.value and rec.get("approval_request"):
                    req_id = rec["approval_request"]["request_id"]
                    step.status = "awaiting_approval"
                    with self._lock:
                        self._task_status = "awaiting_approval"
                        self._session_state = "awaiting_approval"
                    self._broadcast_state()

                    approved_decision = await asyncio.to_thread(self.safety.wait_for_approval, req_id, 120.0)
                    if not approved_decision or self.takeover.is_interrupted():
                        step.status = "rejected"
                        step.error = "Sensitive action was not approved by user."
                        with self._lock:
                            self._current_step = None
                            self._task_status = "stopped"
                        final_status = "stopped"
                        last_error = step.error
                        break

                    with self._lock:
                        self._approved_followup_actions.pop(req_id, None)
                        self._task_status = "running"
                        if self.capture.is_running:
                            self._session_state = "acting"
                    rec = await asyncio.to_thread(
                        self.execute_action,
                        step.action_type,
                        step.params,
                        approved=True,
                        bypass_safety=True,
                        target_label=decision.target_label or step.title,
                    )

                step_history.append({
                    "action_type": step.action_type,
                    "target_id": decision.target_id,
                    "target_label": decision.target_label,
                    "expected_outcome": step.expected_outcome,
                    "query": step.params.get("query"),
                    "x": step.params.get("x"),
                    "y": step.params.get("y"),
                    "outcome": rec.get("state"),
                    "error": rec.get("error"),
                    "observed_window": rec.get("observed_window") or getattr(state.active_window, "title", active_win),
                })

                if rec.get("state") != ActionState.COMPLETED.value:
                    step.status = "failed"
                    step.error = rec.get("error") or "Step did not complete"
                    with self._lock:
                        self._current_step = None
                        self._task_status = "failed"
                    final_status = "failed"
                    last_error = step.error
                    break

                step.status = "completed"
                with self._lock:
                    self._completed_steps.append(step)
                    self._current_step = None
                executed_summaries.append(step.title)
                verified_trace.append({
                    "action_type": step.action_type,
                    "target_label": decision.target_label or step.title,
                })

                self.memory.record_session_context(
                    objective=active_objective,
                    mode=self.input.control_mode.value,
                    window_title=str(rec.get("observed_window") or active_win),
                    completed_steps=[s.to_dict() for s in self._completed_steps],
                    pending_steps=[],
                )

                # Brief settle so dynamic dropdowns/menus finish rendering before next Observe tick
                self._touch_voice_watchdog()
                settle_sec = 0.72 if str(step.expected_outcome or "").startswith("Switched to ") else 0.42
                await asyncio.sleep(settle_sec)

            if final_status == "completed" and verified_trace:
                end_win = get_active_window_info(check_responding=False)
                self.memory.record_verified_workflow(
                    objective=clean,
                    process_name=end_win.process_name if end_win else active_proc,
                    window_title=end_win.title if end_win else active_win,
                    executed_steps=verified_trace,
                )
                with self._lock:
                    self._task_status = "completed"

            summary_msg = final_message or (
                f"Completed ({len(executed_summaries)} steps): " + "; ".join(executed_summaries)
                if final_status == "completed"
                else f"Task {final_status}: " + (last_error or "; ".join(executed_summaries))
            )
            self._append_timeline("task_completed" if final_status == "completed" else "task_stopped", summary_msg[:240])
            return {
                "status": final_status,
                "response": summary_msg,
                "completed_steps": [s.to_dict() for s in self._completed_steps],
            }
        except Exception as exc:
            with self._lock:
                self._task_status = "failed"
                self._current_step = None
            self._append_timeline("error", str(exc))
            return {"status": "error", "response": str(exc)}
        finally:
            self._clear_cursor_indicator()
            self.diagnostics.record("end_to_end_ms", (time.perf_counter() - t_e2e_start) * 1000.0)
            with self._lock:
                if self.takeover.is_interrupted():
                    self._session_state = "emergency_stopped" if self.takeover.is_emergency_stopped() else "paused_user"
                elif self.capture.is_running:
                    self._session_state = "observing"
                else:
                    self._session_state = "stopped"
            self._broadcast_state()

    # ── Perception, Grounding & Verification Helpers (Phases 4-7) ──

    def _fresh_frame(self, max_age_sec: float = 0.35):
        latest = self.capture.get_latest_frame()
        if latest is not None and (time.monotonic() - latest.timestamp_monotonic) <= max_age_sec:
            return latest
        return self.capture.capture_once(force_jpeg=True)

    def _resolve_and_verify_target(self, query: str):
        frame = self._fresh_frame(max_age_sec=0.25)
        if frame is None:
            raise RuntimeError("Could not capture current screen frame for grounding.")
        state = self.perception.analyze_frame(frame, include_uia=True, include_ocr=True, include_cv=True)
        matches = self.grounding.resolve_targets(query, state, limit=1)
        if not matches:
            return None, frame, None
        check = self.grounding.verify_target_before_click(
            matches[0],
            query=query,
            perception=self.perception,
            latest_frame=frame,
            allow_recalculate=True,
        )
        return check.target or matches[0], frame, check

    def perceive_now(
        self,
        include_uia: bool = True,
        include_ocr: bool = True,
        include_cv: bool = True,
        describe_vlm: bool = False,
        force: bool = False,
    ) -> Dict[str, Any]:
        frame = self._fresh_frame(max_age_sec=0.3)
        if frame is None:
            return {"error": "No screen frame captured", "targets": [], "total_targets": 0}
        state = self.perception.analyze_frame(
            frame,
            include_uia=include_uia,
            include_ocr=include_ocr,
            include_cv=include_cv,
            force=force,
        )
        self.diagnostics.record("frame_capture_ms", frame.capture_latency_ms)
        if frame.encode_latency_ms > 0:
            self.diagnostics.record("frame_processing_ms", frame.encode_latency_ms)
        self.diagnostics.record("uia_ms", state.uia_latency_ms)
        self.diagnostics.record("ocr_ms", state.ocr_latency_ms)
        payload = state.to_dict(max_targets=100)
        if describe_vlm:
            vlm_res = self.perception.describe_frame_with_vlm(frame)
            payload["vlm"] = vlm_res
            if vlm_res.get("latency_ms"):
                self.diagnostics.record("vision_model_ms", float(vlm_res["latency_ms"]))
        self._append_timeline(
            "screen_observed",
            f"Perceived {state.source_summary.get('fused', 0)} elements ({state.active_window.title if state.active_window else 'Desktop'}) in {state.total_latency_ms:.0f}ms",
        )
        self._broadcast_state()
        return payload

    def ground_target(self, query: str) -> Dict[str, Any]:
        clean = (query or "").strip()
        if not clean:
            raise ValueError("Grounding query cannot be empty.")
        frame = self._fresh_frame(max_age_sec=0.3)
        if frame is None:
            raise RuntimeError("Failed to capture frame for grounding.")
        state = self.perception.analyze_frame(frame, include_uia=True, include_ocr=True, include_cv=True)
        matches = self.grounding.resolve_targets(clean, state, limit=6)
        check = None
        if matches:
            check = self.grounding.verify_target_before_click(
                matches[0],
                query=clean,
                perception=self.perception,
                latest_frame=frame,
                allow_recalculate=True,
            )
        return {
            "query": clean,
            "frame_id": frame.frame_id,
            "frame_origin": [frame.origin_x, frame.origin_y],
            "frame_size": [frame.width, frame.height],
            "matches": [m.to_dict() for m in matches],
            "primary_verification": check.to_dict() if check else {"ok": False, "reason": "No matching element found"},
            "latencies_ms": {
                "uia": round(state.uia_latency_ms, 2),
                "ocr": round(state.ocr_latency_ms, 2),
                "cv": round(state.cv_latency_ms, 2),
                "total": round(state.total_latency_ms, 2),
            },
        }

    def describe_screen(self, prompt: Optional[str] = None, *, prefer_vlm: bool = True) -> Dict[str, Any]:
        frame = self.capture.capture_once(force_jpeg=True)
        if frame is None:
            return {"ok": False, "description": "Screen capture unavailable.", "source": "none"}
        state = self.perception.analyze_frame(frame, include_uia=True, include_ocr=True, include_cv=True)
        win_name = state.active_window.title if state.active_window else frame.active_window_title or "Desktop"
        proc_name = state.active_window.process_name if state.active_window else frame.active_process
        uia_labels = [t.label for t in state.targets if t.detection_method == "uia" and t.label][:10]
        ocr_excerpt = state.ocr_text[:450].strip()

        vlm_res = None
        if prefer_vlm:
            vlm_res = self.perception.describe_frame_with_vlm(
                frame,
                prompt=prompt or "Describe what is currently displayed on this Windows screen clearly and concisely.",
            )
            if vlm_res and vlm_res.get("latency_ms"):
                self.diagnostics.record("vision_model_ms", float(vlm_res["latency_ms"]))
        if vlm_res and vlm_res.get("ok") and vlm_res.get("text"):
            summary = vlm_res["text"]
            src = f"vlm:{vlm_res.get('model')}"
        else:
            parts = [f"Active window: {win_name} ({proc_name or 'unknown'}). Resolution: {frame.width}x{frame.height}."]
            if uia_labels:
                parts.append("Visible controls: " + ", ".join(uia_labels) + ".")
            if ocr_excerpt:
                parts.append("Visible text: " + " ".join(ocr_excerpt.split())[:280])
            summary = " ".join(parts)
            src = "uia+ocr"

        self._append_timeline("screen_described", summary[:220])
        self._broadcast_state()
        return {
            "ok": True,
            "source": src,
            "description": summary,
            "active_window": state.active_window.to_dict() if state.active_window else None,
            "vlm": vlm_res,
            "latencies_ms": {
                "uia": round(state.uia_latency_ms, 2),
                "ocr": round(state.ocr_latency_ms, 2),
                "cv": round(state.cv_latency_ms, 2),
            },
        }

    # ── Interactive Overlay & Live Voice Collaboration (Phases 10-12) ──

    def annotate_query_target(self, query: str, *, label: Optional[str] = None, duration_sec: float = 7.0) -> Dict[str, Any]:
        """Ground a control ("where is the save button?") and draw visible overlay highlight on desktop."""
        clean = (query or "").strip()
        if not clean:
            raise ValueError("Annotation target query cannot be empty.")
        grounded = self.ground_target(clean)
        matches = grounded.get("matches") or []
        if not matches:
            return {"ok": False, "query": clean, "message": f"Could not find '{clean}' on screen."}
        top = matches[0]
        bounds = tuple(int(v) for v in top["bounds"])
        text = label or f"{top.get('label') or clean}"
        anns = self.overlay.highlight_target(bounds=bounds, label=text, duration_sec=duration_sec, clear_previous=True)
        self.overlay.set_status("observing", f"Highlighted {text}")
        self._append_timeline("overlay_annotated", f"Highlighted '{text}' at {top['center']}")
        self._broadcast_state()
        return {
            "ok": True,
            "query": clean,
            "target": top,
            "annotations": [a.to_dict() for a in anns],
            "overlay": self.overlay.get_payload(),
        }

    def handle_voice_interrupt(self, utterance: str) -> Dict[str, Any]:
        """Execute immediate emergency voice commands bypassing LLM planning."""
        kind = classify_voice_interrupt(utterance)
        if kind == VoiceInterruptKind.NONE:
            return {"handled": False, "interrupt": "none"}

        self.voice_collab.record_turn("voice", utterance)
        if kind in (VoiceInterruptKind.STOP, VoiceInterruptKind.CANCEL):
            self.emergency_stop(f"Voice interrupt: '{utterance}'")
            return {"handled": True, "interrupt": kind.value, "message": "Stopped immediately, sir."}

        if kind in (VoiceInterruptKind.PAUSE, VoiceInterruptKind.WAIT, VoiceInterruptKind.TAKE_CONTROL):
            self.pause_session(f"Voice interrupt: '{utterance}'")
            return {"handled": True, "interrupt": kind.value, "message": "Paused — you have control, sir."}

        if kind == VoiceInterruptKind.CONTINUE:
            self.resume_session()
            return {"handled": True, "interrupt": kind.value, "message": "Desktop re-observed and ready to continue, sir."}

        if kind == VoiceInterruptKind.UNDO:
            if self.input.control_mode != ControlMode.OBSERVE and not self.takeover.is_interrupted():
                rec = self.execute_action("hotkey", {"keys": ["ctrl", "z"]}, approved=True)
                return {"handled": True, "interrupt": kind.value, "message": "Undo sent.", "action": rec}
            return {"handled": True, "interrupt": kind.value, "message": "Undo skipped (observe/paused)."}

        if kind == VoiceInterruptKind.GO_BACK:
            if self.input.control_mode != ControlMode.OBSERVE and not self.takeover.is_interrupted():
                rec = self.execute_action("hotkey", {"keys": ["alt", "left"]}, approved=True)
                return {"handled": True, "interrupt": kind.value, "message": "Navigated back.", "action": rec}
            return {"handled": True, "interrupt": kind.value, "message": "Back skipped (observe/paused)."}

        if kind == VoiceInterruptKind.EXPLAIN_THIS:
            desc = self.describe_screen(prefer_vlm=True)
            return {"handled": True, "interrupt": kind.value, "message": desc.get("description", ""), "describe": desc}

        return {"handled": False, "interrupt": kind.value}

    def ingest_voice_partial(self, partial_text: str) -> Dict[str, Any]:
        """
        Process a live streaming STT slice before utterance completion (Spec Part F §14 & G §17).
        Trips immediate barge-in for stop/pause/cancel/wait, revises running objectives, or
        records safe early preparation (e.g. launch_app) without dispatching ambiguous side-effects.
        """
        res = self.voice_collab.ingest_partial_utterance(partial_text)
        status = res.get("status", "empty")
        barge_in_res: Optional[Dict[str, Any]] = None

        if status == "interrupt":
            barge_in_res = self.handle_voice_interrupt(partial_text)
        elif status == "revised" and res.get("combined"):
            with self._lock:
                self._prepared_early_action = None
            if self._task_status in ("running", "awaiting_approval", "paused_user"):
                self.steer_objective(str(res["combined"]))
        elif res.get("safe_early_action"):
            with self._lock:
                self._prepared_early_action = dict(res["safe_early_action"])
            self._append_timeline(
                "voice_early_prepare",
                f"Prepared early action from streaming voice: {res['safe_early_action']}",
                metadata={"partial": partial_text},
            )

        out = {
            **res,
            "barge_in": bool(barge_in_res and barge_in_res.get("handled")),
            "interrupt_result": barge_in_res,
        }
        self._broadcast_event({"type": "computer_use_voice_partial", **out})
        return out

    async def handle_collaborative_turn(self, text: str, *, modality: str = "text", speak_reply: bool = False) -> Dict[str, Any]:
        """
        Handle either a spoken or typed user instruction smoothly without resetting context.
        Detects interrupts, "show me where X is" visual annotations, mid-task corrections,
        or executes/continues desktop workflows.
        """
        clean = (text or "").strip()
        if not clean:
            raise ValueError("Turn input cannot be empty.")

        self.voice_collab.record_turn(modality, clean)
        self.voice_collab.clear_partial()

        # 1) Immediate interrupt bypass
        intr = await asyncio.to_thread(self.handle_voice_interrupt, clean)
        if intr.get("handled"):
            msg = str(intr.get("message") or "")
            self.voice_collab.record_turn("assistant", msg)
            self._broadcast_event({"type": "computer_use_turn", "modality": modality, "status": "interrupted", "user": clean, "assistant": msg})
            if speak_reply:
                await self._maybe_speak(msg)
            return {"status": "interrupted", **intr}

        # 1b) Instant Clear Ink / Erase Annotations command
        import re as _re

        if _re.match(r"^(?:clear|erase|remove|hide)\s+(?:all\s+)?(?:ink|drawings?|annotations?|highlights?|cards?)[.!?]*$", clean, _re.IGNORECASE):
            payload = self.overlay.clear_annotations()
            msg = "Cleared desktop annotations."
            self.voice_collab.record_turn("assistant", msg)
            self._broadcast_event({"type": "computer_use_turn", "modality": modality, "status": "completed", "user": clean, "assistant": msg})
            if speak_reply:
                await self._maybe_speak(msg)
            return {"status": "completed", "response": msg, "overlay": payload}

        # 2) Visual annotation query ("Show me where the save button is" — Test F!)

        m_where = _re.match(
            r"^(?:show\s+me\s+)?where\s+(?:is\s+(?:the\s+)?|the\s+)?(.+?)(?:\s+is(?:\s+located)?)?[?!.]*$",
            clean,
            _re.IGNORECASE,
        )
        m_highlight = _re.match(r"^(?:highlight|point\s+to|circle|mark)\s+(?:the\s+)?(.+?)[?!.]*$", clean, _re.IGNORECASE)
        m_target = m_where or m_highlight
        if m_target:
            target_q = m_target.group(1).strip()
            ann_res = await asyncio.to_thread(self.annotate_query_target, target_q)
            if ann_res.get("ok"):
                tgt = ann_res["target"]
                msg = f"I highlighted '{tgt.get('label') or target_q}' on your screen at ({tgt['center'][0]}, {tgt['center'][1]})."
            else:
                msg = str(ann_res.get("message") or f"Could not find '{target_q}' on screen.")
            self.voice_collab.record_turn("assistant", msg)
            self._broadcast_event({"type": "computer_use_turn", "modality": modality, "status": "annotated" if ann_res.get("ok") else "not_found", "user": clean, "assistant": msg})
            if speak_reply:
                await self._maybe_speak(msg)
            return {"status": "annotated" if ann_res.get("ok") else "not_found", "response": msg, **ann_res}

        # 3) Mid-task correction / refinement while a plan is active
        is_correction = bool(
            _re.match(r"^(?:actually|no\s*,|instead|make\s+it|change\s+it|switch\s+to)\b", clean, _re.IGNORECASE)
        )
        if self._task_status in ("running", "awaiting_approval", "paused_user") and is_correction:
            st = self.steer_objective(clean)
            msg = f"Adjusted plan with your correction: '{clean}', preserving completed steps."
            self.voice_collab.record_turn("assistant", msg)
            self._broadcast_event({"type": "computer_use_turn", "modality": modality, "status": "steered", "user": clean, "assistant": msg})
            if speak_reply:
                await self._maybe_speak(msg)
            return {"status": "steered", "response": msg, "state": st}

        # 4) Execute full collaborative desktop task
        res = await self.run_command(clean)
        msg = str(res.get("response") or "")
        if msg:
            self.voice_collab.record_turn("assistant", msg)
        self._broadcast_event({"type": "computer_use_turn", "modality": modality, "status": res.get("status", "completed"), "user": clean, "assistant": msg})
        if msg and speak_reply:
            await self._maybe_speak(msg)
        return res

    async def _maybe_speak(self, text: str) -> None:
        if not text or self._agent_ref is None:
            return
        vm = getattr(self._agent_ref, "_voice_manager", None)
        if vm is not None and hasattr(vm, "speak"):
            try:
                await vm.speak(text, suppress_sync=True)
            except Exception:
                pass

    def get_diagnostics(self, *, query_gpu: bool = False) -> Dict[str, Any]:
        stats = self.capture.get_stats()
        if stats.capture_latency_ms > 0:
            self.diagnostics.record("frame_capture_ms", stats.capture_latency_ms)
        if stats.encode_latency_ms > 0:
            self.diagnostics.record("frame_processing_ms", stats.encode_latency_ms)
        return self.diagnostics.snapshot(query_gpu=query_gpu)

    # ── Status & Inspection ──

    def get_status(self) -> Dict[str, Any]:
        stats = self.capture.get_stats()
        last_takeover = self.takeover.get_last_takeover()
        active_win = get_active_window_info(check_responding=False)
        temporal = self.perception.get_temporal_summary()
        diag = self.get_diagnostics(query_gpu=False)
        with self._lock:
            return {
                "session_state": self._session_state,
                "control_mode": self.input.control_mode.value,
                "speed_mode": self.input.speed_mode.value,
                "paused_for_user": self.takeover.is_paused_for_user(),
                "emergency_stopped": self.takeover.is_emergency_stopped(),
                "current_objective": self._current_objective,
                "task_plan": {
                    "status": self._task_status,
                    "completed_steps": [s.to_dict() for s in self._completed_steps[-15:]],
                    "current_step": self._current_step.to_dict() if self._current_step else None,
                    "pending_steps": [s.to_dict() for s in self._pending_steps[:15]],
                },
                "pending_approvals": self.safety.get_pending_requests(),
                "capture": stats.to_dict(),
                "active_window": active_win.to_dict() if active_win else None,
                "last_takeover": last_takeover.to_dict() if last_takeover else None,
                "timeline": list(self._timeline)[-40:],
                "actions": list(self._action_history)[-20:],
                "perception": temporal,
                "memory_stats": self.memory.kg.stats(),
                "overlay": self.overlay.get_payload(),
                "voice_collab": self.voice_collab.get_state(),
                "recorder": self.recorder.get_status(),
                "live_camera": self.get_live_camera_status(),
                "diagnostics": diag,
            }

    # ── Demonstration Automation Recorder & Live Camera ──

    def _on_recorder_state(self, state: Dict[str, Any]) -> None:
        self._broadcast_event({"type": "automation_recorder_state", **state})

    def start_recorder(self, *, objective: str = "", start_hooks: bool = True) -> Dict[str, Any]:
        st = self.recorder.start(objective=objective, start_hooks=start_hooks)
        self._append_timeline("recorder_started", f"Recording manual demonstration{' for ' + objective if objective else ''}")
        self._broadcast_state()
        return st

    def stop_recorder(
        self,
        *,
        name: str = "",
        description: str = "",
        save: bool = True,
        store: Any = None,
    ) -> Dict[str, Any]:
        st = self.recorder.stop(name=name, description=description, save=save, store=store)
        saved = st.get("saved_workflow") or {}
        if saved.get("saved"):
            self._append_timeline(
                "recorder_saved",
                f"Saved automation '{saved.get('name')}' ({saved.get('step_count', 0)} steps)",
                metadata={"workflow_id": saved.get("workflow_id")},
            )
        else:
            self._append_timeline("recorder_stopped", f"Demonstration recording stopped ({st.get('step_count', 0)} steps)")
        self._broadcast_state()
        return st

    def get_recorder_status(self) -> Dict[str, Any]:
        return self.recorder.get_status()

    def update_live_camera_frame(self, image_b64: Optional[str], *, active: bool = True) -> Dict[str, Any]:
        now = time.monotonic()
        clean_b64: Optional[str] = None
        if image_b64:
            raw = str(image_b64).strip()
            if raw.startswith("data:") and "," in raw:
                raw = raw.split(",", 1)[1]
            clean_b64 = raw or None

        with self._lock:
            prev_active = self._live_camera_active
            self._live_camera_active = bool(active)
            if active and clean_b64:
                self._live_camera_frame_b64 = clean_b64
                self._live_camera_updated_at = now
            elif not active:
                self._live_camera_frame_b64 = None
                self._live_camera_updated_at = 0.0
            st = self.get_live_camera_status()

        if prev_active != bool(active):
            self._broadcast_event({"type": "camera_overlay_sync", **st})
        return st

    def get_live_camera_frame(self, max_age_sec: float = 8.0) -> Optional[str]:
        with self._lock:
            if not self._live_camera_active or not self._live_camera_frame_b64:
                return None
            if (time.monotonic() - self._live_camera_updated_at) > max_age_sec:
                return None
            return self._live_camera_frame_b64

    def get_live_camera_status(self) -> Dict[str, Any]:
        with self._lock:
            has_frame = bool(self._live_camera_frame_b64)
            age_ms = (
                int((time.monotonic() - self._live_camera_updated_at) * 1000)
                if has_frame and self._live_camera_updated_at > 0
                else None
            )
            return {
                "active": self._live_camera_active,
                "has_frame": has_frame,
                "frame_age_ms": age_ms,
                "status": "live" if self._live_camera_active else "stopped",
            }

    def get_monitors(self) -> List[Dict[str, Any]]:
        return [m.to_dict() for m in list_monitors()]

    def get_windows(self, include_minimized: bool = False) -> List[Dict[str, Any]]:
        return [w.to_dict() for w in list_windows(include_minimized=include_minimized)]


_coordinator: Optional[ComputerUseCoordinator] = None
_coordinator_lock = threading.Lock()


def get_computer_use_coordinator() -> ComputerUseCoordinator:
    global _coordinator
    with _coordinator_lock:
        if _coordinator is None:
            _coordinator = ComputerUseCoordinator()
        return _coordinator


def shutdown_computer_use() -> None:
    global _coordinator
    with _coordinator_lock:
        if _coordinator is not None:
            _coordinator.shutdown()
            _coordinator = None
