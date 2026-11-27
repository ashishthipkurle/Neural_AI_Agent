import React from 'react';
import {
  PenTool,
  RotateCw,
  Copy,
  Check,
  X,
  Sun,
  Moon,
  Sparkles,
  Zap,
  ZapOff
} from 'lucide-react';

interface ContentCreatorHeaderProps {
  theme: 'dark' | 'light';
  reduceEffects: boolean;
  canRegenerate: boolean;
  canCopy: boolean;
  isCopied: boolean;
  isGenerating: boolean;
  onToggleTheme: () => void;
  onToggleReduceEffects: () => void;
  onRegenerate: () => void;
  onCopy: () => void;
  onClose: () => void;
}

export const ContentCreatorHeader: React.FC<ContentCreatorHeaderProps> = ({
  theme,
  reduceEffects,
  canRegenerate,
  canCopy,
  isCopied,
  isGenerating,
  onToggleTheme,
  onToggleReduceEffects,
  onRegenerate,
  onCopy,
  onClose
}) => {
  return (
    <header
      className="h-[84px] w-full shrink-0 flex items-center justify-between px-7 border-b select-none cc-rise-0 z-20 relative drag-region"
      style={{
        borderColor: 'var(--cc-line)'
      }}
      role="banner"
    >
      {/* Left: 46px Logo tile + Title & Subtitle */}
      <div className="flex items-center gap-4 no-drag">
        {/* 46px Logo Tile with gradient and pulse */}
        <div
          className={`w-[46px] h-[46px] rounded-[15px] flex items-center justify-center shrink-0 shadow-md ${
            reduceEffects ? '' : 'cc-logo-pulse'
          }`}
          style={{
            background: 'linear-gradient(135deg, var(--cc-primary), var(--cc-violet))'
          }}
          aria-hidden="true"
        >
          <PenTool size={22} className="text-white" strokeWidth={1.8} />
        </div>

        <div>
          <h1 className="cc-shimmer-title tracking-tight leading-none mb-1">
            Vani
          </h1>
          <p
            className="text-[13px] leading-tight"
            style={{ color: 'var(--cc-muted)' }}
          >
            Generate posts, articles, scripts, and image prompts
          </p>
        </div>
      </div>

      {/* Right: Controls & Actions */}
      <div className="flex items-center gap-2.5 no-drag">
        {/* Reduce Effects Toggle */}
        <button
          type="button"
          onClick={onToggleReduceEffects}
          className="h-10 px-3 rounded-[12px] flex items-center gap-1.5 text-xs font-medium border cc-focus-visible transition-colors"
          style={{
            background: reduceEffects ? 'var(--cc-primary-btn-bg)' : 'transparent',
            color: reduceEffects ? '#ffffff' : 'var(--cc-muted)',
            borderColor: reduceEffects ? 'transparent' : 'var(--cc-line)'
          }}
          title={reduceEffects ? 'Effects reduced (no blur/aurora). Click to enable.' : 'Click to reduce blur and ambient motion'}
          aria-pressed={reduceEffects}
          aria-label="Toggle visual effects reduction"
        >
          {reduceEffects ? <ZapOff size={14} strokeWidth={1.8} /> : <Zap size={14} strokeWidth={1.8} />}
          <span className="hidden sm:inline text-[11px]">
            {reduceEffects ? 'Reduced' : 'Effects'}
          </span>
        </button>

        {/* Theme Toggle (Light / Dark) */}
        <button
          type="button"
          onClick={onToggleTheme}
          className="h-10 w-10 rounded-[12px] flex items-center justify-center border cc-focus-visible transition-colors hover:bg-white/[0.08]"
          style={{
            borderColor: 'var(--cc-line)',
            color: 'var(--cc-muted)'
          }}
          title={`Switch to ${theme === 'dark' ? 'Light' : 'Dark'} theme`}
          aria-label={`Switch to ${theme === 'dark' ? 'Light' : 'Dark'} theme`}
        >
          {theme === 'dark' ? (
            <Sun size={17} strokeWidth={1.8} className="text-amber-300" />
          ) : (
            <Moon size={17} strokeWidth={1.8} className="text-violet-600" />
          )}
        </button>

        {/* Regenerate Button (Ghost, icon rotates 180 on hover) */}
        <button
          type="button"
          onClick={onRegenerate}
          disabled={!canRegenerate || isGenerating}
          className="group h-10 px-4 rounded-[12px] flex items-center gap-2 text-xs font-medium border cc-focus-visible transition-all disabled:opacity-40 disabled:pointer-events-none hover:bg-white/[0.06]"
          style={{
            borderColor: 'var(--cc-line)',
            color: 'var(--cc-text)'
          }}
          title="Regenerate new variation (seed change)"
          aria-label="Regenerate content"
        >
          <RotateCw
            size={14}
            strokeWidth={1.8}
            className="transition-transform duration-300 group-hover:rotate-180"
          />
          <span>Regenerate</span>
        </button>

        {/* Copy Button (Primary Gradient) */}
        <button
          type="button"
          onClick={onCopy}
          disabled={!canCopy || isGenerating}
          className="h-10 px-4 rounded-[12px] flex items-center gap-2 text-xs font-semibold cc-focus-visible transition-all disabled:opacity-40 disabled:pointer-events-none hover:opacity-95 active:scale-[0.98]"
          style={{
            background: isCopied ? 'var(--cc-ready-green)' : 'var(--cc-primary-btn-bg)',
            color: isCopied ? '#060811' : 'var(--cc-primary-btn-text)',
            boxShadow: isCopied ? '0 0 16px var(--cc-ready-green)' : 'var(--cc-primary-btn-shadow)'
          }}
          title="Copy current active section"
          aria-label={isCopied ? 'Copied to clipboard' : 'Copy to clipboard'}
        >
          {isCopied ? (
            <>
              <Check size={14} strokeWidth={2.2} />
              <span>Copied!</span>
            </>
          ) : (
            <>
              <Copy size={14} strokeWidth={1.8} />
              <span>Copy</span>
            </>
          )}
        </button>

        {/* Close Button (40px icon button) */}
        <button
          type="button"
          onClick={onClose}
          className="h-10 w-10 rounded-[12px] flex items-center justify-center border cc-focus-visible transition-colors hover:bg-red-500/10 hover:text-red-400"
          style={{
            borderColor: 'var(--cc-line)',
            color: 'var(--cc-muted)'
          }}
          title="Close Content Creator (Esc)"
          aria-label="Close Content Creator"
        >
          <X size={18} strokeWidth={1.8} />
        </button>
      </div>
    </header>
  );
};
