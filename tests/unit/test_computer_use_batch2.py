"""Unit and FastAPI integration tests for Indra Computer Use Batch 2 (Phases 4-7)."""

from __future__ import annotations

import asyncio
import sys
import time
from pathlib import Path
from unittest.mock import patch

import cv2
import numpy as np
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from agent.computer_use.action_verifier import ActionVerifier
from agent.computer_use.grounding_engine import VisualGroundingEngine
from agent.computer_use.manager import ComputerUseCoordinator
from agent.computer_use.models import CapturedFrame, GroundedTarget, WindowInfo
from agent.computer_use.perception_worker import HybridPerceptionEngine, PerceivedScreenState
from agent.computer_use.router import router as computer_use_router
from agent.core.models import PlanStep, WorkerType
from agent.vision.ui_detector import UIElementDetector
from agent.workers.desktop_worker import DesktopWorker


def _make_synthetic_ui_bgr() -> np.ndarray:
    """Create synthetic 800x600 desktop frame with colored buttons and UI regions."""
    img = np.full((600, 800, 3), 245, dtype=np.uint8)
    # Blue button bottom-left (BGR: blue=220, green=90, red=30)
    cv2.rectangle(img, (60, 480), (200, 530), (220, 90, 30), -1)
    cv2.rectangle(img, (60, 480), (200, 530), (40, 40, 40), 2)
    # Red button next to it
    cv2.rectangle(img, (240, 480), (380, 530), (40, 40, 220), -1)
    cv2.rectangle(img, (240, 480), (380, 530), (40, 40, 40), 2)
    # Top-right menu icon box
    cv2.rectangle(img, (720, 20), (775, 58), (60, 160, 60), -1)
    cv2.rectangle(img, (720, 20), (775, 58), (20, 20, 20), 2)
    return img


def test_cv_box_detection_and_vlm_text_only_guard() -> None:
    engine = HybridPerceptionEngine()
    bgr = _make_synthetic_ui_bgr()
    boxes, latency_ms = engine.extract_cv_ui_boxes(bgr, max_items=20)
    assert latency_ms >= 0.0
    assert len(boxes) >= 3
    colors = {t.metadata.get("visual_color") for t in boxes}
    assert "blue" in colors
    assert "red" in colors

    # Must NEVER send image bytes to a text-only LLM
    dummy_frame = CapturedFrame(
        frame_id=1,
        timestamp_monotonic=time.monotonic(),
        timestamp_utc="",
        width=800,
        height=600,
        origin_x=0,
        origin_y=0,
        monitor_index=0,
        target_hwnd=None,
        active_hwnd=None,
        active_window_title="Test",
        active_process="test.exe",
        cursor_pos=(0, 0),
        scale_factor=1.0,
        orientation="landscape",
        backend_name="mss",
        change_ratio=0.0,
        capture_latency_ms=1.0,
        encode_latency_ms=0.0,
        image_bgr=bgr,
    )
    with patch(
        "agent.core.llm_settings_store.get_runtime_llm_config",
        return_value={"llm": {"vision_model": "phi3:mini"}},
    ):
        vlm_res = engine.describe_frame_with_vlm(dummy_frame)
        assert vlm_res["ok"] is False
        assert "does not support image" in vlm_res["error"]


def test_temporal_transitions_detect_window_modal_and_control_state_change() -> None:
    engine = HybridPerceptionEngine()
    now = time.monotonic()

    t1 = PerceivedScreenState(
        frame_id=1,
        timestamp_monotonic=now,
        timestamp_utc="t1",
        origin_x=0,
        origin_y=0,
        width=1280,
        height=720,
        active_window=WindowInfo(hwnd=101, title="Editor", process_name="code.exe", pid=10, rect=(0, 0, 1280, 720)),
        cursor_pos=(100, 100),
        targets=[
            GroundedTarget(
                element_id="u1",
                element_type="button",
                label="Submit",
                bounds=(100, 100, 180, 140),
                window_hwnd=101,
                detection_method="uia",
                enabled=True,
                timestamp_monotonic=now,
            )
        ],
        ocr_text="Ready",
    )
    t2 = PerceivedScreenState(
        frame_id=2,
        timestamp_monotonic=now + 0.5,
        timestamp_utc="t2",
        origin_x=0,
        origin_y=0,
        width=1280,
        height=720,
        active_window=WindowInfo(hwnd=101, title="Editor", process_name="code.exe", pid=10, rect=(0, 0, 1280, 720)),
        cursor_pos=(120, 120),
        targets=[
            GroundedTarget(
                element_id="u1",
                element_type="button",
                label="Submit",
                bounds=(100, 100, 180, 140),
                window_hwnd=101,
                detection_method="uia",
                enabled=False,
                timestamp_monotonic=now + 0.5,
            ),
            GroundedTarget(
                element_id="u2",
                element_type="menuitem",
                label="Save As",
                bounds=(200, 200, 280, 230),
                window_hwnd=101,
                detection_method="uia",
                enabled=True,
                timestamp_monotonic=now + 0.5,
            ),
            GroundedTarget(
                element_id="u3",
                element_type="menuitem",
                label="Export PDF",
                bounds=(200, 235, 280, 265),
                window_hwnd=101,
                detection_method="uia",
                enabled=True,
                timestamp_monotonic=now + 0.5,
            ),
        ],
        ocr_text="Uploading file now...",
    )
    t3 = PerceivedScreenState(
        frame_id=3,
        timestamp_monotonic=now + 1.0,
        timestamp_utc="t3",
        origin_x=0,
        origin_y=0,
        width=1280,
        height=720,
        active_window=WindowInfo(hwnd=202, title="Confirm Save", process_name="code.exe", pid=10, rect=(300, 200, 700, 400), is_modal=True),
        cursor_pos=(120, 120),
        targets=[],
        ocr_text="Confirm",
    )

    tr_1_2 = engine._compute_transitions(t1, t2)
    kinds_1_2 = {tr.kind for tr in tr_1_2}
    assert "control_state_changed" in kinds_1_2
    assert "controls_appeared" in kinds_1_2

    tr_2_3 = engine._compute_transitions(t2, t3)
    kinds_2_3 = {tr.kind for tr in tr_2_3}
    assert "window_switched" in kinds_2_3
    assert "dialog_opened" in kinds_2_3


def test_visual_grounding_spatial_ordinal_color_and_obstruction_checks() -> None:
    now = time.monotonic()
    state = PerceivedScreenState(
        frame_id=10,
        timestamp_monotonic=now,
        timestamp_utc="now",
        origin_x=0,
        origin_y=0,
        width=1000,
        height=800,
        active_window=None,
        cursor_pos=(0, 0),
        targets=[
            GroundedTarget("b1", "button", "blue Save", (50, 500, 150, 540), metadata={"visual_color": "blue"}, timestamp_monotonic=now),
            GroundedTarget("b2", "button", "red Cancel", (170, 500, 270, 540), metadata={"visual_color": "red"}, timestamp_monotonic=now),
            GroundedTarget("m1", "menuitem", "Settings Menu", (890, 20, 980, 60), timestamp_monotonic=now),
            GroundedTarget("r1", "hyperlink", "Result Alpha", (100, 120, 400, 150), timestamp_monotonic=now),
            GroundedTarget("r2", "hyperlink", "Result Beta", (100, 170, 400, 200), timestamp_monotonic=now),
            GroundedTarget("r3", "hyperlink", "Result Gamma", (100, 220, 400, 250), timestamp_monotonic=now),
            GroundedTarget("h1", "ocr_text", "Username Heading", (500, 300, 650, 330), timestamp_monotonic=now),
            GroundedTarget("e1", "edit", "", (500, 345, 700, 385), editable=True, timestamp_monotonic=now),
        ],
        ocr_text="",
    )

    grounder = VisualGroundingEngine(min_confidence=0.4)

    # 1) Color button query
    blue_hits = grounder.resolve_targets("Click the blue button", state)
    assert blue_hits and blue_hits[0].element_id == "b1"

    # 2) Corner query
    corner_hits = grounder.resolve_targets("Open the menu in the top-right corner", state)
    assert corner_hits and corner_hits[0].element_id == "m1"

    # 3) Ordinal query
    third_hits = grounder.resolve_targets("Select the third result", state)
    assert third_hits and third_hits[0].element_id == "r3"

    # 4) Relational query
    rel_hits = grounder.resolve_targets("Click the text field below Username Heading", state)
    assert rel_hits and rel_hits[0].element_id == "e1"

    # 5) Disabled target fails pre-click check
    disabled_target = GroundedTarget("d1", "button", "Disabled", (10, 10, 50, 30), enabled=False, timestamp_monotonic=now)
    chk_disabled = grounder.verify_target_before_click(disabled_target, allow_recalculate=False)
    assert chk_disabled.ok is False
    assert "disabled" in chk_disabled.reason.lower()

    # 6) Obstruction check rejects hidden control
    bound_target = GroundedTarget("w1", "button", "Save", (200, 200, 280, 240), window_hwnd=1234, timestamp_monotonic=now)
    with patch("agent.computer_use.grounding_engine.WIN32_AVAILABLE", True), \
         patch("agent.computer_use.grounding_engine.win32gui") as mock_w32:
        mock_w32.IsWindow.return_value = True
        mock_w32.IsWindowVisible.return_value = True
        mock_w32.IsIconic.return_value = False
        mock_w32.GetWindowRect.return_value = (100, 100, 600, 600)
        with patch.object(grounder, "_is_point_unobstructed", return_value=(False, "Blocking Popup")):
            chk_blocked = grounder.verify_target_before_click(bound_target, allow_recalculate=False)
            assert chk_blocked.ok is False
            assert "obstructed" in chk_blocked.reason.lower()


def test_action_verifier_and_ui_detector_and_desktop_worker() -> None:
    verifier = ActionVerifier()
    pre = CapturedFrame(1, time.monotonic(), "", 800, 600, 0, 0, 0, None, 10, "Notepad", "notepad.exe", (0, 0), 1.0, "landscape", "mss", 0.0, 1.0, 0.0)
    post = CapturedFrame(2, time.monotonic(), "", 800, 600, 0, 0, 0, None, 20, "Other App", "other.exe", (0, 0), 1.0, "landscape", "mss", 0.05, 1.0, 0.0)
    target = GroundedTarget("e1", "edit", "Editor", (10, 10, 100, 100), window_hwnd=10)

    out_focus = verifier.verify_outcome(action_type="type_text", params={"text": "Hello"}, pre_frame=pre, post_frame=post, target=target)
    assert out_focus.verified is False
    assert out_focus.recovery_hint == "focus_lost"

    # Real UIElementDetector replaces old stub
    bgr = _make_synthetic_ui_bgr()
    pil_img = Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
    det = UIElementDetector(use_ocr=False)
    elems = det.detect_interactive_elements(pil_img)
    assert len(elems) >= 3
    found_blue = det.find_element_by_description(pil_img, "blue button")
    assert found_blue is not None

    # Real DesktopWorker respects ControlMode & returns real observed state
    coord = ComputerUseCoordinator()
    coord.configure(control_mode="observe")
    worker = DesktopWorker()
    try:
        with patch("agent.computer_use.manager.get_computer_use_coordinator", return_value=coord):
            probe = asyncio.run(
                worker.execute(
                    "m1",
                    PlanStep("s1", "Inspect screen", WorkerType.DESKTOP, "run_desktop", {}, ["status"]),
                    {},
                )
            )
            assert probe.success is True
            assert probe.output["status"] == "desktop_ready"

            blocked = asyncio.run(
                worker.execute(
                    "m1",
                    PlanStep("s2", "Click", WorkerType.DESKTOP, "click", {"x": 5, "y": 5}, ["status"]),
                    {},
                )
            )
            assert blocked.success is False
            assert blocked.output["status"] == "blocked"
    finally:
        coord.shutdown()


def test_batch2_perceive_ground_describe_endpoints() -> None:
    coord = ComputerUseCoordinator()
    app = FastAPI()
    app.include_router(computer_use_router)
    try:
        with patch("agent.computer_use.router.get_computer_use_coordinator", return_value=coord):
            client = TestClient(app)
            p_res = client.post("/api/computer/perceive", json={"include_uia": True, "include_ocr": False, "include_cv": True})
            assert p_res.status_code == 200
            p_data = p_res.json()
            assert p_data["width"] > 0
            assert "latencies_ms" in p_data

            d_res = client.post("/api/computer/describe", json={"prefer_vlm": False})
            assert d_res.status_code == 200
            d_data = d_res.json()
            assert d_data["ok"] is True
            assert d_data["source"] == "uia+ocr"
            assert len(d_data["description"]) > 10
    finally:
        coord.shutdown()
