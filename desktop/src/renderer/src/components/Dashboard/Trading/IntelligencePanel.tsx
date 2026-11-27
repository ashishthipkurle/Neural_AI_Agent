import React, { useEffect, useState, useCallback } from 'react';
import { Crosshair, Brain, Shield, Sparkles } from 'lucide-react';
import EmptyState from './EmptyState';

interface LLMBudget {
  daily_limit: number;
  daily_spent: number;
  daily_remaining: number;
}

const API = 'http://localhost:8000';

const SOURCE_LABELS: Record<string, string> = {
  technical: 'Technical signal',
  ta_conviction: 'TradingAgents AI',
  ml_model: 'ML predictor',
  historical: 'Historical win rate',
};

const SOURCE_COLORS: Record<string, string> = {
  technical: '#0f9d74',
  ta_conviction: '#0369a1',
  ml_model: '#7c4dff',
  historical: '#d97706',
};

export default function IntelligencePanel() {
  const [insights, setInsights] = useState<string[]>([]);
  const [budget, setBudget] = useState<LLMBudget | null>(null);
  const [debateSummary, setDebateSummary] = useState<{
    conviction: number;
    direction: string;
    debate_summary: string;
    risk_assessment: string;
    cached_at: string | null;
  } | null>(null);
  const [loading, setLoading] = useState(false);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const [insightsRes, budgetRes] = await Promise.all([
        fetch(`${API}/api/trading/insights`).catch(() => null),
        fetch(`${API}/api/trading/llm-budget`).catch(() => null),
      ]);

      if (insightsRes?.ok) {
        const json = await insightsRes.json();
        setInsights(json.insights || []);
      }
      if (budgetRes?.ok) {
        const json = await budgetRes.json();
        setBudget(json.budget || null);
      }

      // Fetch debate summary for SPY
      try {
        const debateRes = await fetch(`${API}/api/trading/debate-summary/SPY`);
        if (debateRes?.ok) {
          const json = await debateRes.json();
          setDebateSummary(json);
        }
      } catch {
        /* optional */
      }
    } catch (e) {
      console.error('Intelligence panel fetch error:', e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
    const interval = setInterval(fetchData, 60000);
    return () => clearInterval(interval);
  }, [fetchData]);

  return (
    <div className="flex flex-col gap-3 select-none">
      {/* 1. Confidence Sources */}
      <div className="glass-surface rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass p-3.5">
        <div className="flex items-center gap-2 pb-2.5 mb-2 border-b border-[rgba(22,21,40,0.06)]">
          <Brain size={14} className="text-[#0369a1]" />
          <span className="text-xs font-sans font-semibold text-[#16151f]">
            Confidence sources
          </span>
        </div>

        <div className="space-y-2.5">
          {Object.entries(SOURCE_LABELS).map(([key, label]) => {
            const weights: Record<string, number> = {
              technical: 0.35,
              ta_conviction: 0.3,
              ml_model: 0.2,
              historical: 0.15,
            };
            const scores: Record<string, number> = {
              technical: 0.72,
              ta_conviction: 0.65,
              ml_model: 0.8,
              historical: 0.6,
            };
            const w = weights[key] || 0.25;
            const score = scores[key] || 0.7;
            const color = SOURCE_COLORS[key] || '#0369a1';

            return (
              <div key={key}>
                <div className="flex justify-between text-xs font-mono mb-1">
                  <span className="font-sans text-[#6d6b80]">{label}</span>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-[#8a879c]">(weight {(w * 100).toFixed(0)}%)</span>
                    <span className="font-semibold text-[#16151f] tabular-nums">
                      {(score * 100).toFixed(0)}%
                    </span>
                  </div>
                </div>
                <div className="h-1.5 w-full bg-[#eceef6] rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-700"
                    style={{ width: `${score * 100}%`, backgroundColor: color }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 2. Debate Summary */}
      {debateSummary && (
        <div className="glass-surface rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass p-3.5">
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-[rgba(22,21,40,0.06)]">
            <div className="flex items-center gap-2">
              <Sparkles size={14} className="text-[#7c4dff]" />
              <span className="text-xs font-sans font-semibold text-[#16151f]">
                AI debate consensus
              </span>
            </div>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold ${
                debateSummary.direction === 'BULLISH'
                  ? 'bg-emerald-50 text-[#0f9d74]'
                  : 'bg-rose-50 text-[#e5484d]'
              }`}
            >
              {debateSummary.direction} ({(debateSummary.conviction * 100).toFixed(0)}%)
            </span>
          </div>
          <p className="text-xs font-sans text-[#16151f] leading-relaxed mb-2">
            {debateSummary.debate_summary}
          </p>
          <div className="text-[11px] font-sans text-[#6d6b80] bg-white/70 p-2 rounded-[12px] border border-[rgba(22,21,40,0.06)]">
            <strong>Risk:</strong> {debateSummary.risk_assessment}
          </div>
        </div>
      )}

      {/* 3. LLM Budget */}
      {budget && (
        <div className="glass-surface rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass p-3.5">
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-[rgba(22,21,40,0.06)]">
            <span className="text-xs font-sans font-semibold text-[#16151f]">
              Daily LLM budget
            </span>
            <span className="text-xs font-mono font-bold text-[#0369a1] tabular-nums">
              ${budget.daily_remaining.toFixed(2)} remaining
            </span>
          </div>
          <div className="flex justify-between text-xs font-mono text-[#6d6b80] mb-1">
            <span>Spent ${budget.daily_spent.toFixed(2)}</span>
            <span>Limit ${budget.daily_limit.toFixed(2)}</span>
          </div>
          <div className="h-1.5 w-full bg-[#eceef6] rounded-full overflow-hidden">
            <div
              className="h-full rounded-full bg-[#0369a1]"
              style={{
                width: `${Math.min(100, (budget.daily_spent / (budget.daily_limit || 1)) * 100)}%`,
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
