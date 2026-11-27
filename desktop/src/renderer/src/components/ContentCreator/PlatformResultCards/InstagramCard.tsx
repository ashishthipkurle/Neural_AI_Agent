import React, { useState } from 'react';
import {
  Heart,
  MessageCircle,
  Send,
  Bookmark,
  Sparkles,
  Copy,
  Check,
  MoreHorizontal
} from 'lucide-react';
import type { GenerationVersion } from '../types';

interface InstagramCardProps {
  version: GenerationVersion;
  activeTabIdx?: number;
  onCopyHashtags?: () => void;
  onCopyImagePrompt?: () => void;
}

export const InstagramCard: React.FC<InstagramCardProps> = ({
  version,
  activeTabIdx = 0,
  onCopyHashtags,
  onCopyImagePrompt
}) => {
  const [copiedImagePrompt, setCopiedImagePrompt] = useState(false);
  const [copiedTags, setCopiedTags] = useState(false);
  const [liked, setLiked] = useState(false);
  const [saved, setSaved] = useState(false);

  const handleCopyPrompt = () => {
    if (version.imagePrompt) {
      navigator.clipboard.writeText(version.imagePrompt);
      setCopiedImagePrompt(true);
      setTimeout(() => setCopiedImagePrompt(false), 2000);
      onCopyImagePrompt?.();
    }
  };

  const handleCopyTags = () => {
    if (version.hashtags && version.hashtags.length > 0) {
      navigator.clipboard.writeText(version.hashtags.join(' '));
      setCopiedTags(true);
      setTimeout(() => setCopiedTags(false), 2000);
      onCopyHashtags?.();
    }
  };

  const hashtagCount = version.hashtags?.length || 0;
  const charCount = version.text.length;

  return (
    <div className="w-full max-w-xl mx-auto rounded-[22px] border overflow-hidden select-text transition-all shadow-xl"
      style={{
        borderColor: 'var(--cc-line)',
        background: 'var(--cc-card-bg)',
        boxShadow: 'var(--cc-glass-shadow)'
      }}
    >
      {/* 1. Instagram Profile Row */}
      <div className="px-4 py-3 flex items-center justify-between border-b select-none" style={{ borderColor: 'var(--cc-line)' }}>
        <div className="flex items-center gap-2.5">
          {/* Gradient Ring Avatar */}
          <div className="w-9 h-9 rounded-full p-[2px] bg-gradient-to-tr from-amber-500 via-rose-500 to-fuchsia-600 shrink-0">
            <div className="w-full h-full rounded-full bg-[#111830] flex items-center justify-center text-xs font-bold text-white">
              N
            </div>
          </div>
          <div className="leading-tight">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-bold tracking-tight" style={{ color: 'var(--cc-text)' }}>neural.creator</span>
              <span className="w-3.5 h-3.5 rounded-full bg-blue-500 text-white flex items-center justify-center text-[9px] font-bold">✓</span>
            </div>
            <div className="text-[10px]" style={{ color: 'var(--cc-muted)' }}>Original Audio · AI Engine</div>
          </div>
        </div>

        <button type="button" className="p-1 rounded-md opacity-60 hover:opacity-100 transition-opacity" style={{ color: 'var(--cc-muted)' }}>
          <MoreHorizontal size={16} />
        </button>
      </div>

      {activeTabIdx === 1 ? (
        /* Dedicated Hashtags View */
        <div className="p-6 space-y-4">
          <div className="flex items-center justify-between pb-3 border-b" style={{ borderColor: 'var(--cc-line)' }}>
            <div>
              <h4 className="text-sm font-bold" style={{ color: 'var(--cc-text)' }}>Hashtags Strategy</h4>
              <p className="text-[11px]" style={{ color: 'var(--cc-muted)' }}>{hashtagCount} of 30 max platform tags used</p>
            </div>
            <button
              type="button"
              onClick={handleCopyTags}
              className="px-3.5 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition shadow-sm"
              style={{ background: 'var(--cc-primary-btn-bg)', color: '#ffffff' }}
            >
              {copiedTags ? <Check size={13} /> : <Copy size={13} />}
              <span>{copiedTags ? 'Copied' : 'Copy All'}</span>
            </button>
          </div>
          <div className="flex flex-wrap gap-2 pt-2">
            {version.hashtags?.map(tag => (
              <span key={tag} className="px-3 py-1.5 rounded-xl text-xs font-medium border text-blue-400 bg-blue-500/10 border-blue-500/20">
                {tag.startsWith('#') ? tag : `#${tag}`}
              </span>
            ))}
          </div>
        </div>
      ) : activeTabIdx === 2 ? (
        /* Dedicated Image Prompt View */
        <div className="p-6 space-y-4">
          <div className="flex items-center justify-between pb-3 border-b" style={{ borderColor: 'var(--cc-line)' }}>
            <div>
              <h4 className="text-sm font-bold" style={{ color: 'var(--cc-text)' }}>Midjourney / Flux Image Prompt</h4>
              <p className="text-[11px]" style={{ color: 'var(--cc-muted)' }}>Aspect Ratio 1:1 (Square) for Instagram Feed</p>
            </div>
            <button
              type="button"
              onClick={handleCopyPrompt}
              className="px-3.5 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition shadow-sm"
              style={{ background: 'var(--cc-primary-btn-bg)', color: '#ffffff' }}
            >
              {copiedImagePrompt ? <Check size={13} /> : <Copy size={13} />}
              <span>{copiedImagePrompt ? 'Copied' : 'Copy Prompt'}</span>
            </button>
          </div>
          <div className="p-4 rounded-xl border bg-black/20 font-mono text-xs leading-relaxed" style={{ borderColor: 'var(--cc-line)', color: 'var(--cc-text)' }}>
            {version.imagePrompt || 'No image prompt generated for this version.'}
          </div>
        </div>
      ) : (
        <>
          {/* 2. Visual / Image Prompt Canvas Card */}
          {version.imagePrompt && (
            <div className="p-4 border-b select-none" style={{ borderColor: 'var(--cc-line)', background: 'rgba(0, 0, 0, 0.12)' }}>
              <div className="rounded-[16px] p-4 border relative overflow-hidden flex flex-col justify-between min-h-[140px]"
                style={{
                  borderColor: 'var(--cc-chip-selected-border)',
                  background: 'radial-gradient(circle at 70% 30%, rgba(109, 79, 240, 0.25), rgba(34, 211, 238, 0.12) 60%, transparent)'
                }}
              >
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-semibold uppercase tracking-wider text-blue-400 bg-blue-500/10 border border-blue-500/20">
                    <Sparkles size={11} />
                    <span>Image Generation Brief</span>
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyPrompt}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-medium border flex items-center gap-1.5 transition-all hover:scale-105 active:scale-95"
                    style={{
                      borderColor: 'var(--cc-line)',
                      background: 'var(--cc-card-hover-bg)',
                      color: 'var(--cc-text)'
                    }}
                  >
                    {copiedImagePrompt ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                    <span>{copiedImagePrompt ? 'Copied' : 'Copy Prompt'}</span>
                  </button>
                </div>
                <p className="text-xs font-mono leading-relaxed select-text line-clamp-3" style={{ color: 'var(--cc-text)' }}>
                  {version.imagePrompt}
                </p>
              </div>
            </div>
          )}

          {/* 3. Action Buttons Row */}
          <div className="px-4 pt-3 pb-1 flex items-center justify-between select-none">
            <div className="flex items-center gap-3.5">
              <button
                type="button"
                onClick={() => setLiked(!liked)}
                className={`transition-transform active:scale-125 ${liked ? 'text-red-500' : 'opacity-80 hover:opacity-100'}`}
                style={{ color: liked ? '#ef4444' : 'var(--cc-text)' }}
              >
                <Heart size={21} fill={liked ? 'currentColor' : 'none'} />
              </button>
              <button type="button" className="opacity-80 hover:opacity-100 transition-opacity" style={{ color: 'var(--cc-text)' }}>
                <MessageCircle size={21} />
              </button>
              <button type="button" className="opacity-80 hover:opacity-100 transition-opacity" style={{ color: 'var(--cc-text)' }}>
                <Send size={20} />
              </button>
            </div>

            <button
              type="button"
              onClick={() => setSaved(!saved)}
              className={`transition-transform active:scale-125 ${saved ? 'text-amber-400' : 'opacity-80 hover:opacity-100'}`}
              style={{ color: saved ? '#fbbf24' : 'var(--cc-text)' }}
            >
              <Bookmark size={21} fill={saved ? 'currentColor' : 'none'} />
            </button>
          </div>

          {/* 4. Like Counter */}
          <div className="px-4 py-1 select-none">
            <span className="text-xs font-semibold" style={{ color: 'var(--cc-text)' }}>
              Liked by tech_innovators and 1,482 others
            </span>
          </div>

          {/* 5. Caption Body */}
          <div className="px-4 py-2">
            <div className="text-xs leading-relaxed whitespace-pre-wrap font-normal" style={{ color: 'var(--cc-text)' }}>
              <span className="font-bold mr-2">neural.creator</span>
              {version.text}
            </div>
          </div>

          {/* 6. Hashtags Block */}
          {version.hashtags && version.hashtags.length > 0 && (
            <div className="px-4 py-2 flex flex-wrap items-center gap-1.5">
              {version.hashtags.map((tag) => (
                <span
                  key={tag}
                  className="text-xs font-medium cursor-pointer hover:underline text-blue-400"
                >
                  {tag.startsWith('#') ? tag : `#${tag}`}
                </span>
              ))}
              <button
                type="button"
                onClick={handleCopyTags}
                className="ml-auto text-[10px] font-medium opacity-70 hover:opacity-100 flex items-center gap-1 select-none"
                style={{ color: 'var(--cc-muted)' }}
              >
                {copiedTags ? <Check size={11} className="text-emerald-400" /> : <Copy size={11} />}
                <span>{copiedTags ? 'Copied Tags' : 'Copy All Tags'}</span>
              </button>
            </div>
          )}
        </>
      )}

      {/* 7. Footer Metas: Character & Hashtag Limits */}
      <div className="px-4 py-2.5 mt-2 border-t flex items-center justify-between text-[11px] font-mono select-none"
        style={{ borderColor: 'var(--cc-line)', color: 'var(--cc-muted)' }}
      >
        <div className="flex items-center gap-2">
          <span>{charCount.toLocaleString()} / 2,200 chars</span>
          <span>·</span>
          <span>{hashtagCount} / 30 hashtags</span>
        </div>
        <span className="text-[10px] uppercase font-semibold text-emerald-400">Instagram Ready</span>
      </div>
    </div>
  );
};
