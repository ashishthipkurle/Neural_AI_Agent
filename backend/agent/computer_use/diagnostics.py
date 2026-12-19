"""
Performance Diagnostics & Hardware Resource Telemetry (Phase 15 / Spec Part K §24 & Part L §26).

Tracks actual rolling/latest latencies across all 9 pipeline stages plus CPU, RAM,
GPU adapter metadata, and multimodal backend readiness without hardcoding GPU assumptions.
"""

from __future__ import annotations

import logging
import os
import platform
import threading
import time
from collections import deque
from typing import Any, Deque, Dict, Optional

import psutil

logger = logging.getLogger("computer_use.diagnostics")


def _detect_gpu_adapter_name() -> str:
    """Query Windows display adapters via winreg (<1ms) with CIM fallback."""
    if os.name != "nt":
        return "Non-Windows GPU"
    adapters = []
    try:
        import winreg

        cls_key = r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}"
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, cls_key) as root:
            idx = 0
            while True:
                try:
                    sub_name = winreg.EnumKey(root, idx)
                    idx += 1
                    if not sub_name.isdigit():
                        continue
                    with winreg.OpenKey(root, sub_name) as sub:
                        desc, _ = winreg.QueryValueEx(sub, "DriverDesc")
                        if desc and str(desc) not in adapters:
                            adapters.append(str(desc))
                except OSError:
                    break
        if adapters:
            return "; ".join(adapters)[:180]
    except Exception:
        pass
    try:
        import subprocess

        res = subprocess.run(
            [
                "powershell",
                "-NoProfile",
                "-Command",
                "(Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name) -join '; '",
            ],
            capture_output=True,
            text=True,
            timeout=3.5,
        )
        out = (res.stdout or "").strip()
        if out:
            return out[:180]
    except Exception:
        pass
    return "Windows Display Adapter (unqueried)"


def _cuda_device_count() -> int:
    try:
        import torch

        return int(torch.cuda.device_count()) if torch.cuda.is_available() else 0
    except Exception:
        return 0


class LatencyDiagnostics:
    """Thread-safe recorder for real pipeline latencies and system resource stats."""

    STAGE_NAMES = (
        "frame_capture_ms",
        "frame_processing_ms",
        "ocr_ms",
        "uia_ms",
        "vision_model_ms",
        "llm_planning_ms",
        "action_dispatch_ms",
        "action_completion_ms",
        "user_interruption_ms",
        "end_to_end_ms",
    )

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._samples: Dict[str, Deque[float]] = {k: deque(maxlen=50) for k in self.STAGE_NAMES}
        self._latest: Dict[str, float] = {k: 0.0 for k in self.STAGE_NAMES}
        self._gpu_name: Optional[str] = None
        self._cuda_count: Optional[int] = None
        self._proc = psutil.Process(os.getpid())

    def record(self, stage: str, latency_ms: float) -> None:
        if stage not in self._samples:
            return
        val = max(0.0, float(latency_ms))
        with self._lock:
            self._latest[stage] = round(val, 2)
            self._samples[stage].append(val)

    def get_latency_report(self) -> Dict[str, Dict[str, float]]:
        with self._lock:
            out: Dict[str, Dict[str, float]] = {}
            for k in self.STAGE_NAMES:
                arr = list(self._samples[k])
                avg = (sum(arr) / len(arr)) if arr else 0.0
                p95 = sorted(arr)[min(len(arr) - 1, int(len(arr) * 0.95))] if arr else 0.0
                out[k] = {
                    "latest_ms": round(self._latest[k], 2),
                    "avg_ms": round(avg, 2),
                    "p95_ms": round(p95, 2),
                    "samples": len(arr),
                }
            return out

    def get_hardware_profile(self, *, query_gpu: bool = False) -> Dict[str, Any]:
        with self._lock:
            if query_gpu and self._gpu_name is None:
                self._gpu_name = _detect_gpu_adapter_name()
            if self._cuda_count is None:
                self._cuda_count = _cuda_device_count()
            gpu_label = self._gpu_name or "Deferred (CPU/DirectML compatible)"
            cuda_cnt = self._cuda_count

        mem = psutil.virtual_memory()
        try:
            rss_mb = round(self._proc.memory_info().rss / (1024 * 1024), 1)
            cpu_pct = round(psutil.cpu_percent(interval=None), 1)
        except Exception:
            rss_mb = 0.0
            cpu_pct = 0.0

        return {
            "os": f"{platform.system()} {platform.release()} ({platform.machine()})",
            "python": platform.python_version(),
            "cpu_percent": cpu_pct,
            "process_rss_mb": rss_mb,
            "ram_used_gb": round(mem.used / (1024**3), 2),
            "ram_total_gb": round(mem.total / (1024**3), 2),
            "ram_percent": round(mem.percent, 1),
            "cuda_devices": cuda_cnt,
            "gpu_adapters": gpu_label,
        }

    def snapshot(self, *, query_gpu: bool = False) -> Dict[str, Any]:
        return {
            "latencies": self.get_latency_report(),
            "hardware": self.get_hardware_profile(query_gpu=query_gpu),
            "timestamp_monotonic": round(time.monotonic(), 3),
        }
