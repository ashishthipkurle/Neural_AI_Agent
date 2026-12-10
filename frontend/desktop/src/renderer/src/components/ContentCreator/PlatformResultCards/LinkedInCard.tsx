import React, { useState } from 'react';
import {
  ThumbsUp,
  MessageSquare,
  Repeat2,
  Send,
  MoreHorizontal,
  Globe,
  Sparkles,
  Copy,
  Check
} from 'lucide-react';
import type { GenerationVersion } from '../types';

interface LinkedInCardProps {
  version: GenerationVersion;
  activeTabIdx?: number;
  onCopyText?: () => void;
}

export const LinkedInCard: React.FC<LinkedInCardProps> = ({
  version,
  activeTabIdx = 0,
  onCopyText
}) => {
  const [liked, setLiked] = useState(false);
  const [likeCount, setLikeCount] = useState(142);
  const [copied, setCopied] = useState(false);
  const [copiedTags, setCopiedTags] = useState(false);
  const [copiedImage, setCopiedImage] = useState(false);

  const toggleLike = () => {
    setLiked(!liked);
    setLikeCount(prev => (liked ? prev - 1 : prev + 1));
  };

  const handleCopy = () => {
    navigator.clipboard.writeText(version.text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    onCopyText?.();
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

  const charCount = version.text.length;

  return (
    <div
      className="w-full max-w-xl mx-auto rounded-[22px] border overflow-hidden select-text transition-all shadow-xl"
      style={{
        borderColor: 'var(--cc-line)',
        background: 'var(--cc-card-bg)',
        boxShadow: 'var(--cc-glass-shadow)'
      }}
    >
      {activeTabIdx === 1 ? (
        /* Dedicated Hashtags View */
        <div className="p-6 space-y-4">
          <div className="flex items-center justify-between pb-3 border-b" style={{ borderColor: 'var(--cc-line)' }}>
            <div>
              <h4 className="text-sm font-bold" style={{ color: 'var(--cc-text)' }}>Professional Hashtag Strategy</h4>
              <p className="text-[11px]" style={{ color: 'var(--cc-muted)' }}>Curated for LinkedIn algorithm reach</p>
            </div>
            <button
              type="button"
              onClick={handleCopyTags}
              className="px-3.5 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition shadow-sm"
              style={{ background: 'var(--cc-primary-btn-bg)', color: '#ffffff' }}
            >
              {copiedTags ? <Check size={13} /> : <Copy size={13} />}
              <span>{copiedTags ? 'Copied' : 'Copy Hashtags'}</span>
            </button>
          </div>
          <div className="flex flex-wrap gap-2 pt-2">
            {version.hashtags?.map(tag => (
              <span key={tag} className="px-3 py-1.5 rounded-xl text-xs font-semibold border text-[#0a66c2] bg-blue-500/10 border-blue-500/20">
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
              <h4 className="text-sm font-bold" style={{ color: 'var(--cc-text)' }}>Visual Asset Direction</h4>
              <p className="text-[11px]" style={{ color: 'var(--cc-muted)' }}>High-engagement 1200x627 landscape banner prompt</p>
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
          {/* 1. LinkedIn Author Header */}
          <div className="p-4 border-b select-none flex items-start justify-between" style={{ borderColor: 'var(--cc-line)' }}>
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 rounded-[12px] flex items-center justify-center font-bold text-base text-white shadow-md shrink-0"
                style={{ background: 'linear-gradient(135deg, #0a66c2, #004182)' }}
              >
                in
              </div>
              <div className="leading-tight">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold tracking-tight" style={{ color: 'var(--cc-text)' }}>Neural AI</span>
                  <span className="text-xs opacity-60" style={{ color: 'var(--cc-muted)' }}>• 1st</span>
                </div>
                <div className="text-[11px] line-clamp-1 mt-0.5" style={{ color: 'var(--cc-muted)' }}>
                  Next-Gen Autonomous Agent & Creator Platform
                </div>
                <div className="text-[10px] mt-0.5 flex items-center gap-1 opacity-70" style={{ color: 'var(--cc-muted)' }}>
                  <span>Just now</span>
                  <span>•</span>
                  <Globe size={11} />
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleCopy}
                className="p-1.5 rounded-lg text-xs font-medium border flex items-center gap-1.5 transition hover:opacity-80"
                style={{ borderColor: 'var(--cc-line)', color: 'var(--cc-muted)' }}
                title="Copy LinkedIn post"
              >
                {copied ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
              <button type="button" className="p-1.5 rounded-lg opacity-60 hover:opacity-100" style={{ color: 'var(--cc-muted)' }}>
                <MoreHorizontal size={16} />
              </button>
            </div>
          </div>

          {/* 2. Post Body */}
          <div className="p-5">
            <div className="text-sm leading-relaxed whitespace-pre-wrap font-normal" style={{ color: 'var(--cc-text)' }}>
              {version.text}
            </div>

            {/* Hashtags */}
            {version.hashtags && version.hashtags.length > 0 && (
              <div className="mt-4 flex flex-wrap gap-1.5">
                {version.hashtags.map((tag) => (
                  <span key={tag} className="text-xs font-semibold cursor-pointer hover:underline text-[#0a66c2] dark:text-[#70b5f9]">
                    {tag.startsWith('#') ? tag : `#${tag}`}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* 3. Image Brief callout (if present) */}
          {version.imagePrompt && (
            <div className="px-5 pb-3">
              <div className="p-3 rounded-xl border flex items-start gap-2.5 text-xs"
                style={{
                  borderColor: 'var(--cc-line)',
                  background: 'rgba(0, 0, 0, 0.15)'
                }}
              >
                <Sparkles size={14} className="text-blue-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <span className="font-semibold block text-[11px] text-blue-400 mb-0.5">Visual Asset Direction</span>
                  <span className="font-mono text-[11px] leading-relaxed opacity-80" style={{ color: 'var(--cc-text)' }}>
                    {version.imagePrompt}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* 4. Social Metrics Row */}
          <div className="px-5 py-2.5 border-t flex items-center justify-between text-xs select-none"
            style={{ borderColor: 'var(--cc-line)', color: 'var(--cc-muted)' }}
          >
            <div className="flex items-center gap-1.5">
              <span className="flex items-center text-xs">👍 👏 💡</span>
              <span className="font-medium text-[11px]">{likeCount}</span>
            </div>
            <div className="text-[11px]">
              <span>28 comments</span>
              <span className="mx-1.5">·</span>
              <span>14 reposts</span>
            </div>
          </div>

          {/* 5. LinkedIn Interactive Action Buttons */}
          <div className="px-4 py-2 border-t grid grid-cols-4 gap-1 select-none"
            style={{ borderColor: 'var(--cc-line)' }}
          >
            <button
              type="button"
              onClick={toggleLike}
              className={`py-2 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition ${
                liked ? 'text-[#0a66c2] font-semibold' : 'opacity-70 hover:opacity-100'
              }`}
              style={{ color: liked ? '#0a66c2' : 'var(--cc-muted)' }}
            >
              <ThumbsUp size={16} fill={liked ? 'currentColor' : 'none'} />
              <span>Like</span>
            </button>

            <button type="button" className="py-2 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 opacity-70 hover:opacity-100" style={{ color: 'var(--cc-muted)' }}>
              <MessageSquare size={16} />
              <span>Comment</span>
            </button>

            <button type="button" className="py-2 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 opacity-70 hover:opacity-100" style={{ color: 'var(--cc-muted)' }}>
              <Repeat2 size={16} />
              <span>Repost</span>
            </button>

            <button type="button" className="py-2 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 opacity-70 hover:opacity-100" style={{ color: 'var(--cc-muted)' }}>
              <Send size={15} />
              <span>Send</span>
            </button>
          </div>
        </>
      )}

      {/* 6. Footer Metas */}
      <div className="px-5 py-2 border-t flex items-center justify-between text-[11px] font-mono select-none"
        style={{ borderColor: 'var(--cc-line)', color: 'var(--cc-muted)' }}
      >
        <span>{charCount.toLocaleString()} / 3,000 chars</span>
        <span className="text-[10px] uppercase font-semibold text-emerald-400">LinkedIn Optimized</span>
      </div>
    </div>
  );
};
