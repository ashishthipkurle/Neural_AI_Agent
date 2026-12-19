"""
Batch 6 Verification: Polish & Hardening Tests.

Validates the four production upgrades without disrupting the active user desktop:
1. Persistent WinRT OCR sidecar (~20ms warm OCR on Windows without Tesseract installed)
   + clean subprocess shutdown.
2. Live Windows UIA extraction via isolated `comtypes.gen.__path__` on real Win32 windows
   (read-only, zero focus theft or synthetic desktop clicks).
3. Streaming partial STT (`on_partial_callback`) + `ComputerUseCoordinator.ingest_voice_partial`
   early preparation, mid-stream revision, and immediate barge-in interruption.
4. Coordinator `shutdown()` cleanup guarantees.
"""

from __future__ import annotations

import asyncio
import json
import os
import socket
import struct
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import cv2
import numpy as np
import pytest
import requests
import uvicorn
import websockets
from fastapi import FastAPI
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from agent.computer_use.capture_worker import list_windows
from agent.computer_use.manager import ComputerUseCoordinator
from agent.computer_use.perception_worker import HybridPerceptionEngine
from agent.computer_use.router import router as computer_use_router
from agent.voice.stt import SpeechToText


@pytest.mark.skipif(os.name != "nt", reason="WinRT OCR sidecar only runs on Windows")
def test_persistent_winrt_ocr_sidecar_and_cleanup() -> None:
    pe = HybridPerceptionEngine()
    # Force WinRT branch regardless of host Tesseract installation
    pe._ocr_available = False

    img = Image.new("RGB", (640, 180), "white")
    draw = ImageDraw.Draw(img)
    try:
        font = ImageFont.truetype("arial.ttf", 30)
    except Exception:
        font = ImageFont.load_default()
    draw.text((30, 28), "Save As   Cancel", fill="black", font=font)
    draw.text((30, 96), "Indra Neural Engine", fill="black", font=font)
    bgr = cv2.cvtColor(np.array(img), cv2.COLOR_RGB2BGR)

    try:
        t1, txt1, ms1 = pe.extract_ocr_targets(bgr, origin_x=100, origin_y=200, allow_winrt_fallback=True)
        assert len(t1) >= 1, f"Expected WinRT OCR lines on clear synthetic panel, got none (disabled={pe._winrt_disabled_reason})"
        joined = txt1.lower()
        assert "save" in joined or "cancel" in joined or "indra" in joined
        # Verify coordinate offset translation
        assert all(tgt.bounds[0] >= 100 and tgt.bounds[1] >= 200 for tgt in t1)
        assert all(tgt.detection_method == "ocr_winrt" for tgt in t1)

        # Second call uses warm persistent PowerShell worker
        t2, txt2, ms2 = pe.extract_ocr_targets(bgr, origin_x=0, origin_y=0, allow_winrt_fallback=True)
        assert len(t2) >= 1
        assert ms2 < 1000.0

        # Region-of-interest cropping reads strictly the bottom banner in global coords
        t_roi, txt_roi, ms_roi = pe.extract_ocr_targets(
            bgr,
            origin_x=10,
            origin_y=20,
            roi=(10, 100, 650, 190),
            allow_winrt_fallback=True,
        )
        assert len(t_roi) >= 1
        assert "indra" in txt_roi.lower() or "neural" in txt_roi.lower()
        assert "save" not in txt_roi.lower()
        assert all(tgt.bounds[1] >= 100 for tgt in t_roi)
        assert ms_roi < 1000.0
    finally:
        pe.close()

    # Worker subprocess must be cleanly shut down and temp frames unlinked
    if pe._winrt_worker is not None:
        assert pe._winrt_worker._proc is None
        assert all(not p.exists() for p in pe._winrt_worker._img_paths)


@pytest.mark.skipif(os.name != "nt", reason="Windows UIA test requires Windows")
def test_real_windows_uia_read_only_extraction() -> None:
    """Verify comtypes.gen isolation extracts real Windows 11 UIA controls safely."""
    import tkinter as tk
    from tkinter import ttk
    import win32gui

    root = tk.Tk()
    root.title("IndraUIAPolishProbe")
    root.geometry("320x160+40+40")
    try:
        root.attributes("-alpha", 0.01)
    except Exception:
        pass
    ttk.Button(root, text="Save Probe").pack()
    ttk.Entry(root).pack()
    root.update_idletasks()
    root.update()

    hwnd = int(root.winfo_id())
    top_hwnd = win32gui.GetParent(hwnd) or hwnd

    pe = HybridPerceptionEngine()
    try:
        wins = list_windows(include_minimized=True)
        assert any(w.hwnd == top_hwnd for w in wins)
        targets, elapsed_ms = pe.extract_uia_targets(top_hwnd, window_title="IndraUIAPolishProbe", max_items=40)
        assert elapsed_ms > 0.0
        assert len(targets) >= 3
        assert all(t.detection_method == "uia" for t in targets)
    finally:
        pe.close()
        root.destroy()


class _FakeVoicedAudioStream:
    """Feeds deterministic voiced 30ms int16 PCM blocks so STT capture runs without a mic."""

    def __init__(self) -> None:
        self._chunk = (np.full(480, 3200, dtype=np.int16)).tobytes()  # 30ms @ 16kHz
        self._calls = 0

    def start(self) -> bool:
        return True

    def clear_buffer(self) -> None:
        pass

    def get_audio_block(self, timeout: float = 0.08):
        self._calls += 1
        time.sleep(0.015)
        if self._calls > 260:
            return None
        return self._chunk


def test_streaming_partial_stt_and_immediate_barge_in() -> None:
    coord = ComputerUseCoordinator()
    coord.configure(control_mode="assist", speed_mode="normal")
    coord.start_session(permission_granted=True, fps=5.0)

    events = []
    coord._broadcast_event = lambda payload: events.append(payload)  # type: ignore[method-assign]

    stt = SpeechToText.__new__(SpeechToText)
    stt.model_size = "tiny"
    stt.loaded_model_size = "tiny"
    stt.language = "en"
    stt.task = "transcribe"
    stt.model = object()
    stt.vad = SimpleNamespace(is_speech=lambda _frame, _sr: True)
    stt._model_lock = __import__("threading").Lock()
    stt.last_detected_language = "en"

    # First partial prepares early action; second partial trips immediate emergency barge-in
    emitted_partials = ["Open Chrome and search for", "Indra stop"]
    idx = {"i": 0}

    def _fake_partial(_pcm: bytes) -> str:
        val = emitted_partials[min(idx["i"], len(emitted_partials) - 1)]
        idx["i"] += 1
        return val

    stt.transcribe_partial = _fake_partial  # type: ignore[method-assign]

    heard_partials = []
    barge_flag = {"stopped": False}

    def _on_partial(text: str):
        heard_partials.append(text)
        res = coord.ingest_voice_partial(text)
        if res.get("barge_in"):
            barge_flag["stopped"] = True
            return "BARGE_IN"
        return True

    try:
        # Must terminate well before 22s timeout due to immediate BARGE_IN
        t0 = time.perf_counter()
        final_cmd = stt.listen(
            _FakeVoicedAudioStream(),
            timeout=10,
            silence_limit=1.0,
            on_partial_callback=_on_partial,
            partial_interval_sec=0.35,
        )
        elapsed = time.perf_counter() - t0
        assert elapsed < 4.5
        assert final_cmd == ""
        assert heard_partials == ["Open Chrome and search for", "Indra stop"]
        assert barge_flag["stopped"] is True
        assert coord._session_state == "emergency_stopped"
        assert coord.takeover.is_emergency_stopped() is True
        assert any(ev.get("type") == "computer_use_voice_partial" for ev in events)
        assert coord._prepared_early_action == {"action_type": "launch_app", "params": {"app": "chrome"}}

        # Also test mid-stream revision while task is running
        coord.resume_session()
        with coord._lock:
            coord._task_status = "running"
            coord._current_objective = "Open Chrome and search for tutorials"
        rev = coord.ingest_voice_partial("Actually, open VS Code instead")
        assert rev["status"] == "revised"
        assert rev["combined"].lower() == "open vs code"
        assert coord._prepared_early_action is None
        assert "open VS Code" in coord._current_objective
    finally:
        coord.shutdown()


def test_live_loopback_uvicorn_http_and_binary_ws_stream() -> None:
    """Verify real TCP HTTP routes + binary WebSocket JPEG streaming via uvicorn and websockets 15+."""
    coord = ComputerUseCoordinator()
    app = FastAPI()
    app.include_router(computer_use_router)

    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()

    with patch("agent.computer_use.router.get_computer_use_coordinator", return_value=coord):
        config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
        server = uvicorn.Server(config)
        thread = threading.Thread(target=server.run, daemon=True, name="test-cu-uvicorn")
        thread.start()
        try:
            deadline = time.perf_counter() + 8.0
            while not server.started and time.perf_counter() < deadline:
                time.sleep(0.05)
            assert server.started is True

            base_http = f"http://127.0.0.1:{port}"
            r_start = requests.post(
                f"{base_http}/api/computer/start",
                json={"permission_granted": True, "fps": 10.0},
                timeout=5,
            )
            assert r_start.status_code == 200
            assert r_start.json()["session_state"] == "observing"

            async def _probe_ws() -> tuple[dict, dict, bytes]:
                ws_url = f"ws://127.0.0.1:{port}/api/computer/stream"
                init_state = {}
                frame_meta = {}
                jpeg_bytes = b""
                async with websockets.connect(ws_url, open_timeout=5, max_size=8_000_000) as ws:
                    for _ in range(8):
                        msg = await asyncio.wait_for(ws.recv(), timeout=4.0)
                        if isinstance(msg, str):
                            parsed = json.loads(msg)
                            if parsed.get("type") == "computer_use_state":
                                init_state = parsed
                        elif isinstance(msg, (bytes, bytearray)) and len(msg) > 10:
                            hdr_len = struct.unpack(">I", bytes(msg[:4]))[0]
                            frame_meta = json.loads(bytes(msg[4 : 4 + hdr_len]).decode("utf-8"))
                            jpeg_bytes = bytes(msg[4 + hdr_len :])
                            break
                return init_state, frame_meta, jpeg_bytes

            init_state, frame_meta, jpeg_bytes = asyncio.run(_probe_ws())
            assert init_state.get("session_state") == "observing"
            assert frame_meta.get("width", 0) > 0 and frame_meta.get("height", 0) > 0
            assert jpeg_bytes[:3] == b"\xff\xd8\xff"

            r_desc = requests.post(
                f"{base_http}/api/computer/describe",
                json={"prefer_vlm": False},
                timeout=25,
            )
            assert r_desc.status_code == 200
            assert r_desc.json().get("ok") is True

            r_stop = requests.post(f"{base_http}/api/computer/stop", timeout=5)
            assert r_stop.status_code == 200
            assert r_stop.json()["session_state"] == "stopped"
        finally:
            server.should_exit = True
            thread.join(timeout=4.0)
            coord.shutdown()


def test_planner_is_gui_command_routing_guard() -> None:
    from agent.computer_use.planner import ComputerUsePlanner

    planner = ComputerUsePlanner()
    assert planner.is_gui_command("Open Notepad and type Hello Neural") is True
    assert planner.is_gui_command("Open Chrome, search for Flutter Supabase tutorials") is True
    assert planner.is_gui_command("Click the blue Save button") is True
    assert planner.is_gui_command("Select the third result") is True
    assert planner.is_gui_command("Change the account on YouTube") is True
    assert planner.is_gui_command("Switch my profile in Chrome") is True
    assert planner.is_gui_command("Select another account") is True

    # Non-desktop queries must NOT be hijacked from coding / chat / mission routes
    assert planner.is_gui_command("Who is the president of India?") is False
    assert planner.is_gui_command("Write a Python web scraper for stock prices") is False
    assert planner.is_gui_command('Go to google.com, search for "AI regulation India 2026"') is False
    assert planner.is_gui_command("Take a screenshot and tell me what error is on screen") is False
    assert planner.is_gui_command("Search news -> summarize -> save to notes.txt") is False
    assert planner.is_gui_command("Research best electric cars in India") is False


def test_change_youtube_account_closed_loop_simulation() -> None:
    """
    Verify closed-loop Observe -> Move Visible Cursor/Overlay -> Click -> Re-Observe
    handles progressive dropdown UI flows (YouTube profile -> Switch account -> alternate account)
    without hardcoded screen coordinates.
    """
    from agent.computer_use.models import CapturedFrame, GroundedTarget, WindowInfo
    from agent.computer_use.perception_worker import PerceivedScreenState

    coord = ComputerUseCoordinator()
    try:
        win = WindowInfo(
            hwnd=12345,
            title="YouTube - Google Chrome",
            process_name="chrome.exe",
            pid=999,
            rect=(0, 0, 1920, 1080),
            class_name="Chrome_WidgetWin_1",
            is_active=True,
            is_minimized=False,
            is_modal=False,
            is_responding=True,
        )

        # Stage 0: initial YouTube page (top-right profile avatar)
        # Stage 1: profile dropdown opened ("Switch account" appears)
        # Stage 2: account switcher opened ("Work @workchannel" appears)
        # Stage 3: switched cleanly
        stage = {"idx": 0}
        cursor_moves = []
        overlay_highlights = []

        def _make_state(s_idx: int) -> PerceivedScreenState:
            if s_idx == 0:
                targets = [
                    GroundedTarget(
                        element_id="uia-search",
                        element_type="edit",
                        label="Search",
                        bounds=(620, 110, 1180, 152),
                        region="top_bar",
                    ),
                    GroundedTarget(
                        element_id="uia-avatar",
                        element_type="button",
                        label="Account menu",
                        bounds=(1848, 112, 1892, 156),
                        region="top_bar",
                    ),
                ]
            elif s_idx == 1:
                targets = [
                    GroundedTarget(
                        element_id="uia-channel",
                        element_type="menuitem",
                        label="Your channel",
                        bounds=(1620, 210, 1880, 248),
                        region="top_bar",
                    ),
                    GroundedTarget(
                        element_id="uia-switch",
                        element_type="menuitem",
                        label="Switch account",
                        bounds=(1620, 285, 1880, 325),
                        region="top_bar",
                    ),
                ]
            elif s_idx == 2:
                targets = [
                    GroundedTarget(
                        element_id="uia-acct-2",
                        element_type="menuitem",
                        label="Work @workchannel",
                        bounds=(1620, 340, 1880, 392),
                        region="side_panel",
                    ),
                ]
            else:
                targets = [
                    GroundedTarget(
                        element_id="uia-home",
                        element_type="button",
                        label="YouTube Home",
                        bounds=(80, 112, 180, 152),
                        region="top_bar",
                    ),
                ]

            return PerceivedScreenState(
                frame_id=s_idx + 1,
                timestamp_monotonic=time.monotonic(),
                timestamp_utc="2026-12-15T18:00:00Z",
                origin_x=0,
                origin_y=0,
                width=1920,
                height=1080,
                active_window=win,
                cursor_pos=(960, 540),
                targets=targets,
                ocr_text=" ".join(t.label for t in targets),
            )

        def _fake_capture(*_args, **_kwargs):
            return CapturedFrame(
                frame_id=stage["idx"] + 1,
                timestamp_monotonic=time.monotonic(),
                timestamp_utc="2026-12-15T18:00:00Z",
                width=1920,
                height=1080,
                origin_x=0,
                origin_y=0,
                monitor_index=1,
                target_hwnd=None,
                active_hwnd=12345,
                active_window_title=win.title,
                active_process=win.process_name,
                cursor_pos=(960, 540),
                scale_factor=1.0,
                orientation="landscape",
                backend_name="mock",
                change_ratio=0.1,
                capture_latency_ms=1.0,
                encode_latency_ms=1.0,
            )

        def _fake_click(x=None, y=None, button="left", clicks=1, allow_in_assist=True):
            cursor_moves.append((x, y, button, clicks))
            stage["idx"] = min(3, stage["idx"] + 1)
            return (x, y)

        orig_highlight = coord.overlay.highlight_target

        def _spy_highlight(*, bounds, label="", **kwargs):
            overlay_highlights.append((label, tuple(bounds)))
            return orig_highlight(bounds=bounds, label=label, **kwargs)

        with patch.object(coord.capture, "capture_once", side_effect=_fake_capture), patch.object(
            coord, "_fresh_frame", side_effect=lambda *_a, **_k: _fake_capture()
        ), patch.object(
            coord.perception, "analyze_frame", side_effect=lambda *a, **kw: _make_state(stage["idx"])
        ), patch.object(
            coord.input, "click", side_effect=_fake_click
        ), patch.object(
            coord.overlay, "highlight_target", side_effect=_spy_highlight
        ):
            res = asyncio.run(coord.run_command("Change the account on YouTube", prefer_llm=False))

        assert res["status"] == "completed", res
        assert len(cursor_moves) == 3
        # Step 1 clicked avatar around (1870, 134), Step 2 clicked Switch account around (1750, 305), Step 3 clicked Work account
        assert cursor_moves[0][:2] == (1870, 134)
        assert cursor_moves[1][:2] == (1750, 305)
        assert cursor_moves[2][:2] == (1750, 366)
        assert len(overlay_highlights) >= 3
        assert any("Switch account" in lbl for lbl, _ in overlay_highlights)
        assert coord._task_status == "completed"
    finally:
        coord.shutdown()


def test_change_account_ambiguous_asks_user_and_resumes() -> None:
    """When multiple alternate accounts are visible without specifying which, ask user and preserve context."""
    from agent.computer_use.models import GroundedTarget
    from agent.computer_use.perception_worker import PerceivedScreenState

    coord = ComputerUseCoordinator()
    try:
        state = PerceivedScreenState(
            frame_id=2,
            timestamp_monotonic=time.monotonic(),
            timestamp_utc="2026-12-15T18:00:00Z",
            origin_x=0,
            origin_y=0,
            width=1920,
            height=1080,
            active_window=None,
            cursor_pos=(1750, 305),
            targets=[
                GroundedTarget(element_id="a1", element_type="menuitem", label="Personal @personal", bounds=(1620, 340, 1880, 380), region="side_panel"),
                GroundedTarget(element_id="a2", element_type="menuitem", label="Studio @studio", bounds=(1620, 390, 1880, 430), region="side_panel"),
            ],
            ocr_text="Personal @personal Studio @studio",
        )
        decision = coord.planner.decide_next_step(
            objective="Switch account on YouTube",
            state=state,
            history=[{"action_type": "click", "target_id": "sw1", "target_label": "Switch account"}],
            prefer_llm=False,
        )
        assert decision.status == "ask_user"
        assert "Personal" in decision.message and "Studio" in decision.message
    finally:
        coord.shutdown()


def test_vayu_wake_word_detection_and_voice_interrupt() -> None:
    from agent.computer_use.voice_collab import VoiceInterruptKind, classify_voice_interrupt
    from agent.voice.wake_word import WakeWordEngine

    eng = WakeWordEngine.__new__(WakeWordEngine)
    eng.wake_words = ["hey vayu", "hi vayu", "vayu", "hey indra", "indra"]

    assert eng.fuzzy_match("Hey Vayu") is True
    assert eng.fuzzy_match("Vayu change the account on YouTube") is True
    assert eng.extract_command_after_wake("Hey Vayu, change the account on YouTube") == "change the account on YouTube"
    assert classify_voice_interrupt("Vayu stop") == VoiceInterruptKind.STOP
    assert classify_voice_interrupt("Hey Vayu pause please") == VoiceInterruptKind.PAUSE


def test_command_router_and_main_process_input_route_youtube_account_change() -> None:
    """
    Ensure 'change the account on youtube' is NOT hijacked by CommandRouter ('Couldn't parse:')
    and instead enters ComputerUseCoordinator.handle_collaborative_turn via NeuralAgent.process_input.
    """
    from agent.core.command_router import CommandRouter
    from agent.main import NeuralAgent

    cr = CommandRouter()
    assert cr.can_handle("change the account on youtube") is False
    assert cr.can_handle("switch account on youtube") is False
    assert cr.can_handle("open youtube") is True
    assert cr.can_handle("play lofi beats on youtube") is True

    fake_coord = ComputerUseCoordinator()
    seen_turns = []

    async def _fake_turn(utterance: str, *, modality: str = "text", speak_reply: bool = False):
        seen_turns.append((utterance, modality, speak_reply))
        return {"status": "completed", "response": "Switched YouTube account."}

    agent = NeuralAgent.__new__(NeuralAgent)
    agent._initialized = True
    agent._lock_controller = None
    agent._voice_language = "auto"
    agent._voice_session = None
    agent._voice_manager = None
    agent._active_process_tasks = set()
    agent._short_term_memory = None
    agent._history_manager = None
    agent._state_machine = SimpleNamespace(
        to_listening=lambda *_a: None,
        to_thinking=lambda *_a: None,
        to_idle=lambda *_a: None,
    )
    agent._cancel_epoch = 0
    agent._cancel_requested = False
    agent.sync_broadcast = None
    agent.fast_command_router = cr
    agent.clear_cancel = lambda: None
    agent.is_cancelled = lambda: False
    agent._should_route_to_mission = lambda _t: False
    agent._parse_call_command = lambda _t: None

    try:
        with patch("agent.computer_use.manager.get_computer_use_coordinator", return_value=fake_coord), patch.object(
            fake_coord, "handle_collaborative_turn", side_effect=_fake_turn
        ):
            out = asyncio.run(agent.process_input("change the account on youtube", source="local", modality="voice"))
        assert out == "Switched YouTube account."
        assert seen_turns == [("change the account on youtube", "voice", False)]
    finally:
        fake_coord.shutdown()


def test_overlay_initial_resolution_not_0x0_and_indra_branding() -> None:
    """Verify overlay banner shows Indra branding cleanly and never renders '0x0' on session start."""
    coord = ComputerUseCoordinator()
    try:
        st = coord.start_session(permission_granted=True, fps=5.0)
        ov = st["overlay"]
        assert ov["status_label"] == "Indra is observing"
        assert ov.get("status_detail") != "0x0"
    finally:
        coord.shutdown()


def test_self_overlay_echo_ignored_and_top_right_avatar_detected_via_cv() -> None:
    """
    Regression test for clicking YouTube Shorts / own Voice HUD OCR echo instead of
    the top-right colored profile avatar circle on a dark browser header.
    """
    from agent.computer_use.models import GroundedTarget
    from agent.computer_use.perception_worker import PerceivedScreenState
    from agent.computer_use.planner import ComputerUsePlanner

    pe = HybridPerceptionEngine()
    try:
        canvas = np.zeros((1080, 1920, 3), dtype=np.uint8)
        canvas[:] = (15, 15, 15)  # Dark YouTube theme
        # Draw bottom video/shorts cards (large high-contrast blocks that shouldn't crowd header icon)
        for idx in range(5):
            x0 = 240 + idx * 320
            cv2.rectangle(canvas, (x0, 680), (x0 + 280, 1020), (190, 190, 190), -1)
        # Draw orange circular profile avatar in top-right web header (~1868, 134)
        cv2.circle(canvas, (1868, 134), 17, (30, 110, 235), -1)  # BGR orange

        cv_targets, _ = pe.extract_cv_ui_boxes(canvas)
        avatar_hits = [
            t for t in cv_targets
            if t.center[0] >= 1820 and 90 <= t.center[1] <= 180
        ]
        assert len(avatar_hits) >= 1, f"Expected top-right header avatar detection, got {[t.center for t in cv_targets]}"

        # Simulate dangerous OCR captures from Indra's own bottom HUD & bottom Shorts text
        poisoned_ocr = [
            GroundedTarget(
                element_id="ocr-self",
                element_type="ocr_text",
                label="Change the account.",
                bounds=(670, 845, 960, 895),
                detection_method="ocr_winrt",
                region="main_content",
            ),
            GroundedTarget(
                element_id="ocr-banner",
                element_type="ocr_text",
                label="Indra is interacting Moving cursor to Change the account.",
                bounds=(1500, 1025, 1910, 1070),
                detection_method="ocr_winrt",
                region="main_content",
            ),
            GroundedTarget(
                element_id="ocr-short",
                element_type="ocr_text",
                label="Shorts account tip",
                bounds=(680, 790, 840, 830),
                detection_method="ocr_winrt",
                region="main_content",
            ),
        ]
        state = PerceivedScreenState(
            frame_id=1,
            timestamp_monotonic=time.monotonic(),
            timestamp_utc="2026-12-16T00:20:00Z",
            origin_x=0,
            origin_y=0,
            width=1920,
            height=1080,
            active_window=None,
            cursor_pos=(960, 540),
            targets=poisoned_ocr + cv_targets,
            ocr_text="Change the account.",
        )

        planner = ComputerUsePlanner()
        decision = planner.decide_next_step(
            objective="Change the account.",
            state=state,
            history=[],
            prefer_llm=False,
        )
        assert decision.status == "act"
        assert decision.params["x"] >= 1820
        assert 90 <= decision.params["y"] <= 180
    finally:
        pe.close()
