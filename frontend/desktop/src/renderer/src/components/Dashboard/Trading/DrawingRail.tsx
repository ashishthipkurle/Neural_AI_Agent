import React, { useState, useRef, KeyboardEvent } from 'react';
import {
  MousePointer,
  TrendingUp,
  Minus,
  AlignEndHorizontal,
  Square,
  PenTool,
  Type,
  Ruler,
  ZoomIn,
  Magnet,
  Lock,
  EyeOff,
  Trash2,
} from 'lucide-react';
import { DrawingTool, TOOL_HINTS } from './drawingTypes';

interface DrawingRailProps {
  activeTool: DrawingTool;
  setActiveTool: (tool: DrawingTool) => void;
  isMagnet: boolean;
  onToggleMagnet: () => void;
  isLocked: boolean;
  onToggleLocked: () => void;
  isHidden: boolean;
  onToggleHidden: () => void;
  onRemoveAll: () => void;
  onShowToast: (message: string) => void;
}

interface ToolDefinition {
  id: DrawingTool;
  label: string;
  icon: React.ReactNode;
}

interface ToggleDefinition {
  id: 'magnet' | 'lock' | 'hide';
  label: string;
  icon: React.ReactNode;
  active: boolean;
  onClick: () => void;
}

export default function DrawingRail({
  activeTool,
  setActiveTool,
  isMagnet,
  onToggleMagnet,
  isLocked,
  onToggleLocked,
  isHidden,
  onToggleHidden,
  onRemoveAll,
  onShowToast,
}: DrawingRailProps) {
  const [hoveredTooltip, setHoveredTooltip] = useState<string | null>(null);
  const [focusedIndex, setFocusedIndex] = useState<number>(0);
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // 1. Primary Drawing Tools (Exactly 1 active, defaults to Cursor)
  const primaryTools: ToolDefinition[] = [
    { id: 'cursor', label: 'Cursor (select, pan)', icon: <MousePointer size={16} /> },
    { id: 'trend', label: 'Trend line', icon: <TrendingUp size={16} /> },
    { id: 'hline', label: 'Horizontal line', icon: <Minus size={16} strokeWidth={2.5} /> },
    { id: 'fib', label: 'Fib retracement', icon: <AlignEndHorizontal size={16} /> },
    { id: 'rect', label: 'Rectangle', icon: <Square size={15} /> },
    { id: 'brush', label: 'Brush freehand', icon: <PenTool size={16} /> },
    { id: 'text', label: 'Text note', icon: <Type size={16} /> },
  ];

  // 2. Measure & Zoom Tools
  const utilityTools: ToolDefinition[] = [
    { id: 'measure', label: 'Measure range', icon: <Ruler size={16} /> },
    { id: 'zoom', label: 'Zoom time range', icon: <ZoomIn size={16} /> },
  ];

  // 3. Toggles & Action
  const toggleTools: ToggleDefinition[] = [
    {
      id: 'magnet',
      label: isMagnet ? 'Magnet snap: ON' : 'Magnet snap: OFF',
      icon: <Magnet size={16} />,
      active: isMagnet,
      onClick: () => {
        onToggleMagnet();
        onShowToast(!isMagnet ? 'Magnet snapping enabled (16px)' : 'Magnet snapping disabled');
      },
    },
    {
      id: 'lock',
      label: isLocked ? 'Lock drawings: ON' : 'Lock drawings: OFF',
      icon: <Lock size={16} />,
      active: isLocked,
      onClick: () => {
        onToggleLocked();
        onShowToast(!isLocked ? 'Drawings locked from editing' : 'Drawings unlocked');
      },
    },
    {
      id: 'hide',
      label: isHidden ? 'Drawings hidden' : 'Drawings visible',
      icon: <EyeOff size={16} />,
      active: isHidden,
      onClick: () => {
        onToggleHidden();
        onShowToast(!isHidden ? 'All drawings hidden' : 'All drawings shown');
      },
    },
  ];

  // Combined buttons list for roving tabindex (13 items total)
  const totalButtonCount = primaryTools.length + utilityTools.length + toggleTools.length + 1; // +1 for Trash

  const handleSelectTool = (tool: DrawingTool) => {
    setActiveTool(tool);
    const hint = TOOL_HINTS[tool];
    if (hint) {
      onShowToast(hint);
    }
  };

  // Keyboard Roving Tabindex Handler
  const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    let nextIndex = focusedIndex;

    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      nextIndex = (focusedIndex + 1) % totalButtonCount;
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      nextIndex = (focusedIndex - 1 + totalButtonCount) % totalButtonCount;
    } else if (e.key === 'Home') {
      e.preventDefault();
      nextIndex = 0;
    } else if (e.key === 'End') {
      e.preventDefault();
      nextIndex = totalButtonCount - 1;
    } else {
      return;
    }

    setFocusedIndex(nextIndex);
    buttonRefs.current[nextIndex]?.focus();
  };

  let currentIndexTracker = 0;

  return (
    <aside
      role="toolbar"
      aria-label="Chart drawing tools"
      onKeyDown={handleKeyDown}
      className="w-11 min-w-[44px] glass-surface rounded-[18px] border border-[rgba(22,21,40,0.08)] shadow-glass py-2 px-1 flex flex-col items-center justify-between z-20 select-none overflow-visible max-sm:w-full max-sm:h-11 max-sm:flex-row max-sm:overflow-x-auto"
    >
      {/* Group 1: Tools 1-7 */}
      <div className="flex flex-col max-sm:flex-row items-center gap-1 w-full">
        {primaryTools.map((tool) => {
          const index = currentIndexTracker++;
          const isActive = activeTool === tool.id;
          const isFocused = focusedIndex === index;

          return (
            <div key={tool.id} className="relative group">
              <button
                ref={(el) => (buttonRefs.current[index] = el)}
                tabIndex={isFocused ? 0 : -1}
                onClick={() => handleSelectTool(tool.id)}
                onFocus={() => {
                  setFocusedIndex(index);
                  setHoveredTooltip(tool.label);
                }}
                onBlur={() => setHoveredTooltip(null)}
                onMouseEnter={() => setHoveredTooltip(tool.label)}
                onMouseLeave={() => setHoveredTooltip(null)}
                aria-label={tool.label}
                aria-pressed={isActive}
                className={`w-9 h-9 rounded-xl flex items-center justify-center transition-all ${
                  isActive
                    ? 'bg-sky-50 text-[#0369a1] ring-1.5 ring-sky-300 shadow-xs scale-[1.02]'
                    : 'text-[#6d6b80] hover:text-[#16151f] hover:bg-black/[0.04]'
                }`}
              >
                {tool.icon}
              </button>

              {hoveredTooltip === tool.label && (
                <div className="absolute left-11 top-1/2 -translate-y-1/2 z-50 pointer-events-none px-2.5 py-1 rounded-md bg-[#16151f] text-white text-[11px] font-sans font-medium whitespace-nowrap shadow-md max-sm:hidden animate-in fade-in zoom-in-95 duration-150">
                  {tool.label}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Divider */}
      <div className="w-6 h-px bg-[rgba(22,21,40,0.1)] my-1 max-sm:hidden" />

      {/* Group 2: Tools 8-9 (Measure, Zoom) */}
      <div className="flex flex-col max-sm:flex-row items-center gap-1 w-full">
        {utilityTools.map((tool) => {
          const index = currentIndexTracker++;
          const isActive = activeTool === tool.id;
          const isFocused = focusedIndex === index;

          return (
            <div key={tool.id} className="relative group">
              <button
                ref={(el) => (buttonRefs.current[index] = el)}
                tabIndex={isFocused ? 0 : -1}
                onClick={() => handleSelectTool(tool.id)}
                onFocus={() => {
                  setFocusedIndex(index);
                  setHoveredTooltip(tool.label);
                }}
                onBlur={() => setHoveredTooltip(null)}
                onMouseEnter={() => setHoveredTooltip(tool.label)}
                onMouseLeave={() => setHoveredTooltip(null)}
                aria-label={tool.label}
                aria-pressed={isActive}
                className={`w-9 h-9 rounded-xl flex items-center justify-center transition-all ${
                  isActive
                    ? 'bg-sky-50 text-[#0369a1] ring-1.5 ring-sky-300 shadow-xs scale-[1.02]'
                    : 'text-[#6d6b80] hover:text-[#16151f] hover:bg-black/[0.04]'
                }`}
              >
                {tool.icon}
              </button>

              {hoveredTooltip === tool.label && (
                <div className="absolute left-11 top-1/2 -translate-y-1/2 z-50 pointer-events-none px-2.5 py-1 rounded-md bg-[#16151f] text-white text-[11px] font-sans font-medium whitespace-nowrap shadow-md max-sm:hidden animate-in fade-in zoom-in-95 duration-150">
                  {tool.label}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Divider */}
      <div className="w-6 h-px bg-[rgba(22,21,40,0.1)] my-1 max-sm:hidden" />

      {/* Group 3: Toggles 10-12 & Action 13 (Magnet, Lock, Hide, Remove all) */}
      <div className="flex flex-col max-sm:flex-row items-center gap-1 w-full">
        {toggleTools.map((toggle) => {
          const index = currentIndexTracker++;
          const isFocused = focusedIndex === index;

          return (
            <div key={toggle.id} className="relative group">
              <button
                ref={(el) => (buttonRefs.current[index] = el)}
                tabIndex={isFocused ? 0 : -1}
                onClick={toggle.onClick}
                onFocus={() => {
                  setFocusedIndex(index);
                  setHoveredTooltip(toggle.label);
                }}
                onBlur={() => setHoveredTooltip(null)}
                onMouseEnter={() => setHoveredTooltip(toggle.label)}
                onMouseLeave={() => setHoveredTooltip(null)}
                aria-label={toggle.label}
                aria-pressed={toggle.active}
                className={`w-9 h-9 rounded-xl flex items-center justify-center transition-all ${
                  toggle.active
                    ? 'bg-sky-50 text-[#0369a1] ring-1.5 ring-sky-300 shadow-xs'
                    : 'text-[#6d6b80] hover:text-[#16151f] hover:bg-black/[0.04]'
                }`}
              >
                {toggle.icon}
              </button>

              {hoveredTooltip === toggle.label && (
                <div className="absolute left-11 top-1/2 -translate-y-1/2 z-50 pointer-events-none px-2.5 py-1 rounded-md bg-[#16151f] text-white text-[11px] font-sans font-medium whitespace-nowrap shadow-md max-sm:hidden animate-in fade-in zoom-in-95 duration-150">
                  {toggle.label}
                </div>
              )}
            </div>
          );
        })}

        {/* 13. Remove All Action */}
        {(() => {
          const index = currentIndexTracker++;
          const isFocused = focusedIndex === index;
          const label = 'Remove all drawings';

          return (
            <div className="relative group">
              <button
                ref={(el) => (buttonRefs.current[index] = el)}
                tabIndex={isFocused ? 0 : -1}
                onClick={onRemoveAll}
                onFocus={() => {
                  setFocusedIndex(index);
                  setHoveredTooltip(label);
                }}
                onBlur={() => setHoveredTooltip(null)}
                onMouseEnter={() => setHoveredTooltip(label)}
                onMouseLeave={() => setHoveredTooltip(null)}
                aria-label={label}
                className="w-9 h-9 rounded-xl flex items-center justify-center text-[#6d6b80] hover:text-rose-600 hover:bg-rose-50 transition-all active:scale-95"
              >
                <Trash2 size={16} />
              </button>

              {hoveredTooltip === label && (
                <div className="absolute left-11 top-1/2 -translate-y-1/2 z-50 pointer-events-none px-2.5 py-1 rounded-md bg-[#16151f] text-white text-[11px] font-sans font-medium whitespace-nowrap shadow-md max-sm:hidden animate-in fade-in zoom-in-95 duration-150">
                  {label}
                </div>
              )}
            </div>
          );
        })()}
      </div>
    </aside>
  );
}
