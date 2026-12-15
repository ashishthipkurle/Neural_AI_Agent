import React, { useState } from 'react';
import { Sparkles, BookOpen } from 'lucide-react';
import TradingChat from './TradingChat';
import LongTermResearchPane from './LongTermResearchPane';
import { useTradingStore } from '../../../store/tradingStore';

export default function CopilotResearchCard() {
  const [view, setView] = useState<'COPILOT' | 'RESEARCH'>('COPILOT');
  const selectedSymbol = useTradingStore((s) => s.selectedSymbol);
  const selectedTimeframe = useTradingStore((s) => s.selectedTimeframe);
  const runningAgents = useTradingStore((s) => s.runningAgents);
  const chatLoading = useTradingStore((s) => s.chatLoading);
  const isAgentsRunning = Boolean(
    runningAgents[(selectedSymbol || '').trim().toUpperCase()] ||
      Object.keys(runningAgents).length > 0
  );

  return (
    <div className="flex-1 min-h-0 min-w-0 w-full h-full flex flex-col glass-surface border border-[rgba(22,21,40,0.08)] rounded-[18px] shadow-glass overflow-hidden">
      {/* Segmented Header: Copilot | Research */}
      <div className="px-2.5 py-1.5 border-b border-[rgba(22,21,40,0.06)] flex items-center justify-between gap-1.5 bg-white/45 shrink-0 min-w-0">
        <div className="flex items-center gap-0.5 bg-slate-100/85 p-0.5 rounded-[10px] border border-[rgba(22,21,40,0.06)] min-w-0">
          <button
            type="button"
            onClick={() => setView('COPILOT')}
            className={`flex items-center gap-1 px-2 py-1 rounded-[8px] text-[10.5px] font-sans transition-all whitespace-nowrap ${
              view === 'COPILOT'
                ? 'bg-white text-[#16151f] font-semibold shadow-xs'
                : 'text-[#6d6b80] hover:text-[#16151f]'
            }`}
          >
            <Sparkles size={11} className="text-[#0369a1] shrink-0" />
            <span>Kubera Copilot</span>
            {chatLoading && (
              <span
                className="w-1.5 h-1.5 rounded-full bg-sky-500 animate-pulse shrink-0"
                title="Copilot generating reply"
              />
            )}
          </button>
          <button
            type="button"
            onClick={() => setView('RESEARCH')}
            className={`flex items-center gap-1 px-2 py-1 rounded-[8px] text-[10.5px] font-sans transition-all whitespace-nowrap ${
              view === 'RESEARCH'
                ? 'bg-white text-[#16151f] font-semibold shadow-xs'
                : 'text-[#6d6b80] hover:text-[#16151f]'
            }`}
          >
            <BookOpen size={11} className="text-[#7c4dff] shrink-0" />
            <span>Research · Agents</span>
            {isAgentsRunning && (
              <span
                className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0"
                title="Kubera Council running in background"
              />
            )}
          </button>
        </div>

        <span className="text-[9.5px] font-mono text-[#6d6b80] truncate max-w-[92px] text-right">
          {selectedSymbol} · {selectedTimeframe}
        </span>
      </div>

      {/* Active Body */}
      {view === 'COPILOT' ? (
        <TradingChat embedded />
      ) : (
        <div className="flex-1 min-h-0 min-w-0 w-full flex flex-col p-2.5 overflow-hidden">
          <LongTermResearchPane />
        </div>
      )}
    </div>
  );
}
