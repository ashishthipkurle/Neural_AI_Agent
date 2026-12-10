import React, { useState, useEffect, useCallback } from 'react';
import {
    Play,
    Square,
    RotateCcw,
    Pause,
    ArrowDown,
    ArrowUp,
    CornerDownRight,
    ChevronDown,
    ChevronRight,
    Plus,
    Trash2,
    FileCode,
    Settings,
    RefreshCw,
    X,
    Bug,
} from 'lucide-react';
import { api } from '../../lib/api';
import type {
    DebugLaunchConfig,
    DebugScope,
    DebugStackFrame,
    DebugVariable,
} from '../../types/electron';

export interface BreakpointEntry {
    filePath: string;
    line: number;
    enabled: boolean;
}

export interface WatchEntry {
    id: string;
    expression: string;
    value?: string;
    type?: string;
}

export interface DebugSidebarProps {
    workspaceRoots: string[];
    activeFile: string | null;
    debugStatus: 'idle' | 'starting' | 'running' | 'paused' | 'stopped';
    configs: DebugLaunchConfig[];
    selectedConfigId: string;
    onSelectConfigId: (id: string) => void;
    onRefreshConfigs: () => void;
    onStartDebug: (config?: DebugLaunchConfig) => void;
    onStopDebug: () => void;
    onRestartDebug: () => void;
    onContinueDebug: () => void;
    onPauseDebug: () => void;
    onStepOver: () => void;
    onStepInto: () => void;
    onStepOut: () => void;
    onOpenLaunchJson: () => void;
    stackFrames: DebugStackFrame[];
    activeFrameId: number | null;
    onSelectFrame: (frame: DebugStackFrame) => void;
    breakpoints: BreakpointEntry[];
    onToggleBreakpointEnabled: (filePath: string, line: number) => void;
    onRemoveBreakpoint: (filePath: string, line: number) => void;
    onClearBreakpoints: () => void;
    onJumpToFile: (filePath: string, line: number, col?: number) => void;
    onClose?: () => void;
}

interface ExpandableVarNodeProps {
    variable: DebugVariable;
    depth?: number;
}

const ExpandableVarNode: React.FC<ExpandableVarNodeProps> = ({ variable, depth = 0 }) => {
    const [expanded, setExpanded] = useState(false);
    const [children, setChildren] = useState<DebugVariable[]>([]);
    const [loading, setLoading] = useState(false);

    const hasChildren = variable.variablesReference > 0;

    const handleToggle = async () => {
        if (!hasChildren) return;
        const next = !expanded;
        setExpanded(next);
        if (next && children.length === 0 && api.debug?.variables) {
            setLoading(true);
            try {
                const vars = await api.debug.variables(variable.variablesReference);
                setChildren(vars);
            } catch {
                setChildren([]);
            } finally {
                setLoading(false);
            }
        }
    };

    return (
        <div>
            <div
                onClick={handleToggle}
                style={{ paddingLeft: `${8 + depth * 12}px` }}
                className={`flex items-center gap-1.5 py-0.5 pr-2 text-[11px] font-mono rounded hover:bg-black/[0.04] dark:hover:bg-white/[0.04] ${
                    hasChildren ? 'cursor-pointer' : 'cursor-default'
                }`}
            >
                <span className="w-3 flex items-center justify-center shrink-0 text-[#6d6b80] dark:text-[#9a97b0]">
                    {hasChildren ? (
                        expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />
                    ) : null}
                </span>
                <span className="text-[#5838d6] dark:text-[#b4a0ff] font-medium shrink-0">
                    {variable.name}:
                </span>
                <span className="text-[#16151f] dark:text-[#e2e0ee] truncate" title={variable.value}>
                    {variable.value}
                </span>
                {variable.type && (
                    <span className="text-[9.5px] text-[#8a879c] dark:text-[#6c6984] ml-auto shrink-0">
                        {variable.type}
                    </span>
                )}
            </div>
            {expanded && (
                <div>
                    {loading ? (
                        <div
                            style={{ paddingLeft: `${22 + depth * 12}px` }}
                            className="text-[10px] text-[#8a879c] py-0.5 font-mono"
                        >
                            Loading...
                        </div>
                    ) : (
                        children.map((child, idx) => (
                            <ExpandableVarNode key={`${child.name}-${idx}`} variable={child} depth={depth + 1} />
                        ))
                    )}
                </div>
            )}
        </div>
    );
};

export const DebugSidebar: React.FC<DebugSidebarProps> = ({
    workspaceRoots,
    activeFile,
    debugStatus,
    configs,
    selectedConfigId,
    onSelectConfigId,
    onRefreshConfigs,
    onStartDebug,
    onStopDebug,
    onRestartDebug,
    onContinueDebug,
    onPauseDebug,
    onStepOver,
    onStepInto,
    onStepOut,
    onOpenLaunchJson,
    stackFrames,
    activeFrameId,
    onSelectFrame,
    breakpoints,
    onToggleBreakpointEnabled,
    onRemoveBreakpoint,
    onClearBreakpoints,
    onJumpToFile,
    onClose,
}) => {
    const [varsExpanded, setVarsExpanded] = useState(true);
    const [watchExpanded, setWatchExpanded] = useState(true);
    const [stackExpanded, setStackExpanded] = useState(true);
    const [bpsExpanded, setBpsExpanded] = useState(true);

    const [scopes, setScopes] = useState<Array<DebugScope & { vars: DebugVariable[] }>>([]);
    const [watches, setWatches] = useState<WatchEntry[]>([]);
    const [newWatchExpr, setNewWatchExpr] = useState('');
    const [addingWatch, setAddingWatch] = useState(false);

    const isActive = debugStatus === 'starting' || debugStatus === 'running' || debugStatus === 'paused';
    const isPaused = debugStatus === 'paused';

    const selectedConfig = configs.find((c) => c.id === selectedConfigId) || configs[0];

    // Load scopes & variables when paused frame changes
    const loadVariables = useCallback(async (frameId: number | null) => {
        if (!isPaused || frameId === null || !api.debug?.scopes || !api.debug?.variables) {
            setScopes([]);
            return;
        }
        try {
            const rawScopes = await api.debug.scopes(frameId);
            const loaded = await Promise.all(
                rawScopes.map(async (s) => {
                    if (s.expensive && s.name.toLowerCase().includes('global')) {
                        return { ...s, vars: [] };
                    }
                    try {
                        const vars = await api.debug!.variables(s.variablesReference);
                        return { ...s, vars };
                    } catch {
                        return { ...s, vars: [] };
                    }
                })
            );
            setScopes(loaded);
        } catch {
            setScopes([]);
        }
    }, [isPaused]);

    // Re-evaluate watch expressions when paused frame changes
    const refreshWatches = useCallback(async (frameId: number | null) => {
        if (!isPaused || !api.debug?.evaluate) return;
        setWatches((prev) => {
            if (prev.length === 0) return prev;
            void Promise.all(
                prev.map(async (w) => {
                    try {
                        const res = await api.debug!.evaluate({
                            expression: w.expression,
                            frameId: frameId ?? undefined,
                            context: 'watch',
                        });
                        return { ...w, value: res.result, type: res.type };
                    } catch (err: any) {
                        return { ...w, value: `<${err?.message || 'not available'}>`, type: 'error' };
                    }
                })
            ).then((updated) => setWatches(updated));
            return prev;
        });
    }, [isPaused]);

    useEffect(() => {
        if (isPaused) {
            void loadVariables(activeFrameId);
            void refreshWatches(activeFrameId);
        } else {
            setScopes([]);
        }
    }, [isPaused, activeFrameId, loadVariables, refreshWatches]);

    const handleAddWatch = async () => {
        const expr = newWatchExpr.trim();
        if (!expr) return;
        const entry: WatchEntry = { id: `w-${Date.now()}`, expression: expr };
        if (isPaused && api.debug?.evaluate) {
            try {
                const res = await api.debug.evaluate({
                    expression: expr,
                    frameId: activeFrameId ?? undefined,
                    context: 'watch',
                });
                entry.value = res.result;
                entry.type = res.type;
            } catch (err: any) {
                entry.value = `<${err?.message || 'error'}>`;
            }
        }
        setWatches((prev) => [...prev, entry]);
        setNewWatchExpr('');
        setAddingWatch(false);
    };

    return (
        <section
            aria-label="Run and Debug panel"
            className="w-full h-full bg-[#fafbfe] dark:bg-[#141320] flex flex-col select-none overflow-hidden"
        >
            {/* Header */}
            <div className="h-10 px-3 border-b border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)] flex items-center justify-between shrink-0">
                <div className="flex items-center gap-1.5 min-w-0">
                    <Bug size={13} className="text-[#7c5cff] shrink-0" />
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[#6d6b80] dark:text-[#9a97b0] truncate">
                        Run & Debug
                    </span>
                </div>
                <div className="flex items-center gap-1 text-[#6d6b80] dark:text-[#9a97b0]">
                    <button
                        type="button"
                        onClick={onRefreshConfigs}
                        title="Refresh Debug Configurations"
                        className="p-1 rounded hover:bg-black/[0.05] dark:hover:bg-white/[0.06] hover:text-[#16151f] dark:hover:text-white transition-colors"
                    >
                        <RefreshCw size={12} />
                    </button>
                    <button
                        type="button"
                        onClick={onOpenLaunchJson}
                        title="Open or Create .vscode/launch.json"
                        className="p-1 rounded hover:bg-black/[0.05] dark:hover:bg-white/[0.06] hover:text-[#16151f] dark:hover:text-white transition-colors"
                    >
                        <Settings size={12} />
                    </button>
                    {onClose && (
                        <button
                            type="button"
                            onClick={onClose}
                            title="Close"
                            className="p-1 rounded hover:bg-black/[0.05] dark:hover:bg-white/[0.06] hover:text-[#16151f] dark:hover:text-white transition-colors"
                        >
                            <X size={13} />
                        </button>
                    )}
                </div>
            </div>

            {/* Launch Bar */}
            <div className="p-2.5 border-b border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)] space-y-2 shrink-0">
                <div className="flex items-center gap-1.5">
                    {!isActive ? (
                        <button
                            type="button"
                            onClick={() => onStartDebug(selectedConfig)}
                            disabled={!selectedConfig && !activeFile}
                            title="Start Debugging (F5)"
                            className="p-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white transition-colors shrink-0 shadow-xs"
                        >
                            <Play size={13} fill="currentColor" />
                        </button>
                    ) : (
                        <button
                            type="button"
                            onClick={onStopDebug}
                            title="Stop Debugging (Shift+F5)"
                            className="p-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white transition-colors shrink-0 shadow-xs"
                        >
                            <Square size={12} fill="currentColor" />
                        </button>
                    )}

                    <select
                        value={selectedConfig?.id || ''}
                        onChange={(e) => onSelectConfigId(e.target.value)}
                        className="flex-1 min-w-0 px-2 py-1.5 rounded-lg bg-white dark:bg-[#1e1d2e] border border-[rgba(22,21,40,0.12)] dark:border-white/[0.12] text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] outline-none focus:border-[#7c5cff]"
                    >
                        {configs.length === 0 ? (
                            <option value="">
                                {workspaceRoots.length === 0
                                    ? 'Open a folder or Python/JS file'
                                    : 'No launch configs detected'}
                            </option>
                        ) : (
                            configs.map((cfg) => (
                                <option key={cfg.id} value={cfg.id}>
                                    {cfg.name} ({cfg.source === 'launch.json' ? 'launch.json' : cfg.type})
                                </option>
                            ))
                        )}
                    </select>
                </div>

                {/* Active Debug Controls */}
                {isActive && (
                    <div className="flex items-center justify-between px-1.5 py-1 rounded-lg bg-white dark:bg-[#1e1d2e] border border-[rgba(22,21,40,0.08)] dark:border-white/[0.08]">
                        <div className="flex items-center gap-1">
                            {isPaused ? (
                                <button
                                    type="button"
                                    onClick={onContinueDebug}
                                    title="Continue (F5)"
                                    className="p-1 rounded hover:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                                >
                                    <Play size={13} fill="currentColor" />
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    onClick={onPauseDebug}
                                    title="Pause"
                                    className="p-1 rounded hover:bg-amber-500/15 text-amber-600 dark:text-amber-400"
                                >
                                    <Pause size={13} />
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={onStepOver}
                                disabled={!isPaused}
                                title="Step Over (F10)"
                                className="p-1 rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.08] text-[#16151f] dark:text-slate-200 disabled:opacity-30"
                            >
                                <CornerDownRight size={13} />
                            </button>
                            <button
                                type="button"
                                onClick={onStepInto}
                                disabled={!isPaused}
                                title="Step Into (F11)"
                                className="p-1 rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.08] text-[#16151f] dark:text-slate-200 disabled:opacity-30"
                            >
                                <ArrowDown size={13} />
                            </button>
                            <button
                                type="button"
                                onClick={onStepOut}
                                disabled={!isPaused}
                                title="Step Out (Shift+F11)"
                                className="p-1 rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.08] text-[#16151f] dark:text-slate-200 disabled:opacity-30"
                            >
                                <ArrowUp size={13} />
                            </button>
                            <button
                                type="button"
                                onClick={onRestartDebug}
                                title="Restart"
                                className="p-1 rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.08] text-[#16151f] dark:text-slate-200"
                            >
                                <RotateCcw size={12} />
                            </button>
                        </div>
                        <span
                            className={`text-[9.5px] font-semibold px-1.5 py-0.5 rounded-full ${
                                isPaused
                                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            }`}
                        >
                            {isPaused ? 'PAUSED' : debugStatus.toUpperCase()}
                        </span>
                    </div>
                )}
            </div>

            {/* Accordion Panels */}
            <div className="flex-1 overflow-y-auto p-2 space-y-2">
                {/* VARIABLES */}
                <div className="rounded-xl border border-[rgba(22,21,40,0.06)] dark:border-white/[0.06] bg-white/60 dark:bg-white/[0.02] overflow-hidden">
                    <div
                        onClick={() => setVarsExpanded((v) => !v)}
                        className="flex items-center justify-between px-2.5 py-1.5 bg-black/[0.02] dark:bg-white/[0.02] cursor-pointer"
                    >
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#16151f] dark:text-white">
                            {varsExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                            <span>Variables</span>
                        </div>
                    </div>
                    {varsExpanded && (
                        <div className="p-1.5 space-y-1">
                            {!isPaused ? (
                                <div className="px-2 py-1.5 text-[10.5px] text-[#8a879c] dark:text-[#6c6984] font-mono">
                                    {isActive ? 'Pause execution to inspect variables' : 'Not debugging'}
                                </div>
                            ) : scopes.length === 0 ? (
                                <div className="px-2 py-1.5 text-[10.5px] text-[#8a879c] font-mono">
                                    No variables in frame
                                </div>
                            ) : (
                                scopes.map((scope) => (
                                    <div key={scope.variablesReference} className="space-y-0.5">
                                        <div className="px-1.5 text-[10px] font-semibold uppercase tracking-wide text-[#6d6b80] dark:text-[#9a97b0]">
                                            {scope.name} ({scope.vars.length})
                                        </div>
                                        {scope.vars.map((v, idx) => (
                                            <ExpandableVarNode key={`${scope.variablesReference}-${v.name}-${idx}`} variable={v} />
                                        ))}
                                    </div>
                                ))
                            )}
                        </div>
                    )}
                </div>

                {/* WATCH */}
                <div className="rounded-xl border border-[rgba(22,21,40,0.06)] dark:border-white/[0.06] bg-white/60 dark:bg-white/[0.02] overflow-hidden">
                    <div
                        onClick={() => setWatchExpanded((v) => !v)}
                        className="flex items-center justify-between px-2.5 py-1.5 bg-black/[0.02] dark:bg-white/[0.02] cursor-pointer"
                    >
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#16151f] dark:text-white">
                            {watchExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                            <span>Watch</span>
                        </div>
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                setWatchExpanded(true);
                                setAddingWatch(true);
                            }}
                            title="Add Watch Expression"
                            className="p-0.5 rounded hover:bg-black/[0.06] dark:hover:bg-white/10 text-[#6d6b80] dark:text-[#9a97b0]"
                        >
                            <Plus size={12} />
                        </button>
                    </div>
                    {watchExpanded && (
                        <div className="p-1.5 space-y-1 font-mono text-[11px]">
                            {addingWatch && (
                                <div className="flex items-center gap-1 px-1">
                                    <input
                                        autoFocus
                                        type="text"
                                        value={newWatchExpr}
                                        onChange={(e) => setNewWatchExpr(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter') void handleAddWatch();
                                            else if (e.key === 'Escape') {
                                                setAddingWatch(false);
                                                setNewWatchExpr('');
                                            }
                                        }}
                                        placeholder="Expression (e.g. user.id)"
                                        className="flex-1 px-2 py-1 rounded bg-white dark:bg-[#121319] border border-[#7c5cff]/60 text-[11px] text-[#16151f] dark:text-white outline-none"
                                    />
                                </div>
                            )}
                            {watches.length === 0 && !addingWatch ? (
                                <div className="px-2 py-1.5 text-[10.5px] text-[#8a879c] dark:text-[#6c6984]">
                                    Click + to watch an expression
                                </div>
                            ) : (
                                watches.map((w) => (
                                    <div
                                        key={w.id}
                                        className="group flex items-center justify-between px-2 py-0.5 rounded hover:bg-black/[0.04] dark:hover:bg-white/[0.04]"
                                    >
                                        <div className="flex items-center gap-1.5 min-w-0">
                                            <span className="text-[#5838d6] dark:text-[#b4a0ff] font-medium shrink-0">
                                                {w.expression}:
                                            </span>
                                            <span className="text-[#16151f] dark:text-slate-200 truncate">
                                                {w.value ?? (isPaused ? '...' : '<not running>')}
                                            </span>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => setWatches((prev) => prev.filter((x) => x.id !== w.id))}
                                            className="opacity-0 group-hover:opacity-100 p-0.5 text-[#8a879c] hover:text-rose-500"
                                            title="Remove watch"
                                        >
                                            <X size={10} />
                                        </button>
                                    </div>
                                ))
                            )}
                        </div>
                    )}
                </div>

                {/* CALL STACK */}
                <div className="rounded-xl border border-[rgba(22,21,40,0.06)] dark:border-white/[0.06] bg-white/60 dark:bg-white/[0.02] overflow-hidden">
                    <div
                        onClick={() => setStackExpanded((v) => !v)}
                        className="flex items-center justify-between px-2.5 py-1.5 bg-black/[0.02] dark:bg-white/[0.02] cursor-pointer"
                    >
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#16151f] dark:text-white">
                            {stackExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                            <span>Call Stack</span>
                        </div>
                        {stackFrames.length > 0 && (
                            <span className="px-1.5 rounded-full text-[10px] bg-black/[0.06] dark:bg-white/10 font-mono text-[#6d6b80] dark:text-[#9a97b0]">
                                {stackFrames.length}
                            </span>
                        )}
                    </div>
                    {stackExpanded && (
                        <div className="p-1.5 space-y-0.5 font-mono text-[11px]">
                            {stackFrames.length === 0 ? (
                                <div className="px-2 py-1.5 text-[10.5px] text-[#8a879c] dark:text-[#6c6984]">
                                    {isActive ? 'Running...' : 'No active call stack'}
                                </div>
                            ) : (
                                stackFrames.map((frame) => {
                                    const selected = frame.id === activeFrameId;
                                    const fileName = frame.filePath ? frame.filePath.split(/[\\/]/).pop() : '<unknown>';
                                    return (
                                        <button
                                            key={frame.id}
                                            type="button"
                                            onClick={() => onSelectFrame(frame)}
                                            className={`w-full text-left px-2 py-1 rounded-lg flex items-center justify-between gap-2 transition-colors ${
                                                selected
                                                    ? 'bg-[#7c5cff]/15 text-[#5838d6] dark:text-[#d8b4fe]'
                                                    : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.04] text-[#16151f] dark:text-slate-200'
                                            }`}
                                        >
                                            <span className="truncate font-medium">{frame.name}</span>
                                            <span className="text-[10px] text-[#8a879c] dark:text-[#9a97b0] shrink-0">
                                                {fileName}:{frame.line}
                                            </span>
                                        </button>
                                    );
                                })
                            )}
                        </div>
                    )}
                </div>

                {/* BREAKPOINTS */}
                <div className="rounded-xl border border-[rgba(22,21,40,0.06)] dark:border-white/[0.06] bg-white/60 dark:bg-white/[0.02] overflow-hidden">
                    <div
                        onClick={() => setBpsExpanded((v) => !v)}
                        className="flex items-center justify-between px-2.5 py-1.5 bg-black/[0.02] dark:bg-white/[0.02] cursor-pointer"
                    >
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#16151f] dark:text-white">
                            {bpsExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                            <span>Breakpoints</span>
                        </div>
                        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                            {breakpoints.length > 0 && (
                                <button
                                    type="button"
                                    onClick={onClearBreakpoints}
                                    title="Remove All Breakpoints"
                                    className="p-0.5 rounded hover:bg-black/[0.06] dark:hover:bg-white/10 text-[#8a879c] hover:text-rose-500"
                                >
                                    <Trash2 size={11} />
                                </button>
                            )}
                            <span className="px-1.5 rounded-full text-[10px] bg-black/[0.06] dark:bg-white/10 font-mono text-[#6d6b80] dark:text-[#9a97b0]">
                                {breakpoints.length}
                            </span>
                        </div>
                    </div>
                    {bpsExpanded && (
                        <div className="p-1.5 space-y-0.5 font-mono text-[11px]">
                            {breakpoints.length === 0 ? (
                                <div className="px-2 py-1.5 text-[10.5px] text-[#8a879c] dark:text-[#6c6984]">
                                    Click editor gutter next to line numbers to toggle breakpoints
                                </div>
                            ) : (
                                breakpoints.map((bp) => {
                                    const fileName = bp.filePath.split(/[\\/]/).pop() || bp.filePath;
                                    return (
                                        <div
                                            key={`${bp.filePath}:${bp.line}`}
                                            onClick={() => onJumpToFile(bp.filePath, bp.line)}
                                            className="group flex items-center justify-between px-2 py-1 rounded-lg hover:bg-black/[0.04] dark:hover:bg-white/[0.04] cursor-pointer"
                                        >
                                            <div className="flex items-center gap-1.5 min-w-0">
                                                <input
                                                    type="checkbox"
                                                    checked={bp.enabled}
                                                    onChange={(e) => {
                                                        e.stopPropagation();
                                                        onToggleBreakpointEnabled(bp.filePath, bp.line);
                                                    }}
                                                    onClick={(e) => e.stopPropagation()}
                                                    className="accent-[#7c5cff] cursor-pointer"
                                                />
                                                <FileCode size={11} className="text-[#7c5cff] shrink-0" />
                                                <span className="truncate text-[#16151f] dark:text-slate-200">{fileName}</span>
                                                <span className="text-[10px] text-[#8a879c] shrink-0">:{bp.line}</span>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    onRemoveBreakpoint(bp.filePath, bp.line);
                                                }}
                                                className="opacity-0 group-hover:opacity-100 p-0.5 text-[#8a879c] hover:text-rose-500"
                                                title="Remove breakpoint"
                                            >
                                                <X size={10} />
                                            </button>
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    )}
                </div>
            </div>
        </section>
    );
};
