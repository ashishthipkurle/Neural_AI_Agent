import React, { useEffect, useState } from 'react';
import { Sparkles, ArrowUpRight, ArrowDownRight, Target, Shield, Crosshair } from 'lucide-react';
import { useAiPrediction } from './hooks/useTradingHooks';

export default function AiPredictionStrip() {
  const prediction = useAiPrediction();
  const [barWidth, setBarWidth] = useState(0);

  useEffect(() => {
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReducedMotion) {
      setBarWidth(prediction.confidence * 100);
      return;
    }
    const timer = setTimeout(() => {
      setBarWidth(prediction.confidence * 100);
    }, 80);
    return () => clearTimeout(timer);
  }, [prediction.confidence]);

  if (!prediction.hasPrediction && prediction.entryPrice === 0) {
    return (
      <div className="w-full glass-surface px-4 py-2 rounded-[16px] border border-[rgba(22,21,40,0.08)] shadow-glass flex items-center justify-between text-xs font-mono text-[#6d6b80] select-none">
        <div className="flex items-center gap-2">
          <Sparkles size={14} className="text-[#7c4dff]" />
          <span className="font-sans font-medium text-[#16151f]">AI machine learning</span>
          <span className="text-[#8a879c]">— Analyzing orderbook and feature vectors</span>
        </div>
        <span className="text-[11px] text-[#8a879c]">Standby</span>
      </div>
    );
  }

  const isBullish = prediction.isBullish;

  return (
    <div className="w-full glass-surface px-4 py-2.5 rounded-[16px] border border-[rgba(22,21,40,0.08)] bg-gradient-to-r from-[#7c4dff]/8 via-white/80 to-white/70 shadow-glass flex flex-wrap items-center justify-between gap-y-2 gap-x-4 select-none">
      {/* Left: Sparkle + Label + Direction Chip */}
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2 text-xs font-sans font-medium text-[#16151f]">
          <span className="p-1 rounded-md bg-[#7c4dff]/12 text-[#7c4dff]">
            <Sparkles size={14} />
          </span>
          <span>AI prediction</span>
        </div>

        {/* Direction Chip */}
        <div
          className={`flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-mono font-semibold border ${
            isBullish
              ? 'bg-emerald-50 text-[#0f9d74] border-emerald-200'
              : 'bg-rose-50 text-[#e5484d] border-rose-200'
          }`}
        >
          {isBullish ? (
            <ArrowUpRight size={13} className="stroke-[2.5]" />
          ) : (
            <ArrowDownRight size={13} className="stroke-[2.5]" />
          )}
          <span>{isBullish ? 'Bullish' : 'Bearish'}</span>
        </div>

        {/* Confidence Mini Progress Bar (fills in 1.4s) */}
        <div className="flex items-center gap-2 text-xs font-mono text-[#6d6b80]">
          <span className="text-[11px] font-sans">Confidence</span>
          <div className="w-16 h-2 bg-[#eceef6] rounded-full overflow-hidden border border-[rgba(22,21,40,0.08)]">
            <div
              className={`h-full rounded-full transition-all ease-out ${
                isBullish ? 'bg-[#0f9d74]' : 'bg-[#e5484d]'
              }`}
              style={{ width: `${barWidth}%`, transitionDuration: '1400ms' }}
            />
          </div>
          <span className="font-semibold text-[#16151f] tabular-nums">
            {(prediction.confidence * 100).toFixed(0)}%
          </span>
        </div>

        {/* Accuracy */}
        <div className="flex items-center gap-1.5 text-xs font-mono text-[#6d6b80]">
          <span className="text-[11px] font-sans">Accuracy</span>
          <span className="font-semibold text-[#16151f] tabular-nums">
            {(prediction.accuracy * 100).toFixed(0)}%
          </span>
        </div>
      </div>

      {/* Right: Entry, Target, Stop */}
      <div className="flex items-center gap-4 text-xs font-mono ml-auto">
        {prediction.entryPrice > 0 && (
          <div className="flex items-center gap-1.5">
            <span className="text-[#6d6b80] font-sans text-[11px]">Entry</span>
            <span className="font-semibold text-[#16151f] tabular-nums">
              ${prediction.entryPrice.toFixed(2)}
            </span>
          </div>
        )}

        {prediction.targetPrice > 0 && (
          <div className="flex items-center gap-1.5">
            <span className="text-[#0369a1] font-sans text-[11px] flex items-center gap-0.5">
              <Target size={11} /> Target
            </span>
            <span className="font-semibold text-[#0369a1] tabular-nums">
              ${prediction.targetPrice.toFixed(2)}
            </span>
          </div>
        )}

        {prediction.stopPrice > 0 && (
          <div className="flex items-center gap-1.5">
            <span className="text-[#e5484d] font-sans text-[11px] flex items-center gap-0.5">
              <Shield size={11} /> Stop
            </span>
            <span className="font-semibold text-[#e5484d] tabular-nums">
              ${prediction.stopPrice.toFixed(2)}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
