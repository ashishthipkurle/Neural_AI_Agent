import React, { useEffect, useState, useCallback } from 'react';
import { ChevronDown, ChevronRight, Filter, BookOpen } from 'lucide-react';
import EmptyState from './EmptyState';
import { getBackendBaseUrl } from '../../../lib/backendUrl';
import { useTradingStore } from '../../../store/tradingStore';

// ── Types ────────────────────────────────────────────────────
interface JournalEntry {
  trade_id: string;
  symbol: string;
  direction: string;
  strategy_name: string;
  entry_price: number;
  exit_price: number;
  net_pnl: number;
  pnl_pct: number;
  confidence: number;
  regime: string;
  exit_reason: string;
  closed_at: number;
  ta_conviction?: number;
  ml_agreed?: boolean;
  llm_review?: string;
}

interface Filters {
  symbol: string;
  strategy: string;
  result: 'ALL' | 'WIN' | 'LOSS';
}

// Resolved dynamically via getBackendBaseUrl()

// ── Component ────────────────────────────────────────────────
export default function TradeJournal() {
  const market = useTradingStore((s) => s.market);
  const currency = market === 'IND' ? '₹' : '$';
  const [trades, setTrades] = useState<JournalEntry[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>({ symbol: '', strategy: '', result: 'ALL' });
  const [showFilters, setShowFilters] = useState(false);
  const [sortKey, setSortKey] = useState<'closed_at' | 'net_pnl' | 'symbol'>('closed_at');
  const [sortAsc, setSortAsc] = useState(false);

  const fetchTrades = useCallback(async () => {
    if (document.hidden) return;
    try {
      const res = await fetch(`${getBackendBaseUrl()}/api/trading/trades?limit=200`, {
        signal: AbortSignal.timeout(4500),
      });
      if (res.ok) {
        const json = await res.json();
        setTrades(json.trades || []);
      }
    } catch (e) {
      console.error('Failed to fetch trades:', e);
    }
  }, []);

  useEffect(() => {
    fetchTrades();
    const interval = setInterval(fetchTrades, 30000);
    return () => clearInterval(interval);
  }, [fetchTrades]);

  // Filter + Sort
  const filteredTrades = React.useMemo(() => {
    let result = [...trades];

    if (filters.symbol) {
      result = result.filter((t) => t.symbol.includes(filters.symbol.toUpperCase()));
    }
    if (filters.strategy) {
      result = result.filter((t) => t.strategy_name === filters.strategy);
    }
    if (filters.result === 'WIN') {
      result = result.filter((t) => t.net_pnl > 0);
    } else if (filters.result === 'LOSS') {
      result = result.filter((t) => t.net_pnl <= 0);
    }

    result.sort((a, b) => {
      const va = a[sortKey] ?? 0;
      const vb = b[sortKey] ?? 0;
      return sortAsc ? (va > vb ? 1 : -1) : (va < vb ? 1 : -1);
    });

    return result;
  }, [trades, filters, sortKey, sortAsc]);

  const handleSort = (key: typeof sortKey) => {
    if (sortKey === key) setSortAsc(!sortAsc);
    else {
      setSortKey(key);
      setSortAsc(false);
    }
  };

  const uniqueStrategies = [...new Set(trades.map((t) => t.strategy_name))];

  if (trades.length === 0) {
    return (
      <EmptyState
        icon={<BookOpen size={20} />}
        title="Trade journal empty"
        description="Completed positions with execution details and post-trade LLM reviews will be recorded here."
      />
    );
  }

  return (
    <div className="glass-surface rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass overflow-hidden flex flex-col select-none">
      {/* Header */}
      <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-[rgba(22,21,40,0.06)]">
        <div className="flex items-center gap-2">
          <BookOpen size={14} className="text-[#0369a1]" />
          <span className="text-xs font-sans font-semibold text-[#16151f]">Trade journal</span>
          <span className="text-[10px] text-[#8a879c] font-mono">{filteredTrades.length} trades</span>
        </div>
        <button
          onClick={() => setShowFilters(!showFilters)}
          className={`p-1.5 rounded-full border transition-colors ${
            showFilters
              ? 'bg-sky-50 border-sky-300 text-[#0369a1]'
              : 'border-[rgba(22,21,40,0.08)] text-[#6d6b80] hover:text-[#16151f]'
          }`}
        >
          <Filter size={12} />
        </button>
      </div>

      {/* Filters */}
      {showFilters && (
        <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-[rgba(22,21,40,0.06)] bg-white/50">
          <input
            type="text"
            placeholder="Symbol…"
            value={filters.symbol}
            onChange={(e) => setFilters({ ...filters, symbol: e.target.value })}
            className="bg-white/90 border border-[rgba(22,21,40,0.12)] rounded-md px-2 py-1 text-xs font-mono text-[#16151f] w-20 focus:outline-none focus:ring-1 focus:ring-sky-500"
          />
          <select
            value={filters.strategy}
            onChange={(e) => setFilters({ ...filters, strategy: e.target.value })}
            className="bg-white/90 border border-[rgba(22,21,40,0.12)] rounded-md px-2 py-1 text-xs font-mono text-[#16151f] focus:outline-none focus:ring-1 focus:ring-sky-500"
          >
            <option value="">All strategies</option>
            {uniqueStrategies.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <div className="flex gap-1 ml-auto">
            {(['ALL', 'WIN', 'LOSS'] as const).map((r) => (
              <button
                key={r}
                onClick={() => setFilters({ ...filters, result: r })}
                className={`text-[10px] font-mono px-2 py-0.5 rounded-full border transition-colors ${
                  filters.result === r
                    ? r === 'WIN'
                      ? 'bg-emerald-50 text-[#0f9d74] border-emerald-200'
                      : r === 'LOSS'
                      ? 'bg-rose-50 text-[#e5484d] border-rose-200'
                      : 'bg-sky-50 text-[#0369a1] border-sky-200'
                    : 'text-[#6d6b80] border-transparent hover:bg-white/60'
                }`}
              >
                {r}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Table */}
      <div className="flex-1 overflow-y-auto custom-scrollbar max-h-[300px]">
        <table className="w-full text-xs font-mono">
          <thead className="sticky top-0 bg-[#f5f6fb] z-10 text-[11px] font-sans">
            <tr className="border-b border-[rgba(22,21,40,0.06)] text-[#8a879c]">
              <th className="py-1.5 px-2 text-left font-medium w-5"></th>
              <th
                onClick={() => handleSort('closed_at')}
                className="py-1.5 px-2 text-left font-medium cursor-pointer hover:text-[#16151f]"
              >
                Date
              </th>
              <th
                onClick={() => handleSort('symbol')}
                className="py-1.5 px-2 text-left font-medium cursor-pointer hover:text-[#16151f]"
              >
                Symbol
              </th>
              <th className="py-1.5 px-2 text-left font-medium">Dir</th>
              <th className="py-1.5 px-2 text-left font-medium">Strategy</th>
              <th className="py-1.5 px-2 text-right font-medium">Entry</th>
              <th className="py-1.5 px-2 text-right font-medium">Exit</th>
              <th
                onClick={() => handleSort('net_pnl')}
                className="py-1.5 px-2 text-right font-medium cursor-pointer hover:text-[#16151f]"
              >
                P&L
              </th>
            </tr>
          </thead>
          <tbody>
            {filteredTrades.map((trade) => (
              <React.Fragment key={trade.trade_id}>
                <tr
                  onClick={() => setExpandedId(expandedId === trade.trade_id ? null : trade.trade_id)}
                  className="border-b border-[rgba(22,21,40,0.04)] cursor-pointer transition-colors hover:bg-white/60"
                >
                  <td className="py-1.5 px-2 text-[#8a879c]">
                    {expandedId === trade.trade_id ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                  </td>
                  <td className="py-1.5 px-2 text-[#6d6b80]">
                    {new Date(trade.closed_at * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                  </td>
                  <td className="py-1.5 px-2 font-bold text-[#16151f]">{trade.symbol}</td>
                  <td className="py-1.5 px-2">
                    <span className={trade.direction === 'LONG' ? 'text-[#0f9d74]' : 'text-[#e5484d]'}>
                      {trade.direction}
                    </span>
                  </td>
                  <td className="py-1.5 px-2 text-[#6d6b80]">{trade.strategy_name}</td>
                  <td className="py-1.5 px-2 text-right text-[#6d6b80]">{currency}{trade.entry_price?.toFixed(2)}</td>
                  <td className="py-1.5 px-2 text-right text-[#6d6b80]">{currency}{trade.exit_price?.toFixed(2)}</td>
                  <td
                    className={`py-1.5 px-2 text-right font-bold tabular-nums ${
                      trade.net_pnl > 0 ? 'text-[#0f9d74]' : 'text-[#e5484d]'
                    }`}
                  >
                    {trade.net_pnl > 0 ? '+' : '-'}{currency}{Math.abs(trade.net_pnl || 0).toFixed(2)}
                  </td>
                </tr>

                {/* Expanded Detail Row */}
                {expandedId === trade.trade_id && (
                  <tr className="bg-sky-50/40">
                    <td colSpan={8} className="px-4 py-3 border-b border-[rgba(22,21,40,0.06)]">
                      <div className="grid grid-cols-4 gap-3 text-xs font-mono">
                        <div>
                          <div className="text-[10px] font-sans text-[#8a879c] mb-0.5">Confidence</div>
                          <div className="text-[#0369a1] font-bold">{(trade.confidence * 100).toFixed(0)}%</div>
                        </div>
                        <div>
                          <div className="text-[10px] font-sans text-[#8a879c] mb-0.5">Regime</div>
                          <div className="text-[#16151f] font-medium">{trade.regime || '--'}</div>
                        </div>
                        <div>
                          <div className="text-[10px] font-sans text-[#8a879c] mb-0.5">TA conviction</div>
                          <div className="text-[#0ea5e9]">
                            {trade.ta_conviction ? `${(trade.ta_conviction * 100).toFixed(0)}%` : '--'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] font-sans text-[#8a879c] mb-0.5">Exit reason</div>
                          <div className="text-[#16151f]">{trade.exit_reason || '--'}</div>
                        </div>
                      </div>
                      {trade.llm_review && (
                        <div className="mt-2.5 px-3 py-2 bg-white/80 border border-[rgba(22,21,40,0.08)] rounded-[12px] text-xs font-sans text-[#16151f] italic shadow-xs">
                          Review: {trade.llm_review}
                        </div>
                      )}
                    </td>
                  </tr>
                )}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
