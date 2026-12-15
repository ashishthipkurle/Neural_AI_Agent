import { useEffect, useRef, useState, useCallback } from "react";
import type { AIState } from "../types/neural";
import { backendUrl, BACKEND_PORT_CHANGED_EVENT } from "../lib/backendUrl";

export interface AudioLevels {
  live: boolean;
  spectrum: Uint8Array;
  bass: number;
  mid: number;
  tu: number;
  peak: number;
  source: "mic" | "tts" | "backend" | "simulated";
  audioContextState: string;
  analyserConnected: boolean;
}

export function useAudioLevels(aiState: AIState, onStateChange?: (next: AIState, reason: string) => void) {
  const aiStateRef = useRef<AIState>(aiState);
  useEffect(() => {
    aiStateRef.current = aiState;
  }, [aiState]);

  const onStateChangeRef = useRef(onStateChange);
  useEffect(() => {
    onStateChangeRef.current = onStateChange;
  }, [onStateChange]);

  const levelsRef = useRef<AudioLevels>({
    live: false,
    spectrum: new Uint8Array(new ArrayBuffer(128)),
    bass: 0,
    mid: 0,
    tu: 0,
    peak: 0.05,
    source: "simulated",
    audioContextState: "uninitialized",
    analyserConnected: false,
  });

  const [isMuted, setIsMuted] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem("sutra_mic_muted");
      return saved === "true";
    } catch {
      return false;
    }
  });
  const isMutedRef = useRef(isMuted);
  useEffect(() => {
    isMutedRef.current = isMuted;
    try {
      window.localStorage.setItem("sutra_mic_muted", String(isMuted));
    } catch {}
  }, [isMuted]);
  const [micDenied, setMicDenied] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const ttsAnalyserRef = useRef<AnalyserNode | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const mediaElementSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const silenceStartRef = useRef<number>(0);
  const backendSpectrumUpdatedRef = useRef<number>(0);

  // Simulated override for testing
  const forceSimulatedRef = useRef<boolean>(false);
  const manualLevelsRef = useRef<{ bass?: number; mid?: number; tu?: number } | null>(null);

  const clearToast = useCallback(() => setToast(null), []);

  // Ensure AudioContext is instantiated and running
  const getOrCreateAudioContext = useCallback(() => {
    if (!audioCtxRef.current || audioCtxRef.current.state === "closed") {
      const AudioCtxClass = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new AudioCtxClass();
      audioCtxRef.current = ctx;

      // Create TTS reusable analyser
      const an = ctx.createAnalyser();
      an.fftSize = 256;
      an.smoothingTimeConstant = 0.75;
      ttsAnalyserRef.current = an;

      // Create reusable audio element
      if (!audioElRef.current) {
        let el = document.getElementById("neural-tts-audio") as HTMLAudioElement | null;
        if (!el) {
          el = document.createElement("audio");
          el.crossOrigin = "anonymous";
          el.id = "neural-tts-audio";
          el.style.display = "none";
          document.body.appendChild(el);
        }
        audioElRef.current = el;

        try {
          if (!mediaElementSourceRef.current) {
            const src = ctx.createMediaElementSource(el);
            mediaElementSourceRef.current = src;
            src.connect(an);
            an.connect(ctx.destination);
          }
        } catch (e) {
          console.warn("[audio] MediaElementSource init warning:", e);
        }
      }
    }

    if (audioCtxRef.current.state === "suspended") {
      audioCtxRef.current.resume().catch(() => {});
    }

    levelsRef.current.audioContextState = audioCtxRef.current.state;
    return audioCtxRef.current;
  }, []);

  // Unlock audio on first user gesture
  useEffect(() => {
    const handleGesture = () => {
      if (audioCtxRef.current && audioCtxRef.current.state === "suspended") {
        audioCtxRef.current.resume().catch(() => {});
        levelsRef.current.audioContextState = audioCtxRef.current.state;
      }
    };
    window.addEventListener("click", handleGesture, { once: true });
    window.addEventListener("keydown", handleGesture, { once: true });
    return () => {
      window.removeEventListener("click", handleGesture);
      window.removeEventListener("keydown", handleGesture);
    };
  }, []);

  // Start Mic Capture for LISTENING
  const startMicCapture = useCallback(async () => {
    if (isMuted) return;

    try {
      const ctx = getOrCreateAudioContext();
      if (ctx.state === "suspended") {
        await ctx.resume();
      }

      // Check available input devices
      if (navigator.mediaDevices.enumerateDevices) {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const audioInputs = devices.filter((d) => d.kind === "audioinput");
        console.debug("[audio] Audio inputs:", audioInputs.map((d) => d.label || "default microphone"));
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      micStreamRef.current = stream;

      const an = ctx.createAnalyser();
      an.fftSize = 256;
      an.smoothingTimeConstant = 0.75;
      const src = ctx.createMediaStreamSource(stream);
      src.connect(an); // Note: do NOT connect mic to ctx.destination to avoid feedback

      micAnalyserRef.current = an;
      levelsRef.current.analyserConnected = true;
      levelsRef.current.live = true;
      levelsRef.current.source = "mic";
      silenceStartRef.current = 0;
      setMicDenied(false);
      console.debug("[audio] Mic connected and analyser active");
    } catch (err: any) {
      console.debug("[audio] Browser mic capture unavailable (backend stream or permissions):", err);
      setMicDenied(true);
      levelsRef.current.live = false;
      levelsRef.current.source = "simulated";
      levelsRef.current.analyserConnected = false;
    }
  }, [isMuted, getOrCreateAudioContext]);

  // Stop Mic Capture
  const stopMicCapture = useCallback(() => {
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    micAnalyserRef.current = null;
    silenceStartRef.current = 0;
    if (levelsRef.current.source === "mic") {
      levelsRef.current.live = false;
      levelsRef.current.analyserConnected = false;
      levelsRef.current.source = "simulated";
    }
  }, []);

  // Sync muted state reliably with backend (retries startup race & re-syncs on WS reconnect/port discovery)
  useEffect(() => {
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const pushMuteState = async () => {
      if (cancelled) return;
      const targetMuted = isMutedRef.current;
      try {
        const res = await fetch(backendUrl("/api/mute"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ muted: targetMuted }),
        });
        if (res.ok || cancelled) return;
      } catch {
        // Backend still booting or unreachable; retry shortly
      }
      if (!cancelled && attempt < 20) {
        attempt += 1;
        retryTimer = setTimeout(() => {
          void pushMuteState();
        }, Math.min(3000, 600 + attempt * 350));
      }
    };

    const triggerResync = () => {
      attempt = 0;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      void pushMuteState();
    };

    triggerResync();
    window.addEventListener(BACKEND_PORT_CHANGED_EVENT, triggerResync);
    window.addEventListener("sutra:backend-connected", triggerResync);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener(BACKEND_PORT_CHANGED_EVENT, triggerResync);
      window.removeEventListener("sutra:backend-connected", triggerResync);
    };
  }, [isMuted]);

  useEffect(() => {
    const pushVoiceConfig = () => {
      try {
        const savedLang = window.localStorage.getItem("sutra_voice_language") || "auto";
        const savedModel = window.localStorage.getItem("sutra_voice_stt_model") || "";
        const savedTask = window.localStorage.getItem("sutra_voice_stt_task") || "";
        const payload: Record<string, string> = {};
        if (savedLang && savedLang !== "auto") payload.language = savedLang;
        if (savedModel) payload.stt_model = savedModel;
        if (savedTask && savedTask !== "transcribe") payload.stt_task = savedTask;
        if (Object.keys(payload).length > 0) {
          fetch(backendUrl("/api/voice/config"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          }).catch(() => {});
        }
      } catch {}
    };
    pushVoiceConfig();
    window.addEventListener(BACKEND_PORT_CHANGED_EVENT, pushVoiceConfig);
    window.addEventListener("sutra:backend-connected", pushVoiceConfig);
    return () => {
      window.removeEventListener(BACKEND_PORT_CHANGED_EVENT, pushVoiceConfig);
      window.removeEventListener("sutra:backend-connected", pushVoiceConfig);
    };
  }, []);

  // Synchronize state with mic capture and AudioContext resume
  useEffect(() => {
    const ctx = getOrCreateAudioContext();
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    levelsRef.current.audioContextState = ctx.state;

    if (aiState === "listening" && !isMuted) {
      startMicCapture();
    } else {
      stopMicCapture();
    }

    if (aiState !== "speaking" && audioElRef.current && !audioElRef.current.paused) {
      audioElRef.current.pause();
    }
  }, [aiState, isMuted, startMicCapture, stopMicCapture, getOrCreateAudioContext]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      stopMicCapture();
      if (audioElRef.current) {
        audioElRef.current.pause();
        audioElRef.current.src = "";
      }
      if (audioCtxRef.current && audioCtxRef.current.state !== "closed") {
        audioCtxRef.current.close().catch(() => {});
      }
    };
  }, [stopMicCapture]);

  // Play TTS in the renderer
  const playTTS = useCallback(
    async (text: string) => {
      if (!text || !text.trim()) return;

      try {
        const ctx = getOrCreateAudioContext();
        if (ctx.state === "suspended") {
          await ctx.resume();
        }

        const audioEl = audioElRef.current;
        if (!audioEl) return;

        // Clean text and encode
        audioEl.src = backendUrl(`/api/tts?text=${encodeURIComponent(text.trim())}`);
        levelsRef.current.source = "tts";
        levelsRef.current.live = true;
        levelsRef.current.analyserConnected = true;
        silenceStartRef.current = 0;

        // Inform parent app that speaking has started
        onStateChangeRef.current?.("speaking", "TTS playback started");

        audioEl.onended = () => {
          console.debug("[audio] TTS playback ended");
          levelsRef.current.source = "simulated";
          levelsRef.current.live = false;
          onStateChangeRef.current?.("idle", "TTS playback finished");
        };

        audioEl.onerror = (e) => {
          console.warn("[audio] TTS streaming failed, falling back to simulated:", e);
          levelsRef.current.source = "simulated";
          levelsRef.current.live = false;
          onStateChangeRef.current?.("idle", "TTS playback error");
        };

        await audioEl.play();
      } catch (err) {
        console.warn("[audio] Failed to start TTS audio:", err);
        levelsRef.current.source = "simulated";
        levelsRef.current.live = false;
        onStateChangeRef.current?.("idle", "TTS play failed");
      }
    },
    [getOrCreateAudioContext]
  );

  // Stop TTS playback
  const stopTTS = useCallback(() => {
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.src = "";
    }
    if (levelsRef.current.source === "tts") {
      levelsRef.current.source = "simulated";
      levelsRef.current.live = false;
    }
    onStateChangeRef.current?.("idle", "TTS stopped");
  }, []);

  // Ingest Backend WebSocket level / voice_state
  const handleBackendAudioEvent = useCallback((event: any) => {
    if (event.type === "voice_state" && String(event.state || "").toUpperCase() === "IDLE") {
      backendSpectrumUpdatedRef.current = 0;
      if (levelsRef.current.source === "backend") {
        levelsRef.current.live = false;
        levelsRef.current.source = "simulated";
      }
      return;
    }

    if (event.type === "audio_levels" || event.type === "voice_state") {
      const rawLevel = typeof event.level === "number" ? event.level : 0;
      const b = typeof event.bass === "number" ? event.bass : rawLevel * 1.5;
      const m = typeof event.mid === "number" ? event.mid : rawLevel * 1.2;
      const tu = typeof event.tu === "number" ? event.tu : rawLevel * 1.4;

      if (Array.isArray(event.spectrum) && event.spectrum.length > 0) {
        const len = Math.min(event.spectrum.length, levelsRef.current.spectrum.length);
        for (let i = 0; i < len; i++) {
          levelsRef.current.spectrum[i] = Math.max(0, Math.min(255, Number(event.spectrum[i]) || 0));
        }
        backendSpectrumUpdatedRef.current = performance.now();
        levelsRef.current.source = "backend";
        levelsRef.current.live = true;
      }

      if (!levelsRef.current.live || levelsRef.current.source === "simulated" || levelsRef.current.source === "backend") {
        levelsRef.current.source = "backend";
        levelsRef.current.bass = Math.min(1, b);
        levelsRef.current.mid = Math.min(1, m);
        levelsRef.current.tu = Math.min(1, tu);
        levelsRef.current.peak = Math.max(levelsRef.current.peak, rawLevel);
      }
    }
  }, []);

  // Toggle Mute
  const toggleMute = useCallback(async (explicitMuted?: boolean) => {
    const nextMuted = typeof explicitMuted === "boolean" ? explicitMuted : !isMutedRef.current;
    isMutedRef.current = nextMuted;
    setIsMuted(nextMuted);

    if (micStreamRef.current) {
      micStreamRef.current.getAudioTracks().forEach((track) => {
        track.enabled = !nextMuted;
      });
    }

    if (nextMuted) {
      levelsRef.current.source = "simulated";
      levelsRef.current.live = false;
    }
  }, []);

  // Hook-level manual override for testing / window.__globe
  const setManualLevels = useCallback((levels: Partial<AudioLevels>) => {
    if (levels.bass !== undefined) manualLevelsRef.current = { ...manualLevelsRef.current, bass: levels.bass };
    if (levels.mid !== undefined) manualLevelsRef.current = { ...manualLevelsRef.current, mid: levels.mid };
    if (levels.tu !== undefined) manualLevelsRef.current = { ...manualLevelsRef.current, tu: levels.tu };
  }, []);

  const setForceSimulated = useCallback((val: boolean) => {
    forceSimulatedRef.current = val;
  }, []);

  // Extract raw byte frequency data every frame for GlobeEngine
  const getByteFrequencyData = useCallback((buf: Uint8Array): boolean => {
    const currentState = aiStateRef.current;
    if (forceSimulatedRef.current) return false;

    let activeAnalyser: AnalyserNode | null = null;
    if (currentState === "listening" && micAnalyserRef.current && !isMutedRef.current) {
      activeAnalyser = micAnalyserRef.current;
      levelsRef.current.source = "mic";
    } else if (
      currentState === "speaking" &&
      ttsAnalyserRef.current &&
      audioElRef.current &&
      !audioElRef.current.paused
    ) {
      activeAnalyser = ttsAnalyserRef.current;
      levelsRef.current.source = "tts";
    } else if (
      currentState === "speaking" &&
      levelsRef.current.source === "backend" &&
      performance.now() - backendSpectrumUpdatedRef.current < 800
    ) {
      // Live real-time FFT spectrum streamed from Python Piper TTS (works even when mic is muted)
      buf.set(levelsRef.current.spectrum.subarray(0, buf.length));
      levelsRef.current.analyserConnected = true;
      levelsRef.current.live = true;
      return true;
    } else if (currentState === "speaking" && micAnalyserRef.current && !isMutedRef.current) {
      // Acoustic loopback fallback
      activeAnalyser = micAnalyserRef.current;
      levelsRef.current.source = "mic";
    }

    if (activeAnalyser) {
      levelsRef.current.analyserConnected = true;
      levelsRef.current.live = true;
      activeAnalyser.getByteFrequencyData(buf as any);

      // Check if all bins are 0 (silence)
      let maxVal = 0;
      for (let i = 0; i < Math.min(buf.length, 42); i++) {
        if (buf[i] > maxVal) maxVal = buf[i];
      }

      if (maxVal === 0) {
        if (!silenceStartRef.current) {
          silenceStartRef.current = performance.now();
        } else if (performance.now() - silenceStartRef.current > 1000) {
          levelsRef.current.source = "simulated";
          return false;
        }
      } else {
        silenceStartRef.current = 0;
      }

      // Also copy to levelsRef.current.spectrum
      levelsRef.current.spectrum.set(buf.subarray(0, levelsRef.current.spectrum.length));
      return true;
    }

    levelsRef.current.analyserConnected = false;
    levelsRef.current.live = false;
    if (levelsRef.current.source !== "backend") {
      levelsRef.current.source = "simulated";
    }
    return false;
  }, []);

  // Update levels called every frame inside AIGlobe render loop (for backwards compatibility)
  const updateAudioFrame = useCallback(
    (dt: number, T: number, currentState: AIState) => {
      const lev = levelsRef.current;

      if (manualLevelsRef.current) {
        if (manualLevelsRef.current.bass !== undefined) lev.bass = manualLevelsRef.current.bass;
        if (manualLevelsRef.current.mid !== undefined) lev.mid = manualLevelsRef.current.mid;
        if (manualLevelsRef.current.tu !== undefined) lev.tu = manualLevelsRef.current.tu;
        return;
      }

      let activeAnalyser: AnalyserNode | null = null;
      if (!forceSimulatedRef.current) {
        if (currentState === "listening" && micAnalyserRef.current) {
          activeAnalyser = micAnalyserRef.current;
          lev.source = "mic";
        } else if (
          currentState === "speaking" &&
          ttsAnalyserRef.current &&
          audioElRef.current &&
          !audioElRef.current.paused
        ) {
          activeAnalyser = ttsAnalyserRef.current;
          lev.source = "tts";
        }
      }

      if (activeAnalyser) {
        lev.live = true;
        lev.analyserConnected = true;
        activeAnalyser.getByteFrequencyData(lev.spectrum as any);

        let sumB = 0;
        for (let i = 0; i <= 2; i++) sumB += lev.spectrum[i];
        const b = sumB / (3 * 255);

        let sumM = 0;
        for (let i = 3; i <= 12; i++) sumM += lev.spectrum[i];
        const m = sumM / (10 * 255);

        let sumH = 0;
        for (let i = 13; i <= 39; i++) sumH += lev.spectrum[i];
        const h = sumH / (27 * 255);

        let maxBin = 0;
        for (let i = 1; i <= 41; i++) {
          if (lev.spectrum[i] > maxBin) maxBin = lev.spectrum[i];
        }
        const maxBinNorm = maxBin / 255;
        lev.peak = Math.max(maxBinNorm, lev.peak - dt * 0.12);

        lev.bass = Math.min(1, b * 1.8);
        lev.mid = Math.min(1, m * 2.4);
        lev.tu = Math.min(1, ((b + m + h) / 3) * 3);
      } else {
        if (lev.source !== "backend") {
          lev.live = false;
          lev.analyserConnected = false;
          lev.source = "simulated";
        }

        if (currentState === "listening" || currentState === "speaking") {
          const w = 0.55 + 0.45 * Math.sin(T * 8) * Math.sin(T * 2.7);
          const simPulse = Math.abs(Math.sin(T * 5)) * 0.7 * w;
          lev.bass = Math.min(1, simPulse * 1.2);
          lev.mid = Math.min(1, simPulse * 1.5);
          lev.tu = Math.min(1, simPulse * 1.4);
          lev.peak = Math.max(simPulse, lev.peak - dt * 0.12);

          for (let i = 0; i < 37; i++) {
            const d = Math.abs(i - 18) / 18;
            const l =
              (1 - 0.6 * d) *
              w *
              (0.35 + 0.65 * Math.abs(Math.sin(T * 5 + i * 0.7) * Math.sin(T * 2.3 + i * 0.33 + 1)));
            const bin = Math.min(41, 1 + Math.floor(Math.pow(d, 1.3) * 40));
            lev.spectrum[bin] = Math.round(Math.min(255, l * 255));
          }
        } else {
          lev.bass *= Math.max(0, 1 - dt * 5);
          lev.mid *= Math.max(0, 1 - dt * 5);
          lev.tu *= Math.max(0, 1 - dt * 5);
          lev.peak = Math.max(0.04, lev.peak - dt * 0.12);
        }
      }
    },
    []
  );

  return {
    levelsRef,
    isMuted,
    toggleMute,
    micDenied,
    toast,
    clearToast,
    playTTS,
    stopTTS,
    handleBackendAudioEvent,
    updateAudioFrame,
    setManualLevels,
    setForceSimulated,
    getByteFrequencyData,
  };
}
