import React, { useState, useEffect } from 'react';
import { RefreshCw, Columns, Rows, X, ChevronDown, Play, Square } from 'lucide-react';
import { useTradingStore } from '../../../store/tradingStore';
import { backendUrl } from '../../../lib/backendUrl';

interface TerminalHeaderProps {
  onClose: () => void;
  chartLayout: 'stacked' | 'split';
  onToggleChartLayout: () => void;
  onRefresh: () => Promise<void>;
  isRefreshing: boolean;
}

const TIMEFRAMES = ['1m', '5m', '15m', '30m', '1h', '1d'];

function UpstoxStatus() {
  const [status, setStatus] = useState<{ connected: boolean; login_url?: string | null } | null>(null);

  useEffect(() => {
    fetch(backendUrl('/api/upstox/status'))
      .then((r) => r.json())
      .then((data) => setStatus(data))
      .catch(() => setStatus(null));
  }, []);

  if (!status) return null;

  if (status.connected) {
    return (
      <span
        className="flex items-center gap-1.5 text-xs font-mono px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/60 shadow-xs"
        title="Upstox connected — real-time Indian market data active"
      >
        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
        Upstox
      </span>
    );
  }

  return (
    <a
      href={status.login_url || '#'}
      target="_blank"
      rel="noopener noreferrer"
      className="flex items-center gap-1.5 text-xs font-mono px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200/60 hover:bg-amber-100 transition-colors shadow-xs"
      title="Click to authenticate Upstox for real-time Indian equities"
    >
      <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
      Login Upstox
    </a>
  );
}

export default function TerminalHeader({
  onClose,
  chartLayout,
  onToggleChartLayout,
  onRefresh,
  isRefreshing,
}: TerminalHeaderProps) {
  const {
    selectedSymbol,
    selectedTimeframe,
    symbols,
    market,
    portfolio,
    systemStatus,
    wsConnected,
    setSymbol,
    setTimeframe,
    setMarket,
    toggleEngineRun,
  } = useTradingStore();

  const isEngineRunning = Boolean(systemStatus?.running);

  const [spinRefresh, setSpinRefresh] = useState(false);

  const handleRefreshClick = async () => {
    setSpinRefresh(true);
    await onRefresh();
    setTimeout(() => setSpinRefresh(false), 600);
  };

  const isPaper = (portfolio?.mode || 'PAPER').toUpperCase() === 'PAPER';

  return (
    <header className="h-14 min-h-[56px] px-5 flex items-center justify-between border-b border-[rgba(22,21,40,0.08)] bg-white/70 backdrop-blur-md z-30 select-none">
      {/* Left: Wordmark, Conic Mark, Symbol & Timeframe */}
      <div className="flex items-center gap-3">
        {/* Rotating Conic-Gradient Mark */}
        <div className="relative w-6 h-6 rounded-full p-[1.5px] overflow-hidden flex items-center justify-center shrink-0">
          <div className="absolute inset-0 bg-[conic-gradient(from_0deg,#0ea5e9,#7c4dff,#0f9d74,#0ea5e9)] animate-conic-spin" />
          <div className="relative w-full h-full rounded-full bg-white flex items-center justify-center">
            <span className="w-2 h-2 rounded-full bg-[#0369a1]" />
          </div>
        </div>

        {/* Wordmark + PRO Badge */}
        <div className="flex items-center gap-2">
          <span className="font-serif text-lg tracking-tight text-[#16151f] font-normal">
            Kubera Trading
          </span>
          <span className="text-[10px] font-mono tracking-wider font-semibold px-1.5 py-0.5 rounded-md bg-sky-50 text-[#0369a1] border border-sky-200/60 uppercase">
            Pro
          </span>
        </div>

        <div className="h-4 w-px bg-[rgba(22,21,40,0.1)] mx-1" />

        {/* Symbol Select Pill */}
        <div className="relative">
          <select
            value={selectedSymbol}
            onChange={(e) => setSymbol(e.target.value)}
            aria-label="Select trading symbol"
            className="appearance-none h-8 pl-3 pr-7 bg-white/80 hover:bg-white border border-[rgba(22,21,40,0.12)] rounded-full text-xs font-mono font-medium text-[#16151f] cursor-pointer shadow-xs focus:outline-none focus:ring-2 focus:ring-sky-500/20 transition-all"
          >
            {symbols.length > 0 ? (
              symbols.map((sym: string) => (
                <option key={sym} value={sym}>
                  {sym}
                </option>
              ))
            ) : (
              <option value={selectedSymbol}>{selectedSymbol}</option>
            )}
          </select>
          <ChevronDown
            size={12}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#6d6b80] pointer-events-none"
          />
        </div>

        {/* Timeframe Segmented Control with Sliding Pill */}
        <div
          role="tablist"
          aria-label="Timeframe selection"
          className="flex items-center bg-[#eceef6]/80 p-0.5 rounded-full border border-[rgba(22,21,40,0.06)] h-8 shadow-xs"
        >
          {TIMEFRAMES.map((tf) => {
            const isActive = selectedTimeframe === tf;
            return (
              <button
                key={tf}
                role="tab"
                aria-selected={isActive}
                onClick={() => setTimeframe(tf)}
                className={`relative px-2.5 py-1 text-xs font-mono font-medium rounded-full transition-all ${
                  isActive
                    ? 'bg-white text-[#0369a1] shadow-xs border border-[rgba(22,21,40,0.06)]'
                    : 'text-[#6d6b80] hover:text-[#16151f]'
                }`}
              >
                {tf}
              </button>
            );
          })}
        </div>

        <div className="h-4 w-px bg-[rgba(22,21,40,0.1)] mx-1 hidden sm:block" />

        {/* Paper Mode Pill (Always visible) */}
        <div
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-mono font-medium border shadow-xs ${
            isPaper
              ? 'bg-sky-50/80 text-[#0369a1] border-sky-200/80'
              : 'bg-emerald-50 text-emerald-700 border-emerald-300'
          }`}
          title={isPaper ? 'Simulated paper trading active' : 'Live real-capital execution mode'}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${isPaper ? 'bg-[#0ea5e9]' : 'bg-emerald-500'}`}
          />
          {isPaper ? 'Paper mode' : 'Live mode'}
        </div>

        {/* Market Region Pill */}
        <button
          onClick={() => setMarket(market === 'USA' ? 'IND' : 'USA')}
          aria-label="Toggle market region between USA and India"
          className="px-2.5 py-1 rounded-full text-xs font-mono font-medium bg-white/80 hover:bg-white text-[#16151f] border border-[rgba(22,21,40,0.12)] shadow-xs transition-colors"
        >
          {market === 'USA' ? 'USA region' : 'India region'}
        </button>

        {market === 'IND' && <UpstoxStatus />}

        {/* Live Feed Dot */}
        <div
          className="flex items-center gap-1.5 px-2 py-1 rounded-full bg-white/60 border border-[rgba(22,21,40,0.08)] shadow-xs"
          title={wsConnected ? 'Real-time WebSocket data connected' : 'Data connection offline'}
        >
          <span className="relative flex h-2 w-2">
            {wsConnected && (
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
            )}
            <span
              className={`relative inline-flex rounded-full h-2 w-2 ${
                wsConnected ? 'bg-emerald-500' : 'bg-rose-500'
              }`}
            />
          </span>
          <span className="text-[11px] font-mono text-[#6d6b80]">
            {wsConnected ? 'Live' : 'Offline'}
          </span>
        </div>
      </div>

      {/* Right Controls: Start/Stop Engine, Refresh, Toggle Second Chart, Close */}
      <div className="flex items-center gap-2">
        <button
          onClick={() => void toggleEngineRun()}
          aria-label={isEngineRunning ? 'Stop autonomous trading engine' : 'Start autonomous trading engine'}
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-mono font-semibold border transition-all shadow-xs ${
            isEngineRunning
              ? 'bg-rose-50 text-[#e5484d] border-rose-200 hover:bg-rose-100'
              : 'bg-emerald-50 text-[#0f9d74] border-emerald-200 hover:bg-emerald-100'
          }`}
        >
          {isEngineRunning ? <Square size={11} /> : <Play size={11} />}
          <span>{isEngineRunning ? 'Stop' : 'Start'}</span>
        </button>

        <button
          onClick={handleRefreshClick}
          aria-label="Refresh market and indicators data"
          className="p-1.5 rounded-full bg-white/80 hover:bg-white border border-[rgba(22,21,40,0.10)] text-[#6d6b80] hover:text-[#16151f] shadow-xs transition-all"
        >
          <RefreshCw
            size={15}
            className={spinRefresh || isRefreshing ? 'animate-spin text-[#0369a1]' : ''}
          />
        </button>

        <button
          onClick={onToggleChartLayout}
          aria-label={chartLayout === 'split' ? 'Switch to stacked single chart' : 'Switch to dual side-by-side charts'}
          title={chartLayout === 'split' ? 'Switch to stacked view' : 'Switch to dual view'}
          className="p-1.5 rounded-full bg-white/80 hover:bg-white border border-[rgba(22,21,40,0.10)] text-[#6d6b80] hover:text-[#16151f] shadow-xs transition-all"
        >
          {chartLayout === 'split' ? <Columns size={15} /> : <Rows size={15} />}
        </button>

        <button
          onClick={onClose}
          aria-label="Close Trading Terminal"
          className="p-1.5 rounded-full bg-white/80 hover:bg-rose-50 border border-[rgba(22,21,40,0.10)] text-[#6d6b80] hover:text-rose-600 shadow-xs transition-all ml-1"
        >
          <X size={15} />
        </button>
      </div>
    </header>
  );
}
