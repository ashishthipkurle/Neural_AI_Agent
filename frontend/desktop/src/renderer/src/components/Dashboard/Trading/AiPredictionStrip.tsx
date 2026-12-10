import React, { useEffect, useState } from 'react';
import { Sparkles, ArrowUpRight, ArrowDownRight, Target, Shield, Crosshair } from 'lucide-react';
import { useAiPrediction } from './hooks/useTradingHooks';
import { useTradingStore } from '../../../store/tradingStore';

export default function AiPredictionStrip() {
  const prediction = useAiPrediction();
  const market = useTradingStore((s) => s.market);
  const currency = market === 'IND' ? '₹' : '$';
  const [barWidth, setBarWidth] = useState(0);
  const cv = prediction.chartVision;
  const hasVision = Boolean(prediction.hasVision && cv);

  useEffect(() => {
    const targetPct = (prediction.hasPrediction || prediction.entryPrice > 0)
      ? prediction.confidence * 100
      : hasVision && cv
        ? (cv.confidence || 0.5) * 100
        : 0;
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReducedMotion) {
      setBarWidth(targetPct);
      return;
    }
    const timer = setTimeout(() => {
      setBarWidth(targetPct);
    }, 80);
    return () => clearTimeout(timer);
  }, [prediction.confidence, prediction.hasPrediction, prediction.entryPrice, hasVision, cv]);

  if (!prediction.hasPrediction && prediction.entryPrice === 0 && !hasVision) {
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

  const visionSignal = String(cv?.dominant_signal || 'HOLD').toUpperCase();
  const hasNumericPred = prediction.hasPrediction || prediction.entryPrice > 0;
  const isBullish = hasNumericPred ? prediction.isBullish : visionSignal === 'BUY';
  const isBearish = hasNumericPred ? !prediction.isBullish : visionSignal === 'SELL';
  const topPatterns = (cv?.yolo?.detections || [])
    .filter((d) => d.label !== 'support_zone' && d.label !== 'resistance_zone')
    .slice(0, 2);
  const topSup = (cv?.support_prices || [])[0];
  const topRes = (cv?.resistance_prices || [])[0];

  return (
    <div className="w-full glass-surface px-4 py-2.5 rounded-[16px] border border-[rgba(22,21,40,0.08)] bg-gradient-to-r from-[#7c4dff]/8 via-white/80 to-white/70 shadow-glass flex flex-wrap items-center justify-between gap-y-2 gap-x-4 select-none">
      {/* Left: Sparkle + Label + Direction Chip + Trained Vision Badges */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="flex items-center gap-2 text-xs font-sans font-medium text-[#16151f]">
          <span className="p-1 rounded-md bg-[#7c4dff]/12 text-[#7c4dff]">
            <Sparkles size={14} />
          </span>
          <span>{hasNumericPred ? 'AI prediction' : 'Vision AI (YOLO + CNN)'}</span>
        </div>

        {/* Direction Chip */}
        <div
          className={`flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-mono font-semibold border ${
            isBullish
              ? 'bg-emerald-50 text-[#0f9d74] border-emerald-200'
              : isBearish
              ? 'bg-rose-50 text-[#e5484d] border-rose-200'
              : 'bg-sky-50 text-[#0369a1] border-sky-200'
          }`}
        >
          {isBullish ? (
            <ArrowUpRight size={13} className="stroke-[2.5]" />
          ) : isBearish ? (
            <ArrowDownRight size={13} className="stroke-[2.5]" />
          ) : (
            <Crosshair size={12} />
          )}
          <span>{hasNumericPred ? (isBullish ? 'Bullish' : 'Bearish') : visionSignal}</span>
        </div>

        {/* Confidence Mini Progress Bar */}
        <div className="flex items-center gap-2 text-xs font-mono text-[#6d6b80]">
          <span className="text-[11px] font-sans">Confidence</span>
          <div className="w-16 h-2 bg-[#eceef6] rounded-full overflow-hidden border border-[rgba(22,21,40,0.08)]">
            <div
              className={`h-full rounded-full transition-all ease-out ${
                isBullish ? 'bg-[#0f9d74]' : isBearish ? 'bg-[#e5484d]' : 'bg-[#0369a1]'
              }`}
              style={{ width: `${barWidth}%`, transitionDuration: '1400ms' }}
            />
          </div>
          <span className="font-semibold text-[#16151f] tabular-nums">
            {((hasNumericPred ? prediction.confidence : cv?.confidence || 0.5) * 100).toFixed(0)}%
          </span>
        </div>

        {hasNumericPred && (
          <div className="flex items-center gap-1.5 text-xs font-mono text-[#6d6b80]">
            <span className="text-[11px] font-sans">Accuracy</span>
            <span className="font-semibold text-[#16151f] tabular-nums">
              {(prediction.accuracy * 100).toFixed(0)}%
            </span>
          </div>
        )}

        {/* Trained Chart Vision detections */}
        {topPatterns.map((d, idx) => (
          <span
            key={`${d.label}-${idx}`}
            className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-violet-50 text-[#7c4dff] border border-violet-200"
            title={`YOLOv8s pattern detected (${(d.confidence * 100).toFixed(0)}%)`}
          >
            {d.label.replace(/_/g, ' ')} {(d.confidence * 100).toFixed(0)}%
          </span>
        ))}
        {topPatterns.length === 0 && cv?.classifier?.pattern_label && cv.classifier.pattern_label !== 'none' && (
          <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-violet-50 text-[#7c4dff] border border-violet-200">
            {cv.classifier.pattern_label.replace(/_/g, ' ')} {(cv.classifier.pattern_confidence * 100).toFixed(0)}%
          </span>
        )}
      </div>

      {/* Right: Support / Resistance (YOLO OCR) + Entry, Target, Stop */}
      <div className="flex flex-wrap items-center gap-3 text-xs font-mono ml-auto">
        {typeof topSup === 'number' && topSup > 0 && (
          <div className="flex items-center gap-1">
            <span className="text-[#0f9d74] font-sans text-[11px]">Sup</span>
            <span className="font-semibold text-[#0f9d74] tabular-nums">
              {currency}{topSup.toFixed(2)}
            </span>
          </div>
        )}
        {typeof topRes === 'number' && topRes > 0 && (
          <div className="flex items-center gap-1">
            <span className="text-[#d97706] font-sans text-[11px]">Res</span>
            <span className="font-semibold text-[#d97706] tabular-nums">
              {currency}{topRes.toFixed(2)}
            </span>
          </div>
        )}
        {prediction.entryPrice > 0 && (
          <div className="flex items-center gap-1.5">
            <span className="text-[#6d6b80] font-sans text-[11px]">Entry</span>
            <span className="font-semibold text-[#16151f] tabular-nums">
              {currency}{prediction.entryPrice.toFixed(2)}
            </span>
          </div>
        )}

        {prediction.targetPrice > 0 && (
          <div className="flex items-center gap-1.5">
            <span className="text-[#0369a1] font-sans text-[11px] flex items-center gap-0.5">
              <Target size={11} /> Target
            </span>
            <span className="font-semibold text-[#0369a1] tabular-nums">
              {currency}{prediction.targetPrice.toFixed(2)}
            </span>
          </div>
        )}

        {prediction.stopPrice > 0 && (
          <div className="flex items-center gap-1.5">
            <span className="text-[#e5484d] font-sans text-[11px] flex items-center gap-0.5">
              <Shield size={11} /> Stop
            </span>
            <span className="font-semibold text-[#e5484d] tabular-nums">
              {currency}{prediction.stopPrice.toFixed(2)}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
