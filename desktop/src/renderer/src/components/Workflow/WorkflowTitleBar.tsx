import React, { useState, useEffect, useRef } from 'react';
import {
    Sparkles,
    FolderOpen,
    Play,
    Square,
    Save,
    Clock,
    Trash2,
    Minus,
    Maximize2,
    Minimize2,
    X,
    Check,
    AlertTriangle,
    Calendar,
    ChevronDown
} from 'lucide-react';

interface WorkflowTitleBarProps {
    workflowName: string;
    nodeCount: number;
    edgeCount: number;
    isRunning: boolean;
    isSaving: boolean;
    hasUnsavedChanges: boolean;
    activeScheduleCron?: string | null;
    onChangeTitle: (name: string) => void;
    onBrowseSaved: () => void;
    onRun: () => void;
    onStop: () => void;
    onSave: () => void;
    onSetSchedule: (cron: string) => void;
    onRemoveSchedule?: () => void;
    onClear: () => void;
    onClose: () => void;
}

export const WorkflowTitleBar: React.FC<WorkflowTitleBarProps> = ({
    workflowName,
    nodeCount,
    edgeCount,
    isRunning,
    isSaving,
    hasUnsavedChanges,
    activeScheduleCron,
    onChangeTitle,
    onBrowseSaved,
    onRun,
    onStop,
    onSave,
    onSetSchedule,
    onRemoveSchedule,
    onClear,
    onClose
}) => {
    // Window state
    const [isMaximized, setIsMaximized] = useState(false);
    const [isFullScreen, setIsFullScreen] = useState(false);

    // Editing title
    const [isEditingTitle, setIsEditingTitle] = useState(false);
    const [titleDraft, setTitleDraft] = useState(workflowName);
    const titleInputRef = useRef<HTMLInputElement>(null);

    // Schedule Popover state
    const [showSchedulePopover, setShowSchedulePopover] = useState(false);
    const [customCron, setCustomCron] = useState(activeScheduleCron || '0 9 * * *');
    const scheduleButtonRef = useRef<HTMLButtonElement>(null);
    const schedulePopoverRef = useRef<HTMLDivElement>(null);

    // Destructive Clear two-click confirmation
    const [isClearArmed, setIsClearArmed] = useState(false);
    const clearTimerRef = useRef<NodeJS.Timeout | null>(null);

    // Unsaved Changes close confirmation modal
    const [showCloseModal, setShowCloseModal] = useState(false);

    // Sync window state
    useEffect(() => {
        const checkState = async () => {
            if (window.api?.win?.getState) {
                const st = await window.api.win.getState();
                setIsMaximized(st.isMaximized);
                setIsFullScreen(st.isFullScreen);
            }
        };
        checkState();

        const unbind = window.api?.win?.onState?.((st) => {
            setIsMaximized(st.isMaximized);
            setIsFullScreen(st.isFullScreen);
        });

        return () => {
            unbind?.();
        };
    }, []);

    // Sync title draft with prop
    useEffect(() => {
        setTitleDraft(workflowName);
    }, [workflowName]);

    // Handle Title commit
    const handleTitleSubmit = () => {
        setIsEditingTitle(false);
        const trimmed = titleDraft.trim();
        if (trimmed) {
            onChangeTitle(trimmed);
        } else {
            setTitleDraft(workflowName);
        }
    };

    // Handle destructive clear with 3s timeout
    const handleClearClick = () => {
        if (!isClearArmed) {
            setIsClearArmed(true);
            if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
            clearTimerRef.current = setTimeout(() => {
                setIsClearArmed(false);
            }, 3000);
        } else {
            if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
            setIsClearArmed(false);
            onClear();
        }
    };

    // Close click handling (warn if unsaved)
    const handleCloseClick = () => {
        if (hasUnsavedChanges) {
            setShowCloseModal(true);
        } else {
            onClose();
        }
    };

    // Close popovers on click outside
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (
                schedulePopoverRef.current &&
                !schedulePopoverRef.current.contains(e.target as Node) &&
                scheduleButtonRef.current &&
                !scheduleButtonRef.current.contains(e.target as Node)
            ) {
                setShowSchedulePopover(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    // Schedule presets
    const PRESETS = [
        { label: 'Manual trigger', cron: '', desc: 'Trigger on demand only' },
        { label: 'Every day at 09:00', cron: '0 9 * * *', desc: 'Daily morning run' },
        { label: 'Every hour', cron: '0 * * * *', desc: 'Runs at minute 0' },
        { label: 'Every weekday at 09:00', cron: '0 9 * * 1-5', desc: 'Mon - Fri' },
        { label: 'Every Monday at 09:00', cron: '0 9 * * 1', desc: 'Weekly briefing' }
    ];

    return (
        <header
            className="h-[56px] w-full shrink-0 flex items-center justify-between px-4 select-none relative z-50 border-b border-[rgba(22,21,40,0.10)] drag-region"
            style={{
                backgroundColor: 'rgba(255, 255, 255, 0.82)',
                backdropFilter: 'blur(16px)',
                WebkitBackdropFilter: 'blur(16px)',
                isolation: 'isolate'
            }}
            role="banner"
        >
            {/* Left section: Amber sparkle mark, Editable title, Count pill */}
            <div className="flex items-center gap-3 no-drag">
                {/* Amber Sparkle Mark */}
                <div
                    className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 shadow-sm"
                    style={{
                        backgroundColor: 'rgba(245, 158, 11, 0.12)',
                        border: '1px solid rgba(245, 158, 11, 0.30)'
                    }}
                    title="Setu · Workflow Agent"
                    aria-label="Workflow Agent mark"
                >
                    <Sparkles size={16} className="text-[#d97706]" />
                </div>

                {/* Editable Workflow Title */}
                {isEditingTitle ? (
                    <input
                        ref={titleInputRef}
                        type="text"
                        value={titleDraft}
                        onChange={(e) => setTitleDraft(e.target.value)}
                        onBlur={handleTitleSubmit}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') handleTitleSubmit();
                            if (e.key === 'Escape') {
                                setTitleDraft(workflowName);
                                setIsEditingTitle(false);
                            }
                        }}
                        className="px-2 py-0.5 text-sm font-semibold text-[#16151f] bg-white border border-[#f59e0b] rounded-lg outline-none shadow-xs font-sans w-56"
                        autoFocus
                    />
                ) : (
                    <button
                        type="button"
                        onClick={() => {
                            setIsEditingTitle(true);
                            setTimeout(() => titleInputRef.current?.select(), 10);
                        }}
                        className="text-sm font-semibold text-[#16151f] hover:text-[#d97706] hover:bg-black/[0.04] px-2 py-1 rounded-lg transition-colors flex items-center gap-1.5 font-sans"
                        title="Click to rename workflow"
                        aria-label={`Workflow name: ${workflowName}. Click to rename.`}
                    >
                        <span>{workflowName}</span>
                    </button>
                )}

                {/* Live Count Pill */}
                <div
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-mono text-[#6d6b80] bg-black/[0.04] border border-[rgba(22,21,40,0.06)]"
                    aria-label={`${nodeCount} nodes, ${edgeCount} edges`}
                >
                    <span>{nodeCount} nodes</span>
                    <span className="text-[#8a879c]">·</span>
                    <span>{edgeCount} edges</span>
                    {activeScheduleCron && (
                        <>
                            <span className="text-[#8a879c]">·</span>
                            <span className="text-[#d97706] font-medium flex items-center gap-1">
                                <Clock size={10} />
                                <span>Scheduled</span>
                            </span>
                        </>
                    )}
                </div>
            </div>

            {/* Right section: Action Buttons + Window Controls */}
            <div className="flex items-center gap-2 no-drag">
                {/* Browse Workflows */}
                <button
                    type="button"
                    onClick={onBrowseSaved}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-[#16151f] hover:bg-black/[0.05] border border-[rgba(22,21,40,0.10)] transition-colors"
                    title="Browse saved workflows"
                    aria-label="Browse saved workflows"
                >
                    <FolderOpen size={13} className="text-[#6d6b80]" />
                    <span>Browse</span>
                </button>

                {/* Run / Stop Button */}
                {isRunning ? (
                    <button
                        type="button"
                        onClick={onStop}
                        className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-[#e5484d] text-white hover:bg-[#dc2626] shadow-sm transition-all animate-pulse"
                        title="Stop running workflow"
                        aria-label="Stop running workflow"
                    >
                        <Square size={12} className="fill-current" />
                        <span>Stop</span>
                    </button>
                ) : (
                    <button
                        type="button"
                        onClick={onRun}
                        disabled={nodeCount === 0}
                        className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold border-2 border-[#0f9d74] text-[#0f9d74] hover:bg-[#0f9d74]/10 transition-colors disabled:opacity-35 disabled:cursor-not-allowed"
                        title="Run workflow"
                        aria-label="Run workflow"
                    >
                        <Play size={12} className="fill-current" />
                        <span>Run</span>
                    </button>
                )}

                {/* Save Button */}
                <button
                    type="button"
                    onClick={onSave}
                    disabled={isSaving || nodeCount === 0}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-[#16151f] text-white hover:bg-[#2d2a42] transition-colors shadow-xs disabled:opacity-35 disabled:cursor-not-allowed"
                    title="Save workflow"
                    aria-label="Save workflow"
                >
                    <Save size={13} />
                    <span>{isSaving ? 'Saving...' : 'Save'}</span>
                </button>

                {/* Schedule Button & Popover */}
                <div className="relative">
                    <button
                        ref={scheduleButtonRef}
                        type="button"
                        onClick={() => setShowSchedulePopover(!showSchedulePopover)}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors ${
                            showSchedulePopover || activeScheduleCron
                                ? 'bg-amber-50 border-[#f59e0b] text-[#a16207]'
                                : 'text-[#16151f] hover:bg-black/[0.05] border-[rgba(22,21,40,0.10)]'
                        }`}
                        title="Configure recurring schedule"
                        aria-label="Configure schedule"
                        aria-expanded={showSchedulePopover}
                    >
                        <Clock size={13} className={activeScheduleCron ? 'text-[#d97706]' : 'text-[#6d6b80]'} />
                        <span>Schedule</span>
                    </button>

                    {/* Schedule Popover */}
                    {showSchedulePopover && (
                        <div
                            ref={schedulePopoverRef}
                            className="absolute right-0 top-full mt-2 w-72 rounded-2xl bg-white/98 border border-[rgba(22,21,40,0.12)] shadow-2xl p-3 text-xs z-50 animate-in fade-in slide-in-from-top-1 backdrop-blur-xl"
                            role="dialog"
                            aria-label="Schedule configuration"
                        >
                            <div className="flex items-center justify-between pb-2 mb-2 border-b border-[rgba(22,21,40,0.08)]">
                                <span className="font-semibold text-[#16151f]">Schedule Execution</span>
                                <span className="text-[10px] text-[#8a879c] font-mono">Cron</span>
                            </div>

                            <div className="space-y-1 mb-3">
                                {PRESETS.map((preset) => {
                                    const isSelected = (activeScheduleCron || '') === preset.cron;
                                    return (
                                        <button
                                            key={preset.label}
                                            type="button"
                                            onClick={() => {
                                                if (preset.cron) {
                                                    setCustomCron(preset.cron);
                                                    onSetSchedule(preset.cron);
                                                } else {
                                                    onRemoveSchedule?.();
                                                }
                                                setShowSchedulePopover(false);
                                            }}
                                            className={`w-full text-left px-2.5 py-1.5 rounded-xl flex items-center justify-between transition-colors ${
                                                isSelected
                                                    ? 'bg-amber-500/15 text-[#a16207] font-semibold'
                                                    : 'hover:bg-black/[0.04] text-[#16151f]'
                                            }`}
                                        >
                                            <div>
                                                <div className="text-xs">{preset.label}</div>
                                                <div className="text-[10px] text-[#8a879c]">{preset.desc}</div>
                                            </div>
                                            {isSelected && <Check size={14} className="text-[#d97706]" />}
                                        </button>
                                    );
                                })}
                            </div>

                            <div className="pt-2 border-t border-[rgba(22,21,40,0.08)]">
                                <label className="block text-[10px] font-semibold uppercase text-[#8a879c] mb-1">
                                    Custom Cron Expression
                                </label>
                                <div className="flex items-center gap-1.5">
                                    <input
                                        type="text"
                                        value={customCron}
                                        onChange={(e) => setCustomCron(e.target.value)}
                                        placeholder="0 9 * * *"
                                        className="flex-1 px-2.5 py-1 bg-black/[0.03] border border-[rgba(22,21,40,0.12)] rounded-lg font-mono text-xs text-[#16151f] outline-none focus:border-[#f59e0b]"
                                    />
                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (customCron.trim()) {
                                                onSetSchedule(customCron.trim());
                                                setShowSchedulePopover(false);
                                            }
                                        }}
                                        className="px-2.5 py-1 rounded-lg bg-[#a16207] text-white font-medium text-xs hover:bg-[#854d0e] transition-colors"
                                    >
                                        Set
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}
                </div>

                {/* Destructive Clear Button (2-click confirmation) */}
                <button
                    type="button"
                    onClick={handleClearClick}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium transition-all ${
                        isClearArmed
                            ? 'bg-[#e5484d] text-white shadow-sm ring-2 ring-red-300'
                            : 'text-[#6d6b80] hover:text-[#e5484d] hover:bg-red-50 border border-transparent hover:border-red-200'
                    }`}
                    title={isClearArmed ? 'Click again within 3s to clear' : 'Clear workflow canvas'}
                    aria-label={isClearArmed ? 'Click again to confirm clearing canvas' : 'Clear canvas'}
                >
                    <Trash2 size={13} />
                    <span>{isClearArmed ? 'Click again' : 'Clear'}</span>
                </button>

                {/* Divider */}
                <div className="w-px h-4 bg-[rgba(22,21,40,0.12)] mx-1" />

                {/* Window Controls (Minimize, Full Screen / Maximize, Close) */}
                <div className="flex items-center gap-1">
                    <button
                        type="button"
                        onClick={() => window.api?.win?.minimize?.()}
                        className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-black/[0.06] text-[#6d6b80] hover:text-[#16151f] transition-colors"
                        title="Minimize"
                        aria-label="Minimize window"
                    >
                        <Minus size={13} />
                    </button>

                    <button
                        type="button"
                        onClick={() => {
                            if (window.api?.win?.toggleFullScreen) {
                                window.api.win.toggleFullScreen();
                            } else if (window.api?.win?.toggleMaximize) {
                                window.api.win.toggleMaximize();
                            }
                        }}
                        className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-black/[0.06] text-[#6d6b80] hover:text-[#16151f] transition-colors"
                        title={isFullScreen || isMaximized ? 'Exit Full Screen' : 'Full Screen'}
                        aria-label={isFullScreen || isMaximized ? 'Exit full screen' : 'Enter full screen'}
                    >
                        {isFullScreen || isMaximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                    </button>

                    <button
                        type="button"
                        onClick={handleCloseClick}
                        className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[#e5484d] text-[#6d6b80] hover:text-white transition-colors"
                        title="Close"
                        aria-label="Close window"
                    >
                        <X size={14} />
                    </button>
                </div>
            </div>

            {/* Unsaved Changes Confirmation Dialog */}
            {showCloseModal && (
                <div
                    className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center z-[200] no-drag p-4 animate-in fade-in"
                    role="alertdialog"
                    aria-modal="true"
                    aria-labelledby="unsaved-title"
                >
                    <div className="w-96 rounded-2xl bg-white border border-[rgba(22,21,40,0.12)] shadow-2xl p-5 text-left">
                        <div className="flex items-center gap-3 mb-3">
                            <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-[#d97706] shrink-0">
                                <AlertTriangle size={20} />
                            </div>
                            <div>
                                <h3 id="unsaved-title" className="text-sm font-semibold text-[#16151f]">
                                    Unsaved Workflow Changes
                                </h3>
                                <p className="text-xs text-[#6d6b80]">
                                    You have modified this workflow. Do you want to save before closing?
                                </p>
                            </div>
                        </div>

                        <div className="flex items-center justify-end gap-2 mt-5">
                            <button
                                type="button"
                                onClick={() => setShowCloseModal(false)}
                                className="px-3 py-1.5 rounded-xl text-xs font-medium text-[#6d6b80] hover:bg-black/[0.05] transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setShowCloseModal(false);
                                    onClose();
                                }}
                                className="px-3 py-1.5 rounded-xl text-xs font-medium text-[#e5484d] hover:bg-red-50 transition-colors"
                            >
                                Discard & Close
                            </button>
                            <button
                                type="button"
                                onClick={async () => {
                                    await onSave();
                                    setShowCloseModal(false);
                                    onClose();
                                }}
                                className="px-3.5 py-1.5 rounded-xl text-xs font-medium bg-[#16151f] text-white hover:bg-[#2d2a42] transition-colors"
                            >
                                Save & Close
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </header>
    );
};
