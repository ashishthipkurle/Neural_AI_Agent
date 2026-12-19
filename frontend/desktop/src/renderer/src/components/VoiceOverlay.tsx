import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import { motion } from "framer-motion";
import { Camera, Eye, Mic, Monitor, MousePointer, Play, Send, Square, X } from "lucide-react";
import { AGENTS } from "../types/neural";
import { backendUrl, backendWsUrl } from "../lib/backendUrl";
import "../overlay/border/border.css";
import "../overlay/border/borderMotion.js";

type VoiceState = "IDLE" | "LISTENING" | "THINKING" | "SPEAKING" | "ACTING";
type RowState = "pending" | "active" | "done" | "failed" | "skipped";

interface TrackedTask {
  id: number | string;
  label: string;
  status: "pending" | "in_progress" | "done" | "failed" | "skipped" | "active";
  agent?: string;
}

interface MultitaskState {
  active: boolean;
  finished: boolean;
  title: string;
  command: string;
  outcome?: "done" | "stopped" | "failed";
  tasks: TrackedTask[];
}

interface VoiceTurnState {
  active: boolean;
  state: VoiceState;
  title: string;
  command: string;
  reply: string;
}

type OverlayAnnotationShape = {
  id: string;
  kind: string;
  x1: number;
  y1: number;
  x2?: number | null;
  y2?: number | null;
  radius?: number;
  label?: string;
  color?: string;
  step_num?: number | null;
  points?: Array<[number, number]>;
  ttl_ms?: number;
};

type ComputerOverlayState = {
  status: string;
  status_label: string;
  status_detail: string;
  visible: boolean;
  click_through: boolean;
  coord_space?: "physical" | "dip_local";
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
    cursor_indicator_size: number;
  };
  cursor: {
    x: number;
    y: number;
    target_x?: number | null;
    target_y?: number | null;
    active: boolean;
  };
  annotations: OverlayAnnotationShape[];
};

interface DisplayRow {
  key: string | number;
  title: string;
  agentName: string;
  state: RowState;
}

function toRowState(status: TrackedTask["status"]): RowState {
  if (status === "in_progress" || status === "active") return "active";
  if (status === "done" || status === "failed" || status === "skipped") return status;
  return "pending";
}

function resolveAgentDisplayName(rawAgent: string | undefined, fallbackAgentName: string): string {
  if (!rawAgent) return fallbackAgentName;
  const normalized = rawAgent.trim().toLowerCase();
  const matched = Object.values(AGENTS).find(
    (entry) =>
      entry.id.toLowerCase() === normalized ||
      entry.name.toLowerCase() === normalized
  );
  return matched ? matched.name : rawAgent;
}

function getVisibleRows(tasks: TrackedTask[], fallbackAgentName: string): DisplayRow[] {
  const mapTask = (t: TrackedTask): DisplayRow => ({
    key: t.id,
    title: t.label,
    agentName: resolveAgentDisplayName(t.agent, fallbackAgentName),
    state: toRowState(t.status),
  });

  if (tasks.length <= 5) {
    return tasks.map(mapTask);
  }

  let prefixFinished = 0;
  while (prefixFinished < tasks.length) {
    const s = toRowState(tasks[prefixFinished].status);
    if (s === "done" || s === "failed" || s === "skipped") {
      prefixFinished++;
    } else {
      break;
    }
  }

  const activeIdx = tasks.findIndex((t) => toRowState(t.status) === "active");

  if (prefixFinished >= 2) {
    const maxCollapsed = tasks.length - 4;
    let collapsedCount =
      activeIdx >= 0
        ? Math.min(prefixFinished, activeIdx, maxCollapsed)
        : Math.min(prefixFinished, maxCollapsed);
    if (collapsedCount >= 2) {
      let tailStart = collapsedCount;
      if (activeIdx >= tailStart + 4) {
        tailStart = Math.min(activeIdx - 3, maxCollapsed);
      }
      const doneInCollapsed = tasks
        .slice(0, tailStart)
        .filter((t) => toRowState(t.status) === "done").length;
      const collapsedLabel = `${doneInCollapsed > 0 ? doneInCollapsed : tailStart} done`;
      return [
        { key: "collapsed-done", title: collapsedLabel, agentName: "", state: "done" },
        ...tasks.slice(tailStart, tailStart + 4).map(mapTask),
      ];
    }
  }

  const start = activeIdx >= 5 ? Math.min(activeIdx - 4, tasks.length - 5) : 0;
  return tasks.slice(start, start + 5).map(mapTask);
}

const OverlayBorder = memo(function OverlayBorder() {
  return (
    <div className="ov-edge" id="ovEdge">
      <div className="ov-blur haze"><div className="ov-ring"><div className="ov-sweep" /><div className="ov-sweep drift" /></div></div>
      <div className="ov-blur glow"><div className="ov-ring"><div className="ov-sweep" /><div className="ov-sweep drift" /></div></div>
      <div className="ov-blur"><div className="ov-ring"><div className="ov-sweep" /><div className="ov-sweep drift" /></div></div>
      <div className="ov-blur trail"><div className="ov-ring"><div className="ov-sweep comet" /></div></div>
    </div>
  );
});

export interface VoiceOverlayProps {
  layer?: "border" | "card" | "all";
}

export default function VoiceOverlay({ layer = "all" }: VoiceOverlayProps = {}) {
  const showBorderLayer = layer === "all" || layer === "border";
  const showCardLayer = layer === "all" || layer === "card";
  const assistantName = AGENTS.general.name;
  const defaultTaskAgentName = AGENTS.computer_control.name;
  const [rms, setRms] = useState(0);
  const [voiceTurn, setVoiceTurn] = useState<VoiceTurnState>({
    active: false,
    state: "IDLE",
    title: `${assistantName} Assistant`,
    command: "",
    reply: "",
  });
  const [multitask, setMultitask] = useState<MultitaskState>({
    active: false,
    finished: false,
    title: `${assistantName} Multitasking`,
    command: "",
    tasks: [],
  });
  const multitaskActiveRef = useRef<boolean>(false);
  const multitaskFinishedRef = useRef<boolean>(false);
  const [cardOn, setCardOn] = useState(false);
  const [cardEdge, setCardEdge] = useState<"bottom" | "top">("bottom");
  const [cuOverlay, setCuOverlay] = useState<ComputerOverlayState | null>(null);
  const [computerSharing, setComputerSharing] = useState(false);
  const [computerBusy, setComputerBusy] = useState(false);
  const [guideMode, setGuideMode] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [cameraPrompt, setCameraPrompt] = useState("");
  const [cameraAsking, setCameraAsking] = useState(false);
  const [recordingDemo, setRecordingDemo] = useState(false);
  const [recordedSteps, setRecordedSteps] = useState(0);
  const [recorderNotice, setRecorderNotice] = useState("");
  const [manualCardOpen, setManualCardOpen] = useState(false);
  const computerSharingRef = useRef<boolean>(false);
  const cameraOpenRef = useRef<boolean>(false);
  const recordingDemoRef = useRef<boolean>(false);
  const manualCardOpenRef = useRef<boolean>(false);
  const camVideoRef = useRef<HTMLVideoElement | null>(null);
  const camStreamRef = useRef<MediaStream | null>(null);
  const camCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const recorderNoticeTimerRef = useRef<number | null>(null);
  const cuOverlayOriginRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const cuOverlayExpireTimerRef = useRef<number | null>(null);
  const clearTimerRef = useRef<number | null>(null);
  const borderHideTimerRef = useRef<number | null>(null);
  const cardFadeTimerRef = useRef<number | null>(null);
  const cardEnterRafRef = useRef<number | null>(null);
  const lastUserCommandRef = useRef<string>("");
  const reducedMotionRef = useRef<boolean>(false);
  const borderShownRef = useRef<boolean>(false);

  const showBorder = () => {
    if (!showBorderLayer || borderShownRef.current) return;
    borderShownRef.current = true;
    window.ovBorder?.show(reducedMotionRef.current);
  };

  const hideBorder = () => {
    if (!showBorderLayer) {
      borderShownRef.current = false;
      return;
    }
    if (borderShownRef.current) {
      borderShownRef.current = false;
      window.ovBorder?.hide();
    }
  };

  useEffect(() => {
    document.documentElement.style.setProperty("background-color", "transparent", "important");
    document.documentElement.style.setProperty("background", "transparent", "important");
    document.body.style.setProperty("background-color", "transparent", "important");
    document.body.style.setProperty("background", "transparent", "important");
    const root = document.getElementById("root");
    if (root) {
      root.style.setProperty("background-color", "transparent", "important");
      root.style.setProperty("background", "transparent", "important");
    }

    const applyOverlayMotion = (reduced: boolean) => {
      reducedMotionRef.current = reduced;
      if (reduced) {
        document.documentElement.dataset.motion = "reduced";
      } else {
        delete document.documentElement.dataset.motion;
      }
    };

    const applyOverlaySettings = () => {
      try {
        let edgeSetting = window.localStorage.getItem("overlay.cardEdge");
        let motionSetting =
          window.localStorage.getItem("app.motion") ||
          window.localStorage.getItem("overlay.motion");

        const rawOverlay = window.localStorage.getItem("overlay");
        if (rawOverlay) {
          const parsed = JSON.parse(rawOverlay);
          if (!edgeSetting && parsed && (parsed.cardEdge === "top" || parsed.cardEdge === "bottom")) {
            edgeSetting = parsed.cardEdge;
          }
          if (!motionSetting && parsed && (parsed.motion === "reduced" || parsed.motion === "normal")) {
            motionSetting = parsed.motion;
          }
        }
        if (motionSetting) {
          applyOverlayMotion(motionSetting === "reduced");
        }
        if (edgeSetting === "top" || edgeSetting === "bottom") {
          setCardEdge(edgeSetting);
        }

        const scr = window.screen as Screen & { availLeft?: number; availTop?: number };
        const availLeft = typeof scr.availLeft === "number" ? scr.availLeft : 0;
        const availTop = typeof scr.availTop === "number" ? scr.availTop : 0;
        const availW = scr.availWidth || window.innerWidth;
        const availH = scr.availHeight || window.innerHeight;
        if (Math.abs(window.innerWidth - scr.width) <= 4) {
          document.documentElement.style.setProperty("--ov-cx", `${availLeft + availW / 2}px`);
        }
        const taskbarBottom = Math.max(0, scr.height - (availTop + availH));
        document.documentElement.style.setProperty("--ov-bottom", `${Math.max(taskbarBottom + 24, 64)}px`);
        document.documentElement.style.setProperty("--ov-top", `${availTop + 24}px`);
      } catch {}
    };
    applyOverlaySettings();

    (window as any).__ovAudit = async () => {
      const card = document.querySelector(".ov-card") as HTMLElement | null;
      const r = card ? card.getBoundingClientRect() : null;
      const cs = card ? getComputedStyle(card) : null;
      const cx =
        parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue("--ov-cx")
        ) || window.innerWidth / 2;
      const running = document
        .getAnimations()
        .filter((x) => x.playState === "running").length;
      return {
        viewport: [window.innerWidth, window.innerHeight],
        card:
          r && cs
            ? {
                w: r.width,
                h: r.height,
                centreOffset: Math.abs(r.x + r.width / 2 - cx),
                bottomGap: window.innerHeight - r.bottom,
                backdrop: cs.backdropFilter || (cs as any).webkitBackdropFilter,
              }
            : null,
        rowHeights: Array.from(document.querySelectorAll(".ov-row")).map((e) =>
          Math.round(e.getBoundingClientRect().height)
        ),
        running,
      };
    };

    const handleEvent = (data: any) => {
      if (!data) return;
      if (data.type === "overlay_motion") {
        applyOverlayMotion(data.reduced === true || data.motion === "reduced");
        return;
      }
      if (data.type === "voice_state") {
        const nextState = String(data.state || "IDLE").toUpperCase() as VoiceState;
        setRms(typeof data.level === "number" ? data.level : 0);

        if (nextState === "LISTENING" || nextState === "THINKING" || nextState === "ACTING" || nextState === "SPEAKING") {
          if (clearTimerRef.current) {
            window.clearTimeout(clearTimerRef.current);
            clearTimerRef.current = null;
          }
          if (multitaskFinishedRef.current) {
            multitaskActiveRef.current = false;
            multitaskFinishedRef.current = false;
            setMultitask({
              active: false,
              finished: false,
              title: `${assistantName} Multitasking`,
              command: "",
              tasks: [],
            });
          }
          if (borderHideTimerRef.current) {
            window.clearTimeout(borderHideTimerRef.current);
            borderHideTimerRef.current = null;
          }
          if (cardFadeTimerRef.current) {
            window.clearTimeout(cardFadeTimerRef.current);
            cardFadeTimerRef.current = null;
          }
          showBorder();
          const incomingCmd = typeof data.transcript === "string" && data.transcript.trim() ? data.transcript.trim() : "";
          const incomingReply = typeof data.message === "string" && data.message.trim() ? data.message.trim() : "";
          const incomingStep = typeof data.step === "string" && data.step.trim() ? data.step.trim() : "";
          const defaultTitle =
            nextState === "LISTENING"
              ? `${assistantName} Listening`
              : nextState === "THINKING" || nextState === "ACTING"
                ? "Executing Command"
                : assistantName;
          setVoiceTurn((prev) => ({
            active: true,
            state: nextState,
            title: incomingStep || defaultTitle,
            command:
              incomingCmd ||
              (nextState === "LISTENING" ? "Listening..." : prev.command || lastUserCommandRef.current),
            reply: incomingReply || (nextState === "LISTENING" ? "" : prev.reply),
          }));
          if (cardEnterRafRef.current) window.cancelAnimationFrame(cardEnterRafRef.current);
      if (cuOverlayExpireTimerRef.current) window.clearTimeout(cuOverlayExpireTimerRef.current);
          cardEnterRafRef.current = window.requestAnimationFrame(() => {
            setCardOn(true);
            cardEnterRafRef.current = null;
          });
        } else {
          setVoiceTurn((prev) => ({ ...prev, active: false, state: "IDLE" }));
          if (
            !multitaskActiveRef.current &&
            !computerSharingRef.current &&
            !cameraOpenRef.current &&
            !recordingDemoRef.current &&
            !manualCardOpenRef.current
          ) {
            if (cardFadeTimerRef.current) window.clearTimeout(cardFadeTimerRef.current);
            cardFadeTimerRef.current = window.setTimeout(() => {
              setCardOn(false);
              cardFadeTimerRef.current = null;
            }, 220);
            if (borderHideTimerRef.current) window.clearTimeout(borderHideTimerRef.current);
            borderHideTimerRef.current = window.setTimeout(() => {
              if (
                !multitaskActiveRef.current &&
                !computerSharingRef.current &&
                !cameraOpenRef.current &&
                !recordingDemoRef.current &&
                !manualCardOpenRef.current
              ) {
                hideBorder();
              }
              borderHideTimerRef.current = null;
            }, 480);
          }
        }
        return;
      }

      if (data.type === "stt" || data.type === "user" || data.role === "user") {
        if (typeof data.text === "string" && data.text.trim()) {
          lastUserCommandRef.current = data.text.trim();
        }
        return;
      }

      if (data.type === "computer_overlay_sync") {
        const nextOv = data as ComputerOverlayState;
        setCuOverlay(nextOv);
        const sharingNow = Boolean(nextOv.visible !== false && nextOv.status && nextOv.status !== "stopped");
        computerSharingRef.current = sharingNow;
        setComputerSharing(sharingNow);
        if (sharingNow) {
          if (cardFadeTimerRef.current) {
            window.clearTimeout(cardFadeTimerRef.current);
            cardFadeTimerRef.current = null;
          }
          if (borderHideTimerRef.current) {
            window.clearTimeout(borderHideTimerRef.current);
            borderHideTimerRef.current = null;
          }
          showBorder();
          setCardOn(true);
        } else if (
          !multitaskActiveRef.current &&
          !cameraOpenRef.current &&
          !recordingDemoRef.current
        ) {
          hideBorder();
        }
        if (cuOverlayExpireTimerRef.current) {
          window.clearTimeout(cuOverlayExpireTimerRef.current);
          cuOverlayExpireTimerRef.current = null;
        }
        const maxTtl = Math.max(
          0,
          ...(nextOv.annotations || []).map((a) => (typeof a.ttl_ms === "number" ? a.ttl_ms : 0))
        );
        if (maxTtl > 0) {
          cuOverlayExpireTimerRef.current = window.setTimeout(() => {
            setCuOverlay((prev) => (prev ? { ...prev, annotations: [] } : null));
            cuOverlayExpireTimerRef.current = null;
          }, maxTtl + 120);
        }
        return;
      }

      if (data.type === "computer_use_state") {
        if (typeof data.control_mode === "string") {
          setGuideMode(String(data.control_mode).toLowerCase() === "observe");
        }
        if (typeof data.session_state === "string") {
          const sharingNow = data.session_state !== "stopped";
          computerSharingRef.current = sharingNow;
          setComputerSharing(sharingNow);
          if (sharingNow) {
            showBorder();
            setCardOn(true);
          } else {
            setCuOverlay(null);
          }
        }
        if (data.recorder && typeof data.recorder.recording === "boolean") {
          const recNow = Boolean(data.recorder.recording);
          recordingDemoRef.current = recNow;
          setRecordingDemo(recNow);
          setRecordedSteps(Number(data.recorder.step_count || 0));
          if (recNow) {
            showBorder();
            setCardOn(true);
          }
        }
        return;
      }

      if (data.type === "automation_recorder_state") {
        const recNow = Boolean(data.recording);
        recordingDemoRef.current = recNow;
        setRecordingDemo(recNow);
        setRecordedSteps(Number(data.step_count || 0));
        if (recNow) {
          showBorder();
          setCardOn(true);
        }
        if (data.saved_workflow?.saved && data.saved_workflow?.name) {
          const savedName = String(data.saved_workflow.name);
          const count = Number(data.saved_workflow.step_count || data.step_count || 0);
          setRecorderNotice(`Saved automation: ${savedName} (${count} steps)`);
          if (recorderNoticeTimerRef.current) window.clearTimeout(recorderNoticeTimerRef.current);
          recorderNoticeTimerRef.current = window.setTimeout(() => {
            setRecorderNotice("");
            recorderNoticeTimerRef.current = null;
          }, 5500);
        }
        return;
      }

      if (data.type === "camera_overlay_sync") {
        const camNow = Boolean(data.active);
        if (!camNow && cameraOpenRef.current) {
          cameraOpenRef.current = false;
          setCameraOpen(false);
        } else if (camNow) {
          cameraOpenRef.current = true;
          setCardOn(true);
        }
        return;
      }

      if (data.type === "overlay_card_manual") {
        const wantOpen = Boolean(data.open);
        manualCardOpenRef.current = wantOpen;
        setManualCardOpen(wantOpen);
        if (wantOpen) {
          if (cardFadeTimerRef.current) {
            window.clearTimeout(cardFadeTimerRef.current);
            cardFadeTimerRef.current = null;
          }
          setCardOn(true);
        }
        return;
      }

      if (data.type === "overlay_layout" && data.vars) {
        for (const [k, v] of Object.entries(data.vars)) {
          if (typeof v === "string") {
            document.documentElement.style.setProperty(k, v);
          }
        }
        if (data.origin && typeof data.origin.x === "number" && typeof data.origin.y === "number") {
          cuOverlayOriginRef.current = { x: data.origin.x, y: data.origin.y };
        }
        return;
      }

      if (data.type === "multitask_start" || data.type === "multitask_update") {
        if (clearTimerRef.current) {
          window.clearTimeout(clearTimerRef.current);
          clearTimerRef.current = null;
        }
        if (borderHideTimerRef.current) {
          window.clearTimeout(borderHideTimerRef.current);
          borderHideTimerRef.current = null;
        }
        if (cardFadeTimerRef.current) {
          window.clearTimeout(cardFadeTimerRef.current);
          cardFadeTimerRef.current = null;
        }
        const meta = data.metadata || {};
        const tasks: TrackedTask[] = Array.isArray(meta.tasks) ? meta.tasks : [];
        const hasActivatedTask = tasks.some(
          (t) =>
            t.status === "in_progress" ||
            t.status === "active" ||
            t.status === "done" ||
            t.status === "failed"
        );
        if (hasActivatedTask) {
          showBorder();
        } else if (data.type === "multitask_start" && borderShownRef.current) {
          hideBorder();
        }
        const resolvedTitle =
          meta.title && meta.title !== "Indra Multitasking"
            ? meta.title
            : `${assistantName} Multitasking`;
        const resolvedCommand =
          meta.command ||
          meta.prompt ||
          data.command ||
          (data.type === "multitask_start" ? lastUserCommandRef.current : undefined);
        multitaskActiveRef.current = true;
        multitaskFinishedRef.current = false;
        setMultitask((prev) => ({
          active: true,
          finished: false,
          title: resolvedTitle,
          command: resolvedCommand ?? (data.type === "multitask_start" ? "" : prev.command || lastUserCommandRef.current),
          outcome: undefined,
          tasks,
        }));
        if (cardEnterRafRef.current) window.cancelAnimationFrame(cardEnterRafRef.current);
      if (cuOverlayExpireTimerRef.current) window.clearTimeout(cuOverlayExpireTimerRef.current);
        cardEnterRafRef.current = window.requestAnimationFrame(() => {
          setCardOn(true);
          cardEnterRafRef.current = null;
        });
      } else if (data.type === "multitask_end") {
        const meta = data.metadata || {};
        const tasks: TrackedTask[] = Array.isArray(meta.tasks) ? meta.tasks : [];
        if (meta.outcome === "stopped" && !multitaskActiveRef.current) {
          return;
        }
        const resolvedTitle =
          meta.title && meta.title !== "Indra Multitasking"
            ? meta.title
            : undefined;
        multitaskFinishedRef.current = true;
        setMultitask((prev) => ({
          active: true,
          finished: true,
          title: resolvedTitle || prev.title,
          command: meta.command || meta.prompt || prev.command,
          outcome: meta.outcome,
          tasks: tasks.length > 0 ? tasks : prev.tasks,
        }));
        if (cardFadeTimerRef.current) window.clearTimeout(cardFadeTimerRef.current);
        cardFadeTimerRef.current = window.setTimeout(() => {
          setCardOn(false);
          cardFadeTimerRef.current = null;
        }, 350);
        if (borderHideTimerRef.current) window.clearTimeout(borderHideTimerRef.current);
        borderHideTimerRef.current = window.setTimeout(() => {
          hideBorder();
          borderHideTimerRef.current = null;
        }, 1200);
        if (clearTimerRef.current) window.clearTimeout(clearTimerRef.current);
        clearTimerRef.current = window.setTimeout(() => {
          multitaskActiveRef.current = false;
          multitaskFinishedRef.current = false;
          setMultitask({
            active: false,
            finished: false,
            title: `${assistantName} Multitasking`,
            command: "",
            tasks: [],
          });
          clearTimerRef.current = null;
        }, 3200);
      }
    };

    // Preload exposes api.agent.onSync (and electronAPI.agent.onSync)
    const onSync =
      (window as any).api?.agent?.onSync ||
      (window as any).electronAPI?.agent?.onSync;

    let unbindIpc: (() => void) | undefined;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    if (typeof onSync === "function") {
      unbindIpc = onSync(handleEvent);
    } else {
      // Fallback for non-Electron / browser preview debugging
      const connect = () => {
        try {
          ws = new WebSocket(backendWsUrl("/api/ws"));
          ws.onmessage = (evt) => {
            try {
              handleEvent(JSON.parse(evt.data));
            } catch {}
          };
          ws.onclose = () => {
            reconnectTimer = window.setTimeout(connect, 3000);
          };
        } catch {}
      };
      connect();
    }

    return () => {
      if (unbindIpc) unbindIpc();
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (ws) ws.close();
      if (clearTimerRef.current) window.clearTimeout(clearTimerRef.current);
      if (borderHideTimerRef.current) window.clearTimeout(borderHideTimerRef.current);
      if (cardFadeTimerRef.current) window.clearTimeout(cardFadeTimerRef.current);
      if (cardEnterRafRef.current) window.cancelAnimationFrame(cardEnterRafRef.current);
      if (cuOverlayExpireTimerRef.current) window.clearTimeout(cuOverlayExpireTimerRef.current);
      if (recorderNoticeTimerRef.current) window.clearTimeout(recorderNoticeTimerRef.current);
      hideBorder();
      if ((window as any).__ovAudit) delete (window as any).__ovAudit;
    };
  }, [assistantName, showBorderLayer]);

  useEffect(() => {
    if (!showCardLayer) return;
    let cancelled = false;
    fetch(backendUrl("/api/computer/status"))
      .then((res) => (res.ok ? res.json() : null))
      .then((st) => {
        if (cancelled || !st) return;
        if (typeof st.control_mode === "string") {
          setGuideMode(String(st.control_mode).toLowerCase() === "observe");
        }
        const sharingNow = Boolean(st.session_state && st.session_state !== "stopped");
        computerSharingRef.current = sharingNow;
        setComputerSharing(sharingNow);
        const recNow = Boolean(st.recorder?.recording);
        recordingDemoRef.current = recNow;
        setRecordingDemo(recNow);
        setRecordedSteps(Number(st.recorder?.step_count || 0));
        if (sharingNow || recNow) {
          showBorder();
          setCardOn(true);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [showCardLayer]);

  useEffect(() => {
    cameraOpenRef.current = cameraOpen;
    if (!showCardLayer) return;

    if (!cameraOpen) {
      if (camStreamRef.current) {
        camStreamRef.current.getTracks().forEach((t) => {
          try { t.stop(); } catch {}
        });
        camStreamRef.current = null;
      }
      if (camVideoRef.current) {
        camVideoRef.current.srcObject = null;
      }
      fetch(backendUrl("/api/computer/camera/frame"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image: null, active: false }),
      }).catch(() => {});
      return;
    }

    let cancelled = false;
    let frameTimer: number | null = null;
    let firstCaptureTimer: number | null = null;

    const pushCurrentCamFrame = () => {
      const video = camVideoRef.current;
      if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
      try {
        if (!camCanvasRef.current) {
          camCanvasRef.current = document.createElement("canvas");
        }
        const canvas = camCanvasRef.current;
        const maxW = 512;
        const scale = Math.min(1, maxW / video.videoWidth);
        canvas.width = Math.max(160, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(120, Math.round(video.videoHeight * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.72);
        fetch(backendUrl("/api/computer/camera/frame"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ image: dataUrl, active: true }),
        }).catch(() => {});
      } catch {}
    };

    const startCam = async () => {
      setCameraError("");
      try {
        if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
          throw new Error("Camera capture API unavailable.");
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        camStreamRef.current = stream;
        if (camVideoRef.current) {
          camVideoRef.current.srcObject = stream;
          await camVideoRef.current.play().catch(() => {});
        }
        firstCaptureTimer = window.setTimeout(pushCurrentCamFrame, 420);
        frameTimer = window.setInterval(pushCurrentCamFrame, 1400);
      } catch (err: any) {
        if (!cancelled) {
          setCameraError(err?.message || "Could not open camera (may be busy in another panel).");
        }
      }
    };

    void startCam();

    return () => {
      cancelled = true;
      if (firstCaptureTimer) window.clearTimeout(firstCaptureTimer);
      if (frameTimer) window.clearInterval(frameTimer);
      if (camStreamRef.current) {
        camStreamRef.current.getTracks().forEach((t) => {
          try { t.stop(); } catch {}
        });
        camStreamRef.current = null;
      }
      if (camVideoRef.current) {
        camVideoRef.current.srcObject = null;
      }
    };
  }, [cameraOpen, showCardLayer]);

  const showMultitask = multitask.active && multitask.tasks.length > 0;
  const liveFeatureActive = computerSharing || cameraOpen || recordingDemo || manualCardOpen;
  const showVoiceTurn = !showMultitask && (voiceTurn.active || liveFeatureActive);
  const showOverlayCard = showMultitask || showVoiceTurn;

  useEffect(() => {
    if (showOverlayCard && !cardOn) {
      const raf = window.requestAnimationFrame(() => setCardOn(true));
      return () => window.cancelAnimationFrame(raf);
    }
    return undefined;
  }, [showOverlayCard, cardOn]);
  const doneCount = multitask.tasks.filter((t) => toRowState(t.status) === "done").length;
  const totalCount = multitask.tasks.length;
  const progressRatio = totalCount > 0 ? doneCount / totalCount : 0;
  const hasFailed = multitask.tasks.some((t) => toRowState(t.status) === "failed");
  const finishLabel =
    multitask.outcome === "stopped"
      ? "Stopped"
      : multitask.outcome === "failed" || hasFailed
        ? "Failed"
        : "All done";
  const visibleRows = getVisibleRows(multitask.tasks, defaultTaskAgentName);

  const lastStopTriggerRef = useRef<number>(0);

  const setIgnoreMouse = (ignore: boolean) => {
    const agentApi = (window as any).api?.agent || (window as any).electronAPI?.agent;
    if (typeof agentApi?.setOverlayIgnoreMouse === "function") {
      agentApi.setOverlayIgnoreMouse(ignore);
    }
  };

  const pushCardSize = (width: number, height: number, edge: "top" | "bottom") => {
    const agentApi = (window as any).api?.agent || (window as any).electronAPI?.agent;
    if (typeof agentApi?.setOverlayCardSize === "function") {
      agentApi.setOverlayCardSize({ width, height, edge });
    }
  };

  useEffect(() => {
    if (!showCardLayer || !showOverlayCard) {
      if (layer === "all") {
        setIgnoreMouse(true);
      }
      return;
    }

    const syncRect = () => {
      const card = document.getElementById("ovCard");
      if (!card) return;
      const r = card.getBoundingClientRect();
      const layoutW = Math.max(card.offsetWidth || 0, Math.round(r.width));
      const layoutH = Math.max(card.offsetHeight || 0, Math.round(r.height));
      if (layoutW > 0 && layoutH > 0) {
        pushCardSize(layoutW, layoutH, cardEdge);
      }
    };

    syncRect();
    const raf = window.requestAnimationFrame(syncRect);
    const tLate = window.setTimeout(syncRect, 120);
    const tEnd = window.setTimeout(syncRect, 480);
    let ro: ResizeObserver | null = null;
    const cardEl = document.getElementById("ovCard");
    if (cardEl && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(syncRect);
      ro.observe(cardEl);
    }
    window.addEventListener("resize", syncRect);

    let lastIgnored = true;
    const onMove = (e: MouseEvent) => {
      if (layer !== "all") return;
      const card = document.getElementById("ovCard");
      if (!card) {
        if (!lastIgnored) {
          lastIgnored = true;
          setIgnoreMouse(true);
        }
        return;
      }
      const r = card.getBoundingClientRect();
      const inside =
        e.clientX >= r.left - 8 &&
        e.clientX <= r.right + 8 &&
        e.clientY >= r.top - 8 &&
        e.clientY <= r.bottom + 8;
      const shouldIgnore = !inside;
      if (shouldIgnore !== lastIgnored) {
        lastIgnored = shouldIgnore;
        setIgnoreMouse(shouldIgnore);
      }
    };
    if (layer === "all") {
      window.addEventListener("mousemove", onMove, { passive: true });
    }
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(tLate);
      window.clearTimeout(tEnd);
      if (ro) ro.disconnect();
      window.removeEventListener("resize", syncRect);
      if (layer === "all") {
        window.removeEventListener("mousemove", onMove);
        setIgnoreMouse(true);
      }
    };
  }, [
    layer,
    showCardLayer,
    showOverlayCard,
    cardEdge,
    voiceTurn.command,
    voiceTurn.reply,
    visibleRows.length,
    showMultitask,
    computerSharing,
    cameraOpen,
    cameraError,
    recordingDemo,
    recordedSteps,
    recorderNotice,
    manualCardOpen,
    voiceTurn.state,
  ]);

  const handleToggleShareScreen = async () => {
    if (computerBusy) return;
    setComputerBusy(true);
    try {
      const nextSharing = !computerSharingRef.current;
      const endpoint = nextSharing ? "/api/computer/start" : "/api/computer/stop";
      const body = nextSharing ? JSON.stringify({ permission_granted: true }) : "{}";
      const res = await fetch(backendUrl(endpoint), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.control_mode) {
          setGuideMode(String(data.control_mode).toLowerCase() === "observe");
        }
        computerSharingRef.current = nextSharing;
        setComputerSharing(nextSharing);
        if (!nextSharing) {
          setCuOverlay(null);
        }
        if (nextSharing) {
          showBorder();
          setCardOn(true);
          // Start continuous listening if voice is currently idle
          fetch(backendUrl("/api/voice/wake"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ toggle: false }),
          }).catch(() => {});
        }
      }
    } catch {
      // ignore offline backend
    } finally {
      setComputerBusy(false);
    }
  };

  const handleToggleGuideMode = async () => {
    const nextGuide = !guideMode;
    setGuideMode(nextGuide);
    try {
      await fetch(backendUrl("/api/computer/config"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ control_mode: nextGuide ? "observe" : "assist" }),
      });
    } catch {
      // ignore offline backend
    }
  };

  const handleToggleCamera = () => {
    const next = !cameraOpenRef.current;
    cameraOpenRef.current = next;
    setCameraError("");
    setCameraOpen(next);
    if (next) {
      setCardOn(true);
      fetch(backendUrl("/api/voice/wake"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toggle: false }),
      }).catch(() => {});
    }
    fetch(backendUrl("/api/computer/camera/frame"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: null, active: next }),
    }).catch(() => {});
  };

  const handleToggleRecordDemo = async () => {
    try {
      if (recordingDemoRef.current) {
        const res = await fetch(backendUrl("/api/computer/recorder/stop"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ save: true }),
        });
        recordingDemoRef.current = false;
        setRecordingDemo(false);
        if (res.ok) {
          const data = await res.json();
          const saved = data?.saved_workflow;
          if (saved?.saved) {
            setRecorderNotice(`Saved automation: ${saved.name} (${saved.step_count} steps)`);
          } else {
            setRecorderNotice(`Recording stopped (${Number(data?.step_count || 0)} steps)`);
          }
        }
      } else {
        const res = await fetch(backendUrl("/api/computer/recorder/start"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ objective: voiceTurn.command || lastUserCommandRef.current || "" }),
        });
        if (res.ok) {
          recordingDemoRef.current = true;
          setRecordingDemo(true);
          setRecordedSteps(0);
          setRecorderNotice("");
          showBorder();
          setCardOn(true);
        }
      }
    } catch {
      // ignore offline backend
    }
  };

  const handleAskCamera = async () => {
    const q = cameraPrompt.trim();
    if (!q || cameraAsking) return;
    setCameraAsking(true);
    try {
      let frameUrl: string | undefined;
      const video = camVideoRef.current;
      if (video && video.readyState >= 2 && video.videoWidth > 0) {
        if (!camCanvasRef.current) {
          camCanvasRef.current = document.createElement("canvas");
        }
        const canvas = camCanvasRef.current;
        const scale = Math.min(1, 512 / video.videoWidth);
        canvas.width = Math.max(160, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(120, Math.round(video.videoHeight * scale));
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          frameUrl = canvas.toDataURL("image/jpeg", 0.78);
        }
      }
      setVoiceTurn((prev) => ({
        ...prev,
        active: true,
        state: "THINKING",
        title: "Indra Live Cam",
        command: q,
        reply: "",
      }));
      setCameraPrompt("");
      const res = await fetch(backendUrl("/api/chat"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: q, image: frameUrl || null }),
      });
      if (res.ok) {
        const data = await res.json();
        setVoiceTurn((prev) => ({
          ...prev,
          active: true,
          state: "IDLE",
          title: "Indra Live Cam",
          command: q,
          reply: String(data?.response || "Done."),
        }));
      }
    } catch {
      setVoiceTurn((prev) => ({ ...prev, state: "IDLE", reply: "Failed to query live camera." }));
    } finally {
      setCameraAsking(false);
    }
  };

  const handleEraseOverlayAnnotation = (id: string) => {
    setCuOverlay((prev) =>
      prev
        ? {
            ...prev,
            annotations: (prev.annotations || []).filter((a) => a.id !== id),
          }
        : null
    );
    if (layer === "all") {
      setIgnoreMouse(true);
    }
    fetch(backendUrl("/api/computer/overlay/erase"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    }).catch(() => {});
  };

  const handleClearOverlayInk = () => {
    setCuOverlay((prev) => (prev ? { ...prev, annotations: [] } : null));
    fetch(backendUrl("/api/computer/overlay/clear"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }).catch(() => {});
  };

  const handleAskOverlay = async () => {
    const q = cameraPrompt.trim();
    if (!q || cameraAsking) return;
    setCameraAsking(true);
    try {
      const sharingNow = computerSharingRef.current;
      setVoiceTurn((prev) => ({
        ...prev,
        active: true,
        state: "THINKING",
        title: sharingNow ? `${assistantName} Observing Screen` : assistantName,
        command: q,
        reply: "",
      }));
      setCameraPrompt("");
      const url = sharingNow ? "/api/computer/voice/turn" : "/api/chat";
      const payload = sharingNow
        ? { text: q, modality: "text", speak_reply: false }
        : { message: q };
      const res = await fetch(backendUrl(url), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const data = await res.json();
        const replyText = String(data?.response || data?.description || data?.message || "Done.");
        setVoiceTurn((prev) => ({
          ...prev,
          active: true,
          state: "IDLE",
          command: q,
          reply: replyText,
        }));
      } else {
        const errData = await res.json().catch(() => null);
        setVoiceTurn((prev) => ({
          ...prev,
          active: true,
          state: "IDLE",
          command: q,
          reply: String(errData?.detail || `Command failed (HTTP ${res.status}).`),
        }));
      }
    } catch {
      setVoiceTurn((prev) => ({ ...prev, state: "IDLE", reply: "Failed to run command." }));
    } finally {
      setCameraAsking(false);
    }
  };

  const handleWakeMic = () => {
    fetch(backendUrl("/api/voice/wake"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ toggle: true }),
    }).catch(() => {});
  };

  const handleStop = () => {
    const now = Date.now();
    if (now - lastStopTriggerRef.current < 350) return;
    lastStopTriggerRef.current = now;
    if (clearTimerRef.current) {
      window.clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
    if (borderHideTimerRef.current) {
      window.clearTimeout(borderHideTimerRef.current);
      borderHideTimerRef.current = null;
    }
    if (cardFadeTimerRef.current) {
      window.clearTimeout(cardFadeTimerRef.current);
      cardFadeTimerRef.current = null;
    }
    multitaskActiveRef.current = false;
    multitaskFinishedRef.current = false;
    manualCardOpenRef.current = false;
    setManualCardOpen(false);
    if (computerSharingRef.current) {
      computerSharingRef.current = false;
      setComputerSharing(false);
      fetch(backendUrl("/api/computer/stop"), { method: "POST" }).catch(() => {});
    }
    if (cameraOpenRef.current) {
      cameraOpenRef.current = false;
      setCameraOpen(false);
      fetch(backendUrl("/api/computer/camera/frame"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image: null, active: false }),
      }).catch(() => {});
    }
    if (recordingDemoRef.current) {
      recordingDemoRef.current = false;
      setRecordingDemo(false);
      fetch(backendUrl("/api/computer/recorder/stop"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ save: false }),
      }).catch(() => {});
    }
    if (layer === "all") {
      setIgnoreMouse(true);
    }
    setCardOn(false);
    hideBorder();
    setVoiceTurn((prev) => ({ ...prev, active: false, state: "IDLE", command: "", reply: "" }));
    setMultitask({
      active: false,
      finished: false,
      title: `${assistantName} Multitasking`,
      command: "",
      tasks: [],
    });
    const agentApi = (window as any).api?.agent || (window as any).electronAPI?.agent;
    if (typeof agentApi?.setOverlayCardOpen === "function") {
      agentApi.setOverlayCardOpen(false);
    }
    if (typeof agentApi?.cancel === "function") {
      agentApi.cancel();
    } else {
      fetch(backendUrl("/api/stop"), { method: "POST" }).catch(() => {});
    }
  };

  const voiceBadgeLabel =
    voiceTurn.state === "LISTENING"
      ? "Listening"
      : voiceTurn.state === "SPEAKING"
        ? "Speaking"
        : voiceTurn.state === "THINKING"
          ? "Thinking"
          : voiceTurn.state === "ACTING"
            ? "Active"
            : "Ready";

  const orbPulse = 1 + Math.min(0.24, rms * 0.45);

  return (
    <div
      data-layer={layer}
      style={{
        position: "fixed",
        inset: 0,
        background: "transparent",
        pointerEvents: layer === "border" ? "none" : "auto",
        overflow: "hidden",
      }}
    >
      {showBorderLayer && <OverlayBorder />}

      {/* Desktop Visual Annotations, Live Status Pill & Cursor Vector Layer */}
      {showBorderLayer && cuOverlay && cuOverlay.visible && (() => {
        const dpr = typeof window !== "undefined" && window.devicePixelRatio ? window.devicePixelRatio : 1;
        const isDipLocal = cuOverlay.coord_space === "dip_local";
        const origin = cuOverlayOriginRef.current;
        const toCssX = (v: number) => (isDipLocal ? v : v / dpr - origin.x);
        const toCssY = (v: number) => (isDipLocal ? v : v / dpr - origin.y);
        const toCssR = (r: number) => (isDipLocal ? r : r / dpr);
        const st = cuOverlay.settings;
        const animSpeed = st.animation_speed === "fast" ? "0.4s" : st.animation_speed === "slow" ? "1.6s" : "0.9s";
        const posStyle: CSSProperties =
          st.position === "top_left"
            ? { top: 20, left: 20 }
            : st.position === "top_right"
              ? { top: 20, right: 20 }
              : st.position === "bottom_left"
                ? { bottom: 24, left: 20 }
                : st.position === "top"
                  ? { top: 20, left: "50%", transform: "translateX(-50%)" }
                  : st.position === "bottom"
                    ? { bottom: 24, left: "50%", transform: "translateX(-50%)" }
                    : { bottom: 24, right: 20 };

        return (
          <div
            style={{
              position: "fixed",
              inset: 0,
              pointerEvents: st.click_through ? "none" : "auto",
              opacity: st.opacity,
            }}
          >
            {st.show_annotations && (
              <svg style={{ position: "fixed", inset: 0, width: "100vw", height: "100vh", pointerEvents: "none" }}>
                <defs>
                  <marker id="cu-arrow-head" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto">
                    <polygon points="0 0, 10 3.5, 0 7" fill={st.accent_color} />
                  </marker>
                </defs>

                {cuOverlay.cursor?.active && (() => {
                  const cx = toCssX(cuOverlay.cursor.x);
                  const cy = toCssY(cuOverlay.cursor.y);
                  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return null;
                  const tx = typeof cuOverlay.cursor.target_x === "number" ? toCssX(cuOverlay.cursor.target_x) : null;
                  const ty = typeof cuOverlay.cursor.target_y === "number" ? toCssY(cuOverlay.cursor.target_y) : null;
                  const hasTarget = tx !== null && ty !== null && Number.isFinite(tx) && Number.isFinite(ty);
                  const rSize = Math.max(8, Math.min(80, (st.cursor_indicator_size || 20) / 2));
                  return (
                    <g>
                      {hasTarget && (cx !== tx || cy !== ty) && (
                        <line x1={cx} y1={cy} x2={tx} y2={ty} stroke={st.accent_color} strokeWidth={2} strokeDasharray="6 4" />
                      )}
                      <circle cx={cx} cy={cy} r={rSize} fill="none" stroke={st.accent_color} strokeWidth={2.5} />
                      <circle cx={cx} cy={cy} r={3.5} fill="#ef4444" />
                    </g>
                  );
                })()}

                {(cuOverlay.annotations || []).map((ann) => {
                  const x1 = toCssX(ann.x1);
                  const y1 = toCssY(ann.y1);
                  const x2 = typeof ann.x2 === "number" ? toCssX(ann.x2) : x1;
                  const y2 = typeof ann.y2 === "number" ? toCssY(ann.y2) : y1;
                  if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) {
                    return null;
                  }
                  const col = ann.color || st.accent_color;
                  const rawRad = toCssR(ann.radius || 28);
                  const rad = Number.isFinite(rawRad) ? Math.max(4, Math.min(200, rawRad)) : 28;

                  if (ann.kind === "rect" || ann.kind === "highlight") {
                    const rw = Math.max(8, x2 - x1);
                    const rh = Math.max(8, y2 - y1);
                    return (
                      <g key={ann.id}>
                        <rect
                          x={x1}
                          y={y1}
                          width={rw}
                          height={rh}
                          rx={6}
                          fill={`${col}22`}
                          stroke={col}
                          strokeWidth={2.5}
                          style={{ transition: `all ${animSpeed} ease` }}
                        />
                        {ann.label && (
                          <g transform={`translate(${x1}, ${Math.max(24, y1 - 10)})`}>
                            <rect x={0} y={-22} width={Math.min(280, ann.label.length * 8 + 16)} height={22} rx={6} fill={st.bg_color} />
                            <text x={8} y={-7} fill={st.text_color} fontSize={st.font_size} fontWeight={600}>
                              {ann.label}
                            </text>
                          </g>
                        )}
                      </g>
                    );
                  }

                  if (ann.kind === "circle" || ann.kind === "click") {
                    return (
                      <g key={ann.id}>
                        <circle
                          cx={x1}
                          cy={y1}
                          r={rad}
                          fill={`${col}18`}
                          stroke={col}
                          strokeWidth={ann.kind === "click" ? 3 : 2.5}
                        />
                        {typeof ann.step_num === "number" && (
                          <g transform={`translate(${x1 + rad * 0.72}, ${y1 - rad * 0.72})`}>
                            <circle cx={0} cy={0} r={11} fill={col} />
                            <text x={0} y={4} textAnchor="middle" fill="#fff" fontSize={11} fontWeight={700}>
                              {ann.step_num}
                            </text>
                          </g>
                        )}
                      </g>
                    );
                  }

                  if (ann.kind === "arrow" || ann.kind === "drag") {
                    return (
                      <g key={ann.id}>
                        <line
                          x1={x1}
                          y1={y1}
                          x2={x2}
                          y2={y2}
                          stroke={col}
                          strokeWidth={3}
                          strokeDasharray={ann.kind === "drag" ? "6 4" : undefined}
                          markerEnd="url(#cu-arrow-head)"
                        />
                        {ann.label && (
                          <g transform={`translate(${x1}, ${Math.max(24, y1 - 8)})`}>
                            <rect x={0} y={-22} width={Math.min(280, ann.label.length * 8 + 18)} height={22} rx={6} fill={st.bg_color} />
                            <text x={9} y={-7} fill={st.text_color} fontSize={st.font_size} fontWeight={600}>
                              {ann.label}
                            </text>
                          </g>
                        )}
                      </g>
                    );
                  }

                  if (ann.kind === "underline") {
                    return <line key={ann.id} x1={x1} y1={y1} x2={x2} y2={y2} stroke={col} strokeWidth={3} />;
                  }

                  if (ann.kind === "text" && ann.label) {
                    return (
                      <g key={ann.id} transform={`translate(${x1}, ${y1})`}>
                        <rect x={0} y={0} width={Math.min(340, ann.label.length * 8 + 20)} height={st.font_size + 14} rx={8} fill={st.bg_color} stroke={col} strokeWidth={1.5} />
                        <text x={10} y={st.font_size + 3} fill={st.text_color} fontSize={st.font_size} fontWeight={600}>
                          {ann.label}
                        </text>
                      </g>
                    );
                  }

                  if (ann.kind === "ellipse") {
                    const rw = Math.max(8, x2 - x1);
                    const rh = Math.max(8, y2 - y1);
                    return (
                      <g key={ann.id}>
                        <ellipse
                          cx={x1 + rw / 2}
                          cy={y1 + rh / 2}
                          rx={rw / 2}
                          ry={rh / 2}
                          fill={`${col}18`}
                          stroke={col}
                          strokeWidth={2.5}
                          style={{ transition: `all ${animSpeed} ease` }}
                        />
                        {ann.label && (
                          <g transform={`translate(${x1}, ${Math.max(24, y1 - 10)})`}>
                            <rect x={0} y={-22} width={Math.min(280, ann.label.length * 8 + 16)} height={22} rx={6} fill={st.bg_color} />
                            <text x={8} y={-7} fill={st.text_color} fontSize={st.font_size} fontWeight={600}>
                              {ann.label}
                            </text>
                          </g>
                        )}
                      </g>
                    );
                  }

                  if ((ann.kind === "stroke" || ann.kind === "pen" || ann.kind === "marker") && Array.isArray(ann.points) && ann.points.length >= 2) {
                    const ptsAttr = ann.points
                      .map((pt) => `${toCssX(pt[0])},${toCssY(pt[1])}`)
                      .join(" ");
                    const sw = Math.max(2, Math.min(24, Number(ann.radius || (ann.kind === "marker" ? 14 : 4))));
                    return (
                      <polyline
                        key={ann.id}
                        points={ptsAttr}
                        fill="none"
                        stroke={col}
                        strokeWidth={sw}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        opacity={ann.kind === "marker" ? 0.38 : 0.92}
                      />
                    );
                  }

                  if (ann.kind === "step") {
                    const stepNum = typeof ann.step_num === "number" ? ann.step_num : 1;
                    return (
                      <g key={ann.id} transform={`translate(${x1}, ${y1})`}>
                        <circle cx={0} cy={0} r={14} fill={col} stroke="#ffffff" strokeWidth={2} />
                        <text x={0} y={4.5} textAnchor="middle" fill="#ffffff" fontSize={12} fontWeight={700}>
                          {stepNum}
                        </text>
                        {ann.label && (
                          <g transform="translate(20, -12)">
                            <rect x={0} y={0} width={Math.min(280, ann.label.length * 8 + 18)} height={24} rx={6} fill={st.bg_color} stroke={col} strokeWidth={1.2} />
                            <text x={9} y={16} fill={st.text_color} fontSize={st.font_size} fontWeight={600}>
                              {ann.label}
                            </text>
                          </g>
                        )}
                      </g>
                    );
                  }

                  return null;
                })}
              </svg>
            )}

            {st.show_annotations && (cuOverlay.annotations || [])
              .filter((ann) => (ann.kind === "answer" || ann.kind === "card") && ann.label)
              .map((ann) => {
                const ax = toCssX(ann.x1);
                const ay = toCssY(ann.y1);
                const safeX = Number.isFinite(ax) ? Math.max(24, Math.min(typeof window !== "undefined" ? window.innerWidth - 380 : 900, ax)) : 48;
                const safeY = Number.isFinite(ay) ? Math.max(24, Math.min(typeof window !== "undefined" ? window.innerHeight - 260 : 600, ay)) : 72;
                const col = ann.color || st.accent_color;
                return (
                    <div
                      key={`card-${ann.id}`}
                      onMouseEnter={() => { if (layer === "all") setIgnoreMouse(false); }}
                      onMouseLeave={() => { if (layer === "all") setIgnoreMouse(true); }}
                      style={{
                        position: "fixed",
                        left: `${safeX}px`,
                        top: `${safeY}px`,
                        maxWidth: ann.kind === "answer" ? "440px" : "300px",
                        maxHeight: "340px",
                        overflowY: "auto",
                        background: "rgba(15, 23, 42, 0.92)",
                        backdropFilter: "blur(14px)",
                        color: st.text_color || "#f8fafc",
                        border: `1.5px solid ${col}`,
                        borderRadius: "14px",
                        padding: "10px 34px 12px 14px",
                        fontSize: `${Math.max(12, st.font_size)}px`,
                        lineHeight: 1.48,
                        whiteSpace: "pre-wrap",
                        boxShadow: "0 14px 36px rgba(0, 0, 0, 0.36)",
                        zIndex: 4,
                        pointerEvents: "auto",
                        fontFamily: "'Segoe UI', Inter, system-ui, sans-serif",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => handleEraseOverlayAnnotation(ann.id)}
                        title="Dismiss"
                        style={{
                          position: "absolute",
                          top: "6px",
                          right: "6px",
                          width: "20px",
                          height: "20px",
                          borderRadius: "999px",
                          border: "1px solid rgba(255,255,255,0.22)",
                          background: "rgba(255,255,255,0.1)",
                          color: "#e2e8f0",
                          display: "grid",
                          placeItems: "center",
                          cursor: "pointer",
                        }}
                      >
                        <X size={11} />
                      </button>
                      {ann.label}
                    </div>
                );
              })}

            {st.show_status && cuOverlay.status !== "stopped" && (
              <div
                style={{
                  position: "fixed",
                  ...posStyle,
                  background: st.bg_color,
                  color: st.text_color,
                  fontSize: `${st.font_size}px`,
                  padding: "7px 14px",
                  borderRadius: "999px",
                  border: `1px solid ${st.accent_color}`,
                  boxShadow: "0 8px 24px rgba(0,0,0,0.28)",
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  pointerEvents: st.click_through ? "none" : "auto",
                  fontFamily: "'Segoe UI', Inter, system-ui, sans-serif",
                }}
              >
                <span style={{ width: 8, height: 8, borderRadius: "50%", background: st.accent_color, display: "inline-block" }} />
                <strong>{cuOverlay.status_label}</strong>
                {cuOverlay.status_detail && <span style={{ opacity: 0.78 }}>{cuOverlay.status_detail}</span>}
                {!st.click_through && (
                  <button
                    type="button"
                    onClick={() => fetch(backendUrl("/api/computer/overlay/clear"), { method: "POST" }).catch(() => {})}
                    style={{
                      marginLeft: 6,
                      padding: "2px 8px",
                      borderRadius: "999px",
                      border: "1px solid rgba(255,255,255,0.3)",
                      background: "rgba(255,255,255,0.12)",
                      color: st.text_color,
                      fontSize: "11px",
                      cursor: "pointer",
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* Unified Frosted Glass Bottom-Centre Card for Voice Turns & Multitasking */}
      {showCardLayer && showOverlayCard && (
        <div
          className={`ov-card${cardOn ? " on" : ""}${layer === "card" ? " standalone" : ""}`}
          id="ovCard"
          role="status"
          aria-live="polite"
          data-edge={cardEdge === "top" ? "top" : undefined}
          style={{ pointerEvents: "auto" }}
          onMouseEnter={() => { if (layer === "all") setIgnoreMouse(false); }}
          onMouseLeave={() => { if (layer === "all") setIgnoreMouse(true); }}
        >
          {showMultitask ? (
            <>
              <div className="ov-hd">
                <div className="ov-orb" />
                <div className="ov-hi">
                  <b>{multitask.title || `${assistantName} Multitasking`}</b>
                  <small>{multitask.command || "Executing tasks in sequence..."}</small>
                </div>
                {multitask.finished ? (
                  <span className="ov-done">{finishLabel}</span>
                ) : (
                  <span className="ov-count">{doneCount} / {totalCount}</span>
                )}
                <button
                  className="ov-stop"
                  type="button"
                  style={{ pointerEvents: "auto" }}
                  onMouseEnter={() => setIgnoreMouse(false)}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    handleStop();
                  }}
                  onClick={handleStop}
                >
                  Stop
                </button>
              </div>
              <div className="ov-pg">
                <i style={{ "--p": progressRatio } as CSSProperties} />
              </div>
              <ol className="ov-list">
                {visibleRows.map((row) => (
                  <li className="ov-row" key={row.key} data-state={row.state}>
                    <span className="ov-check">
                      <i className="ov-spin" />
                      <span className="ov-tick">
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="m7 12.5 3.2 3.2L17 9" />
                        </svg>
                      </span>
                    </span>
                    <div className="ov-label">
                      <b>{row.title}</b>
                      <small>{row.agentName}</small>
                    </div>
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <>
              <div className="ov-hd">
                <motion.div
                  className="ov-orb"
                  animate={{ scale: voiceTurn.state === "LISTENING" ? orbPulse : 1 }}
                  transition={{ type: "spring", stiffness: 280, damping: 20 }}
                />
                <div className="ov-hi">
                  <b>
                    {voiceTurn.active
                      ? voiceTurn.title
                      : cameraOpen
                        ? `${assistantName} Live Cam`
                        : recordingDemo
                          ? "Recording Automation"
                          : computerSharing
                            ? `${assistantName} Observing Screen`
                            : voiceTurn.title}
                  </b>
                  <small>
                    {voiceTurn.command ||
                      (cameraOpen
                        ? "Point your camera & ask by voice or below..."
                        : recordingDemo
                          ? `Capturing desktop demo (${recordedSteps} steps)...`
                          : computerSharing
                            ? "Screen shared live — stays active until Stop"
                            : "Say a command or ask anything...")}
                  </small>
                </div>
                <span className="ov-count">
                  {voiceTurn.active ? voiceBadgeLabel : computerSharing ? "Screen Live" : cameraOpen ? "Cam Live" : recordingDemo ? `Rec ${recordedSteps}` : "Ready"}
                </span>
                <button
                  className="ov-stop"
                  type="button"
                  style={{ pointerEvents: "auto" }}
                  onMouseEnter={() => setIgnoreMouse(false)}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    handleStop();
                  }}
                  onClick={handleStop}
                >
                  Stop
                </button>
              </div>
              <div className="ov-tools">
                <button
                  type="button"
                  className={`ov-pill${computerSharing ? " active-green" : ""}`}
                  disabled={computerBusy}
                  onClick={handleToggleShareScreen}
                >
                  <Monitor size={12} />
                  <span>{computerSharing ? "Sharing Screen" : "Share Screen"}</span>
                </button>
                {computerSharing && (
                  <button
                    type="button"
                    className={`ov-pill${guideMode ? " active-blue" : ""}`}
                    onClick={handleToggleGuideMode}
                    title={
                      guideMode
                        ? "Mode: Guide (Indra only draws circles, arrows & answer cards — click to allow clicking/typing)"
                        : "Mode: Operate (Indra moves cursor, clicks & types live — click to switch to Guide-only)"
                    }
                  >
                    {guideMode ? <Eye size={12} /> : <MousePointer size={12} />}
                    <span>{guideMode ? "Mode: Guide" : "Mode: Operate"}</span>
                  </button>
                )}
                {computerSharing && (cuOverlay?.annotations?.length ?? 0) > 0 && (
                  <button
                    type="button"
                    className="ov-pill"
                    onClick={handleClearOverlayInk}
                    title="Clear all Freefall drawings and answer cards on desktop"
                  >
                    <X size={12} />
                    <span>Clear Ink</span>
                  </button>
                )}
                <button
                  type="button"
                  className={`ov-pill${cameraOpen ? " active-blue" : ""}`}
                  onClick={handleToggleCamera}
                >
                  <Camera size={12} />
                  <span>{cameraOpen ? "Cam On" : "Camera"}</span>
                </button>
                <button
                  type="button"
                  className={`ov-pill${recordingDemo ? " active-red" : ""}`}
                  onClick={handleToggleRecordDemo}
                >
                  {recordingDemo ? <Square size={11} /> : <Play size={11} />}
                  <span>{recordingDemo ? `Save Auto (${recordedSteps})` : "Record Demo"}</span>
                </button>
                <button
                  type="button"
                  className={`ov-pill${voiceTurn.state === "LISTENING" ? " active-blue" : voiceTurn.active ? " active-green" : ""}`}
                  onClick={handleWakeMic}
                  title={voiceTurn.state === "LISTENING" ? "Listening continuously — click to pause mic" : "Click to start listening"}
                >
                  <Mic size={12} />
                  <span>
                    {voiceTurn.state === "LISTENING"
                      ? "Listening..."
                      : voiceTurn.state === "SPEAKING"
                        ? "Speaking"
                        : voiceTurn.state === "THINKING" || voiceTurn.state === "ACTING"
                          ? "Busy"
                          : "Mic"}
                  </span>
                </button>
              </div>
              {!cameraOpen && (computerSharing || recordingDemo || manualCardOpen) && (
                <div className="ov-cam-ask" style={{ marginTop: 8 }}>
                  <input
                    type="text"
                    value={cameraPrompt}
                    onChange={(e) => setCameraPrompt(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleAskOverlay();
                      }
                    }}
                    placeholder="Speak or type next command for Indra..."
                  />
                  <button
                    type="button"
                    disabled={cameraAsking || !cameraPrompt.trim()}
                    onClick={() => void handleAskOverlay()}
                  >
                    <Send size={12} />
                    <span>{cameraAsking ? "..." : "Send"}</span>
                  </button>
                </div>
              )}
              {cameraOpen && (
                <div className="ov-cam-box">
                  <div className="ov-cam-feed">
                    {cameraError ? (
                      <div className="ov-cam-err">{cameraError}</div>
                    ) : (
                      <video ref={camVideoRef} autoPlay playsInline muted />
                    )}
                    <span className="ov-cam-badge">
                      <Eye size={10} /> LIVE
                    </span>
                    <button
                      type="button"
                      className="ov-cam-close"
                      onClick={handleToggleCamera}
                      title="Close camera"
                    >
                      <X size={11} />
                    </button>
                  </div>
                  <div className="ov-cam-ask">
                    <input
                      type="text"
                      value={cameraPrompt}
                      onChange={(e) => setCameraPrompt(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleAskCamera();
                        }
                      }}
                      placeholder="Show camera to Indra and ask anything..."
                    />
                    <button
                      type="button"
                      disabled={cameraAsking || !cameraPrompt.trim()}
                      onClick={() => void handleAskCamera()}
                    >
                      <Send size={12} />
                      <span>{cameraAsking ? "..." : "Ask"}</span>
                    </button>
                  </div>
                </div>
              )}
              {recorderNotice && <div className="ov-rec-notice">{recorderNotice}</div>}
              <div className="ov-pg">
                <i
                  style={
                    {
                      "--p":
                        voiceTurn.state === "LISTENING"
                          ? Math.max(0.18, Math.min(1, 0.25 + rms * 1.4))
                          : 1,
                    } as CSSProperties
                  }
                />
              </div>
              {voiceTurn.reply && (
                <div className="ov-reply-preview">{voiceTurn.reply}</div>
              )}
            </>
          )}
        </div>
      )}

      <style>{`
        :root{--ease:cubic-bezier(.2,.8,.2,1);
         --ov-c1:#FF9F0A;--ov-c2:#FF375F;--ov-c3:#BF5AF2;--ov-c4:#5E5CE6;--ov-c5:#0A84FF;--ov-c6:#64D2FF;--ov-c7:#30D158}
        @keyframes ov-rot{to{transform:rotate(360deg)}}
        .ov-card{position:fixed;left:var(--ov-cx,50%);bottom:var(--ov-bottom,64px);translate:-50% 0;
         width:min(680px,calc(100vw - 80px));padding:14px 16px;border-radius:26px;color:#1D1B2E;
         font:13.5px/1.3 "Segoe UI Variable","Segoe UI",-apple-system,Inter,system-ui,sans-serif;
         background:linear-gradient(135deg,rgba(255,255,255,.74),rgba(255,255,255,.5));
         -webkit-backdrop-filter:blur(26px) saturate(200%) brightness(1.04);backdrop-filter:blur(26px) saturate(200%) brightness(1.04);
         border:1px solid rgba(255,255,255,.75);
         box-shadow:0 20px 50px rgba(30,20,80,.22),0 2px 6px rgba(30,20,80,.08),inset 0 1.5px 0 rgba(255,255,255,.95),inset 0 -1px 0 rgba(255,255,255,.35),inset 0 0 24px rgba(255,255,255,.28);
         opacity:0;transform:translateY(18px) scale(.96);transition:opacity .45s var(--ease),transform .45s var(--ease)}
        .ov-card.standalone{left:50%;bottom:20px;width:min(680px,calc(100vw - 44px))}
        .ov-card.standalone[data-edge="top"]{bottom:auto;top:16px}
        .ov-card.on{opacity:1;transform:none}
        .ov-card[data-edge="top"]{bottom:auto;top:var(--ov-top,24px);transform:translateY(-18px) scale(.96)}
        .ov-card[data-edge="top"].on{transform:none}
        .ov-card::after{content:"";position:absolute;inset:0;z-index:-1;border-radius:inherit;pointer-events:none;background:linear-gradient(110deg,rgba(255,255,255,.55),transparent 38%)}
        .ov-hd{display:flex;align-items:center;gap:12px}
        .ov-orb{position:relative;width:36px;height:36px;border-radius:50%;flex:none;
         background:conic-gradient(var(--ov-c1),var(--ov-c2),var(--ov-c3),var(--ov-c4),var(--ov-c5),var(--ov-c6),var(--ov-c1));
         box-shadow:inset 0 0 0 2px rgba(255,255,255,.55),0 4px 14px rgba(191,90,242,.45);animation:ov-rot 5s linear infinite}
        .ov-orb::after{content:"";position:absolute;inset:6px;border-radius:50%;background:rgba(255,255,255,.4)}
        .ov-hi{flex:1;min-width:0}
        .ov-hi b{display:block;font-size:15px;font-weight:600}
        .ov-hi small{display:block;margin-top:2px;font-size:12px;color:#5B5775;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .ov-count{padding:4px 10px;border-radius:999px;background:rgba(94,92,230,.12);color:#4B49C9;font-size:12px;font-weight:600}
        .ov-done{color:#1B7F3A;font-size:12px;font-weight:600}
        .ov-stop{padding:6px 14px;border:1px solid rgba(255,255,255,.85);border-radius:999px;background:rgba(255,255,255,.6);font:600 12px inherit;color:#3A3652;cursor:pointer}
        .ov-stop:focus-visible{outline:2px solid #5E5CE6;outline-offset:2px}
        .ov-pg{height:4px;margin:10px 0 8px;border-radius:2px;background:rgba(40,30,90,.1);overflow:hidden}
        .ov-pg i{display:block;height:100%;transform-origin:left;transform:scaleX(var(--p,0));transition:transform .5s var(--ease);
         background:linear-gradient(90deg,var(--ov-c1),var(--ov-c2),var(--ov-c3),var(--ov-c4),var(--ov-c5))}
        .ov-list{list-style:none;margin:0;padding:0}
        .ov-row{display:flex;align-items:center;gap:12px;padding:6px 10px;border-radius:12px;background:transparent;transition:background .25s}
        .ov-row[data-state="active"]{background:rgba(255,255,255,.6)}
        .ov-label{flex:1;display:flex;align-items:center;justify-content:space-between;gap:12px;opacity:.45;transition:opacity .3s}
        .ov-row[data-state="active"] .ov-label,.ov-row[data-state="done"] .ov-label{opacity:1}
        .ov-label b{font-size:13.5px;font-weight:500;color:#1D1B2E}
        .ov-label small{font-size:12px;color:#5B5775}
        .ov-check{position:relative;width:22px;height:22px;flex:none;border-radius:50%;border:1.5px solid rgba(60,50,100,.28)}
        .ov-spin{position:absolute;inset:-1.5px;border-radius:50%;border:2.5px solid rgba(94,92,230,.22);border-top-color:#5E5CE6;opacity:0}
        .ov-row[data-state="active"] .ov-spin{opacity:1;animation:ov-rot .8s linear infinite}
        .ov-tick{position:absolute;inset:-1.5px;border-radius:50%;background:#22A04B;display:grid;place-items:center;opacity:0;transform:scale(.3)}
        .ov-tick svg{width:14px;height:14px;fill:none;stroke:#fff;stroke-width:2.6;stroke-linecap:round;stroke-linejoin:round}
        .ov-row[data-state="done"] .ov-tick{animation:ov-pop .45s cubic-bezier(.3,1.5,.5,1) forwards}
        .ov-row[data-state="failed"] .ov-tick{background:#FF375F;animation:ov-pop .45s cubic-bezier(.3,1.5,.5,1) forwards}
        .ov-row[data-state="failed"] .ov-tick path{d:path("M12 7v6M12 16.5v.01")}
        .ov-row[data-state="skipped"] .ov-label{opacity:.35}
        .ov-reply-preview{margin-top:4px;padding:8px 10px;border-radius:12px;background:rgba(255,255,255,.48);font-size:13px;line-height:1.4;color:#272440;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
        .ov-tools{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:8px}
        .ov-pill{display:inline-flex;align-items:center;gap:5px;padding:5px 10px;border-radius:999px;border:1px solid rgba(40,30,90,.14);background:rgba(255,255,255,.68);color:#272440;font:600 11.5px inherit;cursor:pointer;transition:all .2s}
        .ov-pill:hover{background:rgba(255,255,255,.92)}
        .ov-pill:disabled{opacity:.55;cursor:wait}
        .ov-pill.active-green{background:rgba(16,185,129,.18);border-color:rgba(16,185,129,.45);color:#047857}
        .ov-pill.active-blue{background:rgba(14,165,233,.18);border-color:rgba(14,165,233,.45);color:#0369a1}
        .ov-pill.active-red{background:rgba(239,68,68,.16);border-color:rgba(239,68,68,.45);color:#b91c1c}
        .ov-cam-box{display:flex;align-items:center;gap:10px;margin-top:8px;padding:8px;border-radius:14px;background:rgba(15,23,42,.08);border:1px solid rgba(255,255,255,.65)}
        .ov-cam-feed{position:relative;width:128px;height:82px;border-radius:10px;overflow:hidden;background:#0f172a;flex:none;display:flex;align-items:center;justify-content:center}
        .ov-cam-feed video{width:100%;height:100%;object-fit:cover;transform:scaleX(-1)}
        .ov-cam-badge{position:absolute;top:5px;left:5px;display:inline-flex;align-items:center;gap:3px;padding:2px 6px;border-radius:999px;background:rgba(15,23,42,.72);color:#38bdf8;font-size:9px;font-weight:700}
        .ov-cam-close{position:absolute;top:5px;right:5px;width:18px;height:18px;border:none;border-radius:999px;background:rgba(15,23,42,.72);color:#f8fafc;display:grid;place-items:center;cursor:pointer}
        .ov-cam-err{padding:6px;font-size:10.5px;line-height:1.25;text-align:center;color:#fca5a5}
        .ov-cam-ask{flex:1;min-width:0;display:flex;align-items:center;gap:6px}
        .ov-cam-ask input{flex:1;min-width:0;padding:7px 10px;border-radius:10px;border:1px solid rgba(40,30,90,.16);background:rgba(255,255,255,.85);font:12px inherit;color:#1D1B2E;outline:none}
        .ov-cam-ask button{display:inline-flex;align-items:center;gap:4px;padding:7px 11px;border-radius:10px;border:none;background:#0ea5e9;color:#fff;font:600 11.5px inherit;cursor:pointer}
        .ov-cam-ask button:disabled{opacity:.5;cursor:default}
        .ov-rec-notice{margin-top:6px;padding:5px 10px;border-radius:10px;background:rgba(16,185,129,.16);color:#065f46;font-size:11.5px;font-weight:600}
        @keyframes ov-pop{0%{opacity:0;transform:scale(.3)}60%{opacity:1;transform:scale(1.18)}100%{opacity:1;transform:scale(1)}}
        html[data-motion="reduced"] .ov-orb,html[data-motion="reduced"] .ov-spin{animation:none}
      `}</style>
    </div>
  );
}
