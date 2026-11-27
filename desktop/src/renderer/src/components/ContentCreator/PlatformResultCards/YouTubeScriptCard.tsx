import React, { useState } from 'react';
import {
  Play,
  Clock,
  Sparkles,
  Copy,
  Check,
  FileText,
  Video
} from 'lucide-react';
import type { GenerationVersion } from '../types';

interface YouTubeScriptCardProps {
  version: GenerationVersion;
  activeTabIdx?: number;
}

export const YouTubeScriptCard: React.FC<YouTubeScriptCardProps> = ({
  version,
  activeTabIdx = 0
}) => {
  const [copiedTitle, setCopiedTitle] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);
  const [copiedDesc, setCopiedDesc] = useState(false);
  const [copiedThumb, setCopiedThumb] = useState(false);

  // Extract lines and estimate word count & reading time
  const lines = version.text.split('\n').filter(Boolean);
  const firstLineTitle = lines[0]?.replace(/^#+\s*/, '') || 'YouTube Video Title';
  const remainingText = lines.slice(1).join('\n') || version.text;

  const wordCount = version.text.trim().split(/\s+/).length;
  const estimatedMinutes = Math.max(1, Math.round(wordCount / 140));

  return (
    <div className="w-full max-w-2xl mx-auto space-y-4 select-text">
      {/* 1. Video Studio Meta Banner */}
      <div
        className="p-4 rounded-[20px] border flex items-center justify-between shadow-lg"
        style={{
          borderColor: 'var(--cc-line)',
          background: 'var(--cc-card-bg)',
          boxShadow: 'var(--cc-glass-shadow)'
        }}
      >
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-[12px] bg-red-600 text-white flex items-center justify-center shrink-0 shadow-md">
            <Play size={18} fill="currentColor" />
          </div>
          <div>
            <div className="text-xs font-bold tracking-tight" style={{ color: 'var(--cc-text)' }}>
              YouTube Studio Teleprompter &amp; Description
            </div>
            <div className="text-[11px] flex items-center gap-2 mt-0.5" style={{ color: 'var(--cc-muted)' }}>
              <span className="flex items-center gap-1 font-mono">
                <Clock size={11} /> ~{estimatedMinutes} min video
              </span>
              <span>·</span>
              <span className="font-mono">{wordCount} words (140 wpm)</span>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            navigator.clipboard.writeText(version.text);
            setCopiedScript(true);
            setTimeout(() => setCopiedScript(false), 2000);
          }}
          className="px-3 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition hover:opacity-85 active:scale-95 select-none"
          style={{
            borderColor: 'var(--cc-line)',
            background: 'var(--cc-card-hover-bg)',
            color: 'var(--cc-text)'
          }}
        >
          {copiedScript ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
          <span>{copiedScript ? 'Script Copied' : 'Copy Full Script'}</span>
        </button>
      </div>

      {activeTabIdx === 1 ? (
        /* Dedicated Title & Description View */
        <div className="space-y-4">
          <div
            className="p-5 rounded-[20px] border space-y-2.5 shadow-md"
            style={{
              borderColor: 'var(--cc-line)',
              background: 'var(--cc-card-bg)'
            }}
          >
            <div className="flex items-center justify-between text-[11px] font-mono select-none" style={{ color: 'var(--cc-muted)' }}>
              <span className="uppercase tracking-wider font-semibold text-red-400">SEO Optimized Video Title</span>
              <div className="flex items-center gap-2">
                <span>{firstLineTitle.length} / 100 chars</span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(firstLineTitle);
                    setCopiedTitle(true);
                    setTimeout(() => setCopiedTitle(false), 2000);
                  }}
                  className="px-2 py-0.5 rounded-md border text-[11px] flex items-center gap-1 transition"
                  style={{ borderColor: 'var(--cc-line)', color: 'var(--cc-text)' }}
                >
                  {copiedTitle ? <Check size={11} className="text-emerald-400" /> : <Copy size={11} />}
                  <span>{copiedTitle ? 'Copied' : 'Copy Title'}</span>
                </button>
              </div>
            </div>
            <div className="text-sm font-semibold tracking-tight leading-snug" style={{ color: 'var(--cc-text)' }}>
              {firstLineTitle}
            </div>
          </div>

          <div
            className="p-5 rounded-[20px] border space-y-2.5 shadow-md"
            style={{
              borderColor: 'var(--cc-line)',
              background: 'var(--cc-card-bg)'
            }}
          >
            <div className="flex items-center justify-between text-[11px] font-mono select-none" style={{ color: 'var(--cc-muted)' }}>
              <span className="uppercase tracking-wider font-semibold">Video Description Box</span>
              <div className="flex items-center gap-2">
                <span>{remainingText.length} / 5,000 chars</span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(remainingText);
                    setCopiedDesc(true);
                    setTimeout(() => setCopiedDesc(false), 2000);
                  }}
                  className="px-2 py-0.5 rounded-md border text-[11px] flex items-center gap-1 transition"
                  style={{ borderColor: 'var(--cc-line)', color: 'var(--cc-text)' }}
                >
                  {copiedDesc ? <Check size={11} className="text-emerald-400" /> : <Copy size={11} />}
                  <span>{copiedDesc ? 'Copied' : 'Copy Description'}</span>
                </button>
              </div>
            </div>
            <div className="text-xs leading-relaxed whitespace-pre-wrap font-mono p-3 rounded-xl bg-black/15" style={{ color: 'var(--cc-text)' }}>
              {remainingText}
            </div>
          </div>
        </div>
      ) : activeTabIdx === 2 ? (
        /* Dedicated Thumbnail Prompt View */
        <div
          className="p-6 rounded-[22px] border space-y-4 shadow-xl"
          style={{
            borderColor: 'var(--cc-line)',
            background: 'var(--cc-card-bg)',
            boxShadow: 'var(--cc-glass-shadow)'
          }}
        >
          <div className="flex items-center justify-between pb-3 border-b select-none" style={{ borderColor: 'var(--cc-line)' }}>
            <div>
              <h4 className="text-sm font-bold flex items-center gap-2" style={{ color: 'var(--cc-text)' }}>
                <Sparkles size={14} className="text-amber-400" />
                <span>High-CTR Thumbnail Visual Prompt</span>
              </h4>
              <p className="text-[11px]" style={{ color: 'var(--cc-muted)' }}>Aspect ratio 16:9 (1280x720) optimized for YouTube browse features</p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (version.imagePrompt) {
                  navigator.clipboard.writeText(version.imagePrompt);
                  setCopiedThumb(true);
                  setTimeout(() => setCopiedThumb(false), 2000);
                }
              }}
              className="px-3.5 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition shadow-sm"
              style={{ background: 'var(--cc-primary-btn-bg)', color: '#ffffff' }}
            >
              {copiedThumb ? <Check size={13} /> : <Copy size={13} />}
              <span>{copiedThumb ? 'Copied' : 'Copy Prompt'}</span>
            </button>
          </div>
          <div className="p-4 rounded-xl border bg-black/20 font-mono text-xs leading-relaxed" style={{ borderColor: 'var(--cc-line)', color: 'var(--cc-text)' }}>
            {version.imagePrompt || 'No thumbnail visual prompt generated.'}
          </div>
        </div>
      ) : (
        /* Standard Script & Teleprompter View */
        <>
          {/* 2. Optimized Video Title Card */}
          <div
            className="p-4 rounded-[18px] border space-y-1.5"
            style={{
              borderColor: 'var(--cc-line)',
              background: 'var(--cc-card-bg)'
            }}
          >
            <div className="flex items-center justify-between text-[11px] font-mono select-none" style={{ color: 'var(--cc-muted)' }}>
              <span className="uppercase tracking-wider font-semibold">Video Title</span>
              <div className="flex items-center gap-2">
                <span>{firstLineTitle.length} / 100 chars</span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(firstLineTitle);
                    setCopiedTitle(true);
                    setTimeout(() => setCopiedTitle(false), 2000);
                  }}
                  className="p-1 hover:text-white transition"
                  title="Copy title"
                >
                  {copiedTitle ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                </button>
              </div>
            </div>
            <div className="text-sm font-semibold tracking-tight leading-snug" style={{ color: 'var(--cc-text)' }}>
              {firstLineTitle}
            </div>
          </div>

          {/* 3. Script Teleprompter Card */}
          <div
            className="p-5 rounded-[20px] border space-y-3"
            style={{
              borderColor: 'var(--cc-line)',
              background: 'var(--cc-card-bg)'
            }}
          >
            <div className="flex items-center justify-between border-b pb-2 select-none" style={{ borderColor: 'var(--cc-line)' }}>
              <span className="text-xs font-semibold uppercase tracking-wider font-mono text-red-400 flex items-center gap-1.5">
                <Video size={13} />
                <span>Script &amp; Audio Breakdown</span>
              </span>
              <span className="text-[11px] font-mono opacity-70" style={{ color: 'var(--cc-muted)' }}>
                Timed Delivery
              </span>
            </div>

            <div className="space-y-3 pt-1 text-xs leading-relaxed font-normal whitespace-pre-wrap" style={{ color: 'var(--cc-text)' }}>
              {remainingText}
            </div>
          </div>

          {/* 4. Thumbnail Visual Prompt Card */}
          {version.imagePrompt && (
            <div
              className="p-4 rounded-[18px] border space-y-2 select-none"
              style={{
                borderColor: 'var(--cc-chip-selected-border)',
                background: 'radial-gradient(circle at 80% 20%, rgba(220, 38, 38, 0.15), rgba(109, 79, 240, 0.12) 70%, transparent)'
              }}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-rose-400 uppercase tracking-wide">
                  <Sparkles size={13} />
                  <span>Click-Worthy Thumbnail Brief</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(version.imagePrompt || '');
                    setCopiedThumb(true);
                    setTimeout(() => setCopiedThumb(false), 2000);
                  }}
                  className="px-2.5 py-1 rounded-lg text-xs font-medium border flex items-center gap-1.5 transition hover:opacity-80 active:scale-95"
                  style={{
                    borderColor: 'var(--cc-line)',
                    background: 'var(--cc-card-hover-bg)',
                    color: 'var(--cc-text)'
                  }}
                >
                  {copiedThumb ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                  <span>{copiedThumb ? 'Copied' : 'Copy Brief'}</span>
                </button>
              </div>
              <p className="text-xs font-mono select-text leading-relaxed" style={{ color: 'var(--cc-text)' }}>
                {version.imagePrompt}
              </p>
            </div>
          )}

          {/* 5. Hashtags Footer */}
          {version.hashtags && version.hashtags.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1 px-1">
              {version.hashtags.map((tag) => (
                <span key={tag} className="text-xs font-mono px-2.5 py-1 rounded-full bg-white/5 border border-white/10 text-red-400">
                  {tag.startsWith('#') ? tag : `#${tag}`}
                </span>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
};
