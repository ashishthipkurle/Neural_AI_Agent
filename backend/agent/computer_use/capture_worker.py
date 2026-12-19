"""
Desktop Capture & Live Video Processing Worker (Phases 1 & 2).

Uses DXcam (DXGI Desktop Duplication) when available with automatic MSS fallback,
tracks multi-monitor scaling/resolution/orientation, active/modal/resized windows,
cursor position, perceptual pixel diffs, and bounded latest-frame buffering so
stale frames never accumulate in memory.
"""

from __future__ import annotations

import asyncio
import ctypes
import logging
import threading
import time
from collections import deque
from datetime import datetime, timezone
from typing import Any, Callable, Deque, Dict, List, Optional, Tuple

import cv2
import mss
import numpy as np
import psutil

try:
    import win32api
    import win32con
    import win32gui
    import win32process

    WIN32_AVAILABLE = True
except ImportError:
    win32api = None
    win32con = None
    win32gui = None
    win32process = None
    WIN32_AVAILABLE = False

try:
    import dxcam

    DXCAM_AVAILABLE = True
except ImportError:
    dxcam = None
    DXCAM_AVAILABLE = False

try:
    import comtypes

    COMTYPES_AVAILABLE = True
except ImportError:
    comtypes = None
    COMTYPES_AVAILABLE = False

from agent.computer_use.models import (
    CaptureStats,
    CapturedFrame,
    MonitorInfo,
    TemporalEvents,
    WindowInfo,
)

logger = logging.getLogger("computer_use.capture")

_DPI_INITIALIZED = False


def ensure_dpi_aware() -> None:
    """Enable Per-Monitor V2 / V1 DPI awareness once per process on Windows."""
    global _DPI_INITIALIZED
    if _DPI_INITIALIZED:
        return
    try:
        shcore = ctypes.windll.shcore
        # PROCESS_PER_MONITOR_DPI_AWARE = 2
        shcore.SetProcessDpiAwareness(2)
    except Exception:
        try:
            ctypes.windll.user32.SetProcessDPIAware()
        except Exception:
            pass
    _DPI_INITIALIZED = True


def _get_monitor_scale(left: int, top: int, width: int, height: int) -> float:
    """Return Windows scale factor (e.g. 1.0, 1.25, 1.5) for a monitor rect."""
    try:
        user32 = ctypes.windll.user32
        shcore = ctypes.windll.shcore

        class POINT(ctypes.Structure):
            _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]

        pt = POINT(left + max(1, width // 2), top + max(1, height // 2))
        hmon = user32.MonitorFromPoint(pt, 2)  # MONITOR_DEFAULTTONEAREST
        if not hmon:
            return 1.0
        dpi_x = ctypes.c_uint(96)
        dpi_y = ctypes.c_uint(96)
        res = shcore.GetDpiForMonitor(hmon, 0, ctypes.byref(dpi_x), ctypes.byref(dpi_y))
        if res == 0 and dpi_x.value > 0:
            return round(dpi_x.value / 96.0, 2)
    except Exception:
        pass
    return 1.0


def list_monitors() -> List[MonitorInfo]:
    """Enumerate physical Windows monitors in physical coordinates."""
    ensure_dpi_aware()
    monitors: List[MonitorInfo] = []
    try:
        with mss.mss() as sct:
            # sct.monitors[0] is virtual bounding desktop; 1..N are physical screens
            for idx, m in enumerate(sct.monitors[1:]):
                w = int(m["width"])
                h = int(m["height"])
                left = int(m["left"])
                top = int(m["top"])
                monitors.append(
                    MonitorInfo(
                        index=idx,
                        name=f"Display {idx + 1} ({w}x{h})",
                        left=left,
                        top=top,
                        width=w,
                        height=h,
                        scale_factor=_get_monitor_scale(left, top, w, h),
                        is_primary=(left == 0 and top == 0),
                        orientation="landscape" if w >= h else "portrait",
                    )
                )
    except Exception as exc:
        logger.warning(f"Monitor enumeration failed: {exc}")
    return monitors


def get_cursor_position() -> Tuple[int, int]:
    """Return physical screen coordinates of the Windows mouse pointer."""
    ensure_dpi_aware()
    if WIN32_AVAILABLE and win32gui is not None:
        try:
            pos = win32gui.GetCursorPos()
            return (int(pos[0]), int(pos[1]))
        except Exception:
            pass
    return (0, 0)


def _process_name_for_pid(pid: int) -> str:
    if pid <= 0:
        return ""
    try:
        return psutil.Process(pid).name()
    except Exception:
        return ""


def _is_window_responding(hwnd: int) -> bool:
    if not WIN32_AVAILABLE or win32gui is None or win32con is None:
        return True
    try:
        win32gui.SendMessageTimeout(
            hwnd,
            win32con.WM_NULL,
            0,
            0,
            win32con.SMTO_ABORTIFHUNG | win32con.SMTO_BLOCK,
            40,
        )
        return True
    except Exception:
        return False


def get_active_window_info(check_responding: bool = False) -> Optional[WindowInfo]:
    """Return structured info for the foreground Windows window."""
    if not WIN32_AVAILABLE or win32gui is None or win32process is None:
        return None
    try:
        hwnd = win32gui.GetForegroundWindow()
        if not hwnd:
            return None
        title = win32gui.GetWindowText(hwnd) or ""
        rect = win32gui.GetWindowRect(hwnd)
        class_name = win32gui.GetClassName(hwnd) or ""
        _, pid = win32process.GetWindowThreadProcessId(hwnd)
        is_minimized = bool(win32gui.IsIconic(hwnd))
        # Common Win32 modal dialog class (#32770) or owned popup check
        is_modal = class_name == "#32770"
        if not is_modal and win32con is not None:
            try:
                owner = win32gui.GetWindow(hwnd, win32con.GW_OWNER)
                if owner and win32gui.IsWindowVisible(owner):
                    is_modal = True
            except Exception:
                pass
        return WindowInfo(
            hwnd=int(hwnd),
            title=title,
            process_name=_process_name_for_pid(int(pid)),
            pid=int(pid),
            rect=(int(rect[0]), int(rect[1]), int(rect[2]), int(rect[3])),
            class_name=class_name,
            is_active=True,
            is_minimized=is_minimized,
            is_modal=is_modal,
            is_responding=_is_window_responding(int(hwnd)) if check_responding else True,
        )
    except Exception:
        return None


def list_windows(include_minimized: bool = False) -> List[WindowInfo]:
    """Enumerate visible top-level windows sorted foreground-first."""
    if not WIN32_AVAILABLE or win32gui is None or win32process is None:
        return []
    ensure_dpi_aware()
    fg_hwnd = win32gui.GetForegroundWindow() or 0
    results: List[WindowInfo] = []

    def _enum_cb(hwnd: int, _lparam: Any) -> bool:
        try:
            if not win32gui.IsWindowVisible(hwnd):
                return True
            title = (win32gui.GetWindowText(hwnd) or "").strip()
            if not title:
                return True
            is_min = bool(win32gui.IsIconic(hwnd))
            if is_min and not include_minimized:
                return True
            rect = win32gui.GetWindowRect(hwnd)
            w = rect[2] - rect[0]
            h = rect[3] - rect[1]
            if w < 40 or h < 30:
                return True
            class_name = win32gui.GetClassName(hwnd) or ""
            # Ignore invisible Windows desktop shell helpers
            if class_name in ("Progman", "Windows.UI.Core.CoreWindow"):
                return True
            _, pid = win32process.GetWindowThreadProcessId(hwnd)
            results.append(
                WindowInfo(
                    hwnd=int(hwnd),
                    title=title,
                    process_name=_process_name_for_pid(int(pid)),
                    pid=int(pid),
                    rect=(int(rect[0]), int(rect[1]), int(rect[2]), int(rect[3])),
                    class_name=class_name,
                    is_active=(int(hwnd) == int(fg_hwnd)),
                    is_minimized=is_min,
                    is_modal=(class_name == "#32770"),
                    is_responding=True,
                )
            )
        except Exception:
            pass
        return True

    try:
        win32gui.EnumWindows(_enum_cb, None)
    except Exception as exc:
        logger.debug(f"EnumWindows failed: {exc}")

    results.sort(key=lambda w: (not w.is_active, w.is_minimized, w.title.lower()))
    return results


class DesktopCaptureWorker:
    """
    Continuous desktop video capture pipeline with latest-frame ring buffer.

    Design invariants:
    - Uses explicit screen-observation permission flag (`permission_granted`).
    - Zero unbounded queues: keeps at most 3 recent frames + latest frame pointer.
    - Clears pixel buffers on stop() for privacy.
    - Never crashes capture loop when a target window closes or DXcam returns None.
    """

    def __init__(
        self,
        *,
        fps: float = 15.0,
        monitor_index: int = 0,
        max_stream_width: int = 1280,
        jpeg_quality: int = 68,
        change_threshold: float = 0.006,
        preferred_backend: str = "auto",  # "auto" | "dxcam" | "mss"
    ) -> None:
        ensure_dpi_aware()
        self.fps = max(1.0, min(60.0, float(fps)))
        self.monitor_index = max(0, int(monitor_index))
        self.target_hwnd: Optional[int] = None
        self.roi: Optional[Tuple[int, int, int, int]] = None  # relative (x1, y1, x2, y2)
        self.max_stream_width = max(320, int(max_stream_width))
        self.jpeg_quality = max(25, min(95, int(jpeg_quality)))
        self.change_threshold = float(change_threshold)
        self.preferred_backend = preferred_backend

        self._lock = threading.RLock()
        self._running = False
        self._permission_granted = False
        self._thread: Optional[threading.Thread] = None

        self._latest_frame: Optional[CapturedFrame] = None
        self._last_encoded_frame: Optional[CapturedFrame] = None
        self._frame_ring: Deque[CapturedFrame] = deque(maxlen=3)
        self._prev_thumb: Optional[np.ndarray] = None
        self._prev_raw_bgr: Optional[np.ndarray] = None
        self._prev_active_hwnd: Optional[int] = None
        self._prev_target_rect: Optional[Tuple[int, int, int, int]] = None
        self._prev_resolution: Tuple[int, int] = (0, 0)
        self._prev_window_count: int = 0
        self._prev_cursor: Tuple[int, int] = (0, 0)
        self._last_encode_ts: float = 0.0
        self._force_encode: bool = True

        self._frame_seq: int = 0
        self._stats = CaptureStats(target_fps=self.fps, monitor_index=self.monitor_index)
        self._fps_timestamps: Deque[float] = deque(maxlen=30)

        # Async subscriber push callback(s): fn(CapturedFrame)
        self._subscribers: List[Tuple[asyncio.AbstractEventLoop, asyncio.Queue]] = []

    # ── Lifecycle & Privacy Controls ──

    @property
    def is_running(self) -> bool:
        return self._running

    @property
    def permission_granted(self) -> bool:
        return self._permission_granted

    def start(self, *, permission_granted: bool = True, fps: Optional[float] = None) -> CaptureStats:
        """Start continuous capture if explicit screen permission is granted."""
        if not permission_granted:
            raise PermissionError("Explicit screen-observation permission is required before capturing.")

        with self._lock:
            self._permission_granted = True
            if fps is not None:
                self.fps = max(1.0, min(60.0, float(fps)))
                self._stats.target_fps = self.fps
            if self._running and self._thread and self._thread.is_alive():
                return self.get_stats()

            if self._stats.resolution == (0, 0):
                mons = list_monitors()
                if mons:
                    sel = mons[self.monitor_index] if 0 <= self.monitor_index < len(mons) else mons[0]
                    self._stats.resolution = (int(sel.width), int(sel.height))

            self._force_encode = True
            self._running = True
            self._stats.running = True
            self._stats.permission_granted = True
            self._stats.last_error = None
            self._thread = threading.Thread(target=self._run_loop, name="IndraDesktopCapture", daemon=True)
            self._thread.start()
        logger.info(f"Desktop capture started (fps={self.fps}, monitor={self.monitor_index}, backend={self.preferred_backend})")
        return self.get_stats()

    def stop(self, clear_buffers: bool = True) -> CaptureStats:
        """Stop capture thread and scrub temporary image buffers from memory."""
        with self._lock:
            self._running = False
            thread = self._thread
            self._thread = None

        if thread and thread.is_alive():
            thread.join(timeout=2.0)

        with self._lock:
            self._stats.running = False
            self._permission_granted = False
            self._stats.permission_granted = False
            if clear_buffers:
                self._clear_buffers_locked()
        logger.info("Desktop capture stopped and temporary frame buffers cleared.")
        return self.get_stats()

    def _clear_buffers_locked(self) -> None:
        self._latest_frame = None
        self._last_encoded_frame = None
        self._frame_ring.clear()
        self._prev_thumb = None
        self._prev_raw_bgr = None

    def configure(
        self,
        *,
        fps: Optional[float] = None,
        monitor_index: Optional[int] = None,
        target_hwnd: Optional[int] = None,
        clear_target_hwnd: bool = False,
        roi: Optional[Tuple[int, int, int, int]] = None,
        clear_roi: bool = False,
        max_stream_width: Optional[int] = None,
        jpeg_quality: Optional[int] = None,
    ) -> CaptureStats:
        """Reconfigure capture target, monitor, FPS, or ROI live without dropping subscribers."""
        with self._lock:
            if fps is not None:
                self.fps = max(1.0, min(60.0, float(fps)))
                self._stats.target_fps = self.fps
            if monitor_index is not None and monitor_index != self.monitor_index:
                self.monitor_index = max(0, int(monitor_index))
                self._stats.monitor_index = self.monitor_index
                self._prev_thumb = None
                self._prev_raw_bgr = None
            if clear_target_hwnd:
                self.target_hwnd = None
                self._stats.target_hwnd = None
                self._prev_target_rect = None
            elif target_hwnd is not None:
                self.target_hwnd = int(target_hwnd)
                self._stats.target_hwnd = self.target_hwnd
                self._prev_target_rect = None
            if clear_roi:
                self.roi = None
            elif roi is not None:
                self.roi = roi
            if max_stream_width is not None:
                self.max_stream_width = max(320, int(max_stream_width))
            if jpeg_quality is not None:
                self.jpeg_quality = max(25, min(95, int(jpeg_quality)))
            self._force_encode = True
        return self.get_stats()

    # ── Subscriber Queue Registration (Bounded Size=1 Drop-Oldest) ──

    def subscribe(self, loop: asyncio.AbstractEventLoop) -> asyncio.Queue:
        """Register an async consumer queue receiving only latest encoded frames (no backpressure buildup)."""
        q: asyncio.Queue = asyncio.Queue(maxsize=1)
        with self._lock:
            self._subscribers.append((loop, q))
            self._force_encode = True
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        with self._lock:
            self._subscribers = [(lp, sub_q) for (lp, sub_q) in self._subscribers if sub_q is not q]

    def _notify_subscribers(self, frame: CapturedFrame) -> None:
        with self._lock:
            subs = list(self._subscribers)
        if not subs or not frame.jpeg_bytes:
            return
        for loop, q in subs:
            if loop.is_closed():
                continue
            try:
                def _push(target_q: asyncio.Queue = q, item: CapturedFrame = frame) -> None:
                    if target_q.full():
                        try:
                            target_q.get_nowait()
                        except asyncio.QueueEmpty:
                            pass
                        with self._lock:
                            self._stats.dropped_frames += 1
                    try:
                        target_q.put_nowait(item)
                    except asyncio.QueueFull:
                        pass

                loop.call_soon_threadsafe(_push)
            except Exception:
                pass

    # ── Single-Shot & Latest Frame Accessors ──

    def capture_once(self, force_jpeg: bool = True) -> Optional[CapturedFrame]:
        """Synchronously grab one live frame immediately (does not start background loop)."""
        if COMTYPES_AVAILABLE and comtypes is not None:
            try:
                comtypes.CoInitialize()
            except Exception:
                pass
        with mss.mss() as sct:
            return self._grab_and_package_frame(sct=sct, dxcam_cam=None, force_jpeg=force_jpeg)

    def get_latest_frame(self) -> Optional[CapturedFrame]:
        with self._lock:
            return self._latest_frame

    def get_latest_encoded_frame(self) -> Optional[CapturedFrame]:
        with self._lock:
            return self._last_encoded_frame

    def get_recent_frames(self) -> List[CapturedFrame]:
        with self._lock:
            return list(self._frame_ring)

    def get_stats(self) -> CaptureStats:
        with self._lock:
            return CaptureStats(
                running=self._stats.running,
                permission_granted=self._stats.permission_granted,
                backend=self._stats.backend,
                target_fps=self._stats.target_fps,
                actual_fps=self._stats.actual_fps,
                frames_captured=self._stats.frames_captured,
                frames_encoded=self._stats.frames_encoded,
                dropped_frames=self._stats.dropped_frames,
                capture_latency_ms=self._stats.capture_latency_ms,
                encode_latency_ms=self._stats.encode_latency_ms,
                last_change_ratio=self._stats.last_change_ratio,
                monitor_index=self._stats.monitor_index,
                target_hwnd=self._stats.target_hwnd,
                resolution=self._stats.resolution,
                scale_factor=self._stats.scale_factor,
                orientation=self._stats.orientation,
                active_window=self._stats.active_window,
                cursor_pos=self._stats.cursor_pos,
                last_error=self._stats.last_error,
            )

    # ── Background Capture Thread ──

    def _init_dxcam(self, monitor_idx: int) -> Any:
        if self.preferred_backend == "mss" or not DXCAM_AVAILABLE or dxcam is None:
            return None
        try:
            cam = dxcam.create(output_idx=monitor_idx, output_color="BGR")
            return cam
        except Exception as exc:
            logger.debug(f"DXcam unavailable for monitor {monitor_idx}, using MSS fallback: {exc}")
            return None

    def _release_dxcam(self, cam: Any) -> None:
        if cam is None:
            return
        try:
            del cam
        except Exception:
            pass

    def _run_loop(self) -> None:
        if COMTYPES_AVAILABLE and comtypes is not None:
            try:
                comtypes.CoInitialize()
            except Exception:
                pass

        active_mon = -1
        cam = None
        dxcam_miss_streak = 0

        try:
            with mss.mss() as sct:
                while self._running:
                    loop_start = time.perf_counter()
                    with self._lock:
                        cur_mon = self.monitor_index
                        target_fps = self.fps

                    if cur_mon != active_mon:
                        self._release_dxcam(cam)
                        cam = self._init_dxcam(cur_mon)
                        active_mon = cur_mon
                        dxcam_miss_streak = 0

                    frame = None
                    try:
                        frame = self._grab_and_package_frame(sct=sct, dxcam_cam=cam, force_jpeg=False)
                        if frame is not None and frame.backend_name == "dxcam":
                            dxcam_miss_streak = 0
                    except Exception as exc:
                        dxcam_miss_streak += 1
                        with self._lock:
                            self._stats.last_error = str(exc)
                        logger.warning(f"Capture tick error: {exc}")
                        if cam is not None and dxcam_miss_streak >= 3:
                            logger.info("Switching capture backend from DXcam to MSS fallback.")
                            self._release_dxcam(cam)
                            cam = None

                    if frame is not None and frame.jpeg_bytes is not None:
                        self._notify_subscribers(frame)

                    elapsed = time.perf_counter() - loop_start
                    interval = 1.0 / max(1.0, target_fps)
                    sleep_for = interval - elapsed
                    if sleep_for > 0.002:
                        time.sleep(sleep_for)
        finally:
            self._release_dxcam(cam)
            if COMTYPES_AVAILABLE and comtypes is not None:
                try:
                    comtypes.CoUninitialize()
                except Exception:
                    pass

    def _grab_and_package_frame(
        self,
        *,
        sct: Any,
        dxcam_cam: Any,
        force_jpeg: bool,
    ) -> Optional[CapturedFrame]:
        t0 = time.perf_counter()
        with self._lock:
            mon_idx = self.monitor_index
            target_hwnd = self.target_hwnd
            roi = self.roi
            max_stream_w = self.max_stream_width
            jpeg_q = self.jpeg_quality
            change_thresh = self.change_threshold
            force_flag = force_jpeg or self._force_encode

        physical_monitors = sct.monitors[1:]
        if not physical_monitors:
            return None
        if mon_idx >= len(physical_monitors):
            mon_idx = 0
        mon = physical_monitors[mon_idx]
        mon_left = int(mon["left"])
        mon_top = int(mon["top"])
        mon_w = int(mon["width"])
        mon_h = int(mon["height"])

        # Determine capture region: full monitor or target_hwnd crop
        cap_left, cap_top, cap_w, cap_h = mon_left, mon_top, mon_w, mon_h
        win_events_moved = False
        win_events_resized = False

        if target_hwnd is not None and WIN32_AVAILABLE and win32gui is not None:
            if not win32gui.IsWindow(target_hwnd):
                with self._lock:
                    self._stats.last_error = f"Target window {target_hwnd} closed"
                    self.target_hwnd = None
                    self._stats.target_hwnd = None
                    self._prev_target_rect = None
                target_hwnd = None
            elif not win32gui.IsIconic(target_hwnd):
                try:
                    wl, wt, wr, wb = win32gui.GetWindowRect(target_hwnd)
                    # Intersect with virtual screen / current monitor safely
                    cl = max(mon_left, wl)
                    ct = max(mon_top, wt)
                    cr = min(mon_left + mon_w, wr)
                    cb = min(mon_top + mon_h, wb)
                    if cr - cl >= 32 and cb - ct >= 32:
                        cap_left, cap_top = int(cl), int(ct)
                        cap_w, cap_h = int(cr - cl), int(cb - ct)
                        cur_rect = (cap_left, cap_top, cap_left + cap_w, cap_top + cap_h)
                        with self._lock:
                            if self._prev_target_rect is not None:
                                pr = self._prev_target_rect
                                win_events_moved = (cur_rect[0], cur_rect[1]) != (pr[0], pr[1])
                                win_events_resized = (cur_rect[2] - cur_rect[0], cur_rect[3] - cur_rect[1]) != (
                                    pr[2] - pr[0],
                                    pr[3] - pr[1],
                                )
                            self._prev_target_rect = cur_rect
                except Exception:
                    pass

        img_bgr: Optional[np.ndarray] = None
        backend_used = "mss"

        # 1) Try DXcam (supports monitor-relative region)
        if dxcam_cam is not None:
            try:
                rel_l = max(0, cap_left - mon_left)
                rel_t = max(0, cap_top - mon_top)
                rel_r = min(mon_w, rel_l + cap_w)
                rel_b = min(mon_h, rel_t + cap_h)
                region = None if (rel_l == 0 and rel_t == 0 and rel_r == mon_w and rel_b == mon_h) else (rel_l, rel_t, rel_r, rel_b)
                dx_frame = dxcam_cam.grab(region=region) if region else dxcam_cam.grab()
                if dx_frame is not None and isinstance(dx_frame, np.ndarray) and dx_frame.size > 0:
                    img_bgr = dx_frame
                    backend_used = "dxcam"
                elif self._prev_raw_bgr is not None and self._prev_raw_bgr.shape[:2] == (cap_h, cap_w):
                    # DXcam returns None when desktop frame buffer hasn't changed at all
                    img_bgr = self._prev_raw_bgr
                    backend_used = "dxcam"
            except Exception as exc:
                logger.debug(f"DXcam grab failed, falling back to MSS for this frame: {exc}")
                img_bgr = None

        # 2) MSS fallback (or initial frame when DXcam returned None on static screen)
        if img_bgr is None:
            grab_box = {"left": cap_left, "top": cap_top, "width": cap_w, "height": cap_h}
            raw = sct.grab(grab_box)
            bgra = np.frombuffer(raw.bgra, dtype=np.uint8).reshape((raw.height, raw.width, 4))
            img_bgr = cv2.cvtColor(bgra, cv2.COLOR_BGRA2BGR)
            backend_used = "mss"

        # Apply optional sub-region ROI relative to captured frame
        origin_x, origin_y = cap_left, cap_top
        if roi is not None:
            rx1, ry1, rx2, ry2 = roi
            fh, fw = img_bgr.shape[:2]
            rx1 = max(0, min(fw - 1, int(rx1)))
            ry1 = max(0, min(fh - 1, int(ry1)))
            rx2 = max(rx1 + 1, min(fw, int(rx2)))
            ry2 = max(ry1 + 1, min(fh, int(ry2)))
            img_bgr = img_bgr[ry1:ry2, rx1:rx2]
            origin_x += rx1
            origin_y += ry1

        cap_ms = (time.perf_counter() - t0) * 1000.0
        fh, fw = img_bgr.shape[:2]

        # Change detection via tiny 160x90 grayscale thumbnail
        gray = cv2.cvtColor(cv2.resize(img_bgr, (160, 90), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
        change_ratio = 1.0
        with self._lock:
            if self._prev_thumb is not None and self._prev_resolution == (fw, fh):
                if img_bgr is self._prev_raw_bgr:
                    change_ratio = 0.0
                else:
                    diff = cv2.absdiff(gray, self._prev_thumb)
                    changed_px = int(np.count_nonzero(diff > 10))
                    change_ratio = changed_px / float(diff.size)
            res_changed = self._prev_resolution != (0, 0) and self._prev_resolution != (fw, fh)
            self._prev_thumb = gray
            self._prev_raw_bgr = img_bgr
            self._prev_resolution = (fw, fh)

        cursor_pos = get_cursor_position()
        active_win = get_active_window_info(check_responding=False)
        active_hwnd = active_win.hwnd if active_win else None
        active_title = active_win.title if active_win else ""
        active_proc = active_win.process_name if active_win else ""

        now_mono = time.perf_counter()
        with self._lock:
            win_switched = self._prev_active_hwnd is not None and active_hwnd != self._prev_active_hwnd
            dialog_detected = bool(active_win and active_win.is_modal and win_switched)
            cursor_moved = cursor_pos != self._prev_cursor
            self._prev_active_hwnd = active_hwnd
            self._prev_cursor = cursor_pos

            should_encode = (
                force_flag
                or change_ratio >= change_thresh
                or win_switched
                or dialog_detected
                or res_changed
                or win_events_moved
                or win_events_resized
                or (now_mono - self._last_encode_ts) >= 1.0
            )
            self._force_encode = False

        encode_ms = 0.0
        jpeg_bytes: Optional[bytes] = None
        stream_w, stream_h = fw, fh

        if should_encode:
            t_enc = time.perf_counter()
            stream_img = img_bgr
            if fw > max_stream_w:
                scale = max_stream_w / float(fw)
                stream_w = max_stream_w
                stream_h = max(1, int(round(fh * scale)))
                stream_img = cv2.resize(img_bgr, (stream_w, stream_h), interpolation=cv2.INTER_AREA)
            ok, buf = cv2.imencode(".jpg", stream_img, [cv2.IMWRITE_JPEG_QUALITY, jpeg_q])
            if ok:
                jpeg_bytes = buf.tobytes()
            encode_ms = (time.perf_counter() - t_enc) * 1000.0
            with self._lock:
                self._last_encode_ts = now_mono
                self._stats.frames_encoded += 1

        scale_factor = _get_monitor_scale(mon_left, mon_top, mon_w, mon_h)
        orientation = "landscape" if fw >= fh else "portrait"
        events = TemporalEvents(
            screen_changed=(change_ratio >= change_thresh),
            window_switched=win_switched,
            dialog_detected=dialog_detected,
            resolution_changed=res_changed,
            target_window_moved=win_events_moved,
            target_window_resized=win_events_resized,
            cursor_moved=cursor_moved,
        )

        with self._lock:
            self._frame_seq += 1
            frame_id = self._frame_seq
            self._fps_timestamps.append(now_mono)
            actual_fps = 0.0
            if len(self._fps_timestamps) >= 2:
                span = self._fps_timestamps[-1] - self._fps_timestamps[0]
                if span > 0:
                    actual_fps = (len(self._fps_timestamps) - 1) / span

            frame = CapturedFrame(
                frame_id=frame_id,
                timestamp_monotonic=now_mono,
                timestamp_utc=datetime.now(timezone.utc).isoformat(),
                width=fw,
                height=fh,
                origin_x=origin_x,
                origin_y=origin_y,
                monitor_index=mon_idx,
                target_hwnd=target_hwnd,
                active_hwnd=active_hwnd,
                active_window_title=active_title,
                active_process=active_proc,
                cursor_pos=cursor_pos,
                scale_factor=scale_factor,
                orientation=orientation,
                backend_name=backend_used,
                change_ratio=change_ratio,
                capture_latency_ms=cap_ms,
                encode_latency_ms=encode_ms,
                events=events,
                image_bgr=img_bgr,
                jpeg_bytes=jpeg_bytes,
                stream_width=stream_w,
                stream_height=stream_h,
            )
            self._latest_frame = frame
            if frame.jpeg_bytes is not None:
                self._last_encoded_frame = frame
            self._frame_ring.append(frame)

            self._stats.backend = backend_used
            self._stats.actual_fps = actual_fps
            self._stats.frames_captured = frame_id
            self._stats.capture_latency_ms = cap_ms
            self._stats.encode_latency_ms = encode_ms if should_encode else self._stats.encode_latency_ms
            self._stats.last_change_ratio = change_ratio
            self._stats.resolution = (fw, fh)
            self._stats.scale_factor = scale_factor
            self._stats.orientation = orientation
            self._stats.active_window = active_title
            self._stats.cursor_pos = cursor_pos

        return frame
