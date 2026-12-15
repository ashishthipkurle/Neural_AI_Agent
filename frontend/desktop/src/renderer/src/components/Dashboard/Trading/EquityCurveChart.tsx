import React, { useRef, useEffect, useState, useCallback } from 'react';
import { TrendingUp } from 'lucide-react';
import EmptyState from './EmptyState';
import { getBackendBaseUrl } from '../../../lib/backendUrl';
import { useTradingStore } from '../../../store/tradingStore';

// ── Types ────────────────────────────────────────────────────
interface EquityPoint {
  timestamp: number;
  equity: number;
  cash: number;
  drawdown_pct: number;
}

interface BenchmarkPoint {
  timestamp: number;
  value: number;
}

interface EquityCurveChartProps {
  className?: string;
}

type TimeRange = '1D' | '1W' | '1M' | '3M' | 'YTD' | 'ALL';

const API_REM = true; void API_REM;

// ── Component ────────────────────────────────────────────────
export default function EquityCurveChart({ className = '' }: EquityCurveChartProps) {
  const market = useTradingStore((s) => s.market);
  const currency = market === 'IND' ? '₹' : '$';
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [data, setData] = useState<EquityPoint[]>([]);
  const [benchmarkData, setBenchmarkData] = useState<BenchmarkPoint[]>([]);
  const [range, setRange] = useState<TimeRange>('ALL');
  const [showBenchmark] = useState(false);
  const [sizeRev, setSizeRev] = useState(0);

  // Fetch equity curve data
  const fetchData = useCallback(async () => {
    if (document.hidden) return;
    try {
      const res = await fetch(`${getBackendBaseUrl()}/api/trading/equity-curve?limit=500`, {
        signal: AbortSignal.timeout(4500),
      });
      if (res.ok) {
        const json = await res.json();
        setData(json.data || []);
      }
      try {
        const bRes = await fetch(`${getBackendBaseUrl()}/api/trading/benchmark?symbol=SPY&limit=500`, {
          signal: AbortSignal.timeout(4500),
        });
        if (bRes.ok) {
          const bJson = await bRes.json();
          setBenchmarkData(bJson.data || []);
        }
      } catch {
        /* Benchmark optional */
      }
    } catch (e) {
      console.error('Failed to fetch equity curve:', e);
    }
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setSizeRev((v) => v + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    fetchData();
    const interval = setInterval(fetchData, 60000);
    return () => clearInterval(interval);
  }, [fetchData]);

  // Filter data by time range
  const filteredData = React.useMemo(() => {
    if (!data.length) return [];
    const now = Date.now() / 1000;
    const cutoffs: Record<TimeRange, number> = {
      '1D': now - 86400,
      '1W': now - 604800,
      '1M': now - 2592000,
      '3M': now - 7776000,
      YTD: new Date(new Date().getFullYear(), 0, 1).getTime() / 1000,
      ALL: 0,
    };
    const cutoff = cutoffs[range];
    return data.filter((d) => d.timestamp >= cutoff);
  }, [data, range]);

  // Draw chart
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container || filteredData.length < 2) return;

    const rect = container.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    canvas.style.width = `${rect.width}px`;
    canvas.style.height = `${rect.height}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    const W = rect.width;
    const H = rect.height;
    const PAD_TOP = 16;
    const PAD_BOTTOM = 28;
    const PAD_LEFT = 52;
    const PAD_RIGHT = 14;
    const chartW = W - PAD_LEFT - PAD_RIGHT;
    const chartH = H - PAD_TOP - PAD_BOTTOM;

    // Clear transparent
    ctx.clearRect(0, 0, W, H);

    const equities = filteredData.map((d) => d.equity);
    const minEq = Math.min(...equities) * 0.995;
    const maxEq = Math.max(...equities) * 1.005;
    const eqRange = maxEq - minEq || 1;

    const toX = (i: number) => PAD_LEFT + (i / (filteredData.length - 1)) * chartW;
    const toY = (eq: number) => PAD_TOP + (1 - (eq - minEq) / eqRange) * chartH;

    // Grid lines
    ctx.strokeStyle = 'rgba(22, 21, 40, 0.06)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 3; i++) {
      const y = PAD_TOP + (i / 3) * chartH;
      ctx.beginPath();
      ctx.moveTo(PAD_LEFT, y);
      ctx.lineTo(W - PAD_RIGHT, y);
      ctx.stroke();

      const val = maxEq - (i / 3) * eqRange;
      ctx.fillStyle = '#8a879c';
      ctx.font = '10px "Geist Mono", monospace';
      ctx.textAlign = 'right';
      ctx.fillText(`${currency}${val.toLocaleString(undefined, { maximumFractionDigits: 0 })}`, PAD_LEFT - 6, y + 3);
    }

    // Soft gradient fill
    const gradient = ctx.createLinearGradient(0, PAD_TOP, 0, PAD_TOP + chartH);
    gradient.addColorStop(0, 'rgba(14, 165, 233, 0.18)');
    gradient.addColorStop(1, 'rgba(14, 165, 233, 0.01)');

    ctx.beginPath();
    ctx.moveTo(toX(0), PAD_TOP + chartH);
    filteredData.forEach((d, i) => ctx.lineTo(toX(i), toY(d.equity)));
    ctx.lineTo(toX(filteredData.length - 1), PAD_TOP + chartH);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();

    // Equity line (dark sky #0369a1)
    ctx.beginPath();
    filteredData.forEach((d, i) => {
      if (i === 0) ctx.moveTo(toX(i), toY(d.equity));
      else ctx.lineTo(toX(i), toY(d.equity));
    });
    ctx.strokeStyle = '#0369a1';
    ctx.lineWidth = 2;
    ctx.stroke();

    // SPY benchmark line
    if (showBenchmark && benchmarkData.length >= 2 && filteredData.length >= 2) {
      const startEq = filteredData[0].equity;
      const startBench = benchmarkData[0]?.value || 1;
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = '#d97706';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      const benchLen = Math.min(benchmarkData.length, filteredData.length);
      for (let i = 0; i < benchLen; i++) {
        const normalizedVal = startEq * (benchmarkData[i].value / startBench);
        const y = toY(normalizedVal);
        if (i === 0) ctx.moveTo(toX(i), y);
        else ctx.lineTo(toX(i), y);
      }
      ctx.stroke();
      ctx.restore();
    }
  }, [filteredData, benchmarkData, showBenchmark, currency, sizeRev]);

  const ranges: TimeRange[] = ['1D', '1W', '1M', '3M', 'YTD', 'ALL'];

  if (data.length === 0) {
    return (
      <EmptyState
        icon={<TrendingUp size={20} />}
        title="Performance curve"
        description="Fills in once the engine records multiple trading sessions."
      />
    );
  }

  return (
    <div className={`glass-surface rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass p-3 flex flex-col select-none ${className}`}>
      {/* Header */}
      <div className="flex items-center justify-between pb-2 border-b border-[rgba(22,21,40,0.06)] mb-2">
        <span className="text-xs font-sans font-semibold text-[#16151f]">Performance curve</span>
        <div className="flex items-center gap-1">
          {ranges.map((r) => (
            <button
              key={r}
              onClick={() => setRange(r)}
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono transition-colors ${
                range === r ? 'bg-[#0369a1] text-white font-medium' : 'text-[#6d6b80] hover:bg-white/70'
              }`}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      {/* Chart Canvas */}
      <div ref={containerRef} className="flex-1 w-full min-h-[140px] relative">
        <canvas ref={canvasRef} className="block w-full h-full" />
      </div>
    </div>
  );
}
