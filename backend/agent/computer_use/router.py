"""
FastAPI HTTP & Binary WebSocket Routes for Indra Computer Use (Phase 2 & 3).

Binary frame protocol on `/api/computer/stream`:
    Bytes 0..3   : big-endian uint32 header_len
    Bytes 4..4+L : UTF-8 JSON header (`CapturedFrame.header_dict()`)
    Bytes 4+L..  : raw JPEG image bytes (zero base64 overhead)

Text JSON frames on `/api/computer/stream` carry lightweight control/state events
(`{"type": "computer_use_state", ...}`).
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import struct
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel

from agent.computer_use.manager import get_computer_use_coordinator

logger = logging.getLogger("computer_use.router")

router = APIRouter(tags=["computer_use"])


class StartCaptureRequest(BaseModel):
    permission_granted: bool = True
    fps: Optional[float] = None


class ConfigRequest(BaseModel):
    control_mode: Optional[str] = None
    speed_mode: Optional[str] = None
    fps: Optional[float] = None
    monitor_index: Optional[int] = None
    target_hwnd: Optional[int] = None
    clear_target_hwnd: bool = False
    max_stream_width: Optional[int] = None
    jpeg_quality: Optional[int] = None


class ActionRequest(BaseModel):
    action_type: str
    params: Dict[str, Any] = {}
    approved: bool = True


class CommandRequest(BaseModel):
    command: str


class PerceiveRequest(BaseModel):
    include_uia: bool = True
    include_ocr: bool = True
    include_cv: bool = True
    describe_vlm: bool = False


class GroundRequest(BaseModel):
    query: str


class DescribeRequest(BaseModel):
    prompt: Optional[str] = None
    prefer_vlm: bool = True


class ApproveRequest(BaseModel):
    request_id: str
    approved: bool


class SteerRequest(BaseModel):
    instruction: str


class OverlaySettingsPatch(BaseModel):
    visible: Optional[bool] = None
    click_through: Optional[bool] = None
    show_status: Optional[bool] = None
    show_annotations: Optional[bool] = None
    text_color: Optional[str] = None
    bg_color: Optional[str] = None
    accent_color: Optional[str] = None
    opacity: Optional[float] = None
    font_size: Optional[int] = None
    position: Optional[str] = None
    animation_speed: Optional[str] = None
    annotation_duration_sec: Optional[float] = None
    cursor_indicator_size: Optional[int] = None


class AnnotateRequest(BaseModel):
    query: Optional[str] = None
    kind: str = "circle"
    x1: Optional[int] = None
    y1: Optional[int] = None
    x2: Optional[int] = None
    y2: Optional[int] = None
    radius: int = 28
    label: str = ""
    color: Optional[str] = None
    step_num: Optional[int] = None
    duration_sec: Optional[float] = None
    replace_existing: bool = True


class VoicePartialRequest(BaseModel):
    partial_text: str


class VoiceTurnRequest(BaseModel):
    text: str
    modality: str = "text"
    speak_reply: bool = False


class RecorderStartRequest(BaseModel):
    objective: str = ""


class RecorderStopRequest(BaseModel):
    name: str = ""
    description: str = ""
    save: bool = True


class CameraFrameRequest(BaseModel):
    image: Optional[str] = None
    active: bool = True


def pack_binary_frame(header: Dict[str, Any], jpeg_bytes: bytes) -> bytes:
    """Pack JSON metadata header + JPEG payload into a single binary WebSocket frame."""
    header_bytes = json.dumps(header, separators=(",", ":")).encode("utf-8")
    return struct.pack(">I", len(header_bytes)) + header_bytes + jpeg_bytes


@router.get("/api/computer/status")
async def get_computer_status() -> Dict[str, Any]:
    return get_computer_use_coordinator().get_status()


@router.get("/api/computer/monitors")
async def get_monitors() -> Dict[str, Any]:
    return {"monitors": get_computer_use_coordinator().get_monitors()}


@router.get("/api/computer/windows")
async def get_windows(include_minimized: bool = False) -> Dict[str, Any]:
    return {"windows": get_computer_use_coordinator().get_windows(include_minimized=include_minimized)}


@router.post("/api/computer/start")
async def start_computer_use(req: StartCaptureRequest) -> Dict[str, Any]:
    if not req.permission_granted:
        raise HTTPException(status_code=403, detail="Explicit screen permission must be granted.")
    try:
        return get_computer_use_coordinator().start_session(
            permission_granted=req.permission_granted,
            fps=req.fps,
        )
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc))


@router.post("/api/computer/stop")
async def stop_computer_use() -> Dict[str, Any]:
    return get_computer_use_coordinator().stop_session()


@router.post("/api/computer/pause")
async def pause_computer_use() -> Dict[str, Any]:
    return get_computer_use_coordinator().pause_session()


@router.post("/api/computer/resume")
async def resume_computer_use() -> Dict[str, Any]:
    return get_computer_use_coordinator().resume_session()


@router.post("/api/computer/emergency_stop")
async def emergency_stop_computer_use() -> Dict[str, Any]:
    return get_computer_use_coordinator().emergency_stop("Emergency stop triggered from UI/API")


@router.post("/api/computer/config")
async def configure_computer_use(req: ConfigRequest) -> Dict[str, Any]:
    try:
        return get_computer_use_coordinator().configure(
            control_mode=req.control_mode,
            speed_mode=req.speed_mode,
            fps=req.fps,
            monitor_index=req.monitor_index,
            target_hwnd=req.target_hwnd,
            clear_target_hwnd=req.clear_target_hwnd,
            max_stream_width=req.max_stream_width,
            jpeg_quality=req.jpeg_quality,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/api/computer/screenshot")
@router.get("/api/agents/computer_control/screenshot")
async def capture_single_screenshot() -> Dict[str, Any]:
    """Capture a fresh screenshot immediately (runs off event loop)."""
    coord = get_computer_use_coordinator()
    frame = await asyncio.to_thread(coord.capture.capture_once, True)
    if frame is None or not frame.jpeg_bytes:
        raise HTTPException(status_code=500, detail="Screen capture failed.")
    return {
        "status": "success",
        "screenshot": base64.b64encode(frame.jpeg_bytes).decode("ascii"),
        "format": "jpeg",
        "meta": frame.header_dict(),
    }


@router.post("/api/computer/action")
async def dispatch_computer_action(req: ActionRequest) -> Dict[str, Any]:
    """Dispatch a single verified mouse/keyboard/window action."""
    coord = get_computer_use_coordinator()
    return await asyncio.to_thread(coord.execute_action, req.action_type, req.params, approved=req.approved)


@router.post("/api/computer/perceive")
async def perceive_desktop(req: PerceiveRequest = PerceiveRequest()) -> Dict[str, Any]:
    """Run hybrid UIA + OCR + CV perception (plus optional lazy VLM) on the live screen."""
    coord = get_computer_use_coordinator()
    return await asyncio.to_thread(
        coord.perceive_now,
        req.include_uia,
        req.include_ocr,
        req.include_cv,
        req.describe_vlm,
    )


@router.post("/api/computer/ground")
async def ground_desktop_target(req: GroundRequest) -> Dict[str, Any]:
    """Resolve and verify an on-screen target matching a natural/spatial query."""
    coord = get_computer_use_coordinator()
    try:
        return await asyncio.to_thread(coord.ground_target, req.query)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/api/computer/describe")
async def describe_desktop_screen(req: DescribeRequest = DescribeRequest()) -> Dict[str, Any]:
    """Describe what is currently visible on the real desktop using fresh perception/VLM."""
    coord = get_computer_use_coordinator()
    return await asyncio.to_thread(coord.describe_screen, req.prompt, prefer_vlm=req.prefer_vlm)


@router.post("/api/computer/approve")
async def approve_sensitive_action(req: ApproveRequest) -> Dict[str, Any]:
    """Approve or reject a pending sensitive action (send message, payment, delete, install)."""
    coord = get_computer_use_coordinator()
    try:
        return await asyncio.to_thread(coord.approve_request, req.request_id, req.approved)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/api/computer/steer")
async def steer_computer_objective(req: SteerRequest) -> Dict[str, Any]:
    """Queue a mid-task user correction preserving completed steps."""
    coord = get_computer_use_coordinator()
    try:
        return coord.steer_objective(req.instruction)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/api/computer/memory")
async def get_computer_memory() -> Dict[str, Any]:
    """Return Computer Use STM task context, LTM workflows, and Knowledge Graph stats."""
    return get_computer_use_coordinator().memory.get_snapshot()


@router.get("/api/computer/diagnostics")
async def get_computer_diagnostics(query_gpu: bool = True) -> Dict[str, Any]:
    """Return full 9-stage pipeline latencies and host CPU/RAM/GPU metrics."""
    return await asyncio.to_thread(get_computer_use_coordinator().get_diagnostics, query_gpu=query_gpu)


@router.post("/api/computer/benchmark")
async def run_computer_benchmark(iterations: int = 5) -> Dict[str, Any]:
    """Run repeatable capture, perception, grounding, and interrupt benchmark."""
    from agent.computer_use.benchmark import run_benchmark

    return await asyncio.to_thread(run_benchmark, capture_iterations=max(2, min(20, iterations)))


@router.get("/api/computer/overlay")
async def get_computer_overlay() -> Dict[str, Any]:
    return get_computer_use_coordinator().overlay.get_payload()


@router.post("/api/computer/overlay/settings")
async def update_overlay_settings(req: OverlaySettingsPatch) -> Dict[str, Any]:
    patch = {k: v for k, v in req.model_dump().items() if v is not None}
    return get_computer_use_coordinator().overlay.update_settings(patch)


@router.post("/api/computer/overlay/annotate")
async def annotate_desktop_overlay(req: AnnotateRequest) -> Dict[str, Any]:
    coord = get_computer_use_coordinator()
    if req.query:
        return await asyncio.to_thread(
            coord.annotate_query_target,
            req.query,
            label=req.label or None,
            duration_sec=req.duration_sec or 7.0,
        )
    if req.x1 is None or req.y1 is None:
        raise HTTPException(status_code=400, detail="Either 'query' or 'x1'/'y1' coordinates are required.")
    ann = coord.overlay.add_annotation(
        kind=req.kind,
        x1=req.x1,
        y1=req.y1,
        x2=req.x2,
        y2=req.y2,
        radius=req.radius,
        label=req.label,
        color=req.color,
        step_num=req.step_num,
        duration_sec=req.duration_sec,
        replace_existing=req.replace_existing,
    )
    return {"ok": True, "annotation": ann.to_dict(), "overlay": coord.overlay.get_payload()}


@router.post("/api/computer/overlay/clear")
async def clear_desktop_overlay() -> Dict[str, Any]:
    return get_computer_use_coordinator().overlay.clear_annotations()


class EraseAnnotationRequest(BaseModel):
    id: Optional[str] = None
    tag: Optional[str] = None


@router.post("/api/computer/overlay/erase")
async def erase_desktop_overlay_annotation(req: EraseAnnotationRequest) -> Dict[str, Any]:
    target = req.tag or req.id
    return get_computer_use_coordinator().overlay.erase_annotation(target)


@router.post("/api/computer/voice/partial")
async def voice_partial_utterance(req: VoicePartialRequest) -> Dict[str, Any]:
    """Handle incremental live voice chunk (partial prep, revision, or instant interrupt)."""
    coord = get_computer_use_coordinator()
    res = coord.voice_collab.ingest_partial_utterance(req.partial_text)
    if res.get("status") == "interrupt":
        intr = await asyncio.to_thread(coord.handle_voice_interrupt, req.partial_text)
        res["interrupt_result"] = intr
    return res


@router.post("/api/computer/voice/turn")
async def voice_collaborative_turn(req: VoiceTurnRequest) -> Dict[str, Any]:
    """Process a unified spoken or typed collaborative turn seamlessly."""
    try:
        return await get_computer_use_coordinator().handle_collaborative_turn(
            req.text,
            modality=req.modality,
            speak_reply=req.speak_reply,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/api/computer/command")
async def run_computer_command(req: CommandRequest) -> Dict[str, Any]:
    """Execute a natural-language task under real Computer Use state telemetry."""
    coord = get_computer_use_coordinator()
    try:
        return await coord.run_command(req.command)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.websocket("/api/computer/stream")
async def computer_desktop_stream(websocket: WebSocket) -> None:
    """Real-time binary JPEG + telemetry frame stream for Desktop View."""
    await websocket.accept()
    coord = get_computer_use_coordinator()
    loop = asyncio.get_running_loop()
    sub_queue = coord.capture.subscribe(loop)

    try:
        # Push initial status immediately on connect
        await websocket.send_text(json.dumps({"type": "computer_use_state", **coord.get_status()}))

        # Push latest cached JPEG frame if capture is active (never blocks on static screen)
        latest = coord.capture.get_latest_encoded_frame()
        if latest is None and coord.capture.permission_granted:
            latest = await asyncio.to_thread(coord.capture.capture_once, True)
        if latest is not None and latest.jpeg_bytes:
            await websocket.send_bytes(pack_binary_frame(latest.header_dict(), latest.jpeg_bytes))

        async def _recv_loop() -> None:
            while True:
                raw = await websocket.receive_text()
                if raw == "ping":
                    await websocket.send_text(json.dumps({"type": "pong"}))
                    continue
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                mtype = msg.get("type")
                if mtype == "request_status":
                    await websocket.send_text(json.dumps({"type": "computer_use_state", **coord.get_status()}))
                elif mtype == "emergency_stop":
                    status = coord.emergency_stop("Emergency stop over stream socket")
                    await websocket.send_text(json.dumps({"type": "computer_use_state", **status}))

        recv_task = asyncio.create_task(_recv_loop())
        try:
            while True:
                if recv_task.done():
                    break
                try:
                    frame = await asyncio.wait_for(sub_queue.get(), timeout=1.0)
                    if frame is not None and frame.jpeg_bytes:
                        await websocket.send_bytes(pack_binary_frame(frame.header_dict(), frame.jpeg_bytes))
                except asyncio.TimeoutError:
                    # Send lightweight heartbeat status every 1s when screen is completely static or paused
                    await websocket.send_text(json.dumps({"type": "computer_use_state", **coord.get_status()}))
        finally:
            recv_task.cancel()
            try:
                await recv_task
            except BaseException:
                pass
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        logger.debug(f"Desktop stream websocket closed: {exc}")
    finally:
        coord.capture.unsubscribe(sub_queue)


@router.get("/api/computer/recorder/status")
async def get_recorder_status() -> Dict[str, Any]:
    """Return current manual demonstration recording status and captured steps."""
    return get_computer_use_coordinator().get_recorder_status()


@router.post("/api/computer/recorder/start")
async def start_demonstration_recorder(req: RecorderStartRequest) -> Dict[str, Any]:
    """Begin recording user mouse/keyboard demonstration to compile an automation."""
    return await asyncio.to_thread(
        get_computer_use_coordinator().start_recorder,
        objective=req.objective,
    )


@router.post("/api/computer/recorder/stop")
async def stop_demonstration_recorder(req: RecorderStopRequest) -> Dict[str, Any]:
    """Stop demonstration recording and optionally save compiled WorkflowStore automation."""
    return await asyncio.to_thread(
        get_computer_use_coordinator().stop_recorder,
        name=req.name,
        description=req.description,
        save=req.save,
    )


@router.get("/api/computer/camera/status")
async def get_live_camera_status() -> Dict[str, Any]:
    """Return live overlay camera state and latest frame freshness."""
    return get_computer_use_coordinator().get_live_camera_status()


@router.post("/api/computer/camera/frame")
async def post_live_camera_frame(req: CameraFrameRequest) -> Dict[str, Any]:
    """Update the live camera frame buffer used for Gemini-Live-Cam visual Q&A."""
    return get_computer_use_coordinator().update_live_camera_frame(
        req.image,
        active=req.active,
    )


class AppNoteAddRequest(BaseModel):
    app: str
    text: str


class FreefallRunRequest(BaseModel):
    task: str
    max_turns: int = 8
    prefer_llm: bool = True


@router.post("/api/computer/freefall")
async def run_freefall_task(req: FreefallRunRequest) -> Dict[str, Any]:
    """Execute a live Freefall Screen Share turn/task directly on the shared desktop."""
    coord = get_computer_use_coordinator()
    return await coord.freefall.run(
        req.task,
        max_turns=max(1, min(16, int(req.max_turns))),
        prefer_llm=bool(req.prefer_llm),
    )


@router.get("/api/computer/notes")
async def list_app_notes(app: Optional[str] = None) -> Dict[str, Any]:
    """List persistent per-app convenience notes (filtered optionally by app)."""
    coord = get_computer_use_coordinator()
    return {"notes": coord.app_notes.list_notes(app=app)}


@router.post("/api/computer/notes")
async def add_app_note(req: AppNoteAddRequest) -> Dict[str, Any]:
    """Save a persistent per-app instruction (scoped strictly to when that app is focused)."""
    coord = get_computer_use_coordinator()
    ok, msg = coord.app_notes.add_note(req.app, req.text)
    if not ok:
        raise HTTPException(status_code=400, detail=msg)
    return {"ok": True, "message": msg, "notes": coord.app_notes.list_notes()}


@router.delete("/api/computer/notes")
async def delete_app_note(
    app: str,
    index: Optional[int] = None,
    text: Optional[str] = None,
) -> Dict[str, Any]:
    """Remove a specific note or clear all notes for an application."""
    coord = get_computer_use_coordinator()
    ok, msg = coord.app_notes.remove_note(app, index=index, text=text)
    if not ok:
        raise HTTPException(status_code=404, detail=msg)
    return {"ok": True, "message": msg, "notes": coord.app_notes.list_notes()}
