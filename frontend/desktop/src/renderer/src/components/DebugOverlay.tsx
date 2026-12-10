import React, { useState, useEffect } from "react";
import type { AIState } from "../types/neural";
import { normalizeState } from "../types/neural";
import type { AudioLevels } from "../hooks/useAudioLevels";

interface DebugOverlayProps {
  aiState: AIState;
  audioLevelsRef: React.MutableRefObject<AudioLevels>;
  fps: number;
  spd: number;
  onSetState: (state: AIState) => void;
  onSetLevels?: (levels: { bass?: number; mid?: number; tu?: number }) => void;
  onUseSimulated?: (simulated: boolean) => void;
}

export default function DebugOverlay({
  aiState,
  audioLevelsRef,
  fps,
  spd,
  onSetState,
}: DebugOverlayProps) {
  const [visible, setVisible] = useState(false);
  const [, setTick] = useState(0);

  // Toggle with Ctrl+Shift+D
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        setVisible((v) => !v);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Fast re-render timer for telemetry readout when visible
  useEffect(() => {
    if (!visible) return;
    const interval = setInterval(() => {
      setTick((t) => (t + 1) % 1000);
    }, 100);
    return () => clearInterval(interval);
  }, [visible]);

  if (!visible) return null;

  const info = (window as any).__globe?.getInfo?.() || {};
  const audio = audioLevelsRef.current;
  const rawState = info.rawState || aiState;
  const normState = info.normalisedState || normalizeState(aiState);
  const mode = info.mode || (normState === "listening" || normState === "speaking" ? "graph" : "sphere");
  const flat = typeof info.flat === "number" ? info.flat : mode === "graph" ? 1.0 : 0.0;
  const audioSource = info.audioSource || audio.source;
  const audioCtxState = info.audioContextState || audio.audioContextState;
  const analyserConnected = info.analyserConnected ?? audio.analyserConnected;
  const bass = typeof info.bass === "number" ? info.bass : audio.bass;
  const mid = typeof info.mid === "number" ? info.mid : audio.mid;
  const peak = typeof info.peak === "number" ? info.peak : audio.peak;
  const measuredFps = typeof info.fps === "number" ? info.fps : fps;
  const measuredSpd = typeof info.spd === "number" ? info.spd : spd;

  return (
    <div className="fixed bottom-4 right-4 z-50 p-3.5 rounded-2xl bg-white/92 backdrop-blur-xl border border-[rgba(22,21,40,0.15)] shadow-2xl font-mono text-[11px] text-[#16151f] space-y-1.5 w-[310px] pointer-events-auto select-text">
      <div className="flex items-center justify-between border-b border-[rgba(22,21,40,0.08)] pb-1.5 font-semibold text-xs text-[#0369a1]">
        <span>AIGlobe Debug HUD (Ctrl+Shift+D)</span>
        <button
          onClick={() => setVisible(false)}
          className="hover:text-rose-500 font-sans text-xs px-1 rounded"
        >
          ✕
        </button>
      </div>

      <div className="grid grid-cols-[110px_1fr] gap-x-2 gap-y-1 pt-0.5">
        <span className="text-[#6d6b80]">aiState (raw):</span>
        <span className="font-bold text-[#16151f] truncate">{rawState}</span>

        <span className="text-[#6d6b80]">aiState (norm):</span>
        <span className="font-bold text-[#16151f]">{normState}</span>

        <span className="text-[#6d6b80]">mode:</span>
        <span className={`font-bold ${mode === "graph" ? "text-sky-600" : "text-emerald-600"}`}>
          {mode}
        </span>

        <span className="text-[#6d6b80]">flat (0..1):</span>
        <span className="font-bold text-[#16151f]">{flat.toFixed(3)}</span>

        <span className="text-[#6d6b80]">audio source:</span>
        <span className="font-bold text-[#16151f]">{audioSource}</span>

        <span className="text-[#6d6b80]">AudioContext:</span>
        <span
          className={`font-bold ${
            audioCtxState === "running" ? "text-emerald-600" : "text-amber-600"
          }`}
        >
          {audioCtxState}
        </span>

        <span className="text-[#6d6b80]">analyser conn?:</span>
        <span className="font-bold">{analyserConnected ? "yes" : "no"}</span>

        <span className="text-[#6d6b80]">bass / mid / peak:</span>
        <span className="font-bold">
          {bass.toFixed(2)} / {mid.toFixed(2)} / {peak.toFixed(2)}
        </span>

        <span className="text-[#6d6b80]">fps / spd:</span>
        <span className="font-bold text-emerald-600">
          {measuredFps} fps · {measuredSpd.toFixed(2)} rad/s
        </span>
      </div>

      {/* Quick Interactive State Buttons for Testing */}
      <div className="pt-2 border-t border-[rgba(22,21,40,0.08)]">
        <div className="text-[10px] text-[#6d6b80] mb-1">Interactive state triggers:</div>
        <div className="flex flex-wrap gap-1">
          {(["idle", "listening", "thinking", "working", "speaking"] as AIState[]).map((st) => (
            <button
              key={st}
              onClick={() => {
                if ((window as any).__globe?.setState) {
                  (window as any).__globe.setState(st);
                } else {
                  onSetState(st);
                }
              }}
              className={`px-1.5 py-0.5 rounded text-[10px] border transition-colors ${
                normState === st
                  ? "bg-[#0369a1] text-white border-[#0369a1]"
                  : "bg-black/[0.04] hover:bg-black/[0.08] text-[#16151f] border-[rgba(22,21,40,0.08)]"
              }`}
            >
              {st}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
