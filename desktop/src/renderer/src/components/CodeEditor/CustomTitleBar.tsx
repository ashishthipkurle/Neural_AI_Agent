import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
    Minus,
    Maximize2,
    Minimize2,
    X,
    Bell,
    ChevronRight,
    Code2,
    FolderOpen,
    Save,
    Play,
    AlertTriangle,
    Sliders,
    Sparkles,
    Check,
    Trash2
} from 'lucide-react';

interface CustomTitleBarProps {
    projectName: string;
    activeFilePath: string | null;
    isAgentRunning: boolean;
    hasUnsavedChanges: boolean;
    onNewFile: () => void;
    onOpenFolder: () => void;
    onAddFolderToWorkspace?: () => void;
    onOpenWorkspaceFile?: () => void;
    onSaveWorkspaceFile?: () => void;
    onSave: () => void;
    onToggleTerminal: () => void;
    onRunCode?: () => void;
    onOpenTaskRunner?: () => void;
    onCloseWindow: () => void;
    onOpenSettings?: () => void;
}

export const CustomTitleBar: React.FC<CustomTitleBarProps> = ({
    projectName,
    activeFilePath,
    isAgentRunning,
    hasUnsavedChanges,
    onNewFile,
    onOpenFolder,
    onAddFolderToWorkspace,
    onOpenWorkspaceFile,
    onSaveWorkspaceFile,
    onSave,
    onToggleTerminal,
    onRunCode,
    onOpenTaskRunner,
    onCloseWindow,
    onOpenSettings
}) => {
    const [isMaximized, setIsMaximized] = useState(false);
    const [isFullScreen, setIsFullScreen] = useState(false);
    const [activeMenu, setActiveMenu] = useState<string | null>(null);
    const [showCloseConfirm, setShowCloseConfirm] = useState(false);
    const [showNotifications, setShowNotifications] = useState(false);
    const [notifications, setNotifications] = useState<Array<{ id: string; title: string; time: string; read: boolean }>>([
        { id: '1', title: 'Neural Code v1.0 initialized with local offline fonts', time: 'Just now', read: false },
        { id: '2', title: 'Monaco editor loaded with Neural Light theme', time: '1m ago', read: false }
    ]);

    const menuRef = useRef<HTMLDivElement>(null);
    const notifRef = useRef<HTMLDivElement>(null);

    // Listen to window state updates from main process
    useEffect(() => {
        const checkInitial = async () => {
            if (window.api?.win?.getState) {
                const st = await window.api.win.getState();
                setIsMaximized(st.isMaximized);
                setIsFullScreen(st.isFullScreen);
            }
        };
        checkInitial();

        const unbind = window.api?.win?.onState?.((state) => {
            setIsMaximized(state.isMaximized);
            setIsFullScreen(state.isFullScreen);
        });

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'F11') {
                e.preventDefault();
                window.api?.win?.toggleFullScreen?.();
            }
        };
        window.addEventListener('keydown', handleKeyDown);

        const handleClickOutside = (e: MouseEvent) => {
            if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
                setActiveMenu(null);
            }
            if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
                setShowNotifications(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);

        return () => {
            unbind?.();
            window.removeEventListener('keydown', handleKeyDown);
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, []);

    const handleDoubleClickDrag = () => {
        window.api?.win?.toggleMaximize?.();
    };

    const handleCloseClick = () => {
        if (isAgentRunning || hasUnsavedChanges) {
            setShowCloseConfirm(true);
        } else {
            onCloseWindow();
        }
    };

    // Breadcrumb path computation
    const breadcrumbs = React.useMemo(() => {
        const base = projectName || 'Workspace';
        if (!activeFilePath) return [base];
        const clean = activeFilePath.replace(/\\/g, '/');
        const parts = clean.split('/').filter(Boolean);
        if (parts.length > 3) {
            return [base, '…', parts[parts.length - 2], parts[parts.length - 1]];
        }
        return [base, ...parts.slice(-2)];
    }, [projectName, activeFilePath]);

    const unreadCount = notifications.filter(n => !n.read).length;

    return (
        <>
            <header
                onDoubleClick={handleDoubleClickDrag}
                style={{ WebkitAppRegion: 'drag' } as any}
                className="h-[46px] w-full bg-[#f5f6fb]/90 dark:bg-[#0c0b14]/90 backdrop-blur-md border-b border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] flex items-center justify-between px-3 select-none z-50 shrink-0"
            >
                {/* Left: Conic Logo Mark + Menus */}
                <div
                    ref={menuRef}
                    style={{ WebkitAppRegion: 'no-drag' } as any}
                    className="flex items-center gap-3"
                >
                    {/* Brand mark with rotating conic gradient border */}
                    <div className="flex items-center gap-2 pr-3 border-r border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)]">
                        <div className="relative w-7 h-7 rounded-[9px] p-[1.5px] overflow-hidden flex items-center justify-center">
                            <div className="absolute inset-[-100%] animate-conic-spin bg-[conic-gradient(from_0deg,transparent_0deg,#7c5cff_90deg,#5838d6_180deg,#7c5cff_270deg,transparent_360deg)]" />
                            <div className="relative w-full h-full rounded-[8px] bg-white dark:bg-[#141320] flex items-center justify-center text-[#5838d6] dark:text-[#a78bfa] shadow-sm">
                                <Code2 size={14} strokeWidth={2.4} />
                            </div>
                        </div>
                        <div className="flex items-baseline gap-1">
                            <span className="font-serif text-[17px] font-normal text-[#16151f] dark:text-[#f3f2f8] tracking-tight">
                                Sutra
                            </span>
                            <span className="font-['Geist'] text-xs font-semibold text-[#5838d6] dark:text-[#a78bfa]">
                                Code
                            </span>
                        </div>
                    </div>

                    {/* Menus: File, Edit, View, Go, Run */}
                    <div className="flex items-center text-[12px] text-[#6d6b80] dark:text-[#9a97b0] font-medium relative">
                        {/* File */}
                        <div className="relative">
                            <button
                                onClick={() => setActiveMenu(activeMenu === 'file' ? null : 'file')}
                                className={`px-2.5 py-1 rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.05] hover:text-[#16151f] dark:hover:text-[#f3f2f8] transition-colors ${
                                    activeMenu === 'file' ? 'bg-black/[0.06] dark:bg-white/[0.08] text-[#16151f] dark:text-[#f3f2f8]' : ''
                                }`}
                            >
                                File
                            </button>
                            {activeMenu === 'file' && (
                                <div className="absolute left-0 top-full mt-1 w-52 rounded-xl bg-white/95 dark:bg-[#141320]/95 backdrop-blur-xl border border-[rgba(22,21,40,0.10)] dark:border-[rgba(255,255,255,0.10)] shadow-xl py-1 text-xs text-[#16151f] dark:text-[#f3f2f8] z-50 animate-in fade-in slide-in-from-top-1">
                                    <button
                                        onClick={() => { onNewFile(); setActiveMenu(null); }}
                                        className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] flex items-center justify-between"
                                    >
                                        <span>New File</span>
                                        <span className="text-[10px] text-[#8a879c] font-mono">Ctrl+N</span>
                                    </button>
                                    <button
                                        onClick={() => { onOpenFolder(); setActiveMenu(null); }}
                                        className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] flex items-center justify-between"
                                    >
                                        <span>Open Folder…</span>
                                        <span className="text-[10px] text-[#8a879c] font-mono">Ctrl+O</span>
                                    </button>
                                    {onAddFolderToWorkspace && (
                                        <button
                                            onClick={() => { onAddFolderToWorkspace(); setActiveMenu(null); }}
                                            className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] flex items-center justify-between"
                                        >
                                            <span>Add Folder to Workspace…</span>
                                        </button>
                                    )}
                                    {onOpenWorkspaceFile && (
                                        <button
                                            onClick={() => { onOpenWorkspaceFile(); setActiveMenu(null); }}
                                            className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] flex items-center justify-between"
                                        >
                                            <span>Open Workspace from File…</span>
                                        </button>
                                    )}
                                    {onSaveWorkspaceFile && (
                                        <button
                                            onClick={() => { onSaveWorkspaceFile(); setActiveMenu(null); }}
                                            className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] flex items-center justify-between"
                                        >
                                            <span>Save Workspace As…</span>
                                        </button>
                                    )}
                                    <div className="h-px bg-[rgba(22,21,40,0.06)] dark:bg-[rgba(255,255,255,0.06)] my-1" />
                                    <button
                                        onClick={() => { onSave(); setActiveMenu(null); }}
                                        className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] flex items-center justify-between"
                                    >
                                        <span>Save</span>
                                        <span className="text-[10px] text-[#8a879c] font-mono">Ctrl+S</span>
                                    </button>
                                    {onOpenSettings && (
                                        <button
                                            onClick={() => { onOpenSettings(); setActiveMenu(null); }}
                                            className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] flex items-center justify-between"
                                        >
                                            <span>Preferences…</span>
                                            <span className="text-[10px] text-[#8a879c] font-mono">Ctrl+,</span>
                                        </button>
                                    )}
                                    <div className="h-px bg-[rgba(22,21,40,0.06)] dark:bg-[rgba(255,255,255,0.06)] my-1" />
                                    <button
                                        onClick={() => { handleCloseClick(); setActiveMenu(null); }}
                                        className="w-full px-3 py-1.5 text-left hover:bg-[#e5484d]/10 hover:text-[#e5484d] flex items-center justify-between"
                                    >
                                        <span>Close Window</span>
                                        <span className="text-[10px] text-[#8a879c] font-mono">Alt+F4</span>
                                    </button>
                                </div>
                            )}
                        </div>

                        {/* Edit */}
                        <div className="relative">
                            <button
                                onClick={() => setActiveMenu(activeMenu === 'edit' ? null : 'edit')}
                                className={`px-2.5 py-1 rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.05] hover:text-[#16151f] dark:hover:text-[#f3f2f8] transition-colors ${
                                    activeMenu === 'edit' ? 'bg-black/[0.06] dark:bg-white/[0.08] text-[#16151f] dark:text-[#f3f2f8]' : ''
                                }`}
                            >
                                Edit
                            </button>
                            {activeMenu === 'edit' && (
                                <div className="absolute left-0 top-full mt-1 w-48 rounded-xl bg-white/95 dark:bg-[#141320]/95 backdrop-blur-xl border border-[rgba(22,21,40,0.10)] dark:border-[rgba(255,255,255,0.10)] shadow-xl py-1 text-xs text-[#16151f] dark:text-[#f3f2f8] z-50 animate-in fade-in slide-in-from-top-1">
                                    <div className="px-3 py-1 text-[10px] text-[#8a879c] uppercase tracking-wider font-semibold">Editing</div>
                                    <button
                                        onClick={() => setActiveMenu(null)}
                                        className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] flex items-center justify-between"
                                    >
                                        <span>Undo</span>
                                        <span className="text-[10px] text-[#8a879c] font-mono">Ctrl+Z</span>
                                    </button>
                                    <button
                                        onClick={() => setActiveMenu(null)}
                                        className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] flex items-center justify-between"
                                    >
                                        <span>Redo</span>
                                        <span className="text-[10px] text-[#8a879c] font-mono">Ctrl+Y</span>
                                    </button>
                                </div>
                            )}
                        </div>

                        {/* View */}
                        <div className="relative">
                            <button
                                onClick={() => setActiveMenu(activeMenu === 'view' ? null : 'view')}
                                className={`px-2.5 py-1 rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.05] hover:text-[#16151f] dark:hover:text-[#f3f2f8] transition-colors ${
                                    activeMenu === 'view' ? 'bg-black/[0.06] dark:bg-white/[0.08] text-[#16151f] dark:text-[#f3f2f8]' : ''
                                }`}
                            >
                                View
                            </button>
                            {activeMenu === 'view' && (
                                <div className="absolute left-0 top-full mt-1 w-52 rounded-xl bg-white/95 dark:bg-[#141320]/95 backdrop-blur-xl border border-[rgba(22,21,40,0.10)] dark:border-[rgba(255,255,255,0.10)] shadow-xl py-1 text-xs text-[#16151f] dark:text-[#f3f2f8] z-50 animate-in fade-in slide-in-from-top-1">
                                    <button
                                        onClick={() => { onToggleTerminal(); setActiveMenu(null); }}
                                        className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] flex items-center justify-between"
                                    >
                                        <span>Toggle Terminal</span>
                                        <span className="text-[10px] text-[#8a879c] font-mono">Ctrl+`</span>
                                    </button>
                                    <button
                                        onClick={() => { window.api?.win?.toggleFullScreen?.(); setActiveMenu(null); }}
                                        className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] flex items-center justify-between"
                                    >
                                        <span>Toggle Full Screen</span>
                                        <span className="text-[10px] text-[#8a879c] font-mono">F11</span>
                                    </button>
                                </div>
                            )}
                        </div>

                        {/* Go */}
                        <div className="relative">
                            <button
                                onClick={() => setActiveMenu(activeMenu === 'go' ? null : 'go')}
                                className={`px-2.5 py-1 rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.05] hover:text-[#16151f] dark:hover:text-[#f3f2f8] transition-colors ${
                                    activeMenu === 'go' ? 'bg-black/[0.06] dark:bg-white/[0.08] text-[#16151f] dark:text-[#f3f2f8]' : ''
                                }`}
                            >
                                Go
                            </button>
                            {activeMenu === 'go' && (
                                <div className="absolute left-0 top-full mt-1 w-48 rounded-xl bg-white/95 dark:bg-[#141320]/95 backdrop-blur-xl border border-[rgba(22,21,40,0.10)] dark:border-[rgba(255,255,255,0.10)] shadow-xl py-1 text-xs text-[#16151f] dark:text-[#f3f2f8] z-50 animate-in fade-in slide-in-from-top-1">
                                    <button
                                        onClick={() => setActiveMenu(null)}
                                        className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] flex items-center justify-between"
                                    >
                                        <span>Go to File…</span>
                                        <span className="text-[10px] text-[#8a879c] font-mono">Ctrl+P</span>
                                    </button>
                                    <button
                                        onClick={() => setActiveMenu(null)}
                                        className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] flex items-center justify-between"
                                    >
                                        <span>Go to Line…</span>
                                        <span className="text-[10px] text-[#8a879c] font-mono">Ctrl+G</span>
                                    </button>
                                </div>
                            )}
                        </div>

                        {/* Run */}
                        <div className="relative">
                            <button
                                onClick={() => setActiveMenu(activeMenu === 'run' ? null : 'run')}
                                className={`px-2.5 py-1 rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.05] hover:text-[#16151f] transition-colors flex items-center gap-1 text-[#0f9d74] ${
                                    activeMenu === 'run' ? 'bg-black/[0.06] dark:bg-white/[0.08]' : ''
                                }`}
                            >
                                <Play size={11} fill="currentColor" />
                                <span>Run</span>
                            </button>
                            {activeMenu === 'run' && (
                                <div className="absolute left-0 top-full mt-1 w-52 rounded-xl bg-white/95 dark:bg-[#141320]/95 backdrop-blur-xl border border-[rgba(22,21,40,0.10)] dark:border-[rgba(255,255,255,0.10)] shadow-xl py-1 text-xs text-[#16151f] dark:text-[#f3f2f8] z-50 animate-in fade-in slide-in-from-top-1 font-mono">
                                    <button
                                        onClick={() => { onRunCode?.(); setActiveMenu(null); }}
                                        className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] flex items-center justify-between"
                                    >
                                        <span>Start Debugging</span>
                                        <span className="text-[10px] text-[#8a879c]">F5</span>
                                    </button>
                                    <button
                                        onClick={() => { onRunCode?.(); setActiveMenu(null); }}
                                        className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] flex items-center justify-between"
                                    >
                                        <span>Run Without Debugging</span>
                                        <span className="text-[10px] text-[#8a879c]">Ctrl+F5</span>
                                    </button>
                                    <div className="h-px bg-[rgba(22,21,40,0.06)] dark:bg-[rgba(255,255,255,0.06)] my-1" />
                                    <button
                                        onClick={() => { onOpenTaskRunner?.(); setActiveMenu(null); }}
                                        className="w-full px-3 py-1.5 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] flex items-center justify-between"
                                    >
                                        <span>Run Task…</span>
                                        <span className="text-[10px] text-[#8a879c]">Alt+T</span>
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {/* Centre: Breadcrumb Pill (hidden under 1180px) */}
                <div
                    style={{ WebkitAppRegion: 'no-drag' } as any}
                    className="hidden min-[1180px]:flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-white/80 dark:bg-[#1a1829]/80 border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] shadow-sm text-xs font-mono text-[#6d6b80] dark:text-[#9a97b0]"
                >
                    {breadcrumbs.map((crumb, idx) => (
                        <React.Fragment key={idx}>
                            {idx > 0 && <ChevronRight size={11} className="text-[#8a879c] dark:text-[#6c6984]" />}
                            <span
                                className={idx === breadcrumbs.length - 1 ? 'text-[#16151f] dark:text-[#f3f2f8] font-semibold' : 'hover:text-[#16151f] dark:hover:text-[#f3f2f8] cursor-pointer'}
                            >
                                {crumb}
                            </span>
                        </React.Fragment>
                    ))}
                    {hasUnsavedChanges && (
                        <div className="w-1.5 h-1.5 rounded-full bg-[#d97706] ml-1" title="Unsaved changes" />
                    )}
                </div>

                {/* Right: Notifications, Avatar, Divider, Window Controls */}
                <div
                    style={{ WebkitAppRegion: 'no-drag' } as any}
                    className="flex items-center gap-2"
                >
                    {/* Notification Center */}
                    <div ref={notifRef} className="relative">
                        <button
                            onClick={() => setShowNotifications(!showNotifications)}
                            title="Notifications"
                            className="p-1.5 rounded-lg text-[#6d6b80] dark:text-[#9a97b0] hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.05] transition-colors relative"
                        >
                            <Bell size={14} />
                            {unreadCount > 0 && (
                                <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-[#7c5cff]" />
                            )}
                            {isAgentRunning && (
                                <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-[#7c5cff] animate-ping" />
                            )}
                        </button>

                        {showNotifications && (
                            <div className="absolute right-0 top-full mt-2 w-72 rounded-2xl bg-white/95 dark:bg-[#141320]/95 backdrop-blur-xl border border-[rgba(22,21,40,0.10)] dark:border-[rgba(255,255,255,0.10)] shadow-2xl p-3 z-50 animate-in fade-in slide-in-from-top-2">
                                <div className="flex items-center justify-between pb-2 border-b border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)] mb-2">
                                    <span className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8]">Notifications</span>
                                    {notifications.length > 0 && (
                                        <button
                                            onClick={() => setNotifications([])}
                                            className="text-[10px] text-[#6d6b80] hover:text-[#e5484d] flex items-center gap-1 transition-colors"
                                        >
                                            <Trash2 size={11} /> Clear
                                        </button>
                                    )}
                                </div>
                                <div className="space-y-2 max-h-48 overflow-y-auto">
                                    {notifications.length > 0 ? (
                                        notifications.map((n) => (
                                            <div key={n.id} className="p-2 rounded-lg bg-black/[0.02] dark:bg-white/[0.02] text-xs">
                                                <div className="font-medium text-[#16151f] dark:text-[#f3f2f8]">{n.title}</div>
                                                <div className="text-[10px] text-[#8a879c] dark:text-[#6c6984] mt-0.5">{n.time}</div>
                                            </div>
                                        ))
                                    ) : (
                                        <div className="py-4 text-center text-xs text-[#8a879c] dark:text-[#6c6984]">
                                            No new notifications
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>

                    <div className="w-px h-4 bg-[rgba(22,21,40,0.12)] dark:bg-[rgba(255,255,255,0.12)] mx-1" />

                    {/* Window Controls: 38x30px buttons */}
                    <div className="flex items-center">
                        <button
                            onClick={() => window.api?.win?.minimize?.()}
                            aria-label="Minimize"
                            className="w-[38px] h-[30px] flex items-center justify-center text-[#6d6b80] dark:text-[#9a97b0] hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.06] dark:hover:bg-white/[0.06] rounded-md transition-colors"
                        >
                            <Minus size={14} />
                        </button>
                        <button
                            onClick={() => window.api?.win?.toggleFullScreen?.()}
                            aria-label={isFullScreen ? 'Exit full screen' : 'Full screen'}
                            title={isFullScreen ? 'Exit full screen (F11)' : 'Full screen (F11)'}
                            className="w-[38px] h-[30px] flex items-center justify-center text-[#6d6b80] dark:text-[#9a97b0] hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.06] dark:hover:bg-white/[0.06] rounded-md transition-colors"
                        >
                            {isFullScreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                        </button>
                        <button
                            onClick={handleCloseClick}
                            aria-label="Close"
                            className="w-[38px] h-[30px] flex items-center justify-center text-[#6d6b80] dark:text-[#9a97b0] hover:text-white hover:bg-[#e5484d] rounded-md transition-colors"
                        >
                            <X size={15} />
                        </button>
                    </div>
                </div>
            </header>

            {/* Close Confirmation Modal */}
            {showCloseConfirm && (typeof document !== 'undefined' ? createPortal(
                <div className="fixed inset-0 z-[99999] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="w-full max-w-[380px] rounded-2xl bg-white/95 dark:bg-[#141320]/95 backdrop-blur-xl border border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.10)] p-6 shadow-2xl animate-in zoom-in-95">
                        <div className="flex items-center gap-3 text-[#d97706] mb-3">
                            <div className="p-2 rounded-xl bg-[#d97706]/10">
                                <AlertTriangle size={20} />
                            </div>
                            <h3 className="text-sm font-semibold text-[#16151f] dark:text-[#f3f2f8]">Stop agent and exit?</h3>
                        </div>
                        <p className="text-xs text-[#6d6b80] dark:text-[#9a97b0] leading-relaxed mb-5">
                            {isAgentRunning
                                ? 'The AI Coding Agent is actively executing tasks. Exiting now may interrupt file writes.'
                                : 'You have unsaved changes in your active editor. Unsaved work will be discarded.'}
                        </p>
                        <div className="flex items-center justify-end gap-2.5">
                            <button
                                onClick={() => setShowCloseConfirm(false)}
                                className="px-3.5 py-1.5 rounded-xl border border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.10)] text-xs font-medium text-[#16151f] dark:text-[#f3f2f8] hover:bg-black/[0.04] dark:hover:bg-white/[0.04] transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={() => {
                                    setShowCloseConfirm(false);
                                    onCloseWindow();
                                }}
                                className="px-4 py-1.5 rounded-xl bg-[#e5484d] text-white text-xs font-medium shadow-sm hover:bg-[#d03d42] transition-colors"
                            >
                                Exit
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            ) : null)}
        </>
    );
};
