import React, { useState } from 'react';
import { useTradingStore, Position, Signal } from '../../../store/tradingStore';
import { Layers, TrendingUp, TrendingDown, X } from 'lucide-react';
import EmptyState from './EmptyState';

export default function PositionsPane() {
  const { portfolio, activeSignals, market, closePosition } = useTradingStore();
  const [closingSym, setClosingSym] = useState<string | null>(null);
  const currency = market === 'IND' ? '₹' : '$';

  const positions = portfolio?.positions || [];

  if (positions.length === 0 && (!activeSignals || activeSignals.length === 0)) {
    return (
      <EmptyState
        icon={<Layers size={20} />}
        title="No active positions"
        description="Fills in automatically once the engine opens a trade via broker or paper account."
      />
    );
  }

  return (
    <div className="flex flex-col gap-2 select-none">
      {positions.length > 0 ? (
        positions.map((pos: Position) => {
          const isLong = pos.side.toUpperCase() === 'LONG' || pos.side.toUpperCase() === 'BUY';
          const pnlPositive = pos.unrealized_pnl >= 0;

          return (
            <div
              key={`${pos.symbol}-${pos.side}`}
              className="glass-surface p-3 rounded-[14px] border border-[rgba(22,21,40,0.08)] shadow-xs flex flex-col gap-2"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold ${
                      isLong ? 'bg-emerald-50 text-[#0f9d74]' : 'bg-rose-50 text-[#e5484d]'
                    }`}
                  >
                    {isLong ? 'BUY' : 'SELL'}
                  </span>
                  <span className="font-mono text-xs font-bold text-[#16151f]">
                    {pos.symbol}
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[9px] font-mono font-semibold border ${
                      (pos.book_type || 'intraday').toLowerCase() === 'long_term'
                        ? 'bg-emerald-50/70 text-[#0f9d74] border-emerald-200'
                        : 'bg-sky-50/70 text-[#0369a1] border-sky-200'
                    }`}
                  >
                    {(pos.book_type || 'intraday').toLowerCase() === 'long_term' ? 'GROWTH' : 'INTRA'}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <div
                    className={`flex items-center gap-0.5 font-mono text-xs font-bold tabular-nums ${
                      pnlPositive ? 'text-[#0f9d74]' : 'text-[#e5484d]'
                    }`}
                  >
                    {pnlPositive ? <TrendingUp size={12} /> : <TrendingDown size={12} />}
                    <span>
                      {pnlPositive ? '+' : '-'}{currency}{Math.abs(pos.unrealized_pnl).toFixed(2)}
                    </span>
                  </div>
                  <button
                    onClick={async () => {
                      setClosingSym(pos.symbol);
                      await closePosition(pos.symbol);
                      setClosingSym(null);
                    }}
                    disabled={closingSym === pos.symbol}
                    title={`Close ${pos.symbol} position`}
                    className="p-1 rounded-md hover:bg-rose-50 text-[#8a879c] hover:text-[#e5484d] transition-colors disabled:opacity-40"
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 text-[11px] font-mono pt-1 border-t border-[rgba(22,21,40,0.06)] text-[#6d6b80]">
                <div>
                  <div className="text-[10px] font-sans text-[#8a879c]">Size</div>
                  <div className="text-[#16151f] font-medium">{pos.quantity}</div>
                </div>
                <div>
                  <div className="text-[10px] font-sans text-[#8a879c]">Avg entry</div>
                  <div className="text-[#16151f] font-medium">{currency}{pos.avg_entry_price.toFixed(2)}</div>
                </div>
                <div className="text-right">
                  <div className="text-[10px] font-sans text-[#8a879c]">Current</div>
                  <div className="text-[#16151f] font-medium">{currency}{pos.current_price.toFixed(2)}</div>
                </div>
              </div>

              {(typeof pos.stop_price === 'number' && pos.stop_price > 0) || (typeof pos.target_price === 'number' && pos.target_price > 0) ? (
                <div className="flex items-center justify-between text-[10px] font-mono pt-1 border-t border-[rgba(22,21,40,0.04)] text-[#6d6b80]">
                  <span>
                    Stop:{' '}
                    <strong className="text-[#e5484d]">
                      {pos.stop_price ? `${currency}${pos.stop_price.toFixed(2)}` : '—'}
                    </strong>
                  </span>
                  <span>
                    Target:{' '}
                    <strong className="text-[#0369a1]">
                      {pos.target_price ? `${currency}${pos.target_price.toFixed(2)}` : '—'}
                    </strong>
                  </span>
                </div>
              ) : null}
            </div>
          );
        })
      ) : (
        activeSignals.map((sig: Signal) => {
          const isLong = sig.direction === 'LONG';
          return (
            <div
              key={sig.signal_id}
              className="glass-surface p-3 rounded-[14px] border border-[rgba(22,21,40,0.08)] shadow-xs flex flex-col gap-2"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold ${
                      isLong ? 'bg-emerald-50 text-[#0f9d74]' : 'bg-rose-50 text-[#e5484d]'
                    }`}
                  >
                    {sig.direction}
                  </span>
                  <span className="font-mono text-xs font-bold text-[#16151f]">
                    {sig.asset}
                  </span>
                </div>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-sky-50 text-[#0369a1] font-medium">
                  {sig.strategy_name}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2 text-[11px] font-mono pt-1 border-t border-[rgba(22,21,40,0.06)] text-[#6d6b80]">
                <div>
                  <div className="text-[10px] font-sans text-[#8a879c]">Entry</div>
                  <div className="text-[#16151f] font-medium">${sig.entry_price?.toFixed(2) || 'MKT'}</div>
                </div>
                <div>
                  <div className="text-[10px] font-sans text-[#8a879c]">Target</div>
                  <div className="text-[#0ea5e9] font-medium">${sig.target_price?.toFixed(2) || '--'}</div>
                </div>
                <div className="text-right">
                  <div className="text-[10px] font-sans text-[#8a879c]">Stop</div>
                  <div className="text-[#e5484d] font-medium">${sig.stop_price?.toFixed(2) || '--'}</div>
                </div>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}
