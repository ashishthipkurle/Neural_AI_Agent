"""Unit and FastAPI integration tests for Indra Computer Use Batch 4 (Phases 10-12)."""

from __future__ import annotations

import asyncio
import sys
import time
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from agent.computer_use.manager import ComputerUseCoordinator
from agent.computer_use.models import GroundedTarget
from agent.computer_use.overlay_engine import OverlayEngine
from agent.computer_use.router import router as computer_use_router
from agent.computer_use.voice_collab import (
    VoiceCollabController,
    VoiceInterruptKind,
    classify_voice_interrupt,
)


def test_overlay_engine_shapes_settings_and_ttl_expiry() -> None:
    ov = OverlayEngine()
    payload0 = ov.set_status("observing", "Screen active")
    assert payload0["status_label"] == "Indra is observing"

    ov.update_settings({
        "visible": True,
        "click_through": False,
        "opacity": 0.82,
        "font_size": 15,
        "position": "top_left",
        "animation_speed": "fast",
    })
    assert ov.get_payload()["click_through"] is False
    assert ov.get_payload()["settings"]["position"] == "top_left"

    items = ov.highlight_target(bounds=(120, 220, 260, 270), label="Save Button", step_num=1, duration_sec=2.0)
    assert len(items) == 3  # rect + circle + arrow
    kinds = {a["kind"] for a in ov.get_payload()["annotations"]}
    assert {"rect", "circle", "arrow"}.issubset(kinds)

    # Short TTL annotation auto-expires on payload inspection
    ov.add_annotation(kind="text", x1=50, y1=50, label="Short callout", duration_sec=0.5, replace_existing=True)
    assert len(ov.get_payload()["annotations"]) == 1
    ov._annotations[0].expires_mono = time.monotonic() - 0.1
    assert len(ov.get_payload()["annotations"]) == 0

    ov.clear_annotations()
    assert ov.get_payload()["annotations"] == []


def test_voice_interrupt_classifier_and_streaming_partial_utterances() -> None:
    assert classify_voice_interrupt("stop") == VoiceInterruptKind.STOP
    assert classify_voice_interrupt("Indra, pause please!") == VoiceInterruptKind.PAUSE
    assert classify_voice_interrupt("wait a sec") == VoiceInterruptKind.WAIT
    assert classify_voice_interrupt("continue") == VoiceInterruptKind.CONTINUE
    assert classify_voice_interrupt("take control") == VoiceInterruptKind.TAKE_CONTROL
    assert classify_voice_interrupt("cancel that task") == VoiceInterruptKind.CANCEL
    assert classify_voice_interrupt("undo") == VoiceInterruptKind.UNDO
    assert classify_voice_interrupt("go back") == VoiceInterruptKind.GO_BACK
    assert classify_voice_interrupt("explain this") == VoiceInterruptKind.EXPLAIN_THIS
    assert classify_voice_interrupt("Open Notepad and type hello") == VoiceInterruptKind.NONE

    vc = VoiceCollabController()
    p1 = vc.ingest_partial_utterance("Open Chrome and search for...")
    assert p1["status"] == "partial"
    assert p1["is_complete"] is False
    assert p1["safe_early_action"]["action_type"] == "launch_app"
    assert p1["safe_early_action"]["params"]["app"] == "chrome"

    p2 = vc.ingest_partial_utterance("the latest Flutter tutorials")
    assert p2["is_complete"] is True
    assert p2["combined"] == "Open Chrome and search for the latest Flutter tutorials"

    rev = vc.ingest_partial_utterance("Actually, open VS Code instead")
    assert rev["status"] == "revised"
    assert "VS Code" in rev["combined"]


def test_coordinator_voice_collaboration_and_overlay_highlight_endpoints() -> None:
    coord = ComputerUseCoordinator()
    app = FastAPI()
    app.include_router(computer_use_router)

    try:
        with patch("agent.computer_use.router.get_computer_use_coordinator", return_value=coord):
            client = TestClient(app)

            # Overlay settings API
            st = client.post(
                "/api/computer/overlay/settings",
                json={"click_through": False, "opacity": 0.85, "position": "top_right"},
            )
            assert st.status_code == 200
            assert st.json()["click_through"] is False
            assert st.json()["settings"]["position"] == "top_right"

            # Direct coordinate annotation API
            ann = client.post(
                "/api/computer/overlay/annotate",
                json={"kind": "circle", "x1": 400, "y1": 300, "radius": 32, "label": "Click here"},
            )
            assert ann.status_code == 200
            assert ann.json()["ok"] is True
            assert len(ann.json()["overlay"]["annotations"]) == 1

            # Visual "Show me where save button is" grounding + annotation highlight (Test F)
            fake_target = GroundedTarget("u-save", "button", "Save", (640, 480, 740, 520))
            with patch.object(
                coord,
                "ground_target",
                return_value={"matches": [fake_target.to_dict()], "primary_verification": {"ok": True}},
            ):
                turn_res = client.post(
                    "/api/computer/voice/turn",
                    json={"text": "Show me where the save button is", "modality": "voice"},
                )
                assert turn_res.status_code == 200
                data = turn_res.json()
                assert data["status"] == "annotated"
                assert "Save" in data["response"]
                assert len(coord.overlay.get_payload()["annotations"]) == 3

            # Immediate voice pause -> resume -> stop bypasses LLM cleanly
            p_res = client.post("/api/computer/voice/turn", json={"text": "wait", "modality": "voice"})
            assert p_res.status_code == 200
            assert p_res.json()["interrupt"] == "wait"
            assert coord.takeover.is_paused_for_user() is True

            c_res = client.post("/api/computer/voice/turn", json={"text": "continue", "modality": "voice"})
            assert c_res.status_code == 200
            assert c_res.json()["interrupt"] == "continue"
            assert coord.takeover.is_interrupted() is False

            # Partial utterance interrupt detection
            partial_stop = client.post("/api/computer/voice/partial", json={"partial_text": "stop"})
            assert partial_stop.status_code == 200
            assert partial_stop.json()["status"] == "interrupt"
            assert coord.takeover.is_emergency_stopped() is True
    finally:
        coord.shutdown()
