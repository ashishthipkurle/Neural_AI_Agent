import React, { useState, useEffect, useCallback } from 'react';
import {
    GitBranch,
    GitCommit,
    Check,
    RefreshCw,
    X,
    ChevronDown,
    Plus,
    Minus,
    RotateCcw,
    Trash2,
    ArrowUp,
    ArrowDown,
    CheckCircle2,
    FolderGit2,
    FileText
} from 'lucide-react';
import { api } from '../../lib/api';
import type { GitStatusResult, GitStatusFile, GitBranchesResult } from '../../types/electron';

interface SourceControlSidebarProps {
    rootPath: string | null;
    branchName?: string;
    onClose?: () => void;
    onOpenDiff?: (filePath: string, staged: boolean) => void;
    onOpenFile?: (filePath: string) => void;
    onBranchChange?: (branch: string) => void;
}

export const SourceControlSidebar: React.FC<SourceControlSidebarProps> = ({
    rootPath,
    onClose,
    onOpenDiff,
    onOpenFile,
    onBranchChange
}) => {
    const [status, setStatus] = useState<GitStatusResult>({
        isRepo: true,
        branch: 'main',
        ahead: 0,
        behind: 0,
        staged: [],
        unstaged: [],
        untracked: []
    });
    const [branches, setBranches] = useState<GitBranchesResult>({
        current: 'main',
        local: ['main'],
        remote: []
    });
    const [commitMessage, setCommitMessage] = useState('');
    const [isAmending, setIsAmending] = useState(false);
    const [loading, setLoading] = useState(false);
    const [syncing, setSyncing] = useState(false);
    const [showBranchDropdown, setShowBranchDropdown] = useState(false);
    const [newBranchInput, setNewBranchInput] = useState('');
    const [showNewBranchModal, setShowNewBranchModal] = useState(false);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);

    /* ========================= FETCH GIT STATUS ========================= */
    const refreshStatus = useCallback(async () => {
        if (!rootPath || !api?.git?.status) return;
        setLoading(true);
        setErrorMessage(null);
        try {
            const res = await api.git.status(rootPath);
            setStatus(res);
            if (res.branch && onBranchChange) {
                onBranchChange(res.branch);
            }

            if (res.isRepo && api.git.branches) {
                const bRes = await api.git.branches(rootPath);
                setBranches(bRes);
            }
        } catch (err: any) {
            console.error('Failed to get git status:', err);
            setErrorMessage(err.message || 'Failed to inspect git repository');
        } finally {
            setLoading(false);
        }
    }, [rootPath, onBranchChange]);

    useEffect(() => {
        refreshStatus();
    }, [refreshStatus]);

    /* ========================= INIT REPO ========================= */
    const handleInitRepo = async () => {
        if (!rootPath || !api?.git?.init) return;
        setLoading(true);
        try {
            await api.git.init(rootPath);
            await refreshStatus();
        } catch (err: any) {
            setErrorMessage(err.message || 'Failed to initialize git repository');
        } finally {
            setLoading(false);
        }
    };

    /* ========================= STAGING ACTIONS ========================= */
    const handleStageFile = async (filePath: string, e?: React.MouseEvent) => {
        e?.stopPropagation();
        if (!rootPath || !api?.git?.stage) return;
        await api.git.stage({ rootPath, filePaths: [filePath] });
        await refreshStatus();
    };

    const handleStageAll = async (e?: React.MouseEvent) => {
        e?.stopPropagation();
        if (!rootPath || !api?.git?.stageAll) return;
        await api.git.stageAll(rootPath);
        await refreshStatus();
    };

    const handleUnstageFile = async (filePath: string, e?: React.MouseEvent) => {
        e?.stopPropagation();
        if (!rootPath || !api?.git?.unstage) return;
        await api.git.unstage({ rootPath, filePaths: [filePath] });
        await refreshStatus();
    };

    const handleUnstageAll = async (e?: React.MouseEvent) => {
        e?.stopPropagation();
        if (!rootPath || !api?.git?.unstageAll) return;
        await api.git.unstageAll(rootPath);
        await refreshStatus();
    };

    const handleDiscardFile = async (filePath: string, isUntracked: boolean, e?: React.MouseEvent) => {
        e?.stopPropagation();
        const msg = isUntracked
            ? `Permanently delete untracked file "${filePath}"?`
            : `Discard all working changes in "${filePath}"?`;
        if (!window.confirm(msg)) return;

        if (!rootPath || !api?.git?.discard) return;
        await api.git.discard({ rootPath, filePath, untracked: isUntracked });
        await refreshStatus();
    };

    /* ========================= COMMIT ========================= */
    const handleCommit = async () => {
        if (!rootPath || !commitMessage.trim() || !api?.git?.commit) return;

        // If nothing is staged but unstaged or untracked exist, ask to stage all
        if (status.staged.length === 0 && (status.unstaged.length > 0 || status.untracked.length > 0)) {
            const stageAndCommit = window.confirm('No changes are staged. Would you like to stage all changes and commit?');
            if (!stageAndCommit) return;
            if (api.git.stageAll) {
                await api.git.stageAll(rootPath);
            }
        }

        setLoading(true);
        setErrorMessage(null);
        try {
            const res = await api.git.commit({
                rootPath,
                message: commitMessage.trim(),
                amend: isAmending
            });
            if (res.success) {
                setCommitMessage('');
                setIsAmending(false);
                await refreshStatus();
            } else {
                setErrorMessage(res.error || 'Commit failed');
            }
        } catch (err: any) {
            setErrorMessage(err.message || 'Commit failed');
        } finally {
            setLoading(false);
        }
    };

    /* ========================= BRANCH OPERATIONS ========================= */
    const handleCheckout = async (branch: string) => {
        if (!rootPath || !api?.git?.checkout) return;
        setShowBranchDropdown(false);
        setLoading(true);
        try {
            const res = await api.git.checkout({ rootPath, branch });
            if (!res.success && res.error) {
                setErrorMessage(res.error);
            }
            await refreshStatus();
        } catch (err: any) {
            setErrorMessage(err.message || 'Checkout failed');
        } finally {
            setLoading(false);
        }
    };

    const handleCreateBranch = async () => {
        if (!rootPath || !newBranchInput.trim() || !api?.git?.createBranch) return;
        setLoading(true);
        try {
            const res = await api.git.createBranch({ rootPath, branch: newBranchInput.trim() });
            if (!res.success && res.error) {
                setErrorMessage(res.error);
            }
            setNewBranchInput('');
            setShowNewBranchModal(false);
            await refreshStatus();
        } catch (err: any) {
            setErrorMessage(err.message || 'Create branch failed');
        } finally {
            setLoading(false);
        }
    };

    /* ========================= SYNC (PUSH / PULL) ========================= */
    const handleSync = async (action: 'push' | 'pull') => {
        if (!rootPath || !api?.git?.sync) return;
        setSyncing(true);
        setErrorMessage(null);
        try {
            const res = await api.git.sync({ rootPath, action });
            if (!res.success && res.error) {
                setErrorMessage(res.error);
            }
            await refreshStatus();
        } catch (err: any) {
            setErrorMessage(err.message || `Git ${action} failed`);
        } finally {
            setSyncing(false);
        }
    };

    /* ========================= STATUS BADGE HELPER ========================= */
    const renderStatusBadge = (letter: string) => {
        let color = 'text-[#d97706]'; // default amber M
        if (letter === 'A' || letter === 'U') color = 'text-[#0f9d74]';
        else if (letter === 'D') color = 'text-[#e5484d]';
        else if (letter === 'R') color = 'text-[#0ea5e9]';
        return <span className={`text-[10px] font-bold font-mono ${color}`}>{letter}</span>;
    };

    /* ========================= NOT A GIT REPO STATE ========================= */
    if (!status.isRepo) {
        return (
            <section
                aria-label="Source control"
                className="w-full h-full neural-glass-card flex flex-col select-none overflow-hidden"
            >
                <div className="h-10 px-3 border-b border-[rgba(22,21,40,0.06)] flex items-center justify-between">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#6d6b80]">
                        <GitBranch size={13} className="text-[#5838d6]" />
                        <span>Source Control</span>
                    </div>
                    {onClose && (
                        <button
                            onClick={onClose}
                            className="p-1 rounded hover:bg-black/[0.05] text-[#8a879c] hover:text-[#16151f] transition-colors"
                        >
                            <X size={13} />
                        </button>
                    )}
                </div>

                <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-[#6d6b80]">
                    <FolderGit2 size={36} className="text-[#5838d6]/60 mb-3" />
                    <h4 className="text-sm font-semibold text-[#16151f] mb-1">No Git Repository Found</h4>
                    <p className="text-xs text-[#8a879c] mb-4">
                        Initialize a Git repository to track file changes and create commits.
                    </p>
                    <button
                        onClick={handleInitRepo}
                        disabled={loading}
                        className="px-3.5 py-1.5 rounded-xl bg-[#5838d6] hover:bg-[#492bc4] text-white text-xs font-medium transition-colors shadow-sm disabled:opacity-50"
                    >
                        Initialize Repository
                    </button>
                </div>
            </section>
        );
    }

    const totalChanges = status.staged.length + status.unstaged.length + status.untracked.length;

    return (
        <section
            aria-label="Source control"
            className="w-full h-full neural-glass-card flex flex-col select-none overflow-hidden relative"
        >
            {/* Header */}
            <div className="h-10 px-3 border-b border-[rgba(22,21,40,0.06)] flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2 text-[11px] font-semibold text-[#16151f]">
                    <GitBranch size={13} className="text-[#5838d6]" />
                    <span className="uppercase tracking-wider text-[#6d6b80]">Git</span>

                    {/* Branch Switcher Button */}
                    <div className="relative">
                        <button
                            onClick={() => setShowBranchDropdown((p) => !p)}
                            className="flex items-center gap-1 px-2 py-0.5 rounded-md bg-black/[0.04] hover:bg-black/[0.08] text-[#16151f] font-mono text-[11px] transition-colors"
                            title="Switch Branch"
                        >
                            <span className="max-w-[90px] truncate">{status.branch || 'main'}</span>
                            <ChevronDown size={11} className="text-[#8a879c]" />
                        </button>

                        {/* Branch Dropdown */}
                        {showBranchDropdown && (
                            <div className="absolute left-0 top-full mt-1 w-52 bg-white rounded-xl shadow-xl border border-[rgba(22,21,40,0.12)] p-1.5 z-50 text-xs font-mono">
                                <div className="flex items-center justify-between px-2 py-1 text-[10px] text-[#8a879c] uppercase font-semibold border-b border-[rgba(22,21,40,0.06)] mb-1">
                                    <span>Branches</span>
                                    <button
                                        onClick={() => {
                                            setShowBranchDropdown(false);
                                            setShowNewBranchModal(true);
                                        }}
                                        className="text-[#5838d6] hover:underline"
                                    >
                                        + New
                                    </button>
                                </div>
                                <div className="max-h-48 overflow-y-auto space-y-0.5">
                                    {branches.local.map((b) => (
                                        <button
                                            key={b}
                                            onClick={() => handleCheckout(b)}
                                            className={`w-full text-left px-2 py-1 rounded-lg text-xs flex items-center justify-between transition-colors ${
                                                b === status.branch
                                                    ? 'bg-[#7c5cff]/15 text-[#5838d6] font-semibold'
                                                    : 'hover:bg-black/[0.04] text-[#16151f]'
                                            }`}
                                        >
                                            <span className="truncate">{b}</span>
                                            {b === status.branch && <Check size={11} />}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Ahead / Behind Sync Indicators */}
                    {(status.ahead > 0 || status.behind > 0) && (
                        <div className="flex items-center gap-1 text-[10px] font-mono text-[#6d6b80]">
                            {status.ahead > 0 && (
                                <span className="flex items-center text-[#0f9d74]" title={`${status.ahead} commits ahead`}>
                                    <ArrowUp size={10} />{status.ahead}
                                </span>
                            )}
                            {status.behind > 0 && (
                                <span className="flex items-center text-[#d97706]" title={`${status.behind} commits behind`}>
                                    <ArrowDown size={10} />{status.behind}
                                </span>
                            )}
                        </div>
                    )}
                </div>

                {/* Header Actions */}
                <div className="flex items-center gap-1 text-[#6d6b80]">
                    {/* Pull */}
                    <button
                        onClick={() => handleSync('pull')}
                        disabled={syncing}
                        className="p-1 rounded hover:bg-black/[0.05] text-[#8a879c] hover:text-[#16151f] transition-colors"
                        title="Pull Changes"
                    >
                        <ArrowDown size={12} className={syncing ? 'animate-bounce' : ''} />
                    </button>

                    {/* Push */}
                    <button
                        onClick={() => handleSync('push')}
                        disabled={syncing}
                        className="p-1 rounded hover:bg-black/[0.05] text-[#8a879c] hover:text-[#16151f] transition-colors"
                        title="Push Changes"
                    >
                        <ArrowUp size={12} className={syncing ? 'animate-bounce' : ''} />
                    </button>

                    {/* Refresh */}
                    <button
                        onClick={refreshStatus}
                        disabled={loading}
                        className="p-1 rounded hover:bg-black/[0.05] text-[#8a879c] hover:text-[#16151f] transition-colors"
                        title="Refresh Git Status"
                    >
                        <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
                    </button>

                    {onClose && (
                        <button
                            onClick={onClose}
                            className="p-1 rounded hover:bg-black/[0.05] text-[#8a879c] hover:text-[#16151f] transition-colors"
                            title="Close"
                        >
                            <X size={13} />
                        </button>
                    )}
                </div>
            </div>

            {/* Error Notification */}
            {errorMessage && (
                <div className="mx-3 mt-2 p-2 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-mono flex items-center justify-between">
                    <span className="truncate">{errorMessage}</span>
                    <button onClick={() => setErrorMessage(null)} className="ml-1 text-red-500">
                        <X size={11} />
                    </button>
                </div>
            )}

            {/* Commit Message Box */}
            <div className="p-3 border-b border-[rgba(22,21,40,0.06)] space-y-2 shrink-0">
                <textarea
                    value={commitMessage}
                    onChange={(e) => setCommitMessage(e.target.value)}
                    onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                            e.preventDefault();
                            handleCommit();
                        }
                    }}
                    placeholder="Message (Ctrl+Enter to commit)"
                    rows={2}
                    className="w-full p-2.5 rounded-xl bg-white border border-[rgba(22,21,40,0.10)] text-xs font-mono text-[#16151f] placeholder-[#8a879c] focus:outline-none focus:border-[#7c5cff] resize-none shadow-2xs"
                />

                <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-1.5 text-[11px] font-mono text-[#6d6b80] cursor-pointer">
                        <input
                            type="checkbox"
                            checked={isAmending}
                            onChange={(e) => setIsAmending(e.target.checked)}
                            className="rounded border-[rgba(22,21,40,0.2)] text-[#5838d6] focus:ring-0"
                        />
                        <span>Amend</span>
                    </label>

                    <button
                        onClick={handleCommit}
                        disabled={!commitMessage.trim() || totalChanges === 0}
                        className="h-7 px-3 rounded-xl bg-[#5838d6] hover:bg-[#492bc4] disabled:opacity-40 disabled:hover:bg-[#5838d6] text-white text-xs font-medium flex items-center justify-center gap-1.5 shadow-sm transition-colors"
                    >
                        <Check size={12} />
                        <span>Commit</span>
                    </button>
                </div>
            </div>

            {/* Changes Lists */}
            <div className="flex-1 p-2 overflow-y-auto space-y-3 font-mono text-xs">
                {totalChanges === 0 ? (
                    <div className="py-8 text-center text-[#8a879c] space-y-2">
                        <CheckCircle2 size={24} className="mx-auto text-[#0f9d74]/60" />
                        <div className="text-xs">No changes detected</div>
                        <div className="text-[10px] text-[#8a879c]">Working tree is clean</div>
                    </div>
                ) : (
                    <>
                        {/* Staged Changes */}
                        {status.staged.length > 0 && (
                            <div className="space-y-1">
                                <div className="flex items-center justify-between px-1.5 py-1 text-[#6d6b80] font-semibold text-[10px] uppercase tracking-wider">
                                    <span>Staged Changes ({status.staged.length})</span>
                                    <button
                                        onClick={handleUnstageAll}
                                        className="p-1 rounded hover:bg-black/[0.05] text-[#8a879c] hover:text-[#16151f]"
                                        title="Unstage All Changes"
                                    >
                                        <Minus size={11} />
                                    </button>
                                </div>

                                <div className="space-y-0.5">
                                    {status.staged.map((file) => {
                                        const basename = file.path.split(/[\\/]/).pop() || file.path;
                                        return (
                                            <div
                                                key={`staged-${file.path}`}
                                                onClick={() => onOpenDiff?.(file.path, true)}
                                                className="group flex items-center justify-between px-2 py-1 rounded-lg hover:bg-black/[0.04] cursor-pointer transition-colors"
                                                title={`Click to view staged diff: ${file.path}`}
                                            >
                                                <div className="flex items-center gap-1.5 min-w-0 pr-1">
                                                    <FileText size={11} className="text-[#8a879c] shrink-0" />
                                                    <span className="truncate text-[#16151f]">{basename}</span>
                                                    <span className="text-[9px] text-[#8a879c] truncate opacity-60">
                                                        {file.path.replace(basename, '')}
                                                    </span>
                                                </div>

                                                <div className="flex items-center gap-1 shrink-0">
                                                    {renderStatusBadge(file.status)}
                                                    <button
                                                        onClick={(e) => handleUnstageFile(file.path, e)}
                                                        className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-black/[0.08] text-[#8a879c] hover:text-[#16151f]"
                                                        title="Unstage file"
                                                    >
                                                        <Minus size={11} />
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {/* Unstaged Changes */}
                        {status.unstaged.length > 0 && (
                            <div className="space-y-1">
                                <div className="flex items-center justify-between px-1.5 py-1 text-[#6d6b80] font-semibold text-[10px] uppercase tracking-wider">
                                    <span>Changes ({status.unstaged.length})</span>
                                    <button
                                        onClick={handleStageAll}
                                        className="p-1 rounded hover:bg-black/[0.05] text-[#8a879c] hover:text-[#16151f]"
                                        title="Stage All Changes"
                                    >
                                        <Plus size={11} />
                                    </button>
                                </div>

                                <div className="space-y-0.5">
                                    {status.unstaged.map((file) => {
                                        const basename = file.path.split(/[\\/]/).pop() || file.path;
                                        return (
                                            <div
                                                key={`unstaged-${file.path}`}
                                                onClick={() => onOpenDiff?.(file.path, false)}
                                                className="group flex items-center justify-between px-2 py-1 rounded-lg hover:bg-black/[0.04] cursor-pointer transition-colors"
                                                title={`Click to view diff: ${file.path}`}
                                            >
                                                <div className="flex items-center gap-1.5 min-w-0 pr-1">
                                                    <FileText size={11} className="text-[#8a879c] shrink-0" />
                                                    <span className="truncate text-[#16151f]">{basename}</span>
                                                    <span className="text-[9px] text-[#8a879c] truncate opacity-60">
                                                        {file.path.replace(basename, '')}
                                                    </span>
                                                </div>

                                                <div className="flex items-center gap-1 shrink-0">
                                                    {renderStatusBadge(file.status)}
                                                    <button
                                                        onClick={(e) => handleDiscardFile(file.path, false, e)}
                                                        className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-black/[0.08] text-[#8a879c] hover:text-[#e5484d]"
                                                        title="Discard Changes"
                                                    >
                                                        <RotateCcw size={10} />
                                                    </button>
                                                    <button
                                                        onClick={(e) => handleStageFile(file.path, e)}
                                                        className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-black/[0.08] text-[#8a879c] hover:text-[#16151f]"
                                                        title="Stage file"
                                                    >
                                                        <Plus size={11} />
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {/* Untracked Files */}
                        {status.untracked.length > 0 && (
                            <div className="space-y-1">
                                <div className="flex items-center justify-between px-1.5 py-1 text-[#6d6b80] font-semibold text-[10px] uppercase tracking-wider">
                                    <span>Untracked ({status.untracked.length})</span>
                                    <button
                                        onClick={handleStageAll}
                                        className="p-1 rounded hover:bg-black/[0.05] text-[#8a879c] hover:text-[#16151f]"
                                        title="Stage All Untracked Files"
                                    >
                                        <Plus size={11} />
                                    </button>
                                </div>

                                <div className="space-y-0.5">
                                    {status.untracked.map((file) => {
                                        const basename = file.path.split(/[\\/]/).pop() || file.path;
                                        return (
                                            <div
                                                key={`untracked-${file.path}`}
                                                onClick={() => onOpenFile ? onOpenFile(file.path) : onOpenDiff?.(file.path, false)}
                                                className="group flex items-center justify-between px-2 py-1 rounded-lg hover:bg-black/[0.04] cursor-pointer transition-colors"
                                                title={`Untracked file: ${file.path}`}
                                            >
                                                <div className="flex items-center gap-1.5 min-w-0 pr-1">
                                                    <FileText size={11} className="text-[#8a879c] shrink-0" />
                                                    <span className="truncate text-[#16151f]">{basename}</span>
                                                    <span className="text-[9px] text-[#8a879c] truncate opacity-60">
                                                        {file.path.replace(basename, '')}
                                                    </span>
                                                </div>

                                                <div className="flex items-center gap-1 shrink-0">
                                                    <span className="text-[10px] font-bold text-[#0f9d74]">U</span>
                                                    <button
                                                        onClick={(e) => handleDiscardFile(file.path, true, e)}
                                                        className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-black/[0.08] text-[#8a879c] hover:text-[#e5484d]"
                                                        title="Delete untracked file"
                                                    >
                                                        <Trash2 size={10} />
                                                    </button>
                                                    <button
                                                        onClick={(e) => handleStageFile(file.path, e)}
                                                        className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-black/[0.08] text-[#8a879c] hover:text-[#16151f]"
                                                        title="Stage file"
                                                    >
                                                        <Plus size={11} />
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                    </>
                )}
            </div>

            {/* Create Branch Modal */}
            {showNewBranchModal && (
                <div className="absolute inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 z-50">
                    <div className="w-full bg-white rounded-xl shadow-2xl border border-[rgba(22,21,40,0.12)] p-4 space-y-3 font-mono">
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-[#16151f]">Create New Branch</span>
                            <button onClick={() => setShowNewBranchModal(false)}>
                                <X size={12} className="text-[#8a879c]" />
                            </button>
                        </div>
                        <input
                            type="text"
                            value={newBranchInput}
                            onChange={(e) => setNewBranchInput(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') handleCreateBranch();
                                if (e.key === 'Escape') setShowNewBranchModal(false);
                            }}
                            placeholder="branch-name"
                            autoFocus
                            className="w-full px-2.5 py-1.5 rounded-lg border border-[rgba(22,21,40,0.12)] text-xs text-[#16151f] focus:outline-none focus:border-[#7c5cff]"
                        />
                        <div className="flex justify-end gap-2 text-xs">
                            <button
                                onClick={() => setShowNewBranchModal(false)}
                                className="px-3 py-1 rounded-lg text-[#6d6b80] hover:bg-black/[0.05]"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={handleCreateBranch}
                                disabled={!newBranchInput.trim()}
                                className="px-3 py-1 rounded-lg bg-[#5838d6] text-white hover:bg-[#492bc4] disabled:opacity-40"
                            >
                                Create & Checkout
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </section>
    );
};
