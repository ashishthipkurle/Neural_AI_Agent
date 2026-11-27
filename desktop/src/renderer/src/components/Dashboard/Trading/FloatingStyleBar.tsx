import React from 'react';
import { Trash2 } from 'lucide-react';
import { Drawing, STYLE_COLORS } from './drawingTypes';

interface FloatingStyleBarProps {
  selectedDrawing: Drawing;
  onUpdateColor: (color: string) => void;
  onToggleDashed: () => void;
  onDelete: () => void;
}

export default function FloatingStyleBar({
  selectedDrawing,
  onUpdateColor,
  onToggleDashed,
  onDelete,
}: FloatingStyleBarProps) {
  return (
    <div
      role="toolbar"
      aria-label="Drawing style tools"
      className="absolute top-3 left-1/2 -translate-x-1/2 z-30 px-3 py-1.5 rounded-full bg-white/90 backdrop-blur-md border border-[rgba(22,21,40,0.12)] shadow-glass flex items-center gap-2 animate-in fade-in slide-in-from-top-2 duration-150 select-none"
    >
      {/* 6 Colors */}
      <div className="flex items-center gap-1.5" role="group" aria-label="Line colors">
        {STYLE_COLORS.map((color) => {
          const isSelected = selectedDrawing.color.toLowerCase() === color.toLowerCase();
          return (
            <button
              key={color}
              type="button"
              onClick={() => onUpdateColor(color)}
              aria-label={`Color ${color}`}
              aria-pressed={isSelected}
              className={`w-4 h-4 rounded-full transition-transform ${
                isSelected
                  ? 'ring-2 ring-sky-500 scale-125 shadow-xs'
                  : 'hover:scale-110 opacity-80 hover:opacity-100'
              }`}
              style={{
                backgroundColor: color,
                border: '1px solid rgba(22, 21, 40, 0.15)',
              }}
            />
          );
        })}
      </div>

      <div className="w-px h-3.5 bg-[rgba(22,21,40,0.12)] mx-0.5" />

      {/* Dashed Line Toggle */}
      <button
        type="button"
        onClick={onToggleDashed}
        aria-label="Toggle dashed stroke"
        aria-pressed={selectedDrawing.dashed}
        className={`px-2 py-0.5 rounded text-[11px] font-mono tracking-tight transition-colors ${
          selectedDrawing.dashed
            ? 'bg-sky-100 text-[#0369a1] font-semibold'
            : 'text-[#6d6b80] hover:text-[#16151f] hover:bg-black/[0.04]'
        }`}
      >
        Dashed
      </button>

      <div className="w-px h-3.5 bg-[rgba(22,21,40,0.12)] mx-0.5" />

      {/* Delete Drawing Button */}
      <button
        type="button"
        onClick={onDelete}
        aria-label="Delete selected drawing"
        className="p-1 rounded text-[#6d6b80] hover:text-rose-600 hover:bg-rose-50 transition-colors"
      >
        <Trash2 size={13} />
      </button>
    </div>
  );
}
