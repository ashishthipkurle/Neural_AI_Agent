import React, { useCallback, useEffect, useRef, useState } from "react";
import { backendUrl, backendWsUrl } from "../../lib/backendUrl";
import { safeGet, safeSet } from "../../lib/safeStorage";
import { workflowApi } from "../Workflow/workflowApi";
import type { SavedWorkflow } from "../Workflow/types";
import {
    Activity,
    AlertOctagon,
    AlertTriangle,
    Camera,
    CheckCircle2,
    Clock,
    Cpu,
    Crosshair,
    Eye,
    Gauge,
    Hand,
    Keyboard,
    Layers,
    Maximize2,
    Mic,
    MicOff,
    Minimize2,
    Monitor,
    Mouse,
    MousePointer,
    Pause,
    Play,
    RefreshCw,
    RotateCcw,
    Send,
    Shield,
    ShieldAlert,
    Sparkles,
    Square,
    X,
    XCircle,
} from "lucide-react";

type ControlMode = "observe" | "assist" | "autonomous";
type CursorSpeedMode = "slow" | "normal" | "fast" | "max_safe";

interface MonitorInfo {
    index: number;
    name: string;
    left: number;
    top: number;
    width: number;
    height: number;
    scale_factor: number;
    is_primary: boolean;
    orientation: string;
}

interface WindowInfo {
    hwnd: number;
    title: string;
    process_name: string;
    pid: number;
    rect: [number, number, number, number];
    width: number;
    height: number;
    is_active: boolean;
    is_minimized: boolean;
    is_modal: boolean;
    is_responding: boolean;
}

interface CaptureStats {
    running: boolean;
    permission_granted: boolean;
    backend: string;
    target_fps: number;
    actual_fps: number;
    frames_captured: number;
    frames_encoded: number;
    dropped_frames: number;
    capture_latency_ms: number;
    encode_latency_ms: number;
    last_change_ratio: number;
    monitor_index: number;
    target_hwnd: number | null;
    resolution: [number, number];
    scale_factor: number;
    orientation: string;
    active_window: string;
    cursor_pos: [number, number];
    last_error?: string | null;
}

interface TakeoverEvent {
    reason: string;
    detail: string;
    timestamp_utc: string;
    cursor_pos?: [number, number] | null;
    latency_ms: number;
}

interface TimelineEntry {
    id: string;
    kind: string;
    message: string;
    timestamp_utc: string;
    metadata?: Record<string, unknown>;
}

interface ActionRecord {
    id: string;
    action_type: string;
    params: Record<string, unknown>;
    state: string;
    started_at: string;
    latency_ms: number;
    result?: Record<string, unknown> | null;
    error?: string | null;
    observed_window?: string;
}

interface GroundedTargetItem {
    element_id: string;
    element_type: string;
    label: string;
    bounds: [number, number, number, number];
    center: [number, number];
    detection_method: string;
    confidence: number;
    enabled: boolean;
}

interface SemanticTransitionItem {
    kind: string;
    summary: string;
    timestamp_utc: string;
    frame_id: number;
}

interface PendingApprovalItem {
    request_id: string;
    category: string;
    action_type: string;
    summary: string;
    reason: string;
    target_label?: string;
    window_title?: string;
    created_at: string;
    status: string;
}

interface PlannedStepItem {
    step_id: string;
    title: string;
    action_type: string;
    status: string;
    error?: string | null;
}

interface ComputerUseStatus {
    session_state: string;
    control_mode: ControlMode;
    speed_mode: CursorSpeedMode;
    paused_for_user: boolean;
    emergency_stopped: boolean;
    current_objective: string;
    task_plan?: {
        status: string;
        completed_steps: PlannedStepItem[];
        current_step: PlannedStepItem | null;
        pending_steps: PlannedStepItem[];
    };
    pending_approvals?: PendingApprovalItem[];
    capture: CaptureStats;
    active_window: WindowInfo | null;
    last_takeover: TakeoverEvent | null;
    timeline: TimelineEntry[];
    actions: ActionRecord[];
    perception?: {
        history_count: number;
        last_vlm_latency_ms: number;
        latest?: {
            total_targets: number;
            targets: GroundedTargetItem[];
            latencies_ms: { uia: number; ocr: number; cv: number; total: number };
        } | null;
        recent_transitions?: SemanticTransitionItem[];
    };
    memory_stats?: {
        entities: number;
        relations: number;
    };
    overlay?: {
        status: string;
        status_label: string;
        visible: boolean;
        click_through: boolean;
        settings: {
            visible: boolean;
            click_through: boolean;
            show_status: boolean;
            show_annotations: boolean;
            text_color: string;
            bg_color: string;
            accent_color: string;
            opacity: number;
            font_size: number;
            position: string;
            animation_speed: string;
            annotation_duration_sec: number;
            cursor_indicator_size: number;
        };
        annotations: Array<{ id: string; kind: string; label: string }>;
    };
    diagnostics?: {
        latencies: Record<string, { latest_ms: number; avg_ms: number; p95_ms: number; samples: number }>;
        hardware: {
            os: string;
            cpu_percent: number;
            process_rss_mb: number;
            ram_used_gb: number;
            ram_total_gb: number;
            ram_percent: number;
            cuda_devices: number;
            gpu_adapters: string;
        };
    };
    recorder?: {
        recording: boolean;
        objective: string;
        step_count: number;
        steps: Array<{
            step_id: string;
            seq: number;
            action_type: string;
            label: string;
            target_label?: string;
            window_title?: string;
        }>;
        last_saved_workflow?: {
            workflow_id?: string;
            name?: string;
            step_count?: number;
        } | null;
    };
}

interface FrameHeader {
    frame_id: number;
    width: number;
    height: number;
    stream_width: number;
    stream_height: number;
    origin_x: number;
    origin_y: number;
    monitor_index: number;
    target_hwnd: number | null;
    active_window_title: string;
    active_process: string;
    cursor_pos: [number, number];
    scale_factor: number;
    orientation: string;
    backend: string;
    change_ratio: number;
    capture_latency_ms: number;
    encode_latency_ms: number;
}

interface ChatMessage {
    id: string;
    role: "user" | "agent" | "system";
    content: string;
}

interface ComputerControlViewProps {
    onClose: () => void;
    isSidebarCollapsed?: boolean;
}

const SPEED_OPTIONS: Array<{ id: CursorSpeedMode; label: string }> = [
    { id: "slow", label: "Slow" },
    { id: "normal", label: "Normal" },
    { id: "fast", label: "Fast" },
    { id: "max_safe", label: "Max Safe" },
];

const MODE_OPTIONS: Array<{ id: ControlMode; label: string; desc: string }> = [
    { id: "observe", label: "Observe / Guide", desc: "Read-only screen observation & Freefall Guide ink/answers" },
    { id: "assist", label: "Assist", desc: "Manual confirmation required for actions" },
    { id: "autonomous", label: "Autonomous", desc: "Real-time execution (safety gated)" },
];

function formatTime(iso: string): string {
    try {
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return "";
        return d.toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
    } catch {
        return "";
    }
}

export default function ComputerControlView({ onClose, isSidebarCollapsed = false }: ComputerControlViewProps) {
    const [status, setStatus] = useState<ComputerUseStatus | null>(null);
    const [monitors, setMonitors] = useState<MonitorInfo[]>([]);
    const [windows, setWindows] = useState<WindowInfo[]>([]);
    const [wsState, setWsState] = useState<"connecting" | "connected" | "disconnected">("connecting");
    const [frameHeader, setFrameHeader] = useState<FrameHeader | null>(null);
    const [hasFrame, setHasFrame] = useState(false);
    const [isFullscreenPreview, setIsFullscreenPreview] = useState(false);
    const [rightTab, setRightTab] = useState<"timeline" | "actions" | "automations" | "perception" | "overlay" | "diagnostics">("timeline");
    const [savedAutomations, setSavedAutomations] = useState<SavedWorkflow[]>([]);
    const [appNotes, setAppNotes] = useState<Record<string, string[]>>({});
    const [noteAppInput, setNoteAppInput] = useState("");
    const [noteTextInput, setNoteTextInput] = useState("");
    const [isSavingNote, setIsSavingNote] = useState(false);
    const [autoNameInput, setAutoNameInput] = useState("");
    const [isTogglingRecord, setIsTogglingRecord] = useState(false);
    const [runningWorkflowId, setRunningWorkflowId] = useState<string | null>(null);
    const [benchmarkResult, setBenchmarkResult] = useState<Record<string, unknown> | null>(null);
    const [isBenchmarking, setIsBenchmarking] = useState(false);
    const [showBoxes, setShowBoxes] = useState(true);
    const [perceivedTargets, setPerceivedTargets] = useState<GroundedTargetItem[]>([]);
    const [groundedMatches, setGroundedMatches] = useState<GroundedTargetItem[]>([]);
    const [groundQuery, setGroundQuery] = useState("");
    const [groundVerifyMsg, setGroundVerifyMsg] = useState<string | null>(null);
    const [isSendingCommand, setIsSendingCommand] = useState(false);
    const [isCapturingOnce, setIsCapturingOnce] = useState(false);
    const [isPerceiving, setIsPerceiving] = useState(false);
    const [commandInput, setCommandInput] = useState("");
    const [steerInput, setSteerInput] = useState("");
    const [actionError, setActionError] = useState<string | null>(null);
    const [voiceState, setVoiceState] = useState<string>("IDLE");
    const [voiceMuted, setVoiceMuted] = useState<boolean>(true);
    const [voiceAvailable, setVoiceAvailable] = useState<boolean>(true);
    const [voicePartial, setVoicePartial] = useState<string>("");
    const [chatMessages, setChatMessages] = useState<ChatMessage[]>(() => {
        try {
            const saved = safeGet("neural_computer_control_chat");
            if (saved) {
                const parsed = JSON.parse(saved);
                if (Array.isArray(parsed)) return parsed;
            }
        } catch {}
        return [];
    });

    const canvasRef = useRef<HTMLCanvasElement>(null);
    const wsRef = useRef<WebSocket | null>(null);
    const reconnectTimerRef = useRef<number | null>(null);
    const unmountedRef = useRef(false);
    const latestFrameHeaderRef = useRef<FrameHeader | null>(null);
    const lastCanvasSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });
    const chatScrollRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        try {
            if (chatMessages.length > 0) {
                safeSet("neural_computer_control_chat", JSON.stringify(chatMessages.slice(-25)));
            }
        } catch {}
    }, [chatMessages]);

    useEffect(() => {
        if (chatScrollRef.current) {
            chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
        }
    }, [chatMessages]);

    useEffect(() => {
        const isWorking = isSendingCommand || status?.session_state === "acting";
        window.dispatchEvent(new CustomEvent("agent:status", { detail: { agentId: "computer_control", isWorking } }));
    }, [isSendingCommand, status?.session_state]);

    const perceivedTargetsRef = useRef<GroundedTargetItem[]>([]);
    const groundedMatchesRef = useRef<GroundedTargetItem[]>([]);
    const showBoxesRef = useRef(true);

    useEffect(() => {
        perceivedTargetsRef.current = perceivedTargets;
    }, [perceivedTargets]);

    useEffect(() => {
        groundedMatchesRef.current = groundedMatches;
    }, [groundedMatches]);

    useEffect(() => {
        showBoxesRef.current = showBoxes;
    }, [showBoxes]);

    const drawBitmapToCanvas = useCallback((bmp: ImageBitmap, header: FrameHeader) => {
        const canvas = canvasRef.current;
        if (!canvas) {
            bmp.close();
            return;
        }
        const w = bmp.width;
        const h = bmp.height;
        if (lastCanvasSizeRef.current.w !== w || lastCanvasSizeRef.current.h !== h) {
            canvas.width = w;
            canvas.height = h;
            lastCanvasSizeRef.current = { w, h };
        }
        const ctx = canvas.getContext("2d");
        if (ctx) {
            ctx.drawImage(bmp, 0, 0, w, h);

            const sx = header.width > 0 ? w / header.width : 1;
            const sy = header.height > 0 ? h / header.height : 1;

            // Optional live perceived UIA / OCR / CV bounding boxes overlay
            if (showBoxesRef.current) {
                for (const t of perceivedTargetsRef.current.slice(0, 35)) {
                    const [x1, y1, x2, y2] = t.bounds;
                    const rx = (x1 - header.origin_x) * sx;
                    const ry = (y1 - header.origin_y) * sy;
                    const rw = Math.max(2, (x2 - x1) * sx);
                    const rh = Math.max(2, (y2 - y1) * sy);
                    ctx.save();
                    ctx.strokeStyle = t.detection_method === "uia" ? "rgba(6, 182, 212, 0.72)" : "rgba(245, 158, 11, 0.55)";
                    ctx.lineWidth = 1.25;
                    ctx.strokeRect(rx, ry, rw, rh);
                    ctx.restore();
                }
            }

            // Always highlight grounded matches from explicit query
            for (let i = 0; i < groundedMatchesRef.current.length; i++) {
                const t = groundedMatchesRef.current[i];
                const [x1, y1, x2, y2] = t.bounds;
                const rx = (x1 - header.origin_x) * sx;
                const ry = (y1 - header.origin_y) * sy;
                const rw = Math.max(4, (x2 - x1) * sx);
                const rh = Math.max(4, (y2 - y1) * sy);
                ctx.save();
                ctx.strokeStyle = i === 0 ? "#10b981" : "#3b82f6";
                ctx.lineWidth = i === 0 ? 2.5 : 1.5;
                ctx.strokeRect(rx, ry, rw, rh);
                ctx.fillStyle = i === 0 ? "rgba(16, 185, 129, 0.9)" : "rgba(59, 130, 246, 0.85)";
                const lbl = `${t.label.slice(0, 22)} (${Math.round(t.confidence * 100)}%)`;
                ctx.font = "11px monospace";
                const tw = Math.min(200, ctx.measureText(lbl).width + 8);
                ctx.fillRect(rx, Math.max(0, ry - 16), tw, 16);
                ctx.fillStyle = "#ffffff";
                ctx.fillText(lbl, rx + 4, Math.max(12, ry - 4));
                ctx.restore();
            }

            // Draw real-time cursor crosshair inside desktop preview
            if (header.width > 0 && header.height > 0 && header.cursor_pos) {
                const relX = (header.cursor_pos[0] - header.origin_x) * sx;
                const relY = (header.cursor_pos[1] - header.origin_y) * sy;
                if (relX >= 0 && relX <= w && relY >= 0 && relY <= h) {
                    ctx.save();
                    ctx.beginPath();
                    ctx.arc(relX, relY, 10, 0, Math.PI * 2);
                    ctx.strokeStyle = "#f97316";
                    ctx.lineWidth = 2;
                    ctx.stroke();
                    ctx.beginPath();
                    ctx.arc(relX, relY, 3, 0, Math.PI * 2);
                    ctx.fillStyle = "#ef4444";
                    ctx.fill();
                    ctx.restore();
                }
            }
        }
        bmp.close();
    }, []);

    const refreshCatalogs = useCallback(async () => {
        try {
            const [mRes, wRes, sRes, vRes, nRes] = await Promise.all([
                fetch(backendUrl("/api/computer/monitors")),
                fetch(backendUrl("/api/computer/windows")),
                fetch(backendUrl("/api/computer/status")),
                fetch(backendUrl("/api/voice/status")),
                fetch(backendUrl("/api/computer/notes")),
            ]);
            if (mRes.ok) {
                const mData = await mRes.json();
                if (Array.isArray(mData.monitors)) setMonitors(mData.monitors);
            }
            if (wRes.ok) {
                const wData = await wRes.json();
                if (Array.isArray(wData.windows)) setWindows(wData.windows);
            }
            if (sRes.ok) {
                const sData = (await sRes.json()) as ComputerUseStatus;
                setStatus(sData);
            }
            if (vRes.ok) {
                const vData = await vRes.json();
                setVoiceAvailable(Boolean(vData.available));
                setVoiceMuted(Boolean(vData.muted));
                if (typeof vData.state === "string") setVoiceState(vData.state.toUpperCase());
            }
            if (nRes.ok) {
                const nData = await nRes.json();
                if (nData && typeof nData.notes === "object" && nData.notes !== null) {
                    setAppNotes(nData.notes as Record<string, string[]>);
                }
            }
            try {
                const wfRes = await workflowApi.list();
                if (Array.isArray(wfRes?.workflows)) {
                    const filtered = wfRes.workflows.filter(
                        wf =>
                            wf?.config?.source === "vayu_demo_recorder" ||
                            (wf.nodes || []).some(n => n.tool_id === "computer_use_step")
                    );
                    setSavedAutomations(filtered);
                }
            } catch {}
        } catch {}
    }, []);

    // Connect binary desktop stream WebSocket with clean auto-reconnect
    useEffect(() => {
        unmountedRef.current = false;
        refreshCatalogs();

        const connect = () => {
            if (unmountedRef.current) return;
            setWsState("connecting");
            const ws = new WebSocket(backendWsUrl("/api/computer/stream"));
            ws.binaryType = "arraybuffer";
            wsRef.current = ws;

            ws.onopen = () => {
                if (unmountedRef.current) {
                    ws.close();
                    return;
                }
                setWsState("connected");
                ws.send(JSON.stringify({ type: "request_status" }));
            };

            ws.onmessage = async (event) => {
                if (typeof event.data === "string") {
                    try {
                        const msg = JSON.parse(event.data);
                        if (msg.type === "computer_use_state") {
                            const { type: _t, ...rest } = msg;
                            setStatus(rest as ComputerUseStatus);
                            if (rest.capture && !rest.capture.running && !rest.capture.permission_granted) {
                                setHasFrame(false);
                            }
                        }
                    } catch {}
                    return;
                }

                if (event.data instanceof ArrayBuffer && event.data.byteLength > 4) {
                    try {
                        const view = new DataView(event.data);
                        const headerLen = view.getUint32(0, false);
                        if (headerLen <= 0 || 4 + headerLen >= event.data.byteLength) return;
                        const headerBytes = new Uint8Array(event.data, 4, headerLen);
                        const headerJson = new TextDecoder("utf-8").decode(headerBytes);
                        const header = JSON.parse(headerJson) as FrameHeader;
                        const jpegSlice = new Uint8Array(event.data, 4 + headerLen);
                        const blob = new Blob([jpegSlice], { type: "image/jpeg" });
                        const bmp = await createImageBitmap(blob);
                        if (unmountedRef.current) {
                            bmp.close();
                            return;
                        }
                        latestFrameHeaderRef.current = header;
                        setFrameHeader(header);
                        setHasFrame(true);
                        drawBitmapToCanvas(bmp, header);
                    } catch {}
                }
            };

            ws.onclose = () => {
                if (unmountedRef.current) return;
                setWsState("disconnected");
                reconnectTimerRef.current = window.setTimeout(connect, 1800);
            };

            ws.onerror = () => {
                ws.close();
            };
        };

        connect();
        return () => {
            unmountedRef.current = true;
            if (reconnectTimerRef.current !== null) {
                window.clearTimeout(reconnectTimerRef.current);
            }
            if (wsRef.current) {
                wsRef.current.close();
                wsRef.current = null;
            }
        };
    }, [drawBitmapToCanvas, refreshCatalogs]);

    // Subscribe to live VoiceSession / main WS events so voice state, partials & turns appear live in Vayu
    useEffect(() => {
        const handleAgentSync = (data: Record<string, unknown>) => {
            if (!data || typeof data.type !== "string") return;
            if (data.type === "voice_state") {
                const st = String(data.state || "IDLE").toUpperCase();
                setVoiceState(st);
                if (st === "LISTENING" && typeof data.transcript === "string") {
                    setVoicePartial(data.transcript);
                } else if (st === "IDLE") {
                    setVoicePartial("");
                }
            } else if (data.type === "voice_mute") {
                setVoiceMuted(Boolean(data.muted));
            } else if (data.type === "computer_use_voice_partial") {
                if (typeof data.combined === "string" && data.combined.trim()) {
                    setVoicePartial(data.combined.trim());
                }
                if (data.barge_in) {
                    setVoicePartial("");
                    refreshCatalogs();
                }
            } else if (data.type === "computer_use_turn" && data.modality === "voice") {
                const uText = typeof data.user === "string" ? data.user.trim() : "";
                const aText = typeof data.assistant === "string" ? data.assistant.trim() : "";
                setVoicePartial("");
                setChatMessages(prev => {
                    const next = [...prev];
                    if (uText) next.push({ id: `vu-${Date.now()}`, role: "user", content: uText });
                    if (aText) next.push({ id: `va-${Date.now() + 1}`, role: "agent", content: aText });
                    return next;
                });
                refreshCatalogs();
            }
        };

        const onSync =
            (window as unknown as { api?: { agent?: { onSync?: (cb: (d: Record<string, unknown>) => void) => () => void } } }).api?.agent?.onSync ||
            (window as unknown as { electronAPI?: { agent?: { onSync?: (cb: (d: Record<string, unknown>) => void) => () => void } } }).electronAPI?.agent?.onSync;

        if (typeof onSync === "function") {
            return onSync(handleAgentSync);
        }

        let ws: WebSocket | null = null;
        let closed = false;
        let timer: number | null = null;
        const connectMainWs = () => {
            if (closed) return;
            try {
                ws = new WebSocket(backendWsUrl("/api/ws"));
                ws.onmessage = evt => {
                    try {
                        handleAgentSync(JSON.parse(evt.data));
                    } catch {}
                };
                ws.onclose = () => {
                    if (!closed) timer = window.setTimeout(connectMainWs, 3000);
                };
            } catch {}
        };
        connectMainWs();
        return () => {
            closed = true;
            if (timer !== null) window.clearTimeout(timer);
            if (ws) ws.close();
        };
    }, [refreshCatalogs]);

    const postComputer = useCallback(async (path: string, body?: Record<string, unknown>) => {
        setActionError(null);
        const res = await fetch(backendUrl(path), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: body ? JSON.stringify(body) : "{}",
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            const err = data?.detail || `HTTP ${res.status}`;
            setActionError(String(err));
            return null;
        }
        if (data && typeof data.session_state === "string") {
            setStatus(data as ComputerUseStatus);
        }
        return data;
    }, []);

    const handleStartObservation = async () => {
        const res = await postComputer("/api/computer/start", { permission_granted: true, fps: 15 });
        if (res) {
            refreshCatalogs();
        }
    };

    const handleStopObservation = async () => {
        await postComputer("/api/computer/stop");
        setHasFrame(false);
        setFrameHeader(null);
        const canvas = canvasRef.current;
        if (canvas) {
            const ctx = canvas.getContext("2d");
            ctx?.clearRect(0, 0, canvas.width, canvas.height);
        }
    };

    const handlePause = async () => {
        await postComputer("/api/computer/pause");
    };

    const handleResume = async () => {
        await postComputer("/api/computer/resume");
    };

    const handleEmergencyStop = async () => {
        await postComputer("/api/computer/emergency_stop");
    };

    const handleSingleScreenshot = async () => {
        setIsCapturingOnce(true);
        setActionError(null);
        try {
            const res = await fetch(backendUrl("/api/computer/screenshot"));
            if (!res.ok) {
                setActionError("Single screenshot capture failed");
                return;
            }
            const data = await res.json();
            if (data.screenshot && data.meta) {
                const byteStr = atob(data.screenshot);
                const bytes = new Uint8Array(byteStr.length);
                for (let i = 0; i < byteStr.length; i++) bytes[i] = byteStr.charCodeAt(i);
                const bmp = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
                latestFrameHeaderRef.current = data.meta;
                setFrameHeader(data.meta);
                setHasFrame(true);
                drawBitmapToCanvas(bmp, data.meta);
            }
        } catch (err) {
            setActionError(String(err));
        } finally {
            setIsCapturingOnce(false);
        }
    };

    const handlePerceiveScreen = async () => {
        setIsPerceiving(true);
        setActionError(null);
        try {
            const data = await postComputer("/api/computer/perceive", {
                include_uia: true,
                include_ocr: true,
                include_cv: true,
                describe_vlm: false,
            });
            if (data && Array.isArray(data.targets)) {
                setPerceivedTargets(data.targets);
                setRightTab("perception");
            }
        } finally {
            setIsPerceiving(false);
        }
    };

    const handleGroundQuery = async () => {
        const q = groundQuery.trim();
        if (!q) return;
        setIsPerceiving(true);
        setActionError(null);
        try {
            const data = await postComputer("/api/computer/ground", { query: q });
            if (data) {
                setGroundedMatches(Array.isArray(data.matches) ? data.matches : []);
                const pv = data.primary_verification;
                setGroundVerifyMsg(
                    pv ? `${pv.ok ? "VERIFIED" : "BLOCKED"}: ${pv.reason}${pv.recalculated ? " (recalculated)" : ""}` : null
                );
                setRightTab("perception");
            }
        } finally {
            setIsPerceiving(false);
        }
    };

    const handleDescribeScreen = async () => {
        setIsPerceiving(true);
        setActionError(null);
        try {
            const data = await postComputer("/api/computer/describe", { prefer_vlm: true });
            if (data?.description) {
                setChatMessages(prev => [
                    ...prev,
                    { id: `d-${Date.now()}`, role: "agent", content: `[${data.source}] ${data.description}` },
                ]);
            }
        } finally {
            setIsPerceiving(false);
        }
    };

    const handleConfigChange = async (patch: Record<string, unknown>) => {
        await postComputer("/api/computer/config", patch);
    };

    const handleQuickAction = async (actionType: string, params: Record<string, unknown> = {}) => {
        const res = await postComputer("/api/computer/action", {
            action_type: actionType,
            params,
            approved: true,
        });
        if (res && res.error) {
            setActionError(`${actionType}: ${res.error}`);
        }
        refreshCatalogs();
    };

    const handleApprovalDecision = async (requestId: string, approved: boolean) => {
        await postComputer("/api/computer/approve", { request_id: requestId, approved });
        refreshCatalogs();
    };

    const handleSteerTask = async () => {
        const s = steerInput.trim();
        if (!s) return;
        setSteerInput("");
        await postComputer("/api/computer/steer", { instruction: s });
    };

    const handleToggleDemoRecord = async () => {
        if (isTogglingRecord) return;
        setIsTogglingRecord(true);
        setActionError(null);
        try {
            if (status?.recorder?.recording) {
                const res = await postComputer("/api/computer/recorder/stop", {
                    name: autoNameInput.trim(),
                    save: true,
                });
                const saved = res?.saved_workflow;
                if (saved?.saved) {
                    setAutoNameInput("");
                    setChatMessages(prev => [
                        ...prev,
                        {
                            id: `auto-${Date.now()}`,
                            role: "agent",
                            content: `Saved automation '${saved.name}' (${saved.step_count} steps).`,
                        },
                    ]);
                }
                setRightTab("automations");
                await refreshCatalogs();
            } else {
                await postComputer("/api/computer/recorder/start", {
                    objective: autoNameInput.trim() || commandInput.trim(),
                });
                setRightTab("automations");
                await refreshCatalogs();
            }
        } finally {
            setIsTogglingRecord(false);
        }
    };

    const handleRunAutomation = async (wf: SavedWorkflow) => {
        if (runningWorkflowId) return;
        setRunningWorkflowId(wf.id);
        setActionError(null);
        try {
            const res = await workflowApi.run(wf.id, { source: "vayu_panel" });
            setChatMessages(prev => [
                ...prev,
                {
                    id: `wfrun-${Date.now()}`,
                    role: "agent",
                    content: `Automation '${wf.name}' finished (${res?.status || "completed"}).`,
                },
            ]);
            await refreshCatalogs();
        } catch (err) {
            setActionError(`Automation '${wf.name}' failed: ${String(err)}`);
        } finally {
            setRunningWorkflowId(null);
        }
    };

    const handleAddAppNote = async () => {
        const appName = noteAppInput.trim();
        const noteText = noteTextInput.trim();
        if (!appName || !noteText || isSavingNote) return;
        setIsSavingNote(true);
        setActionError(null);
        try {
            const res = await fetch(backendUrl("/api/computer/notes"), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ app: appName, text: noteText }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                setActionError(String(data?.detail || `HTTP ${res.status}`));
                return;
            }
            if (data?.notes && typeof data.notes === "object") {
                setAppNotes(data.notes as Record<string, string[]>);
            }
            setNoteTextInput("");
        } finally {
            setIsSavingNote(false);
        }
    };

    const handleDeleteAppNote = async (app: string, index: number) => {
        setActionError(null);
        try {
            const res = await fetch(
                backendUrl(`/api/computer/notes?app=${encodeURIComponent(app)}&index=${index}`),
                { method: "DELETE" }
            );
            const data = await res.json().catch(() => ({}));
            if (res.ok && data?.notes && typeof data.notes === "object") {
                setAppNotes(data.notes as Record<string, string[]>);
            }
        } catch (err) {
            setActionError(String(err));
        }
    };

    const handleTriggerVoiceWake = async () => {
        setActionError(null);
        try {
            const res = await fetch(backendUrl("/api/voice/wake"), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ toggle: true }),
            });
            const data = await res.json().catch(() => null);
            if (!res.ok) {
                setActionError((data && data.detail) || "Voice session is not initialized on backend");
                return;
            }
            if (data && typeof data.state === "string") {
                setVoiceState(data.state.toUpperCase());
            }
            if (data && typeof data.muted === "boolean") {
                setVoiceMuted(data.muted);
            }
        } catch (err) {
            setActionError(String(err));
        }
    };

    const handleToggleVoiceMute = async () => {
        setActionError(null);
        const nextMuted = !voiceMuted;
        try {
            const res = await fetch(backendUrl("/api/mute"), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ muted: nextMuted }),
            });
            const data = await res.json().catch(() => null);
            if (!res.ok) {
                setActionError((data && data.detail) || "Failed toggling microphone wake state");
                return;
            }
            setVoiceMuted(Boolean(data?.muted ?? nextMuted));
        } catch (err) {
            setActionError(String(err));
        }
    };

    const handleOverlaySetting = async (patch: Record<string, unknown>) => {
        await postComputer("/api/computer/overlay/settings", patch);
        refreshCatalogs();
    };

    const handleRunBenchmark = async () => {
        setIsBenchmarking(true);
        setActionError(null);
        try {
            const res = await fetch(backendUrl("/api/computer/benchmark?iterations=5"), { method: "POST" });
            const data = await res.json().catch(() => null);
            if (res.ok && data) {
                setBenchmarkResult(data);
            } else {
                setActionError("Benchmark run failed");
            }
            refreshCatalogs();
        } catch (err) {
            setActionError(String(err));
        } finally {
            setIsBenchmarking(false);
        }
    };

    const handleAnnotateTarget = async () => {
        const q = groundQuery.trim() || window.prompt("Which UI element should Indra highlight on desktop?", "Save") || "";
        if (!q.trim()) return;
        const data = await postComputer("/api/computer/overlay/annotate", { query: q.trim(), duration_sec: 7 });
        if (data?.target) {
            setGroundedMatches([data.target]);
            setChatMessages(prev => [
                ...prev,
                {
                    id: `ann-${Date.now()}`,
                    role: "agent",
                    content: `Highlighted '${data.target.label || q}' at (${data.target.center[0]}, ${data.target.center[1]}) on desktop overlay.`,
                },
            ]);
        } else if (data?.message) {
            setActionError(data.message);
        }
        refreshCatalogs();
    };

    const handleSendCommand = async () => {
        const text = commandInput.trim();
        if (!text || isSendingCommand) return;
        setActionError(null);
        setChatMessages(prev => [...prev, { id: `u-${Date.now()}`, role: "user", content: text }]);
        setCommandInput("");
        setIsSendingCommand(true);
        try {
            const res = await postComputer("/api/computer/voice/turn", { text, modality: "text", speak_reply: false });
            const replyText = res?.response || res?.message || (res?.status ? `Status: ${res.status}` : "No response");
            setChatMessages(prev => [...prev, { id: `a-${Date.now()}`, role: "agent", content: replyText }]);
            refreshCatalogs();
        } catch (err) {
            setChatMessages(prev => [...prev, { id: `e-${Date.now()}`, role: "system", content: String(err) }]);
        } finally {
            setIsSendingCommand(false);
        }
    };

    const captureStats = status?.capture;
    const isObserving = Boolean(captureStats?.running);
    const controlMode: ControlMode = status?.control_mode || "assist";
    const speedMode: CursorSpeedMode = status?.speed_mode || "normal";
    const sessionState = status?.session_state || "stopped";
    const isPaused = Boolean(status?.paused_for_user || status?.emergency_stopped);

    return (
        <div
            className={`shilpi-floating-page shilpi-floating-page-surface ${
                isSidebarCollapsed ? "is-sidebar-collapsed" : ""
            } z-[30] text-[#16151f] flex flex-col`}
        >
            {/* Header Bar */}
            <div className="flex flex-wrap items-center gap-3 px-5 py-2.5 border-b border-[rgba(22,21,40,0.08)] bg-white/75 backdrop-blur-md">
                <div className="w-8 h-8 rounded-xl bg-orange-500/10 border border-orange-500/25 flex items-center justify-center shrink-0">
                    <Cpu size={16} className="text-orange-600" />
                </div>
                <div className="min-w-0 mr-2">
                    <div className="flex items-center gap-2">
                        <h1 className="text-sm font-semibold text-[#16151f] tracking-wide font-['Space_Grotesk']">
                            Indra Computer Use
                        </h1>
                        <span
                            className={`text-[10px] font-mono px-2 py-0.5 rounded-full border ${
                                wsState === "connected"
                                    ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                                    : wsState === "connecting"
                                    ? "bg-amber-50 border-amber-200 text-amber-700"
                                    : "bg-rose-50 border-rose-200 text-rose-700"
                            }`}
                        >
                            WS:{wsState}
                        </span>
                        <span
                            className={`text-[10px] font-mono px-2 py-0.5 rounded-full border ${
                                sessionState === "acting"
                                    ? "bg-blue-50 border-blue-200 text-blue-700"
                                    : sessionState === "observing"
                                    ? "bg-cyan-50 border-cyan-200 text-cyan-700"
                                    : isPaused
                                    ? "bg-amber-50 border-amber-300 text-amber-800"
                                    : "bg-slate-100 border-slate-200 text-slate-600"
                            }`}
                        >
                            {sessionState.toUpperCase()}
                        </span>
                    </div>
                    <p className="text-[10px] text-[#6d6b80] truncate max-w-[320px]">
                        {status?.active_window
                            ? `Active: ${status.active_window.process_name} — ${status.active_window.title}`
                            : "Live desktop stream, hardware takeover & verified control"}
                    </p>
                </div>

                {/* Mode Switcher */}
                <div className="flex items-center bg-slate-100/90 p-0.5 rounded-xl border border-[rgba(22,21,40,0.08)]">
                    {MODE_OPTIONS.map(opt => (
                        <button
                            key={opt.id}
                            onClick={() => handleConfigChange({ control_mode: opt.id })}
                            title={opt.desc}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-all flex items-center gap-1 ${
                                controlMode === opt.id
                                    ? opt.id === "autonomous"
                                        ? "bg-orange-600 text-white shadow-xs"
                                        : opt.id === "assist"
                                        ? "bg-[#16151f] text-white shadow-xs"
                                        : "bg-cyan-600 text-white shadow-xs"
                                    : "text-[#6d6b80] hover:text-[#16151f]"
                            }`}
                        >
                            {opt.id === "observe" ? <Eye size={11} /> : opt.id === "assist" ? <Shield size={11} /> : <Cpu size={11} />}
                            {opt.label}
                        </button>
                    ))}
                </div>

                {/* Cursor Speed Selector */}
                <div className="flex items-center gap-1 bg-white/80 px-2 py-1 rounded-xl border border-[rgba(22,21,40,0.09)]">
                    <Gauge size={12} className="text-[#6d6b80]" />
                    <select
                        value={speedMode}
                        onChange={e => handleConfigChange({ speed_mode: e.target.value })}
                        className="bg-transparent text-[11px] font-medium text-[#16151f] outline-none cursor-pointer"
                        title="Live cursor speed mode"
                    >
                        {SPEED_OPTIONS.map(s => (
                            <option key={s.id} value={s.id}>
                                Speed: {s.label}
                            </option>
                        ))}
                    </select>
                </div>

                {/* Hands-Free Wake Word Toggle */}
                <button
                    onClick={handleToggleVoiceMute}
                    disabled={!voiceAvailable}
                    className={`flex items-center gap-1.5 px-2.5 py-1 rounded-xl border text-[11px] font-medium transition-all disabled:opacity-40 ${
                        !voiceMuted
                            ? "bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100"
                            : "bg-white/80 border-[rgba(22,21,40,0.1)] text-[#6d6b80] hover:text-[#16151f]"
                    }`}
                    title={voiceMuted ? "Click to enable continuous 'Indra' wake word mic" : "Continuous 'Indra' wake word listening is ON (click to mute)"}
                >
                    {voiceMuted ? <MicOff size={12} /> : <Mic size={12} className="text-emerald-600" />}
                    <span>{voiceMuted ? "Wake Off" : "Wake On"}</span>
                </button>

                <div className="ml-auto flex items-center gap-1.5">
                    {!isObserving ? (
                        <button
                            onClick={handleStartObservation}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium shadow-xs transition-all"
                        >
                            <Play size={12} /> Start Live
                        </button>
                    ) : (
                        <button
                            onClick={handleStopObservation}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-700 hover:bg-slate-800 text-white text-xs font-medium shadow-xs transition-all"
                        >
                            <Square size={12} /> Stop Feed
                        </button>
                    )}

                    {isPaused ? (
                        <button
                            onClick={handleResume}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-medium shadow-xs transition-all"
                            title="Re-observe desktop and resume automation"
                        >
                            <RotateCcw size={12} /> Resume
                        </button>
                    ) : (
                        <button
                            onClick={handlePause}
                            className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white border border-[rgba(22,21,40,0.12)] text-[#16151f] text-xs font-medium hover:bg-slate-50 transition-all"
                            title="Pause automation while keeping stream alive"
                        >
                            <Pause size={12} /> Pause
                        </button>
                    )}

                    <button
                        onClick={handleEmergencyStop}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold shadow-xs transition-all"
                        title="Emergency Stop (also press Esc twice quickly anywhere)"
                    >
                        <AlertOctagon size={13} /> E-STOP (2×Esc)
                    </button>

                    <button
                        onClick={onClose}
                        className="p-1.5 rounded-xl border border-[rgba(22,21,40,0.1)] text-[#6d6b80] hover:text-red-600 hover:bg-red-50 transition-colors"
                    >
                        <X size={15} />
                    </button>
                </div>
            </div>

            {/* Hardware User Takeover / Error Banner */}
            {(isPaused || actionError) && (
                <div
                    className={`px-5 py-2 text-xs flex items-center justify-between border-b ${
                        status?.emergency_stopped || actionError
                            ? "bg-rose-50 border-rose-200 text-rose-800"
                            : "bg-amber-50 border-amber-200 text-amber-900"
                    }`}
                >
                    <div className="flex items-center gap-2 min-w-0">
                        {status?.emergency_stopped ? (
                            <ShieldAlert size={14} className="shrink-0 text-rose-600" />
                        ) : (
                            <Hand size={14} className="shrink-0 text-amber-600" />
                        )}
                        <span className="font-medium truncate">
                            {actionError
                                ? actionError
                                : status?.last_takeover
                                ? `User control active (${status.last_takeover.reason}): ${status.last_takeover.detail}`
                                : "Automation paused in User Control mode."}
                        </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                        {isPaused && (
                            <button
                                onClick={handleResume}
                                className="px-2.5 py-0.5 rounded-lg bg-white border border-amber-300 text-amber-900 font-medium hover:bg-amber-100"
                            >
                                Re-observe & Resume
                            </button>
                        )}
                        {actionError && (
                            <button onClick={() => setActionError(null)} className="text-[11px] underline">
                                Dismiss
                            </button>
                        )}
                    </div>
                </div>
            )}

            {/* Sensitive Action Approval Review Prompt (Spec Part M §28 / Test K) */}
            {(status?.pending_approvals || []).map(req => (
                <div
                    key={req.request_id}
                    className="px-5 py-2.5 bg-amber-50/95 border-b border-amber-300 text-xs flex flex-wrap items-center justify-between gap-3"
                >
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                        <ShieldAlert size={16} className="shrink-0 text-amber-700 mt-0.5" />
                        <div className="min-w-0">
                            <div className="font-semibold text-amber-950">
                                Approval Required [{req.category.replace(/_/g, " ").toUpperCase()}]: {req.summary}
                            </div>
                            <div className="text-[11px] text-amber-800">
                                {req.reason}
                                {req.window_title ? ` (Window: ${req.window_title})` : ""}
                            </div>
                        </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                        <button
                            onClick={() => handleApprovalDecision(req.request_id, true)}
                            className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-medium shadow-xs"
                        >
                            Approve & Execute
                        </button>
                        <button
                            onClick={() => handleApprovalDecision(req.request_id, false)}
                            className="px-3 py-1 rounded-lg bg-white border border-rose-300 text-rose-700 hover:bg-rose-50 font-medium"
                        >
                            Reject
                        </button>
                    </div>
                </div>
            ))}

            {/* Main Body: Desktop Preview + Telemetry/Timeline */}
            <div className="flex-[68] flex min-h-0">
                {/* Desktop Preview Panel */}
                <div
                    className={`${
                        isFullscreenPreview ? "w-full" : "flex-[62]"
                    } flex flex-col border-r border-[rgba(22,21,40,0.08)] min-w-0`}
                >
                    {/* Preview Controls Strip */}
                    <div className="px-4 py-1.5 border-b border-[rgba(22,21,40,0.08)] bg-white/55 flex flex-wrap items-center gap-2 text-[11px]">
                        <div className="flex items-center gap-1.5">
                            <Monitor size={12} className="text-[#6d6b80]" />
                            <select
                                value={captureStats?.monitor_index ?? 0}
                                onChange={e => handleConfigChange({ monitor_index: Number(e.target.value), clear_target_hwnd: true })}
                                className="bg-white/90 border border-[rgba(22,21,40,0.1)] rounded-lg px-2 py-0.5 text-[11px] text-[#16151f] outline-none"
                            >
                                {monitors.length === 0 && <option value={0}>Primary Display</option>}
                                {monitors.map(m => (
                                    <option key={m.index} value={m.index}>
                                        {m.name} · {Math.round(m.scale_factor * 100)}%
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div className="flex items-center gap-1.5 min-w-0 max-w-[240px]">
                            <Crosshair size={12} className="text-[#6d6b80] shrink-0" />
                            <select
                                value={captureStats?.target_hwnd ?? ""}
                                onChange={e => {
                                    const val = e.target.value;
                                    if (!val) handleConfigChange({ clear_target_hwnd: true });
                                    else handleConfigChange({ target_hwnd: Number(val) });
                                }}
                                className="bg-white/90 border border-[rgba(22,21,40,0.1)] rounded-lg px-2 py-0.5 text-[11px] text-[#16151f] outline-none truncate w-full"
                            >
                                <option value="">Full Monitor (All Windows)</option>
                                {windows.map(w => (
                                    <option key={w.hwnd} value={w.hwnd}>
                                        {w.process_name ? `[${w.process_name}] ` : ""}
                                        {w.title.slice(0, 42)}
                                    </option>
                                ))}
                            </select>
                            <button
                                onClick={refreshCatalogs}
                                title="Refresh monitors & windows"
                                className="p-1 rounded-md hover:bg-white text-[#6d6b80] hover:text-[#16151f]"
                            >
                                <RefreshCw size={11} />
                            </button>
                        </div>

                        <div className="ml-auto flex items-center gap-2 font-mono text-[10px] text-[#6d6b80]">
                            <button
                                onClick={handleSingleScreenshot}
                                disabled={isCapturingOnce}
                                className="flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white border border-[rgba(22,21,40,0.1)] text-cyan-700 hover:bg-cyan-50 font-sans text-[11px] font-medium"
                            >
                                <Camera size={11} /> {isCapturingOnce ? "Grabbing..." : "Snapshot"}
                            </button>
                            <button
                                onClick={() => setIsFullscreenPreview(v => !v)}
                                className="p-1 rounded-lg bg-white border border-[rgba(22,21,40,0.1)] text-[#6d6b80] hover:text-[#16151f]"
                                title={isFullscreenPreview ? "Exit preview fullscreen" : "Fullscreen preview"}
                            >
                                {isFullscreenPreview ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
                            </button>
                        </div>
                    </div>

                    {/* Canvas Stream Viewport */}
                    <div className="flex-1 relative bg-slate-950/95 flex items-center justify-center overflow-hidden min-h-0">
                        <canvas
                            ref={canvasRef}
                            className={`max-w-full max-h-full object-contain ${hasFrame ? "block" : "hidden"}`}
                        />

                        {!hasFrame && (
                            <div className="text-center px-6">
                                <div className="w-20 h-14 rounded-xl border border-dashed border-slate-600 bg-slate-900/60 mx-auto flex items-center justify-center mb-3">
                                    <Monitor size={24} className="text-slate-400" />
                                </div>
                                <p className="text-xs font-medium text-slate-200 mb-1">
                                    Screen observation is off (privacy protected)
                                </p>
                                <p className="text-[11px] text-slate-400 mb-3">
                                    Click <span className="text-emerald-400 font-medium">Start Live</span> to grant desktop stream permission or{" "}
                                    <span className="text-cyan-400 font-medium">Snapshot</span> for one frame.
                                </p>
                                <button
                                    onClick={handleStartObservation}
                                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium transition-colors"
                                >
                                    <Play size={12} /> Grant Screen Permission & Start
                                </button>
                            </div>
                        )}

                        {hasFrame && frameHeader && (
                            <div className="absolute top-2.5 right-2.5 flex items-center gap-2 px-2.5 py-1 rounded-full bg-black/75 border border-white/10 text-[10px] font-mono text-slate-200 pointer-events-none">
                                <span
                                    className={`w-1.5 h-1.5 rounded-full ${
                                        isObserving ? "bg-emerald-400 animate-pulse" : "bg-cyan-400"
                                    }`}
                                />
                                <span>{isObserving ? "LIVE" : "SNAPSHOT"}</span>
                                <span className="text-slate-400">·</span>
                                <span>{frameHeader.backend.toUpperCase()}</span>
                                <span className="text-slate-400">·</span>
                                <span>
                                    {frameHeader.width}×{frameHeader.height}
                                </span>
                            </div>
                        )}
                    </div>

                    {/* Real Capture Diagnostics Bar */}
                    <div className="px-4 py-1.5 border-t border-[rgba(22,21,40,0.08)] bg-white/75 flex flex-wrap items-center gap-4 text-[10px] font-mono text-[#6d6b80]">
                        <span>FPS: {captureStats?.actual_fps ?? 0}/{captureStats?.target_fps ?? 15}</span>
                        <span>Cap: {captureStats?.capture_latency_ms ?? 0}ms</span>
                        <span>Enc: {captureStats?.encode_latency_ms ?? 0}ms</span>
                        <span>Diff: {((frameHeader?.change_ratio ?? captureStats?.last_change_ratio ?? 0) * 100).toFixed(2)}%</span>
                        <span>Dropped: {captureStats?.dropped_frames ?? 0}</span>
                        <span>Scale: {frameHeader?.scale_factor ?? captureStats?.scale_factor ?? 1}×</span>
                        <span>
                            Cursor: ({captureStats?.cursor_pos?.[0] ?? 0}, {captureStats?.cursor_pos?.[1] ?? 0})
                        </span>
                        {status?.memory_stats && (
                            <span>KG: {status.memory_stats.entities}E/{status.memory_stats.relations}R</span>
                        )}
                    </div>
                </div>

                {/* Activity Timeline & Verified Actions Panel */}
                {!isFullscreenPreview && (
                    <div className="flex-[38] flex flex-col bg-white/45 min-w-[290px]">
                        <div className="px-3 py-1.5 border-b border-[rgba(22,21,40,0.08)] bg-white/60 flex items-center justify-between gap-1">
                            <div className="flex items-center gap-1">
                                <button
                                    onClick={() => setRightTab("timeline")}
                                    className={`px-2 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1 ${
                                        rightTab === "timeline"
                                            ? "bg-[#16151f] text-white"
                                            : "text-[#6d6b80] hover:text-[#16151f]"
                                    }`}
                                >
                                    <Activity size={11} /> Timeline
                                </button>
                                <button
                                    onClick={() => setRightTab("actions")}
                                    className={`px-2 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1 ${
                                        rightTab === "actions"
                                            ? "bg-[#16151f] text-white"
                                            : "text-[#6d6b80] hover:text-[#16151f]"
                                    }`}
                                >
                                    <CheckCircle2 size={11} /> Actions ({status?.actions?.length ?? 0})
                                </button>
                                <button
                                    onClick={() => setRightTab("automations")}
                                    className={`px-2 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1 ${
                                        rightTab === "automations"
                                            ? "bg-rose-700 text-white"
                                            : status?.recorder?.recording
                                            ? "bg-rose-100 text-rose-800"
                                            : "text-[#6d6b80] hover:text-[#16151f]"
                                    }`}
                                >
                                    <Play size={11} /> Autos ({savedAutomations.length})
                                </button>
                                <button
                                    onClick={() => setRightTab("perception")}
                                    className={`px-2 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1 ${
                                        rightTab === "perception"
                                            ? "bg-cyan-700 text-white"
                                            : "text-[#6d6b80] hover:text-[#16151f]"
                                    }`}
                                >
                                    <Crosshair size={11} /> Ground ({perceivedTargets.length || status?.perception?.latest?.total_targets || 0})
                                </button>
                                <button
                                    onClick={() => setRightTab("overlay")}
                                    className={`px-2 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1 ${
                                        rightTab === "overlay"
                                            ? "bg-indigo-700 text-white"
                                            : "text-[#6d6b80] hover:text-[#16151f]"
                                    }`}
                                >
                                    <Layers size={11} /> Overlay
                                </button>
                                <button
                                    onClick={() => setRightTab("diagnostics")}
                                    className={`px-2 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1 ${
                                        rightTab === "diagnostics"
                                            ? "bg-emerald-700 text-white"
                                            : "text-[#6d6b80] hover:text-[#16151f]"
                                    }`}
                                >
                                    <Gauge size={11} /> Diag
                                </button>
                            </div>
                        </div>

                        <div className="flex-1 overflow-y-auto p-3 space-y-2 custom-scrollbar">
                            {/* Live Task Plan Display + Mid-Task Steering (Spec §21C) */}
                            {status?.task_plan && (status.task_plan.completed_steps.length > 0 || status.task_plan.current_step || status.task_plan.pending_steps.length > 0) && (
                                <div className="p-2.5 rounded-xl border bg-white/95 border-[rgba(22,21,40,0.1)] space-y-1.5 mb-2">
                                    <div className="flex items-center justify-between text-[10px] font-mono uppercase text-[#6d6b80]">
                                        <span>Task Plan · {status.task_plan.status}</span>
                                        <span className="text-orange-600 truncate max-w-[160px]">{status.current_objective}</span>
                                    </div>
                                    {status.task_plan.completed_steps.map(s => (
                                        <div key={s.step_id} className="text-[11px] text-emerald-700 flex items-center gap-1.5">
                                            <CheckCircle2 size={11} className="shrink-0" />
                                            <span className="truncate line-through opacity-80">{s.title}</span>
                                        </div>
                                    ))}
                                    {status.task_plan.current_step && (
                                        <div className="text-[11px] font-semibold text-blue-700 flex items-center gap-1.5">
                                            <Activity size={11} className="shrink-0 animate-pulse" />
                                            <span className="truncate">{status.task_plan.current_step.title}</span>
                                        </div>
                                    )}
                                    {status.task_plan.pending_steps.map(s => (
                                        <div key={s.step_id} className="text-[11px] text-[#6d6b80] flex items-center gap-1.5">
                                            <Clock size={11} className="shrink-0" />
                                            <span className="truncate">{s.title}</span>
                                        </div>
                                    ))}
                                    {(status.task_plan.status === "running" || status.task_plan.status === "awaiting_approval") && (
                                        <form
                                            onSubmit={e => {
                                                e.preventDefault();
                                                handleSteerTask();
                                            }}
                                            className="flex gap-1 pt-1"
                                        >
                                            <input
                                                value={steerInput}
                                                onChange={e => setSteerInput(e.target.value)}
                                                placeholder="Redirect / adjust remaining steps..."
                                                className="flex-1 px-2 py-0.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] outline-none"
                                            />
                                            <button
                                                type="submit"
                                                disabled={!steerInput.trim()}
                                                className="px-2 py-0.5 rounded-lg bg-[#16151f] text-white text-[10px] font-medium disabled:opacity-40"
                                            >
                                                Steer
                                            </button>
                                        </form>
                                    )}
                                </div>
                            )}

                            {rightTab === "automations" ? (
                                <div className="space-y-2.5 text-xs">
                                    <div className="p-2.5 rounded-xl bg-white/95 border border-[rgba(22,21,40,0.1)] space-y-2">
                                        <div className="flex items-center justify-between">
                                            <span className="font-semibold text-[#16151f]">Show-Me Automation Recorder</span>
                                            <span
                                                className={`text-[10px] font-mono px-1.5 py-0.5 rounded-full ${
                                                    status?.recorder?.recording
                                                        ? "bg-rose-100 text-rose-700 animate-pulse"
                                                        : "bg-slate-100 text-slate-600"
                                                }`}
                                            >
                                                {status?.recorder?.recording
                                                    ? `REC · ${status.recorder.step_count} steps`
                                                    : "Idle"}
                                            </span>
                                        </div>
                                        <p className="text-[11px] text-[#6d6b80]">
                                            Perform your steps manually across apps. Vayu learns the sequence and builds a runnable workflow automatically.
                                        </p>
                                        <div className="flex items-center gap-1.5">
                                            <input
                                                value={autoNameInput}
                                                onChange={e => setAutoNameInput(e.target.value)}
                                                placeholder="Automation name (optional)..."
                                                className="flex-1 px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200 text-[11px] outline-none"
                                            />
                                            <button
                                                onClick={handleToggleDemoRecord}
                                                disabled={isTogglingRecord}
                                                className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium text-white shrink-0 ${
                                                    status?.recorder?.recording
                                                        ? "bg-rose-600 hover:bg-rose-700"
                                                        : "bg-[#16151f] hover:bg-[#2c2a3b]"
                                                }`}
                                            >
                                                {status?.recorder?.recording ? <Square size={10} /> : <Play size={10} />}
                                                {status?.recorder?.recording ? "Save Auto" : "Record Demo"}
                                            </button>
                                        </div>
                                        {(status?.recorder?.steps || []).length > 0 && (
                                            <div className="max-h-36 overflow-y-auto space-y-1 pt-1 border-t border-slate-100">
                                                {(status?.recorder?.steps || []).map(st => (
                                                    <div key={st.step_id} className="flex items-center justify-between text-[11px] px-1.5 py-0.5 rounded bg-slate-50">
                                                        <span className="truncate font-medium text-[#16151f]">
                                                            {st.seq}. {st.label}
                                                        </span>
                                                        <span className="text-[9px] font-mono text-[#6d6b80] shrink-0 ml-2">
                                                            {st.action_type}
                                                        </span>
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                    </div>

                                    <div className="space-y-1.5">
                                        <div className="flex items-center justify-between px-0.5">
                                            <span className="text-[10px] font-mono uppercase text-[#6d6b80]">
                                                Saved Desktop Automations ({savedAutomations.length})
                                            </span>
                                            <button
                                                onClick={refreshCatalogs}
                                                className="text-[10px] text-cyan-700 hover:underline"
                                            >
                                                Refresh
                                            </button>
                                        </div>
                                        {savedAutomations.length === 0 ? (
                                            <div className="text-xs text-[#6d6b80] italic text-center py-6 bg-white/60 rounded-xl border border-dashed border-slate-200">
                                                Click Record Demo above (or on the floating overlay) to create your first automation by example.
                                            </div>
                                        ) : (
                                            savedAutomations.map(wf => (
                                                <div
                                                    key={wf.id}
                                                    className="p-2.5 rounded-xl bg-white/90 border border-[rgba(22,21,40,0.08)] flex items-center justify-between gap-2"
                                                >
                                                    <div className="min-w-0">
                                                        <div className="font-medium text-[#16151f] truncate">{wf.name}</div>
                                                        <div className="text-[10px] text-[#6d6b80] truncate">
                                                            {(wf.nodes?.length || 1) - 1} steps · {wf.description}
                                                        </div>
                                                    </div>
                                                    <button
                                                        onClick={() => handleRunAutomation(wf)}
                                                        disabled={runningWorkflowId !== null}
                                                        className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-medium flex items-center gap-1 shrink-0 disabled:opacity-40"
                                                    >
                                                        <Play size={10} /> {runningWorkflowId === wf.id ? "Running..." : "Run"}
                                                    </button>
                                                </div>
                                            ))
                                        )}
                                    </div>
                                </div>
                            ) : rightTab === "diagnostics" ? (
                                <div className="space-y-3 text-xs">
                                    <div className="p-2.5 rounded-xl bg-white/90 border border-[rgba(22,21,40,0.08)] space-y-2">
                                        <div className="flex items-center justify-between">
                                            <span className="font-semibold text-[#16151f]">Hardware & Latencies</span>
                                            <button
                                                onClick={handleRunBenchmark}
                                                disabled={isBenchmarking}
                                                className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-medium disabled:opacity-40"
                                            >
                                                {isBenchmarking ? "Benchmarking..." : "Run Self-Benchmark"}
                                            </button>
                                        </div>

                                        {status?.diagnostics?.hardware && (
                                            <div className="text-[10px] font-mono text-[#6d6b80] space-y-0.5 bg-slate-50 p-2 rounded-lg border border-slate-200/70">
                                                <div>OS: {status.diagnostics.hardware.os}</div>
                                                <div>
                                                    CPU: {status.diagnostics.hardware.cpu_percent}% · RSS: {status.diagnostics.hardware.process_rss_mb} MB · RAM: {status.diagnostics.hardware.ram_used_gb}/{status.diagnostics.hardware.ram_total_gb} GB
                                                </div>
                                                <div>CUDA: {status.diagnostics.hardware.cuda_devices} · GPU: {status.diagnostics.hardware.gpu_adapters}</div>
                                            </div>
                                        )}

                                        <div className="space-y-1">
                                            {Object.entries(status?.diagnostics?.latencies || {}).map(([stage, metric]) => (
                                                <div key={stage} className="flex items-center justify-between text-[11px] font-mono py-0.5 border-b border-slate-100">
                                                    <span className="text-[#16151f]">{stage.replace(/_ms$/, "")}</span>
                                                    <span className="text-[#6d6b80]">
                                                        {metric.latest_ms}ms <span className="opacity-60">(avg {metric.avg_ms} / p95 {metric.p95_ms})</span>
                                                    </span>
                                                </div>
                                            ))}
                                        </div>

                                        {benchmarkResult && (
                                            <pre className="text-[10px] font-mono bg-slate-900 text-emerald-300 p-2 rounded-lg overflow-x-auto max-h-40">
                                                {JSON.stringify(benchmarkResult, null, 2)}
                                            </pre>
                                        )}
                                    </div>
                                </div>
                            ) : rightTab === "overlay" ? (
                                <div className="space-y-3 text-xs">
                                    <div className="p-2.5 rounded-xl bg-white/90 border border-[rgba(22,21,40,0.08)] space-y-2">
                                        <div className="flex items-center justify-between font-semibold text-[#16151f]">
                                            <span>Desktop Overlay & Annotations</span>
                                            <span className="text-[10px] font-mono text-indigo-700">
                                                {status?.overlay?.status_label || "Idle"}
                                            </span>
                                        </div>

                                        <div className="grid grid-cols-2 gap-2 text-[11px]">
                                            <label className="flex items-center gap-1.5 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    checked={status?.overlay?.settings?.visible ?? true}
                                                    onChange={e => handleOverlaySetting({ visible: e.target.checked })}
                                                />
                                                Overlay Visible
                                            </label>
                                            <label className="flex items-center gap-1.5 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    checked={status?.overlay?.settings?.click_through ?? true}
                                                    onChange={e => handleOverlaySetting({ click_through: e.target.checked })}
                                                />
                                                Click-Through
                                            </label>
                                            <label className="flex items-center gap-1.5 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    checked={status?.overlay?.settings?.show_status ?? true}
                                                    onChange={e => handleOverlaySetting({ show_status: e.target.checked })}
                                                />
                                                Show Live Status
                                            </label>
                                            <label className="flex items-center gap-1.5 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    checked={status?.overlay?.settings?.show_annotations ?? true}
                                                    onChange={e => handleOverlaySetting({ show_annotations: e.target.checked })}
                                                />
                                                Show Drawings
                                            </label>
                                        </div>

                                        <div className="grid grid-cols-2 gap-2 pt-1 text-[11px]">
                                            <div>
                                                <div className="text-[10px] text-[#6d6b80]">Position</div>
                                                <select
                                                    value={status?.overlay?.settings?.position ?? "bottom_right"}
                                                    onChange={e => handleOverlaySetting({ position: e.target.value })}
                                                    className="w-full px-2 py-1 rounded-lg bg-white border border-slate-200 text-[11px]"
                                                >
                                                    <option value="top_left">Top Left</option>
                                                    <option value="top_right">Top Right</option>
                                                    <option value="bottom_left">Bottom Left</option>
                                                    <option value="bottom_right">Bottom Right</option>
                                                    <option value="top">Top Center</option>
                                                    <option value="bottom">Bottom Center</option>
                                                </select>
                                            </div>
                                            <div>
                                                <div className="text-[10px] text-[#6d6b80]">Animation Speed</div>
                                                <select
                                                    value={status?.overlay?.settings?.animation_speed ?? "normal"}
                                                    onChange={e => handleOverlaySetting({ animation_speed: e.target.value })}
                                                    className="w-full px-2 py-1 rounded-lg bg-white border border-slate-200 text-[11px]"
                                                >
                                                    <option value="slow">Slow</option>
                                                    <option value="normal">Normal</option>
                                                    <option value="fast">Fast</option>
                                                </select>
                                            </div>
                                            <div>
                                                <div className="text-[10px] text-[#6d6b80]">
                                                    Opacity ({Math.round((status?.overlay?.settings?.opacity ?? 0.94) * 100)}%)
                                                </div>
                                                <input
                                                    type="range"
                                                    min={0.25}
                                                    max={1}
                                                    step={0.05}
                                                    value={status?.overlay?.settings?.opacity ?? 0.94}
                                                    onChange={e => handleOverlaySetting({ opacity: Number(e.target.value) })}
                                                    className="w-full"
                                                />
                                            </div>
                                            <div>
                                                <div className="text-[10px] text-[#6d6b80]">
                                                    Duration ({status?.overlay?.settings?.annotation_duration_sec ?? 6}s)
                                                </div>
                                                <input
                                                    type="range"
                                                    min={1}
                                                    max={20}
                                                    step={1}
                                                    value={status?.overlay?.settings?.annotation_duration_sec ?? 6}
                                                    onChange={e => handleOverlaySetting({ annotation_duration_sec: Number(e.target.value) })}
                                                    className="w-full"
                                                />
                                            </div>
                                            <div>
                                                <div className="text-[10px] text-[#6d6b80]">Accent Color</div>
                                                <input
                                                    type="color"
                                                    value={status?.overlay?.settings?.accent_color ?? "#10b981"}
                                                    onChange={e => handleOverlaySetting({ accent_color: e.target.value })}
                                                    className="w-full h-7 rounded cursor-pointer"
                                                />
                                            </div>
                                            <div>
                                                <div className="text-[10px] text-[#6d6b80]">
                                                    Font Size ({status?.overlay?.settings?.font_size ?? 13}px)
                                                </div>
                                                <input
                                                    type="range"
                                                    min={10}
                                                    max={22}
                                                    step={1}
                                                    value={status?.overlay?.settings?.font_size ?? 13}
                                                    onChange={e => handleOverlaySetting({ font_size: Number(e.target.value) })}
                                                    className="w-full"
                                                />
                                            </div>
                                        </div>

                                        <div className="flex gap-2 pt-1">
                                            <button
                                                onClick={handleAnnotateTarget}
                                                className="flex-1 py-1.5 rounded-lg bg-indigo-600 text-white font-medium text-[11px] hover:bg-indigo-700"
                                            >
                                                Highlight Target on Screen
                                            </button>
                                            <button
                                                onClick={() => postComputer("/api/computer/overlay/clear")}
                                                className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-[#16151f] text-[11px] hover:bg-slate-50"
                                            >
                                                Clear
                                            </button>
                                        </div>
                                    </div>

                                    <div className="p-2.5 rounded-xl bg-white/90 border border-[rgba(22,21,40,0.08)] space-y-2">
                                        <div className="flex items-center justify-between font-semibold text-[#16151f]">
                                            <span>Per-App Instructions (Freefall Notes)</span>
                                            <span className="text-[10px] font-mono text-[#6d6b80]">
                                                {Object.keys(appNotes).length} apps
                                            </span>
                                        </div>
                                        <p className="text-[10px] text-[#6d6b80]">
                                            Injected only when that specific app is active during Sharing Screen turns.
                                        </p>
                                        <div className="space-y-1.5">
                                            <input
                                                value={noteAppInput}
                                                onChange={e => setNoteAppInput(e.target.value)}
                                                placeholder="App name (e.g. chrome, notepad, code)"
                                                className="w-full px-2 py-1 rounded-lg bg-white border border-slate-200 text-[11px] outline-none"
                                            />
                                            <div className="flex gap-1.5">
                                                <input
                                                    value={noteTextInput}
                                                    onChange={e => setNoteTextInput(e.target.value)}
                                                    onKeyDown={e => {
                                                        if (e.key === "Enter") {
                                                            e.preventDefault();
                                                            void handleAddAppNote();
                                                        }
                                                    }}
                                                    placeholder="Instruction for that app..."
                                                    className="flex-1 px-2 py-1 rounded-lg bg-white border border-slate-200 text-[11px] outline-none"
                                                />
                                                <button
                                                    type="button"
                                                    onClick={() => void handleAddAppNote()}
                                                    disabled={isSavingNote || !noteAppInput.trim() || !noteTextInput.trim()}
                                                    className="px-2.5 py-1 rounded-lg bg-[#16151f] text-white text-[11px] font-medium disabled:opacity-40"
                                                >
                                                    Save
                                                </button>
                                            </div>
                                        </div>
                                        {Object.keys(appNotes).length > 0 && (
                                            <div className="space-y-1.5 pt-1 max-h-40 overflow-y-auto">
                                                {Object.entries(appNotes).map(([appKeyName, notesList]) =>
                                                    (notesList || []).map((noteStr, idx) => (
                                                        <div
                                                            key={`${appKeyName}-${idx}`}
                                                            className="flex items-start justify-between gap-2 p-1.5 rounded-lg bg-slate-50 border border-slate-200/70 text-[11px]"
                                                        >
                                                            <div className="min-w-0">
                                                                <span className="font-mono font-semibold text-indigo-700 mr-1.5">
                                                                    [{appKeyName}]
                                                                </span>
                                                                <span className="text-[#16151f] break-words">{noteStr}</span>
                                                            </div>
                                                            <button
                                                                type="button"
                                                                onClick={() => void handleDeleteAppNote(appKeyName, idx)}
                                                                className="text-slate-400 hover:text-rose-600 shrink-0"
                                                                title="Remove note"
                                                            >
                                                                <X size={12} />
                                                            </button>
                                                        </div>
                                                    ))
                                                )}
                                            </div>
                                        )}
                                    </div>
                                </div>
                            ) : rightTab === "perception" ? (
                                <div className="space-y-2.5 text-xs">
                                    <form
                                        onSubmit={e => {
                                            e.preventDefault();
                                            handleGroundQuery();
                                        }}
                                        className="flex gap-1.5"
                                    >
                                        <input
                                            value={groundQuery}
                                            onChange={e => setGroundQuery(e.target.value)}
                                            placeholder='Ground target (e.g. "File", "top-right menu")'
                                            className="flex-1 px-2.5 py-1 rounded-lg bg-white border border-[rgba(22,21,40,0.12)] text-xs outline-none"
                                        />
                                        <button
                                            type="submit"
                                            disabled={isPerceiving || !groundQuery.trim()}
                                            className="px-2.5 py-1 rounded-lg bg-cyan-700 text-white font-medium text-[11px] disabled:opacity-40"
                                        >
                                            Find
                                        </button>
                                    </form>

                                    <div className="flex items-center justify-between text-[10px] text-[#6d6b80]">
                                        <label className="flex items-center gap-1.5 cursor-pointer">
                                            <input
                                                type="checkbox"
                                                checked={showBoxes}
                                                onChange={e => setShowBoxes(e.target.checked)}
                                            />
                                            Show UIA/OCR boxes on preview
                                        </label>
                                        {groundedMatches.length > 0 && (
                                            <button
                                                onClick={() => {
                                                    setGroundedMatches([]);
                                                    setGroundVerifyMsg(null);
                                                }}
                                                className="underline text-[#6d6b80]"
                                            >
                                                Clear match
                                            </button>
                                        )}
                                    </div>

                                    {groundVerifyMsg && (
                                        <div className="p-2 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 font-mono text-[10px]">
                                            {groundVerifyMsg}
                                        </div>
                                    )}

                                    {(status?.perception?.recent_transitions || []).length > 0 && (
                                        <div className="space-y-1">
                                            <div className="text-[10px] font-semibold uppercase text-[#6d6b80]">
                                                Temporal Transitions
                                            </div>
                                            {[...(status?.perception?.recent_transitions || [])].reverse().slice(0, 5).map((tr, i) => (
                                                <div key={`${tr.frame_id}-${i}`} className="p-2 rounded-lg bg-cyan-50/80 border border-cyan-200/70 text-[11px]">
                                                    <span className="font-mono text-[10px] text-cyan-800 uppercase">{tr.kind}: </span>
                                                    {tr.summary}
                                                </div>
                                            ))}
                                        </div>
                                    )}

                                    <div className="space-y-1">
                                        <div className="text-[10px] font-semibold uppercase text-[#6d6b80]">
                                            {(groundedMatches.length > 0 ? "Grounded Matches" : "Detected Elements") +
                                                ` (${(groundedMatches.length > 0 ? groundedMatches : perceivedTargets).length})`}
                                        </div>
                                        {(groundedMatches.length > 0 ? groundedMatches : perceivedTargets).slice(0, 25).map(t => (
                                            <div
                                                key={t.element_id}
                                                className="p-2 rounded-lg bg-white/85 border border-[rgba(22,21,40,0.08)] flex items-center justify-between gap-2"
                                            >
                                                <div className="min-w-0">
                                                    <div className="font-medium text-[#16151f] truncate">{t.label || t.element_type}</div>
                                                    <div className="text-[10px] font-mono text-[#6d6b80]">
                                                        {t.detection_method} · {t.element_type} · ({t.center[0]},{t.center[1]})
                                                    </div>
                                                </div>
                                                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 shrink-0">
                                                    {Math.round(t.confidence * 100)}%
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            ) : rightTab === "timeline" ? (
                                (status?.timeline || []).length === 0 ? (
                                    <div className="text-xs text-[#6d6b80] italic text-center py-8">
                                        Real execution, observation, and takeover events will appear here.
                                    </div>
                                ) : (
                                    [...(status?.timeline || [])].reverse().map(item => (
                                        <div
                                            key={item.id}
                                            className={`p-2.5 rounded-xl border text-xs ${
                                                item.kind === "emergency_stop" || item.kind === "action_failed"
                                                    ? "bg-rose-50/90 border-rose-200 text-rose-900"
                                                    : item.kind === "user_takeover" || item.kind === "paused"
                                                    ? "bg-amber-50/90 border-amber-200 text-amber-900"
                                                    : "bg-white/85 border-[rgba(22,21,40,0.08)] text-[#16151f]"
                                            }`}
                                        >
                                            <div className="flex items-center justify-between text-[10px] font-mono text-[#6d6b80] mb-0.5">
                                                <span className="uppercase font-semibold">{item.kind.replace(/_/g, " ")}</span>
                                                <span className="flex items-center gap-1">
                                                    <Clock size={9} /> {formatTime(item.timestamp_utc)}
                                                </span>
                                            </div>
                                            <div className="leading-snug">{item.message}</div>
                                        </div>
                                    ))
                                )
                            ) : (status?.actions || []).length === 0 ? (
                                <div className="text-xs text-[#6d6b80] italic text-center py-8">
                                    No verified input actions dispatched in this session yet.
                                </div>
                            ) : (
                                [...(status?.actions || [])].reverse().map(act => (
                                    <div
                                        key={act.id}
                                        className="p-2.5 rounded-xl border bg-white/85 border-[rgba(22,21,40,0.08)] text-xs"
                                    >
                                        <div className="flex items-center justify-between mb-1">
                                            <span className="font-semibold text-[#16151f] flex items-center gap-1.5">
                                                {act.state === "COMPLETED" ? (
                                                    <CheckCircle2 size={12} className="text-emerald-600" />
                                                ) : act.state === "BLOCKED" || act.state === "CANCELLED" ? (
                                                    <AlertTriangle size={12} className="text-amber-600" />
                                                ) : (
                                                    <XCircle size={12} className="text-rose-600" />
                                                )}
                                                {act.action_type}
                                            </span>
                                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                                                {act.state} · {act.latency_ms}ms
                                            </span>
                                        </div>
                                        {act.error && <div className="text-[11px] text-rose-600">{act.error}</div>}
                                        {act.observed_window && (
                                            <div className="text-[10px] font-mono text-[#6d6b80] truncate">
                                                Observed: {act.observed_window}
                                            </div>
                                        )}
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                )}
            </div>

            {/* Bottom Controls: Real Quick Actions + Command Bar */}
            <div className="border-t border-[rgba(22,21,40,0.08)] bg-white/80 backdrop-blur-md">
                <div className="flex items-center gap-2 px-4 py-1.5 overflow-x-auto border-b border-[rgba(22,21,40,0.06)]">
                    <span className="text-[9px] text-[#6d6b80] uppercase tracking-wider shrink-0 font-semibold">Quick Actions:</span>
                    <button
                        onClick={handleToggleDemoRecord}
                        disabled={isTogglingRecord}
                        className={`flex items-center gap-1 px-2.5 py-1 rounded-xl border text-[11px] font-medium ${
                            status?.recorder?.recording
                                ? "bg-rose-600 border-rose-700 text-white animate-pulse"
                                : "bg-white border-[rgba(22,21,40,0.08)] hover:border-rose-300 text-[#16151f]"
                        }`}
                    >
                        {status?.recorder?.recording ? <Square size={10} /> : <Play size={10} className="text-rose-600" />}
                        {status?.recorder?.recording ? `Save Auto (${status.recorder.step_count})` : "Record Demo"}
                    </button>
                    <button
                        onClick={handleSingleScreenshot}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white border border-[rgba(22,21,40,0.08)] hover:border-cyan-300 text-[11px] font-medium"
                    >
                        <Camera size={11} className="text-cyan-600" /> Snapshot
                    </button>
                    <button
                        onClick={handlePerceiveScreen}
                        disabled={isPerceiving}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white border border-[rgba(22,21,40,0.08)] hover:border-cyan-400 text-[11px] font-medium disabled:opacity-40"
                    >
                        <Crosshair size={11} className="text-cyan-700" /> Perceive UI
                    </button>
                    <button
                        onClick={handleDescribeScreen}
                        disabled={isPerceiving}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white border border-[rgba(22,21,40,0.08)] hover:border-indigo-300 text-[11px] font-medium disabled:opacity-40"
                    >
                        <Eye size={11} className="text-indigo-600" /> Describe Screen
                    </button>
                    <button
                        onClick={handleAnnotateTarget}
                        disabled={isPerceiving}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white border border-[rgba(22,21,40,0.08)] hover:border-emerald-300 text-[11px] font-medium disabled:opacity-40"
                    >
                        <Sparkles size={11} className="text-emerald-600" /> Highlight Control
                    </button>
                    <button
                        onClick={() => handleQuickAction("scroll", { direction: "down", clicks: 3 })}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white border border-[rgba(22,21,40,0.08)] hover:border-purple-300 text-[11px] font-medium"
                    >
                        <Mouse size={11} className="text-purple-600" /> Scroll Down
                    </button>
                    <button
                        onClick={() => handleQuickAction("hotkey", { keys: ["alt", "tab"] })}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white border border-[rgba(22,21,40,0.08)] hover:border-amber-300 text-[11px] font-medium"
                    >
                        <Keyboard size={11} className="text-amber-600" /> Switch Window
                    </button>
                    <button
                        onClick={() => handleQuickAction("launch_app", { app: "notepad" })}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white border border-[rgba(22,21,40,0.08)] hover:border-emerald-300 text-[11px] font-medium"
                    >
                        <MousePointer size={11} className="text-emerald-600" /> Open Notepad
                    </button>
                </div>

                <div className="flex gap-3 p-2.5 items-center">
                    <div ref={chatScrollRef} className="flex-1 max-h-14 overflow-y-auto space-y-1 px-1">
                        {chatMessages.length === 0 ? (
                            <span className="text-[11px] text-[#6d6b80]">
                                Send a desktop instruction or switch cursor speed / mode above.
                            </span>
                        ) : (
                            chatMessages.slice(-2).map(m => (
                                <div
                                    key={m.id}
                                    className={`text-xs truncate ${
                                        m.role === "user"
                                            ? "text-orange-700 font-medium"
                                            : m.role === "system"
                                            ? "text-rose-600"
                                            : "text-[#6d6b80]"
                                    }`}
                                >
                                    <span className="mr-1">{m.role === "user" ? ">" : "←"}</span>
                                    {m.content}
                                </div>
                            ))
                        )}
                    </div>

                    <form
                        onSubmit={e => {
                            e.preventDefault();
                            handleSendCommand();
                        }}
                        className="flex-1"
                    >
                        <div className="flex items-center gap-2 rounded-full px-3.5 py-1.5 bg-white border border-[rgba(22,21,40,0.12)] shadow-xs focus-within:border-[rgba(22,21,40,0.28)]">
                            <button
                                type="button"
                                onClick={handleTriggerVoiceWake}
                                className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 transition-all ${
                                    voiceState === "LISTENING"
                                        ? "bg-rose-600 text-white animate-pulse shadow-sm"
                                        : voiceState === "THINKING" || voiceState === "ACTING" || voiceState === "SPEAKING"
                                        ? "bg-indigo-600 text-white"
                                        : "bg-orange-50 hover:bg-orange-100 text-orange-600"
                                }`}
                                title={
                                    voiceState === "LISTENING"
                                        ? "Listening... click to stop (or say Stop / Wait / Open Notepad)"
                                        : "Click Mic or press Alt+Space to speak voice command (or say 'Indra ...' when Wake On)"
                                }
                            >
                                <Mic size={13} />
                            </button>
                            {voiceState !== "IDLE" && (
                                <span
                                    className={`text-[10px] font-mono px-2 py-0.5 rounded-full shrink-0 ${
                                        voiceState === "LISTENING"
                                            ? "bg-rose-50 text-rose-700 border border-rose-200"
                                            : "bg-indigo-50 text-indigo-700 border border-indigo-200"
                                    }`}
                                >
                                    {voiceState}
                                </span>
                            )}
                            <input
                                value={commandInput}
                                onChange={e => setCommandInput(e.target.value)}
                                disabled={isSendingCommand}
                                placeholder={
                                    voiceState === "LISTENING"
                                        ? voicePartial || "Listening... speak your desktop command or 'Stop'"
                                        : "Click Mic or Alt+Space to speak, or type: e.g., Show me where the save button is / Open Notepad..."
                                }
                                className="flex-1 bg-transparent border-0 outline-none text-xs text-[#16151f] placeholder:text-[#6d6b80]/70"
                            />
                            <button
                                type="submit"
                                disabled={isSendingCommand || !commandInput.trim()}
                                className="w-7 h-7 rounded-full bg-[#16151f] hover:bg-[#2c2a3b] text-white flex items-center justify-center disabled:opacity-30 shrink-0"
                                title="Execute computer command"
                            >
                                <Send size={12} />
                            </button>
                        </div>
                    </form>
                </div>
            </div>
        </div>
    );
}
