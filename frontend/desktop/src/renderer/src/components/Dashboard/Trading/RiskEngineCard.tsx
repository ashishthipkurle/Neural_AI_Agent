import React, { useEffect, useState } from 'react';
import { Shield } from 'lucide-react';
import { useRiskState } from './hooks/useTradingHooks';
import { useTradingStore } from '../../../store/tradingStore';

export default function RiskEngineCard() {
  const risk = useRiskState();
  const haltRisk = useTradingStore((s) => s.haltRisk);
  const resetRisk = useTradingStore((s) => s.resetRisk);
  const [animated, setAnimated] = useState(false);

  useEffect(() => {
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReducedMotion) {
      setAnimated(true);
      return;
    }
    const timer = setTimeout(() => setAnimated(true), 100);
    return () => clearTimeout(timer);
  }, []);

  // Semicircle gauge calculations
  // Angle spans from -Math.PI to 0 (180 deg)
  const ratio = Math.min(1, Math.max(0, risk.currentDrawdown / (risk.maxDrawdown || 0.20)));
  const radius = 54;
  const strokeWidth = 8;
  const cx = 70;
  const cy = 64;
  // Circumference of half circle = PI * r
  const halfCircumference = Math.PI * radius;
  const strokeDashoffset = halfCircumference * (1 - (animated ? ratio : 0));

  // Needle/Dot position on arc
  // Angle: -PI to 0
  const angle = -Math.PI + ratio * Math.PI;
  const dotX = cx + radius * Math.cos(angle);
  const dotY = cy + radius * Math.sin(angle);

  return (
    <div className="glass-surface p-4 rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass flex flex-col gap-3 select-none">
      {/* Header: Title + Mode Badge */}
      <div className="flex items-center justify-between border-b border-[rgba(22,21,40,0.06)] pb-2.5">
        <div className="flex items-center gap-2">
          <Shield size={15} className="text-[#0369a1]" />
          <h3 className="text-xs font-sans font-semibold text-[#16151f]">
            Risk engine
          </h3>
        </div>

        <div className="flex items-center gap-1.5">
          {risk.isNormal ? (
            <span className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-emerald-50 text-[#0f9d74] border border-emerald-200">
              <span className="w-1.5 h-1.5 rounded-full bg-[#0f9d74]" />
              Normal
            </span>
          ) : risk.isCaution ? (
            <span className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-amber-50 text-[#d97706] border border-amber-200">
              <span className="w-1.5 h-1.5 rounded-full bg-[#d97706]" />
              Caution
            </span>
          ) : (
            <span className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-rose-50 text-[#e5484d] border border-rose-200">
              <span className="w-1.5 h-1.5 rounded-full bg-[#e5484d]" />
              Halted
            </span>
          )}
          <button
            onClick={() => void (risk.isHalted ? resetRisk() : haltRisk())}
            title={risk.isHalted ? 'Resume risk gate back to NORMAL' : 'Trigger emergency trading halt'}
            className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold border transition-colors ${
              risk.isHalted
                ? 'bg-sky-50 text-[#0369a1] border-sky-200 hover:bg-sky-100'
                : 'bg-white/80 text-[#6d6b80] border-[rgba(22,21,40,0.12)] hover:text-[#e5484d] hover:border-rose-200'
            }`}
          >
            {risk.isHalted ? 'Reset' : 'Halt'}
          </button>
        </div>
      </div>

      {/* Middle: Semicircle Gauge + R Multiplier Tile */}
      <div className="grid grid-cols-2 gap-3 items-center py-1">
        {/* Semicircle Gauge */}
        <div className="flex flex-col items-center justify-center relative">
          <svg width={140} height={76} className="overflow-visible">
            <defs>
              <linearGradient id="gaugeGradient" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#0f9d74" stopOpacity="0.8" />
                <stop offset="50%" stopColor="#d97706" stopOpacity="0.8" />
                <stop offset="100%" stopColor="#e5484d" stopOpacity="0.8" />
              </linearGradient>
            </defs>

            {/* Background Arc */}
            <path
              d={`M ${cx - radius} ${cy} A ${radius} ${radius} 0 0 1 ${cx + radius} ${cy}`}
              fill="none"
              stroke="rgba(22, 21, 40, 0.08)"
              strokeWidth={strokeWidth}
              strokeLinecap="round"
            />

            {/* Active Colored Arc */}
            <path
              d={`M ${cx - radius} ${cy} A ${radius} ${radius} 0 0 1 ${cx + radius} ${cy}`}
              fill="none"
              stroke="url(#gaugeGradient)"
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeDasharray={halfCircumference}
              strokeDashoffset={strokeDashoffset}
              className="transition-all ease-out"
              style={{ transitionDuration: '1200ms' }}
            />

            {/* Drawdown Value Dot */}
            <circle
              cx={dotX}
              cy={dotY}
              r={5}
              fill="#16151f"
              stroke="#ffffff"
              strokeWidth={2}
              className="transition-all ease-out shadow-sm"
              style={{ transitionDuration: '1200ms' }}
            />
          </svg>

          <div className="text-center -mt-2">
            <div className="text-[10px] font-sans text-[#8a879c]">Drawdown vs max</div>
            <div className="text-xs font-mono font-bold text-[#16151f] tabular-nums">
              {(risk.currentDrawdown * 100).toFixed(1)}% / {(risk.maxDrawdown * 100).toFixed(0)}%
            </div>
          </div>
        </div>

        {/* R Multiplier Tile */}
        <div className="p-3 rounded-[14px] bg-emerald-50/70 border border-emerald-200/60 flex flex-col justify-between">
          <span className="text-[10px] font-sans text-[#0f9d74] font-medium">
            R multiplier
          </span>
          <div className="text-2xl font-mono font-bold text-[#0f9d74] tabular-nums mt-1">
            {risk.rMultiplier.toFixed(2)}x
          </div>
          <span className="text-[10px] font-mono text-[#6d6b80] mt-0.5">
            Risk-reward ratio
          </span>
        </div>
      </div>

      {/* Rows with Thin Progress Bars (1.2s Transition) */}
      <div className="flex flex-col gap-2.5 pt-1 border-t border-[rgba(22,21,40,0.06)] text-xs font-mono">
        {/* Drawdown vs Max */}
        <div>
          <div className="flex justify-between text-[11px] mb-1">
            <span className="font-sans text-[#6d6b80]">Drawdown vs max</span>
            <span className="text-[#16151f] font-semibold tabular-nums">
              {(risk.currentDrawdown * 100).toFixed(1)}%
            </span>
          </div>
          <div className="h-1.5 w-full bg-[#eceef6] rounded-full overflow-hidden">
            <div
              className="h-full rounded-full bg-[#d97706] transition-all ease-out"
              style={{ width: `${animated ? ratio * 100 : 0}%`, transitionDuration: '1200ms' }}
            />
          </div>
        </div>

        {/* Total Exposure */}
        <div>
          <div className="flex justify-between text-[11px] mb-1">
            <span className="font-sans text-[#6d6b80]">Total exposure</span>
            <span className="text-[#16151f] font-semibold tabular-nums">
              {(risk.exposurePct * 100).toFixed(0)}%
            </span>
          </div>
          <div className="h-1.5 w-full bg-[#eceef6] rounded-full overflow-hidden">
            <div
              className="h-full rounded-full bg-[#0369a1] transition-all ease-out"
              style={{ width: `${animated ? risk.exposurePct * 100 : 0}%`, transitionDuration: '1200ms' }}
            />
          </div>
        </div>

        {/* Avg Confidence */}
        <div>
          <div className="flex justify-between text-[11px] mb-1">
            <span className="font-sans text-[#6d6b80]">Avg confidence</span>
            <span className="text-[#16151f] font-semibold tabular-nums">
              {(risk.confidenceAvg * 100).toFixed(0)}%
            </span>
          </div>
          <div className="h-1.5 w-full bg-[#eceef6] rounded-full overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-amber-400 to-[#0f9d74] transition-all ease-out"
              style={{ width: `${animated ? risk.confidenceAvg * 100 : 0}%`, transitionDuration: '1200ms' }}
            />
          </div>
        </div>

        {/* Volatility (ATR%) Percentile */}
        <div>
          <div className="flex justify-between text-[11px] mb-1">
            <span className="font-sans text-[#6d6b80]">Volatility (ATR%) percentile</span>
            <span className="text-[#16151f] font-semibold tabular-nums">
              {risk.atrPercentile}th
            </span>
          </div>
          <div className="h-1.5 w-full bg-[#eceef6] rounded-full overflow-hidden">
            <div
              className="h-full rounded-full bg-[#7c4dff] transition-all ease-out"
              style={{ width: `${animated ? risk.atrPercentile : 0}%`, transitionDuration: '1200ms' }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
