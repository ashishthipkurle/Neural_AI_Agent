import React, { useState, useEffect, useRef, useCallback } from 'react';
import './aurora-glass.css';
import { ContentCreatorHeader } from './ContentCreatorHeader';
import { ContentCreatorSidebar } from './ContentCreatorSidebar';
import { ContentCreatorStage } from './ContentCreatorStage';
import { ContentCreatorComposer } from './ContentCreatorComposer';
import { CopyToast } from './CopyToast';
import { generateContent } from './contentGenerator';
import {
  PlatformId,
  ToneOption,
  LengthOption,
  StyleOption,
  GenerationStatus,
  RecentItem,
  GenerationVersion
} from './types';
import {
  PLATFORMS_CONFIG,
  TONE_OPTIONS,
  LENGTH_OPTIONS,
  STYLE_OPTIONS
} from './platformConfig';
import { safeSet, safeGet } from '../../lib/safeStorage';

interface ContentCreatorViewProps {
  onClose: () => void;
  isSidebarCollapsed?: boolean;
}

export default function ContentCreatorView({ onClose, isSidebarCollapsed = false }: ContentCreatorViewProps) {
  // Theme state: 'dark' | 'light'
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = safeGet('cc_theme_mode');
    return saved === 'light' ? 'light' : 'dark';
  });

  // Visual effects toggle (reduce motion and blur)
  const [reduceEffects, setReduceEffects] = useState<boolean>(() => {
    return safeGet('cc_reduce_effects') === 'true';
  });

  // Window visibility tracking to pause ambient loops
  const [isWindowVisible, setIsWindowVisible] = useState<boolean>(true);

  // Core generation control state
  const [platform, setPlatform] = useState<PlatformId>('instagram');
  const [tone, setTone] = useState<ToneOption>('Professional');
  const [length, setLength] = useState<LengthOption>('Medium');
  const [style, setStyle] = useState<StyleOption>('Engaging');
  const [prompt, setPrompt] = useState<string>('');
  const [status, setStatus] = useState<GenerationStatus>('idle');
  const [versions, setVersions] = useState<GenerationVersion[]>([]);
  const [activeVersionIndex, setActiveVersionIndex] = useState<number>(0);
  const [isCopied, setIsCopied] = useState<boolean>(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState<string>('Content Creator ready');
  const [errorMessage, setErrorMessage] = useState<string>('');

  // Generation cancellation ref
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const isWorking = status === 'generating';
    window.dispatchEvent(new CustomEvent('agent:status', { detail: { agentId: 'content_creator', isWorking } }));
    return () => {
      window.dispatchEvent(new CustomEvent('agent:status', { detail: { agentId: 'content_creator', isWorking: false } }));
    };
  }, [status]);

  // Recents history
  const [recents, setRecents] = useState<RecentItem[]>(() => {
    try {
      const raw = safeGet('cc_recent_generations_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  });

  // Sync theme changes with local storage
  const handleToggleTheme = useCallback(() => {
    setTheme(prev => {
      const next = prev === 'dark' ? 'light' : 'dark';
      safeSet('cc_theme_mode', next);
      return next;
    });
  }, []);

  // Sync reduce-effects changes
  const handleToggleReduceEffects = useCallback(() => {
    setReduceEffects(prev => {
      const next = !prev;
      safeSet('cc_reduce_effects', String(next));
      return next;
    });
  }, []);

  // Track window visibility
  useEffect(() => {
    const handleVisibilityChange = () => {
      setIsWindowVisible(!document.hidden);
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, []);

  // Global keyboard shortcuts (Esc to close, Ctrl+Shift+C to copy active version)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (status === 'generating') {
          handleStop();
        } else {
          onClose();
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'C' || e.key === 'c')) {
        handleCopy();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, status, versions, activeVersionIndex]);

  // Copy active version handler
  const handleCopy = useCallback(() => {
    const current = versions[activeVersionIndex];
    if (current && current.text) {
      navigator.clipboard.writeText(current.text);
      setIsCopied(true);
      setLiveAnnouncement('Content copied to clipboard');
      setTimeout(() => setIsCopied(false), 2400);
    }
  }, [versions, activeVersionIndex]);

  // Recents actions
  const handleSelectRecent = useCallback((item: RecentItem) => {
    setPlatform(item.platform);
    setTone(item.tone);
    setLength(item.length);
    setStyle(item.style);
    setPrompt(item.firstLine);
    setVersions([
      {
        version: 1,
        text: item.fullText || item.firstLine,
        hashtags: item.hashtags || [],
        imagePrompt: item.imagePrompt || '',
        timestamp: item.timestamp,
        characterCount: (item.fullText || item.firstLine).length
      }
    ]);
    setActiveVersionIndex(0);
    setStatus('done');
    setLiveAnnouncement(`Loaded draft for ${PLATFORMS_CONFIG[item.platform]?.label || item.platform}`);
  }, []);

  const handleTogglePinRecent = useCallback((id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setRecents(prev => {
      const next = prev.map(item =>
        item.id === id ? { ...item, isPinned: !item.isPinned } : item
      );
      safeSet('cc_recent_generations_v1', JSON.stringify(next));
      return next;
    });
  }, []);

  const handleDeleteRecent = useCallback((id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setRecents(prev => {
      const next = prev.filter(item => item.id !== id);
      safeSet('cc_recent_generations_v1', JSON.stringify(next));
      return next;
    });
    setLiveAnnouncement('Draft removed');
  }, []);

  const handleClearRecents = useCallback(() => {
    setRecents(prev => {
      const pinnedOnly = prev.filter(item => item.isPinned);
      safeSet('cc_recent_generations_v1', JSON.stringify(pinnedOnly));
      return pinnedOnly;
    });
    setLiveAnnouncement('Cleared unpinned drafts');
  }, []);

  // Stop active generation
  const handleStop = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setStatus('idle');
    setLiveAnnouncement('Generation cancelled');
  }, []);

  // Suggestion chip clicked: set prompt
  const handleSelectSuggestion = useCallback((sug: string) => {
    setPrompt(sug);
    setLiveAnnouncement(`Loaded prompt: ${sug}`);
  }, []);

  // Generate content
  const handleGenerate = useCallback(async () => {
    if (!prompt.trim() || status === 'generating') return;

    setStatus('generating');
    setErrorMessage('');
    setLiveAnnouncement(`Generating ${PLATFORMS_CONFIG[platform].label} content…`);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const result = await generateContent({
        platform,
        tone,
        length,
        style,
        topic: prompt,
        signal: controller.signal
      });

      const newVersion: GenerationVersion = {
        version: versions.length + 1,
        text: result.text,
        hashtags: result.hashtags,
        imagePrompt: result.imagePrompt,
        timestamp: Date.now(),
        characterCount: result.text.length
      };

      setVersions(prev => [...prev, newVersion]);
      setActiveVersionIndex(versions.length);
      setStatus('done');
      setLiveAnnouncement(`Generation complete via ${result.source === 'api' ? 'Neural AI' : 'local engine'}`);

      // Add to recents (capped to 50 items)
      const firstLine = prompt.slice(0, 48) || 'Generated post';
      const newRecent: RecentItem = {
        id: `recent_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        platform,
        firstLine,
        fullText: result.text,
        hashtags: result.hashtags,
        imagePrompt: result.imagePrompt,
        tone,
        length,
        style,
        timestamp: Date.now(),
        isPinned: false
      };

      setRecents(prev => {
        const updated = [newRecent, ...prev.filter(r => r.id !== newRecent.id)].slice(0, 50);
        safeSet('cc_recent_generations_v1', JSON.stringify(updated));
        return updated;
      });
    } catch (err: any) {
      if (err?.name === 'AbortError' || err?.message === 'Aborted') {
        setStatus('idle');
        setLiveAnnouncement('Generation cancelled');
      } else {
        setStatus('error');
        setErrorMessage(err?.message || 'Synthesis encountered an issue. Try again.');
        setLiveAnnouncement('Generation failed');
      }
    } finally {
      abortControllerRef.current = null;
    }
  }, [prompt, platform, tone, length, style, status, versions.length]);

  // Regenerate handler
  const handleRegenerate = useCallback(() => {
    handleGenerate();
  }, [handleGenerate]);

  const activePlatformConfig = PLATFORMS_CONFIG[platform];

  return (
    <div
      className={`fixed top-[64px] bottom-4 right-4 z-[30] flex flex-col overflow-hidden cc-container rounded-[22px] border shadow-glass transition-all duration-300 ${
        isSidebarCollapsed ? 'left-4 md:left-[84px]' : 'left-4 md:left-[296px]'
      } ${theme === 'dark' ? 'cc-theme-dark border-white/10' : 'cc-theme-light border-[rgba(22,21,40,0.08)]'} ${
        reduceEffects ? 'cc-reduce-effects' : ''
      }`}
      role="main"
      aria-label="Content Creator Workspace"
    >
      {/* Aurora Ambient Blurred Blobs (paused when window hidden or effects reduced) */}
      {!reduceEffects && isWindowVisible && (
        <div className="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden="true">
          <div className="cc-aurora-blob cc-blob-primary" />
          <div className="cc-aurora-blob cc-blob-violet" />
          <div className="cc-aurora-blob cc-blob-cyan" />
        </div>
      )}

      {/* Screen reader live announcements */}
      <div className="sr-only" role="status" aria-live="polite">
        {liveAnnouncement}
      </div>

      {/* Floating Copy Feedback Toast */}
      <CopyToast show={isCopied} onClose={() => setIsCopied(false)} />

      {/* 1. Header (84px) */}
      <ContentCreatorHeader
        theme={theme}
        reduceEffects={reduceEffects}
        canRegenerate={versions.length > 0}
        canCopy={versions.length > 0}
        isCopied={isCopied}
        isGenerating={status === 'generating'}
        onToggleTheme={handleToggleTheme}
        onToggleReduceEffects={handleToggleReduceEffects}
        onRegenerate={handleRegenerate}
        onCopy={handleCopy}
        onClose={onClose}
      />

      {/* 2. Main Content Grid (Columns 352px sidebar + flexible stage, gap 20px, padding 20px 28px 0) */}
      <div className="flex-1 flex flex-col lg:flex-row gap-5 px-7 pt-5 min-h-0 relative z-10 overflow-hidden">
        {/* Left Sidebar (352px glass panel) */}
        <ContentCreatorSidebar
          platform={platform}
          tone={tone}
          length={length}
          style={style}
          recents={recents}
          reduceEffects={reduceEffects}
          onSelectPlatform={setPlatform}
          onSelectTone={setTone}
          onSelectLength={setLength}
          onSelectStyle={setStyle}
          onSelectRecent={handleSelectRecent}
          onTogglePinRecent={handleTogglePinRecent}
          onDeleteRecent={handleDeleteRecent}
          onClearRecents={handleClearRecents}
        />

        {/* Right Stage (Glass panel, flexible width) */}
        <ContentCreatorStage
          platform={platform}
          status={status}
          versions={versions}
          activeVersionIndex={activeVersionIndex}
          reduceEffects={reduceEffects}
          onSelectVersion={setActiveVersionIndex}
          onSelectSuggestion={handleSelectSuggestion}
          onRegenerate={handleRegenerate}
          errorMessage={errorMessage}
        />
      </div>

      {/* 3. Composer (112px bottom area, 68px glass bar) */}
      <ContentCreatorComposer
        platform={platform}
        platformLabel={activePlatformConfig.label}
        placeholder={activePlatformConfig.placeholder}
        prompt={prompt}
        onChangePrompt={setPrompt}
        onGenerate={handleGenerate}
        onStop={handleStop}
        isGenerating={status === 'generating'}
        reduceEffects={reduceEffects}
      />
    </div>
  );
}
