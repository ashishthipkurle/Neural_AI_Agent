import React from 'react';
import { Cpu, Wifi, WifiOff, ShieldCheck, ShieldAlert, Database, Clock } from 'lucide-react';
import { useSystemHealth } from './hooks/useTradingHooks';

export default function SystemHealthCard() {
  const health = useSystemHealth();

  return (
    <div className="glass-surface p-4 rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass flex flex-col gap-3 select-none">
      {/* Header: Title + Online/Offline Badge */}
      <div className="flex items-center justify-between border-b border-[rgba(22,21,40,0.06)] pb-2.5">
        <div className="flex items-center gap-2">
          <Cpu size={15} className="text-[#0369a1]" />
          <h3 className="text-xs font-sans font-semibold text-[#16151f]">
            System health
          </h3>
        </div>

        {health.running ? (
          <span className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-emerald-50 text-[#0f9d74] border border-emerald-200">
            <span className="w-1.5 h-1.5 rounded-full bg-[#0f9d74] animate-pulse" />
            Running
          </span>
        ) : health.wsConnected ? (
          <span className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-sky-50 text-[#0369a1] border border-sky-200">
            <span className="w-1.5 h-1.5 rounded-full bg-[#0369a1]" />
            Standby
          </span>
        ) : (
          <span className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-rose-50 text-[#e5484d] border border-rose-200">
            <span className="w-1.5 h-1.5 rounded-full bg-[#e5484d]" />
            Offline
          </span>
        )}
      </div>

      {/* Rows */}
      <div className="flex flex-col gap-2 text-xs font-mono">
        {/* Engine Mode */}
        <div className="flex items-center justify-between py-1 border-b border-[rgba(22,21,40,0.04)]">
          <span className="font-sans text-[#6d6b80]">Engine mode</span>
          <span className="font-semibold text-[#16151f] px-2 py-0.5 rounded-full bg-white/80 border border-[rgba(22,21,40,0.06)]">
            {health.mode}
          </span>
        </div>

        {/* Broker Connection */}
        <div className="flex items-center justify-between py-1 border-b border-[rgba(22,21,40,0.04)]">
          <div className="flex items-center gap-1.5 font-sans text-[#6d6b80]">
            {health.brokerConnected ? (
              <Wifi size={12} className="text-[#0f9d74]" />
            ) : (
              <WifiOff size={12} className="text-[#e5484d]" />
            )}
            <span>Broker</span>
          </div>
          <span
            className={`font-semibold px-2 py-0.5 rounded-full ${
              health.brokerConnected
                ? 'bg-emerald-50 text-[#0f9d74]'
                : 'bg-rose-50 text-[#e5484d]'
            }`}
          >
            {health.brokerConnected ? 'CONNECTED' : 'DISCONNECTED'}
          </span>
        </div>

        {/* Kill Switch */}
        <div className="flex items-center justify-between py-1 border-b border-[rgba(22,21,40,0.04)]">
          <div className="flex items-center gap-1.5 font-sans text-[#6d6b80]">
            {health.killSwitchSafe ? (
              <ShieldCheck size={12} className="text-[#0f9d74]" />
            ) : (
              <ShieldAlert size={12} className="text-[#e5484d]" />
            )}
            <span>Kill switch</span>
          </div>
          <span
            className={`font-semibold px-2 py-0.5 rounded-full ${
              health.killSwitchSafe
                ? 'bg-emerald-50 text-[#0f9d74]'
                : 'bg-rose-50 text-[#e5484d]'
            }`}
          >
            {health.killSwitchSafe ? 'SAFE' : 'TRIGGERED'}
          </span>
        </div>

        {/* Circuit Breaker */}
        <div className="flex items-center justify-between py-1 border-b border-[rgba(22,21,40,0.04)]">
          <div className="flex items-center gap-1.5 font-sans text-[#6d6b80]">
            <Database size={12} className="text-[#8a879c]" />
            <span>Circuit breaker</span>
          </div>
          <span
            className={`font-semibold px-2 py-0.5 rounded-full ${
              health.circuitBreakerClosed
                ? 'bg-emerald-50 text-[#0f9d74]'
                : 'bg-rose-50 text-[#e5484d]'
            }`}
          >
            {health.circuitBreakerClosed ? 'CLOSED' : 'OPEN'}
          </span>
        </div>

        {/* Last Update */}
        <div className="flex items-center justify-between py-1">
          <div className="flex items-center gap-1.5 font-sans text-[#6d6b80]">
            <Clock size={12} className="text-[#8a879c]" />
            <span>Last update</span>
          </div>
          <span
            className={`font-semibold tabular-nums ${
              health.isStale ? 'text-[#d97706]' : 'text-[#16151f]'
            }`}
          >
            {health.secondsAgo}s ago {health.isStale && '(Stale)'}
          </span>
        </div>
      </div>
    </div>
  );
}

