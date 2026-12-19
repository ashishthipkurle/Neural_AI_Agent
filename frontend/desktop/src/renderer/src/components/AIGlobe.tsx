import React, { useEffect, useRef } from "react";
import type { AIState } from "../types/neural";
import { normalizeState } from "../types/neural";
import type { AudioLevels } from "../hooks/useAudioLevels";

const N = 2400;
const N0 = 1500;
const KNBR = 6;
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
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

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
  // Last projected screen-normalized coords for instant hit/scratch detection
  prx: number;
  pry: number;
  prz: number;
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
  private currentAx = 0.28;

  // Cloth spring-mesh buffers coupled across the 1,500 Fibonacci dots
  private dx = new Float32Array(N);
  private dy = new Float32Array(N);
  private dz = new Float32Array(N);
  private vx = new Float32Array(N);
  private vy = new Float32Array(N);
  private vz = new Float32Array(N);
  private heat = new Float32Array(N);
  private nbrIdx = new Int32Array(N0 * KNBR);
  private isScratching = false;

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
        prx: x,
        pry: y,
        prz: z,
      });
    }

    // Build K-nearest surface neighbor cloth topology across all N0 Fibonacci dots
    const topD = new Float64Array(KNBR);
    const topI = new Int32Array(KNBR);
    for (let i = 0; i < N0; i++) {
      const pi = this.pts[i];
      topD.fill(1e9);
      topI.fill(i);
      let maxSlot = 0;
      let maxVal = 1e9;
      for (let j = 0; j < N0; j++) {
        if (j === i) continue;
        const pj = this.pts[j];
        const ddx = pi.x - pj.x;
        const ddy = pi.y - pj.y;
        const ddz = pi.z - pj.z;
        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
        if (d2 < maxVal) {
          topD[maxSlot] = d2;
          topI[maxSlot] = j;
          maxVal = -1;
          for (let k = 0; k < KNBR; k++) {
            if (topD[k] > maxVal) {
              maxVal = topD[k];
              maxSlot = k;
            }
          }
        }
      }
      const base = i * KNBR;
      for (let k = 0; k < KNBR; k++) {
        this.nbrIdx[base + k] = topI[k];
      }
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

  getHitSphere(): { cx: number; cy: number; R: number } {
    return { cx: this.W * 0.5 + this.ox, cy: this.cy, R: Math.max(40, this.R) };
  }

  setScratching(active: boolean) {
    this.isScratching = active;
  }

  getClothEnergy(): number {
    let sum = 0;
    for (let i = 0; i < N0; i++) {
      sum += Math.hypot(this.dx[i], this.dy[i], this.dz[i]);
    }
    return Number((sum / N0).toFixed(4));
  }

  getMaxClothStretch(): number {
    let mx = 0;
    for (let i = 0; i < N0; i++) {
      const m = Math.hypot(this.dx[i], this.dy[i], this.dz[i]);
      if (m > mx) mx = m;
    }
    return Number(mx.toFixed(4));
  }

  /**
   * Apply a localized fabric scratch / stretch impulse across nearby dots.
   * Coupled cloth neighbor springs pull adjacent dots in soft fabric folds and
   * ripple smoothly back to rest on the Fibonacci sphere.
   */
  scratchAt(
    canvasX: number,
    canvasY: number,
    moveDxPx: number,
    moveDyPx: number,
    strong: boolean
  ) {
    const R = Math.max(40, this.R);
    const cx0 = this.W * 0.5 + this.ox;
    const cy = this.cy;

    const pxNorm = (canvasX - cx0) / R;
    const pyNorm = (canvasY - cy) / R;
    const radialDist = Math.hypot(pxNorm, pyNorm);
    if (radialDist > (strong ? 1.42 : 1.08)) return;

    const mdx = clamp(moveDxPx / R, -0.45, 0.45);
    const mdy = clamp(moveDyPx / R, -0.45, 0.45);
    const speedNorm = Math.hypot(mdx, mdy);

    const brushRadius = strong ? 0.68 : 0.44;
    const directDispGain = strong ? 1.0 : 0.28;
    const velGain = strong ? 15.0 : 9.0;

    const ca = Math.cos(-this.ay);
    const sa = Math.sin(-this.ay);
    const cX = Math.cos(-this.currentAx);
    const sX = Math.sin(-this.currentAx);

    for (let i = 0; i < N0; i++) {
      const p = this.pts[i];
      if (this.flat < 0.5 && p.prz < -0.22) continue;

      const dist = Math.hypot(p.prx - pxNorm, p.pry - pyNorm);
      if (dist >= brushRadius) continue;

      const u = 1 - dist / brushRadius;
      const w = u * u * (3 - 2 * u);

      const furrowZ =
        dist < brushRadius * 0.34
          ? -0.11 * (0.45 + speedNorm * 6)
          : 0.075 * Math.sin(u * Math.PI);

      // Rotate world-space drag impulse back into the sphere's local rotating coordinates
      const ty1 = mdy * cX - furrowZ * sX;
      const tz1 = mdy * sX + furrowZ * cX;
      const lx = mdx * ca + tz1 * sa;
      const ly = ty1;
      const lz = -mdx * sa + tz1 * ca;

      if (strong) {
        this.dx[i] = clamp(this.dx[i] + lx * directDispGain * w, -0.58, 0.58);
        this.dy[i] = clamp(this.dy[i] + ly * directDispGain * w, -0.58, 0.58);
        this.dz[i] = clamp(this.dz[i] + lz * directDispGain * w, -0.58, 0.58);
      }

      this.vx[i] = clamp(this.vx[i] + lx * velGain * w, -4.5, 4.5);
      this.vy[i] = clamp(this.vy[i] + ly * velGain * w, -4.5, 4.5);
      this.vz[i] = clamp(this.vz[i] + lz * velGain * w, -4.5, 4.5);
      this.heat[i] = Math.min(1, this.heat[i] + w * (strong ? 0.9 : 0.45));
    }
  }

  private stepClothPhysics(dt: number) {
    const subSteps = 2;
    const h = dt / subSteps;
    const kAnchor = this.isScratching ? 6.0 : 24.0;
    const kNbr = 3.8; // per-neighbor coupling (x6 neighbors ≈ 22.8 smooth elastic drape)
    const damp = Math.exp(-(this.isScratching ? 4.5 : 5.0) * h);
    const heatDecay = Math.exp(-dt * 2.1);

    const { dx, dy, dz, vx, vy, vz, heat, nbrIdx } = this;

    for (let s = 0; s < subSteps; s++) {
      for (let i = 0; i < N0; i++) {
        const x = dx[i];
        const y = dy[i];
        const z = dz[i];

        let sumX = 0;
        let sumY = 0;
        let sumZ = 0;
        const base = i * KNBR;
        for (let k = 0; k < KNBR; k++) {
          const nb = nbrIdx[base + k];
          sumX += dx[nb];
          sumY += dy[nb];
          sumZ += dz[nb];
        }

        const fx = -kAnchor * x + kNbr * (sumX - KNBR * x);
        const fy = -kAnchor * y + kNbr * (sumY - KNBR * y);
        const fz = -kAnchor * z + kNbr * (sumZ - KNBR * z);

        vx[i] = (vx[i] + fx * h) * damp;
        vy[i] = (vy[i] + fy * h) * damp;
        vz[i] = (vz[i] + fz * h) * damp;
      }

      for (let i = 0; i < N0; i++) {
        dx[i] = clamp(dx[i] + vx[i] * h, -0.62, 0.62);
        dy[i] = clamp(dy[i] + vy[i] * h, -0.62, 0.62);
        dz[i] = clamp(dz[i] + vz[i] * h, -0.62, 0.62);
      }
    }

    for (let i = 0; i < N0; i++) {
      heat[i] *= heatDecay;
    }
  }

  frame(now: number) {
    const { g, W, H, pts, bars } = this;
    if (!W || !H) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - (this.last || now)) / 1000));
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

    const gain = 1 / Math.max(0.35, this.peak);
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
    this.ay += this.spd * dt;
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
    this.currentAx = 0.28 + this.mouse.y * 0.3;

    this.stepClothPhysics(dt);

    const ca = Math.cos(this.ay);
    const sa = Math.sin(this.ay);
    const cX = Math.cos(this.currentAx);
    const sX = Math.sin(this.currentAx);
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

    for (let idx = 0; idx < pts.length; idx++) {
      const p = pts[idx];
      const exA = p.ex ? this.flat : 1;
      if (exA < 0.02) continue;
      const e = Math.min(1, Math.max(0, (T - p.dl * 0.25) / 0.55));
      const q = 1 - Math.pow(1 - e, 3);
      const f = (1 - q) * 0.18;
      const d =
        (1 +
          this.amp * Math.sin(p.y * 4 + T * 2.1) * Math.sin(p.a * 3 - T * 1.7) +
          off * 0.55 * Math.sin(p.s + T * 3)) *
        (0.85 + 0.15 * q);

      // Include local cloth elastic displacement (zero lag when scratched)
      const oxL = p.ex ? 0 : this.dx[idx];
      const oyL = p.ex ? 0 : this.dy[idx];
      const ozL = p.ex ? 0 : this.dz[idx];

      const x0 = p.x * d + p.sx * f + oxL;
      const y0 = p.y * d + p.sy * f + oyL;
      const z0 = p.z * d + p.sz * f + ozL;
      const z1 = -x0 * sa + z0 * ca;
      let tx = x0 * ca + z0 * sa;
      let ty = y0 * cX - z1 * sX;
      let tz = y0 * sX + z1 * cX;
      let tk = p.k;

      if (this.mode === 1) {
        tx = ((p.bi - HB) / HB) * 1.35 + Math.sin(T * 3 + p.s) * 0.008 + oxL * 0.75;
        ty = p.gs * p.bt * bars[p.bi] * 0.95 + Math.sin(T * 4 + p.s) * 0.01 + oyL * 0.75;
        tz = 0.5 + p.dl * 0.35 + ozL * 0.75;
        const ya = Math.abs(ty);
        tk = ya > 0.55 ? 2 : ya > 0.25 ? 1 : 0;
      }

      if (!p.init) {
        p.cx = tx;
        p.cy = ty;
        p.cz = tz;
        p.init = true;
      } else {
        // Fast tracking on sphere so cloth scratches respond immediately under cursor
        const r =
          this.mode === 0 ? 1 - Math.exp(-dt * 26) : 1 - Math.exp(-dt * (4 + p.dl * 6));
        p.cx += (tx - p.cx) * r;
        p.cy += (ty - p.cy) * r;
        p.cz += (tz - p.cz) * r;
      }

      const pf = 1 / (1 - Math.min(p.cz, 2) * 0.3 * (1 - 0.9 * this.flat));
      p.prx = p.cx * pf;
      p.pry = p.cy * pf;
      p.prz = p.cz;

      const dep = Math.max(0, Math.min(1, (p.cz + 1) / 2));
      const clothGlow = p.ex ? 0 : Math.min(1, Math.hypot(oxL, oyL, ozL) * 2.5 + this.heat[idx] * 0.4);
      g.globalAlpha =
        Math.min(
          1,
          (0.3 + 0.7 * dep * dep) *
            (0.7 + 0.3 * Math.sin(T * 2.4 + p.s)) *
            (0.2 + 0.8 * q) *
            (1 + aud * 0.5 + clothGlow * 0.35)
        ) * exA;
      if (tk !== lk) {
        g.fillStyle = cols[tk];
        lk = tk;
      }
      const s = (0.85 + dep * 1.6) * sf * pf * (1 + aud * 0.9 + clothGlow * 0.28);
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
    if (paused) {
      eng.current?.setScratching(false);
      const stage = cvRef.current?.parentElement?.parentElement;
      if (stage) stage.style.cursor = "";
    } else if (!document.hidden) {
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

    // Interactive Cloth Scratch & Swipe Physics (never blocks foreground inputs/cards)
    let isDragging = false;
    let prevPtrX = 0;
    let prevPtrY = 0;
    const stageElem = targetElem.parentElement;

    const isInteractiveElement = (target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return false;
      return Boolean(
        target.closest(
          'button, input, textarea, select, a, [role="button"], aside, header, .glass-surface, [data-no-globe-drag]'
        )
      );
    };

    const setStageCursor = (cursor: string) => {
      if (stageElem) {
        stageElem.style.cursor = cursor;
      }
    };

    const onPointerDown = (ev: PointerEvent) => {
      if (pausedRef.current || ev.button !== 0 || isInteractiveElement(ev.target)) return;
      const rect = cv.getBoundingClientRect();
      if (
        ev.clientX < rect.left ||
        ev.clientX > rect.right ||
        ev.clientY < rect.top ||
        ev.clientY > rect.bottom
      ) {
        return;
      }
      const x = ev.clientX - rect.left;
      const y = ev.clientY - rect.top;
      const { cx, cy, R } = e.getHitSphere();
      if (Math.hypot(x - cx, y - cy) <= R * 1.25) {
        ev.preventDefault();
        isDragging = true;
        prevPtrX = x;
        prevPtrY = y;
        e.setScratching(true);
        e.scratchAt(x, y, 0, 4, true);
        setStageCursor("grabbing");
      }
    };

    const onPointerMove = (ev: PointerEvent) => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      e.mouse.x = Math.max(-0.5, Math.min(0.5, (ev.clientX - w / 2) / w));
      e.mouse.y = Math.max(-0.5, Math.min(0.5, (ev.clientY - h / 2) / h));

      if (pausedRef.current) return;
      const rect = cv.getBoundingClientRect();
      const x = ev.clientX - rect.left;
      const y = ev.clientY - rect.top;

      if (isDragging) {
        const dx = x - prevPtrX;
        const dy = y - prevPtrY;
        prevPtrX = x;
        prevPtrY = y;
        e.scratchAt(x, y, dx, dy, true);
        return;
      }

      if (isInteractiveElement(ev.target)) {
        setStageCursor("");
        return;
      }

      const { cx, cy, R } = e.getHitSphere();
      const dist = Math.hypot(x - cx, y - cy);

      if ((ev.buttons & 1) === 1 && dist <= R * 1.25) {
        isDragging = true;
        e.setScratching(true);
        setStageCursor("grabbing");
        const dx = prevPtrX ? x - prevPtrX : 0;
        const dy = prevPtrY ? y - prevPtrY : 0;
        prevPtrX = x;
        prevPtrY = y;
        e.scratchAt(x, y, dx, dy, true);
        return;
      }

      if (dist <= R * 1.04) {
        setStageCursor("grab");
        const dx = prevPtrX ? x - prevPtrX : 0;
        const dy = prevPtrY ? y - prevPtrY : 0;
        if (Math.hypot(dx, dy) >= 2.5) {
          e.scratchAt(x, y, dx, dy, false);
        }
      } else {
        setStageCursor("");
      }
      prevPtrX = x;
      prevPtrY = y;
    };

    const endDrag = () => {
      if (isDragging) {
        isDragging = false;
        e.setScratching(false);
        setStageCursor("");
      }
    };

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
    window.addEventListener("blur", endDrag);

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

    // Dev-only window hook:
    // window.__globe = { setState(s), setSpectrum(u8|null), scratch(x, y, dx, dy), getInfo(), toggle() }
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
      scratch: (x: number, y: number, dx = 28, dy = 14) => {
        e.scratchAt(x, y, dx, dy, true);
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
          clothEnergy: e.getClothEnergy(),
          maxClothStretch: e.getMaxClothStretch(),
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
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("pointercancel", endDrag);
      window.removeEventListener("blur", endDrag);
      setStageCursor("");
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
