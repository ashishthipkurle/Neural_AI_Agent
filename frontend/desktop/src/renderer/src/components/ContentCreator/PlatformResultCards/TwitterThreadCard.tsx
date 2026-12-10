import React, { useState } from 'react';
import {
  MessageCircle,
  Repeat2,
  Heart,
  BarChart2,
  Share,
  Copy,
  Check,
  Sparkles
} from 'lucide-react';
import type { GenerationVersion } from '../types';

interface TwitterThreadCardProps {
  version: GenerationVersion;
  activeTabIdx?: number;
  onCopyThread?: () => void;
}

export const TwitterThreadCard: React.FC<TwitterThreadCardProps> = ({
  version,
  activeTabIdx = 0,
  onCopyThread
}) => {
  const [copiedAll, setCopiedAll] = useState(false);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [copiedTags, setCopiedTags] = useState(false);
  const [copiedImage, setCopiedImage] = useState(false);

  // Split content into thread segments (by numbered markers 1/, 2/ or double newlines)
  const parseThread = (text: string): string[] => {
    // If text already contains explicit tweet numbering (1/, 2/, 1., 2.)
    const chunks = text.split(/\n\s*(?=\d+[\/\.]\s+)/);
    if (chunks.length > 1) {
      return chunks.map(c => c.trim()).filter(Boolean);
    }
    // Otherwise split by double newlines or group into chunks <= 280 chars
    const rawParagraphs = text.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
    if (rawParagraphs.length > 1) {
      return rawParagraphs;
    }
    return [text];
  };

  const tweets = parseThread(version.text);

  const handleCopyAll = () => {
    navigator.clipboard.writeText(version.text);
    setCopiedAll(true);
    setTimeout(() => setCopiedAll(false), 2000);
    onCopyThread?.();
  };

  const handleCopySingle = (tweetText: string, index: number) => {
    navigator.clipboard.writeText(tweetText);
    setCopiedIdx(index);
    setTimeout(() => setCopiedIdx(null), 2000);
  };

  const handleCopyTags = () => {
    if (version.hashtags?.length) {
      navigator.clipboard.writeText(version.hashtags.join(' '));
      setCopiedTags(true);
      setTimeout(() => setCopiedTags(false), 2000);
    }
  };

  const handleCopyImage = () => {
    if (version.imagePrompt) {
      navigator.clipboard.writeText(version.imagePrompt);
      setCopiedImage(true);
      setTimeout(() => setCopiedImage(false), 2000);
    }
  };

  return (
    <div className="w-full max-w-xl mx-auto space-y-3">
      {activeTabIdx === 1 ? (
        /* Dedicated Hashtags View */
        <div
          className="rounded-[22px] border p-6 space-y-4 shadow-xl"
          style={{
            borderColor: 'var(--cc-line)',
            background: 'var(--cc-card-bg)',
            boxShadow: 'var(--cc-glass-shadow)'
          }}
        >
          <div className="flex items-center justify-between pb-3 border-b" style={{ borderColor: 'var(--cc-line)' }}>
            <div>
              <h4 className="text-sm font-bold" style={{ color: 'var(--cc-text)' }}>Twitter/X Hashtag Stack</h4>
              <p className="text-[11px]" style={{ color: 'var(--cc-muted)' }}>Trending keyword tags for viral discovery</p>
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
              <span key={tag} className="px-3 py-1.5 rounded-xl text-xs font-semibold border text-sky-400 bg-sky-500/10 border-sky-500/20">
                {tag.startsWith('#') ? tag : `#${tag}`}
              </span>
            ))}
          </div>
        </div>
      ) : activeTabIdx === 2 ? (
        /* Dedicated Image Prompt View */
        <div
          className="rounded-[22px] border p-6 space-y-4 shadow-xl"
          style={{
            borderColor: 'var(--cc-line)',
            background: 'var(--cc-card-bg)',
            boxShadow: 'var(--cc-glass-shadow)'
          }}
        >
          <div className="flex items-center justify-between pb-3 border-b" style={{ borderColor: 'var(--cc-line)' }}>
            <div>
              <h4 className="text-sm font-bold" style={{ color: 'var(--cc-text)' }}>Thread Visual / Infographic Brief</h4>
              <p className="text-[11px]" style={{ color: 'var(--cc-muted)' }}>16:9 Landscape visual card prompt</p>
            </div>
            <button
              type="button"
              onClick={handleCopyImage}
              className="px-3.5 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition shadow-sm"
              style={{ background: 'var(--cc-primary-btn-bg)', color: '#ffffff' }}
            >
              {copiedImage ? <Check size={13} /> : <Copy size={13} />}
              <span>{copiedImage ? 'Copied' : 'Copy Prompt'}</span>
            </button>
          </div>
          <div className="p-4 rounded-xl border bg-black/20 font-mono text-xs leading-relaxed" style={{ borderColor: 'var(--cc-line)', color: 'var(--cc-text)' }}>
            {version.imagePrompt || 'No image direction generated for this version.'}
          </div>
        </div>
      ) : (
        <>
          {/* Thread Header Controls */}
          <div className="flex items-center justify-between px-2 select-none">
            <div className="flex items-center gap-2">
              <span className="text-xs font-mono font-semibold px-2.5 py-0.5 rounded-full bg-blue-500/10 text-blue-400 border border-blue-500/20">
                {tweets.length} {tweets.length === 1 ? 'Tweet' : 'Tweets in Thread'}
              </span>
              <span className="text-[11px]" style={{ color: 'var(--cc-muted)' }}>
                Max 280 chars / tweet
              </span>
            </div>

            <button
              type="button"
              onClick={handleCopyAll}
              className="px-3 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition hover:opacity-80 active:scale-95"
              style={{
                borderColor: 'var(--cc-line)',
                background: 'var(--cc-card-bg)',
                color: 'var(--cc-text)'
              }}
            >
              {copiedAll ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
              <span>{copiedAll ? 'Thread Copied' : 'Copy Entire Thread'}</span>
            </button>
          </div>

          {/* Connected Thread Cards */}
          <div className="relative space-y-0">
            {tweets.map((tweet, idx) => {
              const isLast = idx === tweets.length - 1;
              const charLen = tweet.length;
              const isOver = charLen > 280;

              return (
                <div
                  key={idx}
                  className="relative rounded-[20px] border p-4.5 transition-all select-text mb-3"
                  style={{
                    borderColor: 'var(--cc-line)',
                    background: 'var(--cc-card-bg)',
                    boxShadow: 'var(--cc-glass-shadow)'
                  }}
                >
                  {/* Vertical Thread Connector Line */}
                  {!isLast && (
                    <div
                      className="absolute left-[29px] top-[54px] bottom-[-16px] w-[2px] z-0"
                      style={{ background: 'var(--cc-line)' }}
                      aria-hidden="true"
                    />
                  )}

                  {/* Tweet Header */}
                  <div className="flex items-start justify-between relative z-10 mb-2 select-none">
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-full bg-black text-white flex items-center justify-center font-bold text-xs shrink-0 shadow">
                        𝕏
                      </div>
                      <div className="leading-tight">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-bold" style={{ color: 'var(--cc-text)' }}>Neural</span>
                          <span className="text-xs opacity-60" style={{ color: 'var(--cc-muted)' }}>@neural_ai</span>
                          <span className="text-xs opacity-60" style={{ color: 'var(--cc-muted)' }}>· {idx + 1}m</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <span
                        className={`text-[10px] font-mono px-2 py-0.5 rounded-full ${
                          isOver
                            ? 'bg-red-500/15 text-red-400 border border-red-500/30'
                            : 'bg-white/5 opacity-70'
                        }`}
                        style={{ color: isOver ? '#f87171' : 'var(--cc-muted)' }}
                      >
                        {charLen}/280
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopySingle(tweet, idx)}
                        className="p-1 rounded-md opacity-60 hover:opacity-100 transition"
                        style={{ color: 'var(--cc-muted)' }}
                        title="Copy this tweet"
                      >
                        {copiedIdx === idx ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
                      </button>
                    </div>
                  </div>

                  {/* Tweet Text */}
                  <div className="pl-11 pr-2">
                    <div className="text-xs leading-relaxed whitespace-pre-wrap font-normal" style={{ color: 'var(--cc-text)' }}>
                      {tweet}
                    </div>

                    {/* Tweet Action Icons */}
                    <div className="flex items-center justify-between mt-3 pt-2 border-t text-[11px] select-none opacity-70"
                      style={{ borderColor: 'var(--cc-line)', color: 'var(--cc-muted)' }}
                    >
                      <span className="flex items-center gap-1 hover:text-blue-400 cursor-pointer">
                        <MessageCircle size={14} /> 12
                      </span>
                      <span className="flex items-center gap-1 hover:text-emerald-400 cursor-pointer">
                        <Repeat2 size={14} /> 5
                      </span>
                      <span className="flex items-center gap-1 hover:text-rose-400 cursor-pointer">
                        <Heart size={14} /> 64
                      </span>
                      <span className="flex items-center gap-1 hover:text-blue-400 cursor-pointer">
                        <BarChart2 size={14} /> 1.2K
                      </span>
                      <span className="hover:opacity-100 cursor-pointer">
                        <Share size={13} />
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
};
