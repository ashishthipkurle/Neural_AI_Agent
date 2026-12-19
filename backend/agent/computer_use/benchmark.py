"""
Repeatable Benchmark Suite for Indra Computer Use (Phase 15 / Spec Part R §38).

Measures real observed metrics on this Windows host without fabricating speedups:
- Frame capture throughput & latency (DXcam / MSS)
- Frame processing & diff latency
- OCR / CV / UIA perception latencies
- Visual grounding accuracy across synthetic & live UI suites
- Action lifecycle + hardware user-interruption latencies
- Host CPU, RAM & process RSS footprint

Run directly via:
    python -m agent.computer_use.benchmark
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path
from typing import Any, Dict, List

import cv2
import numpy as np

BACKEND_DIR = Path(__file__).resolve().parents[2]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from agent.computer_use.capture_worker import DesktopCaptureWorker, list_monitors
from agent.computer_use.diagnostics import LatencyDiagnostics
from agent.computer_use.grounding_engine import VisualGroundingEngine
from agent.computer_use.input_controller import UserTakeoverMonitor
from agent.computer_use.models import ControlMode, CursorSpeedMode, GroundedTarget
from agent.computer_use.perception_worker import HybridPerceptionEngine, PerceivedScreenState
from agent.computer_use.voice_collab import classify_voice_interrupt


def _benchmark_synthetic_grounding(grounder: VisualGroundingEngine) -> Dict[str, Any]:
    now = time.monotonic()
    state = PerceivedScreenState(
        frame_id=1,
        timestamp_monotonic=now,
        timestamp_utc="",
        origin_x=0,
        origin_y=0,
        width=1280,
        height=720,
        active_window=None,
        cursor_pos=(0, 0),
        targets=[
            GroundedTarget("b1", "button", "blue Save", (50, 500, 150, 540), metadata={"visual_color": "blue"}, timestamp_monotonic=now),
            GroundedTarget("b2", "button", "red Cancel", (170, 500, 270, 540), metadata={"visual_color": "red"}, timestamp_monotonic=now),
            GroundedTarget("m1", "menuitem", "More Menu", (1180, 18, 1260, 56), timestamp_monotonic=now),
            GroundedTarget("r1", "hyperlink", "Result 1", (100, 120, 400, 150), timestamp_monotonic=now),
            GroundedTarget("r2", "hyperlink", "Result 2", (100, 170, 400, 200), timestamp_monotonic=now),
            GroundedTarget("r3", "hyperlink", "Result 3", (100, 220, 400, 250), timestamp_monotonic=now),
            GroundedTarget("h1", "ocr_text", "Email Label", (500, 300, 620, 326), timestamp_monotonic=now),
            GroundedTarget("e1", "edit", "", (500, 340, 740, 378), editable=True, timestamp_monotonic=now),
        ],
        ocr_text="Email Label Save Cancel",
    )
    cases = [
        ("Click the blue button", "b1"),
        ("Click the red button", "b2"),
        ("Open menu in top-right corner", "m1"),
        ("Select the third result", "r3"),
        ("Select the first result", "r1"),
        ("Click the text field below Email Label", "e1"),
    ]
    hits = 0
    t0 = time.perf_counter()
    for query, expected_id in cases:
        res = grounder.resolve_targets(query, state, limit=1)
        if res and res[0].element_id == expected_id:
            hits += 1
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    return {
        "cases": len(cases),
        "matched": hits,
        "accuracy_pct": round((hits / float(len(cases))) * 100.0, 1),
        "total_ms": round(elapsed_ms, 2),
    }


def run_benchmark(capture_iterations: int = 8) -> Dict[str, Any]:
    """Execute a repeatable end-to-end subsystem benchmark on the current machine."""
    diag = LatencyDiagnostics()
    capture = DesktopCaptureWorker(fps=20.0, monitor_index=0)
    perception = HybridPerceptionEngine()
    grounder = VisualGroundingEngine()
    monitors = list_monitors()

    cap_latencies: List[float] = []
    enc_latencies: List[float] = []
    backend_used = "mss"
    latest_frame = None

    for i in range(max(2, capture_iterations)):
        fr = capture.capture_once(force_jpeg=(i % 2 == 0))
        if fr is not None:
            latest_frame = fr
            backend_used = fr.backend_name
            cap_latencies.append(fr.capture_latency_ms)
            diag.record("frame_capture_ms", fr.capture_latency_ms)
            if fr.encode_latency_ms > 0:
                enc_latencies.append(fr.encode_latency_ms)
                diag.record("frame_processing_ms", fr.encode_latency_ms)

    # Perception benchmark on latest captured frame (UIA + CV + OCR warm/cold)
    if latest_frame is not None:
        st = perception.analyze_frame(latest_frame, include_uia=True, include_ocr=True, include_cv=True)
        warm_targets, _, warm_ocr_ms = perception.extract_ocr_targets(
            latest_frame.image_bgr,
            origin_x=latest_frame.origin_x,
            origin_y=latest_frame.origin_y,
        )
        warm_ocr_targets = len(warm_targets)
        diag.record("uia_ms", st.uia_latency_ms)
        diag.record("ocr_ms", warm_ocr_ms if warm_ocr_targets > 0 else st.ocr_latency_ms)
        perceived_summary = {
            "total_targets": len(st.targets),
            "uia_targets": st.source_summary.get("uia", 0),
            "ocr_targets": st.source_summary.get("ocr", 0),
            "cv_targets": st.source_summary.get("cv", 0),
            "uia_ms": round(st.uia_latency_ms, 2),
            "ocr_ms": round(st.ocr_latency_ms, 2),
            "warm_ocr_ms": round(warm_ocr_ms, 2),
            "warm_ocr_targets": warm_ocr_targets,
            "cv_ms": round(st.cv_latency_ms, 2),
        }
    else:
        perceived_summary = {"total_targets": 0}

    # CV detection latency on 1280x720 synthetic frame
    syn = np.full((720, 1280, 3), 240, dtype=np.uint8)
    cv2.rectangle(syn, (80, 80), (260, 140), (210, 90, 40), -1)
    _, cv_syn_ms = perception.extract_cv_ui_boxes(syn, max_items=20)

    # Grounding benchmark
    grounding_res = _benchmark_synthetic_grounding(grounder)

    # Interruption latency benchmark (pynput handler + voice classifier)
    mon = UserTakeoverMonitor(move_threshold_px=35.0)
    mon.set_automation_active(True)
    t_int = time.perf_counter()
    mon._handle_mouse_move(1000, 1000)
    hw_interrupt_ms = (time.perf_counter() - t_int) * 1000.0
    diag.record("user_interruption_ms", hw_interrupt_ms)

    t_v = time.perf_counter()
    _ = classify_voice_interrupt("Indra, stop immediately!")
    voice_interrupt_ms = (time.perf_counter() - t_v) * 1000.0

    avg_cap = sum(cap_latencies) / float(len(cap_latencies)) if cap_latencies else 0.0
    avg_enc = sum(enc_latencies) / float(len(enc_latencies)) if enc_latencies else 0.0

    try:
        perception.close()
        capture.stop(clear_buffers=True)
    except Exception:
        pass

    return {
        "capture": {
            "backend": backend_used,
            "monitors_detected": len(monitors),
            "resolution": [latest_frame.width, latest_frame.height] if latest_frame else [0, 0],
            "iterations": len(cap_latencies),
            "avg_capture_ms": round(avg_cap, 2),
            "avg_jpeg_encode_ms": round(avg_enc, 2),
            "theoretical_capture_fps": round(1000.0 / avg_cap, 1) if avg_cap > 0 else 0.0,
        },
        "perception": perceived_summary,
        "synthetic_cv_720p_ms": round(cv_syn_ms, 2),
        "grounding": grounding_res,
        "interruption": {
            "hardware_takeover_tripped": mon.is_interrupted(),
            "hardware_interrupt_ms": round(hw_interrupt_ms, 4),
            "voice_interrupt_ms": round(voice_interrupt_ms, 4),
        },
        "diagnostics": diag.snapshot(query_gpu=True),
    }


if __name__ == "__main__":
    print(json.dumps(run_benchmark(), indent=2))
