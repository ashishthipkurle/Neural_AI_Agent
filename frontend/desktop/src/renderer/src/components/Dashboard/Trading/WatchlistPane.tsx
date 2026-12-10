import React, { useEffect } from 'react';
import { RefreshCw } from 'lucide-react';
import { useTradingStore, WatchlistQuote } from '../../../store/tradingStore';

function LiveSparkline({ points, isUp }: { points: number[]; isUp: boolean }) {
  if (!points || points.length < 2) {
    return (
      <div className="w-[64px] h-[20px] flex items-center justify-center text-[9px] font-mono text-[#8a879c]">
        —
      </div>
    );
  }
  const width = 64;
  const height = 20;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const range = max - min || 1;
  const poly = points
    .map((v, i) => {
      const x = 2 + (i / (points.length - 1)) * (width - 4);
      const y = height - 3 - ((v - min) / range) * (height - 6);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg width={width} height={height} className="overflow-visible shrink-0">
      <polyline
        fill="none"
        stroke={isUp ? '#0f9d74' : '#e5484d'}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={poly}
      />
    </svg>
  );
}

export default function WatchlistPane() {
  const {
    symbols,
    watchlistQuotes,
    selectedSymbol,
    setSymbol,
    fetchWatchlist,
    market,
  } = useTradingStore();

  useEffect(() => {
    if (watchlistQuotes.length === 0) {
      void fetchWatchlist();
    }
    const timer = setInterval(() => void fetchWatchlist(), 15000);
    return () => clearInterval(timer);
  }, [fetchWatchlist, watchlistQuotes.length]);

  const quoteMap = React.useMemo(() => {
    const map = new Map<string, WatchlistQuote>();
    watchlistQuotes.forEach((q) => map.set(q.symbol, q));
    return map;
  }, [watchlistQuotes]);

  if (!symbols || symbols.length === 0) {
    return (
      <div className="p-4 text-center text-xs font-mono text-[#6d6b80] glass-surface rounded-[16px]">
        No symbols currently monitored
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 select-none">
      <div className="flex items-center justify-between px-1">
        <span className="text-[10px] font-mono uppercase tracking-wider text-[#8a879c]">
          Live market feed ({market})
        </span>
        <button
          onClick={() => void fetchWatchlist()}
          className="p-1 rounded-md hover:bg-black/[0.04] text-[#6d6b80]"
          title="Refresh live watchlist quotes"
        >
          <RefreshCw size={11} />
        </button>
      </div>

      {symbols.map((sym: string) => {
        const isSelected = selectedSymbol === sym;
        const quote = quoteMap.get(sym);
        const price = quote?.price ?? 0;
        const changePct = quote?.change_pct ?? 0;
        const isUp = changePct >= 0;
        const sourceLabel = quote?.exchange || (market === 'IND' ? 'NSE' : 'NASDAQ');
        const currency = quote?.currency || (market === 'IND' ? '₹' : '$');

        return (
          <button
            key={sym}
            onClick={() => setSymbol(sym)}
            className={`w-full p-2.5 rounded-[14px] border transition-all text-left flex items-center justify-between ${
              isSelected
                ? 'bg-sky-50/90 border-sky-300 shadow-xs'
                : 'glass-surface hover:bg-white/90 border-[rgba(22,21,40,0.08)]'
            }`}
          >
            <div className="flex flex-col">
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-xs font-bold text-[#16151f]">{sym}</span>
                {isSelected && (
                  <span className="w-1.5 h-1.5 rounded-full bg-[#0ea5e9] animate-pulse" />
                )}
              </div>
              <span className="text-[10px] font-sans text-[#8a879c]">{sourceLabel}</span>
            </div>

            <LiveSparkline points={quote?.sparkline || []} isUp={isUp} />

            <div className="flex flex-col items-end font-mono">
              <span className="text-xs font-semibold text-[#16151f] tabular-nums">
                {price > 0 ? `${currency}${price.toFixed(2)}` : '—'}
              </span>
              <div
                className={`text-[10px] font-medium tabular-nums ${
                  price > 0 ? (isUp ? 'text-[#0f9d74]' : 'text-[#e5484d]') : 'text-[#8a879c]'
                }`}
              >
                {price > 0 ? `${isUp ? '+' : ''}${changePct.toFixed(2)}%` : 'Loading'}
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
}
