"""
Batch 7 Verification: Overlay Persistence, No-Arrow Pointer Moves, Safe Corners,
Brave Profile Anti-Loop, Show-Me Demonstration Recorder & Gemini Live Cam.
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from agent.computer_use.input_controller import (
    ComputerInputController,
    UserTakeoverMonitor,
    _clamp_safe_point,
)
from agent.computer_use.manager import ComputerUseCoordinator, get_computer_use_coordinator
from agent.computer_use.models import ControlMode, GroundedTarget, WindowInfo
from agent.computer_use.perception_worker import PerceivedScreenState
from agent.computer_use.planner import ComputerUsePlanner
from agent.computer_use.recorder import DemonstrationRecorder
from agent.computer_use.router import router as computer_use_router
from agent.workflow.workflow_executors import ComputerUseStepExecutor, get_executor
from agent.workflow.workflow_store import WorkflowStore


def test_pointer_highlight_omits_arrow_while_query_annotation_keeps_arrow() -> None:
    coord = ComputerUseCoordinator()
    try:
        coord._highlight_pointer_action(640, 420, label="Account Avatar", bounds=(620, 400, 660, 440))
        anns = coord.overlay.get_payload()["annotations"]
        kinds = [a["kind"] for a in anns]
        assert "circle" in kinds
        assert "arrow" not in kinds
        assert "rect" not in kinds

        coord.overlay.highlight_target(bounds=(470, 240, 530, 280), label="Save", include_arrow=True)
        query_kinds = [a["kind"] for a in coord.overlay.get_payload()["annotations"]]
        assert "arrow" in query_kinds
        assert "circle" in query_kinds
    finally:
        coord.shutdown()


def test_clamp_safe_point_prevents_failsafe_corners() -> None:
    def _fake_metrics(idx: int) -> int:
        return {76: 0, 77: 0, 78: 1920, 79: 1080, 0: 1920, 1: 1080}.get(idx, 0)

    with patch("ctypes.windll.user32.GetSystemMetrics", side_effect=_fake_metrics):
        cx1, cy1 = _clamp_safe_point(0, 0)
        cx2, cy2 = _clamp_safe_point(1919, 0)
        cx3, cy3 = _clamp_safe_point(1919, 1079)
        cx4, cy4 = _clamp_safe_point(960, 540)

    assert cx1 >= 6 and cy1 >= 6
    assert cx2 <= 1919 - 6 and cy2 >= 6
    assert cx3 <= 1919 - 6 and cy3 <= 1079 - 6
    assert (cx4, cy4) == (960, 540)


def test_planner_handles_brave_profiles_popup_and_skips_repeated_coords() -> None:
    planner = ComputerUsePlanner()
    win = WindowInfo(hwnd=101, title="YouTube - Brave", process_name="brave.exe", pid=4242, rect=(0, 0, 1920, 1080))
    state = PerceivedScreenState(
        frame_id=10,
        timestamp_monotonic=1.0,
        timestamp_utc="2026-12-16T00:00:00Z",
        origin_x=0,
        origin_y=0,
        width=1920,
        height=1080,
        active_window=win,
        cursor_pos=(1860, 52),
        targets=[
            GroundedTarget(
                element_id="p1",
                element_type="text",
                label="Other Brave profiles",
                bounds=(1570, 245, 1740, 270),
                window_title="YouTube - Brave",
                detection_method="ocr",
                confidence=0.9,
            ),
            GroundedTarget(
                element_id="p2",
                element_type="menu_item",
                label="Google Chrome Ashish",
                bounds=(1570, 280, 1820, 305),
                window_title="YouTube - Brave",
                detection_method="ocr",
                confidence=0.9,
            ),
            GroundedTarget(
                element_id="p3",
                element_type="menu_item",
                label="Personal",
                bounds=(1570, 315, 1780, 340),
                window_title="YouTube - Brave",
                detection_method="ocr",
                confidence=0.9,
            ),
        ],
        ocr_text="Other Brave profiles\nGoogle Chrome Ashish\nPersonal",
    )

    step = planner._heuristic_next_step(
        objective="Change the account on YouTube",
        state=state,
        history=[{"action_type": "click", "target_label": "circle_icon", "x": 1860, "y": 52}],
    )
    assert step is not None
    assert step.status == "ask_user"
    assert "Google Chrome Ashish" in step.message

    # Anti-repeat click: if top-right (1860, 52) was already clicked, should not return it again
    no_popup_state = PerceivedScreenState(
        frame_id=11,
        timestamp_monotonic=2.0,
        timestamp_utc="2026-12-16T00:00:02Z",
        origin_x=0,
        origin_y=0,
        width=1920,
        height=1080,
        active_window=win,
        cursor_pos=(1860, 52),
        targets=[
            GroundedTarget(
                element_id="c_old",
                element_type="button",
                label="circle_icon",
                bounds=(1845, 38, 1875, 66),
                window_title="YouTube - Brave",
                detection_method="cv_contour",
                confidence=0.8,
            ),
            GroundedTarget(
                element_id="c_yt_avatar",
                element_type="button",
                label="orange_chip",
                bounds=(1835, 118, 1875, 152),
                window_title="YouTube - Brave",
                detection_method="cv_contour",
                confidence=0.85,
            ),
        ],
        ocr_text="YouTube Search",
    )
    next_step = planner._heuristic_next_step(
        objective="Change the account on YouTube",
        state=no_popup_state,
        history=[{"action_type": "click", "target_label": "circle_icon", "x": 1860, "y": 52}],
    )
    assert next_step is not None
    assert next_step.status == "act"
    assert (next_step.params.get("x"), next_step.params.get("y")) != (1860, 52)
    assert next_step.params.get("y", 0) >= 100


def test_demonstration_recorder_coalescing_redaction_and_workflow_execution(tmp_path: Path) -> None:
    store = WorkflowStore(db_path=str(tmp_path / "wf.db"))
    rec = DemonstrationRecorder()
    rec.start(objective="Search Flutter tutorials", start_hooks=False)

    # 1) Synthetic steps + key coalescing with backspace & self-window filtering
    rec.record_synthetic_step(
        "click",
        {"x": 620, "y": 140, "button": "left"},
        target_label="Search bar",
        window_title="YouTube - Brave",
        process_name="brave.exe",
    )

    # Ignore clicks when active window is Sutra Overlay itself
    with patch(
        "agent.computer_use.recorder.get_active_window_info",
        return_value=WindowInfo(hwnd=9, title="Sutra Overlay", process_name="electron.exe", pid=9001, rect=(600, 900, 1280, 1050)),
    ):
        rec._on_mouse_click(10, 10, SimpleNamespace(name="left"), True)
    assert len(rec.get_status()["steps"]) == 1

    # Simulate typing with backspace correction in Notepad
    with patch(
        "agent.computer_use.recorder.get_active_window_info",
        return_value=WindowInfo(hwnd=12, title="Untitled - Notepad", process_name="notepad.exe", pid=9002, rect=(100, 100, 900, 700)),
    ):
        for ch in ("h", "e", "l", "l", "x"):
            rec._on_key_press(SimpleNamespace(char=ch))
        rec._on_key_press(SimpleNamespace(name="backspace"))
        rec._on_key_press(SimpleNamespace(char="o"))
        rec._flush_typing_buffer()

    # Sensitive field text must be redacted cleanly
    rec.record_synthetic_step(
        "type_text",
        {"text": "SuperSecret99"},
        target_label="Password",
        window_title="Sign In Password",
        process_name="brave.exe",
    )
    rec.record_synthetic_step(
        "hotkey",
        {"keys": ["ctrl", "s"]},
        window_title="Untitled - Notepad",
        process_name="notepad.exe",
    )

    stop_res = rec.stop(name="My Recorded Auto", save=True, store=store)
    saved = stop_res["saved_workflow"]
    assert saved["saved"] is True
    assert saved["step_count"] == 4

    wf = store.get_workflow(saved["workflow_id"])
    assert wf is not None
    assert wf["edges"][0]["from"] == "trigger_1"
    assert wf["edges"][0]["to"] == "step_1"
    step_nodes = [n for n in wf["nodes"] if n.get("tool_id") == "computer_use_step"]
    assert len(step_nodes) == 4
    assert step_nodes[1]["config"]["params"]["text"] == "hello"
    assert step_nodes[2]["config"]["params"]["text"] == "[REDACTED_INPUT]"

    # Execute first recorded step through ComputerUseStepExecutor
    exec_obj = get_executor("computer_use_step")
    assert isinstance(exec_obj, ComputerUseStepExecutor)

    mock_coord = MagicMock()
    mock_coord.input.control_mode = ControlMode.ASSIST
    mock_coord.execute_action.return_value = {"state": "completed", "result": {"cursor": [620, 140]}}

    with patch("agent.computer_use.manager.get_computer_use_coordinator", return_value=mock_coord):
        out = asyncio.run(exec_obj.execute(step_nodes[0]["config"], {}))
    assert out["success"] is True
    mock_coord.execute_action.assert_any_call(
        "find_and_click",
        {"query": "Search bar", "button": "left", "clicks": 1},
        approved=True,
        target_label="Search bar",
    )


def test_recorder_and_live_camera_endpoints_plus_live_cam_process_input(tmp_path: Path) -> None:
    app = FastAPI()
    app.include_router(computer_use_router)
    coord = get_computer_use_coordinator()
    coord.stop_session()

    with TestClient(app) as client:
        # 1) Camera endpoint lifecycle
        res_cam = client.post(
            "/api/computer/camera/frame",
            json={"image": "data:image/jpeg;base64,ZmFrZWNhbQ==", "active": True},
        )
        assert res_cam.status_code == 200
        assert res_cam.json()["active"] is True
        assert res_cam.json()["has_frame"] is True
        assert coord.get_live_camera_frame(max_age_sec=8.0) == "ZmFrZWNhbQ=="

        st_cam = client.get("/api/computer/camera/status")
        assert st_cam.status_code == 200
        assert st_cam.json()["status"] == "live"

        # 2) Verify NeuralAgent.process_input attaches Live Camera frame automatically when asking about camera
        from agent.main import NeuralAgent

        fake_agent = NeuralAgent.__new__(NeuralAgent)
        fake_agent._initialized = True
        fake_agent._lock_controller = None
        fake_agent._voice_language = "en-GB"
        fake_agent._short_term_memory = None
        fake_agent._history_manager = None
        fake_agent._voice_manager = None
        fake_agent._voice_session = None
        fake_agent._llm_runtime = None
        fake_agent.fast_command_router = None
        fake_agent._active_process_tasks = set()
        fake_agent._active_process_futures = set()
        fake_agent._cancel_requested = False
        fake_agent._cancel_epoch = 0
        fake_agent.sync_broadcast = None
        fake_agent._state_machine = SimpleNamespace(
            to_listening=lambda *_: None,
            to_thinking=lambda *_: None,
            to_idle=lambda *_: None,
        )
        fake_agent._should_route_to_mission = lambda *_: False
        fake_agent._parse_call_command = lambda *_: None
        fake_agent._is_cybersecurity_query = lambda *_: False
        fake_agent._is_simple_question = lambda *_: True
        fake_agent.is_cancelled = lambda: False
        fake_agent.clear_cancel = lambda: None
        fake_agent.get_cancel_epoch = lambda: 0
        fake_agent._chat_with_llm = AsyncMock(return_value="I see you holding a blue notebook, sir.")

        reply = asyncio.run(fake_agent.process_input("What am I holding in front of me?", source="local", modality="voice"))
        assert "blue notebook" in reply
        fake_agent._chat_with_llm.assert_awaited_once()
        call_kwargs = fake_agent._chat_with_llm.call_args.kwargs
        assert call_kwargs["images"] == ["ZmFrZWNhbQ=="]

        # Deactivate camera cleanly
        res_cam_off = client.post("/api/computer/camera/frame", json={"image": None, "active": False})
        assert res_cam_off.status_code == 200
        assert res_cam_off.json()["active"] is False
        assert coord.get_live_camera_frame(max_age_sec=8.0) is None

        # 3) Recorder endpoints
        store = WorkflowStore(db_path=str(tmp_path / "router_wf.db"))
        with patch.object(coord.recorder, "_start_hooks"):
            r_start = client.post("/api/computer/recorder/start", json={"objective": "Open Notepad"})
            assert r_start.status_code == 200
            assert r_start.json()["recording"] is True

        coord.recorder.record_synthetic_step("hotkey", {"keys": ["win", "r"]}, window_title="Desktop")
        r_status = client.get("/api/computer/recorder/status")
        assert r_status.status_code == 200
        assert r_status.json()["step_count"] == 1

        with patch("agent.workflow.workflow_store.WorkflowStore", return_value=store):
            r_stop = client.post("/api/computer/recorder/stop", json={"name": "Win Run Auto", "save": True})
        assert r_stop.status_code == 200
        assert r_stop.json()["recording"] is False
        assert r_stop.json()["saved_workflow"]["saved"] is True


def test_voice_session_keeps_listening_after_open_youtube_in_live_session() -> None:
    from agent.voice.session import VoiceSession

    events: list[dict] = []
    vs = VoiceSession.__new__(VoiceSession)
    vs.events = SimpleNamespace(publish=lambda **kw: events.append(kw))
    vs.audio = SimpleNamespace(
        clear_buffer=lambda: None,
        get_rms=lambda: 0.0,
        start=lambda: True,
        stop=lambda: None,
        running=True,
    )
    vs.tts = SimpleNamespace(speak=lambda *a, **kw: None, stop=lambda: None)
    vs.language = "auto"
    vs.state = "IDLE"
    vs.running = True
    vs.is_muted = True
    vs._restore_mute_after_manual_wake = False
    vs._restore_mute_when_live_ends = False
    vs._live_voice_paused = False
    vs._awaiting_turn_complete = True
    vs._awaiting_turn_since = 0.0
    vs._in_followup_mode = False
    vs._turn_cancelled = False
    vs._speech_cancel = False
    vs._keep_acting = False
    vs._missed_retries = 0
    vs._max_missed_retries = 2
    vs._last_spoken_lang = "en-GB"
    vs._current_turn_id = "vt-test-1"
    vs._followup_reply_preview = ""
    vs._last_reply_preview = ""
    vs._pending_loop_mode = ""
    vs._pending_loop_prompt = ""
    vs._speech_queue = None
    vs._speech_queue_loop = None
    vs._speech_worker_task = None
    vs.on_cancel_callback = None
    vs._state_entered_time = 0.0

    # Simulate Share Screen active + user was previously muted before manual wake
    with (
        patch.object(VoiceSession, "_is_live_session_active", return_value=True),
        patch("agent.voice.session.play_listen_ready_chime"),
    ):
        vs.trigger_manual_wake()
        assert vs.is_muted is False
        assert vs._restore_mute_when_live_ends is True
        assert vs._restore_mute_after_manual_wake is False

        vs.state = "ACTING"
        vs._awaiting_turn_complete = True
        vs.notify_turn_complete("Open YouTube", "Opened https://www.youtube.com, sir.")

    assert vs.state == "LISTENING"
    assert vs._in_followup_mode is True
    assert vs.is_muted is False
    assert events[-1]["state"] == "LISTENING"
    assert "next command" in events[-1]["transcript"].lower()

    # Saying a done phrase ends continuous listening cleanly without crashing
    vs.notify_turn_complete("no thanks", "Very well, sir.")
    assert vs.state == "IDLE"
    assert vs._in_followup_mode is False


def test_youtube_accounts_drawer_filters_page_chips_and_matches_phonetic_choice() -> None:
    planner = ComputerUsePlanner()
    win = WindowInfo(hwnd=202, title="YouTube - Brave", process_name="brave.exe", pid=5151, rect=(0, 0, 1920, 1080))

    def _gt(eid: str, label: str, bounds: tuple[int, int, int, int], m: str = "ocr_winrt") -> GroundedTarget:
        return GroundedTarget(
            element_id=eid,
            element_type="ocr_text",
            label=label,
            bounds=bounds,
            window_title="YouTube - Brave",
            detection_method=m,
            confidence=0.9,
        )

    state = PerceivedScreenState(
        frame_id=20,
        timestamp_monotonic=2.0,
        timestamp_utc="2026-12-18T16:00:00Z",
        origin_x=0,
        origin_y=0,
        width=1920,
        height=1080,
        active_window=win,
        cursor_pos=(1650, 180),
        targets=[
            # Page background chips & video thumbnail noise outside the drawer / above Other accounts
            _gt("bg1", "Show settings", (1710, 145, 1810, 168)),
            _gt("bg2", "News", (1380, 178, 1435, 200)),
            _gt("bg3", "Himalayas", (1450, 178, 1525, 200)),
            _gt("bg4", "MAKING", (1380, 260, 1475, 288)),
            _gt("bg5", "sincuu", (1360, 355, 1435, 378)),
            # Drawer header + active account (above "Other accounts")
            _gt("h1", "← Accounts", (1540, 130, 1690, 158)),
            _gt("cur1", "Sweta Thipkurle", (1590, 240, 1760, 262)),
            _gt("cur2", "swetathipkurle491@gmail.com", (1545, 195, 1780, 215)),
            _gt("sec1", "Other accounts", (1545, 340, 1665, 362)),
            # True switchable accounts inside drawer
            _gt("e1", "ashishthipkurle2k19@gmail.com", (1545, 375, 1795, 398)),
            _gt("n1", "NUCLEarGAMING", (1595, 412, 1745, 434)),
            _gt("s1", "35 subscribers", (1595, 436, 1720, 456)),
            _gt("e2", "adityatibile45@gmail.com", (1545, 480, 1775, 502)),
            _gt("n2", "Aditya Tibile", (1595, 514, 1715, 536)),
            _gt("s2", "1 subscriber", (1595, 538, 1700, 558)),
            _gt("e3", "ashishthipkurle2k22@gmail.com", (1545, 582, 1795, 604)),
            _gt("n3", "Ashish Thipkurle", (1595, 616, 1745, 638)),
            _gt("s3", "No subscribers", (1595, 640, 1720, 660)),
            _gt("e4", "ashishthipkurle0@gmail.com", (1545, 684, 1775, 706)),
            _gt("n4", "Ashish Thipkurle", (1595, 718, 1745, 740)),
            _gt("s4", "No channel", (1595, 742, 1700, 762)),
            _gt("e5", "alkathipkurle@gmail.com", (1545, 786, 1755, 808)),
            _gt("n5", "alka thipkurle", (1595, 820, 1715, 842)),
            _gt("s5", "No subscribers", (1595, 844, 1720, 864)),
            _gt("f1", "Add account", (1565, 882, 1705, 906)),
            _gt("f2", "Sign out", (1565, 922, 1685, 945)),
        ],
        ocr_text="Other accounts NUCLEarGAMING Aditya Tibile Ashish Thipkurle alka thipkurle",
    )

    ask_dec = planner.decide_next_step(
        objective="change the account on youtube",
        state=state,
        prefer_llm=False,
    )
    assert ask_dec.status == "ask_user"
    for junk in ("Show settings", "News", "Himalayas", "sincuu", "MAKING", "Sweta Thipkurle"):
        assert junk not in ask_dec.message
    assert "NUCLEarGAMING" in ask_dec.message
    assert "Aditya Tibile" in ask_dec.message
    assert "alka thipkurle" in ask_dec.message

    # Whisper transcribed "Select the nuclear gaming" as "Select the new clear gaming."
    pick_dec = planner.decide_next_step(
        objective="change the account on youtube (User selected: Select the new clear gaming.)",
        state=state,
        prefer_llm=False,
    )
    assert pick_dec.status == "act"
    assert pick_dec.action_type == "click"
    assert pick_dec.target_id == "n1"
    assert "NUCLEarGAMING" in pick_dec.target_label
    assert pick_dec.params["x"] == 1670

    # Once account menu closes after clicking NUCLEarGAMING, finish cleanly instead of reopening avatar
    closed_state = PerceivedScreenState(
        frame_id=21,
        timestamp_monotonic=3.0,
        timestamp_utc="2026-12-18T16:00:01Z",
        origin_x=0,
        origin_y=0,
        width=1920,
        height=1080,
        active_window=win,
        cursor_pos=(1670, 423),
        targets=[_gt("av", "S", (1855, 115, 1890, 150))],
        ocr_text="YouTube Home",
    )
    done_dec = planner.decide_next_step(
        objective="change the account on youtube (User selected: Select the new clear gaming.)",
        state=closed_state,
        history=[{"action_type": "click", "target_id": "n1", "target_label": "NUCLEarGAMING", "x": 1670, "y": 423}],
        prefer_llm=False,
    )
    assert done_dec.status == "done"


def test_multitask_dual_browser_snap_and_chrome_search_execution() -> None:
    from agent.core.command_router import CommandRouter

    events: list[tuple[str, str, str, str, dict]] = []
    router = CommandRouter(
        progress_callback=lambda et, ag, tit, tid, metadata=None: events.append((et, ag, tit, tid, metadata or {})),
    )
    router.os_tools = SimpleNamespace(launch_app=AsyncMock(return_value="Launched chrome"))  # type: ignore[assignment]
    router.command_runner = SimpleNamespace(run=AsyncMock())  # type: ignore[assignment]

    cmd = "Search cars, minimize the browser to the left corner, then open chrome, minimize that to the right corner and search cars in chrome"
    units, tasks = router._build_execution_plan(cmd)
    assert len(units) == 5
    assert all(router._is_single_fast_command(u["norm"]) for u in units)
    assert router._parse_window_snap_command("minimize the browser to the left corner") == ("left", "browser")
    assert router._parse_window_snap_command("minimize that to the right corner") == ("right", "that")
    assert router._extract_browser_search_clause("search cars in chrome") == ("cars", "chrome")

    search_calls: list[tuple[str, str | None]] = []
    snap_calls: list[tuple[str, str | None, set[int]]] = []

    async def _fake_ctx_search(query: str, exec_ctx: dict) -> dict:
        search_calls.append((query, exec_ctx.get("is_browser")))
        return {"response": f"Searched for '{query}'", "action_taken": True}

    def _fake_snap_sync(pos: str, hint: str | None = None, exclude_hwnds: set | None = None):
        snap_calls.append((pos, hint, set(exclude_hwnds or set())))
        hwnd = 1001 if pos == "left" else 2002
        return True, hwnd, f"FakeWindow-{hwnd}"

    router._handle_contextual_search = _fake_ctx_search  # type: ignore[method-assign]
    router._snap_window_sync = _fake_snap_sync  # type: ignore[method-assign]
    router._ensure_compact_window = AsyncMock()  # type: ignore[method-assign]

    res = asyncio.run(router.execute(cmd))
    assert res["action_taken"] is True
    assert search_calls == [("cars", "browser"), ("cars", "chrome")]
    assert snap_calls[0][0] == "left"
    assert snap_calls[0][1] == "browser"
    assert snap_calls[1][0] == "right"
    assert snap_calls[1][1] == "chrome"
    assert 1001 in snap_calls[1][2]
    end_events = [m for et, _, _, _, m in events if et == "multitask_end"]
    assert end_events and end_events[-1]["outcome"] == "done"


def test_os_tools_resolves_default_chrome_profile_to_bypass_picker(tmp_path) -> None:
    import json as _json
    from agent.tools.os_tools import OSTools

    chrome_ud = tmp_path / "Google" / "Chrome" / "User Data"
    chrome_ud.mkdir(parents=True)
    (chrome_ud / "Local State").write_text(
        _json.dumps({"profile": {"last_used": "Profile 3", "info_cache": {"Profile 3": {"name": "Personal"}}}}),
        encoding="utf-8",
    )

    tools = OSTools()
    with patch.dict("os.environ", {"LOCALAPPDATA": str(tmp_path)}):
        assert tools._resolve_default_chrome_profile() == "Profile 3"
        spawned: list[tuple[str, list[str]]] = []
        tools._find_browser_path = lambda _exe: "C:\\chrome.exe"  # type: ignore[method-assign]
        tools._spawn_detached = lambda target, args=None: (spawned.append((target, list(args or []))) or (True, target))  # type: ignore[method-assign]
        out = asyncio.run(tools.launch_app("chrome"))
        assert out == "Launched chrome"
        assert spawned and "--profile-directory=Profile 3" in spawned[0][1]


def test_voice_session_does_not_get_stuck_on_processing_voice_on_empty_followup_stt() -> None:
    from agent.voice.session import VoiceSession

    published: list[dict] = []
    vs = VoiceSession.__new__(VoiceSession)
    vs.events = SimpleNamespace(publish=lambda **kw: published.append(kw))
    vs.audio = SimpleNamespace(
        clear_buffer=lambda: None,
        get_rms=lambda: 0.0,
        start=lambda: True,
        stop=lambda: None,
        running=True,
    )
    vs.tts = SimpleNamespace(speak=lambda *a, **kw: None, stop=lambda: None)
    vs.wake_word = SimpleNamespace(listen_for_wake_word=lambda *a, **kw: "")
    vs.language = "auto"
    vs.state = "LISTENING"
    vs.running = True
    vs.is_muted = False
    vs._restore_mute_after_manual_wake = False
    vs._restore_mute_when_live_ends = False
    vs._live_voice_paused = False
    vs._awaiting_turn_complete = False
    vs._awaiting_turn_since = 0.0
    vs._in_followup_mode = True
    vs._turn_cancelled = False
    vs._speech_cancel = False
    vs._keep_acting = False
    vs._missed_retries = 0
    vs._max_missed_retries = 2
    vs._last_spoken_lang = "en-GB"
    vs._current_turn_id = "vt-proc-1"
    vs._followup_reply_preview = "Choose an account"
    vs._last_reply_preview = ""
    vs._pending_loop_mode = ""
    vs._pending_loop_prompt = ""
    vs._pending_wake_command = ""
    vs._wake_interrupt = False
    vs.follow_up_window = 0.0
    vs.last_interaction_time = 0.0
    vs._speech_queue = None
    vs._speech_queue_loop = None
    vs._speech_worker_task = None
    vs.on_cancel_callback = None
    vs.on_command_callback = None
    vs._state_entered_time = 0.0

    calls = {"n": 0}

    def _fake_listen(*_a, on_processing_callback=None, **_kw) -> str:
        calls["n"] += 1
        if calls["n"] == 1:
            if on_processing_callback:
                on_processing_callback()  # Transitions to THINKING / "Processing voice..."
            return ""
        vs.running = False
        return ""

    vs.stt = SimpleNamespace(listen=_fake_listen)

    with patch.object(VoiceSession, "_is_live_session_active", return_value=True):
        vs._loop()

    states = [e["state"] for e in published]
    # Must see THINKING ("Processing voice...") immediately followed by LISTENING (NOT stuck in THINKING!)
    assert "THINKING" in states
    idx_think = states.index("THINKING")
    assert states[idx_think + 1] == "LISTENING"
    assert published[idx_think]["transcript"] == "Processing voice..."


def test_transcribe_partial_skips_when_model_lock_is_busy() -> None:
    import threading
    from agent.voice.stt import SpeechToText

    stt = SpeechToText.__new__(SpeechToText)
    stt.model = object()
    stt.language = "en"
    stt.task = "transcribe"
    stt._model_lock = threading.RLock()

    blocker_acquired = threading.Event()
    release_blocker = threading.Event()

    def _hold_lock() -> None:
        with stt._model_lock:
            blocker_acquired.set()
            release_blocker.wait(timeout=2.0)

    t = threading.Thread(target=_hold_lock, daemon=True)
    t.start()
    assert blocker_acquired.wait(timeout=1.0)
    try:
        # Another thread calling transcribe_partial must immediately return "" instead of stalling
        pcm = (b"\x10\x05" * 1600)
        assert stt.transcribe_partial(pcm) == ""
    finally:
        release_blocker.set()
        t.join(timeout=1.0)


def test_account_selection_finishes_even_when_stale_drawer_still_visible() -> None:
    planner = ComputerUsePlanner()
    win = WindowInfo(hwnd=303, title="YouTube - Brave", process_name="brave.exe", pid=6161, rect=(0, 0, 1920, 1080))
    state = PerceivedScreenState(
        frame_id=30,
        timestamp_monotonic=3.0,
        timestamp_utc="2026-12-19T06:00:00Z",
        origin_x=0,
        origin_y=0,
        width=1920,
        height=1080,
        active_window=win,
        cursor_pos=(1670, 423),
        targets=[
            GroundedTarget(element_id="sec", element_type="ocr_text", label="Other accounts", bounds=(1545, 340, 1665, 362)),
            GroundedTarget(element_id="a1", element_type="ocr_text", label="Aditya Tibile", bounds=(1595, 514, 1715, 536)),
            GroundedTarget(element_id="a2", element_type="ocr_text", label="Ashish Thipkurle", bounds=(1595, 616, 1745, 638)),
        ],
        ocr_text="Other accounts Aditya Tibile Ashish Thipkurle",
    )
    dec = planner.decide_next_step(
        objective="change the account on youtube to nuclear gaming",
        state=state,
        history=[{
            "action_type": "click",
            "target_id": "n1",
            "target_label": "NUCLEarGAMING",
            "expected_outcome": "Switched to NUCLEarGAMING",
        }],
        prefer_llm=False,
    )
    assert dec.status == "done"
    assert "NUCLEarGAMING" in dec.message


def test_search_bar_command_in_antigravity_and_command_vs_conversation() -> None:
    from agent.core.command_router import CommandRouter
    from agent.core.language_utils import classify_voice_utterance

    planner = ComputerUsePlanner()
    assert planner.is_gui_command("open the search bar") is True
    assert planner.is_gui_command("how do I open the search bar?") is False
    assert CommandRouter().can_handle("open the search bar") is False

    assert classify_voice_utterance("open the search bar") == "command"
    assert classify_voice_utterance("can you click the save button") == "command"
    assert classify_voice_utterance("how do I open the search bar?") == "conversation"
    assert classify_voice_utterance("can you explain what this error means?") == "conversation"
    assert classify_voice_utterance("hmm") == "noise"

    ide_win = WindowInfo(hwnd=404, title="main.py - Antigravity", process_name="antigravity.exe", pid=7070, rect=(0, 0, 1920, 1080))
    ide_state = PerceivedScreenState(
        frame_id=40,
        timestamp_monotonic=4.0,
        timestamp_utc="2026-12-19T06:01:00Z",
        origin_x=0,
        origin_y=0,
        width=1920,
        height=1080,
        active_window=ide_win,
        cursor_pos=(500, 500),
        targets=[],
        ocr_text="",
    )
    step1 = planner.decide_next_step(objective="open the search bar", state=ide_state, prefer_llm=False)
    assert step1.status == "act"
    assert step1.action_type == "hotkey"
    assert step1.params["keys"] == ["ctrl", "p"]

    step2 = planner.decide_next_step(
        objective="open the search bar",
        state=ide_state,
        history=[{"action_type": "hotkey", "target_label": "Antigravity Search bar"}],
        prefer_llm=False,
    )
    assert step2.status == "done"


def test_continuous_voice_mode_ignores_ambient_noise_without_retry_prompt() -> None:
    from agent.voice.session import VoiceSession

    published: list[dict] = []
    spoken: list[str] = []
    vs = VoiceSession.__new__(VoiceSession)
    vs.events = SimpleNamespace(publish=lambda **kw: published.append(kw))
    vs.audio = SimpleNamespace(clear_buffer=lambda: None, get_rms=lambda: 0.0, start=lambda: True, stop=lambda: None, running=True)
    vs.tts = SimpleNamespace(speak=lambda txt, **_kw: spoken.append(txt), stop=lambda: None)
    vs.wake_word = SimpleNamespace(listen_for_wake_word=lambda *a, **kw: "")
    vs.language = "auto"
    vs.state = "LISTENING"
    vs.running = True
    vs.is_muted = False
    vs._restore_mute_after_manual_wake = False
    vs._restore_mute_when_live_ends = False
    vs._live_voice_paused = False
    vs._continuous_listen = True
    vs._awaiting_turn_complete = False
    vs._awaiting_turn_since = 0.0
    vs._in_followup_mode = True
    vs._turn_cancelled = False
    vs._speech_cancel = False
    vs._keep_acting = False
    vs._missed_retries = 0
    vs._max_missed_retries = 2
    vs._last_spoken_lang = "en-GB"
    vs._current_turn_id = "vt-cont-1"
    vs._followup_reply_preview = ""
    vs._last_reply_preview = ""
    vs._pending_loop_mode = ""
    vs._pending_loop_prompt = ""
    vs._pending_wake_command = ""
    vs._wake_interrupt = False
    vs.follow_up_window = 0.0
    vs.last_interaction_time = 0.0
    vs._speech_queue = None
    vs._speech_queue_loop = None
    vs._speech_worker_task = None
    vs.on_cancel_callback = None
    vs.on_command_callback = None
    vs._state_entered_time = 0.0

    idx = {"n": 0}

    def _noisy_then_stop(*_a, **_kw) -> str:
        idx["n"] += 1
        if idx["n"] == 1:
            return "hmm"
        vs.running = False
        return ""

    vs.stt = SimpleNamespace(listen=_noisy_then_stop)
    vs._loop()

    assert spoken == []
    assert any(e["state"] == "LISTENING" for e in published)
    assert vs._missed_retries == 0




