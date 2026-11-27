import React, { useRef, useEffect } from 'react';
import { ArrowUp, Square } from 'lucide-react';
import { PlatformIcon } from './PlatformIcon';
import type { PlatformId } from './types';

interface ContentCreatorComposerProps {
  platform: PlatformId;
  platformLabel: string;
  placeholder: string;
  prompt: string;
  onChangePrompt: (value: string) => void;
  onGenerate: () => void;
  onStop: () => void;
  isGenerating: boolean;
  reduceEffects: boolean;
  disabled?: boolean;
}

export const ContentCreatorComposer: React.FC<ContentCreatorComposerProps> = ({
  platform,
  platformLabel,
  placeholder,
  prompt,
  onChangePrompt,
  onGenerate,
  onStop,
  isGenerating,
  reduceEffects,
  disabled = false
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Auto-grow textarea height (min 24px, max 110px)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const computedHeight = Math.min(Math.max(el.scrollHeight, 24), 110);
    el.style.height = `${computedHeight}px`;
  }, [prompt]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!isGenerating && prompt.trim() && !disabled) {
        onGenerate();
      }
    }
  };

  const handleButtonClick = () => {
    if (isGenerating) {
      onStop();
    } else if (prompt.trim() && !disabled) {
      onGenerate();
    }
  };

  return (
    <footer
      className="h-28 px-7 flex items-center justify-center shrink-0 relative z-20 cc-rise-3"
      role="region"
      aria-label="Content Prompt Composer"
    >
      <div className="w-full flex flex-col items-center gap-1.5 max-w-4xl">
        <div
          className="w-full min-h-[64px] rounded-[24px] px-3.5 py-2 flex items-center gap-3 border transition-all duration-200 focus-within:border-[rgba(22,21,40,0.22)] focus-within:shadow-[0_8px_32px_-4px_rgba(22,21,40,0.12)]"
          style={{
            background: 'var(--cc-glass-fill)',
            borderColor: 'var(--cc-line)',
            boxShadow: 'var(--cc-glass-inset), var(--cc-glass-shadow)',
            backdropFilter: reduceEffects ? 'none' : 'blur(22px)',
            WebkitBackdropFilter: reduceEffects ? 'none' : 'blur(22px)'
          }}
        >
          {/* Active Platform Pill Tag */}
          <div
            className="h-9 px-3.5 rounded-full text-xs font-semibold flex items-center gap-2 shrink-0 select-none shadow-xs"
            style={{
              background: 'var(--cc-primary-btn-bg)',
              color: 'var(--cc-primary-btn-text)'
            }}
            title={`Active Platform: ${platformLabel}`}
          >
            <PlatformIcon platform={platform} size={15} />
            <span className="tracking-wide">{platformLabel}</span>
          </div>

          {/* Auto-growing Textarea */}
          <textarea
            ref={textareaRef}
            rows={1}
            value={prompt}
            onChange={(e) => onChangePrompt(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            disabled={disabled}
            aria-label={`Prompt input for ${platformLabel}`}
            className="flex-1 bg-transparent border-0 border-none outline-none focus:outline-none focus:ring-0 focus-visible:outline-none resize-none text-sm leading-relaxed overflow-y-auto no-scrollbar font-normal transition-colors !outline-none !shadow-none"
            style={{
              color: 'var(--cc-text)',
              maxHeight: '110px',
              minHeight: '24px',
              outline: 'none',
              border: 'none',
              boxShadow: 'none'
            }}
          />

          {/* Sleek Circular Action Button */}
          <button
            type="button"
            onClick={handleButtonClick}
            disabled={(!isGenerating && !prompt.trim()) || disabled}
            aria-label={
              isGenerating
                ? 'Stop generating content'
                : `Generate ${platformLabel} content (Enter)`
            }
            title={
              isGenerating
                ? 'Stop generation'
                : 'Generate content (Enter)'
            }
            className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 transition-all duration-200 ${
              isGenerating
                ? 'hover:scale-105 active:scale-95'
                : 'hover:scale-105 active:scale-95 disabled:opacity-30 disabled:pointer-events-none'
            }`}
            style={{
              background: isGenerating
                ? 'linear-gradient(135deg, #ef4444, #dc2626)'
                : 'var(--cc-primary-btn-bg)',
              color: '#ffffff',
              boxShadow: isGenerating
                ? '0 0 20px -3px rgba(239, 68, 68, 0.6)'
                : 'var(--cc-primary-btn-shadow)'
            }}
          >
            {isGenerating ? (
              <Square size={14} fill="currentColor" stroke="none" />
            ) : (
              <ArrowUp size={18} strokeWidth={2.4} />
            )}
          </button>
        </div>

        {/* Keyboard shortcut hint */}
        <div
          className="text-[11px] select-none flex items-center gap-2"
          style={{ color: 'var(--cc-muted)' }}
        >
          <span>
            <kbd className="px-1.5 py-0.5 rounded font-mono text-[10px] bg-white/5 border border-white/10">Enter</kbd> to generate
          </span>
          <span>·</span>
          <span>
            <kbd className="px-1.5 py-0.5 rounded font-mono text-[10px] bg-white/5 border border-white/10">Shift + Enter</kbd> for a new line
          </span>
        </div>
      </div>
    </footer>
  );
};
