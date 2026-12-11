import React, { useEffect, useState, useCallback } from 'react';
import { Brain, Sparkles, RefreshCw } from 'lucide-react';
import { useTradingStore } from '../../../store/tradingStore';
import { getBackendBaseUrl } from '../../../lib/backendUrl';

const SOURCE_LABELS: Record<string, string> = {
  confluence: 'A+ Confluence gate',
  technical: 'Technical signal',
  ta_conviction: 'TradingAgents AI',
  ml_model: 'Kubera ML predictor',
  chart_vision: 'Kubera Vision (Drishti + Rekha)',
  historical: 'Historical win rate',
};

const SOURCE_COLORS: Record<string, string> = {
  confluence: '#10b981',
  technical: '#0f9d74',
  ta_conviction: '#0369a1',
  ml_model: '#7c4dff',
  chart_vision: '#0ea5e9',
  historical: '#d97706',
};

export default function IntelligencePanel() {
  const {
    selectedSymbol,
    symbolIntelligence,
    llmBudget,
    insights,
    fetchSymbolIntelligence,
    fetchLLMBudget,
    fetchInsights,
  } = useTradingStore();

  const [analyzing, setAnalyzing] = useState(false);

  const refreshAll = useCallback(async () => {
    await Promise.allSettled([
      fetchSymbolIntelligence(selectedSymbol),
      fetchLLMBudget(),
      fetchInsights(),
    ]);
  }, [selectedSymbol, fetchSymbolIntelligence, fetchLLMBudget, fetchInsights]);

  useEffect(() => {
    void refreshAll();
    const timer = setInterval(() => void refreshAll(), 60000);
    return () => clearInterval(timer);
  }, [refreshAll]);

  const handleRunAiAnalysis = async () => {
    if (analyzing || !selectedSymbol) return;
    setAnalyzing(true);
    try {
      await fetch(`${getBackendBaseUrl()}/api/trading/analyze/${encodeURIComponent(selectedSymbol)}`, {
        method: 'POST',
      });
      await fetchSymbolIntelligence(selectedSymbol);
    } catch (e) {
      console.error('Analyze failed:', e);
    } finally {
      setAnalyzing(false);
    }
  };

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
  const debate = symbolIntelligence?.debate;
  const chartVision = symbolIntelligence?.chart_vision;
  const confluence = symbolIntelligence?.confluence || chartVision?.confluence;

  return (
    <div className="flex flex-col gap-3 select-none">
      {/* 1. Live Confidence Sources for active symbol */}
      <div className="glass-surface rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass p-3.5">
        <div className="flex items-center justify-between pb-2.5 mb-2 border-b border-[rgba(22,21,40,0.06)]">
          <div className="flex items-center gap-2">
            <Brain size={14} className="text-[#0369a1]" />
            <span className="text-xs font-sans font-semibold text-[#16151f]">
              Confidence · {selectedSymbol}
            </span>
          </div>
          <button
            onClick={() => void refreshAll()}
            className="p-1 rounded-md hover:bg-black/[0.04] text-[#6d6b80]"
            title="Recalculate confidence scores"
          >
            <RefreshCw size={12} />
          </button>
        </div>

        <div className="space-y-2.5">
          {Object.entries(SOURCE_LABELS).map(([key, label]) => {
            const w = weights[key] ?? 0.25;
            const score = scores[key] ?? 0;
            const color = SOURCE_COLORS[key] || '#0369a1';

            return (
              <div key={key}>
                <div className="flex justify-between text-xs font-mono mb-1">
                  <span className="font-sans text-[#6d6b80]">{label}</span>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-[#8a879c]">(w {(w * 100).toFixed(0)}%)</span>
                    <span className="font-semibold text-[#16151f] tabular-nums">
                      {(score * 100).toFixed(0)}%
                    </span>
                  </div>
                </div>
                <div className="h-1.5 w-full bg-[#eceef6] rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-700"
                    style={{ width: `${Math.min(100, score * 100)}%`, backgroundColor: color }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 2. AI Debate Summary */}
      <div className="glass-surface rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass p-3.5">
        <div className="flex items-center justify-between pb-2 mb-2 border-b border-[rgba(22,21,40,0.06)]">
          <div className="flex items-center gap-2">
            <Sparkles size={14} className="text-[#7c4dff]" />
            <span className="text-xs font-sans font-semibold text-[#16151f]">
              AI debate consensus
            </span>
          </div>
          <button
            onClick={() => void handleRunAiAnalysis()}
            disabled={analyzing}
            className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-sky-50 text-[#0369a1] border border-sky-200 hover:bg-sky-100 disabled:opacity-50"
          >
            {analyzing ? 'Analyzing…' : 'Analyze'}
          </button>
        </div>

        {debate ? (
          <>
            <div className="flex items-center gap-2 mb-2">
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold ${
                  debate.direction === 'BULLISH' || debate.direction === 'BUY'
                    ? 'bg-emerald-50 text-[#0f9d74]'
                    : debate.direction === 'BEARISH' || debate.direction === 'SELL'
                    ? 'bg-rose-50 text-[#e5484d]'
                    : 'bg-slate-100 text-[#6d6b80]'
                }`}
              >
                {debate.direction} ({(debate.conviction * 100).toFixed(0)}%)
              </span>
            </div>
            <p className="text-xs font-sans text-[#16151f] leading-relaxed mb-2">
              {debate.debate_summary}
            </p>
            <div className="text-[11px] font-sans text-[#6d6b80] bg-white/70 p-2 rounded-[12px] border border-[rgba(22,21,40,0.06)]">
              <strong>Risk:</strong> {debate.risk_assessment}
            </div>
          </>
        ) : (
          <p className="text-xs font-sans text-[#6d6b80]">
            Click Analyze to evaluate {selectedSymbol} with the TradingAgents debate pipeline.
          </p>
        )}
      </div>

      {/* 2b. Setup Confluence Checklist (A+ Gate) */}
      {confluence && confluence.available && (
        <div className="glass-surface rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass p-3.5">
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-[rgba(22,21,40,0.06)]">
            <span className="text-xs font-sans font-semibold text-[#16151f]">
              Confluence Gate ({confluence.passed_count}/{confluence.total_checks})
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

          <div className="space-y-1.5 mb-2">
            {(confluence.checks || []).map((c) => (
              <div
                key={c.key}
                className="flex items-center justify-between text-[11px] font-sans gap-2"
                title={c.detail}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      c.status === 'pass'
                        ? 'bg-[#0f9d74]'
                        : c.status === 'fail'
                        ? 'bg-[#e5484d]'
                        : 'bg-[#d97706]'
                    }`}
                  />
                  <span className="text-[#16151f] truncate">{c.label}</span>
                </div>
                <span className="text-[10px] font-mono text-[#6d6b80] shrink-0">
                  {c.status.toUpperCase()}
                </span>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between text-[10px] font-mono text-[#6d6b80] pt-1.5 border-t border-[rgba(22,21,40,0.06)]">
            <span>R:R {Number(confluence.rr_ratio || 0).toFixed(2)}:1</span>
            <span className="truncate max-w-[160px]" title={confluence.summary}>
              {confluence.blockers?.[0] || 'Multi-factor checks aligned'}
            </span>
          </div>
        </div>
      )}

      {/* 2c. Trained Chart Vision (YOLOv8s + EfficientNet-B0) */}
      {chartVision && chartVision.available && (
        <div className="glass-surface rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass p-3.5">
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-[rgba(22,21,40,0.06)]">
            <span className="text-xs font-sans font-semibold text-[#16151f]">
              Drishti-Net + Rekha-Scan
            </span>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-sky-50 text-[#0369a1]">
              {chartVision.dominant_signal} ({((chartVision.confidence || 0) * 100).toFixed(0)}%)
            </span>
          </div>
          {chartVision.yolo?.detections && chartVision.yolo.detections.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 mb-2">
              {chartVision.yolo.detections.slice(0, 6).map((d: any, i: number) => (
                <span
                  key={`${d.label}-${i}`}
                  className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-violet-50 text-[#7c4dff] border border-violet-200"
                >
                  {String(d.label || '').replace(/_/g, ' ')} {Math.round((d.confidence || 0) * 100)}%
                  {typeof d.price_mid === 'number' ? ` @ ${d.price_mid.toFixed(2)}` : ''}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-[11px] font-sans text-[#6d6b80] mb-2">
              {chartVision.summary || 'Scanning active bars for candlestick structures.'}
            </p>
          )}
          <div className="flex items-center justify-between text-[11px] font-mono text-[#6d6b80]">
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

      {/* 3. Live Learning Insights */}
      {insights && insights.length > 0 && (
        <div className="glass-surface rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass p-3.5">
          <div className="text-xs font-sans font-semibold text-[#16151f] pb-2 mb-2 border-b border-[rgba(22,21,40,0.06)]">
            Learning engine insights
          </div>
          <ul className="space-y-1.5 text-[11px] font-sans text-[#6d6b80]">
            {insights.slice(0, 4).map((ins, i) => (
              <li key={i}>• {ins}</li>
            ))}
          </ul>
        </div>
      )}

      {/* 4. LLM Budget */}
      {llmBudget && (
        <div className="glass-surface rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass p-3.5">
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-[rgba(22,21,40,0.06)]">
            <span className="text-xs font-sans font-semibold text-[#16151f]">
              Daily LLM budget
            </span>
            <span className="text-xs font-mono font-bold text-[#0369a1] tabular-nums">
              ${llmBudget.daily_remaining.toFixed(2)} remaining
            </span>
          </div>
          <div className="flex justify-between text-xs font-mono text-[#6d6b80] mb-1">
            <span>Spent ${llmBudget.daily_spent.toFixed(2)}</span>
            <span>Limit ${llmBudget.daily_limit.toFixed(2)}</span>
          </div>
          <div className="h-1.5 w-full bg-[#eceef6] rounded-full overflow-hidden">
            <div
              className="h-full rounded-full bg-[#0369a1]"
              style={{
                width: `${Math.min(100, (llmBudget.daily_spent / (llmBudget.daily_limit || 1)) * 100)}%`,
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
