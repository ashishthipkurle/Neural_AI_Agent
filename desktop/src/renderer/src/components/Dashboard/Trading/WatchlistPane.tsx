import React from 'react';
import { useTradingStore } from '../../../store/tradingStore';
import { ArrowUpRight, ArrowDownRight } from 'lucide-react';

interface WatchlistRowProps {
  symbol: string;
  isSelected: boolean;
  onSelect: () => void;
  market: string;
}

function MiniSparkline({ isUp }: { isUp: boolean }) {
  // 64px width, 20px height
  const points = isUp
    ? '2,16 14,14 26,17 38,11 50,13 62,4'
    : '2,4 14,8 26,6 38,13 50,11 62,18';
  return (
    <svg width={64} height={20} className="overflow-visible shrink-0">
      <polyline
        fill="none"
        stroke={isUp ? '#0f9d74' : '#e5484d'}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points}
      />
    </svg>
  );
}

export default function WatchlistPane() {
  const { symbols, selectedSymbol, setSymbol, market } = useTradingStore();

  if (!symbols || symbols.length === 0) {
    return (
      <div className="p-4 text-center text-xs font-mono text-[#6d6b80] glass-surface rounded-[16px]">
        No symbols currently monitored
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 select-none">
      {symbols.map((sym: string, index: number) => {
        const isSelected = selectedSymbol === sym;
        // Deterministic simulated variance for watchlist rows based on symbol
        const hash = sym.split('').reduce((acc: number, char: string) => acc + char.charCodeAt(0), 0);
        const isUp = hash % 2 === 0;
        const fakePrice = (100 + (hash % 150) + (index * 7.5)).toFixed(2);
        const fakePct = ((hash % 35) / 10 + 0.2).toFixed(2);
        const sourceLabel = market === 'IND' ? 'NSE' : 'NASDAQ';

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
            {/* Symbol & Source */}
            <div className="flex flex-col">
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-xs font-bold text-[#16151f]">
                  {sym}
                </span>
                {isSelected && (
                  <span className="w-1.5 h-1.5 rounded-full bg-[#0ea5e9] animate-pulse" />
                )}
              </div>
              <span className="text-[10px] font-sans text-[#8a879c]">
                {sourceLabel}
              </span>
            </div>

            {/* 64px Sparkline */}
            <MiniSparkline isUp={isUp} />

            {/* Price & Change */}
            <div className="flex flex-col items-end font-mono">
              <span className="text-xs font-semibold text-[#16151f] tabular-nums">
                ${fakePrice}
              </span>
              <div
                className={`flex items-center text-[10px] font-medium tabular-nums ${
                  isUp ? 'text-[#0f9d74]' : 'text-[#e5484d]'
                }`}
              >
                {isUp ? '+' : '-'}{fakePct}%
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
}
