import React, { useState } from 'react';
import { ChevronLeft, ChevronRight, AlertCircle, RefreshCw } from 'lucide-react';
import { PLATFORMS_CONFIG } from './platformConfig';
import { StageEmptyState } from './StageEmptyState';
import { StageGeneratingState } from './StageGeneratingState';
import { InstagramCard } from './PlatformResultCards/InstagramCard';
import { LinkedInCard } from './PlatformResultCards/LinkedInCard';
import { TwitterThreadCard } from './PlatformResultCards/TwitterThreadCard';
import { YouTubeScriptCard } from './PlatformResultCards/YouTubeScriptCard';
import { BlogPostCard } from './PlatformResultCards/BlogPostCard';
import { EmailClientCard } from './PlatformResultCards/EmailClientCard';
import type {
  PlatformId,
  GenerationStatus,
  GenerationVersion
} from './types';

interface ContentCreatorStageProps {
  platform: PlatformId;
  status: GenerationStatus;
  versions: GenerationVersion[];
  activeVersionIndex: number;
  reduceEffects: boolean;
  onSelectVersion: (index: number) => void;
  onSelectSuggestion: (prompt: string) => void;
  onRegenerate: () => void;
  errorMessage?: string;
}

export const ContentCreatorStage: React.FC<ContentCreatorStageProps> = ({
  platform,
  status,
  versions,
  activeVersionIndex,
  reduceEffects,
  onSelectVersion,
  onSelectSuggestion,
  onRegenerate,
  errorMessage
}) => {
  const [activeTabIdx, setActiveTabIdx] = useState(0);

  // Reset active tab index whenever platform changes
  React.useEffect(() => {
    setActiveTabIdx(0);
  }, [platform]);

  const activePlatformConfig = PLATFORMS_CONFIG[platform];
  const currentVersion = versions[activeVersionIndex];
  const charCount = currentVersion ? currentVersion.characterCount : 0;
  const maxChars = activePlatformConfig.maxChars;

  return (
    <section
      className="flex-1 cc-glass-panel flex flex-col overflow-hidden cc-rise-2 min-h-0 relative z-10"
      aria-label="Content Preview and Output Canvas"
    >
      {/* 1. Stage Header Strip (56px) */}
      <div
        className="h-14 px-6 shrink-0 flex items-center justify-between border-b select-none"
        style={{ borderColor: 'var(--cc-line)' }}
      >
        <div className="flex items-center gap-3">
          <span
            className="text-[11px] font-semibold tracking-[0.14em] uppercase"
            style={{ color: 'var(--cc-muted)' }}
          >
            {activePlatformConfig.label} PREVIEW
          </span>

          {/* Status Badge */}
          <div
            className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-semibold font-mono tracking-wider shadow-sm"
            style={{
              background:
                status === 'generating'
                  ? 'rgba(59, 108, 240, 0.15)'
                  : status === 'error'
                  ? 'rgba(239, 68, 68, 0.15)'
                  : 'var(--cc-ready-bg)',
              color:
                status === 'generating'
                  ? 'var(--cc-primary)'
                  : status === 'error'
                  ? '#ef4444'
                  : 'var(--cc-ready-text)'
            }}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                status === 'generating'
                  ? 'bg-[var(--cc-primary)] animate-ping'
                  : status === 'error'
                  ? 'bg-red-500'
                  : 'bg-[var(--cc-ready-green)] cc-ready-ping'
              }`}
            />
            <span>
              {status === 'generating'
                ? 'WRITING'
                : status === 'error'
                ? 'ERROR'
                : 'READY'}
            </span>
          </div>
        </div>

        {/* Dynamic Platform Tabs */}
        <div className="flex items-center gap-1">
          {activePlatformConfig.tabs.map((tab, idx) => {
            const isTabActive = activeTabIdx === idx;
            return (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveTabIdx(idx)}
                className={`px-3 py-1 rounded-[10px] text-xs font-medium transition-colors ${
                  isTabActive
                    ? 'font-semibold shadow-sm'
                    : 'hover:opacity-100 opacity-60'
                }`}
                style={{
                  background: isTabActive ? 'var(--cc-card-hover-bg)' : 'transparent',
                  color: isTabActive ? 'var(--cc-text)' : 'var(--cc-muted)',
                  border: isTabActive ? '1px solid var(--cc-line)' : '1px solid transparent'
                }}
              >
                {tab}
              </button>
            );
          })}
        </div>

        {/* Version Switcher & Character Limits */}
        <div className="flex items-center gap-3">
          {/* Character meter */}
          {currentVersion && maxChars && (
            <div
              className={`text-[11px] font-mono px-2 py-0.5 rounded-md ${
                charCount > maxChars
                  ? 'text-red-400 bg-red-500/10'
                  : 'opacity-70'
              }`}
              style={{ color: charCount > maxChars ? '#ef4444' : 'var(--cc-muted)' }}
              title={`Character budget for ${activePlatformConfig.label}`}
            >
              <span>{charCount.toLocaleString()}</span>
              <span className="opacity-50"> / </span>
              <span>{maxChars.toLocaleString()} chars</span>
            </div>
          )}

          {/* Version Switcher Buttons */}
          {versions.length > 1 && (
            <div
              className="flex items-center gap-1 p-0.5 rounded-xl border select-none"
              style={{
                borderColor: 'var(--cc-line)',
                background: 'rgba(0, 0, 0, 0.12)'
              }}
              role="group"
              aria-label="Generation Versions"
            >
              <button
                type="button"
                disabled={activeVersionIndex === 0}
                onClick={() => onSelectVersion(Math.max(0, activeVersionIndex - 1))}
                className="p-1 rounded-lg opacity-70 hover:opacity-100 disabled:opacity-20 disabled:pointer-events-none transition"
                style={{ color: 'var(--cc-text)' }}
                aria-label="Previous version"
              >
                <ChevronLeft size={14} />
              </button>

              <div className="flex items-center gap-0.5 px-1">
                {versions.map((v, i) => (
                  <button
                    key={v.version}
                    type="button"
                    onClick={() => onSelectVersion(i)}
                    className={`px-2 py-0.5 rounded-[7px] text-[11px] font-mono font-semibold transition ${
                      activeVersionIndex === i
                        ? 'bg-[var(--cc-primary)] text-white shadow-sm'
                        : 'text-[var(--cc-muted)] hover:text-[var(--cc-text)]'
                    }`}
                  >
                    v{v.version}
                  </button>
                ))}
              </div>

              <button
                type="button"
                disabled={activeVersionIndex === versions.length - 1}
                onClick={() =>
                  onSelectVersion(Math.min(versions.length - 1, activeVersionIndex + 1))
                }
                className="p-1 rounded-lg opacity-70 hover:opacity-100 disabled:opacity-20 disabled:pointer-events-none transition"
                style={{ color: 'var(--cc-text)' }}
                aria-label="Next version"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 2. Stage Body */}
      <div className="flex-1 p-6 lg:p-8 overflow-y-auto no-scrollbar flex flex-col items-center">
        {status === 'generating' ? (
          <StageGeneratingState platformLabel={activePlatformConfig.label} />
        ) : status === 'error' ? (
          /* Error State Card */
          <div
            className="my-auto max-w-md p-6 rounded-[22px] border flex flex-col items-center text-center gap-3 shadow-xl"
            style={{
              borderColor: 'rgba(239, 68, 68, 0.3)',
              background: 'rgba(239, 68, 68, 0.05)',
              boxShadow: 'var(--cc-glass-shadow)'
            }}
          >
            <div className="w-12 h-12 rounded-full bg-red-500/15 flex items-center justify-center text-red-400">
              <AlertCircle size={24} />
            </div>
            <h3 className="text-base font-bold" style={{ color: 'var(--cc-text)' }}>
              Generation Failed
            </h3>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--cc-muted)' }}>
              {errorMessage || 'Unable to complete content synthesis. Check prompt parameters or retry.'}
            </p>
            <button
              type="button"
              onClick={onRegenerate}
              className="mt-2 px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition hover:opacity-90 active:scale-95"
              style={{
                background: 'var(--cc-primary-btn-bg)',
                color: '#ffffff'
              }}
            >
              <RefreshCw size={13} />
              <span>Retry Generation</span>
            </button>
          </div>
        ) : versions.length === 0 ? (
          <StageEmptyState
            platformConfig={activePlatformConfig}
            reduceEffects={reduceEffects}
            onSelectSuggestion={onSelectSuggestion}
          />
        ) : currentVersion ? (
          /* Platform-Specific Preview Card */
          <div className="w-full flex-1 flex flex-col justify-center py-2">
            {platform === 'instagram' && (
              <InstagramCard version={currentVersion} activeTabIdx={activeTabIdx} />
            )}
            {platform === 'linkedin' && (
              <LinkedInCard version={currentVersion} activeTabIdx={activeTabIdx} />
            )}
            {platform === 'twitter' && (
              <TwitterThreadCard version={currentVersion} activeTabIdx={activeTabIdx} />
            )}
            {platform === 'youtube' && (
              <YouTubeScriptCard version={currentVersion} activeTabIdx={activeTabIdx} />
            )}
            {platform === 'blog' && (
              <BlogPostCard version={currentVersion} activeTabIdx={activeTabIdx} />
            )}
            {platform === 'email' && (
              <EmailClientCard version={currentVersion} activeTabIdx={activeTabIdx} />
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
};
