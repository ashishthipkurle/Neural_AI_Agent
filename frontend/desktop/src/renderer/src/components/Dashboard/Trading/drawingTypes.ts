export interface CandleData {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type Pt = { t: number; p: number }; // t = bar time (unix timestamp in seconds), p = price

export type Drawing =
  | { id: string; kind: 'trend' | 'fib' | 'rect'; a: Pt; b: Pt; color: string; dashed: boolean }
  | { id: string; kind: 'hline'; a: Pt; color: string; dashed: boolean }
  | { id: string; kind: 'brush'; pts: Pt[]; color: string; dashed: boolean }
  | { id: string; kind: 'text'; a: Pt; text: string; color: string; dashed: boolean };

export type DrawingTool =
  | 'cursor'
  | 'trend'
  | 'hline'
  | 'fib'
  | 'rect'
  | 'brush'
  | 'text'
  | 'measure'
  | 'zoom';

export interface IndicatorsConfig {
  volume: boolean;
  sma20: boolean;
  ema50: boolean;
  bollinger: boolean;
  vwap: boolean;
  pdhPdl: boolean;
  orbLevels: boolean;
  rekhaSr: boolean;
  aiLevels: boolean;
  candlePatterns: boolean;
  aiSignals: boolean;
  forecast: boolean;
}

export const DEFAULT_ML_INDICATORS: IndicatorsConfig = {
  volume: true,
  sma20: false,
  ema50: true,
  bollinger: false,
  vwap: false,
  pdhPdl: true,
  orbLevels: true,
  rekhaSr: true,
  aiLevels: true,
  candlePatterns: true,
  aiSignals: true,
  forecast: true,
};

export const DEFAULT_BB_INDICATORS: IndicatorsConfig = {
  volume: true,
  sma20: true,
  ema50: false,
  bollinger: true,
  vwap: false,
  pdhPdl: false,
  orbLevels: false,
  rekhaSr: false,
  aiLevels: false,
  candlePatterns: false,
  aiSignals: false,
  forecast: false,
};

export const STYLE_COLORS = [
  '#0ea5e9', // Sky (bright)
  '#7c4dff', // Violet (AI)
  '#0f9d74', // Green (Up)
  '#e5484d', // Red (Down)
  '#f59e0b', // Amber (Warning)
  '#16151f', // Dark text
];

export const TOOL_HINTS: Record<DrawingTool, string> = {
  cursor: 'Cursor: Select, move, edit, or drag empty space to pan',
  trend: 'Trend line: Click and drag, or click twice to place endpoints',
  hline: 'Horizontal line: Click chart to anchor a price level with axis tag',
  fib: 'Fib retracement: Click first and second point to anchor Fibonacci levels',
  rect: 'Rectangle: Click and drag or click two corners',
  brush: 'Brush: Click and drag to draw freehand',
  text: 'Text note: Click chart to place note (Enter commits, Esc cancels)',
  measure: 'Measure: Drag to measure price delta, percent, and bar count',
  zoom: 'Zoom: Drag a box around the time range to zoom in',
};
