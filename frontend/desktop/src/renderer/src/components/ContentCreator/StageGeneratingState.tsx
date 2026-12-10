import React from 'react';
import { Loader2 } from 'lucide-react';

interface StageGeneratingStateProps {
  platformLabel: string;
}

export const StageGeneratingState: React.FC<StageGeneratingStateProps> = ({
  platformLabel
}) => {
  return (
    <div
      className="flex-1 p-8 overflow-y-auto no-scrollbar flex flex-col items-center justify-center max-w-2xl mx-auto w-full select-none"
      role="status"
      aria-live="polite"
      aria-label={`Generating ${platformLabel} content`}
    >
      {/* Writing Status Pill */}
      <div
        className="mb-8 px-4 py-1.5 rounded-full text-xs font-semibold font-mono tracking-wide flex items-center gap-2.5 shadow-md"
        style={{
          background: 'rgba(59, 108, 240, 0.15)',
          color: 'var(--cc-primary)',
          border: '1px solid rgba(59, 108, 240, 0.3)'
        }}
      >
        <Loader2 size={14} className="animate-spin text-[var(--cc-primary)]" />
        <span>Synthesizing {platformLabel} voice & structure…</span>
        <span className="cc-caret" />
      </div>

      {/* Realistic Skeleton Card */}
      <div
        className="w-full rounded-[20px] p-6 border space-y-5"
        style={{
          borderColor: 'var(--cc-line)',
          background: 'var(--cc-card-bg)',
          boxShadow: 'var(--cc-glass-shadow)'
        }}
      >
        {/* Author Header Row */}
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full cc-skeleton shrink-0" />
          <div className="space-y-1.5 flex-1">
            <div className="w-32 h-3.5 cc-skeleton" />
            <div className="w-20 h-2.5 cc-skeleton" />
          </div>
          <div className="w-6 h-6 rounded-md cc-skeleton" />
        </div>

        {/* Content Lines */}
        <div className="space-y-2.5 pt-2">
          <div className="w-full h-4 cc-skeleton" />
          <div className="w-[92%] h-4 cc-skeleton" />
          <div className="w-[85%] h-4 cc-skeleton" />
          <div className="w-[60%] h-4 cc-skeleton" />
        </div>

        {/* Secondary Paragraph Lines */}
        <div className="space-y-2.5 pt-2">
          <div className="w-[96%] h-3.5 cc-skeleton" />
          <div className="w-[88%] h-3.5 cc-skeleton" />
          <div className="w-[72%] h-3.5 cc-skeleton" />
        </div>

        {/* Hashtags Skeleton Chips */}
        <div className="flex flex-wrap gap-2 pt-3">
          <div className="w-16 h-6 rounded-full cc-skeleton" />
          <div className="w-20 h-6 rounded-full cc-skeleton" />
          <div className="w-14 h-6 rounded-full cc-skeleton" />
          <div className="w-24 h-6 rounded-full cc-skeleton" />
        </div>
      </div>
    </div>
  );
};
