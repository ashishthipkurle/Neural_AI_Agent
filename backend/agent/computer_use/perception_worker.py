"""
Hybrid Perception & Temporal Visual Understanding Engine (Phases 4 & 5).

Combines four complementary perception tiers so fast deterministic methods
handle routine grounding while Vision-Language Models run only when needed:
  A. Windows UI Automation tree (pywinauto) with roles, enabled/focus state, patterns
  B. In-process OCR (pytesseract primary + optional WinRT OCR fallback) with bounds
  C. Fast OpenCV UI component detection (buttons, inputs, panels, icons)
  D. Lazy Vision-Language reasoning via `llm_provider.invoke_llm_chat(role="vision")`
     with capability check so images are never sent to text-only models

Maintains a bounded `TemporalVisualTracker` comparing consecutive frames to detect
UI state transitions (menus appearing, controls disabling, dialogs opening, pages
changing) rather than treating screenshots independently.
"""

from __future__ import annotations

import base64
import difflib
import json
import logging
import os
import queue
import re
import subprocess
import tempfile
import threading
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Deque, Dict, List, Optional, Tuple

import cv2
import numpy as np
from PIL import Image, ImageOps

from agent.computer_use.capture_worker import ensure_dpi_aware, get_active_window_info
from agent.computer_use.models import (
    CapturedFrame,
    GroundedTarget,
    SemanticTransition,
    WindowInfo,
)

try:
    import pytesseract

    PYTESSERACT_AVAILABLE = True
except ImportError:
    pytesseract = None
    PYTESSERACT_AVAILABLE = False

try:
    import win32gui

    WIN32_AVAILABLE = True
except ImportError:
    win32gui = None
    WIN32_AVAILABLE = False

logger = logging.getLogger("computer_use.perception")


@dataclass
class PerceivedScreenState:
    """Structured perception snapshot fusing UIA, OCR, CV, window state, and latency."""

    frame_id: int
    timestamp_monotonic: float
    timestamp_utc: str
    origin_x: int
    origin_y: int
    width: int
    height: int
    active_window: Optional[WindowInfo]
    cursor_pos: Tuple[int, int]
    targets: List[GroundedTarget]
    ocr_text: str
    uia_latency_ms: float = 0.0
    ocr_latency_ms: float = 0.0
    cv_latency_ms: float = 0.0
    total_latency_ms: float = 0.0
    transitions: List[SemanticTransition] = field(default_factory=list)
    source_summary: Dict[str, int] = field(default_factory=dict)
    from_cache: bool = False

    def to_dict(self, max_targets: int = 80) -> Dict[str, Any]:
        return {
            "frame_id": self.frame_id,
            "timestamp_monotonic": round(self.timestamp_monotonic, 4),
            "timestamp_utc": self.timestamp_utc,
            "origin_x": self.origin_x,
            "origin_y": self.origin_y,
            "width": self.width,
            "height": self.height,
            "active_window": self.active_window.to_dict() if self.active_window else None,
            "cursor_pos": [self.cursor_pos[0], self.cursor_pos[1]],
            "targets": [t.to_dict() for t in self.targets[:max_targets]],
            "total_targets": len(self.targets),
            "ocr_text": self.ocr_text[:2500],
            "latencies_ms": {
                "uia": round(self.uia_latency_ms, 2),
                "ocr": round(self.ocr_latency_ms, 2),
                "cv": round(self.cv_latency_ms, 2),
                "total": round(self.total_latency_ms, 2),
            },
            "transitions": [tr.to_dict() for tr in self.transitions],
            "source_summary": dict(self.source_summary),
        }


def _classify_region(box: Tuple[int, int, int, int], container: Tuple[int, int, int, int]) -> str:
    cl, ct, cr, cb = container
    w = max(1, cr - cl)
    h = max(1, cb - ct)
    cx = (box[0] + box[2]) / 2.0
    cy = (box[1] + box[3]) / 2.0
    rx = (cx - cl) / float(w)
    ry = (cy - ct) / float(h)
    if ry <= 0.16:
        return "top_bar"
    if ry >= 0.88:
        return "bottom_bar"
    if rx <= 0.25:
        return "left_sidebar"
    if rx >= 0.78:
        return "right_panel"
    return "main_content"


def _iou(a: Tuple[int, int, int, int], b: Tuple[int, int, int, int]) -> float:
    ix1 = max(a[0], b[0])
    iy1 = max(a[1], b[1])
    ix2 = min(a[2], b[2])
    iy2 = min(a[3], b[3])
    iw = max(0, ix2 - ix1)
    ih = max(0, iy2 - iy1)
    if iw == 0 or ih == 0:
        return 0.0
    inter = iw * ih
    area_a = max(1, (a[2] - a[0]) * (a[3] - a[1]))
    area_b = max(1, (b[2] - b[0]) * (b[3] - b[1]))
    return inter / float(area_a + area_b - inter)


_WINRT_PS_WORKER_SCRIPT = r"""[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding  = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
[void][Windows.Globalization.Language, Windows.Foundation, ContentType=WindowsRuntime]

$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*'
})[0]

function Await($t, $resType) {
    $m = $asTask.MakeGenericMethod($resType)
    $task = $m.Invoke($null, @($t))
    $task.Wait()
    return $task.Result
}

$eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $eng) {
    $eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US'))
}
if ($null -eq $eng) {
    Write-Output "ERR:NO_ENGINE"
    [Console]::Out.Flush()
    exit 1
}
Write-Output "READY"
[Console]::Out.Flush()

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line -or $line -eq "__EXIT__") { break }
    $path = $line.Trim()
    if (-not $path -or -not (Test-Path -LiteralPath $path)) {
        Write-Output "[]"
        [Console]::Out.Flush()
        continue
    }
    $ms = $null
    $s = $null
    $bmp = $null
    try {
        # Read file synchronously into RAM so OS file handle closes immediately before decoding
        $bytes = [System.IO.File]::ReadAllBytes($path)
        $ms = New-Object System.IO.MemoryStream(,$bytes)
        $s = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($ms)
        $dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($s)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bmp = Await ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $ocr = Await ($eng.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
        $out = @()
        foreach ($ln in $ocr.Lines) {
            $xs = @(); $ys = @(); $xe = @(); $ye = @()
            foreach ($w in $ln.Words) {
                $rc = $w.BoundingRect
                $xs += [int]$rc.X; $ys += [int]$rc.Y
                $xe += [int]($rc.X + $rc.Width); $ye += [int]($rc.Y + $rc.Height)
            }
            $clean = ([string]$ln.Text -replace '[\x00-\x1F\x7F]', ' ').Trim()
            if ($xs.Count -gt 0 -and $clean.Length -ge 1) {
                $out += @{
                    text = $clean
                    x1 = ($xs | Measure-Object -Minimum).Minimum
                    y1 = ($ys | Measure-Object -Minimum).Minimum
                    x2 = ($xe | Measure-Object -Maximum).Maximum
                    y2 = ($ye | Measure-Object -Maximum).Maximum
                }
            }
        }
        ConvertTo-Json -InputObject @($out) -Compress
    } catch {
        Write-Output "[]"
    } finally {
        if ($bmp -is [System.IDisposable]) { try { $bmp.Dispose() } catch {} }
        if ($s -is [System.IDisposable]) { try { $s.Dispose() } catch {} }
        if ($null -ne $ms) { try { $ms.Dispose() } catch {} }
    }
    [Console]::Out.Flush()
}
"""


def get_pywinauto_desktop() -> Any:
    """
    Import `pywinauto.Desktop` while isolating `comtypes.gen` to our writable
    runtime cache directory so stale read-only system typelibs never break UIA.
    """
    import comtypes
    import comtypes.client
    import comtypes.gen
    from agent.core.data_paths import get_runtime_data_root

    gen_cache = get_runtime_data_root() / "comtypes_gen"
    gen_cache.mkdir(parents=True, exist_ok=True)
    cache_str = str(gen_cache)
    comtypes.client.gen_dir = cache_str
    comtypes.gen.__path__ = [cache_str]
    from pywinauto import Desktop as PywinautoDesktop

    return PywinautoDesktop


class _PersistentWinRTOcr:
    """
    Long-lived PowerShell WinRT OCR worker so Windows built-in OCR executes in
    ~20-50 ms per frame instead of paying ~1-8s PowerShell cold-start per call.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._proc: Optional[subprocess.Popen] = None
        self._out_queue: "queue.Queue[Optional[str]]" = queue.Queue(maxsize=8)
        self._reader_thread: Optional[threading.Thread] = None
        self._ready: bool = False
        self._disabled_reason: Optional[str] = None
        self._failures: int = 0
        self._cache_dir: Optional[Path] = None
        self._ps1_path: Optional[Path] = None
        self._img_paths: List[Path] = []
        self._img_slot: int = 0

    @property
    def disabled_reason(self) -> Optional[str]:
        return self._disabled_reason

    def _ensure_paths(self) -> Tuple[Path, Path]:
        if self._ps1_path is None or not self._img_paths:
            try:
                from agent.core.data_paths import get_runtime_data_root

                base = get_runtime_data_root() / "cache" / "ocr_winrt"
            except Exception:
                base = Path(tempfile.gettempdir()) / "indra_winrt_ocr"
            base.mkdir(parents=True, exist_ok=True)
            self._cache_dir = base
            self._ps1_path = base / "winrt_ocr_worker.ps1"
            if not self._ps1_path.exists() or self._ps1_path.read_text(encoding="utf-8", errors="ignore") != _WINRT_PS_WORKER_SCRIPT:
                self._ps1_path.write_text(_WINRT_PS_WORKER_SCRIPT, encoding="utf-8")
            uid = f"{os.getpid()}_{uuid.uuid4().hex[:6]}"
            # Uncompressed BMP writes in ~6ms vs ~94ms for PNG and skips deflate in BitmapDecoder
            self._img_paths = [base / f"frame_{uid}_a.bmp", base / f"frame_{uid}_b.bmp"]
        img_path = self._img_paths[self._img_slot % len(self._img_paths)]
        self._img_slot += 1
        return self._ps1_path, img_path

    def _drain_queue(self) -> None:
        while True:
            try:
                self._out_queue.get_nowait()
            except queue.Empty:
                break

    def _start_locked(self, init_timeout_sec: float = 6.0) -> bool:
        if os.name != "nt":
            self._disabled_reason = "non_windows"
            return False
        if self._disabled_reason is not None:
            return False
        if self._ready and self._proc is not None and self._proc.poll() is None:
            return True

        self._stop_proc_locked()
        try:
            ps1_path, _ = self._ensure_paths()
            flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
            self._out_queue = queue.Queue(maxsize=8)
            self._proc = subprocess.Popen(
                ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ps1_path)],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                encoding="utf-8",
                creationflags=flags,
            )

            proc_ref = self._proc

            def _reader() -> None:
                try:
                    assert proc_ref.stdout is not None
                    for raw_line in proc_ref.stdout:
                        try:
                            self._out_queue.put_nowait(raw_line.rstrip("\r\n"))
                        except queue.Full:
                            pass
                except Exception:
                    pass
                finally:
                    try:
                        self._out_queue.put_nowait(None)
                    except queue.Full:
                        pass

            self._reader_thread = threading.Thread(target=_reader, daemon=True, name="cu-winrt-ocr-stdout")
            self._reader_thread.start()

            banner = self._out_queue.get(timeout=max(2.0, init_timeout_sec))
            if banner and banner.strip() == "READY":
                self._ready = True
                self._failures = 0
                return True
            self._disabled_reason = f"winrt_init_failed:{banner or 'eof'}"
            self._stop_proc_locked()
            return False
        except Exception as exc:
            self._failures += 1
            if self._failures >= 2:
                self._disabled_reason = f"winrt_start_error:{exc}"
            self._stop_proc_locked()
            return False

    def _stop_proc_locked(self) -> None:
        self._ready = False
        proc = self._proc
        self._proc = None
        if proc is not None:
            try:
                if proc.poll() is None and proc.stdin is not None:
                    proc.stdin.write("__EXIT__\n")
                    proc.stdin.flush()
                    proc.wait(timeout=0.4)
            except Exception:
                pass
            if proc.poll() is None:
                try:
                    proc.kill()
                except Exception:
                    pass

    def recognize_bgr(self, image_bgr: np.ndarray, timeout_sec: float = 2.0) -> List[Dict[str, Any]]:
        if image_bgr is None or image_bgr.size == 0 or os.name != "nt":
            return []
        with self._lock:
            if not self._start_locked():
                return []
            assert self._proc is not None and self._proc.stdin is not None
            try:
                _, img_path = self._ensure_paths()
                ok = cv2.imwrite(str(img_path), image_bgr)
                if not ok:
                    return []
                self._drain_queue()
                self._proc.stdin.write(f"{img_path}\n")
                self._proc.stdin.flush()
                raw = self._out_queue.get(timeout=max(0.5, timeout_sec))
                if raw is None:
                    raise RuntimeError("WinRT OCR worker exited unexpectedly")
                text_line = raw.strip()
                if not text_line or text_line == "[]":
                    self._failures = 0
                    return []
                start_idx = text_line.find("[")
                end_idx = text_line.rfind("]")
                if start_idx == -1 or end_idx <= start_idx:
                    return []
                cleaned = re.sub(r"[\x00-\x1f\x7f]", " ", text_line[start_idx : end_idx + 1])
                parsed = json.loads(cleaned, strict=False)
                self._failures = 0
                if isinstance(parsed, dict):
                    return [parsed]
                if isinstance(parsed, list):
                    return [r for r in parsed if isinstance(r, dict)]
                return []
            except Exception as exc:
                self._failures += 1
                logger.debug(f"Persistent WinRT OCR call failed ({self._failures}): {exc}")
                self._stop_proc_locked()
                if self._failures >= 2:
                    self._disabled_reason = f"winrt_runtime_error:{exc}"
                return []

    def close(self) -> None:
        with self._lock:
            self._stop_proc_locked()
            for p in self._img_paths:
                if p.exists():
                    try:
                        p.unlink()
                    except OSError:
                        pass


class ChangeGate:
    """
    Lightweight 96x60 grayscale pixel-diff + heartbeat gate (from Freefall capture/gate.py).
    Skips expensive UIA/OCR/CV passes when the screen has not materially changed
    within the heartbeat interval, preserving RX 5500M / CPU headroom.
    """

    THUMB_SIZE: Tuple[int, int] = (96, 60)

    def __init__(self, *, threshold: float = 1.5, heartbeat_s: float = 2.0) -> None:
        self.threshold = float(threshold)
        self.heartbeat_s = float(heartbeat_s)
        self._lock = threading.RLock()
        self._last_thumb: Optional[np.ndarray] = None
        self._last_emit_at: float = 0.0

    @classmethod
    def _thumbnail(cls, image_bgr: np.ndarray) -> np.ndarray:
        if image_bgr.ndim == 3:
            gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
        else:
            gray = image_bgr
        return cv2.resize(gray, cls.THUMB_SIZE, interpolation=cv2.INTER_AREA)

    def check(
        self,
        image_bgr: Optional[np.ndarray],
        *,
        force: bool = False,
        now: Optional[float] = None,
    ) -> Tuple[bool, float, bool]:
        """Return `(should_perceive, diff_score, is_heartbeat)`."""
        ts = time.monotonic() if now is None else float(now)
        if image_bgr is None:
            with self._lock:
                self._last_emit_at = ts
            return True, 255.0, False

        thumb = self._thumbnail(image_bgr)
        with self._lock:
            if force or self._last_thumb is None or self._last_thumb.shape != thumb.shape:
                self._last_thumb = thumb
                self._last_emit_at = ts
                return True, 255.0, False

            score = float(np.mean(np.abs(thumb.astype(np.float32) - self._last_thumb.astype(np.float32))))
            if score >= self.threshold:
                self._last_thumb = thumb
                self._last_emit_at = ts
                return True, round(score, 3), False
            if (ts - self._last_emit_at) >= self.heartbeat_s:
                self._last_thumb = thumb
                self._last_emit_at = ts
                return True, round(score, 3), True
            return False, round(score, 3), False

    def invalidate(self) -> None:
        with self._lock:
            self._last_thumb = None
            self._last_emit_at = 0.0


class HybridPerceptionEngine:
    """
    Combines UI Automation, fast OCR, OpenCV structural UI boxes, and lazy VLM queries,
    paired with temporal diffing across consecutive PerceivedScreenStates.
    """

    def __init__(self, *, app_config: Optional[Dict[str, Any]] = None) -> None:
        ensure_dpi_aware()
        self.app_config = app_config
        self._lock = threading.RLock()
        self._ocr_available: Optional[bool] = None
        self._winrt_disabled_reason: Optional[str] = None
        self._winrt_worker: Optional[_PersistentWinRTOcr] = None
        self._tesseract_cmd_configured = False

        self._history: Deque[PerceivedScreenState] = deque(maxlen=25)
        self._transitions: Deque[SemanticTransition] = deque(maxlen=50)
        self._last_vlm_latency_ms: float = 0.0
        self.change_gate = ChangeGate()
        self._cached_gate_key: Optional[Tuple[Any, ...]] = None
        self._cached_gate_state: Optional[PerceivedScreenState] = None

    def invalidate_change_gate(self) -> None:
        """Force the next perception cycle to bypass ChangeGate after desktop input."""
        self.change_gate.invalidate()
        with self._lock:
            self._cached_gate_key = None
            self._cached_gate_state = None

    def close(self) -> None:
        """Terminate persistent OCR helper cleanly and release scratch files."""
        worker = getattr(self, "_winrt_worker", None)
        if worker is not None:
            try:
                worker.close()
            except Exception:
                pass

    # ── Tier A: Windows UI Automation ──

    def extract_uia_targets(
        self,
        hwnd: Optional[int],
        *,
        window_title: str = "",
        process_name: str = "",
        max_items: int = 90,
        timeout_sec: float = 0.9,
    ) -> Tuple[List[GroundedTarget], float]:
        t0 = time.perf_counter()
        targets: List[GroundedTarget] = []
        if not hwnd or not WIN32_AVAILABLE or win32gui is None:
            return targets, 0.0
        if not win32gui.IsWindow(hwnd) or win32gui.IsIconic(hwnd):
            return targets, 0.0

        try:
            win_rect = win32gui.GetWindowRect(hwnd)
        except Exception:
            return targets, 0.0

        try:
            PywinautoDesktop = get_pywinauto_desktop()
        except Exception as exc:
            logger.debug(f"pywinauto UIA unavailable: {exc}")
            return targets, 0.0

        now_mono = time.monotonic()
        deadline = time.perf_counter() + max(0.2, timeout_sec)
        fg_focus_hwnd = 0
        try:
            fg_focus_hwnd = win32gui.GetFocus() or 0
        except Exception:
            pass

        try:
            win = PywinautoDesktop(backend="uia").window(handle=int(hwnd))
            root_elem = win.wrapper_object()
            bfs: Deque[Tuple[Any, int]] = deque([(root_elem, 0)])
            visited_nodes = 0
            max_visits = 450

            while bfs and time.perf_counter() <= deadline and len(targets) < max_items and visited_nodes < max_visits:
                node, depth = bfs.popleft()
                if depth > 9:
                    continue
                try:
                    children_iter = node.iter_children() if hasattr(node, "iter_children") else node.children()
                except Exception:
                    continue

                for desc in children_iter:
                    visited_nodes += 1
                    if time.perf_counter() > deadline or len(targets) >= max_items or visited_nodes >= max_visits:
                        break
                    try:
                        info = desc.element_info
                        ctrl = str(getattr(info, "control_type", "") or "").lower().strip()
                        name = str(getattr(info, "name", "") or "").strip()
                        aid = str(getattr(info, "automation_id", "") or "").strip()

                        # Enqueue deeper containers (avoid re-crawling inactive browser tab titles unnecessarily)
                        if depth < 9 and ctrl not in ("tabitem", "scrollbar", "separator"):
                            bfs.append((desc, depth + 1))

                        r = getattr(info, "rectangle", None)
                        if not r:
                            continue
                        box = (int(r.left), int(r.top), int(r.right), int(r.bottom))
                        if box[2] - box[0] < 4 or box[3] - box[1] < 4:
                            continue
                        if box[2] < win_rect[0] or box[0] > win_rect[2] or box[3] < win_rect[1] or box[1] > win_rect[3]:
                            continue
                        enabled = bool(getattr(info, "enabled", True))
                        el_hwnd = getattr(info, "handle", None)
                        has_kb_focus = bool(fg_focus_hwnd and el_hwnd and int(el_hwnd) == int(fg_focus_hwnd))

                        is_edit = ctrl in ("edit", "combobox", "document", "spinner")
                        is_click = ctrl in (
                            "button",
                            "listitem",
                            "menuitem",
                            "tabitem",
                            "hyperlink",
                            "checkbox",
                            "radiobutton",
                            "treeitem",
                            "splitbutton",
                            "custom",
                        )
                        if not name and not is_edit and not aid:
                            continue

                        patterns: List[str] = []
                        if is_click:
                            patterns.append("Invoke")
                        if is_edit:
                            patterns.append("Value")
                        if ctrl in ("checkbox", "radiobutton", "splitbutton"):
                            patterns.append("Toggle")

                        targets.append(
                            GroundedTarget(
                                element_id=f"uia-{len(targets)}",
                                element_type=ctrl or "control",
                                label=(name or aid or ctrl)[:110],
                                bounds=box,
                                window_hwnd=int(hwnd),
                                window_title=window_title,
                                process_name=process_name,
                                detection_method="uia",
                                confidence=0.96 if name else 0.86,
                                timestamp_monotonic=now_mono,
                                valid=True,
                                enabled=enabled,
                                focused=has_kb_focus,
                                clickable=is_click or is_edit,
                                editable=is_edit,
                                automation_id=aid[:80],
                                region=_classify_region(box, win_rect),
                                patterns=tuple(patterns),
                            )
                        )
                    except Exception:
                        continue
        except Exception as exc:
            logger.debug(f"UIA extraction skipped: {exc}")

        return targets, (time.perf_counter() - t0) * 1000.0

    # ── Tier B: Fast In-Process OCR (pytesseract) ──

    def _ensure_ocr_ready(self) -> bool:
        if self._ocr_available is not None:
            return self._ocr_available
        if not PYTESSERACT_AVAILABLE or pytesseract is None:
            self._ocr_available = False
            return False
        if not self._tesseract_cmd_configured:
            import os

            for candidate in (
                r"C:\Program Files\Tesseract-OCR\tesseract.exe",
                r"C:\Program Files (x86)\Tesseract-OCR\tesseract.exe",
            ):
                if os.path.exists(candidate):
                    pytesseract.pytesseract.tesseract_cmd = candidate
                    break
            self._tesseract_cmd_configured = True
        try:
            pytesseract.get_tesseract_version()
            self._ocr_available = True
        except Exception:
            self._ocr_available = False
        return self._ocr_available

    def extract_ocr_targets(
        self,
        image_bgr: np.ndarray,
        *,
        origin_x: int = 0,
        origin_y: int = 0,
        window_hwnd: Optional[int] = None,
        window_title: str = "",
        process_name: str = "",
        max_items: int = 120,
        allow_winrt_fallback: bool = True,
        roi: Optional[Tuple[int, int, int, int]] = None,
    ) -> Tuple[List[GroundedTarget], str, float]:
        t0 = time.perf_counter()
        if image_bgr is None or image_bgr.size == 0:
            return [], "", 0.0

        full_h, full_w = image_bgr.shape[:2]
        eff_bgr = image_bgr
        eff_ox, eff_oy = origin_x, origin_y
        container = (origin_x, origin_y, origin_x + full_w, origin_y + full_h)
        if roi is not None and len(roi) == 4:
            rx1, ry1, rx2, ry2 = (int(v) for v in roi)
            cx1 = max(0, min(full_w, rx1 - origin_x))
            cy1 = max(0, min(full_h, ry1 - origin_y))
            cx2 = max(cx1, min(full_w, rx2 - origin_x))
            cy2 = max(cy1, min(full_h, ry2 - origin_y))
            if (cx2 - cx1) < 8 or (cy2 - cy1) < 8:
                return [], "", 0.0
            eff_bgr = image_bgr[cy1:cy2, cx1:cx2]
            eff_ox = origin_x + cx1
            eff_oy = origin_y + cy1

        fh, fw = eff_bgr.shape[:2]
        if not self._ensure_ocr_ready():
            if allow_winrt_fallback and self._winrt_disabled_reason is None and fw >= 32 and fh >= 16:
                try:
                    if self._winrt_worker is None:
                        self._winrt_worker = _PersistentWinRTOcr()
                    scale = 1.0
                    proc_bgr = eff_bgr
                    if fw > 1920:
                        scale = 1920.0 / float(fw)
                        proc_bgr = cv2.resize(
                            eff_bgr,
                            (1920, max(1, int(fh * scale))),
                            interpolation=cv2.INTER_AREA,
                        )
                    rows = self._winrt_worker.recognize_bgr(proc_bgr, timeout_sec=2.0)
                    elapsed_ms = (time.perf_counter() - t0) * 1000.0
                    if self._winrt_worker.disabled_reason is not None:
                        self._winrt_disabled_reason = self._winrt_worker.disabled_reason
                    now_mono = time.monotonic()
                    winrt_targets: List[GroundedTarget] = []
                    lines: List[str] = []
                    for row in rows:
                        txt = str(row.get("text") or "").strip()
                        if len(txt) < 2:
                            continue
                        x1 = eff_ox + int(int(row.get("x1", 0)) / scale)
                        y1 = eff_oy + int(int(row.get("y1", 0)) / scale)
                        x2 = eff_ox + int(int(row.get("x2", 0)) / scale)
                        y2 = eff_oy + int(int(row.get("y2", 0)) / scale)
                        if x2 <= x1 or y2 <= y1:
                            continue
                        box = (x1, y1, x2, y2)
                        lines.append(txt[:110])
                        winrt_targets.append(
                            GroundedTarget(
                                element_id=f"winrt-{len(winrt_targets)}",
                                element_type="ocr_text",
                                label=txt[:110],
                                bounds=box,
                                window_hwnd=window_hwnd,
                                window_title=window_title,
                                process_name=process_name,
                                detection_method="ocr_winrt",
                                confidence=0.88,
                                timestamp_monotonic=now_mono,
                                valid=True,
                                enabled=True,
                                clickable=True,
                                editable=False,
                                region=_classify_region(box, container),
                            )
                        )
                        if len(winrt_targets) >= max_items:
                            break
                    return winrt_targets, "\n".join(lines), elapsed_ms
                except Exception as exc:
                    self._winrt_disabled_reason = str(exc)
                    logger.debug(f"WinRT OCR fallback failed: {exc}")
            return [], "", (time.perf_counter() - t0) * 1000.0
        # Downscale very large 4K frames slightly so OCR runs under ~250ms while preserving UI legibility
        scale = 1.0
        proc_bgr = eff_bgr
        if fw > 1920:
            scale = 1920.0 / float(fw)
            proc_bgr = cv2.resize(eff_bgr, (1920, max(1, int(fh * scale))), interpolation=cv2.INTER_AREA)

        rgb = cv2.cvtColor(proc_bgr, cv2.COLOR_BGR2RGB)
        pil_img = Image.fromarray(rgb)
        mean_luma = float(np.mean(cv2.cvtColor(proc_bgr, cv2.COLOR_BGR2GRAY)))
        if mean_luma < 110.0:
            # Dark theme UI labels read significantly more reliably inverted
            pil_img = ImageOps.invert(pil_img)

        targets: List[GroundedTarget] = []
        lines_map: Dict[Tuple[int, int, int], List[Tuple[str, Tuple[int, int, int, int], float]]] = {}
        try:
            data = pytesseract.image_to_data(
                pil_img,
                output_type=pytesseract.Output.DICT,
                config="--psm 6",
            )
            n = len(data.get("text", []))
            for i in range(n):
                txt = str(data["text"][i] or "").strip()
                if not txt:
                    continue
                try:
                    conf_raw = float(data["conf"][i])
                except (ValueError, TypeError):
                    conf_raw = -1.0
                if conf_raw < 35.0:
                    continue
                x1 = int(round(int(data["left"][i]) / scale)) + eff_ox
                y1 = int(round(int(data["top"][i]) / scale)) + eff_oy
                x2 = x1 + max(4, int(round(int(data["width"][i]) / scale)))
                y2 = y1 + max(4, int(round(int(data["height"][i]) / scale)))
                key = (
                    int(data.get("block_num", [0])[i]),
                    int(data.get("par_num", [0])[i]),
                    int(data.get("line_num", [0])[i]),
                )
                lines_map.setdefault(key, []).append((txt, (x1, y1, x2, y2), min(0.99, conf_raw / 100.0)))
        except Exception as exc:
            logger.debug(f"Tesseract OCR failed: {exc}")
            return [], "", (time.perf_counter() - t0) * 1000.0

        now_mono = time.monotonic()
        line_strings: List[str] = []
        for words in lines_map.values():
            if not words:
                continue
            line_text = " ".join(w[0] for w in words).strip()
            if len(line_text) < 2:
                continue
            line_strings.append(line_text)
            lx1 = min(w[1][0] for w in words)
            ly1 = min(w[1][1] for w in words)
            lx2 = max(w[1][2] for w in words)
            ly2 = max(w[1][3] for w in words)
            avg_conf = sum(w[2] for w in words) / float(len(words))
            box = (lx1, ly1, lx2, ly2)
            targets.append(
                GroundedTarget(
                    element_id=f"ocr-{len(targets)}",
                    element_type="ocr_text",
                    label=line_text[:110],
                    bounds=box,
                    window_hwnd=window_hwnd,
                    window_title=window_title,
                    process_name=process_name,
                    detection_method="ocr_tesseract",
                    confidence=avg_conf,
                    timestamp_monotonic=now_mono,
                    valid=True,
                    enabled=True,
                    clickable=True,
                    editable=False,
                    region=_classify_region(box, container),
                )
            )
            if len(targets) >= max_items:
                break

        return targets, "\n".join(line_strings), (time.perf_counter() - t0) * 1000.0

    # ── Tier C: OpenCV Visual UI Component Detection ──

    def extract_cv_ui_boxes(
        self,
        image_bgr: np.ndarray,
        *,
        origin_x: int = 0,
        origin_y: int = 0,
        window_hwnd: Optional[int] = None,
        window_title: str = "",
        process_name: str = "",
        max_items: int = 45,
    ) -> Tuple[List[GroundedTarget], float]:
        """Detect rectangular visual controls (buttons, inputs, chips, icon tiles) via OpenCV."""
        t0 = time.perf_counter()
        targets: List[GroundedTarget] = []
        if image_bgr is None or image_bgr.size == 0:
            return targets, 0.0

        fh, fw = image_bgr.shape[:2]
        if fh < 40 or fw < 40:
            return targets, 0.0

        gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
        edges = cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0), 35, 110)
        kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 3))
        closed = cv2.morphologyEx(edges, cv2.MORPH_CLOSE, kernel)

        contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        container = (origin_x, origin_y, origin_x + fw, origin_y + fh)
        now_mono = time.monotonic()

        candidates: List[Tuple[int, int, int, int, str, float]] = []
        for cnt in contours:
            x, y, w, h = cv2.boundingRect(cnt)
            if w < 18 or h < 14:
                continue
            if w > fw * 0.92 and h > fh * 0.85:
                continue  # Ignore whole-window outer frame
            area_ratio = cv2.contourArea(cnt) / float(max(1, w * h))
            if area_ratio < 0.25:
                continue

            if w >= 120 and 22 <= h <= 56:
                etype = "input_or_button"
            elif 18 <= w <= 64 and 18 <= h <= 64:
                etype = "icon_or_button"
            elif w > 220 and h > 120:
                etype = "panel"
            else:
                etype = "button_or_chip"

            # Inspect dominant color tag for queries like "the blue button"
            roi = image_bgr[y : y + h, x : x + w]
            color_tag = _dominant_color_name(roi)
            label = f"{color_tag} {etype}".strip() if color_tag else etype
            conf = min(0.88, 0.55 + 0.3 * area_ratio)
            # Prioritize top-header controls & interactive buttons over large background panels
            if etype != "panel" and y <= fh * 0.25:
                conf = min(0.95, conf + 0.14)
            elif etype == "panel":
                conf = max(0.35, conf - 0.28)
            candidates.append((origin_x + x, origin_y + y, origin_x + x + w, origin_y + y + h, label, conf))

        # Additional header accent pass: catch colored/circular profile avatars & toolbar icons in top 24%
        hdr_top = int(fh * 0.045)
        hdr_bot = int(fh * 0.24)
        if hdr_bot > hdr_top + 24:
            hdr_bgr = image_bgr[hdr_top:hdr_bot, :]
            hsv_hdr = cv2.cvtColor(hdr_bgr, cv2.COLOR_BGR2HSV)
            # Colorful avatar circles/badges (high saturation) OR high-contrast pills against header bg
            sat_mask = (hsv_hdr[:, :, 1] > 85) & (hsv_hdr[:, :, 2] > 75)
            mask_u8 = (sat_mask.astype(np.uint8)) * 255
            k_close = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
            mask_u8 = cv2.morphologyEx(mask_u8, cv2.MORPH_CLOSE, k_close)
            h_cnts, _ = cv2.findContours(mask_u8, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            for cnt in h_cnts:
                x, y_loc, w, h = cv2.boundingRect(cnt)
                if not (20 <= w <= 62 and 20 <= h <= 62):
                    continue
                aspect = w / float(max(1, h))
                if not (0.65 <= aspect <= 1.45):
                    continue
                y = hdr_top + y_loc
                roi = image_bgr[y : y + h, x : x + w]
                color_tag = _dominant_color_name(roi)
                lbl = f"{color_tag} icon_or_button".strip() if color_tag else "icon_or_button"
                # Rightmost header icons (rx >= 0.85) get highest priority so avatars aren't dropped
                boost = 0.94 if (x + w * 0.5) >= fw * 0.85 else 0.89
                candidates.append((origin_x + x, origin_y + y, origin_x + x + w, origin_y + y + h, lbl, boost))

        # Keep most confident non-overlapping boxes
        candidates.sort(key=lambda c: c[5], reverse=True)
        for bx1, by1, bx2, by2, lbl, conf in candidates:
            box = (bx1, by1, bx2, by2)
            if any(_iou(box, existing.bounds) > 0.65 for existing in targets):
                continue
            etype = lbl.split()[-1]
            targets.append(
                GroundedTarget(
                    element_id=f"cv-{len(targets)}",
                    element_type=etype,
                    label=lbl,
                    bounds=box,
                    window_hwnd=window_hwnd,
                    window_title=window_title,
                    process_name=process_name,
                    detection_method="cv_box",
                    confidence=conf,
                    timestamp_monotonic=now_mono,
                    valid=True,
                    enabled=True,
                    clickable=(etype != "panel"),
                    editable=(etype == "input_or_button"),
                    region=_classify_region(box, container),
                    metadata={"visual_color": lbl.split()[0] if " " in lbl else ""},
                )
            )
            if len(targets) >= max_items:
                break

        return targets, (time.perf_counter() - t0) * 1000.0

    # ── Tier D: Lazy Vision-Language Model Reasoning ──

    def describe_frame_with_vlm(
        self,
        frame: CapturedFrame,
        prompt: str = "Briefly describe the active window, key UI elements, and any dialogs or status on this screen.",
    ) -> Dict[str, Any]:
        """
        Invoke configured vision model cleanly via llm_provider (only with multimodal support).
        Never sends images to text-only models.
        """
        t0 = time.perf_counter()
        if frame is None or frame.image_bgr is None:
            return {"ok": False, "error": "No frame available", "latency_ms": 0.0}

        try:
            from agent.core.llm_provider import invoke_llm_chat, is_vision_capable_model
            from agent.core.llm_settings_store import get_runtime_llm_config
        except Exception as exc:
            return {"ok": False, "error": f"LLM provider unavailable: {exc}", "latency_ms": 0.0}

        cfg = get_runtime_llm_config(self.app_config)
        llm_section = cfg.get("llm", {}) if isinstance(cfg, dict) else {}
        vis_model = str(llm_section.get("vision_model") or "").strip()
        vis_provider = str(llm_section.get("vision_provider") or llm_section.get("provider") or "ollama").strip()

        # Verify resolved model explicitly supports multimodal vision input
        if vis_model and not is_vision_capable_model(vis_provider, vis_model):
            return {
                "ok": False,
                "error": f"Configured vision_model '{vis_model}' does not support image inputs.",
                "latency_ms": 0.0,
            }

        img = frame.image_bgr
        fh, fw = img.shape[:2]
        if fw > 1024:
            scale = 1024.0 / float(fw)
            img = cv2.resize(img, (1024, max(1, int(fh * scale))), interpolation=cv2.INTER_AREA)
        ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 75])
        if not ok:
            return {"ok": False, "error": "Failed to encode frame for vision model", "latency_ms": 0.0}
        b64 = base64.b64encode(buf.tobytes()).decode("ascii")

        try:
            res = invoke_llm_chat(
                cfg,
                user_input=prompt,
                images=[b64],
                role="vision",
                temperature=0.15,
                max_tokens=512,
                timeout=45,
            )
            ms = (time.perf_counter() - t0) * 1000.0
            with self._lock:
                self._last_vlm_latency_ms = ms
            return {
                "ok": True,
                "text": str(res.get("text") or "").strip(),
                "model": res.get("model") or vis_model,
                "latency_ms": round(ms, 2),
            }
        except Exception as exc:
            ms = (time.perf_counter() - t0) * 1000.0
            return {"ok": False, "error": str(exc), "latency_ms": round(ms, 2)}

    # ── Fused Perception + Temporal Transition Analysis ──

    def analyze_frame(
        self,
        frame: CapturedFrame,
        *,
        include_uia: bool = True,
        include_ocr: bool = True,
        include_cv: bool = True,
        roi: Optional[Tuple[int, int, int, int]] = None,
        force: bool = False,
    ) -> PerceivedScreenState:
        """Fuse UIA + OCR + CV into structured state and record semantic transitions."""
        t_start = time.perf_counter()
        active_win = get_active_window_info(check_responding=False)
        hwnd = frame.target_hwnd or (active_win.hwnd if active_win else frame.active_hwnd)
        w_title = active_win.title if active_win else frame.active_window_title
        w_proc = active_win.process_name if active_win else frame.active_process
        cache_key = (hwnd, int(frame.width or 0), int(frame.height or 0), bool(include_uia), bool(include_ocr), bool(include_cv))

        if roi is None:
            should_perceive, diff_score, is_heartbeat = self.change_gate.check(frame.image_bgr, force=force)
            if not should_perceive:
                with self._lock:
                    cached = self._cached_gate_state if self._cached_gate_key == cache_key else None
                if cached is not None:
                    summary = dict(cached.source_summary)
                    summary["cache_hit"] = 1
                    return PerceivedScreenState(
                        frame_id=frame.frame_id,
                        timestamp_monotonic=frame.timestamp_monotonic,
                        timestamp_utc=frame.timestamp_utc,
                        origin_x=frame.origin_x,
                        origin_y=frame.origin_y,
                        width=frame.width,
                        height=frame.height,
                        active_window=active_win or cached.active_window,
                        cursor_pos=frame.cursor_pos,
                        targets=list(cached.targets),
                        ocr_text=cached.ocr_text,
                        uia_latency_ms=0.0,
                        ocr_latency_ms=0.0,
                        cv_latency_ms=0.0,
                        total_latency_ms=round((time.perf_counter() - t_start) * 1000.0, 3),
                        transitions=[],
                        source_summary=summary,
                        from_cache=True,
                    )

        uia_targets: List[GroundedTarget] = []
        uia_ms = 0.0
        if include_uia and hwnd:
            uia_targets, uia_ms = self.extract_uia_targets(
                hwnd,
                window_title=w_title,
                process_name=w_proc,
            )

        ocr_targets: List[GroundedTarget] = []
        ocr_text = ""
        ocr_ms = 0.0
        if include_ocr and frame.image_bgr is not None:
            ocr_targets, ocr_text, ocr_ms = self.extract_ocr_targets(
                frame.image_bgr,
                origin_x=frame.origin_x,
                origin_y=frame.origin_y,
                window_hwnd=hwnd,
                window_title=w_title,
                process_name=w_proc,
                roi=roi,
            )

        cv_targets: List[GroundedTarget] = []
        cv_ms = 0.0
        if include_cv and frame.image_bgr is not None:
            cv_targets, cv_ms = self.extract_cv_ui_boxes(
                frame.image_bgr,
                origin_x=frame.origin_x,
                origin_y=frame.origin_y,
                window_hwnd=hwnd,
                window_title=w_title,
                process_name=w_proc,
            )

        # Merge cleanly: UIA highest priority, then non-duplicate OCR, then unlabeled CV boxes
        fused: List[GroundedTarget] = list(uia_targets)
        for ot in ocr_targets:
            dup_uia = any(
                _iou(ot.bounds, ut.bounds) > 0.45
                and (ot.label.lower() in ut.label.lower() or ut.label.lower() in ot.label.lower())
                for ut in uia_targets
            )
            if not dup_uia:
                fused.append(ot)
        for ct in cv_targets:
            # Attach OCR text inside CV box if one overlaps cleanly so "blue Continue button" carries label!
            overlapping_ocr = [ot for ot in ocr_targets if _iou(ct.bounds, ot.bounds) > 0.25 or _inside(ot.center, ct.bounds)]
            if overlapping_ocr:
                txt = " ".join(o.label for o in overlapping_ocr[:2]).strip()
                ct.label = f"{ct.label}: {txt}"[:110]
            if not any(_iou(ct.bounds, existing.bounds) > 0.60 for existing in fused):
                fused.append(ct)

        total_ms = (time.perf_counter() - t_start) * 1000.0
        state = PerceivedScreenState(
            frame_id=frame.frame_id,
            timestamp_monotonic=frame.timestamp_monotonic,
            timestamp_utc=frame.timestamp_utc,
            origin_x=frame.origin_x,
            origin_y=frame.origin_y,
            width=frame.width,
            height=frame.height,
            active_window=active_win,
            cursor_pos=frame.cursor_pos,
            targets=fused,
            ocr_text=ocr_text,
            uia_latency_ms=uia_ms,
            ocr_latency_ms=ocr_ms,
            cv_latency_ms=cv_ms,
            total_latency_ms=total_ms,
            source_summary={
                "uia": len(uia_targets),
                "ocr": len(ocr_targets),
                "cv": len(cv_targets),
                "fused": len(fused),
            },
        )

        with self._lock:
            prev = self._history[-1] if self._history else None
            transitions = self._compute_transitions(prev, state)
            state.transitions = transitions
            self._history.append(state)
            for tr in transitions:
                self._transitions.append(tr)
            if roi is None:
                self._cached_gate_key = cache_key
                self._cached_gate_state = state

        return state

    def get_latest_state(self) -> Optional[PerceivedScreenState]:
        with self._lock:
            return self._history[-1] if self._history else None

    def get_temporal_summary(self) -> Dict[str, Any]:
        with self._lock:
            latest = self._history[-1] if self._history else None
            prev = self._history[-2] if len(self._history) >= 2 else None
            return {
                "history_count": len(self._history),
                "last_vlm_latency_ms": round(self._last_vlm_latency_ms, 2),
                "latest": latest.to_dict(max_targets=50) if latest else None,
                "previous_frame_id": prev.frame_id if prev else None,
                "recent_transitions": [t.to_dict() for t in list(self._transitions)[-15:]],
            }

    def _compute_transitions(
        self,
        prev: Optional[PerceivedScreenState],
        curr: PerceivedScreenState,
    ) -> List[SemanticTransition]:
        if prev is None:
            return []
        ts = curr.timestamp_utc
        fid = curr.frame_id
        events: List[SemanticTransition] = []

        prev_hwnd = prev.active_window.hwnd if prev.active_window else None
        curr_hwnd = curr.active_window.hwnd if curr.active_window else None
        if prev_hwnd and curr_hwnd and prev_hwnd != curr_hwnd:
            events.append(
                SemanticTransition(
                    kind="window_switched",
                    summary=f"Active window switched to '{curr.active_window.title if curr.active_window else ''}'",
                    timestamp_utc=ts,
                    frame_id=fid,
                    details={
                        "from_hwnd": prev_hwnd,
                        "to_hwnd": curr_hwnd,
                        "process": curr.active_window.process_name if curr.active_window else "",
                    },
                )
            )

        prev_modal = bool(prev.active_window and prev.active_window.is_modal)
        curr_modal = bool(curr.active_window and curr.active_window.is_modal)
        if not prev_modal and curr_modal:
            events.append(
                SemanticTransition(
                    kind="dialog_opened",
                    summary=f"Modal dialog appeared: '{curr.active_window.title if curr.active_window else ''}'",
                    timestamp_utc=ts,
                    frame_id=fid,
                )
            )
        elif prev_modal and not curr_modal:
            events.append(
                SemanticTransition(
                    kind="dialog_closed",
                    summary="Modal dialog dismissed",
                    timestamp_utc=ts,
                    frame_id=fid,
                )
            )

        # Control enabled/disabled diff on matching labels within same window
        if prev_hwnd == curr_hwnd:
            prev_by_label = {t.label.lower(): t for t in prev.targets if t.label and t.detection_method == "uia"}
            for t in curr.targets:
                if t.detection_method != "uia" or not t.label:
                    continue
                old = prev_by_label.get(t.label.lower())
                if old is not None and old.enabled != t.enabled:
                    state_word = "enabled" if t.enabled else "disabled"
                    events.append(
                        SemanticTransition(
                            kind="control_state_changed",
                            summary=f"Control '{t.label}' became {state_word}",
                            timestamp_utc=ts,
                            frame_id=fid,
                            details={"label": t.label, "enabled": t.enabled},
                        )
                    )
                    break

            prev_labels = {t.label.lower() for t in prev.targets if t.label}
            curr_labels = {t.label.lower() for t in curr.targets if t.label}
            appeared = sorted(lbl for lbl in (curr_labels - prev_labels) if len(lbl) >= 2)
            if len(appeared) >= 2:
                events.append(
                    SemanticTransition(
                        kind="controls_appeared",
                        summary=f"{len(appeared)} new UI elements appeared ({', '.join(appeared[:4])})",
                        timestamp_utc=ts,
                        frame_id=fid,
                        details={"sample": appeared[:8]},
                    )
                )

            if prev.ocr_text and curr.ocr_text:
                sim = difflib.SequenceMatcher(None, prev.ocr_text[:600], curr.ocr_text[:600]).ratio()
                if sim < 0.72:
                    events.append(
                        SemanticTransition(
                            kind="text_changed",
                            summary=f"Visible screen text changed significantly (similarity {sim:.2f})",
                            timestamp_utc=ts,
                            frame_id=fid,
                            details={"similarity": round(sim, 3)},
                        )
                    )

        return events


def _inside(pt: Tuple[int, int], box: Tuple[int, int, int, int]) -> bool:
    return box[0] <= pt[0] <= box[2] and box[1] <= pt[1] <= box[3]


def _dominant_color_name(bgr_roi: np.ndarray) -> str:
    """Classify dominant HSV hue of a UI component for visual color queries."""
    if bgr_roi is None or bgr_roi.size == 0:
        return ""
    small = cv2.resize(bgr_roi, (16, 16), interpolation=cv2.INTER_AREA)
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
    sat_mask = hsv[:, :, 1] > 55
    if np.count_nonzero(sat_mask) < 20:
        v_mean = float(np.mean(hsv[:, :, 2]))
        if v_mean < 55:
            return "dark"
        if v_mean > 210:
            return "light"
        return ""
    h_median = float(np.median(hsv[:, :, 0][sat_mask]))  # OpenCV hue: 0..179
    if h_median < 10 or h_median >= 170:
        return "red"
    if 10 <= h_median < 25:
        return "orange"
    if 25 <= h_median < 38:
        return "yellow"
    if 38 <= h_median < 85:
        return "green"
    if 85 <= h_median < 130:
        return "blue"
    if 130 <= h_median < 168:
        return "purple"
    return ""
