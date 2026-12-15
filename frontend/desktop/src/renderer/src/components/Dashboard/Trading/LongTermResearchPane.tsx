import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Sparkles,
  RefreshCw,
  TrendingUp,
  AlertTriangle,
  ShieldCheck,
  Target,
  Search,
} from 'lucide-react';
import {
  useTradingStore,
  LongTermCandidate,
  LongTermThesis,
} from '../../../store/tradingStore';
import TradingAgentsCard from './TradingAgentsCard';

const STANCE_STYLE: Record<string, string> = {
  ACCUMULATE: 'bg-emerald-50 text-[#0f9d74] border-emerald-200',
  HOLD: 'bg-amber-50 text-[#b45309] border-amber-200',
  AVOID: 'bg-rose-50 text-[#e5484d] border-rose-200',
};

function fmtSignedPct(v: any): string {
  if (typeof v !== 'number' || Number.isNaN(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`;
}

export default function LongTermResearchPane() {
  const {
    market,
    selectedSymbol,
    dualBooks,
    screenerCandidates,
    longTermTheses,
    screenerLoading,
    researchingSymbol,
    setSymbol,
    setTimeframe,
    fetchBooks,
    fetchLongTermScreener,
    runLongTermScan,
    researchLongTermSymbol,
  } = useTradingStore();

  const [focusedSymbol, setFocusedSymbol] = useState<string>('');
  const [subView, setSubView] = useState<'AGENTS' | 'BOOKS_THESIS'>('AGENTS');
  const currency = market === 'IND' ? '₹' : '$';

  useEffect(() => {
    void fetchBooks();
    if (screenerCandidates.length === 0) {
      void fetchLongTermScreener(false);
    }
  }, [market]);

  const activeThesis: LongTermThesis | null = useMemo(() => {
    const pick = (focusedSymbol || selectedSymbol).toUpperCase();
    const fromTheses = longTermTheses.find((t) => t.symbol.toUpperCase() === pick);
    if (fromTheses && (fromTheses.bull_case || fromTheses.thesis?.llm_backed)) return fromTheses;
    const fromCandidates = screenerCandidates.find((c) => c.symbol.toUpperCase() === pick);
    if (fromCandidates) return fromCandidates;
    return longTermTheses[0] || screenerCandidates[0] || null;
  }, [focusedSymbol, selectedSymbol, screenerCandidates, longTermTheses]);

  const handleSelectStock = (sym: string) => {
    setFocusedSymbol(sym);
    setSymbol(sym);
    setTimeframe('1d');
  };

  const intradayBook = dualBooks?.intraday;
  const longTermBook = dualBooks?.long_term;
  const idxBias = dualBooks?.index_bias;

  return (
    <div className="flex-1 min-h-0 min-w-0 w-full h-full flex flex-col gap-2 select-none">
      {/* Section Sub-Tabs: Kubera Council vs Dual-Book & Thesis */}
      <div className="flex items-center gap-1 bg-slate-100/80 p-0.5 rounded-lg border border-[rgba(22,21,40,0.06)] shrink-0">
        <button
          type="button"
          onClick={() => setSubView('AGENTS')}
          className={`flex-1 py-1 rounded-md text-[10px] font-sans transition-all ${
            subView === 'AGENTS'
              ? 'bg-white text-[#16151f] font-semibold shadow-xs'
              : 'text-[#6d6b80] hover:text-[#16151f]'
          }`}
        >
          Kubera Council
        </button>
        <button
          type="button"
          onClick={() => setSubView('BOOKS_THESIS')}
          className={`flex-1 py-1 rounded-md text-[10px] font-sans transition-all ${
            subView === 'BOOKS_THESIS'
              ? 'bg-white text-[#16151f] font-semibold shadow-xs'
              : 'text-[#6d6b80] hover:text-[#16151f]'
          }`}
        >
          Dual-Book & Thesis
        </button>
      </div>

      {/* Sub-View 1: Kubera Council Multi-Analyst Research & Debate */}
      {subView === 'AGENTS' && <TradingAgentsCard />}

      {/* Sub-View 2: Dual-Book Portfolio, Growth Screener & Equity Thesis */}
      {subView === 'BOOKS_THESIS' && (
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scrollbar flex flex-col gap-2.5 pr-0.5">
          {/* 1. Dual-Book Capital Allocation Card */}
      <div className="glass-surface rounded-[16px] border border-[rgba(22,21,40,0.08)] p-3 flex flex-col gap-2">
        <div className="flex items-center justify-between border-b border-[rgba(22,21,40,0.06)] pb-1.5">
          <div className="flex items-center gap-1.5">
            <BookOpen size={13} className="text-[#0369a1]" />
            <span className="text-xs font-sans font-semibold text-[#16151f]">
              Dual-Book Portfolio
            </span>
          </div>
          {idxBias?.bias && (
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold border ${
                idxBias.bias === 'BULLISH'
                  ? 'bg-emerald-50 text-[#0f9d74] border-emerald-200'
                  : idxBias.bias === 'BEARISH'
                  ? 'bg-rose-50 text-[#e5484d] border-rose-200'
                  : 'bg-slate-50 text-[#6d6b80] border-slate-200'
              }`}
            >
              {idxBias.symbol || 'INDEX'} · {idxBias.bias}
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2 text-[11px] font-mono">
          <div className="p-2 rounded-xl bg-white/70 border border-[rgba(22,21,40,0.06)]">
            <div className="flex items-center justify-between text-[10px] font-sans text-[#6d6b80]">
              <span>Intraday (5m)</span>
              <span className="text-[#0369a1] font-mono font-semibold">
                {((intradayBook?.allocation_pct ?? 0.3) * 100).toFixed(0)}%
              </span>
            </div>
            <div className="text-xs font-bold text-[#16151f] mt-0.5">
              {currency}{(intradayBook?.budget ?? 0).toLocaleString()}
            </div>
            <div className="text-[10px] text-[#8a879c] mt-0.5">
              Pos {intradayBook?.open_positions ?? 0}/{intradayBook?.max_positions ?? 3} ·{' '}
              {(intradayBook?.realized_pnl ?? 0) >= 0 ? '+' : '-'}
              {currency}{Math.abs(intradayBook?.realized_pnl ?? 0).toFixed(0)}
            </div>
          </div>

          <div className="p-2 rounded-xl bg-white/70 border border-[rgba(22,21,40,0.06)]">
            <div className="flex items-center justify-between text-[10px] font-sans text-[#6d6b80]">
              <span>Growth (1d)</span>
              <span className="text-[#0f9d74] font-mono font-semibold">
                {((longTermBook?.allocation_pct ?? 0.7) * 100).toFixed(0)}%
              </span>
            </div>
            <div className="text-xs font-bold text-[#16151f] mt-0.5">
              {currency}{(longTermBook?.budget ?? 0).toLocaleString()}
            </div>
            <div className="text-[10px] text-[#8a879c] mt-0.5">
              Pos {longTermBook?.open_positions ?? 0}/{longTermBook?.max_positions ?? 5} ·{' '}
              {(longTermBook?.realized_pnl ?? 0) >= 0 ? '+' : '-'}
              {currency}{Math.abs(longTermBook?.realized_pnl ?? 0).toFixed(0)}
            </div>
          </div>
        </div>
      </div>

      {/* 2. Long-Term Market Screener & AI Thesis Trigger */}
      <div className="glass-surface rounded-[16px] border border-[rgba(22,21,40,0.08)] p-3 flex flex-col gap-2">
        <div className="flex items-center justify-between border-b border-[rgba(22,21,40,0.06)] pb-1.5">
          <div className="flex items-center gap-1.5">
            <Search size={13} className="text-[#7c4dff]" />
            <span className="text-xs font-sans font-semibold text-[#16151f]">
              {market} Growth Screener
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => void fetchLongTermScreener(true)}
              disabled={screenerLoading}
              className="p-1 rounded-md hover:bg-black/[0.04] text-[#6d6b80] disabled:opacity-50"
              title="Refresh screener"
            >
              <RefreshCw size={12} className={screenerLoading ? 'animate-spin' : ''} />
            </button>
            <button
              onClick={() => void runLongTermScan(4)}
              disabled={screenerLoading}
              className="flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-mono font-semibold bg-[#7c4dff]/10 text-[#7c4dff] border border-[#7c4dff]/25 hover:bg-[#7c4dff]/18 transition-colors disabled:opacity-50"
            >
              <Sparkles size={11} />
              <span>{screenerLoading ? 'Scanning…' : 'AI Scan Top 4'}</span>
            </button>
          </div>
        </div>

        {screenerCandidates.length === 0 ? (
          <div className="py-4 text-center text-[11px] font-sans text-[#8a879c]">
            {screenerLoading ? 'Scanning market fundamentals & daily trend…' : 'Click Refresh or AI Scan to rank top growth stocks.'}
          </div>
        ) : (
          <div className="flex flex-col gap-1.5 max-h-[220px] overflow-y-auto custom-scrollbar pr-0.5">
            {screenerCandidates.map((cand: LongTermCandidate) => {
              const f = cand.fundamentals || {};
              const price = Number(f.last_close || 0);
              const isLlmBacked = Boolean(cand.thesis?.llm_backed);
              const isResearching = researchingSymbol === cand.symbol.toUpperCase();
              const isSelected = (focusedSymbol || selectedSymbol).toUpperCase() === cand.symbol.toUpperCase();

              return (
                <div
                  key={cand.symbol}
                  onClick={() => handleSelectStock(cand.symbol)}
                  className={`p-2 rounded-xl border transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-sky-50/70 border-sky-300/80'
                      : 'bg-white/70 border-[rgba(22,21,40,0.06)] hover:bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-mono text-xs font-bold text-[#16151f]">
                        {cand.symbol}
                      </span>
                      <span className="text-[10px] font-mono text-[#6d6b80] truncate">
                        {f.sector || (f.above_200dma ? 'Above 200-DMA' : '')}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {price > 0 && (
                        <span className="font-mono text-[11px] font-semibold text-[#16151f]">
                          {currency}{price.toFixed(2)}
                        </span>
                      )}
                      {isLlmBacked ? (
                        <span
                          className={`px-1.5 py-0.5 rounded-full text-[9px] font-mono font-bold border ${
                            STANCE_STYLE[cand.stance] || STANCE_STYLE.HOLD
                          }`}
                        >
                          {cand.stance} · {Math.round(cand.conviction || 0)}%
                        </span>
                      ) : (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setFocusedSymbol(cand.symbol);
                            void researchLongTermSymbol(cand.symbol);
                          }}
                          disabled={isResearching}
                          className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-sky-50 text-[#0369a1] border border-sky-200 hover:bg-sky-100 disabled:opacity-50"
                        >
                          {isResearching ? 'Thinking…' : 'Research'}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[10px] font-mono text-[#6d6b80] mt-1">
                    <span>
                      Growth <strong className="text-[#16151f]">{Number(cand.growth_score || 0).toFixed(0)}</strong>{' '}
                      (Tech {Number(cand.tech_score || 0).toFixed(0)} · Fund {Number(cand.fundamental_score || 0).toFixed(0)})
                    </span>
                    <span>
                      Rev {fmtSignedPct(f.revenueGrowthPct)} · ROE {fmtSignedPct(f.roePct)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 3. Deep LLM Equity Investment Thesis */}
      {activeThesis && (activeThesis.bull_case || activeThesis.bear_case || activeThesis.ideal_buy_zone) && (
        <div className="glass-surface rounded-[16px] border border-[rgba(22,21,40,0.08)] p-3 flex flex-col gap-2">
          <div className="flex items-center justify-between border-b border-[rgba(22,21,40,0.06)] pb-1.5">
            <div className="flex items-center gap-1.5">
              <TrendingUp size={13} className="text-[#0f9d74]" />
              <span className="text-xs font-sans font-semibold text-[#16151f]">
                Thesis · {activeThesis.symbol}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border ${
                  STANCE_STYLE[activeThesis.stance] || STANCE_STYLE.HOLD
                }`}
              >
                {activeThesis.stance} · {Math.round(activeThesis.conviction || 0)}%
              </span>
              <button
                onClick={() => void researchLongTermSymbol(activeThesis.symbol)}
                disabled={researchingSymbol === activeThesis.symbol}
                className="p-1 rounded-md hover:bg-black/[0.04] text-[#6d6b80]"
                title="Re-run deep AI thesis"
              >
                <RefreshCw
                  size={11}
                  className={researchingSymbol === activeThesis.symbol ? 'animate-spin' : ''}
                />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 text-[10px] font-mono">
            <div className="p-2 rounded-lg bg-emerald-50/60 border border-emerald-200/70">
              <div className="text-[#0f9d74] font-sans font-semibold flex items-center gap-1">
                <Target size={10} /> Ideal Buy Zone
              </div>
              <div className="text-[#16151f] font-semibold mt-0.5 truncate" title={activeThesis.ideal_buy_zone}>
                {activeThesis.ideal_buy_zone || '—'}
              </div>
            </div>
            <div className="p-2 rounded-lg bg-rose-50/60 border border-rose-200/70">
              <div className="text-[#e5484d] font-sans font-semibold flex items-center gap-1">
                <AlertTriangle size={10} /> Invalidation
              </div>
              <div className="text-[#16151f] font-semibold mt-0.5">
                {currency}{Number(activeThesis.invalidation_price || 0).toFixed(2)} ({activeThesis.horizon_months}m)
              </div>
            </div>
          </div>

          {activeThesis.bull_case && (
            <div className="text-[10px] font-sans text-[#4a485e] bg-white/70 p-2 rounded-lg border border-[rgba(22,21,40,0.06)]">
              <span className="font-semibold text-[#0f9d74]">Bull: </span>
              {activeThesis.bull_case}
            </div>
          )}
          {activeThesis.bear_case && (
            <div className="text-[10px] font-sans text-[#4a485e] bg-white/70 p-2 rounded-lg border border-[rgba(22,21,40,0.06)]">
              <span className="font-semibold text-[#e5484d]">Bear: </span>
              {activeThesis.bear_case}
            </div>
          )}

          {Array.isArray(activeThesis.thesis?.catalysts) && activeThesis.thesis!.catalysts!.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {activeThesis.thesis!.catalysts!.slice(0, 3).map((c, idx) => (
                <span
                  key={idx}
                  className="px-1.5 py-0.5 rounded-full text-[9px] font-sans bg-sky-50 text-[#0369a1] border border-sky-200/70"
                >
                  {c}
                </span>
              ))}
            </div>
          )}

          <div className="flex items-center justify-between text-[10px] font-mono text-[#8a879c]">
            <span className="flex items-center gap-1">
              <ShieldCheck size={10} className="text-[#0369a1]" />
              {activeThesis.thesis?.llm_backed ? 'Big-LLM Equity Thesis' : 'Quant + Technical Baseline'}
            </span>
            <span>Horizon {activeThesis.horizon_months} mo</span>
          </div>
        </div>
      )}
        </div>
      )}
    </div>
  );
}
