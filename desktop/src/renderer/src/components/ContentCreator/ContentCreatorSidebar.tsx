import React, { useRef } from 'react';
import { Clock, Pin, Trash2, X } from 'lucide-react';
import { PlatformIcon } from './PlatformIcon';
import { PLATFORMS_CONFIG, TONE_OPTIONS, LENGTH_OPTIONS, STYLE_OPTIONS } from './platformConfig';
import type {
  PlatformId,
  ToneOption,
  LengthOption,
  StyleOption,
  RecentItem
} from './types';

interface ContentCreatorSidebarProps {
  platform: PlatformId;
  tone: ToneOption;
  length: LengthOption;
  style: StyleOption;
  recents: RecentItem[];
  reduceEffects: boolean;
  onSelectPlatform: (platform: PlatformId) => void;
  onSelectTone: (tone: ToneOption) => void;
  onSelectLength: (length: LengthOption) => void;
  onSelectStyle: (style: StyleOption) => void;
  onSelectRecent: (item: RecentItem) => void;
  onTogglePinRecent: (id: string, e: React.MouseEvent) => void;
  onDeleteRecent: (id: string, e: React.MouseEvent) => void;
  onClearRecents: () => void;
}

function formatRelativeTime(timestamp: number): string {
  const now = Date.now();
  const diffSec = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays}d ago`;
  const date = new Date(timestamp);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export const ContentCreatorSidebar: React.FC<ContentCreatorSidebarProps> = ({
  platform,
  tone,
  length,
  style,
  recents,
  reduceEffects,
  onSelectPlatform,
  onSelectTone,
  onSelectLength,
  onSelectStyle,
  onSelectRecent,
  onTogglePinRecent,
  onDeleteRecent,
  onClearRecents
}) => {
  const platformButtonsRef = useRef<(HTMLButtonElement | null)[]>([]);
  const toneButtonsRef = useRef<(HTMLButtonElement | null)[]>([]);
  const lengthButtonsRef = useRef<(HTMLButtonElement | null)[]>([]);
  const styleButtonsRef = useRef<(HTMLButtonElement | null)[]>([]);

  const platformsList = Object.keys(PLATFORMS_CONFIG) as PlatformId[];
  const activeLengthIndex = LENGTH_OPTIONS.indexOf(length);

  // 2D Roving Tabindex for Platform Grid (2 columns x 3 rows)
  const handlePlatformKeyDown = (e: React.KeyboardEvent, index: number) => {
    let nextIndex = index;
    const total = platformsList.length;

    switch (e.key) {
      case 'ArrowRight':
        nextIndex = (index + 1) % total;
        break;
      case 'ArrowLeft':
        nextIndex = (index - 1 + total) % total;
        break;
      case 'ArrowDown':
        nextIndex = (index + 2) % total;
        break;
      case 'ArrowUp':
        nextIndex = (index - 2 + total) % total;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = total - 1;
        break;
      default:
        return;
    }

    e.preventDefault();
    const nextPlatform = platformsList[nextIndex];
    onSelectPlatform(nextPlatform);
    platformButtonsRef.current[nextIndex]?.focus();
  };

  // 1D Roving Tabindex for Tone chips
  const handleToneKeyDown = (e: React.KeyboardEvent, index: number) => {
    let nextIndex = index;
    const total = TONE_OPTIONS.length;

    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        nextIndex = (index + 1) % total;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        nextIndex = (index - 1 + total) % total;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = total - 1;
        break;
      default:
        return;
    }

    e.preventDefault();
    const nextTone = TONE_OPTIONS[nextIndex];
    onSelectTone(nextTone);
    toneButtonsRef.current[nextIndex]?.focus();
  };

  // 1D Roving Tabindex for Length segmented control
  const handleLengthKeyDown = (e: React.KeyboardEvent, index: number) => {
    let nextIndex = index;
    const total = LENGTH_OPTIONS.length;

    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        nextIndex = (index + 1) % total;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        nextIndex = (index - 1 + total) % total;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = total - 1;
        break;
      default:
        return;
    }

    e.preventDefault();
    const nextLength = LENGTH_OPTIONS[nextIndex];
    onSelectLength(nextLength);
    lengthButtonsRef.current[nextIndex]?.focus();
  };

  // 1D Roving Tabindex for Style chips
  const handleStyleKeyDown = (e: React.KeyboardEvent, index: number) => {
    let nextIndex = index;
    const total = STYLE_OPTIONS.length;

    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        nextIndex = (index + 1) % total;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        nextIndex = (index - 1 + total) % total;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = total - 1;
        break;
      default:
        return;
    }

    e.preventDefault();
    const nextStyle = STYLE_OPTIONS[nextIndex];
    onSelectStyle(nextStyle);
    styleButtonsRef.current[nextIndex]?.focus();
  };

  // Sorted recents: pinned first, then newest
  const sortedRecents = [...recents].sort((a, b) => {
    if (a.isPinned && !b.isPinned) return -1;
    if (!a.isPinned && b.isPinned) return 1;
    return b.timestamp - a.timestamp;
  });

  return (
    <aside
      className="w-full lg:w-[352px] shrink-0 cc-glass-panel p-5 flex flex-col gap-5 overflow-y-auto no-scrollbar cc-rise-1"
      aria-label="Content parameters and history"
    >
      {/* 1. PLATFORM (2-column grid of 50px high cards) */}
      <section aria-labelledby="cc-heading-platform">
        <div
          id="cc-heading-platform"
          className="text-[11px] font-semibold tracking-[0.14em] uppercase mb-3 select-none flex items-center justify-between"
          style={{ color: 'var(--cc-muted)' }}
        >
          <span>Platform</span>
          <span className="text-[10px] font-mono lowercase opacity-70">
            {PLATFORMS_CONFIG[platform].label}
          </span>
        </div>

        <div
          className="grid grid-cols-2 gap-2.5"
          role="radiogroup"
          aria-labelledby="cc-heading-platform"
        >
          {platformsList.map((pKey, index) => {
            const p = PLATFORMS_CONFIG[pKey];
            const isSelected = platform === p.id;

            return (
              <button
                key={p.id}
                ref={(el) => { platformButtonsRef.current[index] = el; }}
                type="button"
                role="radio"
                aria-checked={isSelected}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => onSelectPlatform(p.id)}
                onKeyDown={(e) => handlePlatformKeyDown(e, index)}
                aria-label={`Select platform ${p.label}`}
                className={`h-[50px] rounded-[14px] p-0 text-xs font-medium text-left transition-all duration-200 cc-focus-visible select-none ${
                  isSelected
                    ? (reduceEffects
                        ? 'border-2 border-[var(--cc-primary)] shadow-sm'
                        : 'cc-conic-border-wrap shadow-md')
                    : 'border border-[var(--cc-line)] hover:-translate-y-0.5 hover:border-white/20'
                }`}
                style={{
                  background: isSelected && !reduceEffects ? undefined : (isSelected ? 'var(--cc-card-hover-bg)' : 'var(--cc-card-bg)'),
                  color: isSelected ? 'var(--cc-text)' : 'var(--cc-muted)'
                }}
              >
                <div
                  className={`flex items-center gap-2.5 px-3.5 h-full w-full ${
                    isSelected && !reduceEffects ? 'cc-conic-inner' : ''
                  }`}
                >
                  <div
                    className={`w-7 h-7 rounded-[9px] flex items-center justify-center shrink-0 transition-transform ${
                      isSelected ? 'scale-105' : 'opacity-80'
                    }`}
                    style={{
                      background: isSelected
                        ? 'var(--cc-primary-btn-bg)'
                        : 'rgba(255, 255, 255, 0.04)',
                      color: isSelected ? '#ffffff' : 'var(--cc-text)'
                    }}
                  >
                    <PlatformIcon platform={p.id} size={15} />
                  </div>
                  <span className={`truncate ${isSelected ? 'font-semibold text-[var(--cc-text)]' : 'font-medium'}`}>
                    {p.label}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 2. TONE (Wrapped pill chips with roving tabindex) */}
      <section aria-labelledby="cc-heading-tone">
        <div
          id="cc-heading-tone"
          className="text-[11px] font-semibold tracking-[0.14em] uppercase mb-2.5 select-none flex items-center justify-between"
          style={{ color: 'var(--cc-muted)' }}
        >
          <span>Tone</span>
          <span className="text-[10px] font-mono lowercase opacity-70">{tone}</span>
        </div>

        <div
          className="flex flex-wrap gap-1.5"
          role="radiogroup"
          aria-labelledby="cc-heading-tone"
        >
          {TONE_OPTIONS.map((t, index) => {
            const isSelected = tone === t;
            return (
              <button
                key={t}
                ref={(el) => { toneButtonsRef.current[index] = el; }}
                type="button"
                role="radio"
                aria-checked={isSelected}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => onSelectTone(t)}
                onKeyDown={(e) => handleToneKeyDown(e, index)}
                aria-label={`Tone ${t}`}
                className="h-[30px] px-3.5 rounded-[9999px] text-[12px] font-medium transition-all duration-200 border cc-focus-visible select-none hover:-translate-y-[1px]"
                style={{
                  background: isSelected ? 'var(--cc-chip-selected-bg)' : 'transparent',
                  color: isSelected ? 'var(--cc-chip-selected-text)' : 'var(--cc-muted)',
                  borderColor: isSelected ? 'var(--cc-chip-selected-border)' : 'var(--cc-line)',
                  boxShadow: isSelected ? 'var(--cc-chip-selected-glow)' : 'none'
                }}
              >
                {t}
              </button>
            );
          })}
        </div>
      </section>

      {/* 3. LENGTH (Segmented control with single sliding highlight pill) */}
      <section aria-labelledby="cc-heading-length">
        <div
          id="cc-heading-length"
          className="text-[11px] font-semibold tracking-[0.14em] uppercase mb-2.5 select-none flex items-center justify-between"
          style={{ color: 'var(--cc-muted)' }}
        >
          <span>Length</span>
          <span className="text-[10px] font-mono lowercase opacity-70">{length}</span>
        </div>

        <div
          className="relative h-9 p-[3px] rounded-[12px] flex items-center border select-none overflow-hidden"
          style={{
            borderColor: 'var(--cc-line)',
            background: 'rgba(0, 0, 0, 0.16)'
          }}
          role="radiogroup"
          aria-labelledby="cc-heading-length"
        >
          {/* Single Sliding Highlight Pill */}
          <div
            className="absolute top-[3px] bottom-[3px] rounded-[9px] pointer-events-none"
            style={{
              left: '3px',
              width: 'calc((100% - 6px) / 4)',
              transform: `translateX(calc(100% * ${activeLengthIndex >= 0 ? activeLengthIndex : 0}))`,
              transition: reduceEffects
                ? 'none'
                : 'transform 0.25s cubic-bezier(0.16, 1, 0.3, 1)',
              background: 'var(--cc-primary-btn-bg)',
              boxShadow: '0 4px 14px -3px rgba(59, 108, 240, 0.45)'
            }}
            aria-hidden="true"
          />

          {LENGTH_OPTIONS.map((l, index) => {
            const isSelected = length === l;
            return (
              <button
                key={l}
                ref={(el) => { lengthButtonsRef.current[index] = el; }}
                type="button"
                role="radio"
                aria-checked={isSelected}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => onSelectLength(l)}
                onKeyDown={(e) => handleLengthKeyDown(e, index)}
                aria-label={`Length ${l}`}
                className="relative z-10 flex-1 h-full rounded-[9px] text-xs font-semibold flex items-center justify-center transition-colors duration-200 cc-focus-visible"
                style={{
                  color: isSelected ? 'var(--cc-primary-btn-text)' : 'var(--cc-muted)'
                }}
              >
                {l}
              </button>
            );
          })}
        </div>
      </section>

      {/* 4. STYLE (Wrapped pill chips with roving tabindex) */}
      <section aria-labelledby="cc-heading-style">
        <div
          id="cc-heading-style"
          className="text-[11px] font-semibold tracking-[0.14em] uppercase mb-2.5 select-none flex items-center justify-between"
          style={{ color: 'var(--cc-muted)' }}
        >
          <span>Style</span>
          <span className="text-[10px] font-mono lowercase opacity-70">{style}</span>
        </div>

        <div
          className="flex flex-wrap gap-1.5"
          role="radiogroup"
          aria-labelledby="cc-heading-style"
        >
          {STYLE_OPTIONS.map((s, index) => {
            const isSelected = style === s;
            return (
              <button
                key={s}
                ref={(el) => { styleButtonsRef.current[index] = el; }}
                type="button"
                role="radio"
                aria-checked={isSelected}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => onSelectStyle(s)}
                onKeyDown={(e) => handleStyleKeyDown(e, index)}
                aria-label={`Style ${s}`}
                className="h-[30px] px-3.5 rounded-[9999px] text-[12px] font-medium transition-all duration-200 border cc-focus-visible select-none hover:-translate-y-[1px]"
                style={{
                  background: isSelected ? 'var(--cc-chip-selected-bg)' : 'transparent',
                  color: isSelected ? 'var(--cc-chip-selected-text)' : 'var(--cc-muted)',
                  borderColor: isSelected ? 'var(--cc-chip-selected-border)' : 'var(--cc-line)',
                  boxShadow: isSelected ? 'var(--cc-chip-selected-glow)' : 'none'
                }}
              >
                {s}
              </button>
            );
          })}
        </div>
      </section>

      {/* 5. RECENT DRAFTS (With Pin & Delete) */}
      <section className="mt-auto pt-3 border-t" style={{ borderColor: 'var(--cc-line)' }} aria-labelledby="cc-heading-recent">
        <div className="flex items-center justify-between mb-2.5 select-none">
          <div className="flex items-center gap-2">
            <span
              id="cc-heading-recent"
              className="text-[11px] font-semibold tracking-[0.14em] uppercase"
              style={{ color: 'var(--cc-muted)' }}
            >
              Recent
            </span>
            {recents.length > 0 && (
              <span
                className="px-1.5 py-0.2 rounded-full text-[10px] font-mono font-medium"
                style={{
                  background: 'rgba(255, 255, 255, 0.08)',
                  color: 'var(--cc-muted)'
                }}
              >
                {recents.length}
              </span>
            )}
          </div>

          {recents.length > 0 && (
            <button
              type="button"
              onClick={onClearRecents}
              className="text-[10px] font-medium opacity-60 hover:opacity-100 transition-opacity flex items-center gap-1 cc-focus-visible"
              style={{ color: 'var(--cc-muted)' }}
              title="Clear all unpinned drafts"
            >
              Clear
            </button>
          )}
        </div>

        {recents.length === 0 ? (
          <div
            className="p-4 rounded-[14px] border border-dashed flex flex-col items-center justify-center text-center gap-2 select-none"
            style={{
              borderColor: 'var(--cc-line)',
              background: 'var(--cc-card-bg)'
            }}
          >
            <div
              className="w-8 h-8 rounded-full flex items-center justify-center"
              style={{
                background: 'rgba(255, 255, 255, 0.04)',
                color: 'var(--cc-muted)'
              }}
            >
              <Clock size={15} />
            </div>
            <div className="text-[12px] font-medium" style={{ color: 'var(--cc-text)' }}>
              No recent drafts yet
            </div>
            <div className="text-[11px] max-w-[200px]" style={{ color: 'var(--cc-muted)' }}>
              Generated posts and variations will appear here
            </div>
          </div>
        ) : (
          <div className="space-y-1.5 max-h-48 overflow-y-auto no-scrollbar pr-0.5">
            {sortedRecents.slice(0, 10).map((item) => (
              <div
                key={item.id}
                onClick={() => onSelectRecent(item)}
                className="group relative p-2 rounded-[12px] border text-xs flex items-center gap-2.5 cursor-pointer transition-all duration-150 cc-focus-visible"
                style={{
                  borderColor: item.isPinned ? 'var(--cc-chip-selected-border)' : 'var(--cc-line)',
                  background: item.isPinned ? 'var(--cc-card-hover-bg)' : 'var(--cc-card-bg)'
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectRecent(item);
                  }
                }}
              >
                {/* Platform Icon Badge */}
                <div
                  className="w-6 h-6 rounded-[7px] flex items-center justify-center shrink-0"
                  style={{
                    background: 'rgba(255, 255, 255, 0.06)',
                    color: 'var(--cc-text)'
                  }}
                  title={PLATFORMS_CONFIG[item.platform]?.label || item.platform}
                >
                  <PlatformIcon platform={item.platform} size={13} />
                </div>

                {/* Content snippet & meta */}
                <div className="flex-1 min-w-0 pr-1">
                  <div
                    className="truncate font-medium text-[11px] leading-tight"
                    style={{ color: 'var(--cc-text)' }}
                  >
                    {item.firstLine || 'Untitled draft'}
                  </div>
                  <div
                    className="text-[10px] mt-0.5 flex items-center gap-1.5"
                    style={{ color: 'var(--cc-muted)' }}
                  >
                    <span>{formatRelativeTime(item.timestamp)}</span>
                    <span>·</span>
                    <span className="capitalize">{item.tone}</span>
                  </div>
                </div>

                {/* Hover actions: Pin & Delete */}
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={(e) => onTogglePinRecent(item.id, e)}
                    className={`p-1 rounded-[6px] transition-all cc-focus-visible ${
                      item.isPinned
                        ? 'opacity-100 text-amber-400'
                        : 'opacity-0 group-hover:opacity-100 hover:bg-white/10'
                    }`}
                    style={{ color: item.isPinned ? '#fbbf24' : 'var(--cc-muted)' }}
                    title={item.isPinned ? 'Unpin draft' : 'Pin draft'}
                    aria-label={item.isPinned ? 'Unpin draft' : 'Pin draft'}
                  >
                    <Pin size={12} fill={item.isPinned ? 'currentColor' : 'none'} />
                  </button>

                  <button
                    type="button"
                    onClick={(e) => onDeleteRecent(item.id, e)}
                    className="p-1 rounded-[6px] opacity-0 group-hover:opacity-100 hover:bg-red-500/20 hover:text-red-400 transition-all cc-focus-visible"
                    style={{ color: 'var(--cc-muted)' }}
                    title="Delete draft"
                    aria-label="Delete draft"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </aside>
  );
};
