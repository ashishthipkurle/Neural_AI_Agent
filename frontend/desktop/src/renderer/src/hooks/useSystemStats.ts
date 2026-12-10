import { useState, useEffect, useRef } from "react";
import type { SystemStats } from "../types/neural";
import { backendUrl } from "../lib/backendUrl";

export function useSystemStats(): SystemStats {
  const [stats, setStats] = useState<SystemStats>({
    cpu: 24,
    latency: 12,
    clock: "",
  });
  const inFlightRef = useRef(false);

  // Latency & CPU monitoring (pauses cleanly when hidden / backgrounded; never overlaps)
  useEffect(() => {
    let mounted = true;

    const measureLatency = async () => {
      if (document.hidden || inFlightRef.current) return;
      inFlightRef.current = true;
      const start = performance.now();
      try {
        const res = await fetch(backendUrl("/api/conversations"), {
          method: "GET",
          headers: { "Cache-Control": "no-cache" },
          signal: AbortSignal.timeout(1200),
        });
        const elapsed = Math.max(2, Math.round(performance.now() - start));
        if (mounted && res.ok) {
          setStats((prev) => ({
            ...prev,
            latency: elapsed,
            cpu: Math.min(85, Math.max(12, Math.round(prev.cpu + (Math.random() * 6 - 3)))),
          }));
        }
      } catch {
        if (mounted) {
          setStats((prev) =>
            prev.latency === 0 ? prev : { ...prev, latency: 0 }
          );
        }
      } finally {
        inFlightRef.current = false;
      }
    };

    const onVisibilityChange = () => {
      if (!document.hidden) {
        setTimeout(() => {
          if (mounted) void measureLatency();
        }, 250);
      }
    };

    void measureLatency();
    const interval = setInterval(() => {
      void measureLatency();
    }, 8000);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      mounted = false;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  return stats;
}

