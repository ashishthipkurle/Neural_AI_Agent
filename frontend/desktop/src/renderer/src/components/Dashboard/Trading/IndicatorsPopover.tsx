import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, X } from 'lucide-react';
import { IndicatorsConfig } from './drawingTypes';

interface IndicatorsPopoverProps {
  config: IndicatorsConfig;
  mode?: 'ML' | 'BB';
  anchorRef?: React.RefObject<HTMLElement | null>;
  onChange: (newConfig: IndicatorsConfig) => void;
  onClose: () => void;
}

export default function IndicatorsPopover({
  config,
  onChange,
  onClose,
  anchorRef,
}: IndicatorsPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number; maxHeight: number } | null>(null);

  // Position anchored cleanly to toggle button inside viewport without panel clipping
  useLayoutEffect(() => {
    const updatePosition = () => {
      const anchor = anchorRef?.current;
      if (!anchor) {
        setCoords(null);
        return;
      }
      const rect = anchor.getBoundingClientRect();
      const popWidth = 256;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const left = Math.max(8, Math.min(vw - popWidth - 8, rect.left));
      const spaceBelow = vh - rect.bottom - 12;
      const estHeight = 440;
      const openAbove = spaceBelow < 240 && rect.top > spaceBelow;
      const top = openAbove
        ? Math.max(8, rect.top - Math.min(estHeight, rect.top - 12) - 6)
        : rect.bottom + 6;
      const maxHeight = openAbove
        ? Math.max(160, rect.top - 14)
        : Math.max(160, vh - top - 12);
      setCoords({ left, top, maxHeight });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [anchorRef]);

  // Close on outside click or Escape key
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (anchorRef?.current && anchorRef.current.contains(target)) {
        return;
      }
      if (popoverRef.current && !popoverRef.current.contains(target)) {
        onClose();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose, anchorRef]);

  const toggle = (key: keyof IndicatorsConfig) => {
    onChange({
      ...config,
      [key]: !config[key],
    });
  };

  const indicatorItems: { key: keyof IndicatorsConfig; label: string; color?: string; badge?: string }[] = [
    { key: 'volume', label: 'Volume', badge: '12% base' },
    { key: 'sma20', label: 'SMA 20', color: '#d97706', badge: 'Amber' },
    { key: 'ema50', label: 'EMA 50', color: '#7c4dff', badge: 'Violet' },
    { key: 'bollinger', label: 'Bollinger bands', color: '#0ea5e9', badge: '20, 2σ' },
    { key: 'vwap', label: 'VWAP', color: '#0d9488', badge: 'Curve + level' },
  ];

  const structureItems: { key: keyof IndicatorsConfig; label: string; color?: string; badge?: string }[] = [
    { key: 'pdhPdl', label: 'PDH / PDL', color: '#0284c7', badge: 'Prev day H/L' },
    { key: 'orbLevels', label: 'ORB H / L', color: '#6366f1', badge: 'Opening range' },
    { key: 'rekhaSr', label: 'Rekha Sup / Res', color: '#0f9d74', badge: 'AI support/res' },
  ];

  const aiItems: { key: keyof IndicatorsConfig; label: string; color?: string; badge?: string }[] = [
    { key: 'aiLevels', label: 'AI levels', color: '#0ea5e9', badge: 'Target/Entry/Stop' },
    { key: 'candlePatterns', label: 'Candle patterns', color: '#d97706', badge: 'Hammer/Doji' },
    { key: 'aiSignals', label: 'AI signals', color: '#0f9d74', badge: 'BUY/SELL triangles' },
    { key: 'forecast', label: 'Forecast path', color: '#7c4dff', badge: 'Cone & marching ants' },
  ];

  const panel = (
    <div
      ref={popoverRef}
      style={
        coords
          ? {
              position: 'fixed',
              left: `${coords.left}px`,
              top: `${coords.top}px`,
              maxHeight: `${coords.maxHeight}px`,
              zIndex: 9999,
            }
          : undefined
      }
      className={`${
        coords ? 'fixed' : 'absolute left-0 top-8 z-50'
      } w-64 glass-surface rounded-2xl border border-[rgba(22,21,40,0.12)] shadow-glass p-3 flex flex-col gap-3 overflow-y-auto animate-in fade-in zoom-in-95 duration-150 select-none bg-white/95 backdrop-blur-xl`}
    >
      {/* Header */}
      <div className="flex items-center justify-between pb-1.5 border-b border-[rgba(22,21,40,0.06)]">
        <span className="text-xs font-semibold text-[#16151f]">Indicators & AI Layers</span>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded-md text-[#6d6b80] hover:text-[#16151f] hover:bg-black/[0.04] transition-colors"
          aria-label="Close indicators menu"
        >
          <X size={13} />
        </button>
      </div>

      {/* Section 1: Indicators */}
      <div className="flex flex-col gap-1">
        <span className="text-[10px] font-mono uppercase tracking-wider text-[#8a879c] px-1">
          Technical Indicators
        </span>
        {indicatorItems.map((item) => {
          const checked = config[item.key];
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => toggle(item.key)}
              className="flex items-center justify-between px-2 py-1.5 rounded-lg text-xs font-sans text-[#16151f] hover:bg-black/[0.04] transition-colors group"
            >
              <div className="flex items-center gap-2">
                <div
                  className={`w-4 h-4 rounded-md border flex items-center justify-center transition-all ${
                    checked
                      ? 'bg-[#0ea5e9] border-[#0ea5e9] text-white shadow-xs'
                      : 'border-[rgba(22,21,40,0.2)] bg-white'
                  }`}
                >
                  {checked && <Check size={11} strokeWidth={3} />}
                </div>
                <div className="flex items-center gap-1.5">
                  {item.color && (
                    <span
                      className="w-2 h-2 rounded-full inline-block"
                      style={{ backgroundColor: item.color }}
                    />
                  )}
                  <span className="font-medium text-[12px]">{item.label}</span>
                </div>
              </div>
              {item.badge && (
                <span className="text-[10px] font-mono text-[#8a879c] group-hover:text-[#6d6b80]">
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Section 2: Session & Support/Resistance Levels */}
      <div className="flex flex-col gap-1 pt-1.5 border-t border-[rgba(22,21,40,0.06)]">
        <span className="text-[10px] font-mono uppercase tracking-wider text-[#8a879c] px-1">
          Session & S/R Levels
        </span>
        {structureItems.map((item) => {
          const checked = config[item.key];
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => toggle(item.key)}
              className="flex items-center justify-between px-2 py-1.5 rounded-lg text-xs font-sans text-[#16151f] hover:bg-black/[0.04] transition-colors group"
            >
              <div className="flex items-center gap-2">
                <div
                  className={`w-4 h-4 rounded-md border flex items-center justify-center transition-all ${
                    checked
                      ? 'bg-[#0d9488] border-[#0d9488] text-white shadow-xs'
                      : 'border-[rgba(22,21,40,0.2)] bg-white'
                  }`}
                >
                  {checked && <Check size={11} strokeWidth={3} />}
                </div>
                <div className="flex items-center gap-1.5">
                  {item.color && (
                    <span
                      className="w-2 h-2 rounded-full inline-block"
                      style={{ backgroundColor: item.color }}
                    />
                  )}
                  <span className="font-medium text-[12px]">{item.label}</span>
                </div>
              </div>
              {item.badge && (
                <span className="text-[10px] font-mono text-[#8a879c] group-hover:text-[#6d6b80]">
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Section 3: AI Layers (available on both charts) */}
      <div className="flex flex-col gap-1 pt-1.5 border-t border-[rgba(22,21,40,0.06)]">
        <span className="text-[10px] font-mono uppercase tracking-wider text-[#8a879c] px-1">
          Neural AI Overlays
        </span>
        {aiItems.map((item) => {
          const checked = config[item.key];
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => toggle(item.key)}
              className="flex items-center justify-between px-2 py-1.5 rounded-lg text-xs font-sans text-[#16151f] hover:bg-black/[0.04] transition-colors group"
            >
              <div className="flex items-center gap-2">
                <div
                  className={`w-4 h-4 rounded-md border flex items-center justify-center transition-all ${
                    checked
                      ? 'bg-[#7c4dff] border-[#7c4dff] text-white shadow-xs'
                      : 'border-[rgba(22,21,40,0.2)] bg-white'
                  }`}
                >
                  {checked && <Check size={11} strokeWidth={3} />}
                </div>
                <div className="flex items-center gap-1.5">
                  {item.color && (
                    <span
                      className="w-2 h-2 rounded-full inline-block"
                      style={{ backgroundColor: item.color }}
                    />
                  )}
                  <span className="font-medium text-[12px]">{item.label}</span>
                </div>
              </div>
              {item.badge && (
                <span className="text-[10px] font-mono text-[#8a879c] group-hover:text-[#6d6b80]">
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );

  if (coords && typeof document !== 'undefined' && document.body) {
    return createPortal(panel, document.body);
  }
  return panel;
}
