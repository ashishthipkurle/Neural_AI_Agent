"""
Desktop Spatial & Screen Awareness Engine (Windows UIA + WinRT OCR).

Mirrors Mobile's ScreenAwareness / ScreenActionMatcher architecture:
- Captures foreground or target window layout via Windows UI Automation (pywinauto/UIA)
  combined with fast native Windows.Media.Ocr bounding boxes.
- Maps elements into spatial regions relative to the target window
  (top_bar, left_sidebar, bottom_nav, lower, main_content).
- Provides deterministic fuzzy target resolution, click-with-verification,
  and spatial-aware Telegram / WhatsApp desktop chat & file delivery.
"""

from __future__ import annotations

import asyncio
import base64
import ctypes
import difflib
import json
import logging
import os
import re
import subprocess
import tempfile
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Tuple

logger = logging.getLogger("vision.desktop_awareness")

_DPI_INITIALIZED = False


def ensure_dpi_aware() -> None:
    """Align win32gui, mss screen grab, and pyautogui coordinates at physical pixel scale."""
    global _DPI_INITIALIZED
    if _DPI_INITIALIZED or os.name != "nt":
        return
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:
        try:
            ctypes.windll.user32.SetProcessDPIAware()
        except Exception:
            pass
    _DPI_INITIALIZED = True


@dataclass
class ScreenElement:
    id: int
    role: str
    label: str
    automation_id: str
    region: str  # "top_bar" | "left_sidebar" | "bottom_nav" | "lower" | "main_content"
    bounds: Tuple[int, int, int, int]  # (left, top, right, bottom) in screen pixels
    clickable: bool
    editable: bool
    source: str = "uia"  # "uia" | "ocr"

    @property
    def center(self) -> Tuple[int, int]:
        l, t, r, b = self.bounds
        return ((l + r) // 2, (t + b) // 2)


@dataclass
class WindowSnapshot:
    hwnd: int
    title: str
    process_name: str
    rect: Tuple[int, int, int, int]
    elements: List[ScreenElement] = field(default_factory=list)
    timestamp: float = field(default_factory=time.time)

    @property
    def width(self) -> int:
        return max(1, self.rect[2] - self.rect[0])

    @property
    def height(self) -> int:
        return max(1, self.rect[3] - self.rect[1])

    def _clean_text(self, s: str) -> str:
        s = re.sub(r"[\u200e\u200f\u202a-\u202e]", "", s or "")
        s = re.sub(r"\s+", " ", s.strip().lower())
        return re.sub(r"^[^\w@]+|[^\w]+$", "", s).strip()

    def _similarity(self, query: str, label: str) -> float:
        q = self._clean_text(query)
        lbl = self._clean_text(label)
        if not q or not lbl:
            return 0.0
        if lbl == q:
            return 1.0
        if lbl.startswith(q + " ") or lbl.startswith(q):
            return 0.90 - min(0.12, max(0, len(lbl) - len(q)) * 0.004)
        if re.search(rf"\b{re.escape(q)}\b", lbl):
            return 0.78
        if q in lbl:
            return 0.64
        if len(q) >= 4:
            it = iter(lbl)
            if all(ch in it for ch in q):
                return 0.72
        ratio = difflib.SequenceMatcher(None, q, lbl).ratio()
        return ratio if ratio >= 0.50 else 0.0

    def is_chat_active(self, contact: str) -> bool:
        """Check top header of the right chat pane for [contact]."""
        q = self._clean_text(contact)
        if not q:
            return False
        for el in self.elements:
            if "select a chat to start messaging" in el.label.lower():
                return False
        l, t, r, b = self.rect
        min_x = l + int(self.width * 0.355)
        max_y = t + max(105, int(self.height * 0.16))
        for el in self.elements:
            cx, cy = el.center
            if cx >= min_x and t <= cy <= max_y:
                lbl_prefix = el.label.split(",", 1)[0].strip() if "," in el.label else el.label
                if max(self._similarity(q, el.label), self._similarity(q, lbl_prefix)) >= 0.78:
                    return True
        return False

    def has_empty_chat_pane(self) -> bool:
        """Return True when Telegram displays 'Select a chat to start messaging'."""
        return any("select a chat to start messaging" in el.label.lower() for el in self.elements)

    def has_conflicting_chat_header(self, contact: str) -> bool:
        """Return True if the right-pane header visibly belongs to a different named chat."""
        q = self._clean_text(contact)
        if not q:
            return False
        ignore_header_tokens = {
            "search", "call", "voice call", "video call", "mute", "info",
            "more", "menu", "minimize", "maximize", "close", "telegram",
            "last seen", "last seen recently", "online", "bot",
        }
        l, t, _, _ = self.rect
        min_x = l + int(self.width * 0.355)
        max_y = t + max(95, int(self.height * 0.14))
        for el in self.elements:
            cx, cy = el.center
            if cx < min_x or cy < t + 24 or cy > max_y:
                continue
            lbl_prefix = el.label.split(",", 1)[0].strip() if "," in el.label else el.label
            clean_hdr = self._clean_text(lbl_prefix)
            if not clean_hdr or len(clean_hdr) < 3 or clean_hdr in ignore_header_tokens:
                continue
            if any(clean_hdr.startswith(pfx) for pfx in ("last seen", "members", "subscribers")):
                continue
            if max(self._similarity(q, el.label), self._similarity(q, lbl_prefix)) < 0.55:
                return True
        return False

    def find_search_input(self, sidebar_only: bool = True) -> Optional[ScreenElement]:
        """Locate the Search input in UIA or OCR (specifically avoiding top-left menu icons)."""
        l, t, r, b = self.rect
        max_x = l + int(self.width * 0.42) if sidebar_only else r
        max_y = t + max(95, min(135, int(self.height * 0.18)))

        uia_candidates: List[Tuple[ScreenElement, float]] = []
        ocr_candidates: List[Tuple[ScreenElement, float]] = []
        for el in self.elements:
            cx, cy = el.center
            if cx < l + 55 or cx > max_x or cy < t + 24 or cy > max_y:
                continue
            low = el.label.lower().strip()
            aid = el.automation_id.lower().strip()
            if el.editable and ("search" in low or "search" in aid or el.source == "uia"):
                score = 1.0 if ("search" in low or "search" in aid) else 0.75
                uia_candidates.append((el, score))
            elif "search" in low and not any(k in low for k in ("global search", "search messages", "search result")):
                score = 0.92 if low == "search" else 0.75
                ocr_candidates.append((el, score))

        if uia_candidates:
            return max(uia_candidates, key=lambda x: x[1])[0]
        if ocr_candidates:
            return max(ocr_candidates, key=lambda x: x[1])[0]
        return None

    def find_message_input(self, right_pane_only: bool = True) -> Optional[ScreenElement]:
        """Locate the bottom chat composer ('Write a message...' / 'Type a message')."""
        l, t, r, b = self.rect
        min_x = l + int(self.width * 0.30) if right_pane_only else l
        min_y = b - max(85, min(120, int(self.height * 0.15)))

        best: Optional[Tuple[ScreenElement, float]] = None
        for el in self.elements:
            cx, cy = el.center
            if cx < min_x or cy < min_y:
                continue
            low = el.label.lower().strip()
            aid = el.automation_id.lower().strip()
            if "search" in low or "search" in aid:
                continue
            score = 0.0
            if el.editable:
                score += 1.0
            if any(k in low for k in ("write a message", "type a message", "write a", "message")):
                score += 1.2
            if "message" in aid or "input" in aid or "composer" in aid:
                score += 0.6
            if cy >= b - 65:
                score += 0.4
            if score > 0 and (best is None or score > best[1]):
                best = (el, score)
        return best[0] if best else None

    def find_chat_result(self, contact: str) -> Optional[Tuple[ScreenElement, float]]:
        """Select the best matching chat row for [contact] inside the left sidebar list."""
        q = self._clean_text(contact)
        if not q:
            return None

        l, t, r, b = self.rect
        max_x = l + int(self.width * 0.42)
        # Keep search-bar header floor invariant even when the window is maximized on tall monitors
        min_y = t + 78
        max_y = b - 18

        ignore_labels = {
            "chats", "channels", "apps", "posts", "photos", "videos", "links",
            "files", "music", "voice", "global search results", "search",
            "add your birthday", "menu", "unread", "all chats",
        }
        wants_bot = "bot" in q
        wants_channel = "channel" in q

        scored: List[Tuple[ScreenElement, float]] = []
        for el in self.elements:
            cx, cy = el.center
            if cx < l + 8 or cx > max_x or cy < min_y or cy > max_y:
                continue
            raw_low = el.label.strip().lower()
            clean_low = self._clean_text(raw_low)
            if not clean_low or clean_low in ignore_labels or "global search" in raw_low:
                continue
            # Ignore text that is literally just the typed query still sitting inside the search box
            if cy < t + 72 and clean_low == q:
                continue

            sim = self._similarity(q, raw_low)
            if "," in raw_low and not raw_low.startswith("bot,"):
                prefix = raw_low.split(",", 1)[0].strip()
                if prefix and prefix not in ignore_labels:
                    sim = max(sim, self._similarity(q, prefix) * 0.98)
            if sim < 0.50:
                continue

            score = sim
            if raw_low.startswith("@"):
                score -= 0.18
            if not wants_bot and ("_bot" in raw_low or bool(re.search(r"\bbot\b", raw_low))):
                score -= 0.40
            if not wants_channel and "channel" in raw_low:
                score -= 0.25
            # Slightly prefer clean OCR text boxes over wide container labels when both match cleanly
            if el.source == "ocr" and sim >= 0.95:
                score += 0.02
            # Slight vertical preference for top local chats over lower global search results
            rel_y = (cy - min_y) / max(1.0, float(max_y - min_y))
            score -= rel_y * 0.08
            if score >= 0.45:
                scored.append((el, score))

        if not scored:
            return None
        return max(scored, key=lambda pair: (pair[1], -pair[0].center[1]))

    def find_element(
        self,
        query: str,
        clickable_only: bool = False,
        region: Optional[str] = None,
        min_score: float = 0.55,
    ) -> Optional[Tuple[ScreenElement, float]]:
        best: Optional[Tuple[ScreenElement, float]] = None
        for el in self.elements:
            if clickable_only and not (el.clickable or el.editable or el.source == "ocr"):
                continue
            if region and el.region != region:
                continue
            s = self._similarity(query, el.label)
            if s >= min_score:
                if el.source == "uia" and (el.clickable or el.editable):
                    s += 0.04
                if best is None or s > best[1]:
                    best = (el, s)
        return best

    def to_readable_summary(self, max_items: int = 24) -> str:
        lines: List[str] = [f"Active window: {self.title or self.process_name}"]
        seen = set()
        count = 0
        for el in self.elements:
            lbl = el.label.strip()
            if not lbl or lbl.lower() in seen:
                continue
            seen.add(lbl.lower())
            lines.append(f"- [{el.role}/{el.region}] {lbl[:80]} @ {el.center}")
            count += 1
            if count >= max_items:
                break
        return "\n".join(lines)


class DesktopScreenAwareness:
    """Windows Screen Awareness engine combining UIA hierarchy and Windows.Media.Ocr."""

    def __init__(self) -> None:
        self._cancel_requested = threading.Event()
        self._proc_lock = threading.Lock()
        self._active_procs: set = set()

    def request_cancel(self) -> None:
        """Abort any active desktop GUI automation step and kill pending OCR/launch subprocesses."""
        self._cancel_requested.set()
        with self._proc_lock:
            procs = list(self._active_procs)
        for proc in procs:
            try:
                if proc and proc.poll() is None:
                    proc.kill()
            except Exception:
                pass

    def clear_cancel(self) -> None:
        self._cancel_requested.clear()

    def is_cancelled(self, cancel_check: Optional[Callable[[], bool]] = None) -> bool:
        if self._cancel_requested.is_set():
            return True
        if cancel_check is not None:
            try:
                return bool(cancel_check())
            except Exception:
                return False
        return False

    def _sleep_cancelable(
        self,
        seconds: float,
        cancel_check: Optional[Callable[[], bool]] = None,
    ) -> bool:
        """Sleep cleanly in small chunks; returns False immediately if cancelled."""
        deadline = time.perf_counter() + max(0.0, float(seconds))
        while time.perf_counter() < deadline:
            if self.is_cancelled(cancel_check):
                return False
            time.sleep(min(0.05, max(0.005, deadline - time.perf_counter())))
        return not self.is_cancelled(cancel_check)

    def _run_cancellable_ps(
        self,
        args: List[str],
        timeout: float = 8.0,
        cancel_check: Optional[Callable[[], bool]] = None,
    ) -> str:
        """Run a short PowerShell command while honoring cancellation immediately."""
        if self.is_cancelled(cancel_check):
            return ""
        proc = subprocess.Popen(
            args,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        with self._proc_lock:
            self._active_procs.add(proc)
        try:
            deadline = time.perf_counter() + float(timeout)
            while proc.poll() is None:
                if self.is_cancelled(cancel_check) or time.perf_counter() >= deadline:
                    try:
                        proc.kill()
                    except Exception:
                        pass
                    return ""
                time.sleep(0.04)
            stdout, _ = proc.communicate(timeout=0.5)
            return (stdout or "").strip()
        except Exception:
            try:
                if proc.poll() is None:
                    proc.kill()
            except Exception:
                pass
            return ""
        finally:
            with self._proc_lock:
                self._active_procs.discard(proc)

    def _classify_region(self, box: Tuple[int, int, int, int], win_rect: Tuple[int, int, int, int]) -> str:
        l, t, r, b = win_rect
        w = max(1, r - l)
        h = max(1, b - t)
        cx = (box[0] + box[2]) / 2.0
        cy = (box[1] + box[3]) / 2.0
        if cy <= t + h * 0.14:
            return "top_bar"
        if box[1] >= t + h * 0.86:
            return "bottom_nav"
        if cx <= l + w * 0.38:
            return "left_sidebar"
        if cy >= t + h * 0.72:
            return "lower"
        return "main_content"

    @staticmethod
    def _w32_user32():
        from ctypes import wintypes
        u = ctypes.windll.user32
        u.IsWindow.argtypes = [wintypes.HWND]
        u.IsWindow.restype = wintypes.BOOL
        u.IsWindowVisible.argtypes = [wintypes.HWND]
        u.IsWindowVisible.restype = wintypes.BOOL
        u.IsIconic.argtypes = [wintypes.HWND]
        u.IsIconic.restype = wintypes.BOOL
        u.GetForegroundWindow.argtypes = []
        u.GetForegroundWindow.restype = wintypes.HWND
        u.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        u.GetWindowTextW.restype = ctypes.c_int
        u.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
        u.GetWindowRect.restype = wintypes.BOOL
        u.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        u.GetWindowThreadProcessId.restype = wintypes.DWORD
        u.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
        u.ShowWindow.restype = wintypes.BOOL
        u.SetForegroundWindow.argtypes = [wintypes.HWND]
        u.SetForegroundWindow.restype = wintypes.BOOL
        u.GetTopWindow.argtypes = [wintypes.HWND]
        u.GetTopWindow.restype = wintypes.HWND
        u.GetWindow.argtypes = [wintypes.HWND, wintypes.UINT]
        u.GetWindow.restype = wintypes.HWND
        return u

    @classmethod
    def _w32_is_window(cls, hwnd: int) -> bool:
        return bool(hwnd and cls._w32_user32().IsWindow(hwnd))

    @classmethod
    def _w32_is_visible(cls, hwnd: int) -> bool:
        return bool(hwnd and cls._w32_user32().IsWindowVisible(hwnd))

    @classmethod
    def _w32_get_foreground(cls) -> int:
        return int(cls._w32_user32().GetForegroundWindow() or 0)

    @classmethod
    def _w32_get_text(cls, hwnd: int) -> str:
        buf = ctypes.create_unicode_buffer(512)
        cls._w32_user32().GetWindowTextW(hwnd, buf, 512)
        return buf.value or ""

    @classmethod
    def _w32_get_rect(cls, hwnd: int) -> Tuple[int, int, int, int]:
        from ctypes import wintypes
        rc = wintypes.RECT()
        if not cls._w32_user32().GetWindowRect(hwnd, ctypes.byref(rc)):
            return (0, 0, 0, 0)
        return (int(rc.left), int(rc.top), int(rc.right), int(rc.bottom))

    @classmethod
    def _w32_get_pid(cls, hwnd: int) -> int:
        from ctypes import wintypes
        pid = wintypes.DWORD(0)
        cls._w32_user32().GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        return int(pid.value or 0)

    @staticmethod
    def _get_process_basename(pid: int) -> str:
        """Resolve process executable basename safely with 64-bit Win32 HANDLE types + psutil fallback."""
        if not pid:
            return ""
        try:
            from ctypes import wintypes
            kernel32 = ctypes.windll.kernel32
            kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
            kernel32.OpenProcess.restype = wintypes.HANDLE
            kernel32.QueryFullProcessImageNameW.argtypes = [
                wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)
            ]
            kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
            kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
            kernel32.CloseHandle.restype = wintypes.BOOL

            hproc = kernel32.OpenProcess(0x1000, False, int(pid))
            if hproc:
                try:
                    buf = ctypes.create_unicode_buffer(520)
                    sz = wintypes.DWORD(520)
                    if kernel32.QueryFullProcessImageNameW(hproc, 0, buf, ctypes.byref(sz)):
                        return os.path.basename(buf.value).lower()
                finally:
                    kernel32.CloseHandle(hproc)
        except Exception:
            pass
        try:
            import psutil
            return psutil.Process(int(pid)).name().lower()
        except Exception:
            return ""

    def find_window(
        self,
        exe_names: Optional[Tuple[str, ...]] = None,
        title_substrings: Optional[Tuple[str, ...]] = None,
    ) -> Optional[int]:
        if os.name != "nt":
            return None
        ensure_dpi_aware()
        from ctypes import wintypes

        exe_set = {e.lower() for e in (exe_names or ())}
        title_subs = tuple(s.lower() for s in (title_substrings or ()))
        candidates: List[Tuple[int, int]] = []  # (score, hwnd)
        skip_titles = {"qtrayiconmessagewindow", "msctfime ui", "default ime", "program manager"}
        fg_now = self._w32_get_foreground()

        def _inspect_hwnd(hwnd: int) -> None:
            try:
                if not self._w32_is_window(hwnd) or not self._w32_is_visible(hwnd):
                    return
                raw_title = self._w32_get_text(hwnd)
                clean_title = re.sub(r"[\u200e\u200f\u202a-\u202e]", "", raw_title).strip()
                low_title = clean_title.lower()
                if low_title in skip_titles:
                    return
                rect = self._w32_get_rect(hwnd)
                if rect[2] - rect[0] < 120 or rect[3] - rect[1] < 120:
                    return
                score = 0
                if exe_set:
                    pid = self._w32_get_pid(hwnd)
                    pname = self._get_process_basename(pid)
                    if pname in exe_set:
                        score += 100
                if title_subs and low_title:
                    if any(sub in low_title for sub in title_subs):
                        score += 50
                if score > 0:
                    if hwnd == fg_now:
                        score += 20
                    candidates.append((score, int(hwnd)))
            except Exception:
                pass

        user32 = self._w32_user32()
        WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
        user32.EnumWindows.argtypes = [WNDENUMPROC, wintypes.LPARAM]
        user32.EnumWindows.restype = wintypes.BOOL

        def _enum_cb(hwnd: int, _extra: int) -> bool:
            _inspect_hwnd(hwnd)
            return True

        try:
            user32.EnumWindows(WNDENUMPROC(_enum_cb), 0)
        except Exception as exc:
            logger.debug(f"ctypes EnumWindows fallback: {exc}")

        if not candidates:
            try:
                GW_HWNDNEXT = 2
                cur = int(user32.GetTopWindow(0) or 0)
                seen = 0
                while cur and seen < 2000:
                    seen += 1
                    _inspect_hwnd(cur)
                    cur = int(user32.GetWindow(cur, GW_HWNDNEXT) or 0)
            except Exception:
                pass

        if not candidates:
            return None
        candidates.sort(key=lambda item: item[0], reverse=True)
        return candidates[0][1]

    def focus_window(self, hwnd: int) -> bool:
        if os.name != "nt" or not hwnd:
            return False
        ensure_dpi_aware()

        try:
            from ctypes import wintypes

            user32 = self._w32_user32()
            kernel32 = ctypes.windll.kernel32
            user32.IsIconic.argtypes = [wintypes.HWND]
            user32.IsIconic.restype = wintypes.BOOL
            user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
            user32.ShowWindow.restype = wintypes.BOOL
            user32.SetForegroundWindow.argtypes = [wintypes.HWND]
            user32.SetForegroundWindow.restype = wintypes.BOOL
            user32.BringWindowToTop.argtypes = [wintypes.HWND]
            user32.BringWindowToTop.restype = wintypes.BOOL
            user32.SetWindowPos.argtypes = [
                wintypes.HWND, wintypes.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.UINT
            ]
            user32.SetWindowPos.restype = wintypes.BOOL
            user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
            user32.GetWindowThreadProcessId.restype = wintypes.DWORD
            user32.AttachThreadInput.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.BOOL]
            user32.AttachThreadInput.restype = wintypes.BOOL
            kernel32.GetCurrentThreadId.argtypes = []
            kernel32.GetCurrentThreadId.restype = wintypes.DWORD

            SW_SHOW = 5
            SW_RESTORE = 9
            HWND_TOPMOST = wintypes.HWND(-1)
            HWND_NOTOPMOST = wintypes.HWND(-2)
            SWP_NOSIZE = 0x0001
            SWP_NOMOVE = 0x0002

            try:
                user32.AllowSetForegroundWindow(-1)
            except Exception:
                pass

            if user32.IsIconic(hwnd):
                user32.ShowWindow(hwnd, SW_RESTORE)
                time.sleep(0.22)
            else:
                user32.ShowWindow(hwnd, SW_SHOW)
                time.sleep(0.08)

            cur_tid = int(kernel32.GetCurrentThreadId())
            fg_hwnd = self._w32_get_foreground()
            fg_tid = int(user32.GetWindowThreadProcessId(fg_hwnd, None)) if fg_hwnd else 0
            target_tid = int(user32.GetWindowThreadProcessId(hwnd, None))

            attached_fg = bool(fg_tid and fg_tid != cur_tid and user32.AttachThreadInput(cur_tid, fg_tid, True))
            attached_target = bool(
                target_tid and target_tid not in (cur_tid, fg_tid) and user32.AttachThreadInput(cur_tid, target_tid, True)
            )
            try:
                # Topmost toggle lifts target above Electron always-on-top overlays cleanly
                user32.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE)
                user32.SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE)
                user32.BringWindowToTop(hwnd)
                user32.SetForegroundWindow(hwnd)
            finally:
                if attached_target:
                    user32.AttachThreadInput(cur_tid, target_tid, False)
                if attached_fg:
                    user32.AttachThreadInput(cur_tid, fg_tid, False)

            time.sleep(0.16)
            fg_after = self._w32_get_foreground()
            if fg_after != hwnd:
                # Last-resort click on non-interactive top titlebar center (no Alt key menu activation!)
                rect = self._w32_get_rect(hwnd)
                if rect[2] - rect[0] > 80 and rect[3] - rect[1] > 40:
                    try:
                        import pyautogui
                        pyautogui.click((rect[0] + rect[2]) // 2, max(4, rect[1] + 12))
                        time.sleep(0.12)
                        user32.SetForegroundWindow(hwnd)
                        time.sleep(0.08)
                        fg_after = self._w32_get_foreground()
                    except Exception:
                        pass
            logger.debug(f"[DesktopAwareness] focus_window hwnd={hwnd} ok={fg_after == hwnd} fg_after={fg_after} rect={self._w32_get_rect(hwnd)}")
            return True
        except Exception as exc:
            logger.warning(f"focus_window failed: {exc}")
            return False

    def capture_uia_elements(self, hwnd: int, win_rect: Tuple[int, int, int, int], max_items: int = 80) -> List[ScreenElement]:
        """Extract live interactive UIA nodes from [hwnd] via pywinauto."""
        elements: List[ScreenElement] = []
        if os.name != "nt" or not hwnd:
            return elements
        t_deadline = time.perf_counter() + 1.05
        try:
            from agent.computer_use.perception_worker import get_pywinauto_desktop

            Desktop = get_pywinauto_desktop()

            win = Desktop(backend="uia").window(handle=hwnd)
            for desc in win.descendants():
                if self.is_cancelled() or time.perf_counter() > t_deadline or len(elements) >= max_items:
                    break
                try:
                    info = desc.element_info
                    ctrl = str(getattr(info, "control_type", "") or "").lower()
                    name = str(getattr(info, "name", "") or "").strip()
                    aid = str(getattr(info, "automation_id", "") or "").strip()
                    r = getattr(info, "rectangle", None)
                    if not r:
                        continue
                    box = (int(r.left), int(r.top), int(r.right), int(r.bottom))
                    if box[2] - box[0] <= 2 or box[3] - box[1] <= 2:
                        continue
                    if box[2] < win_rect[0] or box[0] > win_rect[2] or box[3] < win_rect[1] or box[1] > win_rect[3]:
                        continue
                    is_edit = ctrl in ("edit", "combobox")
                    is_click = ctrl in ("button", "listitem", "menuitem", "tabitem", "hyperlink", "checkbox", "radiobutton", "custom")
                    if not name and not is_edit:
                        continue
                    elements.append(
                        ScreenElement(
                            id=len(elements),
                            role=ctrl or "control",
                            label=name[:90],
                            automation_id=aid[:60],
                            region=self._classify_region(box, win_rect),
                            bounds=box,
                            clickable=is_click or is_edit,
                            editable=is_edit,
                            source="uia",
                        )
                    )
                except Exception:
                    continue
        except Exception as exc:
            logger.debug(f"UIA capture skipped/failed: {exc}")
        return elements

    def capture_ocr_elements(self, win_rect: Tuple[int, int, int, int], start_id: int = 0) -> List[ScreenElement]:
        """Capture window bitmap and extract exact text + pixel bounds via Windows.Media.Ocr."""
        elements: List[ScreenElement] = []
        if os.name != "nt":
            return elements
        l, t, r, b = win_rect
        w = r - l
        h = b - t
        if w < 50 or h < 50:
            return elements

        tmp_path = ""
        try:
            import mss
            import mss.tools

            user32 = self._w32_user32()
            vs_left = int(user32.GetSystemMetrics(76) or 0)
            vs_top = int(user32.GetSystemMetrics(77) or 0)
            vs_w = int(user32.GetSystemMetrics(78) or 1920)
            vs_h = int(user32.GetSystemMetrics(79) or 1080)
            grab_left = max(vs_left, l)
            grab_top = max(vs_top, t)
            grab_right = min(vs_left + vs_w, r)
            grab_bottom = min(vs_top + vs_h, b)
            grab_w = grab_right - grab_left
            grab_h = grab_bottom - grab_top
            if grab_w < 50 or grab_h < 50:
                return elements
            mon = {"left": grab_left, "top": grab_top, "width": grab_w, "height": grab_h}
            tmp_path = tempfile.mktemp(suffix=".png")
            scale = 1
            with mss.mss() as sct:
                img = sct.grab(mon)
                try:
                    from PIL import Image, ImageOps, ImageStat

                    pil_img = Image.frombytes("RGB", img.size, img.bgra, "raw", "BGRX")
                    mean_luma = ImageStat.Stat(pil_img.convert("L")).mean[0]
                    # WinRT OcrEngine struggles with small white-on-dark UI labels; invert dark surfaces cleanly
                    ocr_img = ImageOps.invert(pil_img) if mean_luma < 115 else pil_img
                    if grab_w <= 1400 and grab_h <= 1050:
                        scale = 2
                        ocr_img = ocr_img.resize(
                            (ocr_img.width * scale, ocr_img.height * scale),
                            Image.Resampling.BICUBIC,
                        )
                    ocr_img.save(tmp_path, "PNG")
                except Exception:
                    scale = 1
                    mss.tools.to_png(img.rgb, img.size, output=tmp_path)

            ps_script = (
                "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
                "Add-Type -AssemblyName System.Runtime.WindowsRuntime; "
                "[void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]; "
                "[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]; "
                "[void][Windows.Globalization.Language, Windows.Foundation, ContentType=WindowsRuntime]; "
                "$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { "
                "$_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and "
                "$_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*' })[0]; "
                "function Await($t, $resType) { "
                "$m = $asTask.MakeGenericMethod($resType); "
                "$task = $m.Invoke($null, @($t)); $task.Wait(); return $task.Result }; "
                f"$fs = [System.IO.File]::OpenRead('{tmp_path}'); "
                "$s = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($fs); "
                "$dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($s)) ([Windows.Graphics.Imaging.BitmapDecoder]); "
                "$bmp = Await ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap]); "
                "$eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages(); "
                "if ($eng -eq $null) { $eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US')) }; "
                "$ocr = Await ($eng.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult]); "
                "$fs.Dispose(); "
                "$out = @(); "
                "foreach ($ln in $ocr.Lines) { "
                "$xs=@(); $ys=@(); $xe=@(); $ye=@(); "
                "foreach ($w in $ln.Words) { "
                "$rc = $w.BoundingRect; $xs += [int]$rc.X; $ys += [int]$rc.Y; "
                "$xe += [int]($rc.X + $rc.Width); $ye += [int]($rc.Y + $rc.Height) }; "
                "$cleanTxt = ([string]$ln.Text -replace '[\\x00-\\x1F\\x7F]', ' ').Trim(); "
                "if ($xs.Count -gt 0 -and $cleanTxt.Length -ge 2) { $out += @{ text=$cleanTxt; "
                "x1=($xs|Measure-Object -Minimum).Minimum; y1=($ys|Measure-Object -Minimum).Minimum; "
                "x2=($xe|Measure-Object -Maximum).Maximum; y2=($ye|Measure-Object -Maximum).Maximum } } }; "
                "ConvertTo-Json -InputObject @($out) -Compress"
            )
            encoded_ps = base64.b64encode(ps_script.encode("utf-16-le")).decode("ascii")
            raw = self._run_cancellable_ps(
                ["powershell", "-NoProfile", "-EncodedCommand", encoded_ps],
                timeout=8.0,
            )
            if not raw or self.is_cancelled():
                return elements
            start_idx = raw.find("[")
            end_idx = raw.rfind("]")
            if start_idx != -1 and end_idx > start_idx:
                raw = raw[start_idx:end_idx + 1]
            raw = re.sub(r"[\x00-\x1f\x7f]", " ", raw)
            rows = json.loads(raw, strict=False)
            if isinstance(rows, dict):
                rows = [rows]
            for row in rows:
                txt = str(row.get("text") or "").strip()
                if len(txt) < 2:
                    continue
                box = (
                    grab_left + int(row["x1"]) // scale,
                    grab_top + int(row["y1"]) // scale,
                    grab_left + int(row["x2"]) // scale,
                    grab_top + int(row["y2"]) // scale,
                )
                elements.append(
                    ScreenElement(
                        id=start_id + len(elements),
                        role="ocr_text",
                        label=txt[:90],
                        automation_id="",
                        region=self._classify_region(box, win_rect),
                        bounds=box,
                        clickable=True,
                        editable=False,
                        source="ocr",
                    )
                )
                if len(elements) >= 110:
                    break
        except Exception as exc:
            logger.debug(f"WinRT OCR failed: {exc}")
        finally:
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.remove(tmp_path)
                except OSError:
                    pass
        return elements

    def capture_window_snapshot(
        self,
        hwnd: Optional[int] = None,
        include_ocr: bool = True,
        cancel_check: Optional[Callable[[], bool]] = None,
    ) -> Optional[WindowSnapshot]:
        if os.name != "nt" or self.is_cancelled(cancel_check):
            return None
        ensure_dpi_aware()

        target_hwnd = hwnd or self._w32_get_foreground()
        if not target_hwnd or not self._w32_is_window(target_hwnd):
            return None
        try:
            title = self._w32_get_text(target_hwnd).strip()
            rect = self._w32_get_rect(target_hwnd)
            if rect == (0, 0, 0, 0):
                return None
        except Exception:
            return None

        uia_els = self.capture_uia_elements(target_hwnd, rect)
        elements = list(uia_els)
        if include_ocr and not self.is_cancelled(cancel_check):
            ocr_els = self.capture_ocr_elements(rect, start_id=len(elements))
            existing_boxes = [(el.label.lower(), el.bounds) for el in uia_els]
            for oel in ocr_els:
                olow = oel.label.lower()
                # Only drop OCR boxes that replicate an already short/exact UIA label;
                # keep exact OCR labels (e.g. 'Ashish') when UIA wraps verbose status metadata.
                dup = any(
                    (
                        olow == u_lbl
                        or (olow in u_lbl and len(u_lbl) <= len(olow) + 6)
                        or (u_lbl in olow and len(olow) <= len(u_lbl) + 6)
                    )
                    and not (oel.bounds[2] < ub[0] or oel.bounds[0] > ub[2] or oel.bounds[3] < ub[1] or oel.bounds[1] > ub[3])
                    for u_lbl, ub in existing_boxes if u_lbl
                )
                if not dup:
                    oel.id = len(elements)
                    elements.append(oel)

        return WindowSnapshot(
            hwnd=target_hwnd,
            title=title,
            process_name="",
            rect=rect,
            elements=elements,
        )

    def _clamp_screen_point(self, x: int, y: int) -> Tuple[int, int]:
        """Keep pointer targets inside screen bounds away from edge/corner fail-safe triggers."""
        if os.name != "nt":
            return (x, y)
        try:
            user32 = self._w32_user32()
            vs_left = int(user32.GetSystemMetrics(76) or 0)
            vs_top = int(user32.GetSystemMetrics(77) or 0)
            vs_w = int(user32.GetSystemMetrics(78) or 1920)
            vs_h = int(user32.GetSystemMetrics(79) or 1080)
            cx = max(vs_left + 4, min(int(x), vs_left + vs_w - 5))
            cy = max(vs_top + 4, min(int(y), vs_top + vs_h - 5))
            return (cx, cy)
        except Exception:
            return (x, y)

    def click_element(self, element: ScreenElement, hold_click: bool = False) -> bool:
        try:
            import pyautogui
            cx, cy = self._clamp_screen_point(*element.center)
            pyautogui.moveTo(cx, cy, duration=0.05)
            if hold_click:
                pyautogui.mouseDown(cx, cy)
                time.sleep(0.05)
                pyautogui.mouseUp(cx, cy)
            else:
                pyautogui.click(cx, cy)
            return True
        except Exception as exc:
            logger.warning(f"click_element failed: {exc}")
            return False

    def launch_telegram_desktop(
        self,
        cancel_check: Optional[Callable[[], bool]] = None,
    ) -> Optional[int]:
        """Find or launch Telegram Desktop and return its focused window HWND."""
        import shutil
        if self.is_cancelled(cancel_check):
            return None
        hwnd = self.find_window(exe_names=("telegram.exe",), title_substrings=("telegram",))
        if hwnd:
            self.focus_window(hwnd)
            return hwnd

        candidates = [
            shutil.which("Telegram"),
            os.path.expandvars(r"%APPDATA%\Telegram Desktop\Telegram.exe"),
            os.path.expandvars(r"%LOCALAPPDATA%\Telegram Desktop\Telegram.exe"),
            os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\WindowsApps\Telegram.exe"),
            r"C:\Program Files\Telegram Desktop\Telegram.exe",
        ]
        launched = False
        for path in candidates:
            if path and os.path.exists(path):
                subprocess.Popen([path])
                launched = True
                break
        if not launched and not self.is_cancelled(cancel_check):
            try:
                stdout = self._run_cancellable_ps(
                    ["powershell", "-NoProfile", "-Command", "Get-StartApps *Telegram* | Select-Object -First 1 -ExpandProperty AppID"],
                    timeout=8.0,
                    cancel_check=cancel_check,
                )
                for line in stdout.splitlines():
                    if self.is_cancelled(cancel_check):
                        return None
                    app_id = line.strip()
                    if app_id:
                        subprocess.Popen(["explorer.exe", f"shell:AppsFolder\\{app_id}"])
                        launched = True
                        break
            except Exception:
                pass
        if not launched and not self.is_cancelled(cancel_check):
            try:
                os.startfile("tg:")  # type: ignore[attr-defined]
                launched = True
            except Exception:
                pass
        if not launched or self.is_cancelled(cancel_check):
            return None

        for step in range(14):
            if not self._sleep_cancelable(0.5, cancel_check):
                return None
            hwnd = self.find_window(exe_names=("telegram.exe",), title_substrings=("telegram",))
            if hwnd:
                self.focus_window(hwnd)
                return hwnd
            if step == 4:
                try:
                    os.startfile("tg:")  # type: ignore[attr-defined]
                except Exception:
                    pass
        return None

    @staticmethod
    def _set_clipboard_file(file_path: str) -> None:
        """Place [file_path] onto Windows clipboard as CF_HDROP without spawning a console."""
        import struct
        import win32clipboard

        abs_p = os.path.abspath(file_path)
        header = struct.pack("<IIIII", 20, 0, 0, 0, 1)
        data = header + (abs_p + "\x00\x00").encode("utf-16-le")
        win32clipboard.OpenClipboard()
        try:
            win32clipboard.EmptyClipboard()
            win32clipboard.SetClipboardData(win32clipboard.CF_HDROP, data)
        finally:
            win32clipboard.CloseClipboard()

    @staticmethod
    def _has_telegram_send_modal(modal_snap: Optional[WindowSnapshot], filename: str) -> bool:
        """Confirm Telegram's 'Send file' modal dialog is visibly open on screen."""
        if not modal_snap:
            return False
        has_send = modal_snap.find_element("Send", clickable_only=False, min_score=0.78) is not None
        has_cancel = modal_snap.find_element("Cancel", clickable_only=False, min_score=0.78) is not None
        has_caption = modal_snap.find_element("Add a caption", clickable_only=False, min_score=0.60) is not None
        has_send_file = modal_snap.find_element("Send as file", clickable_only=False, min_score=0.65) is not None
        short_name = os.path.splitext(filename)[0][:18].lower()
        has_filename = bool(short_name and any(short_name in el.label.lower() for el in modal_snap.elements))
        return (has_send and (has_cancel or has_caption or has_send_file or has_filename)) or has_caption

    def send_via_telegram_desktop(
        self,
        contact: str,
        file_path: Optional[str] = None,
        message: Optional[str] = None,
        cancel_check: Optional[Callable[[], bool]] = None,
    ) -> Tuple[bool, str]:
        """Deliver a file or message to [contact] in Telegram Desktop using live spatial awareness."""
        if os.name != "nt":
            return False, "Telegram Desktop GUI automation requires Windows."
        clean_contact = (contact or "").strip()
        if not clean_contact:
            return False, "No Telegram contact specified."
        if file_path and not os.path.exists(file_path):
            return False, f"File not found: {file_path}"
        if self.is_cancelled(cancel_check):
            return False, "Stopped by user."

        ensure_dpi_aware()
        import pyautogui
        import pyperclip

        prev_failsafe = getattr(pyautogui, "FAILSAFE", True)
        pyautogui.FAILSAFE = False
        try:
            return self._send_via_telegram_desktop_impl(
                clean_contact=clean_contact,
                file_path=file_path,
                message=message,
                cancel_check=cancel_check,
                pyautogui=pyautogui,
                pyperclip=pyperclip,
            )
        finally:
            pyautogui.FAILSAFE = prev_failsafe

    @staticmethod
    def _telegram_chat_confirmed(
        verify_snap: Optional[WindowSnapshot],
        clean_contact: str,
        match: Optional[Tuple[ScreenElement, float]],
        had_empty_before: bool,
    ) -> bool:
        if not verify_snap:
            return False
        if verify_snap.is_chat_active(clean_contact):
            return True
        if verify_snap.has_empty_chat_pane() or verify_snap.has_conflicting_chat_header(clean_contact):
            return False
        # Fallback confirmation: high-confidence row click transitioned empty pane -> active composer
        if had_empty_before and match and match[1] >= 0.90 and verify_snap.find_message_input(right_pane_only=True):
            return True
        return False

    def _send_via_telegram_desktop_impl(
        self,
        clean_contact: str,
        file_path: Optional[str],
        message: Optional[str],
        cancel_check: Optional[Callable[[], bool]],
        pyautogui: Any,
        pyperclip: Any,
    ) -> Tuple[bool, str]:
        hwnd = self.launch_telegram_desktop(cancel_check=cancel_check)
        if self.is_cancelled(cancel_check):
            return False, "Stopped by user."
        if not hwnd:
            return False, "Could not find or launch Telegram Desktop."

        self.focus_window(hwnd)
        if not self._sleep_cancelable(0.25, cancel_check):
            return False, "Stopped by user."
        snap = self.capture_window_snapshot(hwnd, include_ocr=True, cancel_check=cancel_check)
        if self.is_cancelled(cancel_check):
            return False, "Stopped by user."
        if not snap:
            return False, "Could not inspect Telegram Desktop window."

        logger.info(
            f"[TelegramSpatial] Target hwnd={hwnd} rect={snap.rect} fg={self._w32_get_foreground()} "
            f"elements={len(snap.elements)} active={snap.is_chat_active(clean_contact)}"
        )

        if not snap.is_chat_active(clean_contact):
            had_empty_before = snap.has_empty_chat_pane()
            # Step 1: Focus the left sidebar Search field cleanly (never blind top-left menu click)
            if self._w32_get_foreground() != hwnd:
                self.focus_window(hwnd)
            search_el = snap.find_search_input(sidebar_only=True)
            if search_el:
                logger.info(f"[TelegramSpatial] Clicking search_el '{search_el.label}' @ {search_el.center}")
                self.click_element(search_el)
            else:
                # Clear open dialogs, then click left search bar clear of hamburger menu
                pyautogui.press("escape")
                if not self._sleep_cancelable(0.18, cancel_check):
                    return False, "Stopped by user."
                l, t, _, _ = snap.rect
                sx, sy = self._clamp_screen_point(l + max(110, int(snap.width * 0.18)), t + 50)
                logger.info(f"[TelegramSpatial] Clicking fallback search box @ ({sx}, {sy})")
                pyautogui.moveTo(sx, sy, duration=0.05)
                pyautogui.click(sx, sy)
            if not self._sleep_cancelable(0.22, cancel_check):
                return False, "Stopped by user."
            pyautogui.hotkey("ctrl", "a")
            pyautogui.press("backspace")
            pyperclip.copy(clean_contact)
            pyautogui.hotkey("ctrl", "v")
            if not self._sleep_cancelable(1.15, cancel_check):
                return False, "Stopped by user."

            # Step 2: Inspect visible search results via spatial awareness & click matching chat row
            results_snap = self.capture_window_snapshot(hwnd, include_ocr=True, cancel_check=cancel_check)
            if self.is_cancelled(cancel_check):
                return False, "Stopped by user."

            # Verify search query actually reached Search box (or search filter tabs appeared); if not, type directly
            search_active = False
            if results_snap:
                q_low = clean_contact.lower()
                rt_l, rt_t, _, _ = results_snap.rect
                search_active = any(
                    q_low in el.label.lower() and el.center[1] <= rt_t + 95 and el.center[0] <= rt_l + int(results_snap.width * 0.42)
                    for el in results_snap.elements
                ) or any(
                    el.label.strip().lower() in ("chats", "channels", "apps", "global search results")
                    and rt_t + 60 <= el.center[1] <= rt_t + 145
                    and el.center[0] <= rt_l + int(results_snap.width * 0.42)
                    for el in results_snap.elements
                )
            if not search_active and clean_contact.isascii():
                self.focus_window(hwnd)
                if search_el:
                    self.click_element(search_el, hold_click=True)
                else:
                    l, t, _, _ = snap.rect
                    pyautogui.click(l + max(110, int(snap.width * 0.18)), t + 50)
                if not self._sleep_cancelable(0.15, cancel_check):
                    return False, "Stopped by user."
                pyautogui.hotkey("ctrl", "a")
                pyautogui.press("backspace")
                pyautogui.write(clean_contact, interval=0.025)
                if not self._sleep_cancelable(1.0, cancel_check):
                    return False, "Stopped by user."
                results_snap = self.capture_window_snapshot(hwnd, include_ocr=True, cancel_check=cancel_check)
                if self.is_cancelled(cancel_check):
                    return False, "Stopped by user."
                if results_snap:
                    q_low = clean_contact.lower()
                    rt_l, rt_t, _, _ = results_snap.rect
                    search_active = any(
                        q_low in el.label.lower() and el.center[1] <= rt_t + 95 and el.center[0] <= rt_l + int(results_snap.width * 0.42)
                        for el in results_snap.elements
                    )

            match = results_snap.find_chat_result(clean_contact) if results_snap else None
            if match:
                logger.info(
                    f"[TelegramSpatial] Clicking chat match '{match[0].label}' source={match[0].source} "
                    f"score={match[1]:.2f} @ {match[0].center} rect={results_snap.rect if results_snap else None}"
                )
                self.focus_window(hwnd)
                self.click_element(match[0], hold_click=True)
            else:
                pyautogui.press("down")
                if not self._sleep_cancelable(0.2, cancel_check):
                    return False, "Stopped by user."
                pyautogui.press("enter")
            if not self._sleep_cancelable(0.65, cancel_check):
                return False, "Stopped by user."

            verify_snap = self.capture_window_snapshot(hwnd, include_ocr=True, cancel_check=cancel_check)
            if self.is_cancelled(cancel_check):
                return False, "Stopped by user."
            if not self._telegram_chat_confirmed(verify_snap, clean_contact, match, had_empty_before):
                # Retry once on sidebar match (click avatar/text area on left side of row cleanly)
                retry_match = (verify_snap.find_chat_result(clean_contact) if verify_snap else None) or match
                if retry_match:
                    self.focus_window(hwnd)
                    el_r = retry_match[0]
                    alt_x = max(
                        (verify_snap or snap).rect[0] + 64,
                        min(el_r.center[0], (verify_snap or snap).rect[0] + int((verify_snap or snap).width * 0.24)),
                    )
                    alt_y = el_r.center[1]
                    alt_x, alt_y = self._clamp_screen_point(alt_x, alt_y)
                    logger.info(f"[TelegramSpatial] Retry clicking '{el_r.label}' @ ({alt_x}, {alt_y})")
                    pyautogui.moveTo(alt_x, alt_y, duration=0.06)
                    pyautogui.mouseDown(alt_x, alt_y)
                    time.sleep(0.06)
                    pyautogui.mouseUp(alt_x, alt_y)
                    if not self._sleep_cancelable(0.65, cancel_check):
                        return False, "Stopped by user."
                    verify_snap = self.capture_window_snapshot(hwnd, include_ocr=True, cancel_check=cancel_check)
                    if self.is_cancelled(cancel_check):
                        return False, "Stopped by user."
            if not self._telegram_chat_confirmed(verify_snap, clean_contact, match, had_empty_before) and search_active:
                # Keyboard fallback inside active filtered search results (Down + Enter)
                pyautogui.press("down")
                if not self._sleep_cancelable(0.15, cancel_check):
                    return False, "Stopped by user."
                pyautogui.press("enter")
                if not self._sleep_cancelable(0.65, cancel_check):
                    return False, "Stopped by user."
                verify_snap = self.capture_window_snapshot(hwnd, include_ocr=True, cancel_check=cancel_check)
                if self.is_cancelled(cancel_check):
                    return False, "Stopped by user."

            if verify_snap and not self._telegram_chat_confirmed(verify_snap, clean_contact, match, had_empty_before):
                # Only clear Search with Escape if no chat is open; blind Escape closes an opened chat!
                if verify_snap.has_empty_chat_pane():
                    pyautogui.press("escape")
                return False, f"Found search results in Telegram, but could not verify opening chat with '{clean_contact}'."
            snap = verify_snap or snap

        if self.is_cancelled(cancel_check):
            return False, "Stopped by user."

        # Step 3: Focus the bottom message input box ('Write a message...') — never click 0.85*h over attachments
        msg_input = snap.find_message_input(right_pane_only=True)
        if msg_input:
            self.click_element(msg_input)
        else:
            l, t, r, b = snap.rect
            pyautogui.click(l + int(snap.width * 0.62), b - 28)
        if not self._sleep_cancelable(0.25, cancel_check):
            return False, "Stopped by user."

        if file_path:
            abs_file = os.path.abspath(file_path)

            # Put file cleanly onto Windows clipboard (CF_HDROP, zero subprocess focus flash)
            self._set_clipboard_file(abs_file)
            if self.is_cancelled(cancel_check):
                return False, "Stopped by user."
            self.focus_window(hwnd)
            if msg_input:
                self.click_element(msg_input)
            if not self._sleep_cancelable(0.25, cancel_check):
                return False, "Stopped by user."
            pyautogui.hotkey("ctrl", "v")
            if not self._sleep_cancelable(1.0, cancel_check):
                return False, "Stopped by user."

            modal_snap = self.capture_window_snapshot(hwnd, include_ocr=True, cancel_check=cancel_check)
            if self.is_cancelled(cancel_check):
                return False, "Stopped by user."
            modal_ready = self._has_telegram_send_modal(modal_snap, os.path.basename(abs_file))

            # Fallback B (needed for MSIX/WindowsApps Telegram Desktop if clipboard paste is blocked):
            # Click the Paperclip ('Attach') button to the left of 'Write a message...' -> drive native Open dialog
            if not modal_ready:
                if self.is_cancelled(cancel_check):
                    return False, "Stopped by user."
                logger.info("[TelegramSpatial] Ctrl+V did not open Send File modal; using Paperclip attach dialog...")
                attach_el = snap.find_element("Attach file", clickable_only=True, min_score=0.65) or snap.find_element("Attach", clickable_only=True, min_score=0.72)
                if attach_el:
                    self.click_element(attach_el[0])
                elif msg_input:
                    clip_x = max(snap.rect[0] + int(snap.width * 0.365), msg_input.bounds[0] - max(22, int(snap.width * 0.028)))
                    clip_y = msg_input.center[1]
                    pyautogui.click(clip_x, clip_y)
                else:
                    pyautogui.click(snap.rect[0] + int(snap.width * 0.385), snap.rect[3] - 26)
                if not self._sleep_cancelable(1.05, cancel_check):
                    return False, "Stopped by user."

                fg_hwnd = self._w32_get_foreground()
                # Handle optional in-app Telegram submenu ("Document" / "File") if File Open dialog didn't open yet
                if fg_hwnd == hwnd:
                    menu_snap = self.capture_window_snapshot(hwnd, include_ocr=True, cancel_check=cancel_check)
                    if self.is_cancelled(cancel_check):
                        return False, "Stopped by user."
                    doc_el = (
                        menu_snap.find_element("Document", clickable_only=True, min_score=0.70)
                        or menu_snap.find_element("File", clickable_only=True, min_score=0.75)
                    ) if menu_snap else None
                    if doc_el:
                        self.click_element(doc_el[0])
                        if not self._sleep_cancelable(0.9, cancel_check):
                            return False, "Stopped by user."
                        fg_hwnd = self._w32_get_foreground()

                if fg_hwnd and fg_hwnd != hwnd and not self.is_cancelled(cancel_check):
                    # Native Windows File Open dialog (#32770 / AppContainer FilePicker)
                    try:
                        dlg_rect = self._w32_get_rect(fg_hwnd)
                        uia_nodes = self.capture_uia_elements(fg_hwnd, dlg_rect, max_items=40)
                        fn_box = next(
                            (el for el in uia_nodes if el.editable and ("file name" in el.label.lower() or "1148" in el.automation_id)),
                            None,
                        )
                        if fn_box:
                            self.click_element(fn_box)
                        else:
                            pyautogui.hotkey("alt", "n")
                    except Exception:
                        pyautogui.hotkey("alt", "n")
                    if not self._sleep_cancelable(0.2, cancel_check):
                        return False, "Stopped by user."
                    pyautogui.hotkey("ctrl", "a")
                    pyperclip.copy(abs_file)
                    pyautogui.hotkey("ctrl", "v")
                    if not self._sleep_cancelable(0.25, cancel_check):
                        return False, "Stopped by user."
                    pyautogui.press("enter")
                    if not self._sleep_cancelable(1.15, cancel_check):
                        return False, "Stopped by user."
                    self.focus_window(hwnd)
                    modal_snap = self.capture_window_snapshot(hwnd, include_ocr=True, cancel_check=cancel_check)
                    if self.is_cancelled(cancel_check):
                        return False, "Stopped by user."
                    modal_ready = self._has_telegram_send_modal(modal_snap, os.path.basename(abs_file))

            if self.is_cancelled(cancel_check):
                return False, "Stopped by user."
            if not modal_ready:
                return False, f"Opened {clean_contact.title()}'s chat in Telegram Desktop, but could not attach '{os.path.basename(abs_file)}'."

            if modal_snap and message and not re.match(r"^(?:the\s+)?pdf(?:\s+file)?$|^it$|^that$", message.strip(), re.I):
                cap_el = modal_snap.find_element("Add a caption", clickable_only=False, min_score=0.60)
                if cap_el:
                    self.click_element(cap_el[0])
                    if not self._sleep_cancelable(0.15, cancel_check):
                        return False, "Stopped by user."
                    pyperclip.copy(message)
                    pyautogui.hotkey("ctrl", "v")
                    if not self._sleep_cancelable(0.2, cancel_check):
                        return False, "Stopped by user."

            if self.is_cancelled(cancel_check):
                return False, "Stopped by user."
            send_btn = (
                modal_snap.find_element("Send", clickable_only=True, region="lower", min_score=0.80)
                or modal_snap.find_element("Send", clickable_only=True, min_score=0.92)
            ) if modal_snap else None
            if send_btn:
                self.click_element(send_btn[0])
            else:
                pyautogui.press("enter")
            if not self._sleep_cancelable(0.55, cancel_check):
                return False, "Stopped by user."
            return True, f"Sent '{os.path.basename(abs_file)}' to {clean_contact.title()} on Telegram, sir."

        if message:
            if self.is_cancelled(cancel_check):
                return False, "Stopped by user."
            pyperclip.copy(message)
            pyautogui.hotkey("ctrl", "v")
            if not self._sleep_cancelable(0.2, cancel_check):
                return False, "Stopped by user."
            pyautogui.press("enter")
            if not self._sleep_cancelable(0.3, cancel_check):
                return False, "Stopped by user."
            return True, f"Sent '{message}' to {clean_contact.title()} on Telegram, sir."

        return False, "Nothing specified to send on Telegram."

    def send_via_whatsapp_desktop(
        self,
        contact: str,
        file_path: Optional[str] = None,
        message: Optional[str] = None,
        cancel_check: Optional[Callable[[], bool]] = None,
    ) -> Tuple[bool, str]:
        """Deliver a file or message to [contact] in WhatsApp Desktop using spatial awareness."""
        if os.name != "nt":
            return False, "WhatsApp Desktop automation requires Windows."
        clean_contact = (contact or "").strip()
        if not clean_contact:
            return False, "No WhatsApp contact specified."
        if self.is_cancelled(cancel_check):
            return False, "Stopped by user."

        ensure_dpi_aware()
        import pyautogui
        import pyperclip

        prev_failsafe = getattr(pyautogui, "FAILSAFE", True)
        pyautogui.FAILSAFE = False
        try:
            return self._send_via_whatsapp_desktop_impl(
                clean_contact=clean_contact,
                file_path=file_path,
                message=message,
                cancel_check=cancel_check,
                pyautogui=pyautogui,
                pyperclip=pyperclip,
            )
        finally:
            pyautogui.FAILSAFE = prev_failsafe

    def _send_via_whatsapp_desktop_impl(
        self,
        clean_contact: str,
        file_path: Optional[str],
        message: Optional[str],
        cancel_check: Optional[Callable[[], bool]],
        pyautogui: Any,
        pyperclip: Any,
    ) -> Tuple[bool, str]:
        hwnd = self.find_window(exe_names=("whatsapp.exe", "whatsapp.root.exe"), title_substrings=("whatsapp",))
        if not hwnd:
            try:
                os.startfile("whatsapp:")  # type: ignore[attr-defined]
            except Exception:
                return False, "Could not launch WhatsApp Desktop."
            for _ in range(10):
                if not self._sleep_cancelable(0.5, cancel_check):
                    return False, "Stopped by user."
                hwnd = self.find_window(exe_names=("whatsapp.exe", "whatsapp.root.exe"), title_substrings=("whatsapp",))
                if hwnd:
                    break
        if self.is_cancelled(cancel_check):
            return False, "Stopped by user."
        if not hwnd:
            return False, "Could not find WhatsApp Desktop window."

        self.focus_window(hwnd)
        if not self._sleep_cancelable(0.3, cancel_check):
            return False, "Stopped by user."
        snap = self.capture_window_snapshot(hwnd, include_ocr=True, cancel_check=cancel_check)
        if self.is_cancelled(cancel_check):
            return False, "Stopped by user."
        if not snap or not snap.is_chat_active(clean_contact):
            search_el = snap.find_search_input(sidebar_only=True) if snap else None
            if search_el:
                self.click_element(search_el)
            else:
                pyautogui.hotkey("ctrl", "f")
            if not self._sleep_cancelable(0.25, cancel_check):
                return False, "Stopped by user."
            pyautogui.hotkey("ctrl", "a")
            pyautogui.press("backspace")
            pyperclip.copy(clean_contact)
            pyautogui.hotkey("ctrl", "v")
            if not self._sleep_cancelable(1.1, cancel_check):
                return False, "Stopped by user."

            results_snap = self.capture_window_snapshot(hwnd, include_ocr=True, cancel_check=cancel_check)
            if self.is_cancelled(cancel_check):
                return False, "Stopped by user."
            match = results_snap.find_chat_result(clean_contact) if results_snap else None
            if match:
                self.click_element(match[0])
            else:
                pyautogui.press("down")
                if not self._sleep_cancelable(0.2, cancel_check):
                    return False, "Stopped by user."
                pyautogui.press("enter")
            if not self._sleep_cancelable(0.6, cancel_check):
                return False, "Stopped by user."
            snap = self.capture_window_snapshot(hwnd, include_ocr=True, cancel_check=cancel_check) or snap
            if self.is_cancelled(cancel_check):
                return False, "Stopped by user."

        msg_input = snap.find_message_input(right_pane_only=True) if snap else None
        if msg_input:
            self.click_element(msg_input)
        elif snap:
            l, _, _, b = snap.rect
            pyautogui.click(l + int(snap.width * 0.62), b - 30)
        if not self._sleep_cancelable(0.25, cancel_check):
            return False, "Stopped by user."

        if file_path and os.path.exists(file_path):
            abs_file = os.path.abspath(file_path)
            self._set_clipboard_file(abs_file)
            if self.is_cancelled(cancel_check):
                return False, "Stopped by user."
            self.focus_window(hwnd)
            if msg_input:
                self.click_element(msg_input)
            if not self._sleep_cancelable(0.25, cancel_check):
                return False, "Stopped by user."
            pyautogui.hotkey("ctrl", "v")
            if not self._sleep_cancelable(0.9, cancel_check):
                return False, "Stopped by user."
            pyautogui.press("enter")
            if not self._sleep_cancelable(0.4, cancel_check):
                return False, "Stopped by user."
            return True, f"Sent '{os.path.basename(abs_file)}' to {clean_contact.title()} on WhatsApp, sir."

        if message:
            if self.is_cancelled(cancel_check):
                return False, "Stopped by user."
            pyperclip.copy(message)
            pyautogui.hotkey("ctrl", "v")
            if not self._sleep_cancelable(0.2, cancel_check):
                return False, "Stopped by user."
            pyautogui.press("enter")
            return True, f"Sent '{message}' to {clean_contact.title()} on WhatsApp, sir."

        return False, "Nothing specified to send on WhatsApp."


desktop_screen_awareness = DesktopScreenAwareness()
