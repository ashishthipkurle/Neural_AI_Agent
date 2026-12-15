import React from 'react';
import { History, TrendingUp, TrendingDown } from 'lucide-react';
import { TradeRecord, useTradingStore } from '../../../store/tradingStore';

interface Props {
  trades: TradeRecord[];
  stats: { total: number; wins: number; losses: number; win_rate: number; total_net_pnl: number; avg_r: number };
}

const TradeHistory: React.FC<Props> = ({ trades, stats }) => {
  const market = useTradingStore((s) => s.market);
  const currency = market === 'IND' ? '₹' : '$';
  return (
    <div className="glass-surface border border-[rgba(22,21,40,0.08)] rounded-[18px] p-3.5 shadow-glass flex flex-col select-none">
      {/* Header */}
      <div className="flex items-center gap-2 border-b border-[rgba(22,21,40,0.06)] pb-2.5 mb-2">
        <History size={14} className="text-[#0369a1]" />
        <span className="text-[#16151f] text-xs font-sans font-semibold">Trade history</span>
        <div className="ml-auto flex items-center gap-2 text-xs font-mono">
          <span className="text-[#6d6b80]">{stats.total} trades</span>
          <span className="text-[#0f9d74] font-semibold">{stats.win_rate}% win</span>
          <span className={`font-semibold tabular-nums ${stats.total_net_pnl >= 0 ? 'text-[#0f9d74]' : 'text-[#e5484d]'}`}>
            {stats.total_net_pnl >= 0 ? '+' : '-'}{currency}{Math.abs(stats.total_net_pnl).toFixed(2)}
          </span>
        </div>
      </div>

      {/* Table */}
      {trades.length === 0 ? (
        <div className="text-center text-[#6d6b80] text-xs py-8 font-mono">
          No executed trades yet — engine scanning for signals…
        </div>
      ) : (
        <div className="overflow-y-auto max-h-[260px] custom-scrollbar">
          <table className="w-full text-xs font-mono">
            <thead>
              <tr className="text-[#8a879c] border-b border-[rgba(22,21,40,0.06)] font-sans text-[11px]">
                <th className="text-left py-1.5 px-1 font-medium">Symbol</th>
                <th className="text-left py-1.5 px-1 font-medium">Side</th>
                <th className="text-right py-1.5 px-1 font-medium">Entry</th>
                <th className="text-right py-1.5 px-1 font-medium">Exit</th>
                <th className="text-right py-1.5 px-1 font-medium">P&L</th>
                <th className="text-right py-1.5 px-1 font-medium">R</th>
              </tr>
            </thead>
            <tbody>
              {trades.map((t) => {
                const isWin = t.net_pnl >= 0;
                return (
                  <tr key={t.trade_id} className="border-b border-[rgba(22,21,40,0.04)] hover:bg-white/60">
                    <td className="py-1.5 px-1 font-semibold text-[#16151f]">{t.symbol}</td>
                    <td className="py-1.5 px-1">
                      <span className={`inline-flex items-center gap-1 font-semibold ${t.direction === 'LONG' ? 'text-[#0f9d74]' : 'text-[#e5484d]'}`}>
                        {t.direction === 'LONG' ? <TrendingUp size={11} /> : <TrendingDown size={11} />}
                        {t.direction}
                      </span>
                    </td>
                    <td className="py-1.5 px-1 text-right text-[#6d6b80]">{currency}{t.entry_price.toFixed(2)}</td>
                    <td className="py-1.5 px-1 text-right text-[#6d6b80]">{currency}{t.exit_price.toFixed(2)}</td>
                    <td className={`py-1.5 px-1 text-right font-bold tabular-nums ${isWin ? 'text-[#0f9d74]' : 'text-[#e5484d]'}`}>
                      {isWin ? '+' : '-'}{currency}{Math.abs(t.net_pnl).toFixed(2)}
                    </td>
                    <td className={`py-1.5 px-1 text-right tabular-nums ${t.r_achieved >= 0 ? 'text-[#0f9d74]' : 'text-[#e5484d]'}`}>
                      {t.r_achieved.toFixed(2)}R
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default TradeHistory;
