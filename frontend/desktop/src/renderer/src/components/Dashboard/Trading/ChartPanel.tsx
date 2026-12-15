import React, { useState, useRef } from 'react';
import { ArrowUpRight, ArrowDownRight, SlidersHorizontal } from 'lucide-react';
import CandleChart from './CandleChart';
import IndicatorsPopover from './IndicatorsPopover';
import { CandleData, Signal, useTradingStore } from '../../../store/tradingStore';
import { Drawing, DrawingTool, IndicatorsConfig } from './drawingTypes';
import { loadIndicatorsConfig, saveIndicatorsConfig } from './drawingStorage';

interface ChartPanelProps {
  panelId: string;
  title: string;
  badge: string;
  mode: 'ML' | 'BB';
  isActive?: boolean;
  seriesKey?: string;
  candles: CandleData[];
  indicators?: any;
  signals?: Signal[];
  activeTool: DrawingTool;
  setActiveTool: (tool: DrawingTool) => void;
  isMagnet: boolean;
  isLocked: boolean;
  isHidden: boolean;
  drawings: Drawing[];
  onAddDrawing: (drawing: Drawing) => void;
  onUpdateDrawing: (drawing: Drawing) => void;
  onDeleteDrawing: (id: string) => void;
  onUndo: () => void;
  onShowToast: (message: string) => void;
  priceStats: { price: number; change: number; changePct: number; isPositive: boolean };
}

export default function ChartPanel({
  panelId,
  title,
  badge,
  mode,
  isActive = true,
  seriesKey,
  candles,
  indicators,
  signals,
  activeTool,
  setActiveTool,
  isMagnet,
  isLocked,
  isHidden,
  drawings,
  onAddDrawing,
  onUpdateDrawing,
  onDeleteDrawing,
  onUndo,
  onShowToast,
  priceStats,
}: ChartPanelProps) {
  const market = useTradingStore((s) => s.market);
  const currency = market === 'IND' ? '₹' : '$';
  const isUp = priceStats.isPositive;
  const [showIndicators, setShowIndicators] = useState(false);
  const filterBtnRef = useRef<HTMLButtonElement | null>(null);
  const [indicatorsConfig, setIndicatorsConfig] = useState<IndicatorsConfig>(() =>
    loadIndicatorsConfig(panelId)
  );

  const handleUpdateIndicators = (newConfig: IndicatorsConfig) => {
    setIndicatorsConfig(newConfig);
    saveIndicatorsConfig(panelId, newConfig);
  };

  return (
    <div className="flex-1 flex flex-col min-w-0 glass-surface rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass overflow-hidden">
      {/* Panel Header */}
      <div className="h-10 px-4 flex items-center justify-between border-b border-[rgba(22,21,40,0.06)] bg-white/40 select-none">
        <div className="flex items-center gap-2">
          <h2 className="text-xs font-sans font-semibold text-[#16151f]">
            {title}
          </h2>
          <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-sky-50 text-[#0369a1] border border-sky-200/60 font-medium">
            {badge}
          </span>

          {/* Indicators / Filters Menu Toggle */}
          <div className="relative">
            <button
              ref={filterBtnRef}
              onClick={() => setShowIndicators((prev) => !prev)}
              aria-label="Indicators & AI layers"
              aria-expanded={showIndicators}
              className={`p-1 rounded-lg transition-colors ${
                showIndicators
                  ? 'bg-sky-100 text-[#0369a1]'
                  : 'text-[#6d6b80] hover:text-[#16151f] hover:bg-black/[0.04]'
              }`}
              title="Indicators & AI layers"
            >
              <SlidersHorizontal size={13} />
            </button>

            {/* Popover */}
            {showIndicators && (
              <IndicatorsPopover
                config={indicatorsConfig}
                mode={mode}
                anchorRef={filterBtnRef}
                onChange={handleUpdateIndicators}
                onClose={() => setShowIndicators(false)}
              />
            )}
          </div>
        </div>

        {/* Live Price and % Change */}
        {priceStats.price > 0 && (
          <div className="flex items-center gap-2 text-xs font-mono">
            <span className="font-semibold text-[#16151f] tabular-nums">
              {currency}{priceStats.price.toFixed(2)}
            </span>
            <div
              className={`flex items-center gap-0.5 font-medium tabular-nums ${
                isUp ? 'text-[#0f9d74]' : 'text-[#e5484d]'
              }`}
            >
              {isUp ? (
                <ArrowUpRight size={13} className="stroke-[2.5]" />
              ) : (
                <ArrowDownRight size={13} className="stroke-[2.5]" />
              )}
              <span>
                {isUp ? '+' : ''}
                {priceStats.changePct.toFixed(2)}%
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Chart Canvas Layer */}
      <div className="flex-1 min-h-0 relative">
        <CandleChart
          panelId={panelId}
          seriesKey={seriesKey}
          candles={candles}
          indicators={indicators}
          signals={signals}
          mode={mode}
          isActive={isActive}
          activeTool={activeTool}
          setActiveTool={setActiveTool}
          isMagnet={isMagnet}
          isLocked={isLocked}
          isHidden={isHidden}
          drawings={drawings}
          onAddDrawing={onAddDrawing}
          onUpdateDrawing={onUpdateDrawing}
          onDeleteDrawing={onDeleteDrawing}
          onUndo={onUndo}
          indicatorsConfig={indicatorsConfig}
          onShowToast={onShowToast}
        />
      </div>
    </div>
  );
}
