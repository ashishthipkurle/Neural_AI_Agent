import React, { useState, useRef, useEffect } from 'react';
import type { AgentChatSession } from './codeAgentTypes';
import {
    Folder,
    FolderCode,
    FolderPlus,
    Plus,
    X,
    FileCode2,
    Sparkles,
    ChevronDown,
    FolderOpen,
    Layers
} from 'lucide-react';

export interface CodeProjectPage {
    id: string;
    name: string;
    path: string;
    extraRoots?: string[];
    openFiles: {
        name: string;
        path: string;
        language?: string;
        content?: string;
        modified?: boolean;
    }[];
    activeFile: string | null;
    agentMessages?: { role: 'user' | 'agent'; text: string; [key: string]: any }[];
    createdAt?: number;
    sidebarWidth?: number;
    agentWidth?: number;
    terminalHeight?: number;
    showSidebar?: boolean;
    showAgent?: boolean;
    terminalOpen?: boolean;
    chatSessions?: AgentChatSession[];
    activeSessionId?: string;
}

interface ProjectPagesTabBarProps {
    pages: CodeProjectPage[];
    activePageId: string;
    onSelectPage: (id: string) => void;
    onCreatePageFromFolder: () => void;
    onCreateBlankPage: () => void;
    onCreateNewProject?: () => void;
    onClosePage: (id: string) => void;
    onRenamePage: (id: string, newName: string) => void;
    activeRootPath: string | null;
}

export const ProjectPagesTabBar: React.FC<ProjectPagesTabBarProps> = ({
    pages,
    activePageId,
    onSelectPage,
    onCreatePageFromFolder,
    onCreateBlankPage,
    onCreateNewProject,
    onClosePage,
    onRenamePage,
    activeRootPath
}) => {
    // Inline renaming state
    const [editingTabId, setEditingTabId] = useState<string | null>(null);
    const [editNameDraft, setEditNameDraft] = useState<string>('');
    const editInputRef = useRef<HTMLInputElement>(null);
    const scrollContainerRef = useRef<HTMLDivElement>(null);

    // Dropdown state for New Project menu
    const [showNewMenu, setShowNewMenu] = useState<boolean>(false);
    const newMenuRef = useRef<HTMLDivElement>(null);

    const handleStartRename = (page: CodeProjectPage, e: React.MouseEvent) => {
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

    // Auto-scroll active tab into view
    useEffect(() => {
        if (!scrollContainerRef.current) return;
        const activeEl = scrollContainerRef.current.querySelector(`[data-project-tab-id="${activePageId}"]`) as HTMLElement;
        if (activeEl) {
            activeEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
        }
    }, [activePageId]);

    // Close dropdown on click outside
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (newMenuRef.current && !newMenuRef.current.contains(e.target as Node)) {
                setShowNewMenu(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const activePage = pages.find(p => p.id === activePageId) || pages[0];

    return (
        <nav
            aria-label="Code Project Pages"
            className="h-10 w-full px-3 flex items-center justify-between border-b border-[rgba(22,21,40,0.08)] dark:border-white/10 bg-white/70 dark:bg-[#12111d]/75 backdrop-blur-md select-none shrink-0 z-20"
        >
            {/* Left: Section Pill + Scrollable Project Page Tabs */}
            <div className="flex items-center gap-2 overflow-hidden flex-1 mr-3">
                {/* Visual Label */}
                <div
                    className="flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-[rgba(88,56,214,0.08)] dark:bg-[rgba(167,139,250,0.12)] text-[#5838d6] dark:text-[#a78bfa] text-[11px] font-semibold tracking-wider shrink-0"
                    title="Active Project Pages / Workspaces"
                >
                    <Layers size={12} className="shrink-0" />
                    <span className="hidden sm:inline">PROJECTS</span>
                </div>

                {/* Scrollable Tabs */}
                <div
                    ref={scrollContainerRef}
                    className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-1 flex-1"
                >
                    {pages.map((page, index) => {
                        const isActive = page.id === activePageId;
                        const roots = [page.path, ...(page.extraRoots || [])].filter(Boolean);
                        const validFiles = (page.openFiles || []).filter(f => {
                            if (roots.length === 0) return true;
                            if (f.path.startsWith('untitled') || f.path.startsWith('scratch:') || f.path.startsWith('unsaved/')) return true;
                            const normF = f.path.replace(/\\/g, '/').toLowerCase();
                            return roots.some(r => {
                                const normP = r.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
                                return normF.startsWith(normP + '/');
                            });
                        });
                        const openCount = validFiles.length;
                        const totalRoots = roots.length;
                        const displayPath = totalRoots > 1
                            ? `${page.path} (+${totalRoots - 1} folder${totalRoots - 1 === 1 ? '' : 's'})`
                            : (page.path || 'Scratch Workspace');

                        return (
                            <div
                                key={page.id}
                                data-project-tab-id={page.id}
                                onClick={() => onSelectPage(page.id)}
                                onDoubleClick={(e) => handleStartRename(page, e)}
                                className={`group relative flex items-center gap-2 px-3 py-1 rounded-xl text-xs font-medium cursor-pointer transition-all shrink-0 border ${
                                    isActive
                                        ? 'bg-white dark:bg-[#1f1d30] text-[#16151f] dark:text-[#f3f2f8] shadow-xs border-[rgba(22,21,40,0.12)] dark:border-white/15 font-semibold'
                                        : 'text-[#6d6b80] dark:text-[#9e9cb2] hover:text-[#16151f] dark:hover:text-[#f3f2f8] hover:bg-white/70 dark:hover:bg-white/5 border-transparent'
                                }`}
                                title={`${page.name} (${displayPath})\nDouble-click to rename`}
                            >
                                {/* Folder Icon */}
                                <FolderCode
                                    size={13}
                                    className={`shrink-0 ${
                                        isActive ? 'text-[#5838d6] dark:text-[#a78bfa]' : 'text-[#8a879c] dark:text-[#6f6d83]'
                                    }`}
                                />

                                {/* Tab Name or Inline Edit Input */}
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
                                        className="px-1 py-0 text-xs font-semibold text-[#16151f] dark:text-white bg-white dark:bg-[#141320] border border-[#5838d6] rounded outline-none w-28"
                                        autoFocus
                                        onClick={(e) => e.stopPropagation()}
                                    />
                                ) : (
                                    <span className="max-w-[130px] truncate">
                                        {page.name || `Project ${index + 1}`}
                                    </span>
                                )}

                                {/* Multi-root indicator pill */}
                                {totalRoots > 1 && (
                                    <span
                                        className="px-1.5 py-0.2 rounded-full text-[9.5px] font-mono bg-[#5838d6]/12 text-[#5838d6] dark:text-[#c4b5fd] shrink-0"
                                        title={`${totalRoots} workspace folders`}
                                    >
                                        {totalRoots}R
                                    </span>
                                )}

                                {/* Open Files Count Pill */}
                                {openCount > 0 && (
                                    <span
                                        className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono shrink-0 ${
                                            isActive
                                                ? 'bg-black/[0.05] dark:bg-white/10 text-[#16151f] dark:text-[#f3f2f8]'
                                                : 'bg-black/[0.03] dark:bg-white/5 text-[#8a879c] dark:text-[#6f6d83]'
                                        }`}
                                    >
                                        {openCount} {openCount === 1 ? 'file' : 'files'}
                                    </span>
                                )}

                                {/* Close Tab Button (shown if > 1 page) */}
                                {pages.length > 1 && (
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            onClosePage(page.id);
                                        }}
                                        className={`opacity-0 group-hover:opacity-100 p-0.5 rounded-full hover:bg-black/10 dark:hover:bg-white/10 transition-all ${
                                            isActive ? 'opacity-80' : ''
                                        }`}
                                        title="Close Project Page"
                                    >
                                        <X size={11} className="text-[#8a879c] hover:text-[#16151f] dark:hover:text-white" />
                                    </button>
                                )}
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* Right: Active Path Badge + New Project Button */}
            <div className="flex items-center gap-2 shrink-0">
                {/* Active Path Breadcrumb */}
                {activePage?.path && (
                    <div
                        className="hidden lg:flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-black/[0.03] dark:bg-white/5 border border-[rgba(22,21,40,0.05)] dark:border-white/5 text-[11px] text-[#6d6b80] dark:text-[#9e9cb2] font-mono max-w-[220px] truncate"
                        title={activePage.path}
                    >
                        <Folder size={11} className="text-[#8a879c] dark:text-[#6f6d83] shrink-0" />
                        <span className="truncate">{activePage.path}</span>
                    </div>
                )}

                {/* New Project Button with Seamless Merged Dropdown */}
                <div className="relative" ref={newMenuRef}>
                    <button
                        type="button"
                        onClick={() => setShowNewMenu(prev => !prev)}
                        className={`flex items-center gap-1.5 px-3 py-1.5 bg-[#5838d6] hover:bg-[#492bc4] active:scale-[0.99] text-white text-xs font-medium transition-all cursor-pointer ${
                            showNewMenu
                                ? 'rounded-t-xl rounded-b-none bg-[#492bc4] z-30 relative shadow-none'
                                : 'rounded-xl shadow-xs'
                        }`}
                        title="Add or Open a Project Page"
                    >
                        <Plus size={13} strokeWidth={2.4} />
                        <span>New Project</span>
                        <ChevronDown size={11} className={`transition-transform duration-150 ${showNewMenu ? 'rotate-180' : ''}`} />
                    </button>

                    {/* Merged Dropdown Menu */}
                    {showNewMenu && (
                        <div className="absolute right-0 top-full -mt-[1px] w-60 bg-white dark:bg-[#181628] rounded-b-2xl rounded-tl-2xl shadow-2xl border border-[#5838d6]/30 dark:border-white/15 py-1 z-20 text-xs backdrop-blur-xl animate-in fade-in zoom-in-95 duration-100">
                            <button
                                type="button"
                                onClick={() => {
                                    setShowNewMenu(false);
                                    if (onCreateNewProject) onCreateNewProject();
                                    else onCreateBlankPage();
                                }}
                                className="w-full px-3.5 py-2.5 text-left flex items-center gap-2.5 hover:bg-[#5838d6]/10 dark:hover:bg-[#5838d6]/20 text-[#16151f] dark:text-[#f3f2f8] transition-colors font-medium"
                            >
                                <FolderPlus size={15} className="text-[#5838d6] dark:text-[#a78bfa] shrink-0" />
                                <div>
                                    <div className="font-semibold text-[12px]">New Project...</div>
                                    <div className="text-[10px] text-[#8a879c] dark:text-[#6f6d83]">Configure name & location</div>
                                </div>
                            </button>

                            <button
                                type="button"
                                onClick={() => {
                                    setShowNewMenu(false);
                                    onCreatePageFromFolder();
                                }}
                                className="w-full px-3.5 py-2.5 text-left flex items-center gap-2.5 hover:bg-[#5838d6]/10 dark:hover:bg-[#5838d6]/20 text-[#16151f] dark:text-[#f3f2f8] transition-colors font-medium border-t border-[rgba(22,21,40,0.06)] dark:border-white/5"
                            >
                                <FolderOpen size={15} className="text-[#5838d6] dark:text-[#a78bfa] shrink-0" />
                                <div>
                                    <div className="font-semibold text-[12px]">Open Folder...</div>
                                    <div className="text-[10px] text-[#8a879c] dark:text-[#6f6d83]">Select directory on disk</div>
                                </div>
                            </button>

                            <button
                                type="button"
                                onClick={() => {
                                    setShowNewMenu(false);
                                    onCreateBlankPage();
                                }}
                                className="w-full px-3.5 py-2.5 text-left flex items-center gap-2.5 hover:bg-[#5838d6]/10 dark:hover:bg-[#5838d6]/20 text-[#16151f] dark:text-[#f3f2f8] transition-colors font-medium border-t border-[rgba(22,21,40,0.06)] dark:border-white/5"
                            >
                                <Sparkles size={15} className="text-[#f59e0b] shrink-0" />
                                <div>
                                    <div className="font-semibold text-[12px]">New Blank Workspace</div>
                                    <div className="text-[10px] text-[#8a879c] dark:text-[#6f6d83]">Start scratch project page</div>
                                </div>
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </nav>
    );
};
