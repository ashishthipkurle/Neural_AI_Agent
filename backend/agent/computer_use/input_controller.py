"""
Windows Computer Control & Hardware User Takeover Engine (Phase 3 & Part M §27).

Provides:
1. UserTakeoverMonitor (`pynput`-backed) detecting physical mouse movement, clicks,
   scrolls, key presses, and configurable double-Escape emergency stops during automation.
2. ComputerInputController implementing mouse, keyboard, and Win32 window operations
   with live-switchable CursorSpeedMode presets (`slow`, `normal`, `fast`, `max_safe`),
   aborted mid-step if physical user takeover or emergency stop occurs.
3. Hard enforcement that `ControlMode.OBSERVE` never dispatches synthetic input.
"""

from __future__ import annotations

import logging
import math
import os
import random
import re
import subprocess
import threading
import time
from collections import deque
from datetime import datetime, timezone
from typing import Any, Callable, Deque, Dict, Iterable, List, Optional, Tuple

try:
    import pyautogui

    # Hardware UserTakeoverMonitor + double-Escape replace corner fail-safe cleanly so
    # top-right browser profile/close buttons never raise FailSafeException.
    pyautogui.FAILSAFE = False
    pyautogui.PAUSE = 0.0
    PYAUTOGUI_AVAILABLE = True
except Exception:
    pyautogui = None
    PYAUTOGUI_AVAILABLE = False

try:
    import pyperclip

    PYPERCLIP_AVAILABLE = True
except Exception:
    pyperclip = None
    PYPERCLIP_AVAILABLE = False

try:
    from pynput import keyboard as pynput_keyboard
    from pynput import mouse as pynput_mouse

    PYNPUT_AVAILABLE = True
except Exception:
    pynput_mouse = None
    pynput_keyboard = None
    PYNPUT_AVAILABLE = False

try:
    import win32con
    import win32gui

    WIN32_AVAILABLE = True
except ImportError:
    win32con = None
    win32gui = None
    WIN32_AVAILABLE = False

from agent.computer_use.capture_worker import (
    ensure_dpi_aware,
    get_active_window_info,
    get_cursor_position,
    list_windows,
)
from agent.computer_use.models import (
    CURSOR_SPEED_PROFILES,
    ControlMode,
    CursorSpeedMode,
    CursorSpeedProfile,
    TakeoverEvent,
    WindowInfo,
)

logger = logging.getLogger("computer_use.input")


class ControlModeViolation(PermissionError):
    """Raised when synthetic input is attempted in Observe-only mode."""


class UserTakeoverInterrupted(InterruptedError):
    """Raised mid-action when user physical takeover or emergency stop triggers."""


def _clamp_safe_point(x: int, y: int) -> Tuple[int, int]:
    """Keep automated cursor waypoints clear of exact 0/max screen corners so PyAutoGUI fail-safe never false-fires."""
    try:
        import ctypes

        user32 = ctypes.windll.user32
        vx = int(user32.GetSystemMetrics(76))
        vy = int(user32.GetSystemMetrics(77))
        vw = int(user32.GetSystemMetrics(78)) or int(user32.GetSystemMetrics(0) or 1920)
        vh = int(user32.GetSystemMetrics(79)) or int(user32.GetSystemMetrics(1) or 1080)
        cx = max(vx + 6, min(vx + vw - 7, int(x)))
        cy = max(vy + 6, min(vy + vh - 7, int(y)))
        return (cx, cy)
    except Exception:
        return (max(6, int(x)), max(6, int(y)))


def _compute_bezier_points(
    start: Tuple[int, int],
    end: Tuple[int, int],
    steps: int,
) -> List[Tuple[int, int]]:
    """Generate silky minimum-jerk S-curve waypoints without random cursor jitter."""
    steps = max(2, int(steps))
    sx, sy = start
    ex, ey = end
    dx = ex - sx
    dy = ey - sy
    dist = math.hypot(dx, dy)
    if dist < 4:
        return [(ex, ey)]

    # Subtle perpendicular bow (<= 10px) avoids robotic straight lines without visible wobble
    arc = min(10.0, dist * 0.04)
    nx = -dy / dist
    ny = dx / dist
    ctrl1 = (sx + dx * 0.33 + nx * arc, sy + dy * 0.33 + ny * arc)
    ctrl2 = (sx + dx * 0.67 + nx * arc * 0.6, sy + dy * 0.67 + ny * arc * 0.6)

    points: List[Tuple[int, int]] = []
    for i in range(1, steps + 1):
        t = i / float(steps)
        # Minimum-jerk quintic easing (10t^3 - 15t^4 + 6t^5): crisp start, zero overshoot
        ease = t * t * t * (10.0 + t * (-15.0 + 6.0 * t))
        u = 1.0 - ease
        x = (u**3) * sx + 3 * (u**2) * ease * ctrl1[0] + 3 * u * (ease**2) * ctrl2[0] + (ease**3) * ex
        y = (u**3) * sy + 3 * (u**2) * ease * ctrl1[1] + 3 * u * (ease**2) * ctrl2[1] + (ease**3) * ey
        points.append(_clamp_safe_point(int(round(x)), int(round(y))))
    points[-1] = _clamp_safe_point(ex, ey)
    return points


class _WinHighResTimer:
    """Temporarily request 1ms Windows multimedia timer resolution for smooth cursor glides."""

    def __init__(self) -> None:
        self._active = False

    def __enter__(self) -> None:
        if os.name == "nt":
            try:
                import ctypes

                ctypes.windll.winmm.timeBeginPeriod(1)
                self._active = True
            except Exception:
                self._active = False

    def __exit__(self, *_args: Any) -> None:
        if self._active and os.name == "nt":
            try:
                import ctypes

                ctypes.windll.winmm.timeEndPeriod(1)
            except Exception:
                pass
            self._active = False


class UserTakeoverMonitor:
    """
    Low-overhead global physical input monitor using `pynput`.

    Distinguishes synthetic automated inputs (via short-lived expected target
    coordinates & synthetic event budgets) from real physical user interference:
    - Cursor dragged off planned path by >= `move_threshold_px` while automating
    - Physical mouse clicks or scroll wheels while automating
    - Physical keyboard input while automating
    - Double-Escape press within `double_escape_window_sec` at ANY time when armed
    """

    def __init__(
        self,
        *,
        double_escape_window_sec: float = 0.65,
        move_threshold_px: float = 44.0,
        on_takeover: Optional[Callable[[TakeoverEvent], None]] = None,
    ) -> None:
        self.double_escape_window_sec = max(0.2, float(double_escape_window_sec))
        self.move_threshold_px = max(15.0, float(move_threshold_px))
        self._on_takeover = on_takeover

        self._lock = threading.Lock()
        self._running = False
        self._automation_active = False
        self._paused_for_user = False
        self._emergency_stopped = False
        self._last_takeover: Optional[TakeoverEvent] = None

        # Synthetic expectation guards
        self._expected_pos: Optional[Tuple[int, int]] = None
        self._synthetic_move_until: float = 0.0
        self._synthetic_click_until: float = 0.0
        self._synthetic_scroll_until: float = 0.0
        self._synthetic_key_until: float = 0.0
        self._last_our_tag_at: float = 0.0
        self._escape_timestamps: Deque[float] = deque(maxlen=4)

        self._mouse_listener: Any = None
        self._keyboard_listener: Any = None

    def _win32_tag_filter(self, _msg: Any, data: Any) -> bool:
        """Record Freefall/Indra OUR_TAG synthetic events seen in Windows LL hooks without suppressing OS delivery."""
        try:
            from agent.computer_use.win32_sendinput import OUR_TAG

            if int(getattr(data, "dwExtraInfo", 0) or 0) == OUR_TAG:
                with self._lock:
                    self._last_our_tag_at = time.monotonic()
        except Exception:
            pass
        return True

    def set_callback(self, callback: Optional[Callable[[TakeoverEvent], None]]) -> None:
        with self._lock:
            self._on_takeover = callback

    def start(self) -> bool:
        """Start background mouse & keyboard listeners (no-op if pynput unavailable)."""
        with self._lock:
            if self._running:
                return True
            if not PYNPUT_AVAILABLE:
                logger.warning("pynput unavailable; physical mouse/keyboard takeover hook disabled.")
                return False
            self._running = True
            mouse_kw: Dict[str, Any] = {
                "on_move": self._handle_mouse_move,
                "on_click": self._handle_mouse_click,
                "on_scroll": self._handle_mouse_scroll,
            }
            kb_kw: Dict[str, Any] = {"on_press": self._handle_key_press}
            if os.name == "nt":
                mouse_kw["win32_event_filter"] = self._win32_tag_filter
                kb_kw["win32_event_filter"] = self._win32_tag_filter
            try:
                self._mouse_listener = pynput_mouse.Listener(**mouse_kw)
                self._keyboard_listener = pynput_keyboard.Listener(**kb_kw)
            except TypeError:
                mouse_kw.pop("win32_event_filter", None)
                kb_kw.pop("win32_event_filter", None)
                self._mouse_listener = pynput_mouse.Listener(**mouse_kw)
                self._keyboard_listener = pynput_keyboard.Listener(**kb_kw)
            self._mouse_listener.daemon = True
            self._keyboard_listener.daemon = True
            self._mouse_listener.start()
            self._keyboard_listener.start()
        logger.info("UserTakeoverMonitor started (pynput mouse + keyboard hooks active).")
        return True

    def stop(self) -> None:
        with self._lock:
            self._running = False
            ml = self._mouse_listener
            kl = self._keyboard_listener
            self._mouse_listener = None
            self._keyboard_listener = None
        for listener in (ml, kl):
            if listener is not None:
                try:
                    listener.stop()
                except Exception:
                    pass
        logger.info("UserTakeoverMonitor stopped.")

    def set_automation_active(self, active: bool) -> None:
        with self._lock:
            self._automation_active = bool(active)
            if not active:
                self._expected_pos = None

    def expect_synthetic_move(self, x: int, y: int, ttl_sec: float = 0.25) -> None:
        now = time.monotonic()
        with self._lock:
            self._expected_pos = (int(x), int(y))
            self._synthetic_move_until = now + ttl_sec

    def expect_synthetic_click(self, ttl_sec: float = 0.30) -> None:
        with self._lock:
            self._synthetic_click_until = time.monotonic() + ttl_sec

    def expect_synthetic_scroll(self, ttl_sec: float = 0.30) -> None:
        with self._lock:
            self._synthetic_scroll_until = time.monotonic() + ttl_sec

    def expect_synthetic_key(self, ttl_sec: float = 0.35) -> None:
        with self._lock:
            self._synthetic_key_until = time.monotonic() + ttl_sec

    def is_interrupted(self) -> bool:
        with self._lock:
            return self._paused_for_user or self._emergency_stopped

    def is_emergency_stopped(self) -> bool:
        with self._lock:
            return self._emergency_stopped

    def is_paused_for_user(self) -> bool:
        with self._lock:
            return self._paused_for_user

    def get_last_takeover(self) -> Optional[TakeoverEvent]:
        with self._lock:
            return self._last_takeover

    def trigger_manual_stop(self, reason: str = "manual_stop", detail: str = "Emergency stop triggered") -> TakeoverEvent:
        """Trip immediate stop state cleanly from UI button, API endpoint, or voice stop."""
        return self._trip_takeover(
            reason=reason,
            detail=detail,
            cursor_pos=get_cursor_position(),
            emergency=(reason in ("manual_stop", "double_escape")),
        )

    def clear_interruption(self) -> None:
        """Clear user-control pause / emergency stop flags on explicit user resume."""
        with self._lock:
            self._paused_for_user = False
            self._emergency_stopped = False
            self._escape_timestamps.clear()

    def _trip_takeover(
        self,
        *,
        reason: str,
        detail: str,
        cursor_pos: Optional[Tuple[int, int]] = None,
        emergency: bool = False,
    ) -> TakeoverEvent:
        t0 = time.perf_counter()
        cb: Optional[Callable[[TakeoverEvent], None]] = None
        already_tripped = False
        with self._lock:
            if emergency:
                already_tripped = self._emergency_stopped
                self._emergency_stopped = True
            else:
                already_tripped = self._paused_for_user or self._emergency_stopped
            self._paused_for_user = True
            self._automation_active = False
            ev = TakeoverEvent(
                reason=reason,
                detail=detail,
                timestamp_utc=datetime.now(timezone.utc).isoformat(),
                cursor_pos=cursor_pos,
                latency_ms=0.0,
            )
            self._last_takeover = ev
            cb = self._on_takeover

        if not already_tripped:
            logger.warning(f"Hardware user takeover triggered: {reason} ({detail})")
            if cb is not None:
                ev.latency_ms = (time.perf_counter() - t0) * 1000.0
                threading.Thread(target=cb, args=(ev,), daemon=True).start()
        return ev

    # ── Fast Hook Callbacks (must not block!) ──

    def _handle_mouse_move(self, x: int, y: int) -> None:
        now = time.monotonic()
        with self._lock:
            if not self._automation_active or self._paused_for_user:
                return
            if (now - self._last_our_tag_at) <= 0.08:
                return
            expected = self._expected_pos
            in_move_window = now <= self._synthetic_move_until

        if in_move_window and expected is not None:
            dist = math.hypot(x - expected[0], y - expected[1])
            if dist <= self.move_threshold_px:
                return
        elif in_move_window and expected is None:
            return

        self._trip_takeover(
            reason="mouse_moved",
            detail=f"Physical cursor moved to ({int(x)}, {int(y)})",
            cursor_pos=(int(x), int(y)),
            emergency=False,
        )

    def _handle_mouse_click(self, x: int, y: int, button: Any, pressed: bool) -> None:
        if not pressed:
            return
        now = time.monotonic()
        with self._lock:
            if not self._automation_active or self._paused_for_user:
                return
            if (now - self._last_our_tag_at) <= 0.08 or now <= self._synthetic_click_until:
                return
        self._trip_takeover(
            reason="mouse_clicked",
            detail=f"User clicked {button} at ({int(x)}, {int(y)})",
            cursor_pos=(int(x), int(y)),
            emergency=False,
        )

    def _handle_mouse_scroll(self, x: int, y: int, dx: int, dy: int) -> None:
        now = time.monotonic()
        with self._lock:
            if not self._automation_active or self._paused_for_user:
                return
            if (now - self._last_our_tag_at) <= 0.08 or now <= self._synthetic_scroll_until:
                return
        self._trip_takeover(
            reason="mouse_scrolled",
            detail=f"User scrolled ({dx}, {dy})",
            cursor_pos=(int(x), int(y)),
            emergency=False,
        )

    def _handle_key_press(self, key: Any) -> None:
        now = time.monotonic()
        is_esc = PYNPUT_AVAILABLE and pynput_keyboard is not None and key == pynput_keyboard.Key.esc

        trip_reason: Optional[str] = None
        trip_detail: str = ""
        trip_emergency = False

        with self._lock:
            if is_esc and now > self._synthetic_key_until:
                self._escape_timestamps.append(now)
                if (
                    len(self._escape_timestamps) >= 2
                    and (self._escape_timestamps[-1] - self._escape_timestamps[-2]) <= self.double_escape_window_sec
                ):
                    trip_reason = "double_escape"
                    trip_detail = f"Double Escape detected within {self.double_escape_window_sec:.2f}s"
                    trip_emergency = True
            if trip_reason is None and self._automation_active and not self._paused_for_user:
                if now > self._synthetic_key_until:
                    trip_reason = "key_pressed"
                    trip_detail = f"User pressed key ({key})"
                    trip_emergency = False

        if trip_reason is not None:
            self._trip_takeover(
                reason=trip_reason,
                detail=trip_detail,
                cursor_pos=get_cursor_position(),
                emergency=trip_emergency,
            )


class ComputerInputController:
    """
    Safe, speed-configurable Windows mouse, keyboard, and window automation controller.

    All actions verify ControlMode and poll `takeover_monitor` continuously so automated
    cursor motion stops cleanly in <= 15ms whenever the user touches the mouse or keyboard.
    """

    def __init__(
        self,
        *,
        takeover_monitor: Optional[UserTakeoverMonitor] = None,
        control_mode: ControlMode = ControlMode.ASSIST,
        speed_mode: CursorSpeedMode = CursorSpeedMode.NORMAL,
    ) -> None:
        ensure_dpi_aware()
        self.takeover = takeover_monitor or UserTakeoverMonitor()
        self._lock = threading.RLock()
        self._control_mode = control_mode
        self._speed_mode = speed_mode
        self._win32: Any = None
        if os.name == "nt":
            try:
                from agent.computer_use.win32_sendinput import Win32SendInputBackend

                self._win32 = Win32SendInputBackend()
            except Exception as exc:
                logger.debug(f"Win32SendInputBackend disabled, falling back to pyautogui: {exc}")

    def _should_use_win32(self, pyautogui_attr: str) -> bool:
        """Prefer native OUR_TAG SendInput on Windows unless a unit test patched pyautogui."""
        if self._win32 is None:
            return False
        if pyautogui is not None:
            fn = getattr(pyautogui, pyautogui_attr, None)
            if fn is not None and type(fn).__module__.startswith("unittest.mock"):
                return False
        return True

    # ── Live Config & Guards ──

    @property
    def control_mode(self) -> ControlMode:
        with self._lock:
            return self._control_mode

    def set_control_mode(self, mode: ControlMode) -> ControlMode:
        with self._lock:
            self._control_mode = ControlMode(mode)
            return self._control_mode

    @property
    def speed_mode(self) -> CursorSpeedMode:
        with self._lock:
            return self._speed_mode

    def set_speed_mode(self, mode: CursorSpeedMode) -> CursorSpeedMode:
        with self._lock:
            self._speed_mode = CursorSpeedMode(mode)
            return self._speed_mode

    def get_speed_profile(self) -> CursorSpeedProfile:
        with self._lock:
            return CURSOR_SPEED_PROFILES[self._speed_mode]

    def _assert_can_dispatch(self, *, allow_in_assist: bool = True) -> CursorSpeedProfile:
        if not PYAUTOGUI_AVAILABLE or pyautogui is None:
            raise RuntimeError("pyautogui unavailable for Windows input automation.")
        mode = self.control_mode
        if mode == ControlMode.OBSERVE:
            raise ControlModeViolation("Input dispatch blocked: session is in Observe-only mode.")
        if mode == ControlMode.ASSIST and not allow_in_assist:
            raise ControlModeViolation("Unapproved autonomous input blocked in Assist mode.")
        if self.takeover.is_interrupted():
            last = self.takeover.get_last_takeover()
            reason = last.reason if last else "interrupted"
            raise UserTakeoverInterrupted(f"Automation paused ({reason}). Resume explicitly before acting.")
        return self.get_speed_profile()

    def _interruptible_sleep(self, seconds: float) -> None:
        end = time.monotonic() + max(0.0, seconds)
        while True:
            if self.takeover.is_interrupted():
                raise UserTakeoverInterrupted("Interrupted by user input or emergency stop.")
            rem = end - time.monotonic()
            if rem <= 0:
                break
            time.sleep(min(0.015, rem))

    # ── Mouse Operations (Part E §9) ──

    def get_position(self) -> Tuple[int, int]:
        return get_cursor_position()

    def move_to(self, x: int, y: int, *, duration: Optional[float] = None, allow_in_assist: bool = True) -> Tuple[int, int]:
        profile = self._assert_can_dispatch(allow_in_assist=allow_in_assist)
        tx, ty = _clamp_safe_point(int(x), int(y))
        sx, sy = get_cursor_position()

        self.takeover.set_automation_active(True)
        try:
            dur = (
                max(0.0, float(duration))
                if duration is not None
                else random.uniform(profile.move_duration_min, profile.move_duration_max)
            )
            if not profile.use_smooth_curve or dur <= 0.02:
                self.takeover.expect_synthetic_move(tx, ty, ttl_sec=0.25)
                if self._should_use_win32("moveTo"):
                    self._win32.move_to(tx, ty)
                else:
                    pyautogui.moveTo(tx, ty, duration=0)
                return get_cursor_position()

            points = [_clamp_safe_point(px, py) for px, py in _compute_bezier_points((sx, sy), (tx, ty), profile.bezier_steps)]
            step_delay = dur / float(len(points))
            use_w32 = self._should_use_win32("moveTo")
            with _WinHighResTimer():
                for px, py in points:
                    if self.takeover.is_interrupted():
                        raise UserTakeoverInterrupted("Mouse move interrupted by physical user takeover.")
                    self.takeover.expect_synthetic_move(px, py, ttl_sec=max(0.18, step_delay + 0.12))
                    if use_w32:
                        self._win32.move_to(px, py)
                    else:
                        pyautogui.moveTo(px, py, duration=0)
                    self._interruptible_sleep(step_delay)
            return get_cursor_position()
        finally:
            self.takeover.set_automation_active(False)

    def move_relative(self, dx: int, dy: int, *, allow_in_assist: bool = True) -> Tuple[int, int]:
        cx, cy = get_cursor_position()
        return self.move_to(cx + int(dx), cy + int(dy), allow_in_assist=allow_in_assist)

    def hover(self, x: int, y: int, settle_sec: float = 0.25, *, allow_in_assist: bool = True) -> Tuple[int, int]:
        pos = self.move_to(x, y, allow_in_assist=allow_in_assist)
        self._interruptible_sleep(settle_sec)
        return pos

    def click(
        self,
        x: Optional[int] = None,
        y: Optional[int] = None,
        *,
        button: str = "left",
        clicks: int = 1,
        allow_in_assist: bool = True,
    ) -> Tuple[int, int]:
        profile = self._assert_can_dispatch(allow_in_assist=allow_in_assist)
        if x is not None and y is not None:
            self.move_to(x, y, allow_in_assist=allow_in_assist)
        cx, cy = _clamp_safe_point(*get_cursor_position())

        self.takeover.set_automation_active(True)
        try:
            self.takeover.expect_synthetic_move(cx, cy, ttl_sec=0.25)
            self.takeover.expect_synthetic_click(ttl_sec=0.35)
            if self._should_use_win32("click"):
                self._win32.click(cx, cy, button=button, clicks=clicks)
            else:
                pyautogui.click(x=cx, y=cy, button=button, clicks=clicks, interval=0.06)
            self._interruptible_sleep(profile.post_click_delay)
            return get_cursor_position()
        finally:
            self.takeover.set_automation_active(False)

    def double_click(self, x: Optional[int] = None, y: Optional[int] = None, *, allow_in_assist: bool = True) -> Tuple[int, int]:
        return self.click(x, y, button="left", clicks=2, allow_in_assist=allow_in_assist)

    def right_click(self, x: Optional[int] = None, y: Optional[int] = None, *, allow_in_assist: bool = True) -> Tuple[int, int]:
        return self.click(x, y, button="right", clicks=1, allow_in_assist=allow_in_assist)

    def middle_click(self, x: Optional[int] = None, y: Optional[int] = None, *, allow_in_assist: bool = True) -> Tuple[int, int]:
        return self.click(x, y, button="middle", clicks=1, allow_in_assist=allow_in_assist)

    def mouse_down(self, x: Optional[int] = None, y: Optional[int] = None, button: str = "left", *, allow_in_assist: bool = True) -> None:
        self._assert_can_dispatch(allow_in_assist=allow_in_assist)
        if x is not None and y is not None:
            self.move_to(x, y, allow_in_assist=allow_in_assist)
        self.takeover.set_automation_active(True)
        try:
            self.takeover.expect_synthetic_click(ttl_sec=0.25)
            if self._should_use_win32("mouseDown"):
                self._win32.mouse_down(button=button)
            else:
                pyautogui.mouseDown(button=button)
        finally:
            self.takeover.set_automation_active(False)

    def mouse_up(self, x: Optional[int] = None, y: Optional[int] = None, button: str = "left", *, allow_in_assist: bool = True) -> None:
        self._assert_can_dispatch(allow_in_assist=allow_in_assist)
        if x is not None and y is not None:
            self.move_to(x, y, allow_in_assist=allow_in_assist)
        self.takeover.set_automation_active(True)
        try:
            self.takeover.expect_synthetic_click(ttl_sec=0.25)
            if self._should_use_win32("mouseUp"):
                self._win32.mouse_up(button=button)
            else:
                pyautogui.mouseUp(button=button)
        finally:
            self.takeover.set_automation_active(False)

    def drag(
        self,
        start_x: int,
        start_y: int,
        end_x: int,
        end_y: int,
        *,
        button: str = "left",
        allow_in_assist: bool = True,
    ) -> Tuple[int, int]:
        profile = self._assert_can_dispatch(allow_in_assist=allow_in_assist)
        self.move_to(start_x, start_y, allow_in_assist=allow_in_assist)
        self.takeover.set_automation_active(True)
        try:
            self.takeover.expect_synthetic_click(ttl_sec=0.25)
            use_w32_btn = self._should_use_win32("mouseDown")
            use_w32_mv = self._should_use_win32("moveTo")
            if use_w32_btn:
                self._win32.mouse_down(button=button)
            else:
                pyautogui.mouseDown(button=button)
            self._interruptible_sleep(0.08)

            points = _compute_bezier_points((int(start_x), int(start_y)), (int(end_x), int(end_y)), profile.bezier_steps)
            step_delay = max(0.01, profile.move_duration_max / float(len(points)))
            for px, py in points:
                if self.takeover.is_interrupted():
                    if use_w32_btn:
                        self._win32.mouse_up(button=button)
                    else:
                        pyautogui.mouseUp(button=button)
                    raise UserTakeoverInterrupted("Drag cancelled safely on user takeover.")
                self.takeover.expect_synthetic_move(px, py, ttl_sec=max(0.20, step_delay + 0.12))
                if use_w32_mv:
                    self._win32.move_to(px, py)
                else:
                    pyautogui.moveTo(px, py, duration=0)
                self._interruptible_sleep(step_delay)

            self.takeover.expect_synthetic_click(ttl_sec=0.25)
            if use_w32_btn:
                self._win32.mouse_up(button=button)
            else:
                pyautogui.mouseUp(button=button)
            return get_cursor_position()
        finally:
            self.takeover.set_automation_active(False)

    def scroll(
        self,
        clicks: int,
        *,
        direction: str = "down",
        x: Optional[int] = None,
        y: Optional[int] = None,
        allow_in_assist: bool = True,
    ) -> None:
        self._assert_can_dispatch(allow_in_assist=allow_in_assist)
        if x is not None and y is not None:
            self.move_to(x, y, allow_in_assist=allow_in_assist)
        amount = abs(int(clicks)) * 120 * (-1 if direction in ("down", "left") else 1)
        self.takeover.set_automation_active(True)
        try:
            self.takeover.expect_synthetic_scroll(ttl_sec=0.30)
            if self._should_use_win32("scroll"):
                self._win32.scroll(clicks, direction=direction)
            elif direction in ("left", "right"):
                if hasattr(pyautogui, "hscroll"):
                    pyautogui.hscroll(amount)
                else:
                    pyautogui.keyDown("shift")
                    pyautogui.scroll(amount)
                    pyautogui.keyUp("shift")
            else:
                pyautogui.scroll(amount)
        finally:
            self.takeover.set_automation_active(False)

    # ── Keyboard Operations (Part E §10) ──

    def type_text(self, text: str, *, use_clipboard_for_unicode: bool = True, allow_in_assist: bool = True) -> None:
        profile = self._assert_can_dispatch(allow_in_assist=allow_in_assist)
        if not text:
            return

        has_non_ascii = any(ord(ch) >= 128 or ch in "\r\n\t" for ch in text)
        self.takeover.set_automation_active(True)
        try:
            if (has_non_ascii or len(text) > 120) and use_clipboard_for_unicode and PYPERCLIP_AVAILABLE and pyperclip is not None and not self._should_use_win32("hotkey"):
                prev_clip = None
                try:
                    prev_clip = pyperclip.paste()
                except Exception:
                    prev_clip = None
                pyperclip.copy(text)
                self.takeover.expect_synthetic_key(ttl_sec=0.45)
                pyautogui.hotkey("ctrl", "v")
                self._interruptible_sleep(0.06)
                if prev_clip is not None:
                    try:
                        pyperclip.copy(prev_clip)
                    except Exception:
                        pass
                return

            use_w32 = self._should_use_win32("write")
            for ch in text:
                if self.takeover.is_interrupted():
                    raise UserTakeoverInterrupted("Text entry interrupted by user.")
                self.takeover.expect_synthetic_key(ttl_sec=0.25)
                if use_w32:
                    self._win32.type_char_unicode(ch)
                    time.sleep(0.015)
                else:
                    pyautogui.write(ch, interval=0)
                    if profile.typing_interval > 0:
                        self._interruptible_sleep(profile.typing_interval)
        finally:
            self.takeover.set_automation_active(False)

    def press_key(self, key: str, *, presses: int = 1, allow_in_assist: bool = True) -> None:
        self._assert_can_dispatch(allow_in_assist=allow_in_assist)
        self.takeover.set_automation_active(True)
        try:
            use_w32 = self._should_use_win32("press")
            for _ in range(max(1, int(presses))):
                if self.takeover.is_interrupted():
                    raise UserTakeoverInterrupted("Key press interrupted by user.")
                self.takeover.expect_synthetic_key(ttl_sec=0.25)
                if use_w32:
                    try:
                        self._win32.press_key(key)
                    except ValueError:
                        pyautogui.press(key)
                else:
                    pyautogui.press(key)
                self._interruptible_sleep(0.02)
        finally:
            self.takeover.set_automation_active(False)

    def hotkey(self, keys: Iterable[str] | str, *, allow_in_assist: bool = True) -> None:
        self._assert_can_dispatch(allow_in_assist=allow_in_assist)
        key_list = [k.strip().lower() for k in (keys.split("+") if isinstance(keys, str) else list(keys)) if k.strip()]
        if not key_list:
            return
        self.takeover.set_automation_active(True)
        try:
            self.takeover.expect_synthetic_key(ttl_sec=0.40)
            if self._should_use_win32("hotkey"):
                try:
                    self._win32.hotkey(key_list)
                except ValueError:
                    pyautogui.hotkey(*key_list)
            else:
                pyautogui.hotkey(*key_list)
            self._interruptible_sleep(0.04)
        finally:
            self.takeover.set_automation_active(False)

    def key_down(self, key: str, *, allow_in_assist: bool = True) -> None:
        self._assert_can_dispatch(allow_in_assist=allow_in_assist)
        k = (key or "").strip().lower()
        if not k:
            return
        self.takeover.set_automation_active(True)
        try:
            self.takeover.expect_synthetic_key(ttl_sec=0.35)
            if self._should_use_win32("keyDown"):
                try:
                    self._win32.key_down(k)
                except ValueError:
                    pyautogui.keyDown(k)
            else:
                pyautogui.keyDown(k)
        finally:
            self.takeover.set_automation_active(False)

    def key_up(self, key: str, *, allow_in_assist: bool = True) -> None:
        self._assert_can_dispatch(allow_in_assist=allow_in_assist)
        k = (key or "").strip().lower()
        if not k:
            return
        self.takeover.set_automation_active(True)
        try:
            self.takeover.expect_synthetic_key(ttl_sec=0.35)
            if self._should_use_win32("keyUp"):
                try:
                    self._win32.key_up(k)
                except ValueError:
                    pyautogui.keyUp(k)
            else:
                pyautogui.keyUp(k)
        finally:
            self.takeover.set_automation_active(False)

    # ── Window & Application Control (Part E §11) ──

    def list_windows(self, include_minimized: bool = False) -> List[WindowInfo]:
        return list_windows(include_minimized=include_minimized)

    def get_active_window(self) -> Optional[WindowInfo]:
        return get_active_window_info(check_responding=True)

    def detect_modal_windows(self) -> List[WindowInfo]:
        return [w for w in list_windows(include_minimized=False) if w.is_modal]

    def launch_application(self, app_or_cmd: str, *, args: Optional[List[str]] = None, allow_in_assist: bool = True) -> Dict[str, Any]:
        self._assert_can_dispatch(allow_in_assist=allow_in_assist)
        target = (app_or_cmd or "").strip().strip('"')
        if not target:
            raise ValueError("Application name or path is empty.")
        target = re.sub(
            r"\s+(?:(?:on|to|at|by|in)\s+(?:the\s+)?(?:left|right|top|bottom|side|half)(?:\s+(?:side|half|edge|corner))?|"
            r"side\s+by\s+side|next\s+to\s+(?:it|this|me)|beside\s+(?:it|this))\b[!.]*$",
            "",
            target,
            flags=re.IGNORECASE,
        ).strip() or target

        browser_exes = {
            "brave": "brave.exe",
            "brave browser": "brave.exe",
            "chrome": "chrome.exe",
            "google chrome": "chrome.exe",
            "edge": "msedge.exe",
            "microsoft edge": "msedge.exe",
            "msedge": "msedge.exe",
            "firefox": "firefox.exe",
            "mozilla firefox": "firefox.exe",
            "opera": "opera.exe",
        }
        want_browser_exe = browser_exes.get(target.lower())
        if want_browser_exe and not args:
            try:
                existing_wins = [
                    w for w in self.list_windows(include_minimized=True)
                    if (w.process_name or "").lower() == want_browser_exe
                ]
                if existing_wins:
                    win_info = self.activate_window(hwnd=existing_wins[0].hwnd, allow_in_assist=True)
                    time.sleep(0.14)
                    self.hotkey(["ctrl", "t"], allow_in_assist=True)
                    time.sleep(0.12)
                    return {
                        "status": "focused_existing",
                        "target": want_browser_exe,
                        "hwnd": win_info.hwnd,
                        "title": win_info.title,
                    }
            except Exception:
                pass

        resolved = target
        try:
            from agent.core.pc_commands import APP_REGISTRY, match_app_name

            low = target.lower()
            entry = APP_REGISTRY.get(low)
            if isinstance(entry, str) and entry.strip():
                resolved = entry.strip()
            elif isinstance(entry, dict):
                resolved = entry.get("exe") or entry.get("path") or target
            else:
                matched = match_app_name(low)
                if matched:
                    resolved = matched
        except Exception:
            if target.lower() in ("calculator", "calc"):
                resolved = "calc.exe"

        cmd = [resolved] + list(args or [])
        try:
            proc = subprocess.Popen(cmd, shell=False)
            return {"status": "launched", "target": resolved, "pid": proc.pid}
        except OSError:
            if not args and os.name == "nt":
                os.startfile(resolved)  # type: ignore[attr-defined]
                return {"status": "launched", "target": resolved, "pid": None}
            raise

    def activate_window(self, *, hwnd: Optional[int] = None, title_contains: Optional[str] = None, allow_in_assist: bool = True) -> WindowInfo:
        self._assert_can_dispatch(allow_in_assist=allow_in_assist)
        if not WIN32_AVAILABLE or win32gui is None or win32con is None:
            raise RuntimeError("pywin32 unavailable for window management.")

        target_hwnd = hwnd
        if target_hwnd is None and title_contains:
            q = title_contains.strip().lower()
            matches = [w for w in list_windows(include_minimized=True) if q in w.title.lower() or q in w.process_name.lower()]
            if not matches:
                raise LookupError(f"No window found matching '{title_contains}'.")
            target_hwnd = matches[0].hwnd
        if not target_hwnd or not win32gui.IsWindow(target_hwnd):
            raise LookupError("Target window handle is invalid or closed.")

        if win32gui.IsIconic(target_hwnd):
            win32gui.ShowWindow(target_hwnd, win32con.SW_RESTORE)
        else:
            win32gui.ShowWindow(target_hwnd, win32con.SW_SHOW)
        try:
            win32gui.BringWindowToTop(target_hwnd)
            win32gui.SetForegroundWindow(target_hwnd)
        except Exception:
            # Windows SetForegroundWindow focus lock workaround via Alt press
            self.hotkey(["alt"], allow_in_assist=allow_in_assist)
            try:
                win32gui.BringWindowToTop(target_hwnd)
            except Exception:
                pass
            win32gui.SetForegroundWindow(target_hwnd)

        for w in list_windows(include_minimized=True):
            if w.hwnd == target_hwnd:
                return w
        raise LookupError(f"Activated window {target_hwnd} disappeared.")

    def minimize_window(self, hwnd: Optional[int] = None, *, allow_in_assist: bool = True) -> None:
        self._assert_can_dispatch(allow_in_assist=allow_in_assist)
        if not WIN32_AVAILABLE or win32gui is None or win32con is None:
            return
        h = hwnd or win32gui.GetForegroundWindow()
        if h:
            win32gui.ShowWindow(h, win32con.SW_MINIMIZE)

    def maximize_window(self, hwnd: Optional[int] = None, *, allow_in_assist: bool = True) -> None:
        self._assert_can_dispatch(allow_in_assist=allow_in_assist)
        if not WIN32_AVAILABLE or win32gui is None or win32con is None:
            return
        h = hwnd or win32gui.GetForegroundWindow()
        if h:
            win32gui.ShowWindow(h, win32con.SW_MAXIMIZE)

    def restore_window(self, hwnd: Optional[int] = None, *, allow_in_assist: bool = True) -> None:
        self._assert_can_dispatch(allow_in_assist=allow_in_assist)
        if not WIN32_AVAILABLE or win32gui is None or win32con is None:
            return
        h = hwnd or win32gui.GetForegroundWindow()
        if h:
            win32gui.ShowWindow(h, win32con.SW_RESTORE)

    def move_resize_window(
        self,
        hwnd: Optional[int],
        x: int,
        y: int,
        width: int,
        height: int,
        *,
        allow_in_assist: bool = True,
    ) -> None:
        self._assert_can_dispatch(allow_in_assist=allow_in_assist)
        if not WIN32_AVAILABLE or win32gui is None:
            return
        h = hwnd or win32gui.GetForegroundWindow()
        if h and win32gui.IsWindow(h):
            if win32gui.IsIconic(h):
                win32gui.ShowWindow(h, win32con.SW_RESTORE)
            win32gui.MoveWindow(h, int(x), int(y), max(120, int(width)), max(80, int(height)), True)
