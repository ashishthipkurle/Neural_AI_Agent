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
  const conf = prediction.confluence;
  const hasVision = Boolean(prediction.hasVision && cv);
  const hasConfluence = Boolean(prediction.hasConfluence && conf);

  useEffect(() => {
    const targetPct = hasConfluence && conf
      ? conf.confluence_score * 100
      : (prediction.hasPrediction || prediction.entryPrice > 0)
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
  }, [prediction.confidence, prediction.hasPrediction, prediction.entryPrice, hasVision, cv, hasConfluence, conf]);

  if (!prediction.hasPrediction && prediction.entryPrice === 0 && !hasVision && !hasConfluence) {
    return (
      <div className="w-full glass-surface px-4 py-2 rounded-[16px] border border-[rgba(22,21,40,0.08)] shadow-glass flex items-center justify-between text-xs font-mono text-[#6d6b80] select-none">
        <div className="flex items-center gap-2">
          <Sparkles size={14} className="text-[#7c4dff]" />
          <span className="font-sans font-medium text-[#16151f]">Kubera Vision</span>
          <span className="text-[#8a879c]">— Analyzing orderbook and chart patterns</span>
        </div>
        <span className="text-[11px] text-[#8a879c]">Standby</span>
      </div>
    );
  }

  const visionSignal = String(conf?.recommended_action || cv?.dominant_signal || 'HOLD').toUpperCase();
  const hasNumericPred = prediction.hasPrediction || prediction.entryPrice > 0;
  const isHold = hasConfluence
    ? visionSignal === 'HOLD'
    : !hasNumericPred && visionSignal === 'HOLD';
  const isBullish = !isHold && (hasConfluence ? visionSignal === 'BUY' : (hasNumericPred ? prediction.isBullish : visionSignal === 'BUY'));
  const isBearish = !isHold && (hasConfluence ? visionSignal === 'SELL' : (hasNumericPred ? !prediction.isBullish : visionSignal === 'SELL'));
  const displayedConfidence = hasConfluence && conf
    ? conf.confluence_score
    : hasNumericPred
      ? prediction.confidence
      : (cv?.confidence || 0.5);
  const setupGrade = String(conf?.setup_grade || cv?.setup_grade || '');
  const topPatterns = (cv?.yolo?.detections || [])
    .filter((d) => d.label !== 'support_zone' && d.label !== 'resistance_zone')
    .slice(0, 2);
  const topSup = (cv?.support_prices || [])[0];
  const topRes = (cv?.resistance_prices || [])[0];

  return (
    <div className="w-full glass-surface px-4 py-2.5 rounded-[16px] border border-[rgba(22,21,40,0.08)] bg-gradient-to-r from-[#7c4dff]/8 via-white/80 to-white/70 shadow-glass flex flex-wrap items-center justify-between gap-y-2 gap-x-4 select-none">
      {/* Left: Sparkle + Label + Direction Chip + A+ Confluence Grade + Vision Badges */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="flex items-center gap-2 text-xs font-sans font-medium text-[#16151f]">
          <span className="p-1 rounded-md bg-[#7c4dff]/12 text-[#7c4dff]">
            <Sparkles size={14} />
          </span>
          <span>{hasConfluence ? 'Kubera Vision' : hasNumericPred ? 'Kubera ML' : 'Drishti + Rekha'}</span>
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
          title={conf?.summary || undefined}
        >
          {isBullish ? (
            <ArrowUpRight size={13} className="stroke-[2.5]" />
          ) : isBearish ? (
            <ArrowDownRight size={13} className="stroke-[2.5]" />
          ) : (
            <Crosshair size={12} />
          )}
          <span>{isHold ? 'HOLD' : isBullish ? 'BUY' : 'SELL'}</span>
        </div>

        {/* Grade & Confluence Check Count */}
        {hasConfluence && conf && (
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border ${
              setupGrade === 'A+'
                ? 'bg-emerald-100 text-[#047857] border-emerald-300'
                : setupGrade === 'A'
                ? 'bg-teal-50 text-[#0f9d74] border-teal-200'
                : setupGrade === 'B'
                ? 'bg-amber-50 text-[#b45309] border-amber-200'
                : 'bg-slate-100 text-[#6d6b80] border-slate-200'
            }`}
            title={conf.blockers?.[0] || conf.summary}
          >
            {setupGrade === 'A+' || setupGrade === 'A'
              ? `${setupGrade} SETUP · ${conf.passed_count}/${conf.total_checks}`
              : setupGrade === 'B'
              ? `B SETUP · ${conf.passed_count}/${conf.total_checks}`
              : `WAIT · ${conf.passed_count}/${conf.total_checks}`}
          </span>
        )}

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
            {(displayedConfidence * 100).toFixed(0)}%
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
            title={`Rekha-Scan pattern detected (${(d.confidence * 100).toFixed(0)}%)`}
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

      {/* Right: Support / Resistance (YOLO OCR) + R:R + Entry, Target, Stop */}
      <div className="flex flex-wrap items-center gap-3 text-xs font-mono ml-auto">
        {hasConfluence && conf && conf.rr_ratio > 0 && (
          <div className="flex items-center gap-1">
            <span className="text-[#6d6b80] font-sans text-[11px]">R:R</span>
            <span className="font-semibold text-[#16151f] tabular-nums">
              {conf.rr_ratio.toFixed(1)}:1
            </span>
          </div>
        )}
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
