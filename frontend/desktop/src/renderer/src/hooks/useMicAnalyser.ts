import { useState, useEffect, useRef, useCallback } from "react";
import { backendUrl } from "../lib/backendUrl";

export interface MicAnalyserResult {
  analyser: AnalyserNode | null;
  isMuted: boolean;
  toggleMute: () => Promise<void>;
  micDenied: boolean;
  setExternalAnalyser: (node: AnalyserNode | null) => void;
  toast: string | null;
  clearToast: () => void;
}

export function useMicAnalyser(): MicAnalyserResult {
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [micDenied, setMicDenied] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const audioContextRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const externalAnalyserRef = useRef<AnalyserNode | null>(null);

  const clearToast = useCallback(() => setToast(null), []);

  // Initialize Microphone Audio Context & Analyser
  const initMic = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      streamRef.current = stream;
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      if (ctx.state === "suspended") {
        await ctx.resume();
      }

      // Analyser per spec: fftSize 256, smoothing 0.75
      const node = ctx.createAnalyser();
      node.fftSize = 256;
      node.smoothingTimeConstant = 0.75;

      const source = ctx.createMediaStreamSource(stream);
      source.connect(node);

      audioContextRef.current = ctx;
      setAnalyser(node);
      setMicDenied(false);
    } catch (err: any) {
      console.warn("Microphone access unavailable or denied:", err);
      setMicDenied(true);
      setToast("Microphone access was denied. Running in voice-synthesized fallback mode.");
    }
  }, []);

  useEffect(() => {
    initMic();

    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
      }
      if (audioContextRef.current && audioContextRef.current.state !== "closed") {
        audioContextRef.current.close().catch(() => {});
      }
    };
  }, [initMic]);

  // Set external Analyser (e.g., from TTS HTMLAudioElement)
  const setExternalAnalyser = useCallback((node: AnalyserNode | null) => {
    externalAnalyserRef.current = node;
    if (node) {
      setAnalyser(node);
    } else if (audioContextRef.current && streamRef.current) {
      // Revert to mic if external finished
      try {
        const fallbackNode = audioContextRef.current.createAnalyser();
        fallbackNode.fftSize = 256;
        fallbackNode.smoothingTimeConstant = 0.75;
        const source = audioContextRef.current.createMediaStreamSource(streamRef.current);
        source.connect(fallbackNode);
        setAnalyser(fallbackNode);
      } catch {
        // Ignore fallback reconnection errors
      }
    }
  }, []);

  // Toggle Mute via backend and local track control
  const toggleMute = useCallback(async () => {
    const nextMuted = !isMuted;
    try {
      await fetch(backendUrl("/api/mute"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ muted: nextMuted }),
      });
    } catch (err) {
      console.warn("Backend mute endpoint unreachable:", err);
    }

    if (streamRef.current) {
      streamRef.current.getAudioTracks().forEach((track) => {
        track.enabled = !nextMuted;
      });
    }

    setIsMuted(nextMuted);
  }, [isMuted]);

  return {
    analyser,
    isMuted,
    toggleMute,
    micDenied,
    setExternalAnalyser,
    toast,
    clearToast,
  };
}

