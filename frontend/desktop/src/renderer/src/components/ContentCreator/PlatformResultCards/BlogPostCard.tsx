import React, { useState } from 'react';
import {
  BookOpen,
  Clock,
  Sparkles,
  Copy,
  Check,
  Search,
  Hash,
  ExternalLink
} from 'lucide-react';
import type { GenerationVersion } from '../types';

interface BlogPostCardProps {
  version: GenerationVersion;
  activeTabIdx?: number;
}

export const BlogPostCard: React.FC<BlogPostCardProps> = ({
  version,
  activeTabIdx = 0
}) => {
  const [copiedAll, setCopiedAll] = useState(false);
  const [copiedSeo, setCopiedSeo] = useState(false);
  const [copiedImage, setCopiedImage] = useState(false);

  const words = version.text.trim().split(/\s+/).length;
  const readTime = Math.max(1, Math.round(words / 200));

  // Extract title and paragraphs
  const lines = version.text.split('\n').filter(Boolean);
  const title = lines[0]?.replace(/^#+\s*/, '') || 'The Future of AI-Native Workflows';
  const bodyText = lines.slice(1).join('\n\n') || version.text;

  // Generate suggested slug
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

  return (
    <div className="w-full max-w-2xl mx-auto space-y-4 select-text">
      {/* 1. Editorial Header Bar */}
      <div
        className="p-4 rounded-[20px] border flex items-center justify-between shadow-lg"
        style={{
          borderColor: 'var(--cc-line)',
          background: 'var(--cc-card-bg)',
          boxShadow: 'var(--cc-glass-shadow)'
        }}
      >
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-[12px] bg-gradient-to-tr from-indigo-500 to-violet-600 text-white flex items-center justify-center shrink-0 shadow-md">
            <BookOpen size={19} />
          </div>
          <div>
            <div className="text-xs font-bold tracking-tight" style={{ color: 'var(--cc-text)' }}>
              Long-Form Article &amp; SEO Blueprint
            </div>
            <div className="text-[11px] flex items-center gap-2 mt-0.5" style={{ color: 'var(--cc-muted)' }}>
              <span className="flex items-center gap-1 font-mono">
                <Clock size={11} /> {readTime} min read
              </span>
              <span>·</span>
              <span className="font-mono">{words} words</span>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            navigator.clipboard.writeText(version.text);
            setCopiedAll(true);
            setTimeout(() => setCopiedAll(false), 2000);
          }}
          className="px-3.5 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition hover:opacity-85 active:scale-95 select-none"
          style={{
            borderColor: 'var(--cc-line)',
            background: 'var(--cc-card-hover-bg)',
            color: 'var(--cc-text)'
          }}
        >
          {copiedAll ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
          <span>{copiedAll ? 'Article Copied' : 'Copy Article'}</span>
        </button>
      </div>

      {activeTabIdx === 1 ? (
        /* Dedicated SEO View */
        <div
          className="p-6 rounded-[22px] border space-y-4 shadow-xl"
          style={{
            borderColor: 'var(--cc-line)',
            background: 'var(--cc-card-bg)',
            boxShadow: 'var(--cc-glass-shadow)'
          }}
        >
          <div className="flex items-center justify-between border-b pb-3 select-none" style={{ borderColor: 'var(--cc-line)' }}>
            <div>
              <span className="text-xs font-semibold uppercase tracking-wider font-mono text-emerald-400 flex items-center gap-1.5">
                <Search size={14} />
                <span>Search Engine Optimization (SEO) Meta</span>
              </span>
              <p className="text-[11px] mt-0.5" style={{ color: 'var(--cc-muted)' }}>Title tags, SERP snippet and keyword mapping</p>
            </div>
            <button
              type="button"
              onClick={() => {
                const seoSnippet = `Meta Title: ${title}\nSlug: /${slug}\nKeywords: ${version.hashtags?.join(', ') || ''}`;
                navigator.clipboard.writeText(seoSnippet);
                setCopiedSeo(true);
                setTimeout(() => setCopiedSeo(false), 2000);
              }}
              className="px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition shadow-sm"
              style={{ background: 'var(--cc-primary-btn-bg)', color: '#ffffff' }}
            >
              {copiedSeo ? <Check size={12} /> : <Copy size={12} />}
              <span>{copiedSeo ? 'Copied' : 'Copy SEO Data'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="p-3.5 rounded-xl border bg-black/10" style={{ borderColor: 'var(--cc-line)' }}>
              <span className="text-[10px] uppercase font-mono block opacity-60 mb-0.5">Recommended URL Slug</span>
              <span className="font-mono text-xs text-blue-400">/{slug}</span>
            </div>

            <div className="p-3.5 rounded-xl border bg-black/10" style={{ borderColor: 'var(--cc-line)' }}>
              <span className="text-[10px] uppercase font-mono block opacity-60 mb-0.5">Estimated Reading Time</span>
              <span className="font-mono text-xs text-emerald-400">{readTime} min ({words} words)</span>
            </div>
          </div>

          <div className="p-4 rounded-xl border bg-black/10 space-y-1.5" style={{ borderColor: 'var(--cc-line)' }}>
            <span className="text-[10px] uppercase font-mono block opacity-60">Target Search Keywords</span>
            <div className="flex flex-wrap gap-1.5">
              {version.hashtags?.map(k => (
                <span key={k} className="px-2 py-0.5 rounded-md border text-[11px] font-mono text-indigo-400 border-indigo-500/20 bg-indigo-500/10">{k}</span>
              )) || <span className="text-xs opacity-50">#AI, #Agents, #Tech2026</span>}
            </div>
          </div>
        </div>
      ) : activeTabIdx === 2 ? (
        /* Dedicated Cover Image Prompt View */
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
                <Sparkles size={14} className="text-indigo-400" />
                <span>Editorial Cover Art Visual Prompt</span>
              </h4>
              <p className="text-[11px]" style={{ color: 'var(--cc-muted)' }}>Aspect ratio 16:9 for blog hero header</p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (version.imagePrompt) {
                  navigator.clipboard.writeText(version.imagePrompt);
                  setCopiedImage(true);
                  setTimeout(() => setCopiedImage(false), 2000);
                }
              }}
              className="px-3.5 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition shadow-sm"
              style={{ background: 'var(--cc-primary-btn-bg)', color: '#ffffff' }}
            >
              {copiedImage ? <Check size={13} /> : <Copy size={13} />}
              <span>{copiedImage ? 'Copied' : 'Copy Prompt'}</span>
            </button>
          </div>
          <div className="p-4 rounded-xl border bg-black/20 font-mono text-xs leading-relaxed" style={{ borderColor: 'var(--cc-line)', color: 'var(--cc-text)' }}>
            {version.imagePrompt || 'No cover art prompt generated for this article.'}
          </div>
        </div>
      ) : (
        /* Standard Article Reader Frame */
        <>
          <article
            className="p-7 rounded-[22px] border space-y-5"
            style={{
              borderColor: 'var(--cc-line)',
              background: 'var(--cc-card-bg)',
              boxShadow: 'var(--cc-glass-shadow)'
            }}
          >
            {/* Article H1 Title */}
            <h1 className="text-2xl font-bold tracking-tight leading-snug font-serif" style={{ color: 'var(--cc-text)' }}>
              {title}
            </h1>

            {/* TL;DR Executive Takeaway Box */}
            <div
              className="p-4 rounded-[16px] border border-l-4 border-l-indigo-500"
              style={{
                borderColor: 'var(--cc-line)',
                background: 'rgba(99, 102, 241, 0.08)'
              }}
            >
              <span className="text-[10px] font-bold uppercase tracking-wider font-mono text-indigo-400 block mb-1">
                Executive Summary / TL;DR
              </span>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--cc-text)' }}>
                A comprehensive examination of how autonomous, local-first agent design transforms productivity, eliminates cloud latency, and enforces strict data isolation.
              </p>
            </div>

            {/* Article Prose */}
            <div className="text-sm leading-relaxed whitespace-pre-wrap font-normal space-y-4" style={{ color: 'var(--cc-text)' }}>
              {bodyText}
            </div>
          </article>

          {/* 3. SEO Optimization Meta Card */}
          <div
            className="p-5 rounded-[20px] border space-y-3"
            style={{
              borderColor: 'var(--cc-line)',
              background: 'var(--cc-card-bg)'
            }}
          >
            <div className="flex items-center justify-between border-b pb-2 select-none" style={{ borderColor: 'var(--cc-line)' }}>
              <span className="text-xs font-semibold uppercase tracking-wider font-mono text-emerald-400 flex items-center gap-1.5">
                <Search size={13} />
                <span>Search Engine Optimization (SEO) Meta</span>
              </span>
              <button
                type="button"
                onClick={() => {
                  const seoSnippet = `Meta Title: ${title}\nSlug: /${slug}\nKeywords: ${version.hashtags?.join(', ') || ''}`;
                  navigator.clipboard.writeText(seoSnippet);
                  setCopiedSeo(true);
                  setTimeout(() => setCopiedSeo(false), 2000);
                }}
                className="text-[11px] font-medium opacity-70 hover:opacity-100 flex items-center gap-1"
                style={{ color: 'var(--cc-muted)' }}
              >
                {copiedSeo ? <Check size={11} className="text-emerald-400" /> : <Copy size={11} />}
                <span>{copiedSeo ? 'Copied' : 'Copy SEO Data'}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl border bg-black/10" style={{ borderColor: 'var(--cc-line)' }}>
                <span className="text-[10px] uppercase font-mono block opacity-60 mb-0.5">Recommended Slug</span>
                <span className="font-mono text-xs text-blue-400">/{slug}</span>
              </div>

              <div className="p-3 rounded-xl border bg-black/10" style={{ borderColor: 'var(--cc-line)' }}>
                <span className="text-[10px] uppercase font-mono block opacity-60 mb-0.5">Target Keywords</span>
                <div className="flex flex-wrap gap-1 mt-0.5">
                  {version.hashtags?.slice(0, 4).map(k => (
                    <span key={k} className="text-[10px] font-mono text-indigo-400">{k}</span>
                  )) || <span className="text-[10px] opacity-50">#AI, #Agents, #Tech2026</span>}
                </div>
              </div>
            </div>
          </div>

          {/* 4. Cover Image Prompt Banner */}
          {version.imagePrompt && (
            <div
              className="p-4 rounded-[18px] border space-y-2 select-none"
              style={{
                borderColor: 'var(--cc-chip-selected-border)',
                background: 'radial-gradient(circle at 75% 25%, rgba(99, 102, 241, 0.16), rgba(34, 211, 238, 0.10) 70%, transparent)'
              }}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-400 uppercase tracking-wide">
                  <Sparkles size={13} />
                  <span>Editorial Cover Art Brief</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(version.imagePrompt || '');
                    setCopiedImage(true);
                    setTimeout(() => setCopiedImage(false), 2000);
                  }}
                  className="px-2.5 py-1 rounded-lg text-xs font-medium border flex items-center gap-1.5 transition hover:opacity-80 active:scale-95"
                  style={{
                    borderColor: 'var(--cc-line)',
                    background: 'var(--cc-card-hover-bg)',
                    color: 'var(--cc-text)'
                  }}
                >
                  {copiedImage ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                  <span>{copiedImage ? 'Copied' : 'Copy Art Prompt'}</span>
                </button>
              </div>
              <p className="text-xs font-mono select-text leading-relaxed" style={{ color: 'var(--cc-text)' }}>
                {version.imagePrompt}
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
};
