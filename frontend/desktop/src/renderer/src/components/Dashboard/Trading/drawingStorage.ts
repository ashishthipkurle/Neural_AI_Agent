import { Drawing, IndicatorsConfig, DEFAULT_ML_INDICATORS, DEFAULT_BB_INDICATORS } from './drawingTypes';
import { safeSet } from '../../../lib/safeStorage';

const DRAWINGS_STORAGE_KEY = 'neural_chart_drawings_v1';
const INDICATORS_STORAGE_KEY = 'neural_chart_indicators_v2';

interface DrawingsStorageV1 {
  version: 1;
  drawings: Record<string, Drawing[]>;
}

interface IndicatorsStorageV1 {
  version: 1;
  panels: Record<string, IndicatorsConfig>;
}

// In-memory cache for fast lookups
let drawingsCache: Record<string, Drawing[]> | null = null;
let indicatorsCache: Record<string, IndicatorsConfig> | null = null;

// Debounce timer for saving drawings
let saveDrawingsTimer: any = null;
let saveIndicatorsTimer: any = null;

export function buildDrawingsKey(panelId: string, symbol: string, timeframe: string): string {
  return `${panelId}|${symbol}|${timeframe}`;
}

function isValidPt(pt: any): boolean {
  return pt && typeof pt.t === 'number' && !isNaN(pt.t) && typeof pt.p === 'number' && !isNaN(pt.p);
}

function validateAndCleanDrawing(d: any): Drawing | null {
  if (!d || typeof d !== 'object' || typeof d.id !== 'string') return null;
  const color = typeof d.color === 'string' ? d.color : '#0ea5e9';
  const dashed = Boolean(d.dashed);

  if (d.kind === 'trend' || d.kind === 'fib' || d.kind === 'rect') {
    if (isValidPt(d.a) && isValidPt(d.b)) {
      return { id: d.id, kind: d.kind, a: d.a, b: d.b, color, dashed };
    }
  } else if (d.kind === 'hline') {
    if (isValidPt(d.a)) {
      return { id: d.id, kind: 'hline', a: d.a, color, dashed };
    }
  } else if (d.kind === 'brush') {
    if (Array.isArray(d.pts) && d.pts.length >= 2 && d.pts.every(isValidPt)) {
      return { id: d.id, kind: 'brush', pts: d.pts, color, dashed };
    }
  } else if (d.kind === 'text') {
    if (isValidPt(d.a) && typeof d.text === 'string') {
      return { id: d.id, kind: 'text', a: d.a, text: d.text, color, dashed };
    }
  }

  return null;
}

export function loadAllDrawings(): Record<string, Drawing[]> {
  if (drawingsCache !== null) {
    return drawingsCache;
  }

  try {
    const raw = localStorage.getItem(DRAWINGS_STORAGE_KEY);
    if (!raw) {
      drawingsCache = {};
      return drawingsCache;
    }

    const parsed: DrawingsStorageV1 = JSON.parse(raw);
    if (parsed && parsed.version === 1 && typeof parsed.drawings === 'object') {
      const cleaned: Record<string, Drawing[]> = {};
      for (const [key, list] of Object.entries(parsed.drawings)) {
        if (Array.isArray(list)) {
          const validItems: Drawing[] = [];
          for (const item of list) {
            const cleanedItem = validateAndCleanDrawing(item);
            if (cleanedItem) validItems.push(cleanedItem);
          }
          cleaned[key] = validItems;
        }
      }
      drawingsCache = cleaned;
      return drawingsCache;
    }
  } catch (err) {
    console.warn('[drawingStorage] Corrupted drawings storage data ignored:', err);
  }

  drawingsCache = {};
  return drawingsCache;
}

export function loadDrawingsFor(panelId: string, symbol: string, timeframe: string): Drawing[] {
  const all = loadAllDrawings();
  const key = buildDrawingsKey(panelId, symbol, timeframe);
  return all[key] ? [...all[key]] : [];
}

export function saveDrawingsFor(
  panelId: string,
  symbol: string,
  timeframe: string,
  drawings: Drawing[]
): void {
  const all = loadAllDrawings();
  const key = buildDrawingsKey(panelId, symbol, timeframe);
  all[key] = drawings;
  drawingsCache = all;

  if (saveDrawingsTimer) clearTimeout(saveDrawingsTimer);
  saveDrawingsTimer = setTimeout(() => {
    try {
      const payload: DrawingsStorageV1 = {
        version: 1,
        drawings: all,
      };
      const jsonStr = JSON.stringify(payload);
      safeSet(DRAWINGS_STORAGE_KEY, jsonStr);
    } catch (err) {
      console.warn('[drawingStorage] Failed to save drawings to localStorage:', err);
    }
  }, 300);
}

export function clearDrawingsFor(
  panelId: string,
  symbol: string,
  timeframe: string
): number {
  const all = loadAllDrawings();
  const key = buildDrawingsKey(panelId, symbol, timeframe);
  const count = all[key] ? all[key].length : 0;
  delete all[key];
  drawingsCache = all;

  try {
    const payload: DrawingsStorageV1 = {
      version: 1,
      drawings: all,
    };
    safeSet(DRAWINGS_STORAGE_KEY, JSON.stringify(payload));
  } catch (err) {
    console.warn('[drawingStorage] Failed to clear drawings:', err);
  }

  return count;
}

export function loadIndicatorsConfig(panelId: string): IndicatorsConfig {
  const defaultConf = panelId === 'BB' ? DEFAULT_BB_INDICATORS : DEFAULT_ML_INDICATORS;

  if (indicatorsCache && indicatorsCache[panelId]) {
    return { ...defaultConf, ...indicatorsCache[panelId] };
  }

  try {
    const raw = localStorage.getItem(INDICATORS_STORAGE_KEY);
    if (raw) {
      const parsed: IndicatorsStorageV1 = JSON.parse(raw);
      if (parsed && parsed.version === 1 && parsed.panels && parsed.panels[panelId]) {
        indicatorsCache = parsed.panels;
        return { ...defaultConf, ...parsed.panels[panelId] };
      }
    }
  } catch (err) {
    console.warn('[drawingStorage] Corrupted indicators storage data ignored:', err);
  }

  return { ...defaultConf };
}

export function saveIndicatorsConfig(panelId: string, config: IndicatorsConfig): void {
  if (!indicatorsCache) indicatorsCache = {};
  indicatorsCache[panelId] = config;

  if (saveIndicatorsTimer) clearTimeout(saveIndicatorsTimer);
  saveIndicatorsTimer = setTimeout(() => {
    try {
      const payload: IndicatorsStorageV1 = {
        version: 1,
        panels: indicatorsCache || {},
      };
      safeSet(INDICATORS_STORAGE_KEY, JSON.stringify(payload));
    } catch (err) {
      console.warn('[drawingStorage] Failed to save indicators config:', err);
    }
  }, 300);
}
