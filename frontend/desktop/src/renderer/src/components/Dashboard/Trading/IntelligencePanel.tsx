import React, { useEffect, useState, useCallback } from 'react';
import { Brain, RefreshCw, Play, BarChart3 } from 'lucide-react';
import { useTradingStore } from '../../../store/tradingStore';
import RiskEngineCard from './RiskEngineCard';
import SystemHealthCard from './SystemHealthCard';

const SOURCE_LABELS: Record<string, string> = {
  confluence: 'Confluence',
  technical: 'Technicals',
  ta_conviction: 'Kubera Council',
  ml_model: 'ML Ensemble',
  chart_vision: 'Chart Vision',
  historical: 'Historical',
};

const SOURCE_COLORS: Record<string, string> = {
  confluence: '#10b981',
  technical: '#0f9d74',
  ta_conviction: '#0369a1',
  ml_model: '#7c4dff',
  chart_vision: '#0ea5e9',
  historical: '#d97706',
};

type IntelSection = 'ALL' | 'ACCURACY' | 'SETUPS' | 'ML' | 'SYSTEM';

export default function IntelligencePanel() {
  const {
    selectedSymbol,
    selectedTimeframe,
    indicators,
    symbolIntelligence,
    llmBudget,
    insights,
    pipelineBacktest,
    pipelineBacktestLoading,
    watchlistBenchmark,
    watchlistBenchmarkLoading,
    fetchSymbolIntelligence,
    fetchLLMBudget,
    fetchInsights,
    runPipelineBacktest,
    runWatchlistBenchmark,
  } = useTradingStore();

  const [section, setSection] = useState<IntelSection>('ALL');
  const [showAllPatterns, setShowAllPatterns] = useState(false);

  const refreshAll = useCallback(async () => {
    await Promise.allSettled([
      fetchSymbolIntelligence(selectedSymbol),
      fetchLLMBudget(),
      fetchInsights(),
    ]);
  }, [selectedSymbol, selectedTimeframe, fetchSymbolIntelligence, fetchLLMBudget, fetchInsights]);

  useEffect(() => {
    void refreshAll();
    const timer = setInterval(() => {
      if (!document.hidden) void refreshAll();
    }, 60000);
    return () => clearInterval(timer);
  }, [refreshAll]);

  const weights = symbolIntelligence?.weights || {
    confluence: 0.25,
    technical: 0.20,
    ta_conviction: 0.20,
    ml_model: 0.12,
    chart_vision: 0.15,
    historical: 0.08,
  };
  const scores = symbolIntelligence?.scores || {
    confluence: 0,
    technical: 0,
    ta_conviction: 0,
    ml_model: 0,
    chart_vision: 0,
    historical: 0,
  };
  const chartVision = symbolIntelligence?.chart_vision;
  const confluence = symbolIntelligence?.confluence || chartVision?.confluence;
  const mlPred = symbolIntelligence?.ml_prediction || indicators?.ml_prediction;
  const earningsInfo = symbolIntelligence?.earnings;
  const calInfo = symbolIntelligence?.calibration;
  const detections = chartVision?.yolo?.detections || [];
  const visibleDetections = showAllPatterns ? detections : detections.slice(0, 4);

  const showAccuracy = section === 'ALL' || section === 'ACCURACY';
  const showSetups = section === 'ALL' || section === 'SETUPS';
  const showMl = section === 'ALL' || section === 'ML';
  const showSystem = section === 'ALL' || section === 'SYSTEM';

  return (
    <div className="flex flex-col gap-2.5 select-none">
      {/* Compact Intel Filter Header */}
      <div className="flex items-center justify-between gap-1.5 px-1">
        <div className="flex items-center gap-0.5 bg-slate-100/80 p-0.5 rounded-lg border border-[rgba(22,21,40,0.06)] flex-1">
          {([
            { id: 'ALL', label: 'All' },
            { id: 'ACCURACY', label: 'Accuracy' },
            { id: 'SETUPS', label: 'Setups' },
            { id: 'ML', label: 'ML' },
            { id: 'SYSTEM', label: 'System' },
          ] as const).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setSection(item.id)}
              className={`flex-1 py-1 rounded-md text-[10px] font-sans transition-all ${
                section === item.id
                  ? 'bg-white text-[#16151f] font-semibold shadow-xs'
                  : 'text-[#6d6b80] hover:text-[#16151f]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
        <button
          onClick={() => void refreshAll()}
          className="p-1.5 rounded-lg bg-white/75 border border-[rgba(22,21,40,0.08)] hover:bg-white text-[#6d6b80]"
          title="Recalculate confidence & calibration"
        >
          <RefreshCw size={12} />
        </button>
      </div>

      {/* 1. Live Confidence & Quick Status Strip */}
      <div className="glass-surface rounded-[16px] border border-[rgba(22,21,40,0.08)] shadow-glass p-3">
        <div className="flex items-center justify-between pb-2 mb-2 border-b border-[rgba(22,21,40,0.06)]">
          <div className="flex items-center gap-1.5">
            <Brain size={13} className="text-[#0369a1]" />
            <span className="text-xs font-sans font-semibold text-[#16151f]">
              {selectedSymbol} · {selectedTimeframe}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {confluence?.available && (
              <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold bg-slate-100 text-[#16151f]">
                {confluence.setup_grade} · {confluence.recommended_action}
              </span>
            )}
            <span className="text-xs font-mono font-bold text-[#0369a1] tabular-nums">
              {((symbolIntelligence?.composite_confidence || 0) * 100).toFixed(0)}%
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
          {Object.entries(SOURCE_LABELS).map(([key, label]) => {
            const w = weights[key] ?? 0.2;
            const score = scores[key] ?? 0;
            const color = SOURCE_COLORS[key] || '#0369a1';
            return (
              <div key={key} title={`Weight ${(w * 100).toFixed(0)}%`}>
                <div className="flex justify-between text-[10px] font-mono mb-0.5">
                  <span className="font-sans text-[#6d6b80] truncate">{label}</span>
                  <span className="font-semibold text-[#16151f] tabular-nums">
                    {(score * 100).toFixed(0)}%
                  </span>
                </div>
                <div className="h-1 w-full bg-[#eceef6] rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-500"
                    style={{ width: `${Math.min(100, score * 100)}%`, backgroundColor: color }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 2. Live Forecast Calibration (Brier Score & Hit Rate) */}
      {showAccuracy && calInfo && calInfo.available && (
        <div className="glass-surface rounded-[16px] border border-[rgba(22,21,40,0.08)] shadow-glass p-3">
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-[rgba(22,21,40,0.06)]">
            <span className="text-xs font-sans font-semibold text-[#16151f]">
              Live Brier Calibration
            </span>
            <span
              className={`px-2 py-0.5 rounded-full text-[9px] font-mono font-bold ${
                calInfo.status === 'CALIBRATED'
                  ? 'bg-emerald-50 text-[#0f9d74]'
                  : calInfo.status === 'DRIFT_ALERT'
                  ? 'bg-rose-50 text-[#e5484d]'
                  : 'bg-sky-50 text-[#0369a1]'
              }`}
            >
              {calInfo.status === 'CALIBRATED'
                ? 'CALIBRATED'
                : calInfo.status === 'DRIFT_ALERT'
                ? 'DRIFT ALERT'
                : 'WARMING UP'}
            </span>
          </div>

          {calInfo.graded_count > 0 && typeof calInfo.brier_score === 'number' ? (
            <div className="space-y-1.5 text-[11px] font-mono">
              <div className="grid grid-cols-3 gap-1.5 text-center">
                <div className="p-1.5 rounded-lg bg-slate-50 border border-slate-200/80">
                  <div className="text-[9px] font-sans text-[#6d6b80]">Brier</div>
                  <div className="text-xs font-bold text-[#16151f]">{calInfo.brier_score.toFixed(3)}</div>
                </div>
                <div className="p-1.5 rounded-lg bg-emerald-50/60 border border-emerald-200/70">
                  <div className="text-[9px] font-sans text-[#047857]">Hit Rate</div>
                  <div className="text-xs font-bold text-[#0f9d74]">
                    {typeof calInfo.empirical_win_rate === 'number'
                      ? `${(calInfo.empirical_win_rate * 100).toFixed(0)}%`
                      : '—'}
                  </div>
                </div>
                <div className="p-1.5 rounded-lg bg-sky-50/70 border border-sky-200/70">
                  <div className="text-[9px] font-sans text-[#0369a1]">Skill</div>
                  <div className="text-xs font-bold text-[#0369a1]">
                    {typeof calInfo.brier_skill_score === 'number'
                      ? `${calInfo.brier_skill_score >= 0 ? '+' : ''}${(calInfo.brier_skill_score * 100).toFixed(0)}%`
                      : '—'}
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-between text-[10px] text-[#6d6b80]">
                <span>{calInfo.graded_count} graded · {calInfo.pending_count} pending</span>
                <span>{calInfo.calibration_gate_passed ? 'Gate PASS' : 'Gate DRIFT'}</span>
              </div>
            </div>
          ) : (
            <p className="text-[11px] font-sans text-[#6d6b80]">
              Tracking {calInfo.pending_count || calInfo.total_recorded} forecast(s). Need 70+ loaded bars to auto-seed historical Brier score.
            </p>
          )}
        </div>
      )}

      {/* 3. Causal Walk-Forward Audit (Single Symbol + All Watchlist) */}
      {showAccuracy && (
        <div className="glass-surface rounded-[16px] border border-[rgba(22,21,40,0.08)] shadow-glass p-3">
          <div className="flex items-center justify-between gap-1.5 pb-2 mb-2 border-b border-[rgba(22,21,40,0.06)]">
            <div className="flex items-center gap-1.5">
              <BarChart3 size={13} className="text-[#7c4dff]" />
              <span className="text-xs font-sans font-semibold text-[#16151f]">
                Walk-Forward Audit
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={() => void runPipelineBacktest(selectedSymbol, selectedTimeframe, 'A')}
                disabled={pipelineBacktestLoading}
                className="flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-mono font-semibold bg-[#7c4dff]/10 text-[#7c4dff] hover:bg-[#7c4dff]/20 transition-colors disabled:opacity-50"
              >
                <Play size={9} />
                {pipelineBacktestLoading ? 'Running…' : selectedSymbol}
              </button>
              <button
                onClick={() => void runWatchlistBenchmark(selectedTimeframe, 'A')}
                disabled={watchlistBenchmarkLoading}
                className="px-2 py-0.5 rounded-lg text-[10px] font-mono font-semibold bg-sky-50 text-[#0369a1] border border-sky-200/70 hover:bg-sky-100 transition-colors disabled:opacity-50"
                title="Run causal benchmark across active watchlist symbols"
              >
                {watchlistBenchmarkLoading ? 'Testing…' : 'All'}
              </button>
            </div>
          </div>

          {pipelineBacktest && pipelineBacktest.status === 'OK' && pipelineBacktest.combined_pipeline && pipelineBacktest.baseline_ml ? (
            <div className="space-y-1.5 text-[11px] font-mono">
              <div className="grid grid-cols-2 gap-1.5">
                <div className="p-2 rounded-lg bg-slate-50 border border-slate-200/80">
                  <div className="text-[9px] font-sans text-[#6d6b80]">ML Baseline</div>
                  <div className="text-xs font-bold text-[#16151f]">
                    {(pipelineBacktest.baseline_ml.win_rate * 100).toFixed(1)}% ({pipelineBacktest.baseline_ml.trades}t)
                  </div>
                  <div className="text-[10px] text-[#6d6b80]">
                    PF {pipelineBacktest.baseline_ml.profit_factor.toFixed(2)} · {pipelineBacktest.baseline_ml.avg_r >= 0 ? '+' : ''}
                    {pipelineBacktest.baseline_ml.avg_r.toFixed(2)}R
                  </div>
                </div>
                <div className="p-2 rounded-lg bg-emerald-50/70 border border-emerald-200">
                  <div className="text-[9px] font-sans text-[#047857]">Combined A+</div>
                  <div className="text-xs font-bold text-[#0f9d74]">
                    {(pipelineBacktest.combined_pipeline.win_rate * 100).toFixed(1)}% ({pipelineBacktest.combined_pipeline.trades}t)
                  </div>
                  <div className="text-[10px] text-[#047857]">
                    PF {pipelineBacktest.combined_pipeline.profit_factor.toFixed(2)} · DD {pipelineBacktest.combined_pipeline.max_drawdown_pct.toFixed(1)}%
                  </div>
                </div>
              </div>
              {typeof pipelineBacktest.win_rate_lift_pct === 'number' && (
                <div className="flex items-center justify-between text-[10px] text-[#6d6b80]">
                  <span>{pipelineBacktest.bars_evaluated} bars tested</span>
                  <span className={pipelineBacktest.win_rate_lift_pct >= 0 ? 'text-[#0f9d74] font-semibold' : 'text-[#d97706]'}>
                    Lift {pipelineBacktest.win_rate_lift_pct >= 0 ? '+' : ''}
                    {pipelineBacktest.win_rate_lift_pct.toFixed(1)}%
                  </span>
                </div>
              )}
            </div>
          ) : (
            <p className="text-[11px] font-sans text-[#6d6b80]">
              {pipelineBacktest?.status === 'INSUFFICIENT_DATA'
                ? `Insufficient bars on ${pipelineBacktest.symbol} (${pipelineBacktest.bars_evaluated}). Try 15m/1h.`
                : `Click ${selectedSymbol} or All to run a causal walk-forward backtest across historical bars.`}
            </p>
          )}

          {watchlistBenchmark && watchlistBenchmark.status === 'OK' && watchlistBenchmark.results.length > 0 && (
            <div className="mt-2 pt-2 border-t border-[rgba(22,21,40,0.06)] space-y-1 text-[10px] font-mono">
              <div className="flex items-center justify-between text-[#16151f] font-semibold">
                <span>Watchlist ({watchlistBenchmark.symbols_tested} sym · {watchlistBenchmark.timeframe})</span>
                <span className="text-[#0f9d74]">
                  Avg {(Number(watchlistBenchmark.avg_combined_win_rate || 0) * 100).toFixed(1)}%
                </span>
              </div>
              <div className="space-y-1 max-h-24 overflow-y-auto custom-scrollbar">
                {watchlistBenchmark.results.map((r) => (
                  <div key={r.symbol} className="flex items-center justify-between px-1.5 py-0.5 rounded bg-white/75 border border-[rgba(22,21,40,0.05)]">
                    <span className="font-bold text-[#16151f]">{r.symbol}</span>
                    <span className="text-[#6d6b80]">
                      {(r.combined_win_rate * 100).toFixed(0)}% ({r.combined_trades}t · PF {r.profit_factor.toFixed(1)})
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 4. Setup Confluence Checklist (Compact 2-Col Grid) */}
      {showSetups && confluence && confluence.available && (
        <div className="glass-surface rounded-[16px] border border-[rgba(22,21,40,0.08)] shadow-glass p-3">
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-[rgba(22,21,40,0.06)]">
            <span className="text-xs font-sans font-semibold text-[#16151f]">
              Confluence ({confluence.passed_count}/{confluence.total_checks})
            </span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold ${
                confluence.setup_grade === 'A+'
                  ? 'bg-emerald-100 text-[#047857]'
                  : confluence.setup_grade === 'A'
                  ? 'bg-teal-50 text-[#0f9d74]'
                  : confluence.setup_grade === 'B'
                  ? 'bg-amber-50 text-[#b45309]'
                  : 'bg-slate-100 text-[#6d6b80]'
              }`}
            >
              {confluence.setup_grade} · {confluence.recommended_action} ({(confluence.confluence_score * 100).toFixed(0)}%)
            </span>
          </div>

          <div className="grid grid-cols-2 gap-1 mb-2">
            {(confluence.checks || []).map((c) => (
              <div
                key={c.key}
                className="flex items-center justify-between px-2 py-1 rounded-lg bg-white/75 border border-[rgba(22,21,40,0.06)] text-[10px] font-sans gap-1"
                title={c.detail}
              >
                <div className="flex items-center gap-1 min-w-0">
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      c.status === 'pass'
                        ? 'bg-[#0f9d74]'
                        : c.status === 'fail'
                        ? 'bg-[#e5484d]'
                        : 'bg-[#d97706]'
                    }`}
                  />
                  <span className="text-[#16151f] truncate">{c.label.replace(' (>= 2:1)', '').replace(' (RSI/MACD)', '')}</span>
                </div>
                <span className={`font-mono text-[9px] font-semibold shrink-0 ${
                  c.status === 'pass' ? 'text-[#0f9d74]' : c.status === 'fail' ? 'text-[#e5484d]' : 'text-[#b45309]'
                }`}>
                  {c.status === 'neutral' ? 'NEUT' : c.status.toUpperCase()}
                </span>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between text-[10px] font-mono text-[#6d6b80] pt-1.5 border-t border-[rgba(22,21,40,0.06)]">
            <span>R:R {Number(confluence.rr_ratio || 0).toFixed(2)}:1</span>
            <span className="truncate max-w-[195px]" title={confluence.blockers?.[0] || confluence.summary}>
              {confluence.blockers?.[0] || 'Multi-factor checks aligned'}
            </span>
          </div>
        </div>
      )}

      {/* 5. Trained Chart Vision (Compact 2-Column Pattern Grid) */}
      {showSetups && chartVision && chartVision.available && (
        <div className="glass-surface rounded-[16px] border border-[rgba(22,21,40,0.08)] shadow-glass p-3">
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-[rgba(22,21,40,0.06)]">
            <span className="text-xs font-sans font-semibold text-[#16151f]">
              Drishti + Rekha Vision
            </span>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-sky-50 text-[#0369a1]">
              {chartVision.dominant_signal} ({((chartVision.confidence || 0) * 100).toFixed(0)}%)
            </span>
          </div>
          {detections.length > 0 ? (
            <div className="mb-2">
              <div className="grid grid-cols-2 gap-1">
                {visibleDetections.map((d: any, i: number) => (
                  <div
                    key={`${d.label}-${i}`}
                    className="flex items-center justify-between px-2 py-1 rounded-lg text-[10px] font-mono bg-violet-50/75 text-[#5b21b6] border border-violet-200/80 gap-1"
                    title={typeof d.price_mid === 'number' ? `@ ${d.price_mid.toFixed(2)}` : undefined}
                  >
                    <span className="truncate">{String(d.label || '').replace(/_/g, ' ')}</span>
                    <span className="font-bold shrink-0">{Math.round((d.confidence || 0) * 100)}%</span>
                  </div>
                ))}
              </div>
              {detections.length > 4 && (
                <button
                  type="button"
                  onClick={() => setShowAllPatterns((v) => !v)}
                  className="mt-1 text-[10px] font-mono text-[#7c4dff] hover:underline"
                >
                  {showAllPatterns ? 'Show fewer' : `+${detections.length - 4} more pattern(s)`}
                </button>
              )}
            </div>
          ) : (
            <p className="text-[11px] font-sans text-[#6d6b80] mb-2">
              {chartVision.summary || 'Scanning active bars for candlestick structures.'}
            </p>
          )}
          <div className="flex items-center justify-between text-[10px] font-mono text-[#6d6b80]">
            <span>
              Sup:{' '}
              <strong className="text-[#0f9d74]">
                {(chartVision.support_prices || []).slice(0, 2).map((p: number) => p.toFixed(2)).join(', ') || '—'}
              </strong>
            </span>
            <span>
              Res:{' '}
              <strong className="text-[#d97706]">
                {(chartVision.resistance_prices || []).slice(0, 2).map((p: number) => p.toFixed(2)).join(', ') || '—'}
              </strong>
            </span>
          </div>
        </div>
      )}

      {/* 6. Quant Signal Ensemble */}
      {showMl && mlPred && (
        <div className="glass-surface rounded-[16px] border border-[rgba(22,21,40,0.08)] shadow-glass p-3">
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-[rgba(22,21,40,0.06)]">
            <span className="text-xs font-sans font-semibold text-[#16151f]">
              {mlPred.engine === 'kubera_signal_onnx' ? 'Kubera Neural ONNX' : 'Adaptive Triple-Barrier'}
            </span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold ${
                mlPred.action === 'BUY'
                  ? 'bg-emerald-50 text-[#0f9d74]'
                  : mlPred.action === 'SELL'
                  ? 'bg-rose-50 text-[#e5484d]'
                  : 'bg-slate-100 text-[#6d6b80]'
              }`}
            >
              {mlPred.action || 'HOLD'}
              {mlPred.abstained ? ' · ABSTAIN' : ` ${(mlPred.confidence * 100).toFixed(0)}%`}
            </span>
          </div>

          {mlPred.raw_probabilities && (
            <div className="grid grid-cols-3 gap-1.5 text-center mb-1.5">
              <div className="px-2 py-1 rounded-lg bg-emerald-50/70 border border-emerald-200/70">
                <div className="text-[9px] font-sans text-[#6d6b80]">BUY</div>
                <div className="text-xs font-mono font-bold text-[#0f9d74]">
                  {Math.round((mlPred.raw_probabilities.BUY || 0) * 100)}%
                </div>
              </div>
              <div className="px-2 py-1 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-[9px] font-sans text-[#6d6b80]">HOLD</div>
                <div className="text-xs font-mono font-bold text-[#6d6b80]">
                  {Math.round((mlPred.raw_probabilities.HOLD || 0) * 100)}%
                </div>
              </div>
              <div className="px-2 py-1 rounded-lg bg-rose-50/70 border border-rose-200/70">
                <div className="text-[9px] font-sans text-[#6d6b80]">SELL</div>
                <div className="text-xs font-mono font-bold text-[#e5484d]">
                  {Math.round((mlPred.raw_probabilities.SELL || 0) * 100)}%
                </div>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-[#6d6b80]">
            <span>
              DirWin {Math.round(((mlPred.directional_win_rate || mlPred.model_accuracy || 0) * 100))}%
              {' · '}OOS {Math.round(((mlPred.holdout_accuracy || 0) * 100))}%
              {typeof mlPred.meta_win_probability === 'number'
                ? ` · Meta ${Math.round(mlPred.meta_win_probability * 100)}%`
                : ''}
            </span>
            {earningsInfo && (
              <span
                className={`px-1.5 py-0.5 rounded text-[9px] font-semibold ${
                  earningsInfo.safe ? 'bg-emerald-50 text-[#0f9d74]' : 'bg-rose-50 text-[#e5484d]'
                }`}
              >
                {earningsInfo.safe ? 'Earnings Safe' : `Earnings in ${earningsInfo.days_until ?? '?'}d`}
              </span>
            )}
          </div>
        </div>
      )}

      {/* 7. Live Learning Insights + LLM Budget Compact Strip */}
      {showMl && ((insights && insights.length > 0) || llmBudget) && (
        <div className="glass-surface rounded-[16px] border border-[rgba(22,21,40,0.08)] shadow-glass p-3">
          <div className="flex items-center justify-between pb-1.5 mb-1.5 border-b border-[rgba(22,21,40,0.06)]">
            <span className="text-xs font-sans font-semibold text-[#16151f]">
              Learning & LLM Budget
            </span>
            {llmBudget && (
              <span className="text-[10px] font-mono font-bold text-[#0369a1] tabular-nums">
                ${llmBudget.daily_remaining.toFixed(2)} / ${llmBudget.daily_limit.toFixed(2)}
              </span>
            )}
          </div>
          {insights && insights.length > 0 && (
            <ul className="space-y-1 text-[11px] font-sans text-[#6d6b80]">
              {insights.slice(0, 3).map((ins, i) => (
                <li key={i}>• {ins}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* 8. Merged Risk Engine & System Health */}
      {showSystem && (
        <>
          <RiskEngineCard />
          <SystemHealthCard />
        </>
      )}
    </div>
  );
}
