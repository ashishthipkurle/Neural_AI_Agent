"""Unit and FastAPI integration tests for Indra Computer Use Batch 1 (Phases 1-3)."""

from __future__ import annotations

import json
import struct
import sys
import time
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from agent.computer_use.capture_worker import DesktopCaptureWorker, list_monitors, list_windows
from agent.computer_use.input_controller import (
    ComputerInputController,
    ControlModeViolation,
    UserTakeoverInterrupted,
    UserTakeoverMonitor,
)
from agent.computer_use.manager import ComputerUseCoordinator
from agent.computer_use.models import ActionState, ControlMode, CursorSpeedMode
from agent.computer_use.router import pack_binary_frame, router as computer_use_router


def test_monitors_and_privacy_capture_lifecycle() -> None:
    monitors = list_monitors()
    assert len(monitors) >= 1
    assert monitors[0].width > 0 and monitors[0].height > 0
    assert monitors[0].orientation in ("landscape", "portrait")

    worker = DesktopCaptureWorker(fps=10.0, monitor_index=0, preferred_backend="auto")
    with pytest.raises(PermissionError):
        worker.start(permission_granted=False)

    stats = worker.start(permission_granted=True)
    assert stats.running is True
    assert stats.permission_granted is True

    # Wait up to 2.5s for real Windows frame acquisition (DXcam or MSS)
    deadline = time.monotonic() + 2.5
    frame = None
    while time.monotonic() < deadline:
        frame = worker.get_latest_frame()
        if frame is not None and frame.jpeg_bytes:
            break
        time.sleep(0.05)

    try:
        assert frame is not None
        assert frame.width == monitors[0].width
        assert frame.height == monitors[0].height
        assert frame.jpeg_bytes is not None
        assert frame.jpeg_bytes[:2] == b"\xff\xd8"  # Valid JPEG header
        assert len(worker.get_recent_frames()) <= 3
    finally:
        stop_stats = worker.stop(clear_buffers=True)
        assert stop_stats.running is False
        assert stop_stats.permission_granted is False
        assert worker.get_latest_frame() is None
        assert worker.get_recent_frames() == []

    # Enumerate visible windows cleanly
    windows = list_windows()
    assert isinstance(windows, list)


def test_takeover_monitor_distinguishes_synthetic_vs_physical_input() -> None:
    events = []
    mon = UserTakeoverMonitor(double_escape_window_sec=0.5, move_threshold_px=35.0, on_takeover=events.append)
    mon.set_automation_active(True)

    # Movement within expected synthetic target does NOT trigger takeover
    mon.expect_synthetic_move(500, 500, ttl_sec=0.5)
    mon._handle_mouse_move(505, 503)
    assert mon.is_interrupted() is False

    # Physical pull far away from synthetic path DOES trip takeover immediately
    mon._handle_mouse_move(900, 900)
    assert mon.is_interrupted() is True
    assert mon.is_paused_for_user() is True
    assert mon.get_last_takeover() is not None
    assert mon.get_last_takeover().reason == "mouse_moved"

    mon.clear_interruption()
    assert mon.is_interrupted() is False


def test_double_escape_triggers_emergency_stop() -> None:
    from pynput import keyboard as pynput_keyboard

    mon = UserTakeoverMonitor(double_escape_window_sec=0.6)
    mon._handle_key_press(pynput_keyboard.Key.esc)
    assert mon.is_emergency_stopped() is False

    mon._handle_key_press(pynput_keyboard.Key.esc)
    assert mon.is_emergency_stopped() is True
    assert mon.is_interrupted() is True
    assert mon.get_last_takeover() is not None
    assert mon.get_last_takeover().reason == "double_escape"


def test_input_controller_mode_and_speed_guards() -> None:
    mon = UserTakeoverMonitor()
    ctrl = ComputerInputController(
        takeover_monitor=mon,
        control_mode=ControlMode.OBSERVE,
        speed_mode=CursorSpeedMode.NORMAL,
    )

    with pytest.raises(ControlModeViolation):
        ctrl.click(100, 100)

    ctrl.set_control_mode(ControlMode.AUTONOMOUS)
    ctrl.set_speed_mode(CursorSpeedMode.MAX_SAFE)
    assert ctrl.get_speed_profile().use_smooth_curve is False

    mon.trigger_manual_stop(reason="manual_stop", detail="test stop")
    with pytest.raises(UserTakeoverInterrupted):
        ctrl.type_text("should not run")


def test_coordinator_action_lifecycle_and_binary_ws_stream() -> None:
    coord = ComputerUseCoordinator()
    coord.configure(control_mode="observe", speed_mode="fast")

    # Observe mode blocks action dispatch
    blocked = coord.execute_action("click", {"x": 10, "y": 10}, approved=True)
    assert blocked["state"] == ActionState.BLOCKED.value

    # Assist mode without approval requests user input
    coord.configure(control_mode="assist")
    pending = coord.execute_action("click", {"x": 10, "y": 10}, approved=False)
    assert pending["state"] == ActionState.NEEDS_USER_INPUT.value

    # Binary packet framing sanity check
    pkt = pack_binary_frame({"frame_id": 7, "width": 1920, "height": 1080}, b"\xff\xd8\xff\xd9")
    hdr_len = struct.unpack(">I", pkt[:4])[0]
    hdr = json.loads(pkt[4 : 4 + hdr_len].decode("utf-8"))
    assert hdr["frame_id"] == 7
    assert pkt[4 + hdr_len :] == b"\xff\xd8\xff\xd9"

    # Wire FastAPI test app with isolated coordinator instance
    app = FastAPI()
    app.include_router(computer_use_router)

    try:
        with patch("agent.computer_use.router.get_computer_use_coordinator", return_value=coord):
            client = TestClient(app)
            assert client.get("/api/computer/monitors").status_code == 200
            start_res = client.post("/api/computer/start", json={"permission_granted": True, "fps": 10})
            assert start_res.status_code == 200
            assert start_res.json()["session_state"] == "observing"

            snap_res = client.get("/api/computer/screenshot")
            assert snap_res.status_code == 200
            snap_data = snap_res.json()
            assert snap_data["status"] == "success"
            assert snap_data["format"] == "jpeg"
            assert snap_data["meta"]["width"] > 0

            with client.websocket_connect("/api/computer/stream") as ws:
                first_msg = json.loads(ws.receive_text())
                assert first_msg["type"] == "computer_use_state"
                # Next binary frame from stream
                raw_bin = ws.receive_bytes()
                h_len = struct.unpack(">I", raw_bin[:4])[0]
                parsed_hdr = json.loads(raw_bin[4 : 4 + h_len].decode("utf-8"))
                assert parsed_hdr["width"] > 0
                assert raw_bin[4 + h_len : 4 + h_len + 2] == b"\xff\xd8"

            stop_res = client.post("/api/computer/stop")
            assert stop_res.status_code == 200
            assert stop_res.json()["session_state"] == "stopped"
    finally:
        coord.shutdown()
