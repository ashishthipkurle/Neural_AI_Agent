import React, { useState, useRef, useEffect } from 'react';
import {
    Plus,
    X,
    Copy,
    Clock,
    CheckCircle2,
    Play,
    Loader2,
    FileCode2,
    Sparkles,
    ArrowRight
} from 'lucide-react';
import { WorkflowPage } from './types';

interface WorkflowPagesTabBarProps {
    pages: WorkflowPage[];
    activePageId: string;
    onSelectPage: (id: string) => void;
    onCreatePage: (presetName?: string) => void;
    onClosePage: (id: string) => void;
    onDuplicatePage: (id: string) => void;
    onRenamePage: (id: string, newName: string) => void;
}

export const WorkflowPagesTabBar: React.FC<WorkflowPagesTabBarProps> = ({
    pages,
    activePageId,
    onSelectPage,
    onCreatePage,
    onClosePage,
    onDuplicatePage,
    onRenamePage
}) => {
    const activePage = pages.find(p => p.id === activePageId) || pages[0];
    const isCurrentAutomated = !!(activePage?.activeScheduleCron || (activePage?.nodes?.length > 0 && !activePage?.isRunning && activePage?.logs?.some(l => l.level === 'ok' && l.message.includes('completed'))));

    // Tab inline renaming state
    const [editingTabId, setEditingTabId] = useState<string | null>(null);
    const [editNameDraft, setEditNameDraft] = useState<string>('');
    const editInputRef = useRef<HTMLInputElement>(null);
    const scrollContainerRef = useRef<HTMLDivElement>(null);

    const handleStartRename = (page: WorkflowPage, e: React.MouseEvent) => {
        e.stopPropagation();
        setEditingTabId(page.id);
        setEditNameDraft(page.name);
        setTimeout(() => editInputRef.current?.select(), 10);
    };

    const handleCommitRename = (pageId: string) => {
        if (editNameDraft.trim()) {
            onRenamePage(pageId, editNameDraft.trim());
        }
        setEditingTabId(null);
    };

    // Scroll active tab into view when activePageId changes
    useEffect(() => {
        if (!scrollContainerRef.current) return;
        const activeEl = scrollContainerRef.current.querySelector(`[data-tab-id="${activePageId}"]`) as HTMLElement;
        if (activeEl) {
            activeEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
        }
    }, [activePageId]);

    return (
        <nav
            aria-label="Workflow Pages"
            className="h-10 w-full px-3 flex items-center justify-between border-b border-[rgba(22,21,40,0.08)] bg-white/60 backdrop-blur-md select-none shrink-0 z-30"
        >
            {/* Left: Scrollable Tabs */}
            <div
                ref={scrollContainerRef}
                className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-1 max-w-[calc(100%-280px)]"
            >
                {pages.map((page, index) => {
                    const isActive = page.id === activePageId;
                    const isAutomated = !!page.activeScheduleCron;
                    const isRunning = !!page.isRunning;

                    return (
                        <div
                            key={page.id}
                            data-tab-id={page.id}
                            onClick={() => onSelectPage(page.id)}
                            onDoubleClick={(e) => handleStartRename(page, e)}
                            className={`group relative flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-medium cursor-pointer transition-all shrink-0 border ${
                                isActive
                                    ? 'bg-white text-[#16151f] shadow-xs border-[rgba(22,21,40,0.12)] font-semibold'
                                    : 'text-[#6d6b80] hover:text-[#16151f] hover:bg-white/70 border-transparent'
                            }`}
                            title={`Page ${index + 1}: ${page.name} (${page.nodes.length} nodes). Double-click to rename.`}
                        >
                            {/* Status Indicator Icon */}
                            {isRunning ? (
                                <Loader2 size={12} className="animate-spin text-[#d97706]" />
                            ) : isAutomated ? (
                                <span title={`Scheduled: ${page.activeScheduleCron}`} className="flex items-center">
                                    <Clock size={12} className="text-[#d97706]" />
                                </span>
                            ) : (
                                <FileCode2 size={12} className={isActive ? 'text-[#d97706]' : 'text-[#8a879c]'} />
                            )}

                            {/* Tab Title (or Inline Edit Input) */}
                            {editingTabId === page.id ? (
                                <input
                                    ref={editInputRef}
                                    type="text"
                                    value={editNameDraft}
                                    onChange={(e) => setEditNameDraft(e.target.value)}
                                    onBlur={() => handleCommitRename(page.id)}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') handleCommitRename(page.id);
                                        if (e.key === 'Escape') setEditingTabId(null);
                                    }}
                                    className="px-1 py-0 text-xs font-semibold text-[#16151f] bg-white border border-[#f59e0b] rounded outline-none w-28"
                                    autoFocus
                                    onClick={(e) => e.stopPropagation()}
                                />
                            ) : (
                                <span className="max-w-[140px] truncate">
                                    {page.name || `Page ${index + 1}`}
                                </span>
                            )}

                            {/* Node Count Pill */}
                            <span
                                className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${
                                    isActive ? 'bg-black/[0.05] text-[#16151f]' : 'bg-black/[0.03] text-[#8a879c]'
                                }`}
                            >
                                {page.nodes.length}
                            </span>

                            {/* Unsaved changes dot */}
                            {page.hasUnsavedChanges && (
                                <span
                                    className="w-1.5 h-1.5 rounded-full bg-[#f59e0b]"
                                    title="Unsaved changes"
                                />
                            )}

                            {/* Close Tab Button */}
                            {pages.length > 1 && (
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        onClosePage(page.id);
                                    }}
                                    className="opacity-0 group-hover:opacity-100 hover:bg-black/[0.08] p-0.5 rounded text-[#8a879c] hover:text-[#16151f] transition-opacity"
                                    title="Close page"
                                    aria-label={`Close ${page.name}`}
                                >
                                    <X size={11} />
                                </button>
                            )}
                        </div>
                    );
                })}

                {/* + New Page Button */}
                <button
                    type="button"
                    onClick={() => onCreatePage()}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-medium text-[#d97706] hover:text-[#b45309] bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/20 transition-all shrink-0 shadow-2xs"
                    title="Create a new workflow page (Ctrl+T)"
                    aria-label="New workflow page"
                >
                    <Plus size={13} />
                    <span>New Page</span>
                </button>
            </div>

            {/* Right: Automated task prompt & Quick duplicate */}
            <div className="flex items-center gap-2 shrink-0">
                {/* Highlight callout when task is automated */}
                {isCurrentAutomated && (
                    <button
                        type="button"
                        onClick={() => onCreatePage()}
                        className="flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-medium bg-[#0f9d74]/10 hover:bg-[#0f9d74]/20 text-[#0f9d74] border border-[#0f9d74]/30 shadow-2xs transition-all animate-in fade-in duration-300"
                        title="This task is automated! Click to create another in a fresh page."
                    >
                        <CheckCircle2 size={13} />
                        <span>Task Automated</span>
                        <span className="text-[#0f9d74]/60">·</span>
                        <span className="font-semibold flex items-center gap-0.5">
                            Create Another Page <ArrowRight size={11} />
                        </span>
                    </button>
                )}

                {/* Duplicate active page */}
                <button
                    type="button"
                    onClick={() => onDuplicatePage(activePageId)}
                    className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-[#6d6b80] hover:text-[#16151f] hover:bg-black/[0.04] transition-colors"
                    title="Duplicate active page into a new tab"
                >
                    <Copy size={12} />
                    <span className="text-[11px]">Duplicate Page</span>
                </button>
            </div>
        </nav>
    );
};
