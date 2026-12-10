import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import { motion } from "framer-motion";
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
          cardEnterRafRef.current = window.requestAnimationFrame(() => {
            setCardOn(true);
            cardEnterRafRef.current = null;
          });
        } else {
          setVoiceTurn((prev) => ({ ...prev, active: false, state: "IDLE" }));
          if (!multitaskActiveRef.current) {
            if (cardFadeTimerRef.current) window.clearTimeout(cardFadeTimerRef.current);
            cardFadeTimerRef.current = window.setTimeout(() => {
              setCardOn(false);
              cardFadeTimerRef.current = null;
            }, 220);
            if (borderHideTimerRef.current) window.clearTimeout(borderHideTimerRef.current);
            borderHideTimerRef.current = window.setTimeout(() => {
              if (!multitaskActiveRef.current) {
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

      if (data.type === "overlay_layout" && data.vars) {
        for (const [k, v] of Object.entries(data.vars)) {
          if (typeof v === "string") {
            document.documentElement.style.setProperty(k, v);
          }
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
      hideBorder();
      if ((window as any).__ovAudit) delete (window as any).__ovAudit;
    };
  }, [assistantName, showBorderLayer]);

  const showMultitask = multitask.active && multitask.tasks.length > 0;
  const showVoiceTurn = !showMultitask && voiceTurn.active;
  const showOverlayCard = showMultitask || showVoiceTurn;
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
  }, [layer, showCardLayer, showOverlayCard, cardEdge, voiceTurn.command, voiceTurn.reply, visibleRows.length, showMultitask]);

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
                  <b>{voiceTurn.title}</b>
                  <small>{voiceTurn.command || "Say a command or ask anything..."}</small>
                </div>
                <span className="ov-count">{voiceBadgeLabel}</span>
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
        @keyframes ov-pop{0%{opacity:0;transform:scale(.3)}60%{opacity:1;transform:scale(1.18)}100%{opacity:1;transform:scale(1)}}
        html[data-motion="reduced"] .ov-orb,html[data-motion="reduced"] .ov-spin{animation:none}
      `}</style>
    </div>
  );
}
