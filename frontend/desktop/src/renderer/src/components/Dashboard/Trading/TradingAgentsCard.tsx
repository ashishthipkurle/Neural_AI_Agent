import React, { useEffect, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Sparkles, Square, ShieldAlert, TrendingUp, TrendingDown, Minus } from 'lucide-react';
import { useTradingStore } from '../../../store/tradingStore';
import TradingModelPicker from './TradingModelPicker';

function normalizeAgentMarkdown(raw: string): string {
  if (!raw) return '';
  let text = raw.replace(/\r\n/g, '\n').trim();
  // Break inline fused headings/labels like "### Recommendation: Hold **Rationale:**"
  text = text.replace(/([^\n])\s+(#{1,4}\s+)/g, '$1\n\n$2');
  text = text.replace(
    /([^\n])\s+(\*\*(?:Rationale|Strategic Actions?|Key Risks?|Conclusion|Recommendation|Bull Case|Bear Case|Summary|Outlook|Catalysts?|Valuation|Technicals?)\s*:?\*\*)/gi,
    '$1\n\n$2'
  );
  // Ensure list markers after a colon start cleanly on a new line
  text = text.replace(/:\s+-\s+\*\*/g, ':\n\n- **');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text;
}

interface MetricPill {
  label: string;
  value: string;
}

function extractSnapshotMetrics(raw: string): { metrics: MetricPill[]; body: string } {
  if (!raw) return { metrics: [], body: '' };
  const lines = raw.split('\n');
  const metrics: MetricPill[] = [];
  const keptLines: string[] = [];

  for (const line of lines) {
    const m = line.match(/^\s*[-*]\s+\*\*([^*:]{2,26})\*\*\s*:\s*(.+)$/);
    if (m && metrics.length < 6) {
      const label = m[1].replace(/\s+Price$/i, '').trim();
      const val = m[2].trim();
      if (val.length <= 28) {
        metrics.push({ label, value: val });
        continue;
      }
    }
    keptLines.push(line);
  }

  return {
    metrics: metrics.length >= 2 ? metrics : [],
    body: (metrics.length >= 2 ? keptLines.join('\n') : raw).trim(),
  };
}

const markdownComponents = {
  h1: ({ children }: any) => (
    <h1 className="text-[13px] font-semibold text-[#16151f] mt-2.5 mb-1 pb-1 border-b border-slate-100 first:mt-0">
      {children}
    </h1>
  ),
  h2: ({ children }: any) => (
    <h2 className="text-[12.5px] font-semibold text-[#16151f] mt-2.5 mb-1 pb-0.5 border-b border-slate-100 first:mt-0">
      {children}
    </h2>
  ),
  h3: ({ children }: any) => (
    <h3 className="text-[12px] font-semibold text-[#0369a1] mt-2 mb-1 first:mt-0">
      {children}
    </h3>
  ),
  h4: ({ children }: any) => (
    <h4 className="text-[11.5px] font-semibold text-[#16151f] mt-2 mb-0.5 first:mt-0">
      {children}
    </h4>
  ),
  p: ({ children }: any) => (
    <p className="mb-2 last:mb-0 text-[12px] leading-[1.6] text-[#262535]">{children}</p>
  ),
  strong: ({ children }: any) => (
    <strong className="font-semibold text-[#16151f]">{children}</strong>
  ),
  ul: ({ children }: any) => (
    <ul className="list-disc pl-4 mb-2 space-y-1 text-[12px] leading-[1.55] text-[#262535]">{children}</ul>
  ),
  ol: ({ children }: any) => (
    <ol className="list-decimal pl-4 mb-2 space-y-1 text-[12px] leading-[1.55] text-[#262535]">{children}</ol>
  ),
  li: ({ children }: any) => <li className="pl-0.5">{children}</li>,
  blockquote: ({ children }: any) => (
    <blockquote className="my-2 pl-2.5 border-l-2 border-[#0369a1]/40 text-[#4a485e] italic">
      {children}
    </blockquote>
  ),
  code: ({ children }: any) => (
    <code className="px-1 py-0.5 rounded bg-slate-100 text-[#0369a1] font-mono text-[11px]">
      {children}
    </code>
  ),
  table: ({ children }: any) => (
    <div className="my-2 overflow-x-auto rounded-lg border border-slate-200">
      <table className="w-full text-left text-[11px] font-mono border-collapse">{children}</table>
    </div>
  ),
  th: ({ children }: any) => (
    <th className="px-2 py-1 bg-slate-50 font-semibold text-[#16151f] border-b border-slate-200">{children}</th>
  ),
  td: ({ children }: any) => (
    <td className="px-2 py-1 border-b border-slate-100 text-[#262535]">{children}</td>
  ),
};

const AGENT_TABS = [
  { key: 'debate', label: 'Debate', title: 'Bull vs Bear Executive Verdict Summary' },
  { key: 'technical', label: 'Market', title: 'Technical & Price Action Analyst Report' },
  { key: 'news', label: 'News', title: 'Macro & News Analyst Report' },
  { key: 'sentiment', label: 'Social', title: 'Social Sentiment Analyst Report' },
  { key: 'fundamentals', label: 'Fund', title: 'Fundamentals Analyst Report' },
] as const;

export default function TradingAgentsCard() {
  const {
    selectedSymbol,
    symbolIntelligence,
    fetchSymbolIntelligence,
    availableModels,
    agentsModel,
    setAgentsModel,
    runningAgents,
    agentRunStatus,
    runTradingAgents,
    cancelTradingAgents,
  } = useTradingStore();

  const selectedModelMeta = useMemo(
    () => availableModels.find((m) => m.id === agentsModel),
    [availableModels, agentsModel]
  );
  const selectedLacksTools = Boolean(
    agentsModel !== 'auto' && selectedModelMeta && selectedModelMeta.tools === false
  );

  const symKey = (selectedSymbol || '').trim().toUpperCase();
  const runningEntry = symKey ? runningAgents[symKey] : undefined;
  const analyzing = Boolean(runningEntry);
  const analyzeStatusMsg = symKey ? agentRunStatus[symKey] || null : null;

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [activeTab, setActiveTab] = useState<string>('debate');

  useEffect(() => {
    if (!symbolIntelligence && selectedSymbol) {
      void fetchSymbolIntelligence(selectedSymbol);
    }
  }, [selectedSymbol, symbolIntelligence, fetchSymbolIntelligence]);

  useEffect(() => {
    if (!runningEntry) return;
    setNowMs(Date.now());
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [runningEntry]);

  const analyzeSeconds = runningEntry
    ? Math.max(0, Math.floor((nowMs - runningEntry.startedAt) / 1000))
    : 0;

  const handleRunAiAnalysis = () => {
    if (!symKey) return;
    if (analyzing) {
      cancelTradingAgents(symKey);
    } else {
      void runTradingAgents(symKey, agentsModel);
    }
  };

  const matchedIntelligence =
    symbolIntelligence && symbolIntelligence.symbol?.toUpperCase() === symKey
      ? symbolIntelligence
      : null;
  const debate = matchedIntelligence?.debate;
  const taAvailable = Boolean(matchedIntelligence?.ta_available);
  const analystReports = (debate?.analyst_reports || {}) as Record<string, any>;

  const tabMeta = useMemo(() => {
    return AGENT_TABS.map((t) => {
      const text =
        t.key === 'debate'
          ? String(debate?.debate_summary || '').trim()
          : typeof analystReports[t.key] === 'string'
          ? analystReports[t.key].trim()
          : '';
      return { ...t, hasContent: text.length > 0 };
    });
  }, [debate?.debate_summary, analystReports]);

  const currentTab = AGENT_TABS.some((t) => t.key === activeTab) ? activeTab : 'debate';
  const rawContent =
    currentTab === 'debate'
      ? String(debate?.debate_summary || '')
      : String(analystReports[currentTab] || '');

  const parsedReport = useMemo(() => {
    const cleaned = normalizeAgentMarkdown(rawContent);
    if (currentTab === 'technical' || currentTab === 'fundamentals') {
      const extracted = extractSnapshotMetrics(cleaned);
      return { metrics: extracted.metrics, markdown: extracted.body };
    }
    return { metrics: [], markdown: cleaned };
  }, [rawContent, currentTab]);

  const isBull = debate?.direction === 'BULLISH' || debate?.direction === 'BUY';
  const isBear = debate?.direction === 'BEARISH' || debate?.direction === 'SELL';

  return (
    <div className="flex-1 min-h-0 min-w-0 w-full flex flex-col glass-surface rounded-[16px] border border-[rgba(22,21,40,0.08)] shadow-glass p-2.5">
      {/* Header Row 1: Symbol + Council Status + Run Council */}
      <div className="flex items-center justify-between gap-2 pb-1.5 shrink-0 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <Sparkles size={13} className="text-[#7c4dff] shrink-0" />
          <span className="text-xs font-sans font-semibold text-[#16151f] truncate">
            Kubera Council · {selectedSymbol}
          </span>
          <span
            className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold shrink-0 ${
              taAvailable ? 'bg-emerald-50 text-[#0f9d74]' : 'bg-slate-100 text-[#6d6b80]'
            }`}
          >
            {taAvailable ? 'AI' : 'Quant'}
          </span>
        </div>

        <button
          onClick={handleRunAiAnalysis}
          className={`flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-mono font-semibold border transition-colors shrink-0 ${
            analyzing
              ? 'bg-rose-50 text-[#e5484d] border-rose-200 hover:bg-rose-100'
              : 'bg-sky-50 text-[#0369a1] border-sky-200 hover:bg-sky-100'
          }`}
          title={analyzing ? 'Click to cancel Kubera Council run' : 'Run Kubera Council (Market, News, Social, Fund + Bull/Bear Debate)'}
        >
          {analyzing && <Square size={8} className="fill-current" />}
          {analyzing ? `Stop (${analyzeSeconds}s)` : 'Run Council'}
        </button>
      </div>

      {/* Header Row 2: Full-Width Model Selector Bar (aligns flush with card edges) */}
      <div className="flex items-center gap-2 pb-2 mb-2 border-b border-[rgba(22,21,40,0.06)] shrink-0 min-w-0">
        <span className="text-[10px] font-sans font-medium text-[#6d6b80] shrink-0">Model</span>
        <TradingModelPicker
          value={agentsModel}
          onChange={setAgentsModel}
          placement="down"
          variant="bar"
          disabled={analyzing}
          requireTools
        />
      </div>

      {selectedLacksTools && !analyzeStatusMsg && (
        <div className="mb-2 px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-[10.5px] font-sans text-amber-800 shrink-0">
          {selectedModelMeta?.name || agentsModel} may not support reliable tool calls — pick Gemini or Groq from Fast Recommended for Kubera Council.
        </div>
      )}

      {analyzeStatusMsg && (
        <div className="mb-2 px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-[10.5px] font-sans text-amber-800 shrink-0">
          {analyzeStatusMsg}
        </div>
      )}

      {debate ? (
        <div className="flex-1 min-h-0 flex flex-col gap-2">
          {/* 1-Glance Verdict Strip */}
          <div
            className={`flex items-center justify-between px-2.5 py-1.5 rounded-xl border shrink-0 ${
              isBull
                ? 'bg-emerald-50/75 border-emerald-200/80'
                : isBear
                ? 'bg-rose-50/75 border-rose-200/80'
                : 'bg-slate-50/90 border-slate-200/80'
            }`}
          >
            <div className="flex items-center gap-1.5">
              {isBull ? (
                <TrendingUp size={13} className="text-[#0f9d74]" />
              ) : isBear ? (
                <TrendingDown size={13} className="text-[#e5484d]" />
              ) : (
                <Minus size={13} className="text-[#6d6b80]" />
              )}
              <span
                className={`text-[11px] font-mono font-bold ${
                  isBull ? 'text-[#0f9d74]' : isBear ? 'text-[#e5484d]' : 'text-[#39374a]'
                }`}
              >
                {debate.direction}
              </span>
              <span className="text-[11px] font-mono text-[#6d6b80]">
                {(debate.conviction * 100).toFixed(0)}% conviction
              </span>
            </div>
            {debate.rating && (
              <span className="px-2 py-0.5 rounded-full text-[9.5px] font-mono font-semibold bg-white text-[#7c4dff] border border-violet-200/80 uppercase">
                {debate.rating}
              </span>
            )}
          </div>

          {/* Unified Single-Row Section Viewer Tabs */}
          <div className="flex items-center gap-1 bg-slate-100/75 p-0.5 rounded-lg border border-[rgba(22,21,40,0.05)] shrink-0">
            {tabMeta.map((tab) => {
              const active = currentTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveTab(tab.key)}
                  title={tab.hasContent ? tab.title : `${tab.title} — run Kubera Council to populate`}
                  className={`flex-1 flex items-center justify-center gap-1 py-1 px-1 rounded-md text-[10.5px] font-sans transition-all ${
                    active
                      ? 'bg-white text-[#0369a1] font-semibold shadow-xs'
                      : tab.hasContent
                      ? 'text-[#6d6b80] hover:text-[#16151f]'
                      : 'text-[#a3a0b3] hover:text-[#6d6b80]'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      tab.hasContent ? 'bg-emerald-500' : 'bg-slate-300'
                    }`}
                  />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Unified Readable Markdown Scroll Area */}
          <div className="flex-1 min-h-[140px] overflow-y-auto overscroll-contain custom-scrollbar rounded-xl bg-white/85 border border-[rgba(22,21,40,0.06)] p-3 flex flex-col gap-2.5 select-text">
            {parsedReport.metrics.length > 0 && (
              <div className="grid grid-cols-2 gap-1.5 pb-2 border-b border-slate-100">
                {parsedReport.metrics.map((m) => (
                  <div
                    key={m.label}
                    className="px-2 py-1 rounded-lg bg-slate-50/90 border border-slate-200/60 flex items-center justify-between gap-1.5"
                  >
                    <span className="text-[10px] font-sans text-[#6d6b80] truncate">{m.label}</span>
                    <span className="text-[10.5px] font-mono font-semibold text-[#16151f] tabular-nums shrink-0">
                      {m.value}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {parsedReport.markdown ? (
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                {parsedReport.markdown}
              </ReactMarkdown>
            ) : (
              <div className="my-auto text-center px-3 py-4 space-y-1.5">
                <p className="text-xs font-sans font-medium text-[#4a485e]">
                  No {tabMeta.find((t) => t.key === currentTab)?.label} analyst report yet
                </p>
                <p className="text-[11px] font-sans leading-relaxed text-[#8a879c]">
                  This tab fills when the full multi-agent Kubera Council LLM completes within 180s. Pick a fast model like <strong className="text-[#4a485e]">Groq</strong> or <strong className="text-[#4a485e]">Gemini</strong> from the model selector above and click <strong className="text-[#0369a1]">Run Council</strong>.
                </p>
              </div>
            )}
          </div>

          {/* Risk Callout (only shown when non-empty) */}
          {Boolean(debate.risk_assessment && debate.risk_assessment.trim()) && (
            <div className="flex items-start gap-2 text-[11px] leading-snug font-sans text-[#4a485e] bg-amber-50/75 px-2.5 py-2 rounded-xl border border-amber-200/70 shrink-0">
              <ShieldAlert size={13} className="text-[#b45309] shrink-0 mt-0.5" />
              <div className="min-w-0">
                <strong className="text-[#92400e]">Risk Judge: </strong>
                {debate.risk_assessment}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="flex-1 flex flex-col items-center justify-center text-center px-4 text-xs font-sans text-[#6d6b80]">
          <Sparkles size={20} className="text-[#7c4dff]/60 mb-2" />
          <p className="max-w-[240px] leading-relaxed">
            Click <strong className="text-[#0369a1]">Run Council</strong> to convene Kubera&apos;s multi-analyst research across Market, News, Social &amp; Fundamentals for {selectedSymbol}.
          </p>
        </div>
      )}
    </div>
  );
}
