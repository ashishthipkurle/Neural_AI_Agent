import { Pt, Drawing, CandleData } from './drawingTypes';

export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1.0];
export const FIB_COLORS = [
  '#8a879c', // 0
  '#e5484d', // 0.236
  '#f59e0b', // 0.382
  '#0f9d74', // 0.5
  '#0ea5e9', // 0.618
  '#7c4dff', // 0.786
  '#8a879c', // 1.0
];

export function calculateFibPrice(aPrice: number, bPrice: number, level: number): number {
  return bPrice + (aPrice - bPrice) * level;
}

export interface CoordinateAdapters {
  timeToX: (t: number) => number;
  xToTime: (x: number) => number;
  priceToY: (p: number) => number;
  yToPrice: (y: number) => number;
  candleIndexToX: (i: number) => number;
  xToCandleIndex: (x: number) => number;
  barStep: number;
  plotWidth: number;
  plotHeight: number;
  topPadding: number;
  candleAreaHeight: number;
}

export function createCoordinateAdapters(
  candles: CandleData[],
  startIdx: number,
  endIdx: number,
  reservedBars: number,
  plotWidth: number,
  plotHeight: number,
  topPadding: number,
  candleAreaHeight: number,
  minPrice: number,
  maxPrice: number
): CoordinateAdapters {
  const visibleCount = Math.max(1, endIdx - startIdx + 1);
  const totalSteps = visibleCount + reservedBars;
  const barStep = plotWidth / Math.max(10, totalSteps);
  const priceRange = maxPrice - minPrice || 1;

  const candleIndexToX = (i: number): number => {
    return (i - startIdx) * barStep + barStep * 0.5;
  };

  const xToCandleIndex = (x: number): number => {
    return (x - barStep * 0.5) / barStep + startIdx;
  };

  const timeToX = (t: number): number => {
    if (!candles || candles.length === 0) return 0;
    const n = candles.length;
    if (n === 1) return candleIndexToX(0);

    const firstTime = candles[0].time;
    const lastTime = candles[n - 1].time;

    if (t <= firstTime) {
      const dt = candles[1].time - candles[0].time || 60;
      const frac = (t - firstTime) / dt;
      return candleIndexToX(frac);
    }

    if (t >= lastTime) {
      const dt = candles[n - 1].time - candles[n - 2].time || 60;
      const frac = (n - 1) + (t - lastTime) / dt;
      return candleIndexToX(frac);
    }

    // Binary search for interval
    let low = 0;
    let high = n - 1;
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      if (candles[mid].time <= t && (mid === n - 1 || candles[mid + 1].time > t)) {
        const dt = (candles[mid + 1]?.time || candles[mid].time + 60) - candles[mid].time || 60;
        const frac = mid + (t - candles[mid].time) / dt;
        return candleIndexToX(frac);
      }
      if (candles[mid].time < t) {
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return candleIndexToX(0);
  };

  const xToTime = (x: number): number => {
    if (!candles || candles.length === 0) return Date.now() / 1000;
    const n = candles.length;
    if (n === 1) return candles[0].time;

    const frac = xToCandleIndex(x);

    if (frac <= 0) {
      const dt = candles[1].time - candles[0].time || 60;
      return candles[0].time + frac * dt;
    }

    if (frac >= n - 1) {
      const dt = candles[n - 1].time - candles[n - 2].time || 60;
      return candles[n - 1].time + (frac - (n - 1)) * dt;
    }

    const k = Math.floor(frac);
    const f = frac - k;
    const dt = candles[k + 1].time - candles[k].time;
    return candles[k].time + f * dt;
  };

  const priceToY = (p: number): number => {
    return topPadding + candleAreaHeight - ((p - minPrice) / priceRange) * candleAreaHeight;
  };

  const yToPrice = (y: number): number => {
    const ratio = (topPadding + candleAreaHeight - y) / candleAreaHeight;
    return minPrice + ratio * priceRange;
  };

  return {
    timeToX,
    xToTime,
    priceToY,
    yToPrice,
    candleIndexToX,
    xToCandleIndex,
    barStep,
    plotWidth,
    plotHeight,
    topPadding,
    candleAreaHeight,
  };
}

// Distance from point (px, py) to segment (x1, y1)-(x2, y2)
export function distToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const u = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const projX = x1 + u * dx;
  const projY = y1 + u * dy;
  return Math.hypot(px - projX, py - projY);
}

export interface HitResult {
  drawing: Drawing;
  handle: 'a' | 'b' | null;
}

export function hitTest(
  px: number,
  py: number,
  drawings: Drawing[],
  adapters: CoordinateAdapters,
  hitRadius = 7,
  handleRadius = 9
): HitResult | null {
  const { timeToX, priceToY, plotWidth } = adapters;

  // 1. Handles first (handle priority)
  for (let i = drawings.length - 1; i >= 0; i--) {
    const d = drawings[i];
    if (d.kind === 'trend' || d.kind === 'fib' || d.kind === 'rect') {
      const ax = timeToX(d.a.t);
      const ay = priceToY(d.a.p);
      const bx = timeToX(d.b.t);
      const by = priceToY(d.b.p);

      if (Math.hypot(px - ax, py - ay) <= handleRadius) {
        return { drawing: d, handle: 'a' };
      }
      if (Math.hypot(px - bx, py - by) <= handleRadius) {
        return { drawing: d, handle: 'b' };
      }
    } else if (d.kind === 'hline') {
      const ax = timeToX(d.a.t);
      const ay = priceToY(d.a.p);
      if (Math.hypot(px - ax, py - ay) <= handleRadius) {
        return { drawing: d, handle: 'a' };
      }
    } else if (d.kind === 'text') {
      const ax = timeToX(d.a.t);
      const ay = priceToY(d.a.p);
      if (Math.hypot(px - ax, py - ay) <= handleRadius) {
        return { drawing: d, handle: 'a' };
      }
    }
  }

  // 2. Bodies second
  for (let i = drawings.length - 1; i >= 0; i--) {
    const d = drawings[i];

    if (d.kind === 'trend') {
      const ax = timeToX(d.a.t);
      const ay = priceToY(d.a.p);
      const bx = timeToX(d.b.t);
      const by = priceToY(d.b.p);
      if (distToSegment(px, py, ax, ay, bx, by) <= hitRadius) {
        return { drawing: d, handle: null };
      }
    } else if (d.kind === 'hline') {
      const ay = priceToY(d.a.p);
      if (Math.abs(py - ay) <= hitRadius && px >= 0 && px <= plotWidth) {
        return { drawing: d, handle: null };
      }
    } else if (d.kind === 'fib') {
      const ax = timeToX(d.a.t);
      const ay = priceToY(d.a.p);
      const bx = timeToX(d.b.t);
      const by = priceToY(d.b.p);

      // Check connector line
      if (distToSegment(px, py, ax, ay, bx, by) <= hitRadius) {
        return { drawing: d, handle: null };
      }

      // Check each level line
      const minX = Math.min(ax, bx);
      if (px >= minX && px <= plotWidth) {
        for (const lvl of FIB_LEVELS) {
          const p = calculateFibPrice(d.a.p, d.b.p, lvl);
          const y = priceToY(p);
          if (Math.abs(py - y) <= hitRadius) {
            return { drawing: d, handle: null };
          }
        }
      }
    } else if (d.kind === 'rect') {
      const ax = timeToX(d.a.t);
      const ay = priceToY(d.a.p);
      const bx = timeToX(d.b.t);
      const by = priceToY(d.b.p);
      const minX = Math.min(ax, bx);
      const maxX = Math.max(ax, bx);
      const minY = Math.min(ay, by);
      const maxY = Math.max(ay, by);

      // Inside or within 6px border
      if (
        px >= minX - 6 &&
        px <= maxX + 6 &&
        py >= minY - 6 &&
        py <= maxY + 6
      ) {
        return { drawing: d, handle: null };
      }
    } else if (d.kind === 'brush') {
      const pts = d.pts;
      for (let j = 0; j < pts.length - 1; j++) {
        const x1 = timeToX(pts[j].t);
        const y1 = priceToY(pts[j].p);
        const x2 = timeToX(pts[j + 1].t);
        const y2 = priceToY(pts[j + 1].p);
        if (distToSegment(px, py, x1, y1, x2, y2) <= hitRadius) {
          return { drawing: d, handle: null };
        }
      }
    } else if (d.kind === 'text') {
      const ax = timeToX(d.a.t);
      const ay = priceToY(d.a.p);
      // Rough text pill bbox: width estimated from text length (~7px/char) + 20px padding
      const textWidth = Math.max(40, d.text.length * 7 + 20);
      const textHeight = 22;
      const x1 = ax - 4;
      const x2 = ax + textWidth;
      const y1 = ay - textHeight / 2;
      const y2 = ay + textHeight / 2;
      if (px >= x1 && px <= x2 && py >= y1 && py <= y2) {
        return { drawing: d, handle: null };
      }
    }
  }

  return null;
}

export interface MagnetSnapResult {
  x: number;
  y: number;
  pt: Pt;
  snapped: boolean;
}

export function findMagnetSnap(
  px: number,
  py: number,
  candles: CandleData[],
  adapters: CoordinateAdapters,
  snapRadius = 16
): MagnetSnapResult {
  const { candleIndexToX, xToCandleIndex, priceToY } = adapters;
  if (!candles || candles.length === 0) {
    return {
      x: px,
      y: py,
      pt: { t: adapters.xToTime(px), p: adapters.yToPrice(py) },
      snapped: false,
    };
  }

  const rawIdx = xToCandleIndex(px);
  const nearestIdx = Math.round(rawIdx);

  if (nearestIdx >= 0 && nearestIdx < candles.length) {
    const c = candles[nearestIdx];
    const candX = candleIndexToX(nearestIdx);

    // If candle X is within snapRadius
    if (Math.abs(px - candX) <= snapRadius) {
      const prices = [c.open, c.high, c.low, c.close];
      let bestPrice = c.close;
      let bestDist = Infinity;
      let bestY = py;

      for (const p of prices) {
        const y = priceToY(p);
        const dist = Math.hypot(px - candX, py - y);
        if (dist < bestDist) {
          bestDist = dist;
          bestPrice = p;
          bestY = y;
        }
      }

      if (bestDist <= snapRadius) {
        return {
          x: candX,
          y: bestY,
          pt: { t: c.time, p: bestPrice },
          snapped: true,
        };
      }

      // Snap time only if price is far
      return {
        x: candX,
        y: py,
        pt: { t: c.time, p: adapters.yToPrice(py) },
        snapped: true,
      };
    }
  }

  return {
    x: px,
    y: py,
    pt: { t: adapters.xToTime(px), p: adapters.yToPrice(py) },
    snapped: false,
  };
}

// Technical indicator functions
export function computeSMA(data: number[], period: number): (number | null)[] {
  if (!data || data.length < period) return data ? data.map(() => null) : [];
  const sma: (number | null)[] = [];
  for (let i = 0; i < data.length; i++) {
    if (i < period - 1) {
      sma.push(null);
    } else {
      let sum = 0;
      for (let j = 0; j < period; j++) sum += data[i - j];
      sma.push(sum / period);
    }
  }
  return sma;
}

export function computeEMA(data: number[], period: number): (number | null)[] {
  if (!data || data.length === 0) return [];
  const k = 2 / (period + 1);
  const ema: (number | null)[] = [data[0]];
  for (let i = 1; i < data.length; i++) {
    const prev = ema[i - 1] ?? data[i];
    ema.push(data[i] * k + prev * (1 - k));
  }
  return ema;
}

export function computeBollinger(data: number[], period = 20, multiplier = 2) {
  const sma = computeSMA(data, period);
  const upper: (number | null)[] = [];
  const lower: (number | null)[] = [];

  for (let i = 0; i < data.length; i++) {
    const currentSma = sma[i];
    if (currentSma === null) {
      upper.push(null);
      lower.push(null);
    } else {
      let variance = 0;
      for (let j = 0; j < period; j++) {
        variance += Math.pow(data[i - j] - currentSma, 2);
      }
      const std = Math.sqrt(variance / period);
      upper.push(currentSma + multiplier * std);
      lower.push(currentSma - multiplier * std);
    }
  }
  return { sma, upper, lower };
}

export function computeVWAP(candles: CandleData[]): (number | null)[] {
  if (!candles || candles.length === 0) return [];
  const vwap: (number | null)[] = [];
  let cumVol = 0;
  let cumVolPrice = 0;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const typicalPrice = (c.high + c.low + c.close) / 3;
    const vol = c.volume || 1;
    cumVol += vol;
    cumVolPrice += typicalPrice * vol;
    vwap.push(cumVol > 0 ? cumVolPrice / cumVol : null);
  }
  return vwap;
}

export interface ViewRange {
  startIdx: number;
  endIdx: number;
}

/**
 * Reconcile chart X viewport across live candle appends, rolling window shifts,
 * or full dataset switches without breaking user zoom, historical pan, or Y-axis scale.
 */
export function reconcileViewportOnCandlesUpdate(
  prevRange: ViewRange,
  prevCandles: CandleData[],
  nextCandles: CandleData[],
  forceReset = false
): { range: ViewRange; isNewSeries: boolean } {
  const nextLen = nextCandles.length;
  if (nextLen === 0) {
    return { range: { startIdx: 0, endIdx: 0 }, isNewSeries: forceReset };
  }

  const prevLen = prevCandles.length;
  const uninitialized =
    prevLen === 0 || (prevRange.startIdx === 0 && prevRange.endIdx === 0 && nextLen > 1);
  if (forceReset || uninitialized) {
    return { range: { startIdx: 0, endIdx: nextLen - 1 }, isNewSeries: true };
  }

  const nextTimeToIdx = new Map<number, number>();
  for (let i = 0; i < nextLen; i++) {
    nextTimeToIdx.set(nextCandles[i].time, i);
  }

  let matchedPrevIdx = -1;
  let matchedNextIdx = -1;
  for (let i = 0; i < prevLen; i++) {
    const ni = nextTimeToIdx.get(prevCandles[i].time);
    if (ni !== undefined) {
      matchedPrevIdx = i;
      matchedNextIdx = ni;
      break;
    }
  }

  if (matchedPrevIdx === -1) {
    return { range: { startIdx: 0, endIdx: nextLen - 1 }, isNewSeries: true };
  }

  const indexShift = matchedNextIdx - matchedPrevIdx;
  const span = Math.max(10, prevRange.endIdx - prevRange.startIdx);
  const wasFullView =
    prevRange.startIdx <= 0 && prevRange.endIdx >= prevLen - 1 && prevRange.endIdx <= prevLen + 1;
  if (wasFullView && span >= prevLen - 1) {
    return { range: { startIdx: 0, endIdx: nextLen - 1 }, isNewSeries: false };
  }

  const wasAtLiveEdge = prevRange.endIdx >= prevLen - 2;
  if (wasAtLiveEdge) {
    const rightPadding = Math.min(20, prevRange.endIdx - (prevLen - 1));
    const newEnd = Math.min(nextLen + 20, nextLen - 1 + rightPadding);
    const newStart = Math.max(-20, newEnd - span);
    return { range: { startIdx: newStart, endIdx: newEnd }, isNewSeries: false };
  }

  const shiftedStart = Math.max(-20, Math.min(nextLen - 10, prevRange.startIdx + indexShift));
  const shiftedEnd = Math.min(nextLen + 20, Math.max(shiftedStart + 10, shiftedStart + span));
  return { range: { startIdx: shiftedStart, endIdx: shiftedEnd }, isNewSeries: false };
}
