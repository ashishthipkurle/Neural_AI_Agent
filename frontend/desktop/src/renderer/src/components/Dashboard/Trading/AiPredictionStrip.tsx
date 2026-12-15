import React, { useEffect, useState } from 'react';
import { Sparkles, ArrowUpRight, ArrowDownRight, Target, Shield, Crosshair } from 'lucide-react';
import { useAiPrediction } from './hooks/useTradingHooks';
import { useTradingStore } from '../../../store/tradingStore';

export default function AiPredictionStrip() {
  const prediction = useAiPrediction();
  const market = useTradingStore((s) => s.market);
  const intraday = useTradingStore((s) => s.indicators?.intraday);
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
        : (prediction.accuracy > 0 || prediction.holdoutAccuracy > 0)
          ? prediction.confidence * 100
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

  if (!prediction.hasPrediction && prediction.entryPrice === 0 && !hasVision && !hasConfluence && prediction.accuracy === 0 && prediction.holdoutAccuracy === 0) {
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
  const hasNumericPred = prediction.hasPrediction;
  const hasMlMetrics = prediction.accuracy > 0 || prediction.holdoutAccuracy > 0 || prediction.setupPrecision > 0 || prediction.directionalWinRate > 0;
  const isHold = hasConfluence
    ? visionSignal === 'HOLD'
    : !prediction.hasPrediction && visionSignal === 'HOLD';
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

  const hasSubStrip =
    topPatterns.length > 0 ||
    (topPatterns.length === 0 && Boolean(cv?.classifier?.pattern_label && cv.classifier.pattern_label !== 'none')) ||
    Boolean(intraday?.available && (intraday.session_phase || intraday.rvol || intraday.index_bias?.bias || intraday.vwap)) ||
    (typeof topSup === 'number' && topSup > 0) ||
    (typeof topRes === 'number' && topRes > 0);

  return (
    <div className="w-full glass-surface px-3 py-1.5 rounded-[14px] border border-[rgba(22,21,40,0.08)] bg-gradient-to-r from-[#7c4dff]/6 via-white/85 to-white/75 shadow-glass flex flex-col gap-1.5 select-none">
      {/* Row 1: Primary Decision Core (Left) + Execution Brackets (Right) */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        {/* Decision + Gate + Bias + Confidence + Win Stat */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-[11.5px] font-sans font-semibold text-[#16151f]">
            <span className="p-1 rounded-md bg-[#7c4dff]/12 text-[#7c4dff]">
              <Sparkles size={12} />
            </span>
            <span>{hasConfluence ? 'Kubera Vision' : hasNumericPred ? 'Kubera ML' : 'Drishti + Rekha'}</span>
          </div>

          {/* Direction Gate Pill */}
          <div
            className={`flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold border ${
              isBullish
                ? 'bg-emerald-50 text-[#0f9d74] border-emerald-200'
                : isBearish
                ? 'bg-rose-50 text-[#e5484d] border-rose-200'
                : 'bg-sky-50 text-[#0369a1] border-sky-200'
            }`}
            title={conf?.summary || undefined}
          >
            {isBullish ? (
              <ArrowUpRight size={12} className="stroke-[2.5]" />
            ) : isBearish ? (
              <ArrowDownRight size={12} className="stroke-[2.5]" />
            ) : (
              <Crosshair size={11} />
            )}
            <span>{isHold ? 'HOLD' : isBullish ? 'BUY' : 'SELL'}</span>
          </div>

          {/* Confluence Grade Chip */}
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
                ? `${setupGrade} · ${conf.passed_count}/${conf.total_checks}`
                : setupGrade === 'B'
                ? `B · ${conf.passed_count}/${conf.total_checks}`
                : `WAIT · ${conf.passed_count}/${conf.total_checks}`}
            </span>
          )}

          {/* Directional Lean when gate is HOLD */}
          {isHold && prediction.leanAction && (
            <span
              className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold border ${
                prediction.leanAction === 'BUY'
                  ? 'bg-emerald-50/75 text-[#0f9d74] border-emerald-200/80'
                  : 'bg-rose-50/75 text-[#e5484d] border-rose-200/80'
              }`}
              title="Directional bias for Entry/Stop/Target projection (awaiting confirmation for auto-execution)"
            >
              {prediction.leanAction === 'BUY' ? (
                <ArrowUpRight size={10} className="stroke-[2.2]" />
              ) : (
                <ArrowDownRight size={10} className="stroke-[2.2]" />
              )}
              Bias {prediction.leanAction}
              {prediction.rawProbabilities
                ? ` ${Math.round(((prediction.leanAction === 'BUY' ? prediction.rawProbabilities.BUY : prediction.rawProbabilities.SELL) || 0) * 100)}%`
                : ''}
            </span>
          )}

          {/* Confidence Micro-Bar */}
          <div className="flex items-center gap-1.5 text-[11px] font-mono text-[#6d6b80]">
            <span className="text-[10.5px] font-sans">Conf</span>
            <div className="w-12 h-1.5 bg-[#eceef6] rounded-full overflow-hidden border border-[rgba(22,21,40,0.08)]">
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

          {hasMlMetrics && (
            <div
              className="flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-white/75 border border-[rgba(22,21,40,0.07)] text-[10.5px] font-mono text-[#6d6b80]"
              title={`Setup precision: ${(prediction.setupPrecision * 100).toFixed(1)}% · Directional win rate: ${((prediction.directionalWinRate || prediction.setupPrecision) * 100).toFixed(1)}% across ${(prediction.signalCoverage * 100).toFixed(1)}% traded bars · Chronological OOS holdout: ${(prediction.holdoutAccuracy * 100).toFixed(1)}%${typeof prediction.metaWinProbability === 'number' ? ` · Stage-2 Meta Win: ${(prediction.metaWinProbability * 100).toFixed(1)}%` : ''}${prediction.mlEngine ? ` · Engine: ${prediction.mlEngine}` : ''}`}
            >
              <span className="font-sans">
                {prediction.directionalWinRate > 0 && prediction.signalCoverage > 0
                  ? 'Win'
                  : prediction.setupPrecision > 0 && prediction.signalCoverage > 0
                  ? 'Edge'
                  : 'OOS'}
              </span>
              <span className="font-semibold text-[#16151f] tabular-nums">
                {(prediction.accuracy * 100).toFixed(0)}%
              </span>
            </div>
          )}
        </div>

        {/* Right: Trade Execution Bracket Pill */}
        {(prediction.entryPrice > 0 || prediction.targetPrice > 0 || prediction.stopPrice > 0 || prediction.rrRatio > 0) && (
          <div className="flex flex-wrap items-center gap-2.5 text-[11px] font-mono bg-white/75 px-2.5 py-0.5 rounded-full border border-[rgba(22,21,40,0.08)] ml-auto">
            {prediction.entryPrice > 0 && (
              <div className="flex items-center gap-1">
                <span className="text-[#6d6b80] font-sans text-[10.5px]">Entry</span>
                <span className="font-semibold text-[#16151f] tabular-nums">
                  {currency}{prediction.entryPrice.toFixed(2)}
                </span>
              </div>
            )}
            {prediction.targetPrice > 0 && (
              <div className="flex items-center gap-1">
                <span className="text-[#0369a1] font-sans text-[10.5px] flex items-center gap-0.5">
                  <Target size={10} /> Target
                </span>
                <span className="font-semibold text-[#0369a1] tabular-nums">
                  {currency}{prediction.targetPrice.toFixed(2)}
                </span>
              </div>
            )}
            {prediction.stopPrice > 0 && (
              <div className="flex items-center gap-1">
                <span className="text-[#e5484d] font-sans text-[10.5px] flex items-center gap-0.5">
                  <Shield size={10} /> Stop
                </span>
                <span className="font-semibold text-[#e5484d] tabular-nums">
                  {currency}{prediction.stopPrice.toFixed(2)}
                </span>
              </div>
            )}
            {(prediction.rrRatio > 0 || (hasConfluence && conf && conf.rr_ratio > 0)) && (
              <div
                className="flex items-center gap-1 pl-1 border-l border-[rgba(22,21,40,0.1)]"
                title="Effective Risk/Reward ratio accounting for nearest support/resistance barrier"
              >
                <span className="text-[#6d6b80] font-sans text-[10.5px]">R:R</span>
                <span className="font-semibold text-[#16151f] tabular-nums">
                  {((hasConfluence && conf && conf.rr_ratio > 0) ? conf.rr_ratio : prediction.rrRatio).toFixed(1)}:1
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Row 2: Compact Context Micro-Strip (Patterns + Intraday Session on Left, VWAP + S/R on Right) */}
      {hasSubStrip && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[rgba(22,21,40,0.05)]">
          <div className="flex flex-wrap items-center gap-1.5">
            {topPatterns.map((d, idx) => (
              <span
                key={`${d.label}-${idx}`}
                className="px-1.5 py-0.5 rounded-full text-[9.5px] font-mono font-semibold bg-violet-50 text-[#7c4dff] border border-violet-200/80"
                title={`Rekha-Scan pattern detected (${(d.confidence * 100).toFixed(0)}%)`}
              >
                {d.label.replace(/_/g, ' ')} {(d.confidence * 100).toFixed(0)}%
              </span>
            ))}
            {topPatterns.length === 0 && cv?.classifier?.pattern_label && cv.classifier.pattern_label !== 'none' && (
              <span className="px-1.5 py-0.5 rounded-full text-[9.5px] font-mono font-semibold bg-violet-50 text-[#7c4dff] border border-violet-200/80">
                {cv.classifier.pattern_label.replace(/_/g, ' ')} {(cv.classifier.pattern_confidence * 100).toFixed(0)}%
              </span>
            )}
            {intraday?.available && (
              <>
                {intraday.session_phase && (
                  <span className="px-1.5 py-0.5 rounded-full text-[9.5px] font-mono font-semibold bg-sky-50 text-[#0369a1] border border-sky-200/80">
                    {intraday.session_phase.replace(/_/g, ' ')}
                  </span>
                )}
                {typeof intraday.rvol === 'number' && intraday.rvol > 0 && (
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[9.5px] font-mono font-semibold border ${
                      intraday.in_play
                        ? 'bg-emerald-50 text-[#0f9d74] border-emerald-200/80'
                        : 'bg-slate-50 text-[#6d6b80] border-slate-200/80'
                    }`}
                  >
                    RVOL {intraday.rvol.toFixed(1)}x
                  </span>
                )}
                {intraday.index_bias?.bias && (
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[9.5px] font-mono font-semibold border ${
                      intraday.index_bias.bias === 'BULLISH'
                        ? 'bg-emerald-50 text-[#0f9d74] border-emerald-200/80'
                        : intraday.index_bias.bias === 'BEARISH'
                        ? 'bg-rose-50 text-[#e5484d] border-rose-200/80'
                        : 'bg-slate-50 text-[#6d6b80] border-slate-200/80'
                    }`}
                  >
                    {intraday.index_bias.symbol || 'IDX'} {intraday.index_bias.bias}
                  </span>
                )}
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[10.5px] font-mono ml-auto">
            {intraday?.available && typeof intraday.vwap === 'number' && intraday.vwap > 0 && (
              <div className="flex items-center gap-1">
                <span className="text-[#0d9488] font-sans">VWAP</span>
                <span className="font-semibold text-[#0d9488] tabular-nums">
                  {currency}{intraday.vwap.toFixed(2)}
                </span>
              </div>
            )}
            {typeof topSup === 'number' && topSup > 0 && (
              <div className="flex items-center gap-1">
                <span className="text-[#0f9d74] font-sans">Sup</span>
                <span className="font-semibold text-[#0f9d74] tabular-nums">
                  {currency}{topSup.toFixed(2)}
                </span>
              </div>
            )}
            {typeof topRes === 'number' && topRes > 0 && (
              <div className="flex items-center gap-1">
                <span className="text-[#d97706] font-sans">Res</span>
                <span className="font-semibold text-[#d97706] tabular-nums">
                  {currency}{topRes.toFixed(2)}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
