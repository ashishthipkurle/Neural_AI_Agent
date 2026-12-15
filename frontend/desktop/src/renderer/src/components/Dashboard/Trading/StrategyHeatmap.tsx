import React, { useEffect, useState, useCallback } from 'react';
import { AlignEndHorizontal } from 'lucide-react';
import EmptyState from './EmptyState';
import { getBackendBaseUrl } from '../../../lib/backendUrl';

// ── Types ────────────────────────────────────────────────────
interface StrategyRegimeStat {
  strategy: string;
  regime: string;
  total_trades: number;
  wins: number;
  losses: number;
  avg_pnl: number;
}

// Resolved dynamically via getBackendBaseUrl()

const DEFAULT_STRATEGIES = [
  'trend_following',
  'mean_reversion',
  'breakout',
  'faiss_pattern',
  'intraday_vwap_pullback',
  'intraday_orb_breakout',
  'long_term_growth_thesis',
];
const DEFAULT_REGIMES = ['TRENDING_VOLATILE', 'EXPANSION_BREAKOUT', 'MEAN_REVERTING', 'LOW_VOL_RANGE', 'QUIET', 'INTRADAY'];

const STRATEGY_LABELS: Record<string, string> = {
  trend_following: 'Trend Following',
  mean_reversion: 'Mean Reversion',
  breakout: 'Breakout',
  faiss_pattern: 'FAISS Pattern',
  intraday_vwap_pullback: 'VWAP Pullback',
  intraday_orb_breakout: 'ORB Breakout',
  intraday_floor_reclaim: 'PDL Reclaim',
  long_term_growth_thesis: 'Growth Thesis',
  manual_terminal: 'Manual Order',
};

const REGIME_LABELS: Record<string, string> = {
  TRENDING_VOLATILE: 'Trending',
  TRENDING_UP: 'Trend Up',
  EXPANSION_BREAKOUT: 'Breakout',
  MEAN_REVERTING: 'Mean Rev',
  LOW_VOL_RANGE: 'Low Vol',
  QUIET: 'Quiet',
  INTRADAY: '5m Intra',
  LONG_TERM: '1d Growth',
};

function getWinRateBadge(winRate: number, trades: number) {
  if (trades < 1) {
    return {
      bg: 'bg-white/60 text-[#8a879c] border-[rgba(22,21,40,0.06)]',
      text: '--',
    };
  }
  if (winRate >= 55) {
    return {
      bg: 'bg-emerald-50 text-[#0f9d74] border-emerald-200',
      text: `${winRate}%`,
    };
  }
  if (winRate >= 45) {
    return {
      bg: 'bg-amber-50 text-[#d97706] border-amber-200',
      text: `${winRate}%`,
    };
  }
  return {
    bg: 'bg-rose-50 text-[#e5484d] border-rose-200',
    text: `${winRate}%`,
  };
}

export default function StrategyHeatmap() {
  const [stats, setStats] = useState<StrategyRegimeStat[]>([]);
  const [loading, setLoading] = useState(false);

  const fetchStats = useCallback(async () => {
    if (document.hidden) return;
    setLoading(true);
    try {
      const res = await fetch(`${getBackendBaseUrl()}/api/trading/strategy-stats`, {
        signal: AbortSignal.timeout(4500),
      });
      if (res.ok) {
        const json = await res.json();
        setStats(json.stats || []);
      }
    } catch (e) {
      console.error('Failed to fetch strategy stats:', e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchStats();
    const interval = setInterval(fetchStats, 60000);
    return () => clearInterval(interval);
  }, [fetchStats]);

  // Map stats & discover dynamic strategies/regimes from backend
  const { statMap, strategies, regimes } = React.useMemo(() => {
    const map = new Map<string, StrategyRegimeStat>();
    const sSet = new Set<string>(DEFAULT_STRATEGIES);
    const rSet = new Set<string>(DEFAULT_REGIMES);
    stats.forEach((s) => {
      map.set(`${s.strategy}__${s.regime}`, s);
      if (s.strategy) sSet.add(s.strategy);
      if (s.regime) rSet.add(s.regime);
    });
    return { statMap: map, strategies: Array.from(sSet), regimes: Array.from(rSet) };
  }, [stats]);

  return (
    <div className="glass-surface rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass p-3.5 flex flex-col select-none">
      <div className="flex items-center gap-2 pb-2 mb-2 border-b border-[rgba(22,21,40,0.06)]">
        <AlignEndHorizontal size={14} className="text-[#0369a1]" />
        <span className="text-xs font-sans font-semibold text-[#16151f]">Strategy win rate by regime</span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-xs font-mono">
          <thead>
            <tr className="border-b border-[rgba(22,21,40,0.06)] text-[10px] font-sans text-[#8a879c]">
              <th className="py-1 px-1.5 text-left font-medium">Strategy</th>
              {regimes.map((r) => (
                <th key={r} className="py-1 px-1 text-center font-medium whitespace-nowrap">
                  {REGIME_LABELS[r] || r}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {strategies.map((strat) => (
              <tr key={strat} className="border-b border-[rgba(22,21,40,0.04)]">
                <td className="py-2 px-1.5 font-sans text-[11px] font-medium text-[#16151f] whitespace-nowrap">
                  {STRATEGY_LABELS[strat] || strat.replace(/_/g, ' ')}
                </td>
                {regimes.map((regime) => {
                  const s = statMap.get(`${strat}__${regime}`);
                  const trades = s ? s.total_trades : 0;
                  const winRate = trades > 0 ? Math.round((s!.wins / trades) * 100) : 0;
                  const badge = getWinRateBadge(winRate, trades);

                  return (
                    <td key={regime} className="py-1 px-1 text-center">
                      <span className={`inline-block px-1.5 py-0.5 rounded-md text-[10px] font-mono border ${badge.bg}`}>
                        {badge.text}
                      </span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
