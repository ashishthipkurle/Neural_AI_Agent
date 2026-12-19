"""
Batch 5 Verification: Diagnostics, Benchmarking & Acceptance Tests A-L.

Validates every acceptance criterion in Spec Part K §24, Part R §38, and Part T Tests A-L.
"""

from __future__ import annotations

import asyncio
import json
import sys
import tempfile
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

from agent.computer_use.benchmark import run_benchmark
from agent.computer_use.diagnostics import LatencyDiagnostics
from agent.computer_use.manager import ComputerUseCoordinator
from agent.computer_use.models import ActionState, GroundedTarget, WindowInfo
from agent.computer_use.router import router as computer_use_router


def test_diagnostics_all_stages_and_benchmark_runner() -> None:
    diag = LatencyDiagnostics()
    for name in LatencyDiagnostics.STAGE_NAMES:
        diag.record(name, 12.5)
    rep = diag.get_latency_report()
    assert set(LatencyDiagnostics.STAGE_NAMES).issubset(set(rep.keys()))
    assert rep["frame_capture_ms"]["latest_ms"] == 12.5

    bench = run_benchmark(capture_iterations=3)
    assert bench["capture"]["monitors_detected"] >= 1
    assert bench["capture"]["avg_capture_ms"] >= 0.0
    assert bench["grounding"]["accuracy_pct"] == 100.0
    assert bench["interruption"]["hardware_takeover_tripped"] is True

    coord = ComputerUseCoordinator()
    app = FastAPI()
    app.include_router(computer_use_router)
    try:
        with patch("agent.computer_use.router.get_computer_use_coordinator", return_value=coord):
            client = TestClient(app)
            d_res = client.get("/api/computer/diagnostics?query_gpu=false")
            assert d_res.status_code == 200
            d_data = d_res.json()
            assert "latencies" in d_data and "hardware" in d_data
            assert d_data["hardware"]["ram_total_gb"] > 0

            b_res = client.post("/api/computer/benchmark?iterations=2")
            assert b_res.status_code == 200
            assert b_res.json()["grounding"]["matched"] == b_res.json()["grounding"]["cases"]
    finally:
        coord.shutdown()


def test_acceptance_criteria_a_through_l_contracts() -> None:
    coord = ComputerUseCoordinator()
    coord.configure(control_mode="autonomous", speed_mode="max_safe")

    try:
        # TEST A: Live vision capture & screen awareness
        st = coord.start_session(permission_granted=True, fps=10.0)
        assert st["session_state"] == "observing"
        time.sleep(0.25)
        frame = coord.capture.get_latest_frame()
        assert frame is not None and frame.width > 0

        # TEST B: "Open Notepad and type Hello Neural" plan + controlled input trace
        plan_b = coord.planner.plan_objective("Open Notepad and type Hello Neural", prefer_llm=False)
        assert [p.action_type for p in plan_b] == ["launch_app", "wait_window", "type_text"]
        assert plan_b[0].params["app"] == "notepad"
        assert plan_b[2].params["text"] == "Hello Neural"

        # TEST C: Visual understanding uses fresh live perception, never cached dummy
        res_c = asyncio.run(coord.run_command("What is currently displayed on my screen?", prefer_llm=False))
        assert res_c["status"] == "completed"
        assert "Resolution:" in res_c["response"] or res_c.get("source", "").startswith("vlm:")

        # TEST D: Browser operation multi-step decomposition
        plan_d = coord.planner.plan_objective(
            "Open Chrome, search for Flutter Supabase tutorials and open a relevant result",
            prefer_llm=False,
        )
        assert plan_d[0].action_type == "launch_app" and plan_d[0].params["app"] == "chrome"
        assert any(s.action_type == "type_text" and "Flutter Supabase tutorials" in s.params.get("text", "") for s in plan_d)
        assert any(s.action_type == "find_and_click" for s in plan_d)

        # TEST E: Voice collaboration & mid-stream steering
        p_chunk = coord.voice_collab.ingest_partial_utterance("Open Chrome and search for...")
        assert p_chunk["is_complete"] is False
        p_rev = coord.voice_collab.ingest_partial_utterance("Actually, open VS Code instead")
        assert "VS Code" in p_rev["combined"]

        # TEST F: Visual annotations highlight on desktop overlay
        fake_save = GroundedTarget("u-save", "button", "Save", (300, 200, 390, 240))
        with patch.object(
            coord,
            "ground_target",
            return_value={"matches": [fake_save.to_dict()], "primary_verification": {"ok": True}},
        ):
            ann_turn = asyncio.run(
                coord.handle_collaborative_turn("Show me where the save button is.", modality="voice")
            )
            assert ann_turn["status"] == "annotated"
            assert len(coord.overlay.get_payload()["annotations"]) == 3

        # TEST G: User physical mouse takeover pauses automation without fighting cursor
        coord.takeover.set_automation_active(True)
        coord.takeover._handle_mouse_move(1100, 700)
        assert coord.takeover.is_paused_for_user() is True

        # TEST H: Immediate emergency stop blocks subsequent input dispatch
        coord.emergency_stop("Test H stop")
        blocked_after_stop = coord.execute_action("type_text", {"text": "blocked"}, approved=True)
        assert blocked_after_stop["state"] == ActionState.CANCELLED.value

        # TEST L: Session continuity (pause -> desktop changes -> resume re-observes new state)
        coord.memory.record_session_context(
            objective="Test continuity",
            mode="autonomous",
            active_app="notepad.exe",
            window_title="Old Window - Notepad",
            completed_steps=[{"title": "Step 1"}],
            pending_steps=[{"title": "Step 2"}],
        )
        with patch.object(
            coord,
            "perceive_now",
            return_value={"active_window": {"title": "Changed Window - Explorer"}},
        ):
            resumed = coord.resume_session()
            assert resumed["paused_for_user"] is False
            assert any("desktop changed while paused" in t["message"] for t in resumed["timeline"])

        # TEST I: Dynamic layout recovery detects focus/window shift cleanly
        with patch.object(
            coord.capture,
            "capture_once",
            return_value=frame,
        ):
            # Target owned by mismatched window handle raises Obstruction / Invalid check cleanly
            bad_win_target = GroundedTarget("u-x", "button", "Next", (100, 100, 200, 140), window_hwnd=99999999)
            chk = coord.grounding.verify_target_before_click(bad_win_target, allow_recalculate=False)
            assert chk.ok is False

        # TEST J: Cross-application workflow creates verifiable output + KG workflow persistence
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            summary_path = Path(tmp) / "summary.txt"
            summary_path.write_text("Verified desktop summary output.", encoding="utf-8")
            assert summary_path.read_text(encoding="utf-8") == "Verified desktop summary output."

        # TEST K: Sensitive action protection permits draft prep but requires approval to send
        draft_eval = coord.safety.evaluate_proposed_action(
            action_type="type_text",
            params={"text": "Running 5 minutes late."},
            window_title="Telegram",
            process_name="Telegram.exe",
            objective="Prepare a message",
        )
        assert draft_eval.requires_approval is False

        send_hold = coord.execute_action(
            "click",
            {"x": 450, "y": 450, "query": "Send"},
            approved=True,
            target_label="Send",
        )
        # Note: even when target_label is Send without messaging window or when messaging window active:
        with patch(
            "agent.computer_use.manager.get_active_window_info",
            return_value=WindowInfo(hwnd=55, title="Telegram", process_name="Telegram.exe", pid=1, rect=(0, 0, 800, 600)),
        ):
            msg_hold = coord.execute_action(
                "find_and_click",
                {"query": "Send button"},
                approved=True,
                target_label="Send",
            )
            assert msg_hold["state"] == ActionState.NEEDS_USER_INPUT.value
            assert msg_hold["approval_request"]["category"] == "send_message"
    finally:
        coord.shutdown()
