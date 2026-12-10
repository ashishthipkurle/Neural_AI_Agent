import React from 'react';
import type { PlatformConfig } from './types';

interface StageEmptyStateProps {
  platformConfig: PlatformConfig;
  reduceEffects: boolean;
  onSelectSuggestion: (prompt: string) => void;
}

export const StageEmptyState: React.FC<StageEmptyStateProps> = ({
  platformConfig,
  reduceEffects,
  onSelectSuggestion
}) => {
  return (
    <div
      className="flex-1 p-8 overflow-y-auto no-scrollbar flex flex-col items-center justify-center text-center select-none"
      role="region"
      aria-label="Empty State and Suggestions"
    >
      {/* 132px Glowing Animated Orb */}
      <div className="relative mb-6">
        <div
          className="w-[132px] h-[132px] rounded-full flex items-center justify-center shadow-2xl relative z-10"
          style={{
            background: 'radial-gradient(circle at 35% 35%, var(--cc-primary), var(--cc-violet))',
            boxShadow: '0 0 50px -10px var(--cc-primary)'
          }}
        >
          <svg
            width="42"
            height="42"
            viewBox="0 0 24 24"
            fill="none"
            stroke="#ffffff"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12 19l7-7 3 3-7 7-3-3z" />
            <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" />
            <path d="M2 2l7.586 7.586" />
            <circle cx="11" cy="11" r="2" />
          </svg>
        </div>

        {/* Rotating Dashed Ring */}
        {!reduceEffects && (
          <div
            className="absolute -inset-3.5 rounded-full border-2 border-dashed pointer-events-none"
            style={{
              borderColor: 'rgba(255, 255, 255, 0.22)',
              animation: 'cc-conic-spin 18s linear infinite'
            }}
            aria-hidden="true"
          />
        )}
      </div>

      <h2 className="text-3xl font-bold mb-2 cc-shimmer-title max-w-lg">
        What shall we create?
      </h2>
      <p
        className="text-sm max-w-md mb-8 leading-relaxed font-normal"
        style={{ color: 'var(--cc-muted)' }}
      >
        Pick a platform, shape the voice, then describe your idea. Your{' '}
        <span className="font-semibold" style={{ color: 'var(--cc-text)' }}>
          {platformConfig.label}
        </span>{' '}
        caption, hashtags and image prompt appear here.
      </p>

      {/* Suggestion Chips */}
      <div className="flex flex-wrap items-center justify-center gap-2 max-w-xl">
        {platformConfig.suggestions.map((sug, i) => (
          <button
            key={sug}
            type="button"
            onClick={() => onSelectSuggestion(sug)}
            className={`px-3.5 py-2 rounded-[14px] text-xs font-medium border text-left cc-focus-visible transition-all duration-200 hover:-translate-y-0.5 cc-rise-${Math.min(i, 3)}`}
            style={{
              borderColor: 'var(--cc-line)',
              background: 'var(--cc-card-bg)',
              color: 'var(--cc-text)',
              boxShadow: '0 2px 8px -2px rgba(0, 0, 0, 0.1)'
            }}
          >
            <span className="opacity-60 mr-1.5 text-blue-400">✦</span>
            <span>{sug}</span>
          </button>
        ))}
      </div>
    </div>
  );
};
