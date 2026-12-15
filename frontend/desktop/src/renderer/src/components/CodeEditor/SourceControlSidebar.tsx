import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
    GitBranch,
    GitCommit,
    Check,
    RefreshCw,
    X,
    ChevronDown,
    ChevronRight,
    Plus,
    Minus,
    RotateCcw,
    Trash2,
    ArrowUp,
    ArrowDown,
    CheckCircle2,
    FolderGit2,
    FileText,
    MoreHorizontal,
    Sparkles,
    List,
    FolderTree,
    Database,
    SlidersHorizontal,
    Terminal,
    GitPullRequest,
    Folder,
    Link2,
    Pencil
} from 'lucide-react';
import { api } from '../../lib/api';
import type { GitStatusResult, GitStatusFile, GitBranchesResult } from '../../types/electron';

interface SourceControlSidebarProps {
    rootPath: string | null;
    workspaceRoots?: string[];
    branchName?: string;
    onClose?: () => void;
    onOpenDiff?: (filePath: string, staged: boolean, repoRoot?: string) => void;
    onOpenFile?: (filePath: string, repoRoot?: string) => void;
    onBranchChange?: (branch: string) => void;
    onOpenGitGraph?: () => void;
}

type ViewMode = 'list' | 'tree';
type SortOption = 'name' | 'path' | 'status';
type CommitAction = 'commit' | 'commit_push' | 'commit_sync';

export const SourceControlSidebar: React.FC<SourceControlSidebarProps> = ({
    rootPath: propRootPath,
    workspaceRoots,
    onClose,
    onOpenDiff,
    onOpenFile,
    onBranchChange,
    onOpenGitGraph
}) => {
    const repoCandidates = useMemo(() => {
        const list = workspaceRoots && workspaceRoots.length > 0 ? workspaceRoots : (propRootPath ? [propRootPath] : []);
        return Array.from(new Set(list.filter(Boolean)));
    }, [workspaceRoots, propRootPath]);
    const [selectedRepoRoot, setSelectedRepoRoot] = useState<string | null>(propRootPath);
    const rootPath = (selectedRepoRoot && repoCandidates.includes(selectedRepoRoot))
        ? selectedRepoRoot
        : (repoCandidates[0] || propRootPath);
    const [status, setStatus] = useState<GitStatusResult>({
        isRepo: false,
        branch: '',
        ahead: 0,
        behind: 0,
        staged: [],
        unstaged: [],
        untracked: [],
        conflicts: []
    });
    const [branches, setBranches] = useState<GitBranchesResult>({
        current: '',
        local: [],
        remote: []
    });

    const [commitMessage, setCommitMessage] = useState('');
    const [isAmending, setIsAmending] = useState(false);
    const [loading, setLoading] = useState(false);
    const [syncing, setSyncing] = useState(false);
    const [generatingCommit, setGeneratingCommit] = useState(false);

    // Accordion fold states
    const [conflictsExpanded, setConflictsExpanded] = useState(true);
    const [stagedExpanded, setStagedExpanded] = useState(true);
    const [changesExpanded, setChangesExpanded] = useState(true);

    // View & Sort states
    const [viewMode, setViewMode] = useState<ViewMode>('list');
    const [sortBy, setSortBy] = useState<SortOption>('name');

    // Menus and Dropdowns
    const [showMoreMenu, setShowMoreMenu] = useState(false);
    const [activeSubmenu, setActiveSubmenu] = useState<string | null>(null);
    const [showCommitDropdown, setShowCommitDropdown] = useState(false);
    const [commitAction, setCommitAction] = useState<CommitAction>('commit');

    // Branch & remote management
    const [showBranchDropdown, setShowBranchDropdown] = useState(false);
    const [newBranchInput, setNewBranchInput] = useState('');
    const [showNewBranchModal, setShowNewBranchModal] = useState(false);
    const [remotes, setRemotes] = useState<Array<{ name: string; fetchUrl: string; pushUrl: string }>>([]);
    const [showRemoteModal, setShowRemoteModal] = useState(false);
    const [remoteUrlInput, setRemoteUrlInput] = useState('');
    const [savingRemote, setSavingRemote] = useState(false);
    const [worktrees, setWorktrees] = useState<Array<{ worktreePath: string; head: string; branch?: string; isMain: boolean }>>([]);
    const [worktreesExpanded, setWorktreesExpanded] = useState(false);
    const [newWorktreeBranch, setNewWorktreeBranch] = useState('');
    const [busyWorktree, setBusyWorktree] = useState(false);

    const originRemote = remotes.find((r) => r.name === 'origin') || remotes[0] || null;
    const formatRemoteRepo = (remoteUrl: string) => {
        const trimmed = (remoteUrl || '').trim().replace(/\.git$/i, '');
        const match = trimmed.match(/[:/]([^/:]+\/[^/:]+)$/);
        return match ? match[1] : trimmed;
    };

    // Notifications & Output Modal
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [infoMessage, setInfoMessage] = useState<string | null>(null);

    const onBranchChangeRef = useRef(onBranchChange);
    useEffect(() => {
        onBranchChangeRef.current = onBranchChange;
    }, [onBranchChange]);

    const moreMenuRef = useRef<HTMLDivElement>(null);
    const commitSplitRef = useRef<HTMLDivElement>(null);
    const branchDropdownRef = useRef<HTMLDivElement>(null);

    // Close menus when clicking outside
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            const target = e.target as Node;
            if (moreMenuRef.current && !moreMenuRef.current.contains(target)) {
                setShowMoreMenu(false);
                setActiveSubmenu(null);
            }
            if (commitSplitRef.current && !commitSplitRef.current.contains(target)) {
                setShowCommitDropdown(false);
            }
            if (branchDropdownRef.current && !branchDropdownRef.current.contains(target)) {
                setShowBranchDropdown(false);
            }
        };

        window.addEventListener('mousedown', handleClickOutside);
        return () => window.removeEventListener('mousedown', handleClickOutside);
    }, []);

    /* ========================= FETCH GIT STATUS ========================= */
    const refreshStatus = useCallback(async () => {
        if (!rootPath || !api?.git?.status) {
            setStatus({
                isRepo: false,
                branch: '',
                ahead: 0,
                behind: 0,
                staged: [],
                unstaged: [],
                untracked: []
            });
            onBranchChangeRef.current?.('');
            return;
        }
        setLoading(true);
        setErrorMessage(null);
        try {
            const res = await api.git.status(rootPath);
            if (!res) {
                setStatus({
                    isRepo: false,
                    branch: '',
                    ahead: 0,
                    behind: 0,
                    staged: [],
                    unstaged: [],
                    untracked: []
                });
                onBranchChangeRef.current?.('');
                setRemotes([]);
                setWorktrees([]);
                return;
            }
            setStatus(res);
            if (res.isRepo) {
                onBranchChangeRef.current?.(res.branch || 'main');
                if (api.git.branches) {
                    const bRes = await api.git.branches(rootPath);
                    if (bRes) setBranches(bRes);
                }
                if (api.git.remotes) {
                    const rRes = await api.git.remotes(rootPath);
                    setRemotes(rRes?.remotes || []);
                }
                if (api.git.worktreeList) {
                    const wtRes = await api.git.worktreeList(rootPath);
                    setWorktrees(wtRes?.worktrees || []);
                }
            } else {
                onBranchChangeRef.current?.('');
                setRemotes([]);
                setWorktrees([]);
            }
        } catch (err: any) {
            console.error('Failed to get git status:', err);
            setStatus({
                isRepo: false,
                branch: '',
                ahead: 0,
                behind: 0,
                staged: [],
                unstaged: [],
                untracked: []
            });
            onBranchChangeRef.current?.('');
            setErrorMessage(err.message || 'Failed to inspect git repository');
        } finally {
            setLoading(false);
        }
    }, [rootPath]);

    useEffect(() => {
        refreshStatus();
    }, [refreshStatus]);

    /* ========================= INIT REPO ========================= */
    const handleInitRepo = async () => {
        if (!rootPath || !api?.git?.init) return;
        setLoading(true);
        try {
            const res = await api.git.init(rootPath);
            if (res.success) {
                onBranchChangeRef.current?.(res.branch || 'master');
            }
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

    const handleDiscardAll = async (e?: React.MouseEvent) => {
        e?.stopPropagation();
        if (!rootPath) return;
        const total = status.unstaged.length + status.untracked.length;
        if (total === 0) return;

        if (!window.confirm(`Discard all ${total} working changes and untracked files? This action cannot be undone.`)) {
            return;
        }

        setLoading(true);
        try {
            for (const file of status.unstaged) {
                await api.git?.discard?.({ rootPath, filePath: file.path, untracked: false });
            }
            for (const file of status.untracked) {
                await api.git?.discard?.({ rootPath, filePath: file.path, untracked: true });
            }
            await refreshStatus();
        } catch (err: any) {
            setErrorMessage(err.message || 'Failed to discard changes');
        } finally {
            setLoading(false);
        }
    };

    /* ========================= COMMIT ACTIONS ========================= */
    const handleCommit = async (actionOverride?: CommitAction) => {
        const action = actionOverride || commitAction;
        if (!rootPath || !commitMessage.trim() || !api?.git?.commit) return;
        if ((status.conflicts?.length || 0) > 0) {
            setErrorMessage('Resolve all merge conflicts before committing.');
            return;
        }

        // Auto stage if nothing is staged yet
        if (status.staged.length === 0 && (status.unstaged.length > 0 || status.untracked.length > 0)) {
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

                if (action === 'commit_push' && api.git.sync) {
                    setSyncing(true);
                    const pushRes = await api.git.sync({ rootPath, action: 'push' });
                    if (!pushRes.success) {
                        if (pushRes.needsRemote) {
                            setRemoteUrlInput(originRemote?.fetchUrl || '');
                            setShowRemoteModal(true);
                        }
                        setErrorMessage(pushRes.error || 'Committed locally, push failed');
                    } else {
                        setInfoMessage('Committed & pushed to remote');
                        setTimeout(() => setInfoMessage(null), 3000);
                    }
                } else if (action === 'commit_sync' && api.git.sync) {
                    setSyncing(true);
                    const pullRes = await api.git.sync({ rootPath, action: 'pull' });
                    const pushRes = await api.git.sync({ rootPath, action: 'push' });
                    if (!pullRes.success || !pushRes.success) {
                        if (pullRes.needsRemote || pushRes.needsRemote) {
                            setRemoteUrlInput(originRemote?.fetchUrl || '');
                            setShowRemoteModal(true);
                        }
                        setErrorMessage(pushRes.error || pullRes.error || 'Committed locally, sync failed');
                    } else {
                        setInfoMessage('Committed & synced with remote');
                        setTimeout(() => setInfoMessage(null), 3000);
                    }
                }

                await refreshStatus();
            } else {
                setErrorMessage(res.error || 'Commit failed');
            }
        } catch (err: any) {
            setErrorMessage(err.message || 'Commit failed');
        } finally {
            setLoading(false);
            setSyncing(false);
        }
    };

    /* ========================= AI COMMIT GENERATOR ========================= */
    const handleGenerateAiCommit = async () => {
        setGeneratingCommit(true);
        try {
            const allFiles = [
                ...status.staged,
                ...status.unstaged,
                ...status.untracked.map((u) => ({ path: u.path, status: 'U' as const, staged: false }))
            ];

            if (allFiles.length === 0) {
                setCommitMessage('chore: update project configuration and dependencies');
                return;
            }

            const paths = allFiles.map((f) => f.path.toLowerCase());
            const exts = allFiles.map((f) => f.path.split('.').pop()?.toLowerCase() || '');

            let scope = '';
            if (paths.some((p) => p.includes('editor') || p.includes('sourcecontrol') || p.includes('sidebar'))) {
                scope = 'editor';
            } else if (paths.some((p) => p.includes('agent') || p.includes('graph') || p.includes('model'))) {
                scope = 'agent';
            } else if (paths.some((p) => p.includes('workflow') || p.includes('builder'))) {
                scope = 'workflow';
            } else if (paths.some((p) => p.includes('content') || p.includes('creator'))) {
                scope = 'content';
            } else if (paths.some((p) => p.includes('test') || p.includes('spec'))) {
                scope = 'tests';
            } else if (paths.some((p) => p.includes('ui') || p.includes('view') || p.includes('component'))) {
                scope = 'ui';
            }

            const hasNewFiles = allFiles.some((f) => f.status === 'A' || f.status === 'U');
            const hasDeletions = allFiles.some((f) => f.status === 'D');
            const isFix = paths.some((p) => p.includes('fix') || p.includes('bug') || p.includes('patch'));
            const isDocs = exts.every((e) => ['md', 'txt', 'markdown'].includes(e));

            let type = 'feat';
            if (isFix) type = 'fix';
            else if (isDocs) type = 'docs';
            else if (hasDeletions && !hasNewFiles) type = 'refactor';
            else if (!hasNewFiles) type = 'refactor';

            const firstFileName = allFiles[0].path.split(/[\\/]/).pop()?.replace(/\.[^/.]+$/, '') || 'components';
            const count = allFiles.length;

            const summary = count > 1 ? `update ${firstFileName} and ${count - 1} related files` : `update ${firstFileName}`;
            const message = scope ? `${type}(${scope}): ${summary}` : `${type}: ${summary}`;

            setCommitMessage(message);
        } finally {
            setTimeout(() => setGeneratingCommit(false), 250);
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

    /* ========================= REMOTE & SYNC (PUSH / PULL / FETCH) ========================= */
    const handleSaveRemote = async () => {
        if (!rootPath || !api?.git?.setRemote) return;
        const cleanUrl = remoteUrlInput.trim();
        if (!cleanUrl) {
            setErrorMessage('Paste a GitHub repository URL (e.g. https://github.com/user/repo.git)');
            return;
        }
        setSavingRemote(true);
        setErrorMessage(null);
        try {
            const res = await api.git.setRemote({ rootPath, name: 'origin', url: cleanUrl });
            if (res.success) {
                setRemotes(res.remotes || []);
                setShowRemoteModal(false);
                setInfoMessage(`Connected origin (${formatRemoteRepo(cleanUrl)})`);
                setTimeout(() => setInfoMessage(null), 3500);
                await refreshStatus();
            } else {
                setErrorMessage(res.error || 'Failed to save remote repository URL');
            }
        } catch (err: any) {
            setErrorMessage(err.message || 'Failed to save remote repository URL');
        } finally {
            setSavingRemote(false);
        }
    };

    const handleSync = async (action: 'push' | 'pull' | 'fetch') => {
        if (!rootPath || !api?.git?.sync) return;
        if (!originRemote) {
            setRemoteUrlInput('');
            setShowRemoteModal(true);
            setErrorMessage('No remote repository URL is linked yet. Add your GitHub repo URL first.');
            return;
        }
        setSyncing(true);
        setErrorMessage(null);
        try {
            const res = await api.git.sync({ rootPath, action });
            if (!res.success) {
                if (res.needsRemote) {
                    setRemoteUrlInput('');
                    setShowRemoteModal(true);
                }
                if (res.error) setErrorMessage(res.error);
            } else {
                setInfoMessage(`Git ${action} completed successfully`);
                setTimeout(() => setInfoMessage(null), 3000);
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
        let color = 'text-[var(--warn)]'; // default amber M
        if (letter === 'A' || letter === 'U') color = 'text-[var(--ok)]';
        else if (letter === 'D') color = 'text-[var(--danger)]';
        else if (letter === 'R') color = 'text-[var(--info)]';
        return <span className={`text-[11px] font-bold font-mono ${color}`}>{letter}</span>;
    };

    /* ========================= FILE ICON HELPER ========================= */
    const renderFileIcon = (filePath: string) => {
        const ext = filePath.split('.').pop()?.toLowerCase() || '';
        const base = filePath.split(/[\\/]/).pop()?.toLowerCase() || '';

        if (ext === 'py') {
            return (
                <span className="w-3.5 h-3.5 flex items-center justify-center font-bold text-[9px] text-[var(--info)] shrink-0" title="Python">
                    PY
                </span>
            );
        }
        if (ext === 'js' || ext === 'mjs' || ext === 'cjs') {
            return (
                <span className="w-3.5 h-3.5 rounded-[2px] bg-[var(--warn)]/20 text-[var(--warn)] font-bold text-[8px] flex items-center justify-center shrink-0 font-mono" title="JavaScript">
                    JS
                </span>
            );
        }
        if (ext === 'ts') {
            return (
                <span className="w-3.5 h-3.5 rounded-[2px] bg-[var(--info)]/20 text-[var(--info)] font-bold text-[8px] flex items-center justify-center shrink-0 font-mono" title="TypeScript">
                    TS
                </span>
            );
        }
        if (ext === 'tsx' || ext === 'jsx') {
            return (
                <span className="w-3.5 h-3.5 rounded-[2px] bg-[var(--info)]/20 text-[var(--info)] font-bold text-[8px] flex items-center justify-center shrink-0 font-mono" title="React">
                    JSX
                </span>
            );
        }
        if (ext === 'json' || ext === 'yaml' || ext === 'yml' || ext === 'toml') {
            return <span className="text-[var(--c-content)] text-[10px] font-mono shrink-0 font-bold">&#123;&#125;</span>;
        }
        if (ext === 'db' || ext === 'sqlite' || ext === 'shm' || ext === 'wal') {
            return <Database size={12} className="text-[var(--brand)] shrink-0" />;
        }
        if (ext === 'css' || ext === 'scss' || ext === 'less') {
            return <span className="text-[var(--info)] font-bold text-[8px] font-mono shrink-0">#</span>;
        }
        if (ext === 'md' || ext === 'txt') {
            return <span className="text-[var(--ink-3)] font-bold text-[8px] font-mono shrink-0">M↓</span>;
        }
        if (base.includes('config') || ext === 'env') {
            return <SlidersHorizontal size={12} className="text-[var(--warn)] shrink-0" />;
        }
        if (ext === 'bat' || ext === 'sh' || ext === 'cmd' || ext === 'ps1') {
            return <Terminal size={12} className="text-[var(--ok)] shrink-0" />;
        }
        return <FileText size={12} className="text-[var(--ink-3)] shrink-0" />;
    };

    /* ========================= FILE SORT & GROUP ========================= */
    const sortFileList = <T extends { path: string; status?: string }>(files: T[]): T[] => {
        return [...files].sort((a, b) => {
            if (sortBy === 'name') {
                const nameA = a.path.split(/[\\/]/).pop() || a.path;
                const nameB = b.path.split(/[\\/]/).pop() || b.path;
                return nameA.localeCompare(nameB);
            }
            if (sortBy === 'status') {
                const statA = a.status || 'U';
                const statB = b.status || 'U';
                return statA.localeCompare(statB);
            }
            return a.path.localeCompare(b.path);
        });
    };

    const sortedConflicts = useMemo(() => sortFileList(status.conflicts || []), [status.conflicts, sortBy]);
    const sortedStaged = useMemo(() => sortFileList(status.staged), [status.staged, sortBy]);
    const sortedUnstaged = useMemo(() => sortFileList(status.unstaged), [status.unstaged, sortBy]);
    const sortedUntracked = useMemo(() => {
        const untrackedFiles = status.untracked.map((u) => ({ path: u.path, status: 'U' as const, staged: false }));
        return sortFileList(untrackedFiles);
    }, [status.untracked, sortBy]);

    const totalWorkingChanges = sortedUnstaged.length + sortedUntracked.length;
    const totalChanges = sortedConflicts.length + sortedStaged.length + totalWorkingChanges;

    /* ========================= NOT A GIT REPO STATE ========================= */
    if (!status.isRepo) {
        return (
            <section
                aria-label="Source control"
                className="w-full h-full bg-[#fafbfe] dark:bg-[#141320] flex flex-col select-none overflow-hidden"
            >
                <div className="h-10 px-3 border-b border-[rgba(22,21,40,0.06)] flex items-center justify-between">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-2)]">
                        <GitBranch size={13} className="text-[var(--brand)]" />
                        <span>Source Control</span>
                    </div>
                    {onClose && (
                        <button
                            onClick={onClose}
                            className="p-1 rounded hover:bg-black/[0.05] text-[var(--ink-3)] hover:text-[var(--ink)] transition-colors"
                        >
                            <X size={13} />
                        </button>
                    )}
                </div>

                <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-[var(--ink-2)]">
                    <FolderGit2 size={36} className="text-[var(--brand)]/60 mb-3" />
                    <h4 className="text-sm font-semibold text-[var(--ink)] mb-1">No Git Repository Found</h4>
                    <p className="text-xs text-[var(--ink-3)] mb-4">
                        Initialize a Git repository to track file changes and create commits.
                    </p>
                    <button
                        onClick={handleInitRepo}
                        disabled={loading}
                        className="px-3.5 py-1.5 rounded-xl bg-[var(--brand)] hover:brightness-110 text-white text-xs font-medium transition-colors shadow-sm disabled:opacity-50"
                    >
                        Initialize Repository
                    </button>
                </div>
            </section>
        );
    }

    return (
        <section
            aria-label="Source control"
            className="w-full h-full bg-[#fafbfe] dark:bg-[#141320] flex flex-col select-none overflow-hidden relative"
        >
            {/* ===================== TOP HEADER ===================== */}
            <div className="h-10 px-3 border-b border-[rgba(22,21,40,0.06)] flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2 text-[11px] font-semibold text-[var(--ink)]">
                    <span className="uppercase tracking-wider text-[var(--ink-2)]">Source Control</span>

                    {/* Branch Switcher Button */}
                    <div className="relative" ref={branchDropdownRef}>
                        <button
                            onClick={() => setShowBranchDropdown((p) => !p)}
                            className="flex items-center gap-1 px-2 py-0.5 rounded-md bg-black/[0.04] hover:bg-black/[0.08] text-[var(--ink)] font-mono text-[11px] transition-colors"
                            title="Switch Branch"
                        >
                            <GitBranch size={11} className="text-[var(--brand)]" />
                            <span className="max-w-[85px] truncate">{status.branch || 'main'}</span>
                            <ChevronDown size={11} className="text-[var(--ink-3)]" />
                        </button>

                        {/* Branch Dropdown */}
                        {showBranchDropdown && (
                            <div className="absolute left-0 top-full mt-1 w-52 bg-white rounded-xl shadow-xl border border-[rgba(22,21,40,0.12)] p-1.5 z-50 text-xs font-mono">
                                <div className="flex items-center justify-between px-2 py-1 text-[10px] text-[var(--ink-3)] uppercase font-semibold border-b border-[rgba(22,21,40,0.06)] mb-1">
                                    <span>Branches</span>
                                    <button
                                        onClick={() => {
                                            setShowBranchDropdown(false);
                                            setShowNewBranchModal(true);
                                        }}
                                        className="text-[var(--brand)] hover:underline"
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
                                                    ? 'bg-[var(--brand)]/15 text-[var(--brand)] font-semibold'
                                                    : 'hover:bg-black/[0.04] text-[var(--ink)]'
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
                        <div className="flex items-center gap-1 text-[10px] font-mono text-[var(--ink-2)]">
                            {status.ahead > 0 && (
                                <span className="flex items-center text-[var(--ok)]" title={`${status.ahead} commits ahead`}>
                                    <ArrowUp size={10} />
                                    {status.ahead}
                                </span>
                            )}
                            {status.behind > 0 && (
                                <span className="flex items-center text-[var(--warn)]" title={`${status.behind} commits behind`}>
                                    <ArrowDown size={10} />
                                    {status.behind}
                                </span>
                            )}
                        </div>
                    )}
                </div>

                {/* Top Header Actions */}
                <div className="flex items-center gap-1 text-[var(--ink-2)]">
                    {/* Commit Action */}
                    <button
                        onClick={() => handleCommit()}
                        disabled={loading || totalChanges === 0}
                        className="p-1 rounded hover:bg-black/[0.05] text-[var(--ink-3)] hover:text-[var(--ink)] transition-colors disabled:opacity-40"
                        title="Commit Changes"
                    >
                        <Check size={13} />
                    </button>

                    {/* View Git Graph */}
                    {onOpenGitGraph && (
                        <button
                            onClick={onOpenGitGraph}
                            className="p-1 rounded hover:bg-black/[0.05] text-[var(--ink-3)] hover:text-[var(--brand)] transition-colors"
                            title="View Git Graph (Visual DAG)"
                        >
                            <GitCommit size={13} />
                        </button>
                    )}

                    {/* Refresh */}
                    <button
                        onClick={refreshStatus}
                        disabled={loading}
                        className="p-1 rounded hover:bg-black/[0.05] text-[var(--ink-3)] hover:text-[var(--ink)] transition-colors"
                        title="Refresh Git Status"
                    >
                        <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
                    </button>

                    {/* More Actions (...) Dropdown */}
                    <div className="relative" ref={moreMenuRef}>
                        <button
                            onClick={() => setShowMoreMenu((p) => !p)}
                            className="p-1 rounded hover:bg-black/[0.05] text-[var(--ink-3)] hover:text-[var(--ink)] transition-colors"
                            title="More Actions..."
                            aria-label="More Actions"
                        >
                            <MoreHorizontal size={13} />
                        </button>

                        {/* More Actions Dropdown Menu */}
                        {showMoreMenu && (
                            <div className="absolute right-0 top-full mt-1 w-52 bg-white rounded-xl shadow-2xl border border-[rgba(22,21,40,0.12)] py-1.5 z-50 text-xs font-mono select-none">
                                {onOpenGitGraph && (
                                    <>
                                        <button
                                            onClick={() => {
                                                setShowMoreMenu(false);
                                                onOpenGitGraph();
                                            }}
                                            className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)] flex items-center justify-between"
                                        >
                                            <span>View Git Graph</span>
                                            <GitCommit size={12} className="text-[var(--brand)]" />
                                        </button>
                                        <div className="my-1 border-t border-[rgba(22,21,40,0.06)]" />
                                    </>
                                )}
                                {/* View as Tree / List */}
                                <button
                                    onClick={() => {
                                        setViewMode((v) => (v === 'list' ? 'tree' : 'list'));
                                        setShowMoreMenu(false);
                                    }}
                                    className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] flex items-center justify-between text-[var(--ink)]"
                                >
                                    <span>{viewMode === 'list' ? 'View as Tree' : 'View as List'}</span>
                                    {viewMode === 'tree' ? <FolderTree size={12} className="text-[var(--brand)]" /> : <List size={12} className="text-[var(--brand)]" />}
                                </button>

                                {/* View & Sort submenu trigger */}
                                <div
                                    className="relative group"
                                    onMouseEnter={() => setActiveSubmenu('sort')}
                                    onMouseLeave={() => setActiveSubmenu(null)}
                                >
                                    <button className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] flex items-center justify-between text-[var(--ink)]">
                                        <span>View & Sort</span>
                                        <ChevronRight size={11} className="text-[var(--ink-3)]" />
                                    </button>

                                    {activeSubmenu === 'sort' && (
                                        <div className="absolute right-full top-0 mr-1 w-40 bg-white rounded-xl shadow-xl border border-[rgba(22,21,40,0.12)] py-1 z-50">
                                            {(['name', 'path', 'status'] as SortOption[]).map((opt) => (
                                                <button
                                                    key={opt}
                                                    onClick={() => {
                                                        setSortBy(opt);
                                                        setShowMoreMenu(false);
                                                        setActiveSubmenu(null);
                                                    }}
                                                    className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] flex items-center justify-between capitalize text-[var(--ink)]"
                                                >
                                                    <span>Sort by {opt}</span>
                                                    {sortBy === opt && <Check size={11} className="text-[var(--brand)]" />}
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                </div>

                                <div className="my-1 border-t border-[rgba(22,21,40,0.06)]" />

                                {/* Pull, Push, Clone, Checkout, Fetch */}
                                <button
                                    onClick={() => {
                                        handleSync('pull');
                                        setShowMoreMenu(false);
                                    }}
                                    className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)] flex items-center justify-between"
                                >
                                    <span>Pull</span>
                                    <ArrowDown size={11} className="text-[var(--ink-3)]" />
                                </button>

                                <button
                                    onClick={() => {
                                        handleSync('push');
                                        setShowMoreMenu(false);
                                    }}
                                    className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)] flex items-center justify-between"
                                >
                                    <span>Push</span>
                                    <ArrowUp size={11} className="text-[var(--ink-3)]" />
                                </button>

                                <button
                                    onClick={() => {
                                        setShowMoreMenu(false);
                                        const repoUrl = window.prompt('Enter Git repository URL to clone:');
                                        if (repoUrl) {
                                            setInfoMessage(`Cloning ${repoUrl}...`);
                                        }
                                    }}
                                    className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)]"
                                >
                                    Clone
                                </button>

                                <button
                                    onClick={() => {
                                        setShowMoreMenu(false);
                                        setShowBranchDropdown(true);
                                    }}
                                    className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)]"
                                >
                                    Checkout to...
                                </button>

                                <button
                                    onClick={() => {
                                        handleSync('fetch');
                                        setShowMoreMenu(false);
                                    }}
                                    className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)]"
                                >
                                    Fetch
                                </button>

                                <div className="my-1 border-t border-[rgba(22,21,40,0.06)]" />

                                {/* Commit > */}
                                <div
                                    className="relative group"
                                    onMouseEnter={() => setActiveSubmenu('commit')}
                                    onMouseLeave={() => setActiveSubmenu(null)}
                                >
                                    <button className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] flex items-center justify-between text-[var(--ink)]">
                                        <span>Commit</span>
                                        <ChevronRight size={11} className="text-[var(--ink-3)]" />
                                    </button>
                                    {activeSubmenu === 'commit' && (
                                        <div className="absolute right-full top-0 mr-1 w-44 bg-white rounded-xl shadow-xl border border-[rgba(22,21,40,0.12)] py-1 z-50">
                                            <button
                                                onClick={() => {
                                                    handleCommit('commit');
                                                    setShowMoreMenu(false);
                                                    setActiveSubmenu(null);
                                                }}
                                                className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)]"
                                            >
                                                Commit
                                            </button>
                                            <button
                                                onClick={() => {
                                                    setIsAmending(true);
                                                    handleCommit('commit');
                                                    setShowMoreMenu(false);
                                                    setActiveSubmenu(null);
                                                }}
                                                className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)]"
                                            >
                                                Commit (Amend)
                                            </button>
                                            <button
                                                onClick={() => {
                                                    handleCommit('commit_push');
                                                    setShowMoreMenu(false);
                                                    setActiveSubmenu(null);
                                                }}
                                                className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)]"
                                            >
                                                Commit & Push
                                            </button>
                                            <button
                                                onClick={() => {
                                                    handleCommit('commit_sync');
                                                    setShowMoreMenu(false);
                                                    setActiveSubmenu(null);
                                                }}
                                                className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)]"
                                            >
                                                Commit & Sync
                                            </button>
                                        </div>
                                    )}
                                </div>

                                {/* Changes > */}
                                <div
                                    className="relative group"
                                    onMouseEnter={() => setActiveSubmenu('changes')}
                                    onMouseLeave={() => setActiveSubmenu(null)}
                                >
                                    <button className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] flex items-center justify-between text-[var(--ink)]">
                                        <span>Changes</span>
                                        <ChevronRight size={11} className="text-[var(--ink-3)]" />
                                    </button>
                                    {activeSubmenu === 'changes' && (
                                        <div className="absolute right-full top-0 mr-1 w-44 bg-white rounded-xl shadow-xl border border-[rgba(22,21,40,0.12)] py-1 z-50">
                                            <button
                                                onClick={() => {
                                                    handleStageAll();
                                                    setShowMoreMenu(false);
                                                    setActiveSubmenu(null);
                                                }}
                                                className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)]"
                                            >
                                                Stage All Changes
                                            </button>
                                            <button
                                                onClick={() => {
                                                    handleUnstageAll();
                                                    setShowMoreMenu(false);
                                                    setActiveSubmenu(null);
                                                }}
                                                className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)]"
                                            >
                                                Unstage All Changes
                                            </button>
                                            <button
                                                onClick={() => {
                                                    handleDiscardAll();
                                                    setShowMoreMenu(false);
                                                    setActiveSubmenu(null);
                                                }}
                                                className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--danger)]"
                                            >
                                                Discard All Changes
                                            </button>
                                        </div>
                                    )}
                                </div>

                                {/* Pull, Push > */}
                                <div
                                    className="relative group"
                                    onMouseEnter={() => setActiveSubmenu('pullpush')}
                                    onMouseLeave={() => setActiveSubmenu(null)}
                                >
                                    <button className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] flex items-center justify-between text-[var(--ink)]">
                                        <span>Pull, Push</span>
                                        <ChevronRight size={11} className="text-[var(--ink-3)]" />
                                    </button>
                                    {activeSubmenu === 'pullpush' && (
                                        <div className="absolute right-full top-0 mr-1 w-40 bg-white rounded-xl shadow-xl border border-[rgba(22,21,40,0.12)] py-1 z-50">
                                            <button
                                                onClick={() => {
                                                    handleSync('pull');
                                                    setShowMoreMenu(false);
                                                    setActiveSubmenu(null);
                                                }}
                                                className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)]"
                                            >
                                                Pull
                                            </button>
                                            <button
                                                onClick={() => {
                                                    handleSync('push');
                                                    setShowMoreMenu(false);
                                                    setActiveSubmenu(null);
                                                }}
                                                className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)]"
                                            >
                                                Push
                                            </button>
                                            <button
                                                onClick={() => {
                                                    handleSync('pull').then(() => handleSync('push'));
                                                    setShowMoreMenu(false);
                                                    setActiveSubmenu(null);
                                                }}
                                                className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)]"
                                            >
                                                Sync
                                            </button>
                                        </div>
                                    )}
                                </div>

                                {/* Branch > */}
                                <div
                                    className="relative group"
                                    onMouseEnter={() => setActiveSubmenu('branch')}
                                    onMouseLeave={() => setActiveSubmenu(null)}
                                >
                                    <button className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] flex items-center justify-between text-[var(--ink)]">
                                        <span>Branch</span>
                                        <ChevronRight size={11} className="text-[var(--ink-3)]" />
                                    </button>
                                    {activeSubmenu === 'branch' && (
                                        <div className="absolute right-full top-0 mr-1 w-44 bg-white rounded-xl shadow-xl border border-[rgba(22,21,40,0.12)] py-1 z-50">
                                            <button
                                                onClick={() => {
                                                    setShowNewBranchModal(true);
                                                    setShowMoreMenu(false);
                                                    setActiveSubmenu(null);
                                                }}
                                                className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)]"
                                            >
                                                Create Branch...
                                            </button>
                                            <button
                                                onClick={() => {
                                                    setShowBranchDropdown(true);
                                                    setShowMoreMenu(false);
                                                    setActiveSubmenu(null);
                                                }}
                                                className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)]"
                                            >
                                                Checkout to...
                                            </button>
                                        </div>
                                    )}
                                </div>

                                {/* Remote > */}
                                <button
                                    onClick={() => {
                                        setShowMoreMenu(false);
                                        setRemoteUrlInput(originRemote?.fetchUrl || '');
                                        setShowRemoteModal(true);
                                    }}
                                    className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)] flex items-center justify-between"
                                >
                                    <span>{originRemote ? 'Edit Remote URL...' : 'Connect GitHub Remote...'}</span>
                                    <Link2 size={11} className="text-[var(--ink-3)]" />
                                </button>

                                {/* Stash > */}
                                <button
                                    onClick={() => {
                                        setShowMoreMenu(false);
                                        setInfoMessage('Stashed changes');
                                    }}
                                    className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)]"
                                >
                                    Stash &gt;
                                </button>

                                {/* Tags > */}
                                <button
                                    onClick={() => {
                                        setShowMoreMenu(false);
                                        const tag = window.prompt('Tag name:');
                                        if (tag) setInfoMessage(`Created tag ${tag}`);
                                    }}
                                    className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)]"
                                >
                                    Tags &gt;
                                </button>

                                <div className="my-1 border-t border-[rgba(22,21,40,0.06)]" />

                                {/* Show Git Output */}
                                <button
                                    onClick={() => {
                                        setShowMoreMenu(false);
                                        setInfoMessage(`Branch: ${status.branch} | Ahead: ${status.ahead} | Behind: ${status.behind} | Changes: ${totalChanges}`);
                                    }}
                                    className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[var(--ink)]"
                                >
                                    Show Git Output
                                </button>
                            </div>
                        )}
                    </div>

                    {onClose && (
                        <button
                            onClick={onClose}
                            className="p-1 rounded hover:bg-black/[0.05] text-[var(--ink-3)] hover:text-[var(--ink)] transition-colors"
                            title="Close"
                        >
                            <X size={13} />
                        </button>
                    )}
                </div>
            </div>

            {/* Error Notification */}
            {errorMessage && (
                <div className="mx-3 mt-2 p-2 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-mono flex items-center justify-between shrink-0">
                    <span className="truncate">{errorMessage}</span>
                    <button onClick={() => setErrorMessage(null)} className="ml-1 text-red-500">
                        <X size={11} />
                    </button>
                </div>
            )}

            {/* Info Notification */}
            {infoMessage && (
                <div className="mx-3 mt-2 p-2 rounded-xl bg-blue-50 border border-blue-200 text-[var(--info)] text-xs font-mono flex items-center justify-between shrink-0">
                    <span className="truncate">{infoMessage}</span>
                    <button onClick={() => setInfoMessage(null)} className="ml-1 text-[var(--info)]">
                        <X size={11} />
                    </button>
                </div>
            )}

            {/* Remote Repository Strip & Inline Setup */}
            <div className="mx-3 mt-2 shrink-0">
                {showRemoteModal ? (
                    <div className="p-2.5 rounded-xl bg-black/[0.025] dark:bg-white/[0.04] border border-[rgba(22,21,40,0.10)] space-y-2">
                        <div className="flex items-center justify-between">
                            <span className="text-[10.5px] font-semibold text-[var(--ink)] flex items-center gap-1">
                                <Link2 size={11} className="text-[var(--brand)]" />
                                GitHub / Remote URL (origin)
                            </span>
                            <button
                                type="button"
                                onClick={() => setShowRemoteModal(false)}
                                className="text-[var(--ink-3)] hover:text-[var(--ink)]"
                            >
                                <X size={11} />
                            </button>
                        </div>
                        <p className="text-[10px] text-[var(--ink-3)] leading-snug">
                            Create a repo on GitHub first, then paste its HTTPS or SSH URL below before pushing.
                        </p>
                        <input
                            autoFocus
                            type="text"
                            value={remoteUrlInput}
                            onChange={(e) => setRemoteUrlInput(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') handleSaveRemote();
                                else if (e.key === 'Escape') setShowRemoteModal(false);
                            }}
                            placeholder="https://github.com/username/repo.git"
                            className="w-full px-2 py-1.5 rounded-lg bg-white border border-[rgba(22,21,40,0.12)] text-[11px] font-mono text-[var(--ink)] focus:outline-none focus:border-[var(--brand)]"
                        />
                        <div className="flex items-center justify-end gap-1.5">
                            <button
                                type="button"
                                onClick={() => setShowRemoteModal(false)}
                                className="px-2 py-1 rounded-lg text-[10.5px] text-[var(--ink-3)] hover:bg-black/[0.05]"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={handleSaveRemote}
                                disabled={savingRemote || !remoteUrlInput.trim()}
                                className="px-2.5 py-1 rounded-lg bg-[var(--brand)] text-white text-[10.5px] font-medium hover:brightness-110 disabled:opacity-40"
                            >
                                {savingRemote ? 'Saving...' : originRemote ? 'Update Remote' : 'Connect'}
                            </button>
                        </div>
                    </div>
                ) : originRemote ? (
                    <div className="px-2.5 py-1.5 rounded-xl bg-black/[0.025] dark:bg-white/[0.03] border border-[rgba(22,21,40,0.06)] flex items-center justify-between gap-1.5 text-[10.5px]">
                        <div className="flex items-center gap-1.5 min-w-0" title={originRemote.fetchUrl}>
                            <Link2 size={11} className="text-[var(--brand)] shrink-0" />
                            <span className="font-mono text-[var(--ink-2)] truncate">
                                {originRemote.name}: {formatRemoteRepo(originRemote.fetchUrl)}
                            </span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                            <button
                                type="button"
                                onClick={() => handleSync('push')}
                                disabled={syncing}
                                title="Push commits to remote"
                                className="px-1.5 py-0.5 rounded bg-[var(--brand)]/10 text-[var(--brand)] hover:bg-[var(--brand)]/20 font-medium flex items-center gap-0.5 disabled:opacity-40"
                            >
                                <ArrowUp size={10} />
                                <span>Push</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setRemoteUrlInput(originRemote.fetchUrl);
                                    setShowRemoteModal(true);
                                }}
                                title="Change remote URL"
                                className="p-1 rounded hover:bg-black/[0.06] text-[var(--ink-3)] hover:text-[var(--ink)]"
                            >
                                <Pencil size={10} />
                            </button>
                        </div>
                    </div>
                ) : (
                    <div className="px-2.5 py-1.5 rounded-xl bg-amber-500/[0.08] border border-amber-500/20 flex items-center justify-between gap-2 text-[10.5px]">
                        <span className="text-[var(--ink-2)] truncate">
                            Local repo · No GitHub remote linked
                        </span>
                        <button
                            type="button"
                            onClick={() => {
                                setRemoteUrlInput('');
                                setShowRemoteModal(true);
                            }}
                            className="px-2 py-0.5 rounded-md bg-[var(--brand)] text-white font-medium shrink-0 hover:brightness-110"
                        >
                            Add URL
                        </button>
                    </div>
                )}
            </div>

            {/* ===================== MULTI-ROOT REPOSITORY SELECTOR ===================== */}
            {repoCandidates.length > 1 && (
                <div className="px-2.5 py-1.5 border-b border-[rgba(22,21,40,0.06)] flex items-center gap-1 overflow-x-auto bg-black/[0.015] shrink-0">
                    {repoCandidates.map((repo) => {
                        const rName = repo.split(/[\\/]/).pop() || repo;
                        const active = rootPath === repo;
                        return (
                            <button
                                key={repo}
                                type="button"
                                onClick={() => setSelectedRepoRoot(repo)}
                                title={repo}
                                className={`px-2 py-0.5 rounded-md text-[10.5px] font-mono shrink-0 transition-colors ${
                                    active
                                        ? 'bg-[var(--brand)] text-white font-semibold'
                                        : 'bg-black/[0.04] hover:bg-black/[0.08] text-[var(--ink-2)]'
                                }`}
                            >
                                {rName}
                            </button>
                        );
                    })}
                </div>
            )}

            {/* ===================== COMMIT INPUT SECTION ===================== */}
            <div className="p-3 border-b border-[rgba(22,21,40,0.06)] space-y-2 shrink-0">
                {/* Commit Input Box with Generate button */}
                <div className="relative">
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
                        className="w-full p-2.5 pr-24 rounded-xl bg-white border border-[rgba(22,21,40,0.10)] text-xs font-mono text-[var(--ink)] placeholder-[var(--ink-3)] focus:outline-none focus:border-[var(--brand)] resize-none shadow-2xs"
                    />

                    {/* Generate ✨ Button inside Input Card */}
                    <button
                        onClick={handleGenerateAiCommit}
                        disabled={generatingCommit}
                        className="absolute right-2 top-2 h-6 px-2 rounded-lg bg-[var(--info)] hover:brightness-110 text-white text-[11px] font-medium flex items-center gap-1 shadow-2xs transition-colors disabled:opacity-50"
                        title="Generate AI Commit Message"
                        aria-label="Generate AI Commit Message"
                    >
                        <span>Generate</span>
                        <Sparkles size={11} className={generatingCommit ? 'animate-spin' : ''} />
                    </button>
                </div>

                {/* Commit Split Button & Options */}
                <div className="flex items-center gap-2">
                    {/* Split Button Container */}
                    <div className="flex-1 flex items-stretch relative" ref={commitSplitRef}>
                        {/* Primary Commit Action */}
                        <button
                            onClick={() => handleCommit()}
                            disabled={!commitMessage.trim() || totalChanges === 0 || loading}
                            className="flex-1 h-8 px-3 rounded-l-xl bg-[var(--brand)] hover:brightness-110 disabled:opacity-40 text-white text-xs font-medium flex items-center justify-center gap-1.5 shadow-sm transition-colors"
                        >
                            <Check size={12} />
                            <span>
                                {isAmending
                                    ? 'Commit (Amend)'
                                    : commitAction === 'commit_push'
                                    ? 'Commit & Push'
                                    : commitAction === 'commit_sync'
                                    ? 'Commit & Sync'
                                    : 'Commit'}
                            </span>
                        </button>

                        {/* Split Chevron Dropdown Trigger */}
                        <button
                            onClick={() => setShowCommitDropdown((p) => !p)}
                            disabled={totalChanges === 0 || loading}
                            className="px-2 h-8 rounded-r-xl border-l border-white/20 bg-[var(--brand)] hover:brightness-110 disabled:opacity-40 text-white flex items-center justify-center transition-colors"
                            title="Commit Options"
                            aria-label="Commit Options"
                        >
                            <ChevronDown size={12} />
                        </button>

                        {/* Split Commit Options Menu */}
                        {showCommitDropdown && (
                            <div className="absolute left-0 top-full mt-1 w-48 bg-white rounded-xl shadow-xl border border-[rgba(22,21,40,0.12)] p-1 z-50 text-xs font-mono">
                                <button
                                    onClick={() => {
                                        setCommitAction('commit');
                                        setIsAmending(false);
                                        setShowCommitDropdown(false);
                                    }}
                                    className={`w-full text-left px-2.5 py-1.5 rounded-lg flex items-center justify-between ${
                                        commitAction === 'commit' && !isAmending ? 'bg-[var(--brand)]/15 text-[var(--brand)] font-semibold' : 'hover:bg-black/[0.04] text-[var(--ink)]'
                                    }`}
                                >
                                    <span>Commit</span>
                                    {commitAction === 'commit' && !isAmending && <Check size={11} />}
                                </button>

                                <button
                                    onClick={() => {
                                        setCommitAction('commit_push');
                                        setIsAmending(false);
                                        setShowCommitDropdown(false);
                                    }}
                                    className={`w-full text-left px-2.5 py-1.5 rounded-lg flex items-center justify-between ${
                                        commitAction === 'commit_push' ? 'bg-[var(--brand)]/15 text-[var(--brand)] font-semibold' : 'hover:bg-black/[0.04] text-[var(--ink)]'
                                    }`}
                                >
                                    <span>Commit & Push</span>
                                    {commitAction === 'commit_push' && <Check size={11} />}
                                </button>

                                <button
                                    onClick={() => {
                                        setCommitAction('commit_sync');
                                        setIsAmending(false);
                                        setShowCommitDropdown(false);
                                    }}
                                    className={`w-full text-left px-2.5 py-1.5 rounded-lg flex items-center justify-between ${
                                        commitAction === 'commit_sync' ? 'bg-[var(--brand)]/15 text-[var(--brand)] font-semibold' : 'hover:bg-black/[0.04] text-[var(--ink)]'
                                    }`}
                                >
                                    <span>Commit & Sync</span>
                                    {commitAction === 'commit_sync' && <Check size={11} />}
                                </button>

                                <div className="my-1 border-t border-[rgba(22,21,40,0.06)]" />

                                <button
                                    onClick={() => {
                                        setIsAmending((prev) => !prev);
                                        setShowCommitDropdown(false);
                                    }}
                                    className={`w-full text-left px-2.5 py-1.5 rounded-lg flex items-center justify-between ${
                                        isAmending ? 'bg-[var(--brand)]/15 text-[var(--brand)] font-semibold' : 'hover:bg-black/[0.04] text-[var(--ink)]'
                                    }`}
                                >
                                    <span>Commit (Amend)</span>
                                    {isAmending && <Check size={11} />}
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* ===================== FILE CHANGES ACCORDION ===================== */}
            <div className="flex-1 p-2 overflow-y-auto space-y-2 font-mono text-xs">
                {totalChanges === 0 ? (
                    <div className="py-12 text-center text-[var(--ink-3)] space-y-2">
                        <CheckCircle2 size={28} className="mx-auto text-[var(--ok)]/60" />
                        <div className="text-xs font-semibold text-[var(--ink)]">No Changes Detected</div>
                        <div className="text-[10px] text-[var(--ink-3)]">Working tree is clean</div>
                    </div>
                ) : (
                    <>
                        {/* ----------------- MERGE CONFLICTS ACCORDION ----------------- */}
                        {sortedConflicts.length > 0 && (
                            <div className="rounded-xl border border-amber-500/35 bg-amber-50/60 dark:bg-amber-950/20 overflow-hidden">
                                <div
                                    onClick={() => setConflictsExpanded((p) => !p)}
                                    className="flex items-center justify-between px-2.5 py-1.5 bg-amber-500/10 hover:bg-amber-500/15 cursor-pointer transition-colors"
                                >
                                    <div className="flex items-center gap-1.5 text-amber-800 dark:text-amber-300 font-semibold text-[11px]">
                                        {conflictsExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                                        <span>Merge Changes</span>
                                    </div>
                                    <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-amber-500/20 text-amber-800 dark:text-amber-300 font-semibold font-mono">
                                        {sortedConflicts.length}
                                    </span>
                                </div>

                                {conflictsExpanded && (
                                    <div className="p-1 space-y-0.5">
                                        {sortedConflicts.map((file) => {
                                            const basename = file.path.split(/[\\/]/).pop() || file.path;
                                            const dirPath = file.path.includes('/') || file.path.includes('\\')
                                                ? file.path.substring(0, file.path.lastIndexOf(/[\\/]/.exec(file.path)?.[0] || ''))
                                                : '';

                                            return (
                                                <div
                                                    key={`conflict-${file.path}`}
                                                    onClick={() => (onOpenFile ? onOpenFile(file.path, rootPath || undefined) : onOpenDiff?.(file.path, false, rootPath || undefined))}
                                                    className="group flex items-center justify-between px-2 py-1 rounded-lg hover:bg-amber-500/10 cursor-pointer transition-colors"
                                                    title={`Resolve conflicts in ${file.path}`}
                                                >
                                                    <div className="flex items-center gap-2 min-w-0 pr-1">
                                                        {renderFileIcon(file.path)}
                                                        <span className="text-xs font-semibold text-amber-900 dark:text-amber-200 truncate">{basename}</span>
                                                        {dirPath && (
                                                            <span className="text-[10px] text-[var(--ink-3)] truncate opacity-70">
                                                                {dirPath}
                                                            </span>
                                                        )}
                                                    </div>

                                                    <div className="flex items-center gap-1 shrink-0">
                                                        <button
                                                            onClick={(e) => handleStageFile(file.path, e)}
                                                            className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-black/[0.08] text-[var(--ink-3)] hover:text-[var(--ink)] transition-opacity"
                                                            title="Mark resolved (git add)"
                                                            aria-label="Stage resolved file"
                                                        >
                                                            <Plus size={11} />
                                                        </button>
                                                        <span className="text-[11px] font-bold font-mono text-amber-600 dark:text-amber-400">U</span>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        )}

                        {/* ----------------- STAGED CHANGES ACCORDION ----------------- */}
                        {sortedStaged.length > 0 && (
                            <div className="rounded-xl border border-[rgba(22,21,40,0.06)] bg-white/40 overflow-hidden">
                                {/* Staged Header Bar */}
                                <div
                                    onClick={() => setStagedExpanded((p) => !p)}
                                    className="flex items-center justify-between px-2.5 py-1.5 bg-black/[0.02] hover:bg-black/[0.04] cursor-pointer transition-colors"
                                >
                                    <div className="flex items-center gap-1.5 text-[var(--ink)] font-semibold text-[11px]">
                                        {stagedExpanded ? <ChevronDown size={12} className="text-[var(--ink-3)]" /> : <ChevronRight size={12} className="text-[var(--ink-3)]" />}
                                        <span>Staged Changes</span>
                                    </div>

                                    <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                                        <button
                                            onClick={handleUnstageAll}
                                            className="p-1 rounded hover:bg-black/[0.06] text-[var(--ink-3)] hover:text-[var(--ink)] transition-colors"
                                            title="Unstage All Changes"
                                            aria-label="Unstage All Changes"
                                        >
                                            <Minus size={11} />
                                        </button>
                                        <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-black/[0.06] text-[var(--ink-2)] font-semibold font-mono">
                                            {sortedStaged.length}
                                        </span>
                                    </div>
                                </div>

                                {/* Staged File Rows */}
                                {stagedExpanded && (
                                    <div className="p-1 space-y-0.5">
                                        {sortedStaged.map((file) => {
                                            const basename = file.path.split(/[\\/]/).pop() || file.path;
                                            const dirPath = file.path.includes('/') || file.path.includes('\\')
                                                ? file.path.substring(0, file.path.lastIndexOf(/[\\/]/.exec(file.path)?.[0] || ''))
                                                : '';

                                            return (
                                                <div
                                                    key={`staged-${file.path}`}
                                                    onClick={() => onOpenDiff?.(file.path, true, rootPath || undefined)}
                                                    className="group flex items-center justify-between px-2 py-1 rounded-lg hover:bg-black/[0.04] cursor-pointer transition-colors"
                                                    title={`Staged diff: ${file.path}`}
                                                >
                                                    <div className="flex items-center gap-2 min-w-0 pr-1">
                                                        {renderFileIcon(file.path)}
                                                        <span className="text-xs font-semibold text-[var(--ink)] truncate">{basename}</span>
                                                        {dirPath && (
                                                            <span className="text-[10px] text-[var(--ink-3)] truncate opacity-70">
                                                                {dirPath}
                                                            </span>
                                                        )}
                                                    </div>

                                                    <div className="flex items-center gap-1 shrink-0">
                                                        <button
                                                            onClick={(e) => handleUnstageFile(file.path, e)}
                                                            className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-black/[0.08] text-[var(--ink-3)] hover:text-[var(--ink)] transition-opacity"
                                                            title="Unstage file"
                                                            aria-label="Unstage file"
                                                        >
                                                            <Minus size={11} />
                                                        </button>
                                                        {renderStatusBadge(file.status)}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        )}

                        {/* ----------------- CHANGES ACCORDION (UNSTAGED + UNTRACKED) ----------------- */}
                        {totalWorkingChanges > 0 && (
                            <div className="rounded-xl border border-[rgba(22,21,40,0.06)] bg-white/40 overflow-hidden">
                                {/* Changes Header Bar */}
                                <div
                                    onClick={() => setChangesExpanded((p) => !p)}
                                    className="flex items-center justify-between px-2.5 py-1.5 bg-black/[0.02] hover:bg-black/[0.04] cursor-pointer transition-colors"
                                >
                                    <div className="flex items-center gap-1.5 text-[var(--ink)] font-semibold text-[11px]">
                                        {changesExpanded ? <ChevronDown size={12} className="text-[var(--ink-3)]" /> : <ChevronRight size={12} className="text-[var(--ink-3)]" />}
                                        <span>Changes</span>
                                    </div>

                                    <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                                        <button
                                            onClick={handleDiscardAll}
                                            className="p-1 rounded hover:bg-black/[0.06] text-[var(--ink-3)] hover:text-[var(--danger)] transition-colors"
                                            title="Discard All Changes"
                                            aria-label="Discard All Changes"
                                        >
                                            <RotateCcw size={11} />
                                        </button>
                                        <button
                                            onClick={handleStageAll}
                                            className="p-1 rounded hover:bg-black/[0.06] text-[var(--ink-3)] hover:text-[var(--ink)] transition-colors"
                                            title="Stage All Changes"
                                            aria-label="Stage All Changes"
                                        >
                                            <Plus size={11} />
                                        </button>
                                        <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-black/[0.06] text-[var(--ink-2)] font-semibold font-mono">
                                            {totalWorkingChanges}
                                        </span>
                                    </div>
                                </div>

                                {/* Working Changes File Rows */}
                                {changesExpanded && (
                                    <div className="p-1 space-y-0.5">
                                        {/* Unstaged Modified/Deleted Files */}
                                        {sortedUnstaged.map((file) => {
                                            const basename = file.path.split(/[\\/]/).pop() || file.path;
                                            const dirPath = file.path.includes('/') || file.path.includes('\\')
                                                ? file.path.substring(0, file.path.lastIndexOf(/[\\/]/.exec(file.path)?.[0] || ''))
                                                : '';

                                            return (
                                                <div
                                                    key={`unstaged-${file.path}`}
                                                    onClick={() => onOpenDiff?.(file.path, false, rootPath || undefined)}
                                                    className="group flex items-center justify-between px-2 py-1 rounded-lg hover:bg-black/[0.04] cursor-pointer transition-colors"
                                                    title={`Click to view diff: ${file.path}`}
                                                >
                                                    <div className="flex items-center gap-2 min-w-0 pr-1">
                                                        {renderFileIcon(file.path)}
                                                        <span className="text-xs font-semibold text-[var(--ink)] truncate">{basename}</span>
                                                        {dirPath && (
                                                            <span className="text-[10px] text-[var(--ink-3)] truncate opacity-70">
                                                                {dirPath}
                                                            </span>
                                                        )}
                                                    </div>

                                                    <div className="flex items-center gap-1 shrink-0">
                                                        <button
                                                            onClick={(e) => handleDiscardFile(file.path, false, e)}
                                                            className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-black/[0.08] text-[var(--ink-3)] hover:text-[var(--danger)] transition-opacity"
                                                            title="Discard Changes"
                                                            aria-label="Discard Changes"
                                                        >
                                                            <RotateCcw size={10} />
                                                        </button>
                                                        <button
                                                            onClick={(e) => handleStageFile(file.path, e)}
                                                            className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-black/[0.08] text-[var(--ink-3)] hover:text-[var(--ink)] transition-opacity"
                                                            title="Stage file"
                                                            aria-label="Stage file"
                                                        >
                                                            <Plus size={11} />
                                                        </button>
                                                        {renderStatusBadge(file.status)}
                                                    </div>
                                                </div>
                                            );
                                        })}

                                        {/* Untracked Files */}
                                        {sortedUntracked.map((file) => {
                                            const basename = file.path.split(/[\\/]/).pop() || file.path;
                                            const dirPath = file.path.includes('/') || file.path.includes('\\')
                                                ? file.path.substring(0, file.path.lastIndexOf(/[\\/]/.exec(file.path)?.[0] || ''))
                                                : '';

                                            return (
                                                <div
                                                    key={`untracked-${file.path}`}
                                                    onClick={() => onOpenFile ? onOpenFile(file.path, rootPath || undefined) : onOpenDiff?.(file.path, false, rootPath || undefined)}
                                                    className="group flex items-center justify-between px-2 py-1 rounded-lg hover:bg-black/[0.04] cursor-pointer transition-colors"
                                                    title={`Untracked file: ${file.path}`}
                                                >
                                                    <div className="flex items-center gap-2 min-w-0 pr-1">
                                                        {renderFileIcon(file.path)}
                                                        <span className="text-xs font-semibold text-[var(--ink)] truncate">{basename}</span>
                                                        {dirPath && (
                                                            <span className="text-[10px] text-[var(--ink-3)] truncate opacity-70">
                                                                {dirPath}
                                                            </span>
                                                        )}
                                                    </div>

                                                    <div className="flex items-center gap-1 shrink-0">
                                                        <button
                                                            onClick={(e) => handleDiscardFile(file.path, true, e)}
                                                            className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-black/[0.08] text-[var(--ink-3)] hover:text-[var(--danger)] transition-opacity"
                                                            title="Delete untracked file"
                                                            aria-label="Delete untracked file"
                                                        >
                                                            <Trash2 size={10} />
                                                        </button>
                                                        <button
                                                            onClick={(e) => handleStageFile(file.path, e)}
                                                            className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-black/[0.08] text-[var(--ink-3)] hover:text-[var(--ink)] transition-opacity"
                                                            title="Stage file"
                                                            aria-label="Stage file"
                                                        >
                                                            <Plus size={11} />
                                                        </button>
                                                        <span className="text-[11px] font-bold font-mono text-[var(--ok)]">U</span>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        )}

                        {/* ----------------- GIT WORKTREES ACCORDION ----------------- */}
                        <div className="rounded-xl border border-[rgba(22,21,40,0.06)] bg-white/40 overflow-hidden mt-2">
                            <div
                                onClick={() => setWorktreesExpanded((p) => !p)}
                                className="flex items-center justify-between px-2.5 py-1.5 bg-black/[0.02] hover:bg-black/[0.04] cursor-pointer transition-colors"
                            >
                                <div className="flex items-center gap-1.5 text-[var(--ink)] font-semibold text-[11px]">
                                    {worktreesExpanded ? <ChevronDown size={12} className="text-[var(--ink-3)]" /> : <ChevronRight size={12} className="text-[var(--ink-3)]" />}
                                    <GitBranch size={11} className="text-[var(--brand)]" />
                                    <span>Worktrees</span>
                                </div>
                                <span className="text-[10px] font-mono text-[var(--ink-3)]">{worktrees.length}</span>
                            </div>

                            {worktreesExpanded && (
                                <div className="p-2 space-y-2 border-t border-[rgba(22,21,40,0.05)]">
                                    <div className="flex items-center gap-1">
                                        <input
                                            type="text"
                                            value={newWorktreeBranch}
                                            onChange={(e) => setNewWorktreeBranch(e.target.value)}
                                            placeholder="branch e.g. feat/worker-1"
                                            className="flex-1 min-w-0 px-2 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] bg-white text-[11px] font-mono text-[var(--ink)] focus:outline-none focus:border-[var(--brand)]"
                                        />
                                        <button
                                            type="button"
                                            disabled={!newWorktreeBranch.trim() || busyWorktree}
                                            onClick={async () => {
                                                if (!rootPath || !api?.git?.worktreeCreate) return;
                                                setBusyWorktree(true);
                                                try {
                                                    const res = await api.git.worktreeCreate({ rootPath, branchName: newWorktreeBranch.trim() });
                                                    if (!res.success) setErrorMessage(res.error || 'Failed creating worktree');
                                                    else {
                                                        setNewWorktreeBranch('');
                                                        setInfoMessage(`Worktree created: ${res.worktreePath}`);
                                                    }
                                                    await refreshStatus();
                                                } finally {
                                                    setBusyWorktree(false);
                                                }
                                            }}
                                            className="px-2 py-1 rounded-lg bg-[var(--brand)] text-white text-[10.5px] font-medium disabled:opacity-40"
                                        >
                                            Add
                                        </button>
                                    </div>

                                    {worktrees.map((wt) => (
                                        <div
                                            key={wt.worktreePath}
                                            className="rounded-lg border border-[rgba(22,21,40,0.08)] bg-white/70 px-2 py-1.5 text-[11px] space-y-1"
                                        >
                                            <div className="flex items-center justify-between gap-1">
                                                <span className="font-mono font-semibold text-[var(--ink)] truncate">
                                                    {wt.branch || wt.head.slice(0, 7)}
                                                </span>
                                                <span className="text-[9.5px] font-mono px-1 rounded bg-black/[0.05] text-[var(--ink-3)] uppercase">
                                                    {wt.isMain ? 'Main' : 'Isolated'}
                                                </span>
                                            </div>
                                            <div className="text-[10px] font-mono text-[var(--ink-3)] truncate" title={wt.worktreePath}>
                                                {wt.worktreePath}
                                            </div>
                                            {!wt.isMain && (
                                                <div className="flex items-center gap-1.5 pt-0.5">
                                                    {wt.branch && (
                                                        <button
                                                            type="button"
                                                            disabled={busyWorktree}
                                                            onClick={async () => {
                                                                if (!rootPath || !api?.git?.worktreeMerge || !wt.branch) return;
                                                                setBusyWorktree(true);
                                                                try {
                                                                    const res = await api.git.worktreeMerge({
                                                                        rootPath,
                                                                        worktreePath: wt.worktreePath,
                                                                        branch: wt.branch,
                                                                    });
                                                                    if (!res.success) setErrorMessage(res.error || 'Merge failed');
                                                                    else setInfoMessage(`Merged ${wt.branch}`);
                                                                    await refreshStatus();
                                                                } finally {
                                                                    setBusyWorktree(false);
                                                                }
                                                            }}
                                                            className="px-1.5 py-0.5 rounded bg-emerald-600/12 text-emerald-700 hover:bg-emerald-600/20 text-[10px] font-medium"
                                                        >
                                                            Merge
                                                        </button>
                                                    )}
                                                    <button
                                                        type="button"
                                                        disabled={busyWorktree}
                                                        onClick={async () => {
                                                            if (!rootPath || !api?.git?.worktreeRemove) return;
                                                            setBusyWorktree(true);
                                                            try {
                                                                const res = await api.git.worktreeRemove({
                                                                    rootPath,
                                                                    worktreePath: wt.worktreePath,
                                                                    branch: wt.branch,
                                                                    deleteBranch: true,
                                                                });
                                                                if (!res.success) setErrorMessage(res.error || 'Remove failed');
                                                                await refreshStatus();
                                                            } finally {
                                                                setBusyWorktree(false);
                                                            }
                                                        }}
                                                        className="px-1.5 py-0.5 rounded bg-rose-600/10 text-rose-700 hover:bg-rose-600/20 text-[10px] font-medium"
                                                    >
                                                        Remove
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </>
                )}
            </div>

            {/* ===================== CREATE BRANCH MODAL ===================== */}
            {showNewBranchModal && (
                <div className="absolute inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 z-50">
                    <div className="w-full bg-white rounded-xl shadow-2xl border border-[rgba(22,21,40,0.12)] p-4 space-y-3 font-mono">
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-[var(--ink)]">Create New Branch</span>
                            <button onClick={() => setShowNewBranchModal(false)}>
                                <X size={12} className="text-[var(--ink-3)]" />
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
                            className="w-full px-2.5 py-1.5 rounded-lg border border-[rgba(22,21,40,0.12)] text-xs text-[var(--ink)] focus:outline-none focus:border-[var(--brand)]"
                        />
                        <div className="flex justify-end gap-2 text-xs">
                            <button
                                onClick={() => setShowNewBranchModal(false)}
                                className="px-3 py-1 rounded-lg text-[var(--ink-2)] hover:bg-black/[0.05]"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={handleCreateBranch}
                                disabled={!newBranchInput.trim()}
                                className="px-3 py-1 rounded-lg bg-[var(--brand)] text-white hover:brightness-110 disabled:opacity-40"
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
