import React, { useEffect, useRef } from "react";
import type { AIState } from "../types/neural";
import { normalizeState } from "../types/neural";
import type { AudioLevels } from "../hooks/useAudioLevels";

const N = 2400;
const N0 = 1500;
const NB = 37;
const HB = (NB - 1) / 2;
const ST: Record<AIState, [number, number]> = {
  idle: [0.03, 0.16],
  listening: [0.055, 0.3],
  thinking: [0.065, 0.9],
  working: [0.075, 1.05],
  speaking: [0.06, 0.42],
};
const VI = [104, 68, 214];
const mix = (a: number[], b: number[], t: number) =>
  a.map((v, i) => Math.round(v + (b[i] - v) * t));

interface P {
  x: number;
  y: number;
  z: number;
  a: number;
  k: number;
  s: number;
  ex: boolean;
  sx: number;
  sy: number;
  sz: number;
  dl: number;
  bi: number;
  bt: number;
  gs: number;
  cx: number;
  cy: number;
  cz: number;
  init: boolean;
}

export class GlobeEngine {
  state: AIState = "idle";
  accent = [45, 212, 191]; // eased current colour
  accentTarget = [45, 212, 191]; // set from the active agent
  spectrum: Uint8Array | null = null; // fill every frame from the analyser; null = simulate
  mouse = { x: 0, y: 0 }; // -.5..+.5 over the stage
  chatCard = false; // true while a reply card is visible (globe lifts slightly)
  reducedMotion = false;
  sizeScale = 1.0;

  private g: CanvasRenderingContext2D;
  private W = 0;
  private H = 0;
  private pts: P[] = [];
 private bars = new Float32Array(NB);
  private T = 0;
  private last = 0;
  public mode = 0;
  private modeT = 0;
  public flat = 0;
  public spd = 0.16;
  public amp = 0.035;
  private ay = 0;
  public bass = 0;
  public mid = 0;
  public aud = 0;
  public peak = 0.3;
  private R = 0;
  private cy = 0;
  private ox = 0;

  constructor(private cv: HTMLCanvasElement) {
    this.g = cv.getContext("2d")!;
    for (let i = 0; i < N; i++) {
      let x: number,
        y: number,
        z: number,
        th = i * 2.39996;
      if (i < N0) {
        y = 1 - (2 * (i + 0.5)) / N0;
        const r = Math.sqrt(Math.max(0, 1 - y * y));
        x = Math.cos(th) * r;
        z = Math.sin(th) * r;
      } else {
        y = Math.random() * 2 - 1;
        const a = Math.random() * 6.2832;
        const r = Math.sqrt(Math.max(0, 1 - y * y));
        x = Math.cos(a) * r;
        z = Math.sin(a) * r;
        th = a;
      }
      this.pts.push({
        x,
        y,
        z,
        a: th,
        k: y < -0.35 ? 2 : y < 0.35 ? 1 : 0,
        s: Math.random() * 40,
        ex: i >= N0,
        sx: (Math.random() - 0.5) * 5,
        sy: (Math.random() - 0.5) * 5,
        sz: (Math.random() - 0.5) * 5,
        dl: Math.random(),
        bi: Math.floor(Math.random() * NB),
        bt: Math.random(),
        gs: Math.random() < 0.5 ? -1 : 1,
        cx: 0,
        cy: 0,
        cz: 0,
        init: false,
      });
    }
  }

  resize(w: number, h: number, dpr: number) {
    this.W = w;
    this.H = h;
    this.cv.width = Math.round(w * dpr);
    this.cv.height = Math.round(h * dpr);
    this.cv.style.width = `${w}px`;
    this.cv.style.height = `${h}px`;
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!this.R) {
      this.R = Math.min(w, h * 0.92) * 0.27 * this.sizeScale;
      this.cy = h * 0.4;
    }
  }

  frame(now: number) {
    const { g, W, H, pts, bars } = this;
    if (!W || !H) return;
    const dt = Math.min(0.05, (now - (this.last || now)) / 1000);
    this.last = now;
    this.T += dt;
    const T = this.T;
    const k = 1 - Math.exp(-dt * 5);
    const k2 = 1 - Math.exp(-dt * 4);
    const [ta, ts] = ST[this.state] || ST.idle;
    const nm = this.state === "listening" || this.state === "speaking" ? 1 : 0; // 1 = voice graph
    if (nm !== this.mode) {
      this.mode = nm;
      this.modeT = 0;
    } else {
      this.modeT += dt;
    }
    this.flat += (nm - this.flat) * (1 - Math.exp(-dt * 3));

    const sp = this.spectrum;
    const live = !!sp && nm === 1;
    const busy = this.state === "thinking" || this.state === "working";
    const w = 0.55 + 0.45 * Math.sin(T * 8) * Math.sin(T * 2.7);
    const w2 = 0.55 + 0.45 * Math.sin(T * 10 + 1) * Math.sin(T * 3.3);
    let tb: number, tm: number, tu: number;

    if (live) {
      const av = (a: number, b: number) => {
        let s = 0;
        for (let i = a; i < b; i++) s += sp![i];
        return s / (b - a) / 255;
      };
      let mx = 0;
      for (let i = 1; i < 42; i++) if (sp![i] > mx) mx = sp![i];
      this.peak = Math.max(mx / 255, this.peak - dt * 0.12);
      const b = av(0, 3);
      const m = av(3, 13);
      const h = av(13, 40);
      tb = Math.min(1, b * 1.8);
      tm = Math.min(1, m * 2.4);
      tu = Math.min(1, ((b + m + h) / 3) * 3);
    } else {
      tb =
        this.state === "idle"
          ? 0.02
          : busy
          ? 0.3
          : this.state === "speaking"
          ? 0.1 + 0.35 * w
          : 0.12 + 0.3 * w;
      tm =
        this.state === "idle"
          ? 0.015
          : busy
          ? 0.22
          : this.state === "speaking"
          ? 0.08 + 0.3 * w2
          : 0.1 + 0.25 * w2;
      tu = this.state === "idle" ? 0 : busy ? 0.1 : 0.3 * w;
    }

    const rate = (t: number, c: number) => 1 - Math.exp(-dt * (t > c ? 22 : 7));
    this.bass += (tb - this.bass) * rate(tb, this.bass);
    this.mid += (tm - this.mid) * rate(tm, this.mid);
    this.aud += (tu - this.aud) * rate(tu, this.aud);
    const off = this.bass * 0.3 + this.mid * 0.2;
    const aud = this.aud;

    const gain = 1 / Math.max(0.35, this.peak); // graph bars: low freq in the centre
    for (let b = 0; b < NB; b++) {
      const d = Math.abs(b - HB) / HB;
      const l = live
        ? Math.min(1, (sp![1 + Math.floor(Math.pow(d, 1.3) * 40)] / 255) * gain)
        : nm
        ? (1 - 0.6 * d) *
          w *
          (0.35 + 0.65 * Math.abs(Math.sin(T * 5 + b * 0.7) * Math.sin(T * 2.3 + b * 0.33 + 1)))
        : 0;
      const t = 0.04 + 0.03 * Math.sin(T * 2 + b * 0.5) + l * 0.9;
      bars[b] += (t - bars[b]) * (1 - Math.exp(-dt * (t > bars[b] ? 25 : 7)));
    }

    const targetSpd = this.reducedMotion ? ts * 0.3 : ts;
    this.spd += (targetSpd - this.spd) * (1 - Math.exp(-dt * (targetSpd > this.spd ? 4 : 1.1)));
    this.ay += this.spd * dt; // fast spin-up, slow ease-down
    this.amp += (ta - this.amp) * k;
    this.accent = this.accent.map((v, i) => v + (this.accentTarget[i] - v) * k);
    const rc = this.accent.map(Math.round);
    const cs = rc.join(",");
    const base = Math.min(W, H * 0.92);
    const lift = this.chatCard;
    const targetR = base * (lift ? 0.243 : 0.27) * this.sizeScale;
    const targetCy = H * (lift ? 0.37 : 0.4);
    this.R += (targetR - this.R) * k2;
    this.cy += (targetCy - this.cy) * k2;
    this.ox += (this.mouse.x * 26 - this.ox) * k;
    const R = this.R;
    const cy = this.cy;
    const cx0 = W / 2 + this.ox;
    const ax = 0.28 + this.mouse.y * 0.3;
    const ca = Math.cos(this.ay);
    const sa = Math.sin(this.ay);
    const cX = Math.cos(ax);
    const sX = Math.sin(ax);
    const sf = Math.max(0.55, Math.min(1.15, R / 200));
    const iv = Math.min(1, T / 2.4);

    g.globalCompositeOperation = "source-over";
    g.clearRect(0, 0, W, H);
    const gr = g.createRadialGradient(cx0, cy, 0, cx0, cy, R * 1.9);
    gr.addColorStop(0, `rgba(${cs},${(0.13 + this.amp * 0.9 + aud * 0.15) * iv})`);
    gr.addColorStop(1, `rgba(${cs},0)`);
    g.fillStyle = gr;
    g.fillRect(cx0 - R * 2, cy - R * 2, R * 4, R * 4);
    const dc = rc.map((v) => Math.round(v * 0.56));
    const cols = [`rgb(${dc})`, `rgb(${mix(dc, VI, 0.35)})`, `rgb(${mix(dc, VI, 0.7)})`];
    let lk = -1;

    for (const p of pts) {
      const exA = p.ex ? this.flat : 1;
      if (exA < 0.02) continue;
      const e = Math.min(1, Math.max(0, (T - p.dl * 0.25) / 0.55));
      const q = 1 - Math.pow(1 - e, 3);
      const f = (1 - q) * 0.18; // gentle settle instead of jarring scatter on Home revisit
      const d =
        (1 +
          this.amp * Math.sin(p.y * 4 + T * 2.1) * Math.sin(p.a * 3 - T * 1.7) +
          off * 0.55 * Math.sin(p.s + T * 3)) *
        (0.85 + 0.15 * q);
      const x0 = p.x * d + p.sx * f;
      const y0 = p.y * d + p.sy * f;
      const z0 = p.z * d + p.sz * f;
      const z1 = -x0 * sa + z0 * ca;
      let tx = x0 * ca + z0 * sa;
      let ty = y0 * cX - z1 * sX;
      let tz = y0 * sX + z1 * cX;
      let tk = p.k;
      if (this.mode === 1) {
        // voice graph target
        tx = ((p.bi - HB) / HB) * 1.35 + Math.sin(T * 3 + p.s) * 0.008;
        ty = p.gs * p.bt * bars[p.bi] * 0.95 + Math.sin(T * 4 + p.s) * 0.01;
        tz = 0.5 + p.dl * 0.35;
        const ya = Math.abs(ty);
        tk = ya > 0.55 ? 2 : ya > 0.25 ? 1 : 0;
      }
      if (!p.init) {
        p.cx = tx;
        p.cy = ty;
        p.cz = tz;
        p.init = true;
      } else {
        const r = this.mode === 0 ? 1 - Math.exp(-dt * 12) : 1 - Math.exp(-dt * (4 + p.dl * 6));
        p.cx += (tx - p.cx) * r;
        p.cy += (ty - p.cy) * r;
        p.cz += (tz - p.cz) * r;
      } // glide cleanly without sudden snap-glitches
      const pf = 1 / (1 - Math.min(p.cz, 2) * 0.3 * (1 - 0.9 * this.flat));
      const dep = Math.max(0, Math.min(1, (p.cz + 1) / 2));
      g.globalAlpha =
        Math.min(
          1,
          (0.3 + 0.7 * dep * dep) *
            (0.7 + 0.3 * Math.sin(T * 2.4 + p.s)) *
            (0.2 + 0.8 * q) *
            (1 + aud * 0.5)
        ) * exA;
      if (tk !== lk) {
        g.fillStyle = cols[tk];
        lk = tk;
      }
      const s = (0.85 + dep * 1.6) * sf * pf * (1 + aud * 0.9);
      const radius = Math.max(0.65, s * 0.56);
      g.beginPath();
      g.arc(cx0 + p.cx * R * pf, cy + p.cy * R * pf, radius, 0, Math.PI * 2);
      g.fill();
    }
    g.globalAlpha = 1;
  }
}

interface AIGlobeProps {
  aiState?: string;
  accentRgb?: [number, number, number];
  audioLevelsRef?: React.MutableRefObject<AudioLevels>;
  updateAudioFrame?: (dt: number, T: number, state: AIState) => void;
  reducedMotion?: boolean;
  hasReplies?: boolean;
  sizeScale?: number;
  paused?: boolean;
  onFpsUpdate?: (fps: number, spd: number) => void;
  getByteFrequencyData?: (buf: Uint8Array) => boolean;
  onStateChange?: (next: AIState, reason: string) => void;
}

export default function AIGlobe({
  aiState = "idle",
  accentRgb = [45, 212, 191],
  audioLevelsRef,
  updateAudioFrame: _updateAudioFrame,
  reducedMotion = false,
  hasReplies = false,
  sizeScale = 1.0,
  paused = false,
  onFpsUpdate,
  getByteFrequencyData,
  onStateChange,
}: AIGlobeProps) {
  const cvRef = useRef<HTMLCanvasElement | null>(null);
  const eng = useRef<GlobeEngine | null>(null);
  const rawStateRef = useRef<string>(aiState);
  const pausedRef = useRef<boolean>(paused);
  const startLoopRef = useRef<(() => void) | null>(null);
  const manualSpectrumRef = useRef<Uint8Array | null | undefined>(undefined);
  const fpsRef = useRef<number>(60);
  const onFpsUpdateRef = useRef(onFpsUpdate);
  onFpsUpdateRef.current = onFpsUpdate;
  const getByteFrequencyDataRef = useRef(getByteFrequencyData);
  getByteFrequencyDataRef.current = getByteFrequencyData;
  const onStateChangeRef = useRef(onStateChange);
  onStateChangeRef.current = onStateChange;

  useEffect(() => {
    pausedRef.current = paused;
    if (!paused && !document.hidden) {
      startLoopRef.current?.();
    }
  }, [paused]);

  useEffect(() => {
    rawStateRef.current = aiState;
    if (eng.current) {
      eng.current.state = normalizeState(aiState);
    }
  }, [aiState]);

  useEffect(() => {
    if (eng.current) eng.current.accentTarget = accentRgb;
  }, [accentRgb]);

  useEffect(() => {
    if (eng.current) eng.current.reducedMotion = reducedMotion;
  }, [reducedMotion]);

  useEffect(() => {
    if (eng.current) eng.current.chatCard = hasReplies;
  }, [hasReplies]);

  useEffect(() => {
    if (eng.current) eng.current.sizeScale = sizeScale;
  }, [sizeScale]);

  useEffect(() => {
    const cv = cvRef.current;
    if (!cv) return;

    const e = new GlobeEngine(cv);
    e.state = normalizeState(rawStateRef.current);
    e.accent = [...accentRgb];
    e.accentTarget = [...accentRgb];
    e.reducedMotion = reducedMotion;
    e.chatCard = hasReplies;
    e.sizeScale = sizeScale;
    eng.current = e;

    const targetElem = cv.parentElement || cv;
    const ro = new ResizeObserver(([entry]) => {
      e.resize(
        entry.contentRect.width,
        entry.contentRect.height,
        Math.min(2, window.devicePixelRatio || 1)
      );
    });
    ro.observe(targetElem);

    const onMouseMove = (ev: MouseEvent) => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      e.mouse.x = Math.max(-0.5, Math.min(0.5, (ev.clientX - w / 2) / w));
      e.mouse.y = Math.max(-0.5, Math.min(0.5, (ev.clientY - h / 2) / h));
    };
    window.addEventListener("mousemove", onMouseMove);

    const buf = new Uint8Array(128);
    let id = 0;
    let fpsFrames = 0;
    let fpsTimer = performance.now();

    const loop = (t: number) => {
      id = 0;
      if (document.hidden || pausedRef.current) {
        return;
      }

      if (manualSpectrumRef.current !== undefined) {
        e.spectrum = manualSpectrumRef.current;
      } else if (getByteFrequencyDataRef.current) {
        const hasLive = getByteFrequencyDataRef.current(buf);
        e.spectrum = hasLive ? buf : null;
      } else if (audioLevelsRef?.current?.analyserConnected && audioLevelsRef.current.live) {
        e.spectrum = audioLevelsRef.current.spectrum;
      } else {
        e.spectrum = null;
      }

      e.frame(t);

      fpsFrames++;
      if (t - fpsTimer >= 500) {
        const fps = Math.round((fpsFrames * 1000) / (t - fpsTimer));
        fpsRef.current = fps;
        onFpsUpdateRef.current?.(fps, e.spd);
        fpsFrames = 0;
        fpsTimer = t;
      }
      id = requestAnimationFrame(loop);
    };

    const ensureLoopRunning = () => {
      if (!id && !document.hidden && !pausedRef.current) {
        (e as any).last = performance.now();
        fpsFrames = 0;
        fpsTimer = performance.now();
        id = requestAnimationFrame(loop);
      }
    };
    startLoopRef.current = ensureLoopRunning;

    const onVisibilityChange = () => {
      if (document.hidden || pausedRef.current) {
        if (id) {
          cancelAnimationFrame(id);
          id = 0;
        }
      } else {
        ensureLoopRunning();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    ensureLoopRunning();

    // Dev-only window hook per specification:
    // window.__globe = { setState(s), setSpectrum(u8|null), getInfo() }
    (window as any).__globe = {
      setState: (s: string) => {
        console.debug("[__globe] setState:", s);
        rawStateRef.current = s;
        const norm = normalizeState(s);
        e.state = norm;
        onStateChangeRef.current?.(norm, `window.__globe.setState("${s}")`);
      },
      setSpectrum: (u8: Uint8Array | null | undefined) => {
        console.debug("[__globe] setSpectrum:", u8);
        manualSpectrumRef.current = u8;
        e.spectrum = u8 ?? null;
      },
      getInfo: () => {
        return {
          rawState: rawStateRef.current,
          normalisedState: e.state,
          mode: e.mode === 1 ? "graph" : "sphere",
          flat: Number(e.flat.toFixed(3)),
          audioSource: audioLevelsRef?.current?.source ?? (e.spectrum ? "live" : "simulated"),
          audioContextState: audioLevelsRef?.current?.audioContextState ?? "running",
          analyserConnected: audioLevelsRef?.current?.analyserConnected ?? (e.spectrum !== null),
          bass: Number(e.bass.toFixed(3)),
          mid: Number(e.mid.toFixed(3)),
          peak: Number(e.peak.toFixed(3)),
          fps: fpsRef.current,
          spd: Number(e.spd.toFixed(3)),
        };
      },
      toggle: () => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "d",
            ctrlKey: true,
            shiftKey: true,
            bubbles: true,
          })
        );
      },
    };

    return () => {
      startLoopRef.current = null;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (id) cancelAnimationFrame(id);
      ro.disconnect();
      window.removeEventListener("mousemove", onMouseMove);
      delete (window as any).__globe;
    };
  }, []);

  return (
    <canvas
      ref={cvRef}
      className="absolute inset-0 w-full h-full pointer-events-none"
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}
    />
  );
}
