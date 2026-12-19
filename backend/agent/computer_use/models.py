"""
Data models for Indra Real-Time Computer Intelligence Engine (`computer_use`).

All subsystems (capture, perception, grounding, input, safety, lifecycle, streaming)
exchange strictly typed objects defined here so the underlying Windows implementation
stays decoupled from any specific LLM provider.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Dict, List, Optional, Tuple


class ControlMode(str, Enum):
    """Execution autonomy modes selectable by the user during a session."""

    OBSERVE = "observe"        # Vision & annotations only; zero physical OS input dispatched
    ASSIST = "assist"          # Proposes steps & requires user approval before input
    AUTONOMOUS = "autonomous"  # Executes actions (still gated on SafetyPolicy for sensitive ops)


class CursorSpeedMode(str, Enum):
    """Live-switchable physical mouse/keyboard speed presets."""

    SLOW = "slow"
    NORMAL = "normal"
    FAST = "fast"
    MAX_SAFE = "max_safe"


@dataclass(frozen=True)
class CursorSpeedProfile:
    """Kinematic tuning parameters for a CursorSpeedMode."""

    mode: CursorSpeedMode
    move_duration_min: float
    move_duration_max: float
    bezier_steps: int
    overshoot_px: int
    post_click_delay: float
    typing_interval: float
    use_smooth_curve: bool = True


CURSOR_SPEED_PROFILES: Dict[CursorSpeedMode, CursorSpeedProfile] = {
    CursorSpeedMode.SLOW: CursorSpeedProfile(
        mode=CursorSpeedMode.SLOW,
        move_duration_min=0.45,
        move_duration_max=0.75,
        bezier_steps=28,
        overshoot_px=4,
        post_click_delay=0.22,
        typing_interval=0.045,
        use_smooth_curve=True,
    ),
    CursorSpeedMode.NORMAL: CursorSpeedProfile(
        mode=CursorSpeedMode.NORMAL,
        move_duration_min=0.10,
        move_duration_max=0.18,
        bezier_steps=28,
        overshoot_px=0,
        post_click_delay=0.04,
        typing_interval=0.012,
        use_smooth_curve=True,
    ),
    CursorSpeedMode.FAST: CursorSpeedProfile(
        mode=CursorSpeedMode.FAST,
        move_duration_min=0.04,
        move_duration_max=0.08,
        bezier_steps=16,
        overshoot_px=0,
        post_click_delay=0.02,
        typing_interval=0.004,
        use_smooth_curve=True,
    ),
    CursorSpeedMode.MAX_SAFE: CursorSpeedProfile(
        mode=CursorSpeedMode.MAX_SAFE,
        move_duration_min=0.01,
        move_duration_max=0.03,
        bezier_steps=3,
        overshoot_px=0,
        post_click_delay=0.015,
        typing_interval=0.001,
        use_smooth_curve=False,
    ),
}


class ActionState(str, Enum):
    """Action lifecycle states per Spec Part P §32."""

    CREATED = "CREATED"
    VALIDATED = "VALIDATED"
    AUTHORIZED = "AUTHORIZED"
    DISPATCHED = "DISPATCHED"
    EXECUTING = "EXECUTING"
    OBSERVED = "OBSERVED"
    VERIFIED = "VERIFIED"
    COMPLETED = "COMPLETED"
    BLOCKED = "BLOCKED"
    CANCELLED = "CANCELLED"
    FAILED = "FAILED"
    TIMED_OUT = "TIMED_OUT"
    NEEDS_USER_INPUT = "NEEDS_USER_INPUT"


@dataclass(frozen=True)
class MonitorInfo:
    """Metadata describing an active physical Windows display."""

    index: int
    name: str
    left: int
    top: int
    width: int
    height: int
    scale_factor: float = 1.0
    is_primary: bool = False
    orientation: str = "landscape"

    def to_dict(self) -> Dict[str, Any]:
        return {
            "index": self.index,
            "name": self.name,
            "left": self.left,
            "top": self.top,
            "width": self.width,
            "height": self.height,
            "scale_factor": self.scale_factor,
            "is_primary": self.is_primary,
            "orientation": self.orientation,
        }


@dataclass(frozen=True)
class WindowInfo:
    """Metadata describing a visible top-level Windows application window."""

    hwnd: int
    title: str
    process_name: str
    pid: int
    rect: Tuple[int, int, int, int]  # (left, top, right, bottom)
    class_name: str = ""
    is_active: bool = False
    is_minimized: bool = False
    is_modal: bool = False
    is_responding: bool = True

    @property
    def width(self) -> int:
        return max(0, self.rect[2] - self.rect[0])

    @property
    def height(self) -> int:
        return max(0, self.rect[3] - self.rect[1])

    def to_dict(self) -> Dict[str, Any]:
        return {
            "hwnd": self.hwnd,
            "title": self.title,
            "process_name": self.process_name,
            "pid": self.pid,
            "rect": list(self.rect),
            "width": self.width,
            "height": self.height,
            "class_name": self.class_name,
            "is_active": self.is_active,
            "is_minimized": self.is_minimized,
            "is_modal": self.is_modal,
            "is_responding": self.is_responding,
        }


@dataclass
class TemporalEvents:
    """Semantic desktop transitions detected between frames."""

    screen_changed: bool = False
    window_switched: bool = False
    dialog_detected: bool = False
    resolution_changed: bool = False
    target_window_moved: bool = False
    target_window_resized: bool = False
    new_window_count: int = 0
    cursor_moved: bool = False

    def to_dict(self) -> Dict[str, Any]:
        return {
            "screen_changed": self.screen_changed,
            "window_switched": self.window_switched,
            "dialog_detected": self.dialog_detected,
            "resolution_changed": self.resolution_changed,
            "target_window_moved": self.target_window_moved,
            "target_window_resized": self.target_window_resized,
            "new_window_count": self.new_window_count,
            "cursor_moved": self.cursor_moved,
        }


@dataclass
class CapturedFrame:
    """Single captured desktop or window frame stored in the latest-frame buffer."""

    frame_id: int
    timestamp_monotonic: float
    timestamp_utc: str
    width: int
    height: int
    origin_x: int
    origin_y: int
    monitor_index: int
    target_hwnd: Optional[int]
    active_hwnd: Optional[int]
    active_window_title: str
    active_process: str
    cursor_pos: Tuple[int, int]
    scale_factor: float
    orientation: str
    backend_name: str  # "dxcam" | "mss"
    change_ratio: float
    capture_latency_ms: float
    encode_latency_ms: float
    events: TemporalEvents = field(default_factory=TemporalEvents)
    image_bgr: Any = None  # numpy.ndarray (H, W, 3) uint8
    jpeg_bytes: Optional[bytes] = None
    stream_width: int = 0
    stream_height: int = 0

    def header_dict(self) -> Dict[str, Any]:
        """Lightweight JSON-serializable header paired with binary JPEG WebSocket payloads."""
        return {
            "frame_id": self.frame_id,
            "timestamp_monotonic": round(self.timestamp_monotonic, 4),
            "timestamp_utc": self.timestamp_utc,
            "width": self.width,
            "height": self.height,
            "stream_width": self.stream_width or self.width,
            "stream_height": self.stream_height or self.height,
            "origin_x": self.origin_x,
            "origin_y": self.origin_y,
            "monitor_index": self.monitor_index,
            "target_hwnd": self.target_hwnd,
            "active_hwnd": self.active_hwnd,
            "active_window_title": self.active_window_title,
            "active_process": self.active_process,
            "cursor_pos": [self.cursor_pos[0], self.cursor_pos[1]],
            "scale_factor": self.scale_factor,
            "orientation": self.orientation,
            "backend": self.backend_name,
            "change_ratio": round(self.change_ratio, 5),
            "capture_latency_ms": round(self.capture_latency_ms, 2),
            "encode_latency_ms": round(self.encode_latency_ms, 2),
            "events": self.events.to_dict(),
        }


@dataclass
class TakeoverEvent:
    """Emitted immediately when physical user input or emergency stop interrupts automation."""

    reason: str          # "mouse_moved" | "mouse_clicked" | "mouse_scrolled" | "key_pressed" | "double_escape" | "manual_stop"
    detail: str
    timestamp_utc: str
    cursor_pos: Optional[Tuple[int, int]] = None
    latency_ms: float = 0.0

    def to_dict(self) -> Dict[str, Any]:
        return {
            "reason": self.reason,
            "detail": self.detail,
            "timestamp_utc": self.timestamp_utc,
            "cursor_pos": list(self.cursor_pos) if self.cursor_pos else None,
            "latency_ms": round(self.latency_ms, 2),
        }


@dataclass
class GroundedTarget:
    """Identifiable on-screen interactive target resolved by Perception / Grounding."""

    element_id: str
    element_type: str       # button | edit | menuitem | tab | hyperlink | ocr_text | cv_box | vlm_target
    label: str
    bounds: Tuple[int, int, int, int]  # (left, top, right, bottom) physical screen px
    window_hwnd: Optional[int] = None
    window_title: str = ""
    process_name: str = ""
    detection_method: str = "uia"      # uia | ocr_tesseract | ocr_winrt | cv_box | vlm
    confidence: float = 0.85
    timestamp_monotonic: float = 0.0
    valid: bool = True
    enabled: bool = True
    focused: bool = False
    clickable: bool = True
    editable: bool = False
    automation_id: str = ""
    region: str = "main_content"
    patterns: Tuple[str, ...] = ()
    metadata: Dict[str, Any] = field(default_factory=dict)

    @property
    def center(self) -> Tuple[int, int]:
        return ((self.bounds[0] + self.bounds[2]) // 2, (self.bounds[1] + self.bounds[3]) // 2)

    @property
    def width(self) -> int:
        return max(0, self.bounds[2] - self.bounds[0])

    @property
    def height(self) -> int:
        return max(0, self.bounds[3] - self.bounds[1])

    def to_dict(self) -> Dict[str, Any]:
        return {
            "element_id": self.element_id,
            "element_type": self.element_type,
            "label": self.label,
            "bounds": list(self.bounds),
            "center": [self.center[0], self.center[1]],
            "window_hwnd": self.window_hwnd,
            "window_title": self.window_title,
            "process_name": self.process_name,
            "detection_method": self.detection_method,
            "confidence": round(self.confidence, 3),
            "timestamp_monotonic": round(self.timestamp_monotonic, 4),
            "valid": self.valid,
            "enabled": self.enabled,
            "focused": self.focused,
            "clickable": self.clickable,
            "editable": self.editable,
            "automation_id": self.automation_id,
            "region": self.region,
            "patterns": list(self.patterns),
        }


@dataclass
class SemanticTransition:
    """Meaningful temporal visual state transition observed across consecutive snapshots."""

    kind: str  # window_switched | dialog_opened | dialog_closed | controls_appeared | control_state_changed | text_changed | layout_shifted
    summary: str
    timestamp_utc: str
    frame_id: int
    details: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "kind": self.kind,
            "summary": self.summary,
            "timestamp_utc": self.timestamp_utc,
            "frame_id": self.frame_id,
            "details": self.details,
        }


@dataclass
class CaptureStats:
    """Rolling capture & streaming telemetry surfaced to developer diagnostics."""

    running: bool = False
    permission_granted: bool = False
    backend: str = "uninitialized"
    target_fps: float = 15.0
    actual_fps: float = 0.0
    frames_captured: int = 0
    frames_encoded: int = 0
    dropped_frames: int = 0
    capture_latency_ms: float = 0.0
    encode_latency_ms: float = 0.0
    last_change_ratio: float = 0.0
    monitor_index: int = 0
    target_hwnd: Optional[int] = None
    resolution: Tuple[int, int] = (0, 0)
    scale_factor: float = 1.0
    orientation: str = "landscape"
    active_window: str = ""
    cursor_pos: Tuple[int, int] = (0, 0)
    last_error: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "running": self.running,
            "permission_granted": self.permission_granted,
            "backend": self.backend,
            "target_fps": self.target_fps,
            "actual_fps": round(self.actual_fps, 1),
            "frames_captured": self.frames_captured,
            "frames_encoded": self.frames_encoded,
            "dropped_frames": self.dropped_frames,
            "capture_latency_ms": round(self.capture_latency_ms, 2),
            "encode_latency_ms": round(self.encode_latency_ms, 2),
            "last_change_ratio": round(self.last_change_ratio, 4),
            "monitor_index": self.monitor_index,
            "target_hwnd": self.target_hwnd,
            "resolution": [self.resolution[0], self.resolution[1]],
            "scale_factor": self.scale_factor,
            "orientation": self.orientation,
            "active_window": self.active_window,
            "cursor_pos": [self.cursor_pos[0], self.cursor_pos[1]],
            "last_error": self.last_error,
        }


__all__ = [
    "ActionState",
    "CURSOR_SPEED_PROFILES",
    "CaptureStats",
    "CapturedFrame",
    "ControlMode",
    "CursorSpeedMode",
    "CursorSpeedProfile",
    "GroundedTarget",
    "MonitorInfo",
    "SemanticTransition",
    "TakeoverEvent",
    "TemporalEvents",
    "WindowInfo",
]
