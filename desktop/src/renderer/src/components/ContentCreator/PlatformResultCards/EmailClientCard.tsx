import React, { useState } from 'react';
import {
  Mail,
  Copy,
  Check,
  Sparkles,
  ArrowRight,
  Send,
  User
} from 'lucide-react';
import type { GenerationVersion } from '../types';

interface EmailClientCardProps {
  version: GenerationVersion;
  activeTabIdx?: number;
}

export const EmailClientCard: React.FC<EmailClientCardProps> = ({
  version,
  activeTabIdx = 0
}) => {
  const [copiedAll, setCopiedAll] = useState(false);
  const [copiedVariant, setCopiedVariant] = useState<number | null>(null);
  const [copiedHeaderArt, setCopiedHeaderArt] = useState(false);
  const [activeSubjectVariant, setActiveSubjectVariant] = useState(0);

  // Parse lines to create subject variants
  const lines = version.text.split('\n').filter(Boolean);
  const rawSubject = lines[0]?.replace(/^#+\s*/, '').replace(/^(Subject:\s*)/i, '') || 'Announcing Our Next Generation Desktop Experience';
  const emailBody = lines.slice(1).join('\n\n') || version.text;

  const subjectVariants = [
    rawSubject,
    `[New Launch] ${rawSubject}`,
    `How to unlock 10x workflow speed: ${rawSubject.slice(0, 35)}...`
  ];

  const handleCopy = () => {
    const fullEmail = `Subject: ${subjectVariants[activeSubjectVariant]}\n\n${emailBody}`;
    navigator.clipboard.writeText(fullEmail);
    setCopiedAll(true);
    setTimeout(() => setCopiedAll(false), 2000);
  };

  return (
    <div
      className="w-full max-w-2xl mx-auto rounded-[22px] border overflow-hidden select-text transition-all shadow-xl"
      style={{
        borderColor: 'var(--cc-line)',
        background: 'var(--cc-card-bg)',
        boxShadow: 'var(--cc-glass-shadow)'
      }}
    >
      {/* 1. Client Frame Top Bar with Window Dots */}
      <div
        className="px-4 py-3 border-b flex items-center justify-between select-none"
        style={{
          borderColor: 'var(--cc-line)',
          background: 'rgba(0, 0, 0, 0.12)'
        }}
      >
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-rose-500/80" />
            <span className="w-2.5 h-2.5 rounded-full bg-amber-500/80" />
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500/80" />
          </div>
          <span className="text-xs font-medium ml-2 flex items-center gap-1.5 opacity-80" style={{ color: 'var(--cc-text)' }}>
            <Mail size={13} className="text-blue-400" />
            <span>Neural Mail Previewer</span>
          </span>
        </div>

        <button
          type="button"
          onClick={handleCopy}
          className="px-3 py-1 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition hover:opacity-85 active:scale-95"
          style={{
            borderColor: 'var(--cc-line)',
            background: 'var(--cc-card-hover-bg)',
            color: 'var(--cc-text)'
          }}
        >
          {copiedAll ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
          <span>{copiedAll ? 'Email Copied' : 'Copy Email'}</span>
        </button>
      </div>

      {activeTabIdx === 1 ? (
        /* Dedicated A/B Subject Line Variants View */
        <div className="p-6 space-y-4">
          <div className="border-b pb-3 flex items-center justify-between select-none" style={{ borderColor: 'var(--cc-line)' }}>
            <div>
              <h4 className="text-sm font-bold" style={{ color: 'var(--cc-text)' }}>Subject Line A/B Optimization</h4>
              <p className="text-[11px]" style={{ color: 'var(--cc-muted)' }}>Tested for high open-rates and mobile inbox truncation</p>
            </div>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-blue-500/10 text-blue-400 border border-blue-500/20">
              3 Variants
            </span>
          </div>

          <div className="space-y-3 pt-1">
            {subjectVariants.map((subj, idx) => (
              <div
                key={idx}
                className="p-4 rounded-xl border flex items-center justify-between gap-3 shadow-xs transition hover:border-blue-500/40"
                style={{ borderColor: 'var(--cc-line)', background: 'rgba(0, 0, 0, 0.08)' }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-[10px] font-bold font-mono px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-400">
                      Variant {String.fromCharCode(65 + idx)}
                    </span>
                    <span className="text-[10px] font-mono opacity-50" style={{ color: 'var(--cc-muted)' }}>
                      {subj.length} chars (target &lt; 50)
                    </span>
                  </div>
                  <div className="text-xs font-semibold select-text" style={{ color: 'var(--cc-text)' }}>
                    {subj}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(subj);
                    setCopiedVariant(idx);
                    setTimeout(() => setCopiedVariant(null), 2000);
                  }}
                  className="px-2.5 py-1 rounded-lg text-xs font-medium border flex items-center gap-1 shrink-0 transition"
                  style={{ borderColor: 'var(--cc-line)', color: 'var(--cc-text)' }}
                >
                  {copiedVariant === idx ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                  <span>{copiedVariant === idx ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : activeTabIdx === 2 ? (
        /* Dedicated Header Image Prompt View */
        <div className="p-6 space-y-4">
          <div className="border-b pb-3 flex items-center justify-between select-none" style={{ borderColor: 'var(--cc-line)' }}>
            <div>
              <h4 className="text-sm font-bold flex items-center gap-2" style={{ color: 'var(--cc-text)' }}>
                <Sparkles size={14} className="text-amber-400" />
                <span>Email Header Visual Asset Brief</span>
              </h4>
              <p className="text-[11px]" style={{ color: 'var(--cc-muted)' }}>Aspect ratio 3:1 (600x200) for responsive email hero banners</p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (version.imagePrompt) {
                  navigator.clipboard.writeText(version.imagePrompt);
                  setCopiedHeaderArt(true);
                  setTimeout(() => setCopiedHeaderArt(false), 2000);
                }
              }}
              className="px-3.5 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition shadow-sm"
              style={{ background: 'var(--cc-primary-btn-bg)', color: '#ffffff' }}
            >
              {copiedHeaderArt ? <Check size={13} /> : <Copy size={13} />}
              <span>{copiedHeaderArt ? 'Copied' : 'Copy Prompt'}</span>
            </button>
          </div>
          <div className="p-4 rounded-xl border bg-black/20 font-mono text-xs leading-relaxed" style={{ borderColor: 'var(--cc-line)', color: 'var(--cc-text)' }}>
            {version.imagePrompt || 'No email header visual asset prompt generated.'}
          </div>
        </div>
      ) : (
        /* Standard Subject & Body View */
        <>
          {/* 2. Email Envelope Metadata Header */}
          <div className="p-5 border-b space-y-2.5 text-xs" style={{ borderColor: 'var(--cc-line)', background: 'rgba(0, 0, 0, 0.04)' }}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-16 font-mono uppercase text-[10px] font-semibold opacity-60" style={{ color: 'var(--cc-muted)' }}>From:</span>
                <span className="font-medium" style={{ color: 'var(--cc-text)' }}>Neural Team &lt;updates@neural.ai&gt;</span>
              </div>
              <span className="text-[10px] font-mono opacity-50" style={{ color: 'var(--cc-muted)' }}>Today, 10:42 AM</span>
            </div>

            <div className="flex items-center">
              <span className="w-16 font-mono uppercase text-[10px] font-semibold opacity-60" style={{ color: 'var(--cc-muted)' }}>To:</span>
              <span className="opacity-80" style={{ color: 'var(--cc-text)' }}>VIP Community &lt;subscribers@neural.ai&gt;</span>
            </div>

            {/* Subject Line & A/B Variants */}
            <div className="pt-2 border-t" style={{ borderColor: 'var(--cc-line)' }}>
              <div className="flex items-center justify-between mb-1.5 select-none">
                <span className="font-mono uppercase text-[10px] font-semibold text-blue-400">Subject Line</span>
                <span className="text-[10px] opacity-60" style={{ color: 'var(--cc-muted)' }}>Switch to 'Variants' tab for alternatives</span>
              </div>

              <div className="flex flex-wrap gap-1.5 mb-2 select-none">
                {subjectVariants.map((subj, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setActiveSubjectVariant(idx)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition ${
                      activeSubjectVariant === idx
                        ? 'border-blue-500 bg-blue-500/15 text-blue-400 font-semibold shadow-sm'
                        : 'border-transparent bg-white/5 opacity-70 hover:opacity-100'
                    }`}
                    style={{
                      color: activeSubjectVariant === idx ? '#60a5fa' : 'var(--cc-muted)'
                    }}
                  >
                    Variant {String.fromCharCode(65 + idx)}
                  </button>
                ))}
              </div>

              <div className="text-sm font-semibold tracking-tight" style={{ color: 'var(--cc-text)' }}>
                {subjectVariants[activeSubjectVariant]}
              </div>
            </div>
          </div>

          {/* 3. Formatted Email Body */}
          <div className="p-7 space-y-5">
            <div className="text-sm leading-relaxed whitespace-pre-wrap font-normal" style={{ color: 'var(--cc-text)' }}>
              {emailBody}
            </div>

            {/* Primary Call to Action Button */}
            <div className="pt-4 pb-2 select-none">
              <button
                type="button"
                className="px-6 py-2.5 rounded-[14px] text-xs font-semibold flex items-center gap-2 shadow-lg transition-transform hover:scale-105 active:scale-95"
                style={{
                  background: 'var(--cc-primary-btn-bg)',
                  color: '#ffffff',
                  boxShadow: 'var(--cc-primary-btn-shadow)'
                }}
              >
                <span>Explore the Platform</span>
                <ArrowRight size={14} />
              </button>
            </div>

            {/* Email Footer & Unsubscribe */}
            <div className="pt-6 border-t text-[11px] leading-relaxed select-none" style={{ borderColor: 'var(--cc-line)', color: 'var(--cc-muted)' }}>
              <p className="opacity-80">You received this update because you are subscribed to the Neural Developer Network.</p>
              <div className="flex items-center gap-3 mt-1.5 text-[10px] opacity-60">
                <span className="hover:underline cursor-pointer">Unsubscribe</span>
                <span>·</span>
                <span className="hover:underline cursor-pointer">Preferences</span>
                <span>·</span>
                <span className="hover:underline cursor-pointer">Privacy Policy</span>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
