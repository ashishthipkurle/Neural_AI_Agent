import React, { useState, useEffect } from "react";
import { Cpu, Wifi, Clock, Minus, Square, X, Activity, Settings, Monitor } from "lucide-react";
import type { AIState, SystemStats, AgentId } from "../types/neural";
import { AGENTS } from "../types/neural";
import { SutraLogo } from "./SutraLogo";

const formatClock = () =>
  new Date().toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

/** Isolated 1s clock widget so clock updates never re-render App or CodeEditorView */
const TopBarClock: React.FC = React.memo(() => {
  const [clock, setClock] = useState(formatClock);
  useEffect(() => {
    const tick = () => {
      if (!document.hidden) setClock(formatClock());
    };
    const timer = setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  return <span>{clock}</span>;
});

interface TopBarProps {
  aiState: AIState;
  stats: SystemStats;
  accentRgb: [number, number, number];
  activeAgent?: AgentId;
  onOpenSettings?: () => void;
  onMinimize?: () => void;
  onMaximize?: () => void;
  onClose?: () => void;
}

export default function TopBar({
  aiState,
  stats,
  accentRgb,
  activeAgent,
  onOpenSettings,
  onMinimize,
  onMaximize,
  onClose,
}: TopBarProps) {
  // Status dot and label configuration
  const getStatusConfig = () => {
    switch (aiState) {
      case "listening":
        return {
          label: "Listening",
          dotColor: "rgb(56, 189, 248)", // sky
          pulse: true,
          blink: false,
        };
      case "thinking":
        return {
          label: "Thinking",
          dotColor: "rgb(251, 191, 36)", // amber
          pulse: false,
          blink: true,
        };
      case "working":
        return {
          label: "Working",
          dotColor: "rgb(245, 158, 11)", // amber-500
          pulse: false,
          blink: true,
        };
      case "speaking":
        return {
          label: "Responding",
          dotColor: `rgb(${accentRgb.join(",")})`,
          pulse: true,
          blink: false,
        };
      case "idle":
      default:
        return {
          label: "Idle",
          dotColor: "rgb(52, 211, 153)", // emerald
          pulse: false,
          blink: false,
        };
    }
  };

  const statusConfig = getStatusConfig();

  // Mini CPU arc calculation (0 to 100%)
  const cpuPercent = Math.min(100, Math.max(0, stats.cpu));
  const radius = 6;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (cpuPercent / 100) * circumference;

  return (
    <header className="h-[52px] fixed top-0 left-0 right-0 z-50 flex items-center justify-between px-4 drag-region bg-transparent">
      {/* Left: Brand mark & Wordmark */}
      <div className="flex items-center gap-2.5">
        <SutraLogo className="w-6 h-6 shrink-0 select-none" />

        <span className="font-serif text-lg tracking-wide text-[#16151f] font-normal">
          Sutra
        </span>

        {activeAgent && activeAgent !== "general" && AGENTS[activeAgent] && (
          <div className="flex items-center gap-1.5 pl-2.5 border-l border-[rgba(22,21,40,0.12)] no-drag">
            <span
              className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full shadow-xs"
              style={{
                backgroundColor: `rgba(${accentRgb.join(",")}, 0.14)`,
                color: `rgb(${accentRgb.join(",")})`,
                boxShadow: `0 0 0 1px rgba(${accentRgb.join(",")}, 0.3)`,
              }}
            >
              {AGENTS[activeAgent].name}
            </span>
          </div>
        )}

        {/* Telemetry Chips: CPU % and Status */}
        <div className="flex items-center gap-2 ml-4 no-drag">
          {/* CPU chip */}
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/70 border border-[rgba(22,21,40,0.08)] shadow-sm text-xs font-mono text-[#16151f]/80">
            {/* Mini circular gauge */}
            <svg width="16" height="16" className="-rotate-90">
              <circle
                cx="8"
                cy="8"
                r={radius}
                className="stroke-[rgba(22,21,40,0.12)]"
                strokeWidth="2"
                fill="none"
              />
              <circle
                cx="8"
                cy="8"
                r={radius}
                stroke={`rgb(${accentRgb.join(",")})`}
                strokeWidth="2"
                fill="none"
                strokeDasharray={circumference}
                strokeDashoffset={strokeDashoffset}
                strokeLinecap="round"
              />
            </svg>
            <span>CPU {stats.cpu}%</span>
          </div>

          {/* Status chip */}
          <div className="flex items-center gap-2 px-2.5 py-1 rounded-full bg-white/70 border border-[rgba(22,21,40,0.08)] shadow-sm text-xs font-mono text-[#16151f]/80">
            <span className="relative flex h-2 w-2">
              {statusConfig.pulse && (
                <span
                  className="animate-ping absolute inline-flex h-full w-full rounded-full opacity-75"
                  style={{ backgroundColor: statusConfig.dotColor }}
                />
              )}
              <span
                className={`relative inline-flex rounded-full h-2 w-2 ${
                  statusConfig.blink ? "animate-status-blink" : ""
                }`}
                style={{ backgroundColor: statusConfig.dotColor }}
              />
            </span>
            <span className="font-medium">{statusConfig.label}</span>
          </div>
        </div>
      </div>

      {/* Right: Latency, Clock, Window Controls */}
      <div className="flex items-center gap-3 no-drag">
        {/* Latency chip */}
        <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/70 border border-[rgba(22,21,40,0.08)] shadow-sm text-xs font-mono text-[#6d6b80]">
          <Wifi size={12} className="text-[#6d6b80]" />
          <span>{stats.latency}ms</span>
        </div>

        {/* Clock chip */}
        <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/70 border border-[rgba(22,21,40,0.08)] shadow-sm text-xs font-mono text-[#6d6b80]">
          <Clock size={12} className="text-[#6d6b80]" />
          <TopBarClock />
        </div>

        {/* Quick Floating Overlay Launcher (Share Screen, Camera Live, Demo Recorder) */}
        <button
          onClick={() => {
            const agentApi = (window as any).api?.agent || (window as any).electronAPI?.agent;
            agentApi?.setOverlayCardOpen?.();
          }}
          className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/80 hover:bg-white border border-[rgba(22,21,40,0.09)] hover:border-emerald-500/50 shadow-sm text-xs font-medium text-[#16151f]/80 hover:text-emerald-700 transition-colors"
          title="Open Floating Indra Overlay (Share Screen, Live Cam & Record Demo)"
          aria-label="Open Live Overlay"
        >
          <Monitor size={12} />
          <span className="hidden md:inline">Overlay</span>
        </button>

        {/* Global LLM & API Settings */}
        {onOpenSettings && (
          <button
            onClick={onOpenSettings}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/80 hover:bg-white border border-[rgba(22,21,40,0.09)] hover:border-[#7c5cff]/50 shadow-sm text-xs font-medium text-[#16151f]/80 hover:text-[#5838d6] transition-colors"
            title="LLM Providers, APIs & Routing Settings"
            aria-label="Open LLM Settings"
          >
            <Settings size={12} />
            <span className="hidden sm:inline">Settings</span>
          </button>
        )}

        {/* Window Controls */}
        <div className="flex items-center gap-1 ml-2 border-l border-[rgba(22,21,40,0.08)] pl-2">
          <button
            onClick={onMinimize || (() => window.electronAPI?.window?.minimize())}
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-black/[0.06] text-[#6d6b80] hover:text-[#16151f] transition-colors"
            title="Minimize"
            aria-label="Minimize window"
          >
            <Minus size={13} />
          </button>
          <button
            onClick={onMaximize || (() => window.electronAPI?.window?.maximize())}
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-black/[0.06] text-[#6d6b80] hover:text-[#16151f] transition-colors"
            title="Maximize"
            aria-label="Maximize window"
          >
            <Square size={11} />
          </button>
          <button
            onClick={onClose || (() => window.electronAPI?.window?.close())}
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-rose-500 hover:text-white text-[#6d6b80] transition-colors"
            title="Close"
            aria-label="Close window"
          >
            <X size={13} />
          </button>
        </div>
      </div>
    </header>
  );
}

