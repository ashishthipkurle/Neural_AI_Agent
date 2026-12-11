import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { CandleData, Signal } from '../../../store/tradingStore';
import {
  Pt,
  Drawing,
  DrawingTool,
  IndicatorsConfig,
  DEFAULT_ML_INDICATORS,
} from './drawingTypes';
import {
  createCoordinateAdapters,
  CoordinateAdapters,
  hitTest,
  findMagnetSnap,
  calculateFibPrice,
  FIB_LEVELS,
  FIB_COLORS,
  computeSMA,
  computeEMA,
  computeBollinger,
  computeVWAP,
} from './drawingMath';
import FloatingStyleBar from './FloatingStyleBar';

export interface CandleChartProps {
  panelId: string;
  candles: CandleData[];
  indicators?: any;
  signals?: Signal[];
  mode: 'ML' | 'BB';
  activeTool: DrawingTool;
  setActiveTool: (tool: DrawingTool) => void;
  isMagnet: boolean;
  isLocked: boolean;
  isHidden: boolean;
  drawings: Drawing[];
  onAddDrawing: (drawing: Drawing) => void;
  onUpdateDrawing: (drawing: Drawing) => void;
  onDeleteDrawing: (id: string) => void;
  onUndo: () => void;
  indicatorsConfig: IndicatorsConfig;
  onShowToast: (message: string) => void;
}

export default function CandleChart({
  panelId,
  candles,
  indicators,
  signals = [],
  mode,
  activeTool,
  setActiveTool,
  isMagnet,
  isLocked,
  isHidden,
  drawings,
  onAddDrawing,
  onUpdateDrawing,
  onDeleteDrawing,
  onUndo,
  indicatorsConfig = DEFAULT_ML_INDICATORS,
  onShowToast,
}: CandleChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Viewport / zoom / pan state: indices in candles array
  const [viewRange, setViewRange] = useState<{ startIdx: number; endIdx: number }>({
    startIdx: 0,
    endIdx: Math.max(0, candles.length - 1),
  });

  // Keep viewRange updated when candles change initially or grow
  useEffect(() => {
    if (candles.length > 0) {
      setViewRange((prev) => {
        // If initial mount or reset, take all candles
        if (prev.endIdx === 0 && prev.startIdx === 0 && candles.length > 1) {
          return { startIdx: 0, endIdx: candles.length - 1 };
        }
        // If candles appended at end, keep right edge anchored
        if (prev.endIdx >= candles.length - 3) {
          const count = prev.endIdx - prev.startIdx;
          return {
            startIdx: Math.max(0, candles.length - 1 - count),
            endIdx: candles.length - 1,
          };
        }
        return prev;
      });
    }
  }, [candles.length]);

  // Selected drawing
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const selectedDrawing = useMemo(() => {
    return drawings.find((d) => d.id === selectedDrawingId) || null;
  }, [drawings, selectedDrawingId]);

  // Crosshair state
  const mousePosRef = useRef<{ x: number; y: number; active: boolean }>({ x: 0, y: 0, active: false });
  const [hoverData, setHoverData] = useState<{
    time: string;
    open: number;
    high: number;
    low: number;
    close: number;
  } | null>(null);

  // Transient interactive states
  const isDraggingDrawingRef = useRef<{
    drawingId: string;
    handle: 'a' | 'b' | null;
    startPt: { x: number; y: number };
    origA?: Pt;
    origB?: Pt;
    origPts?: Pt[];
  } | null>(null);

  const isPanningRef = useRef<{ startX: number; startIdx: number; endIdx: number } | null>(null);

  // Active drawing in progress
  const drawingInProgressRef = useRef<{
    tool: DrawingTool;
    startPt: Pt;
    currentPt: Pt;
    brushPts?: Pt[];
  } | null>(null);

  // Transient measure box: { a: Pt; b: Pt }
  const [transientMeasure, setTransientMeasure] = useState<{ a: Pt; b: Pt } | null>(null);

  // Text note input overlay
  const [textInput, setTextInput] = useState<{ x: number; y: number; pt: Pt } | null>(null);
  const [textInputValue, setTextInputValue] = useState('');
  const textInputRef = useRef<HTMLInputElement | null>(null);

  // Latest props stored in refs for 60fps render loop
  const candlesRef = useRef(candles);
  candlesRef.current = candles;

  const indicatorsRef = useRef(indicators);
  indicatorsRef.current = indicators;

  const signalsRef = useRef(signals);
  signalsRef.current = signals;

  const drawingsRef = useRef(drawings);
  drawingsRef.current = drawings;

  const activeToolRef = useRef(activeTool);
  activeToolRef.current = activeTool;

  const isMagnetRef = useRef(isMagnet);
  isMagnetRef.current = isMagnet;

  const isLockedRef = useRef(isLocked);
  isLockedRef.current = isLocked;

  const isHiddenRef = useRef(isHidden);
  isHiddenRef.current = isHidden;

  const selectedDrawingIdRef = useRef(selectedDrawingId);
  selectedDrawingIdRef.current = selectedDrawingId;

  const viewRangeRef = useRef(viewRange);
  viewRangeRef.current = viewRange;

  const indicatorsConfigRef = useRef(indicatorsConfig);
  indicatorsConfigRef.current = indicatorsConfig;

  // Active adapters cache ref
  const adaptersRef = useRef<CoordinateAdapters | null>(null);

  // Precomputed technical indicators
  const closes = useMemo(() => candles.map((c) => c.close), [candles]);
  const sma20 = useMemo(() => computeSMA(closes, 20), [closes]);
  const ema50 = useMemo(() => computeEMA(closes, 50), [closes]);
  const bollinger = useMemo(() => computeBollinger(closes, 20, 2), [closes]);
  const vwap = useMemo(() => computeVWAP(candles), [candles]);

  const sma20Ref = useRef(sma20);
  sma20Ref.current = sma20;
  const ema50Ref = useRef(ema50);
  ema50Ref.current = ema50;
  const bollingerRef = useRef(bollinger);
  bollingerRef.current = bollinger;
  const vwapRef = useRef(vwap);
  vwapRef.current = vwap;

  // Global Keyboard Shortcuts (Delete, Undo, Esc)
  useEffect(() => {
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      // Ignore if focus is in an input or select
      const activeEl = document.activeElement;
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT' ||
          (activeEl as HTMLElement).isContentEditable)
      ) {
        return;
      }

      // Delete or Backspace
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedDrawingIdRef.current && !isLockedRef.current) {
          e.preventDefault();
          onDeleteDrawing(selectedDrawingIdRef.current);
          setSelectedDrawingId(null);
          onShowToast('Drawing deleted');
        }
      }

      // Undo: Ctrl+Z or Cmd+Z
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        onUndo();
        onShowToast('Undo last drawing');
      }

      // Esc: cancel active draw, clear measure, clear selection, return to cursor
      if (e.key === 'Escape') {
        drawingInProgressRef.current = null;
        isDraggingDrawingRef.current = null;
        isPanningRef.current = null;
        setTransientMeasure(null);
        setTextInput(null);
        setSelectedDrawingId(null);
        if (activeToolRef.current !== 'cursor') {
          setActiveTool('cursor');
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onDeleteDrawing, onUndo, setActiveTool, onShowToast]);

  // Focus text input when it appears
  useEffect(() => {
    if (textInput) {
      setTimeout(() => textInputRef.current?.focus(), 50);
    }
  }, [textInput]);

  // 60FPS RAF Canvas Render Loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    let width = 600;
    let height = 400;
    let dpr = Math.min(2, window.devicePixelRatio || 1);

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      width = Math.max(200, Math.floor(rect.width));
      height = Math.max(160, Math.floor(rect.height));
      dpr = Math.min(2, window.devicePixelRatio || 1);

      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const resizeObserver = new ResizeObserver(resize);
    if (canvas.parentElement) {
      resizeObserver.observe(canvas.parentElement);
    }

    let isVisible = !document.hidden;
    let lastTime = performance.now();
    const handleVisibility = () => {
      isVisible = !document.hidden;
      if (isVisible) lastTime = performance.now();
    };
    document.addEventListener('visibilitychange', handleVisibility);

    let T = 0;
    let introStartTime = performance.now();
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;

    const render = (now: number) => {
      rafId = requestAnimationFrame(render);
      if (!isVisible) return;

      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      T += dt;

      const cData = candlesRef.current || [];
      const ind = indicatorsRef.current;
      const sigs = signalsRef.current || [];
      const draws = drawingsRef.current || [];
      const cfg = indicatorsConfigRef.current;
      const hidden = isHiddenRef.current;
      const locked = isLockedRef.current;
      const selectedId = selectedDrawingIdRef.current;
      const vRange = viewRangeRef.current;

      ctx.clearRect(0, 0, width, height);

      if (cData.length === 0) {
        ctx.fillStyle = '#8a879c';
        ctx.font = '12px Geist, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Waiting for chart data…', width / 2, height / 2);
        return;
      }

      // Geometry layout
      const priceAxisWidth = 66;
      const timeAxisHeight = 26;
      const topPadding = 14;
      const plotWidth = width - priceAxisWidth;
      const plotHeight = height - timeAxisHeight - topPadding;
      const volumeHeight = cfg.volume ? plotHeight * 0.12 : 0;
      const candleAreaHeight = plotHeight - volumeHeight - 8;

      // Visible candle index bounds
      const startIdx = Math.max(0, Math.min(cData.length - 1, vRange.startIdx));
      const endIdx = Math.max(startIdx, Math.min(cData.length - 1, vRange.endIdx));
      const reservedBars = cfg.forecast ? 12 : 6;

      // Calculate Autoscale Price Range across all visible candles & layers
      let minPrice = Infinity;
      let maxPrice = -Infinity;
      let maxVol = 0;

      for (let i = startIdx; i <= endIdx; i++) {
        const c = cData[i];
        if (c.low < minPrice) minPrice = c.low;
        if (c.high > maxPrice) maxPrice = c.high;
        if (c.volume > maxVol) maxVol = c.volume;

        // Account for active indicators in autoscale
        if (cfg.sma20 && sma20Ref.current[i] !== null) {
          const val = sma20Ref.current[i] as number;
          if (val < minPrice) minPrice = val;
          if (val > maxPrice) maxPrice = val;
        }
        if (cfg.ema50 && ema50Ref.current[i] !== null) {
          const val = ema50Ref.current[i] as number;
          if (val < minPrice) minPrice = val;
          if (val > maxPrice) maxPrice = val;
        }
        if (cfg.bollinger) {
          const b = bollingerRef.current;
          if (b.lower[i] !== null) minPrice = Math.min(minPrice, b.lower[i] as number);
          if (b.upper[i] !== null) maxPrice = Math.max(maxPrice, b.upper[i] as number);
        }
        if (cfg.vwap && vwapRef.current[i] !== null) {
          const val = vwapRef.current[i] as number;
          if (val < minPrice) minPrice = val;
          if (val > maxPrice) maxPrice = val;
        }
      }

      // Account for AI Levels in autoscale if visible
      const ml = ind?.ml_prediction;
      if (cfg.aiLevels && ml) {
        if (ml.target_price > 0) {
          minPrice = Math.min(minPrice, ml.target_price);
          maxPrice = Math.max(maxPrice, ml.target_price);
        }
        if (ml.stop_price > 0) {
          minPrice = Math.min(minPrice, ml.stop_price);
          maxPrice = Math.max(maxPrice, ml.stop_price);
        }
      }

      if (minPrice === Infinity || maxPrice === -Infinity) {
        minPrice = 100;
        maxPrice = 110;
      }

      // 7% vertical padding
      const padY = (maxPrice - minPrice) * 0.07 || 1;
      minPrice -= padY;
      maxPrice += padY;

      // Instantiate coordinate adapters
      const adapters = createCoordinateAdapters(
        cData,
        startIdx,
        endIdx,
        reservedBars,
        plotWidth,
        plotHeight,
        topPadding,
        candleAreaHeight,
        minPrice,
        maxPrice
      );
      adaptersRef.current = adapters;

      const { timeToX, priceToY, yToPrice, candleIndexToX, barStep } = adapters;
      const candleBodyWidth = Math.max(1.5, barStep * 0.62);

      const elapsedIntro = prefersReducedMotion ? 99 : (now - introStartTime) / 1000;
      const levelsAlpha = prefersReducedMotion ? 1 : Math.max(0, Math.min(1, (elapsedIntro - 0.5) / 0.8));

      // 1. Gridlines & Price Ticks (7 horizontal gridlines)
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(22, 21, 40, 0.06)';
      ctx.fillStyle = '#8a879c';
      ctx.font = '11px "Geist Mono", monospace';
      ctx.textAlign = 'left';

      const tickCount = 7;
      for (let t = 0; t <= tickCount; t++) {
        const price = minPrice + (t / tickCount) * (maxPrice - minPrice);
        const y = Math.round(priceToY(price)) + 0.5;

        // Gridline
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(plotWidth, y);
        ctx.stroke();

        // Right axis price text
        ctx.fillText(price.toFixed(2), plotWidth + 8, y + 4);
      }

      // Vertical gridlines (Time axis)
      const visibleCount = endIdx - startIdx + 1;
      const timeInterval = Math.max(1, Math.floor(visibleCount / 6));
      for (let i = startIdx; i <= endIdx; i += timeInterval) {
        const x = Math.round(candleIndexToX(i)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, topPadding);
        ctx.lineTo(x, topPadding + plotHeight);
        ctx.stroke();

        const c = cData[i];
        if (c) {
          const date = new Date(c.time * 1000);
          const timeStr = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
          ctx.fillText(timeStr, x - 14, height - 8);
        }
      }

      // 2. Volume Bars (if enabled)
      if (cfg.volume && maxVol > 0) {
        const volBaseY = topPadding + plotHeight;
        for (let i = startIdx; i <= endIdx; i++) {
          const c = cData[i];
          const x = candleIndexToX(i);
          const isUp = c.close >= c.open;
          const vH = (c.volume / maxVol) * volumeHeight;
          ctx.fillStyle = isUp ? 'rgba(15, 157, 116, 0.22)' : 'rgba(229, 72, 77, 0.22)';
          ctx.fillRect(x - candleBodyWidth / 2, volBaseY - vH, candleBodyWidth, vH);
        }
      }

      // 3. Technical Indicators
      // A) Bollinger Bands (if enabled)
      if (cfg.bollinger) {
        const b = bollingerRef.current;
        // Faint fill at .08
        ctx.beginPath();
        let started = false;
        for (let i = startIdx; i <= endIdx; i++) {
          if (b.upper[i] !== null) {
            const x = candleIndexToX(i);
            const y = priceToY(b.upper[i] as number);
            if (!started) {
              ctx.moveTo(x, y);
              started = true;
            } else {
              ctx.lineTo(x, y);
            }
          }
        }
        for (let i = endIdx; i >= startIdx; i--) {
          if (b.lower[i] !== null) {
            const x = candleIndexToX(i);
            const y = priceToY(b.lower[i] as number);
            ctx.lineTo(x, y);
          }
        }
        ctx.closePath();
        ctx.fillStyle = 'rgba(14, 165, 233, 0.08)';
        ctx.fill();

        // Upper & Lower dashed sky bounds
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = '#0ea5e9';

        for (const series of [b.upper, b.lower]) {
          ctx.beginPath();
          started = false;
          for (let i = startIdx; i <= endIdx; i++) {
            if (series[i] !== null) {
              const x = candleIndexToX(i);
              const y = priceToY(series[i] as number);
              if (!started) {
                ctx.moveTo(x, y);
                started = true;
              } else {
                ctx.lineTo(x, y);
              }
            }
          }
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }

      // B) SMA 20 (amber #d97706)
      if (cfg.sma20) {
        const sma = sma20Ref.current;
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#d97706';
        ctx.beginPath();
        let started = false;
        for (let i = startIdx; i <= endIdx; i++) {
          if (sma[i] !== null) {
            const x = candleIndexToX(i);
            const y = priceToY(sma[i] as number);
            if (!started) {
              ctx.moveTo(x, y);
              started = true;
            } else {
              ctx.lineTo(x, y);
            }
          }
        }
        ctx.stroke();
      }

      // C) EMA 50 (violet #7c4dff, .7 alpha)
      if (cfg.ema50) {
        const ema = ema50Ref.current;
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = 'rgba(124, 77, 255, 0.7)';
        ctx.beginPath();
        let started = false;
        for (let i = startIdx; i <= endIdx; i++) {
          if (ema[i] !== null) {
            const x = candleIndexToX(i);
            const y = priceToY(ema[i] as number);
            if (!started) {
              ctx.moveTo(x, y);
              started = true;
            } else {
              ctx.lineTo(x, y);
            }
          }
        }
        ctx.stroke();
      }

      // D) VWAP (teal #0d9488, dotted line)
      if (cfg.vwap) {
        const v = vwapRef.current;
        ctx.setLineDash([2, 3]);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#0d9488';
        ctx.beginPath();
        let started = false;
        for (let i = startIdx; i <= endIdx; i++) {
          if (v[i] !== null) {
            const x = candleIndexToX(i);
            const y = priceToY(v[i] as number);
            if (!started) {
              ctx.moveTo(x, y);
              started = true;
            } else {
              ctx.lineTo(x, y);
            }
          }
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // E) Forecast path (cone + marching ants dotted quadratic curve)
      if (cfg.forecast && ml && ml.target_price > 0 && cData.length > 0) {
        const lastIndex = cData.length - 1;
        const startX = candleIndexToX(lastIndex);
        const startY = priceToY(cData[lastIndex].close);
        const targetX = candleIndexToX(lastIndex + 10);
        const targetY = priceToY(ml.target_price);

        // Translucent sky cone
        const coneOffset = Math.abs(targetY - startY) * 0.45 + 16;
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.lineTo(targetX, targetY - coneOffset);
        ctx.lineTo(targetX, targetY + coneOffset);
        ctx.closePath();
        ctx.fillStyle = 'rgba(14, 165, 233, 0.12)';
        ctx.fill();

        // Dotted curve with marching ants
        const cpX = (startX + targetX) * 0.5;
        const cpY = startY;

        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.lineDashOffset = -T * 18;
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#0ea5e9';
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.quadraticCurveTo(cpX, cpY, targetX, targetY);
        ctx.stroke();
        ctx.restore();
      }

      // 4. Candlesticks (Up #0f9d74, Down #e5484d, 1px wick, 62% body width)
      for (let i = startIdx; i <= endIdx; i++) {
        const c = cData[i];
        const x = candleIndexToX(i);
        const isUp = c.close >= c.open;
        const color = isUp ? '#0f9d74' : '#e5484d';

        const openY = priceToY(c.open);
        const closeY = priceToY(c.close);
        const highY = priceToY(c.high);
        const lowY = priceToY(c.low);

        const bodyY = Math.min(openY, closeY);
        const bodyHeight = Math.max(1, Math.abs(openY - closeY));

        // 1px wick
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, highY);
        ctx.lineTo(x, lowY);
        ctx.stroke();

        // Candle body
        ctx.fillStyle = color;
        ctx.fillRect(x - candleBodyWidth / 2, bodyY, candleBodyWidth, bodyHeight);
      }

      // 5. AI Levels & YOLO Support / Resistance (if enabled)
      const cv = ind?.chart_vision;
      const yoloData = cv?.yolo;
      if (cfg.aiLevels && levelsAlpha > 0.05 && (ml || yoloData)) {
        const levelsToDraw: { name: string; price: number; color: string }[] = [];
        if (ml) {
          levelsToDraw.push(
            { name: mode === 'BB' ? 'Target' : 'AI target', price: ml.target_price, color: '#0ea5e9' },
            { name: mode === 'BB' ? 'Entry' : 'AI entry', price: ml.entry_price, color: '#7c4dff' },
            { name: mode === 'BB' ? 'Stop loss' : 'AI stop', price: ml.stop_price, color: '#e5484d' }
          );
        }
        if (yoloData) {
          (yoloData.support_prices || []).slice(0, 2).forEach((p: number) => {
            if (p >= minPrice && p <= maxPrice) {
              levelsToDraw.push({ name: 'Rekha Sup', price: p, color: '#0f9d74' });
            }
          });
          (yoloData.resistance_prices || []).slice(0, 2).forEach((p: number) => {
            if (p >= minPrice && p <= maxPrice) {
              levelsToDraw.push({ name: 'Rekha Res', price: p, color: '#d97706' });
            }
          });
        }

        if (levelsToDraw.length > 0) {
          ctx.save();
          ctx.globalAlpha = levelsAlpha;
          const dashOffset = -T * 12;

          levelsToDraw.forEach((lvl) => {
            if (lvl.price <= 0) return;
            const y = Math.round(priceToY(lvl.price)) + 0.5;

            // Dashed level line
            ctx.setLineDash([5, 4]);
            ctx.lineDashOffset = dashOffset;
            ctx.lineWidth = 1.2;
            ctx.strokeStyle = lvl.color;
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(plotWidth, y);
            ctx.stroke();

            // White name pill next to axis
            ctx.setLineDash([]);
            ctx.font = '10px Geist, sans-serif';
            const textMetrics = ctx.measureText(lvl.name);
            const pillW = textMetrics.width + 12;
            const pillH = 18;
            const pillX = plotWidth - pillW - 6;
            const pillY = y - pillH / 2;

            ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
            ctx.strokeStyle = lvl.color;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(pillX, pillY, pillW, pillH, 9);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = lvl.color;
            ctx.fillText(lvl.name, pillX + 6, pillY + 12.5);

            // Solid colored price tag on axis
            ctx.fillStyle = lvl.color;
            ctx.fillRect(plotWidth, y - 9, priceAxisWidth - 2, 18);
            ctx.fillStyle = '#ffffff';
            ctx.font = '11px "Geist Mono", monospace';
            ctx.fillText(lvl.price.toFixed(2), plotWidth + 6, y + 4);
          });
          ctx.restore();
        }
      }

      // 6. AI Signals & Trained YOLOv8s Pattern Markers (if enabled)
      if (cfg.aiSignals && elapsedIntro > 1.0 && yoloData?.detections?.length) {
        const patternDets = yoloData.detections
          .filter((d: any) => d.label !== 'support_zone' && d.label !== 'resistance_zone')
          .slice(0, 4);
        const bullishPats = new Set(['hammer', 'inverted_hammer', 'bullish_engulfing', 'morning_star', 'bullish_momentum']);
        const bearishPats = new Set(['shooting_star', 'bearish_engulfing', 'evening_star', 'bearish_momentum']);

        patternDets.forEach((det: any) => {
          let matchIdx = -1;
          if (typeof det.time === 'number' && det.time > 0) {
            let bestDiff = Infinity;
            for (let i = startIdx; i <= endIdx; i++) {
              const diff = Math.abs(cData[i].time - det.time);
              if (diff < bestDiff) {
                bestDiff = diff;
                matchIdx = i;
              }
            }
          } else if (typeof det.bar_offset_from_end === 'number') {
            matchIdx = cData.length - 1 - det.bar_offset_from_end;
          }
          if (matchIdx < startIdx || matchIdx > endIdx || !cData[matchIdx]) return;

          const c = cData[matchIdx];
          const x = candleIndexToX(matchIdx);
          const lblText = `${String(det.label || '').replace(/_/g, ' ')} ${Math.round((det.confidence || 0) * 100)}%`;
          const isBullPat = bullishPats.has(det.label);
          const isBearPat = bearishPats.has(det.label);
          const badgeColor = isBullPat ? '#0f9d74' : isBearPat ? '#e5484d' : '#7c4dff';

          ctx.save();
          ctx.font = '9px "Geist Mono", monospace';
          const tw = ctx.measureText(lblText).width;
          const bw = tw + 10;
          const bh = 15;
          const bx = Math.max(4, Math.min(plotWidth - bw - 4, x - bw / 2));
          const by = isBearPat
            ? Math.max(topPadding + 4, priceToY(c.high) - bh - 8)
            : Math.min(topPadding + candleAreaHeight - bh - 4, priceToY(c.low) + 8);

          ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
          ctx.strokeStyle = badgeColor;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(bx, by, bw, bh, 5);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = badgeColor;
          ctx.fillText(lblText, bx + 5, by + 10.5);
          ctx.restore();
        });
      }

      if (cfg.aiSignals && sigs.length > 0 && elapsedIntro > 1.0) {
        sigs.forEach((sig) => {
          let matchIdx = -1;
          let minDiff = Infinity;
          for (let i = 0; i < cData.length; i++) {
            const diff = Math.abs(cData[i].time - (sig.created_at || cData[cData.length - 1].time));
            if (diff < minDiff) {
              minDiff = diff;
              matchIdx = i;
            }
          }
          if (matchIdx < startIdx || matchIdx > endIdx) return;

          const c = cData[matchIdx];
          const x = candleIndexToX(matchIdx);
          const isBuy = sig.direction === 'LONG';
          const triangleSize = 10;

          ctx.fillStyle = isBuy ? '#0f9d74' : '#e5484d';
          ctx.beginPath();
          if (isBuy) {
            const tipY = priceToY(c.low) + 6;
            ctx.moveTo(x, tipY);
            ctx.lineTo(x - triangleSize / 2, tipY + triangleSize);
            ctx.lineTo(x + triangleSize / 2, tipY + triangleSize);
            ctx.closePath();
            ctx.fill();
            if (mode === 'BB') {
              ctx.font = '9px "Geist Mono", monospace';
              ctx.fillText('BUY', x - 9, tipY + triangleSize + 11);
            }
          } else {
            const tipY = priceToY(c.high) - 6;
            ctx.moveTo(x, tipY);
            ctx.lineTo(x - triangleSize / 2, tipY - triangleSize);
            ctx.lineTo(x + triangleSize / 2, tipY - triangleSize);
            ctx.closePath();
            ctx.fill();
            if (mode === 'BB') {
              ctx.font = '9px "Geist Mono", monospace';
              ctx.fillText('SELL', x - 11, tipY - triangleSize - 4);
            }
          }
        });
      }

      // 7. Last Price Line + Pulsing Dot
      if (cData.length > 0) {
        const lastC = cData[cData.length - 1];
        const lastY = Math.round(priceToY(lastC.close)) + 0.5;
        const lastX = candleIndexToX(cData.length - 1);
        const isUp = lastC.close >= lastC.open;
        const priceColor = isUp ? '#0f9d74' : '#e5484d';

        ctx.save();
        ctx.setLineDash([2, 3]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = priceColor;
        ctx.beginPath();
        ctx.moveTo(Math.max(0, lastX), lastY);
        ctx.lineTo(plotWidth, lastY);
        ctx.stroke();
        ctx.restore();

        // Pulsing Ping Dot (1.4s cycle)
        const pingT = (T % 1.4) / 1.4;
        const pingRadius = 3 + pingT * 12;
        const pingAlpha = Math.max(0, 1 - pingT);

        ctx.fillStyle = `rgba(${isUp ? '15, 157, 116' : '229, 72, 77'}, ${pingAlpha * 0.45})`;
        ctx.beginPath();
        ctx.arc(lastX, lastY, pingRadius, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = priceColor;
        ctx.beginPath();
        ctx.arc(lastX, lastY, 3.5, 0, Math.PI * 2);
        ctx.fill();

        // Colored axis tag
        ctx.fillStyle = priceColor;
        ctx.fillRect(plotWidth, lastY - 9, priceAxisWidth - 2, 18);
        ctx.fillStyle = '#ffffff';
        ctx.font = '11px "Geist Mono", monospace';
        ctx.fillText(lastC.close.toFixed(2), plotWidth + 6, lastY + 4);
      }

      // ==========================================
      // 8. USER DRAWINGS LAYER (Clipped to Plot Area)
      // ==========================================
      if (!hidden) {
        // Draw H-line price tags on axis (outside clip)
        draws.forEach((d) => {
          if (d.kind === 'hline') {
            const y = Math.round(priceToY(d.a.p)) + 0.5;
            const isSelected = selectedId === d.id;

            // Axis price tag
            ctx.fillStyle = d.color;
            ctx.fillRect(plotWidth, y - 9, priceAxisWidth - 2, 18);
            ctx.fillStyle = '#ffffff';
            ctx.font = '11px "Geist Mono", monospace';
            ctx.fillText(d.a.p.toFixed(2), plotWidth + 6, y + 4);

            if (isSelected) {
              ctx.strokeStyle = '#ffffff';
              ctx.lineWidth = 1.5;
              ctx.strokeRect(plotWidth, y - 9, priceAxisWidth - 2, 18);
            }
          }
        });

        ctx.save();
        ctx.beginPath();
        ctx.rect(0, topPadding, plotWidth, plotHeight);
        ctx.clip();

        draws.forEach((d) => {
          const isSelected = selectedId === d.id && !locked;
          ctx.strokeStyle = d.color;
          ctx.lineWidth = isSelected ? 2.8 : 1.8;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';

          if (d.dashed) {
            ctx.setLineDash([5, 5]);
          } else {
            ctx.setLineDash([]);
          }

          if (d.kind === 'trend') {
            const ax = timeToX(d.a.t);
            const ay = priceToY(d.a.p);
            const bx = timeToX(d.b.t);
            const by = priceToY(d.b.p);

            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.lineTo(bx, by);
            ctx.stroke();

            // Draw white handles on endpoints if selected
            if (isSelected) {
              [ { x: ax, y: ay }, { x: bx, y: by } ].forEach((pt) => {
                ctx.setLineDash([]);
                ctx.fillStyle = '#ffffff';
                ctx.strokeStyle = d.color;
                ctx.lineWidth = 1.8;
                ctx.beginPath();
                ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();
              });
            }
          } else if (d.kind === 'hline') {
            const ay = priceToY(d.a.p);
            ctx.beginPath();
            ctx.moveTo(0, ay);
            ctx.lineTo(plotWidth, ay);
            ctx.stroke();

            if (isSelected) {
              const ax = timeToX(d.a.t);
              ctx.setLineDash([]);
              ctx.fillStyle = '#ffffff';
              ctx.strokeStyle = d.color;
              ctx.lineWidth = 1.8;
              ctx.beginPath();
              ctx.arc(ax, ay, 4.5, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();
            }
          } else if (d.kind === 'fib') {
            const ax = timeToX(d.a.t);
            const ay = priceToY(d.a.p);
            const bx = timeToX(d.b.t);
            const by = priceToY(d.b.p);
            const startX = Math.min(ax, bx);

            // Dotted connector line
            ctx.setLineDash([3, 3]);
            ctx.lineWidth = 1;
            ctx.strokeStyle = 'rgba(22, 21, 40, 0.35)';
            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.lineTo(bx, by);
            ctx.stroke();

            // Faint fills between adjacent levels (0.07 alpha)
            for (let j = 0; j < FIB_LEVELS.length - 1; j++) {
              const lvl1 = FIB_LEVELS[j];
              const lvl2 = FIB_LEVELS[j + 1];
              const p1 = calculateFibPrice(d.a.p, d.b.p, lvl1);
              const p2 = calculateFibPrice(d.a.p, d.b.p, lvl2);
              const y1 = priceToY(p1);
              const y2 = priceToY(p2);

              ctx.fillStyle = `${FIB_COLORS[j]}12`; // ~0.07 alpha hex
              ctx.fillRect(startX, Math.min(y1, y2), plotWidth - startX, Math.abs(y2 - y1));
            }

            // Draw level lines and ratio (price) labels
            ctx.font = '10px "Geist Mono", monospace';
            for (let j = 0; j < FIB_LEVELS.length; j++) {
              const lvl = FIB_LEVELS[j];
              const p = calculateFibPrice(d.a.p, d.b.p, lvl);
              const y = priceToY(p);
              const lvlColor = FIB_COLORS[j];

              ctx.setLineDash(d.dashed ? [5, 5] : []);
              ctx.lineWidth = isSelected ? 2.2 : 1.2;
              ctx.strokeStyle = lvlColor;
              ctx.beginPath();
              ctx.moveTo(startX, y);
              ctx.lineTo(plotWidth, y);
              ctx.stroke();

              // Label: ratio (price)
              const label = `${lvl} (${p.toFixed(2)})`;
              ctx.fillStyle = lvlColor;
              ctx.fillText(label, startX + 6, y - 4);
            }

            // Handles if selected
            if (isSelected) {
              [ { x: ax, y: ay }, { x: bx, y: by } ].forEach((pt) => {
                ctx.setLineDash([]);
                ctx.fillStyle = '#ffffff';
                ctx.strokeStyle = d.color;
                ctx.lineWidth = 1.8;
                ctx.beginPath();
                ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();
              });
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
            const rw = maxX - minX;
            const rh = maxY - minY;

            // Translucent fill at 0.12 alpha
            ctx.fillStyle = `${d.color}1f`; // ~0.12 alpha hex
            ctx.fillRect(minX, minY, rw, rh);

            // Stroke
            ctx.strokeRect(minX, minY, rw, rh);

            if (isSelected) {
              [
                { x: minX, y: minY },
                { x: maxX, y: minY },
                { x: maxX, y: maxY },
                { x: minX, y: maxY },
              ].forEach((pt) => {
                ctx.setLineDash([]);
                ctx.fillStyle = '#ffffff';
                ctx.strokeStyle = d.color;
                ctx.lineWidth = 1.8;
                ctx.beginPath();
                ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();
              });
            }
          } else if (d.kind === 'brush') {
            const pts = d.pts;
            if (pts.length >= 2) {
              ctx.beginPath();
              ctx.moveTo(timeToX(pts[0].t), priceToY(pts[0].p));
              for (let j = 1; j < pts.length; j++) {
                ctx.lineTo(timeToX(pts[j].t), priceToY(pts[j].p));
              }
              ctx.stroke();
            }
          } else if (d.kind === 'text') {
            const ax = timeToX(d.a.t);
            const ay = priceToY(d.a.p);
            ctx.setLineDash([]);
            ctx.font = '11px Geist, sans-serif';
            const tm = ctx.measureText(d.text);
            const pw = tm.width + 16;
            const ph = 22;
            const px = ax - 4;
            const py = ay - ph / 2;

            // White 0.95 pill with colored border
            ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
            ctx.strokeStyle = d.color;
            ctx.lineWidth = isSelected ? 2.2 : 1.2;
            ctx.beginPath();
            ctx.roundRect(px, py, pw, ph, 7);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = d.color;
            ctx.fillText(d.text, px + 8, py + 15);
          }
        });

        // Interactive Drawing in progress preview
        if (drawingInProgressRef.current) {
          const inProg = drawingInProgressRef.current;
          const sx = timeToX(inProg.startPt.t);
          const sy = priceToY(inProg.startPt.p);
          const cx = timeToX(inProg.currentPt.t);
          const cy = priceToY(inProg.currentPt.p);

          ctx.strokeStyle = '#0ea5e9';
          ctx.setLineDash([4, 4]);
          ctx.lineWidth = 1.8;

          if (inProg.tool === 'trend') {
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.lineTo(cx, cy);
            ctx.stroke();
          } else if (inProg.tool === 'hline') {
            ctx.beginPath();
            ctx.moveTo(0, cy);
            ctx.lineTo(plotWidth, cy);
            ctx.stroke();
          } else if (inProg.tool === 'fib') {
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.lineTo(cx, cy);
            ctx.stroke();
          } else if (inProg.tool === 'rect') {
            const rx = Math.min(sx, cx);
            const ry = Math.min(sy, cy);
            const rw = Math.abs(cx - sx);
            const rh = Math.abs(cy - sy);
            ctx.fillStyle = 'rgba(14, 165, 233, 0.12)';
            ctx.fillRect(rx, ry, rw, rh);
            ctx.strokeRect(rx, ry, rw, rh);
          } else if (inProg.tool === 'brush' && inProg.brushPts && inProg.brushPts.length >= 2) {
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.moveTo(timeToX(inProg.brushPts[0].t), priceToY(inProg.brushPts[0].p));
            for (let j = 1; j < inProg.brushPts.length; j++) {
              ctx.lineTo(timeToX(inProg.brushPts[j].t), priceToY(inProg.brushPts[j].p));
            }
            ctx.stroke();
          } else if (inProg.tool === 'zoom') {
            const rx = Math.min(sx, cx);
            const rw = Math.abs(cx - sx);
            ctx.fillStyle = 'rgba(14, 165, 233, 0.1)';
            ctx.fillRect(rx, topPadding, rw, plotHeight);
            ctx.strokeRect(rx, topPadding, rw, plotHeight);
          }
        }

        // Measure Tool Overlay (transient)
        if (transientMeasure) {
          const x1 = timeToX(transientMeasure.a.t);
          const y1 = priceToY(transientMeasure.a.p);
          const x2 = timeToX(transientMeasure.b.t);
          const y2 = priceToY(transientMeasure.b.p);

          const rx = Math.min(x1, x2);
          const ry = Math.min(y1, y2);
          const rw = Math.max(1, Math.abs(x2 - x1));
          const rh = Math.max(1, Math.abs(y2 - y1));

          const deltaPrice = transientMeasure.b.p - transientMeasure.a.p;
          const pct = transientMeasure.a.p > 0 ? (deltaPrice / transientMeasure.a.p) * 100 : 0;
          const isUp = deltaPrice >= 0;

          // Bar count
          const idx1 = adapters.xToCandleIndex(x1);
          const idx2 = adapters.xToCandleIndex(x2);
          const barCount = Math.max(1, Math.round(Math.abs(idx2 - idx1)));

          // Green if up, Red if down (at .12 alpha)
          ctx.fillStyle = isUp ? 'rgba(15, 157, 116, 0.12)' : 'rgba(229, 72, 77, 0.12)';
          ctx.strokeStyle = isUp ? '#0f9d74' : '#e5484d';
          ctx.lineWidth = 1.2;
          ctx.setLineDash([3, 3]);
          ctx.fillRect(rx, ry, rw, rh);
          ctx.strokeRect(rx, ry, rw, rh);

          // Measure readout pill at center
          const pillText = `${isUp ? '+' : ''}${deltaPrice.toFixed(2)} (${isUp ? '+' : ''}${pct.toFixed(2)}%) · ${barCount} bars`;
          ctx.font = '11px "Geist Mono", monospace';
          const tm = ctx.measureText(pillText);
          const pillW = tm.width + 16;
          const pillH = 22;
          const pillX = rx + rw / 2 - pillW / 2;
          const pillY = ry + rh / 2 - pillH / 2;

          ctx.setLineDash([]);
          ctx.fillStyle = isUp ? '#0f9d74' : '#e5484d';
          ctx.beginPath();
          ctx.roundRect(pillX, pillY, pillW, pillH, 6);
          ctx.fill();

          ctx.fillStyle = '#ffffff';
          ctx.fillText(pillText, pillX + 8, pillY + 15);
        }

        ctx.restore();
      }

      // 9. Crosshair & OHLC Tooltip Pill on Hover
      const mouse = mousePosRef.current;
      if (
        mouse.active &&
        mouse.x >= 0 &&
        mouse.x <= plotWidth &&
        mouse.y >= topPadding &&
        mouse.y <= topPadding + plotHeight
      ) {
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = 'rgba(22, 21, 40, 0.45)';
        ctx.lineWidth = 1;

        // Vertical line
        ctx.beginPath();
        ctx.moveTo(mouse.x + 0.5, topPadding);
        ctx.lineTo(mouse.x + 0.5, topPadding + plotHeight);
        ctx.stroke();

        // Horizontal line
        ctx.beginPath();
        ctx.moveTo(0, mouse.y + 0.5);
        ctx.lineTo(plotWidth, mouse.y + 0.5);
        ctx.stroke();

        // Light axis price tag (white pill with black text to match Kubera light theme)
        const hoverPrice = yToPrice(mouse.y);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(plotWidth + 1, mouse.y - 9, priceAxisWidth - 4, 18);
        ctx.strokeStyle = 'rgba(22, 21, 40, 0.22)';
        ctx.lineWidth = 1;
        ctx.strokeRect(plotWidth + 1.5, mouse.y - 8.5, priceAxisWidth - 5, 17);
        ctx.fillStyle = '#16151f';
        ctx.font = '11px "Geist Mono", monospace';
        ctx.fillText(hoverPrice.toFixed(2), plotWidth + 6, mouse.y + 4);
        ctx.restore();

        // Candle under cursor
        const hoverIdx = Math.min(
          cData.length - 1,
          Math.max(0, Math.floor(adapters.xToCandleIndex(mouse.x)))
        );
        const hc = cData[hoverIdx];
        if (hc) {
          const d = new Date(hc.time * 1000);
          const tStr = `${d.toLocaleDateString()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
          setHoverData({
            time: tStr,
            open: hc.open,
            high: hc.high,
            low: hc.low,
            close: hc.close,
          });
        }
      } else {
        setHoverData(null);
      }
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', handleVisibility);
      resizeObserver.disconnect();
    };
  }, [mode]);

  // Pointer event handlers with pointer capture & magnet snap
  const getPointerPos = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  }, []);

  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);

    const { x, y } = getPointerPos(e);
    const adapters = adaptersRef.current;
    if (!adapters) return;

    // Check if drawings are hidden
    if (isHiddenRef.current && activeTool !== 'cursor') {
      onShowToast('Drawings are hidden. Toggle Hide off to draw or view.');
      return;
    }

    // Dismiss existing transient measure if clicking
    if (transientMeasure && activeTool === 'cursor') {
      setTransientMeasure(null);
      return;
    }

    // Magnet snap if enabled
    let pt: Pt = { t: adapters.xToTime(x), p: adapters.yToPrice(y) };
    if (isMagnetRef.current) {
      const snap = findMagnetSnap(x, y, candlesRef.current, adapters, 16);
      pt = snap.pt;
    }

    // A) Tool === 'cursor' (Select, Edit handles, Move body, or Pan empty space)
    if (activeTool === 'cursor') {
      if (!isLockedRef.current) {
        const hit = hitTest(x, y, drawingsRef.current, adapters, 7, 9);
        if (hit) {
          setSelectedDrawingId(hit.drawing.id);
          isDraggingDrawingRef.current = {
            drawingId: hit.drawing.id,
            handle: hit.handle,
            startPt: { x, y },
            origA: 'a' in hit.drawing ? { ...hit.drawing.a } : undefined,
            origB: 'b' in hit.drawing ? { ...hit.drawing.b } : undefined,
            origPts: 'pts' in hit.drawing ? hit.drawing.pts.map((p) => ({ ...p })) : undefined,
          };
          return;
        }
      }

      // No drawing hit: clear selection and start panning
      setSelectedDrawingId(null);
      isPanningRef.current = {
        startX: x,
        startIdx: viewRangeRef.current.startIdx,
        endIdx: viewRangeRef.current.endIdx,
      };
      return;
    }

    // B) Single-click tool: Horizontal line
    if (activeTool === 'hline') {
      const newDraw: Drawing = {
        id: `draw-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'hline',
        a: pt,
        color: '#0ea5e9',
        dashed: false,
      };
      onAddDrawing(newDraw);
      setActiveTool('cursor');
      return;
    }

    // C) Text note tool: opens inline input
    if (activeTool === 'text') {
      setTextInput({ x, y, pt });
      setTextInputValue('');
      return;
    }

    // D) Measure tool: starts transient measure box
    if (activeTool === 'measure') {
      drawingInProgressRef.current = {
        tool: 'measure',
        startPt: pt,
        currentPt: pt,
      };
      return;
    }

    // E) Zoom tool: starts zoom box
    if (activeTool === 'zoom') {
      drawingInProgressRef.current = {
        tool: 'zoom',
        startPt: pt,
        currentPt: pt,
      };
      return;
    }

    // F) 2-Point and Brush Tools (trend, fib, rect, brush)
    drawingInProgressRef.current = {
      tool: activeTool,
      startPt: pt,
      currentPt: pt,
      brushPts: activeTool === 'brush' ? [pt] : undefined,
    };
  }, [activeTool, getPointerPos, onAddDrawing, onShowToast, setActiveTool, transientMeasure]);

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y } = getPointerPos(e);
    const adapters = adaptersRef.current;
    if (!adapters) return;

    mousePosRef.current = { x, y, active: true };

    // 1. If panning chart
    if (isPanningRef.current) {
      const dx = x - isPanningRef.current.startX;
      const barsShift = Math.round(dx / adapters.barStep);
      const totalCandles = candlesRef.current.length;
      if (barsShift !== 0) {
        const origCount = isPanningRef.current.endIdx - isPanningRef.current.startIdx;
        const newStart = Math.max(-20, Math.min(totalCandles - 10, isPanningRef.current.startIdx - barsShift));
        const newEnd = Math.max(newStart + 15, Math.min(totalCandles + 20, newStart + origCount));
        setViewRange({ startIdx: newStart, endIdx: newEnd });
      }
      return;
    }

    // 2. If dragging an existing drawing or handle
    if (isDraggingDrawingRef.current && !isLockedRef.current) {
      const drag = isDraggingDrawingRef.current;
      const targetDraw = drawingsRef.current.find((d) => d.id === drag.drawingId);
      if (!targetDraw) return;

      let currentPt: Pt = { t: adapters.xToTime(x), p: adapters.yToPrice(y) };
      if (isMagnetRef.current) {
        const snap = findMagnetSnap(x, y, candlesRef.current, adapters, 16);
        currentPt = snap.pt;
      }

      if (drag.handle === 'a' && 'a' in targetDraw) {
        onUpdateDrawing({ ...targetDraw, a: currentPt } as Drawing);
      } else if (drag.handle === 'b' && 'b' in targetDraw) {
        onUpdateDrawing({ ...targetDraw, b: currentPt } as Drawing);
      } else {
        // Dragging entire body
        const startDataPt: Pt = {
          t: adapters.xToTime(drag.startPt.x),
          p: adapters.yToPrice(drag.startPt.y),
        };
        const dt = currentPt.t - startDataPt.t;
        const dp = currentPt.p - startDataPt.p;

        if (targetDraw.kind === 'trend' || targetDraw.kind === 'fib' || targetDraw.kind === 'rect') {
          if (drag.origA && drag.origB) {
            onUpdateDrawing({
              ...targetDraw,
              a: { t: drag.origA.t + dt, p: drag.origA.p + dp },
              b: { t: drag.origB.t + dt, p: drag.origB.p + dp },
            });
          }
        } else if (targetDraw.kind === 'hline' || targetDraw.kind === 'text') {
          if (drag.origA) {
            onUpdateDrawing({
              ...targetDraw,
              a: { t: drag.origA.t + dt, p: drag.origA.p + dp },
            });
          }
        } else if (targetDraw.kind === 'brush' && drag.origPts) {
          const shifted = drag.origPts.map((p) => ({ t: p.t + dt, p: p.p + dp }));
          onUpdateDrawing({ ...targetDraw, pts: shifted });
        }
      }
      return;
    }

    // 3. If drawing a new shape
    if (drawingInProgressRef.current) {
      let currentPt: Pt = { t: adapters.xToTime(x), p: adapters.yToPrice(y) };
      if (isMagnetRef.current) {
        const snap = findMagnetSnap(x, y, candlesRef.current, adapters, 16);
        currentPt = snap.pt;
      }

      drawingInProgressRef.current.currentPt = currentPt;

      if (drawingInProgressRef.current.tool === 'brush') {
        const pts = drawingInProgressRef.current.brushPts || [];
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(adapters.timeToX(currentPt.t) - adapters.timeToX(last.t), adapters.priceToY(currentPt.p) - adapters.priceToY(last.p)) >= 3) {
          pts.push(currentPt);
          drawingInProgressRef.current.brushPts = pts;
        }
      }
    }
  }, [getPointerPos, onUpdateDrawing]);

  const handlePointerUp = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (canvas && canvas.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }

    isPanningRef.current = null;
    isDraggingDrawingRef.current = null;

    if (!drawingInProgressRef.current) return;
    const inProg = drawingInProgressRef.current;
    drawingInProgressRef.current = null;

    const adapters = adaptersRef.current;
    if (!adapters) return;

    // Handle Measure completion
    if (inProg.tool === 'measure') {
      setTransientMeasure({ a: inProg.startPt, b: inProg.currentPt });
      return;
    }

    // Handle Zoom box completion
    if (inProg.tool === 'zoom') {
      const x1 = adapters.timeToX(inProg.startPt.t);
      const x2 = adapters.timeToX(inProg.currentPt.t);
      const minX = Math.min(x1, x2);
      const maxX = Math.max(x1, x2);

      if (maxX - minX >= 10) {
        const zStart = Math.max(0, Math.floor(adapters.xToCandleIndex(minX)));
        const zEnd = Math.min(candlesRef.current.length - 1, Math.ceil(adapters.xToCandleIndex(maxX)));
        if (zEnd - zStart + 1 >= 10) {
          setViewRange({ startIdx: zStart, endIdx: zEnd });
        }
      }
      setActiveTool('cursor');
      return;
    }

    // Finish 2-point drawings (trend, fib, rect)
    if (inProg.tool === 'trend' || inProg.tool === 'fib' || inProg.tool === 'rect') {
      const sx = adapters.timeToX(inProg.startPt.t);
      const sy = adapters.priceToY(inProg.startPt.p);
      const cx = adapters.timeToX(inProg.currentPt.t);
      const cy = adapters.priceToY(inProg.currentPt.p);

      // Require minimal movement (> 4px) to commit
      if (Math.hypot(cx - sx, cy - sy) >= 4) {
        const newDraw: Drawing = {
          id: `draw-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          kind: inProg.tool,
          a: inProg.startPt,
          b: inProg.currentPt,
          color: '#0ea5e9',
          dashed: false,
        };
        onAddDrawing(newDraw);
      }
      setActiveTool('cursor');
      return;
    }

    // Finish Brush
    if (inProg.tool === 'brush') {
      const pts = inProg.brushPts || [];
      if (pts.length >= 2) {
        const newDraw: Drawing = {
          id: `draw-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          kind: 'brush',
          pts,
          color: '#0ea5e9',
          dashed: false,
        };
        onAddDrawing(newDraw);
      }
      setActiveTool('cursor');
      return;
    }
  }, [onAddDrawing, setActiveTool]);

  const handlePointerCancel = useCallback(() => {
    isPanningRef.current = null;
    isDraggingDrawingRef.current = null;
    drawingInProgressRef.current = null;
  }, []);

  // Wheel Zoom (centered around cursor, min 20 bars)
  const handleWheel = useCallback((e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const adapters = adaptersRef.current;
    if (!adapters) return;

    const { x } = getPointerPos(e as any);
    const cData = candlesRef.current;
    if (cData.length === 0) return;

    const currentRange = viewRangeRef.current;
    const currentSpan = currentRange.endIdx - currentRange.startIdx + 1;
    const zoomMultiplier = e.deltaY > 0 ? 1.15 : 0.87;
    const newSpan = Math.max(20, Math.min(cData.length + 30, Math.round(currentSpan * zoomMultiplier)));

    const cursorIdx = adapters.xToCandleIndex(x);
    const ratio = Math.max(0, Math.min(1, (cursorIdx - currentRange.startIdx) / currentSpan));

    const newStart = Math.max(-10, Math.round(cursorIdx - ratio * newSpan));
    const newEnd = Math.min(cData.length + 20, newStart + newSpan - 1);

    setViewRange({ startIdx: newStart, endIdx: newEnd });
  }, [getPointerPos]);

  // Double Click: Reset View
  const handleDoubleClick = useCallback(() => {
    if (candlesRef.current.length > 0) {
      setViewRange({ startIdx: 0, endIdx: candlesRef.current.length - 1 });
      onShowToast('Chart view reset');
    }
  }, [onShowToast]);

  // Commit text note
  const handleCommitText = () => {
    if (textInput && textInputValue.trim()) {
      const newDraw: Drawing = {
        id: `draw-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'text',
        a: textInput.pt,
        text: textInputValue.trim(),
        color: '#0ea5e9',
        dashed: false,
      };
      onAddDrawing(newDraw);
      setTextInput(null);
      setTextInputValue('');
      setActiveTool('cursor');
    } else {
      setTextInput(null);
      setTextInputValue('');
      setActiveTool('cursor');
    }
  };

  // Dynamic cursor style
  const getCursorClass = () => {
    if (activeTool !== 'cursor') return 'cursor-crosshair';
    if (isPanningRef.current) return 'cursor-grabbing';
    return 'cursor-crosshair';
  };

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full select-none overflow-hidden bg-transparent"
      style={{ touchAction: 'none' }}
    >
      {/* Light Readout Pill on Top-Left with time, O, H, L, C */}
      {hoverData && (
        <div className="absolute top-2 left-2 z-20 px-2.5 py-1 rounded-md bg-white/95 text-[#16151f] border border-[rgba(22,21,40,0.12)] font-mono text-[11px] shadow-sm flex items-center gap-3 backdrop-blur-xs pointer-events-none">
          <span className="text-[#6d6b80]">{hoverData.time}</span>
          <span>O <strong className="font-semibold text-[#16151f]">{hoverData.open.toFixed(2)}</strong></span>
          <span>H <strong className="font-semibold text-[#16151f]">{hoverData.high.toFixed(2)}</strong></span>
          <span>L <strong className="font-semibold text-[#16151f]">{hoverData.low.toFixed(2)}</strong></span>
          <span>C <strong className="font-semibold text-[#16151f]">{hoverData.close.toFixed(2)}</strong></span>
        </div>
      )}

      {/* Floating Style Bar when a drawing is selected */}
      {selectedDrawing && !isLocked && (
        <FloatingStyleBar
          selectedDrawing={selectedDrawing}
          onUpdateColor={(c) => onUpdateDrawing({ ...selectedDrawing, color: c })}
          onToggleDashed={() => onUpdateDrawing({ ...selectedDrawing, dashed: !selectedDrawing.dashed })}
          onDelete={() => {
            onDeleteDrawing(selectedDrawing.id);
            setSelectedDrawingId(null);
            onShowToast('Drawing deleted');
          }}
        />
      )}

      {/* Inline Text Input for Text Note creation */}
      {textInput && (
        <div
          className="absolute z-40 bg-white/95 rounded-lg border border-[rgba(22,21,40,0.15)] shadow-glass p-1 flex items-center gap-1.5"
          style={{ left: Math.max(8, textInput.x - 10), top: Math.max(8, textInput.y - 14) }}
        >
          <input
            ref={textInputRef}
            type="text"
            value={textInputValue}
            onChange={(e) => setTextInputValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleCommitText();
              if (e.key === 'Escape') {
                setTextInput(null);
                setActiveTool('cursor');
              }
            }}
            placeholder="Type note…"
            className="px-2 py-0.5 text-xs text-[#16151f] font-sans bg-transparent outline-none w-32 font-medium"
          />
          <button
            onClick={handleCommitText}
            className="px-2 py-0.5 text-[10px] font-sans bg-sky-50 text-[#0369a1] rounded font-semibold hover:bg-sky-100"
          >
            Save
          </button>
        </div>
      )}

      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onWheel={handleWheel}
        onDoubleClick={handleDoubleClick}
        className={`block w-full h-full ${getCursorClass()}`}
      />
    </div>
  );
}
