import React, { useEffect, useState, useMemo } from 'react';
import { DollarSign, Wallet, TrendingUp, TrendingDown, Activity, BarChart3, ShieldCheck, ShieldAlert, ShieldX } from 'lucide-react';
import { useTradingStore, EquityPoint } from '../../../store/tradingStore';

interface SparklineProps {
  data: number[];
  color?: string;
  width?: number;
  height?: number;
}

function Sparkline({ data, color = '#0f9d74', width = 64, height = 24 }: SparklineProps) {
  if (!data || data.length < 2) return null;

  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;

  const points = data.map((val, i) => {
    const x = (i / (data.length - 1)) * (width - 4) + 2;
    const y = height - 3 - ((val - min) / range) * (height - 6);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');

  return (
    <svg width={width} height={height} className="overflow-visible shrink-0">
      <polyline
        fill="none"
        stroke={color}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points}
      />
    </svg>
  );
}

// 1.2s ease-out count-up hook
function useCountUp(target: number, duration = 1200, decimals = 2) {
  const [value, setValue] = useState(0);

  useEffect(() => {
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReducedMotion) {
      setValue(target);
      return;
    }

    let start = 0;
    const startTime = performance.now();

    const frame = (now: number) => {
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / duration);
      // easeOutExpo
      const eased = progress === 1 ? 1 : 1 - Math.pow(2, -10 * progress);
      const current = start + (target - start) * eased;
      setValue(current);

      if (progress < 1) {
        requestAnimationFrame(frame);
      } else {
        setValue(target);
      }
    };

    const raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [target, duration]);

  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export default function KpiCardRow() {
  const { portfolio, market, equityCurve } = useTradingStore();

  const sym = market === 'IND' ? '₹' : '$';

  const totalEquity = portfolio?.total_equity ?? 25000;
  const cashBalance = portfolio?.cash_balance ?? 15400;
  const totalPnl = portfolio?.total_pnl ?? 1280.5;
  const drawdownPct = (portfolio?.drawdown_pct ?? 0.024) * 100;
  const openPositions = portfolio?.open_positions ?? 3;
  const rawRiskMode = (portfolio?.risk_mode ?? 'NORMAL').toUpperCase();

  const equityFormatted = useCountUp(totalEquity, 1200, 2);
  const cashFormatted = useCountUp(cashBalance, 1200, 2);
  const pnlFormatted = useCountUp(Math.abs(totalPnl), 1200, 2);
  const drawdownFormatted = useCountUp(drawdownPct, 1200, 2);

  // Sparkline data from equity curve or synthesized recent history
  const sparklineData = useMemo(() => {
    if (equityCurve && equityCurve.length > 5) {
      return equityCurve.slice(-12).map((p: EquityPoint) => p.equity);
    }
    return [totalEquity * 0.98, totalEquity * 0.985, totalEquity * 0.99, totalEquity * 0.988, totalEquity * 0.995, totalEquity];
  }, [equityCurve, totalEquity]);

  const pnlPositive = totalPnl >= 0;

  return (
    <section className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 select-none">
      {/* 1. Total Equity */}
      <div className="glass-surface p-3.5 rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass hover:shadow-glass-hover transition-all flex flex-col justify-between">
        <div className="flex items-center justify-between mb-1">
          <span className="text-xs font-sans text-[#6d6b80] font-normal">
            Total equity
          </span>
          <Sparkline data={sparklineData} color="#0369a1" />
        </div>
        <div className="flex items-baseline gap-1 mt-0.5">
          <span className="text-xs font-mono text-[#8a879c]">{sym}</span>
          <span className="text-2xl font-mono font-bold tracking-tight text-[#16151f] tabular-nums">
            {equityFormatted}
          </span>
        </div>
      </div>

      {/* 2. Cash Balance */}
      <div className="glass-surface p-3.5 rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass hover:shadow-glass-hover transition-all flex flex-col justify-between">
        <div className="flex items-center justify-between mb-1">
          <span className="text-xs font-sans text-[#6d6b80] font-normal">
            Cash balance
          </span>
          <Wallet size={14} className="text-[#8a879c]" />
        </div>
        <div className="flex items-baseline gap-1 mt-0.5">
          <span className="text-xs font-mono text-[#8a879c]">{sym}</span>
          <span className="text-2xl font-mono font-bold tracking-tight text-[#16151f] tabular-nums">
            {cashFormatted}
          </span>
        </div>
      </div>

      {/* 3. Total P&L */}
      <div className="glass-surface p-3.5 rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass hover:shadow-glass-hover transition-all flex flex-col justify-between">
        <div className="flex items-center justify-between mb-1">
          <span className="text-xs font-sans text-[#6d6b80] font-normal">
            Total P&L
          </span>
          {pnlPositive ? (
            <TrendingUp size={14} className="text-[#0f9d74]" />
          ) : (
            <TrendingDown size={14} className="text-[#e5484d]" />
          )}
        </div>
        <div className="flex items-baseline gap-1 mt-0.5">
          <span
            className={`text-2xl font-mono font-bold tracking-tight tabular-nums ${
              pnlPositive ? 'text-[#0f9d74]' : 'text-[#e5484d]'
            }`}
          >
            {pnlPositive ? '+' : '-'}{sym}{pnlFormatted}
          </span>
        </div>
      </div>

      {/* 4. Drawdown */}
      <div className="glass-surface p-3.5 rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass hover:shadow-glass-hover transition-all flex flex-col justify-between">
        <div className="flex items-center justify-between mb-1">
          <span className="text-xs font-sans text-[#6d6b80] font-normal">
            Max drawdown
          </span>
          <Activity size={14} className="text-[#d97706]" />
        </div>
        <div className="flex items-baseline gap-1 mt-0.5">
          <span className="text-2xl font-mono font-bold tracking-tight text-[#d97706] tabular-nums">
            {drawdownFormatted}%
          </span>
        </div>
      </div>

      {/* 5. Open Positions */}
      <div className="glass-surface p-3.5 rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass hover:shadow-glass-hover transition-all flex flex-col justify-between">
        <div className="flex items-center justify-between mb-1">
          <span className="text-xs font-sans text-[#6d6b80] font-normal">
            Open positions
          </span>
          <BarChart3 size={14} className="text-[#8a879c]" />
        </div>
        <div className="flex items-baseline gap-1 mt-0.5">
          <span className="text-2xl font-mono font-bold tracking-tight text-[#16151f] tabular-nums">
            {openPositions}
          </span>
          <span className="text-xs font-mono text-[#8a879c]">active</span>
        </div>
      </div>

      {/* 6. Risk Mode */}
      <div className="glass-surface p-3.5 rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass hover:shadow-glass-hover transition-all flex flex-col justify-between">
        <div className="flex items-center justify-between mb-1">
          <span className="text-xs font-sans text-[#6d6b80] font-normal">
            Risk status
          </span>
          {rawRiskMode === 'NORMAL' ? (
            <ShieldCheck size={14} className="text-[#0f9d74]" />
          ) : rawRiskMode === 'DEFENSIVE' ? (
            <ShieldAlert size={14} className="text-[#d97706]" />
          ) : (
            <ShieldX size={14} className="text-[#e5484d]" />
          )}
        </div>
        <div className="mt-1">
          {rawRiskMode === 'NORMAL' ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-mono font-semibold bg-emerald-50 text-[#0f9d74] border border-emerald-200/80">
              <span className="w-1.5 h-1.5 rounded-full bg-[#0f9d74]" />
              Normal
            </span>
          ) : rawRiskMode === 'DEFENSIVE' ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-mono font-semibold bg-amber-50 text-[#d97706] border border-amber-200/80">
              <span className="w-1.5 h-1.5 rounded-full bg-[#d97706]" />
              Caution
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-mono font-semibold bg-rose-50 text-[#e5484d] border border-rose-200/80">
              <span className="w-1.5 h-1.5 rounded-full bg-[#e5484d]" />
              Halted
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
