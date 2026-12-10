import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import {
    X,
    Users,
    GitBranch,
    Play,
    Square,
    Check,
    Trash2,
    FileDiff,
    AlertTriangle,
    CheckCircle2,
    XCircle,
    Loader2,
    GitMerge,
    GitPullRequest,
    ExternalLink,
    Coins,
    Plus,
    FolderOpen,
} from 'lucide-react';
import type { AgentEngineMode, FileChangeRecord, ModelOption, PendingCommandApproval } from './codeAgentTypes';
import type { AcpAgentEntry } from '../../types/electron';
import { formatCostUsd, formatTokenCount } from '../../lib/tokenCostTracker';
import { ModelCompanyIcon } from './ModelCompanyIcon';

export interface ManagedAgentRun {
    id: string;
    sessionId: string;
    title: string;
    instruction: string;
    workspaceRoot: string;
    worktreePath?: string;
    worktreeBranch?: string;
    baseBranch?: string;
    engine: AgentEngineMode;
    model: string;
    status: 'running' | 'needs_approval' | 'completed' | 'failed' | 'stopped';
    currentStep: string;
    summary?: string;
    toolsCount: number;
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    estimatedCostUsd?: number;
    usageEstimated?: boolean;
    filesTouched: FileChangeRecord[];
    pendingApproval?: PendingCommandApproval | null;
    startedAt: number;
    endedAt?: number;
    isPrimarySession?: boolean;
}

interface AgentManagerModalProps {
    open: boolean;
    onClose: () => void;
    darkMode?: boolean;
    runs: ManagedAgentRun[];
    workspaceRoot?: string | null;
    availableModels?: ModelOption[];
    acpAgents?: AcpAgentEntry[];
    onSpawnSubagent: (params: {
        instruction: string;
        branchName?: string;
        useWorktree: boolean;
        engine: AgentEngineMode;
        model: string;
    }) => Promise<void>;
    onStopRun: (runId: string) => void;
    onApprovePermission: (runId: string, approvalId: string, decision: 'allow' | 'always' | 'reject') => Promise<void>;
    onMergeWorktree: (run: ManagedAgentRun) => Promise<{ ok: boolean; error?: string }>;
    onCreatePullRequest?: (run: ManagedAgentRun) => Promise<{ ok: boolean; url?: string; message?: string; error?: string }>;
    onDiscardWorktree: (run: ManagedAgentRun) => Promise<void>;
    onOpenFolder?: (folderPath: string) => void;
    onInspectWorktreeDiff: (run: ManagedAgentRun) => Promise<string>;
}

export const AgentManagerModal: React.FC<AgentManagerModalProps> = ({
    open,
    onClose,
    darkMode = false,
    runs,
    workspaceRoot,
    availableModels = [],
    acpAgents = [],
    onSpawnSubagent,
    onStopRun,
    onApprovePermission,
    onMergeWorktree,
    onCreatePullRequest,
    onDiscardWorktree,
    onOpenFolder,
    onInspectWorktreeDiff,
}) => {
    const [taskInput, setTaskInput] = useState('');
    const [branchInput, setBranchInput] = useState('');
    const [useWorktree, setUseWorktree] = useState(true);
    const [selectedEngine, setSelectedEngine] = useState<AgentEngineMode>('classic');
    const [selectedModel, setSelectedModel] = useState('auto');
    const [spawning, setSpawning] = useState(false);
    const [actionMsg, setActionMsg] = useState<{ ok: boolean; text: string; url?: string } | null>(null);
    const [diffByRunId, setDiffByRunId] = useState<Record<string, string>>({});

    if (!open) return null;

    const totalManagerTokens = runs.reduce((acc, r) => acc + (r.totalTokens || 0), 0);
    const totalManagerCostUsd = runs.reduce((acc, r) => acc + (r.estimatedCostUsd || 0), 0);

    const handleSpawn = async () => {
        if (!taskInput.trim()) return;
        setSpawning(true);
        setActionMsg(null);
        try {
            await onSpawnSubagent({
                instruction: taskInput.trim(),
                branchName: branchInput.trim() || undefined,
                useWorktree: Boolean(useWorktree && workspaceRoot),
                engine: selectedEngine,
                model: selectedModel,
            });
            setTaskInput('');
            setBranchInput('');
        } catch (err: any) {
            setActionMsg({ ok: false, text: err?.message || 'Failed to spawn subagent.' });
        } finally {
            setSpawning(false);
        }
    };

    const modal = (
        <div className={darkMode ? 'dark' : ''}>
            <div
                className="fixed inset-0 z-[99999] bg-black/55 backdrop-blur-sm flex items-center justify-center p-4 select-none animate-in fade-in duration-150"
                onClick={(e) => {
                    if (e.target === e.currentTarget) onClose();
                }}
            >
                <div
                    className="w-full max-w-[980px] max-h-[86vh] rounded-[20px] bg-white/95 dark:bg-[#13121e]/95 backdrop-blur-[24px] border border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.10)] shadow-[0_28px_80px_-15px_rgba(0,0,0,0.45)] overflow-hidden flex flex-col select-text"
                    onClick={(e) => e.stopPropagation()}
                >
                    {/* Header */}
                    <div className="px-5 py-3.5 border-b border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] flex items-center justify-between gap-4">
                        <div className="flex items-center gap-3">
                            <div className="w-8 h-8 rounded-xl bg-[#7c5cff]/12 text-[#5838d6] dark:text-[#a78bfa] flex items-center justify-center">
                                <Users size={16} />
                            </div>
                            <div>
                                <h2 className="text-sm font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                                    Multi-Agent Manager &amp; Parallel Git Worktrees
                                </h2>
                                <p className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                                    Spawn parallel subagents in isolated Git worktrees, review diffs, approve commands, and merge or discard independently.
                                </p>
                            </div>
                        </div>
                        <div className="flex items-center gap-2">
                            {runs.length > 0 && (
                                <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/[0.04] dark:bg-white/[0.06] text-[10.5px] font-mono text-[#6d6b80] dark:text-[#9a97b0]">
                                    <Coins size={11} className="text-[#5838d6] dark:text-[#a78bfa]" />
                                    <span>{formatTokenCount(totalManagerTokens)}</span>
                                    <span>·</span>
                                    <span>{formatCostUsd(totalManagerCostUsd)}</span>
                                </span>
                            )}
                            <button
                                type="button"
                                onClick={onClose}
                                className="w-8 h-8 rounded-lg flex items-center justify-center text-[#6d6b80] hover:text-[#16151f] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5"
                            >
                                <X size={16} />
                            </button>
                        </div>
                    </div>

                    {/* Spawn Bar */}
                    <div className="p-4 border-b border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] bg-black/[0.015] dark:bg-white/[0.015] space-y-2.5 text-xs">
                        <div className="flex items-center gap-2 flex-wrap">
                            <input
                                type="text"
                                value={taskInput}
                                onChange={(e) => setTaskInput(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter' && !spawning) void handleSpawn();
                                }}
                                placeholder="Describe parallel subagent task (e.g. Write unit tests for auth middleware)..."
                                className="flex-1 min-w-[260px] px-3 py-1.5 rounded-xl border border-[rgba(22,21,40,0.12)] dark:border-white/10 bg-white dark:bg-[#191826] text-[#16151f] dark:text-[#f3f2f8] focus:outline-none focus:border-[#7c5cff]"
                            />
                            <input
                                type="text"
                                value={branchInput}
                                onChange={(e) => setBranchInput(e.target.value)}
                                placeholder="Branch (optional)"
                                className="w-40 px-2.5 py-1.5 rounded-xl border border-[rgba(22,21,40,0.12)] dark:border-white/10 bg-white dark:bg-[#191826] font-mono text-[11px] text-[#16151f] dark:text-[#f3f2f8]"
                            />
                        </div>

                        <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-2 flex-wrap">
                                <label className="flex items-center gap-1.5 text-[11px] text-[#16151f] dark:text-[#f3f2f8] cursor-pointer">
                                    <input
                                        type="checkbox"
                                        checked={useWorktree && Boolean(workspaceRoot)}
                                        disabled={!workspaceRoot}
                                        onChange={(e) => setUseWorktree(e.target.checked)}
                                    />
                                    <span>Isolate in Git Worktree</span>
                                </label>

                                <select
                                    value={selectedEngine}
                                    onChange={(e) => setSelectedEngine(e.target.value as AgentEngineMode)}
                                    className="px-2.5 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 bg-white dark:bg-[#191826] text-[11px] text-[#16151f] dark:text-[#f3f2f8]"
                                >
                                    <option value="classic">Shilpi Classic</option>
                                    <option value="opencode">Shilpi 2</option>
                                    <option value="auto">Hybrid Auto</option>
                                    {acpAgents
                                        .filter((a) => a.enabled)
                                        .map((a) => (
                                            <option key={a.id} value={`acp:${a.id}`}>
                                                ACP: {a.name}
                                            </option>
                                        ))}
                                </select>

                                <div className="flex items-center gap-1.5">
                                    <ModelCompanyIcon
                                        model={availableModels.find((m) => m.id === selectedModel) || selectedModel}
                                        size={13}
                                        withBadge
                                    />
                                    <select
                                        value={selectedModel}
                                        onChange={(e) => setSelectedModel(e.target.value)}
                                        className="px-2.5 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 bg-white dark:bg-[#191826] text-[11px] text-[#16151f] dark:text-[#f3f2f8] max-w-[200px]"
                                    >
                                        <option value="auto">Auto Model</option>
                                        {availableModels
                                            .filter((m) => m.id !== 'auto' && m.available !== false)
                                            .map((m) => (
                                                <option key={m.id} value={m.id}>
                                                    {m.name}
                                                </option>
                                            ))}
                                    </select>
                                </div>
                            </div>

                            <button
                                type="button"
                                disabled={!taskInput.trim() || spawning}
                                onClick={() => void handleSpawn()}
                                className="px-3.5 py-1.5 rounded-xl bg-[#5838d6] hover:bg-[#492bb8] text-white text-xs font-medium flex items-center gap-1.5 disabled:opacity-40"
                            >
                                {spawning ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
                                <span>Spawn Parallel Agent</span>
                            </button>
                        </div>

                        {actionMsg && (
                            <div
                                className={`text-[11px] px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 ${
                                    actionMsg.ok
                                        ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                        : 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                                }`}
                            >
                                <span className="truncate">{actionMsg.text}</span>
                                {actionMsg.url && (
                                    <button
                                        type="button"
                                        onClick={() => void (window.electronAPI || window.api)?.system?.openUrl?.(actionMsg.url!)}
                                        className="px-2 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-medium flex items-center gap-1 shrink-0"
                                    >
                                        <ExternalLink size={10} />
                                        <span>Open PR</span>
                                    </button>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Runs List */}
                    <div className="flex-1 overflow-y-auto p-5 space-y-3 custom-scrollbar">
                        {runs.length === 0 ? (
                            <div className="rounded-2xl border border-dashed border-[rgba(22,21,40,0.14)] dark:border-white/10 p-8 text-center text-xs text-[#6d6b80]">
                                No active or recent parallel agents yet. Spawn one above to run tasks in isolated Git worktrees alongside your main chat.
                            </div>
                        ) : (
                            runs.map((run) => {
                                const diffText = diffByRunId[run.id];
                                const elapsedSec = (((run.endedAt || Date.now()) - run.startedAt) / 1000).toFixed(1);
                                return (
                                    <div
                                        key={run.id}
                                        className="rounded-2xl border border-[rgba(22,21,40,0.09)] dark:border-white/[0.08] bg-white dark:bg-[#191826] p-4 space-y-2.5 text-xs"
                                    >
                                        <div className="flex items-start justify-between gap-3">
                                            <div className="min-w-0 space-y-1">
                                                <div className="flex items-center gap-2 flex-wrap">
                                                    {run.status === 'running' ? (
                                                        <Loader2 size={13} className="animate-spin text-[#7c5cff]" />
                                                    ) : run.status === 'needs_approval' ? (
                                                        <AlertTriangle size={13} className="text-amber-500" />
                                                    ) : run.status === 'completed' ? (
                                                        <CheckCircle2 size={13} className="text-emerald-500" />
                                                    ) : (
                                                        <XCircle size={13} className="text-rose-500" />
                                                    )}
                                                    <span className="font-semibold text-[#16151f] dark:text-[#f3f2f8] truncate">
                                                        {run.title}
                                                    </span>
                                                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.07] uppercase">
                                                        {run.engine}
                                                    </span>
                                                    {run.worktreeBranch && (
                                                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 flex items-center gap-1">
                                                            <GitBranch size={10} />
                                                            <span>{run.worktreeBranch}</span>
                                                        </span>
                                                    )}
                                                    <span className="text-[10px] font-mono text-[#6d6b80]">{elapsedSec}s</span>
                                                    {typeof run.totalTokens === 'number' && run.totalTokens > 0 && (
                                                        <span
                                                            className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06] text-[#6d6b80] dark:text-[#9a97b0]"
                                                            title={`In: ${run.inputTokens || 0} / Out: ${run.outputTokens || 0}${run.usageEstimated ? ' (estimated)' : ''}`}
                                                        >
                                                            {run.usageEstimated ? '~' : ''}{formatTokenCount(run.totalTokens)} · {formatCostUsd(run.estimatedCostUsd || 0)}
                                                        </span>
                                                    )}
                                                </div>

                                                <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                                                    {run.currentStep || run.summary || run.instruction}
                                                </div>

                                                {run.worktreePath && (
                                                    <div className="text-[10.5px] font-mono text-[#6d6b80] truncate">
                                                        Worktree: {run.worktreePath}
                                                    </div>
                                                )}
                                            </div>

                                            <div className="flex items-center gap-1.5 shrink-0">
                                                {(run.status === 'running' || run.status === 'needs_approval') && (
                                                    <button
                                                        type="button"
                                                        onClick={() => onStopRun(run.id)}
                                                        className="px-2.5 py-1 rounded-lg bg-rose-500/12 text-rose-700 dark:text-rose-300 hover:bg-rose-500/20 text-[11px] font-medium flex items-center gap-1"
                                                    >
                                                        <Square size={10} />
                                                        <span>Stop</span>
                                                    </button>
                                                )}
                                                {run.worktreePath && onOpenFolder && (
                                                    <button
                                                        type="button"
                                                        onClick={() => onOpenFolder(run.worktreePath!)}
                                                        title="Open worktree folder in editor"
                                                        className="p-1.5 rounded-lg border border-[rgba(22,21,40,0.1)] dark:border-white/10 text-[#6d6b80] hover:text-[#16151f] dark:hover:text-white"
                                                    >
                                                        <FolderOpen size={12} />
                                                    </button>
                                                )}
                                                {run.worktreePath && (
                                                    <>
                                                        <button
                                                            type="button"
                                                            onClick={async () => {
                                                                const d = await onInspectWorktreeDiff(run);
                                                                setDiffByRunId((prev) => ({
                                                                    ...prev,
                                                                    [run.id]: d || '(No changes detected in worktree)',
                                                                }));
                                                            }}
                                                            className="px-2.5 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px] font-medium flex items-center gap-1 hover:border-[#7c5cff]"
                                                        >
                                                            <FileDiff size={11} />
                                                            <span>Diff</span>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={async () => {
                                                                const res = await onMergeWorktree(run);
                                                                setActionMsg({
                                                                    ok: res.ok,
                                                                    text: res.ok
                                                                        ? `Merged ${run.worktreeBranch} into workspace!`
                                                                        : res.error || 'Merge failed',
                                                                });
                                                            }}
                                                            className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-medium flex items-center gap-1"
                                                        >
                                                            <GitMerge size={11} />
                                                            <span>Accept &amp; Merge</span>
                                                        </button>
                                                        {onCreatePullRequest && run.worktreeBranch && (
                                                            <button
                                                                type="button"
                                                                onClick={async () => {
                                                                    const res = await onCreatePullRequest(run);
                                                                    setActionMsg({
                                                                        ok: res.ok,
                                                                        url: res.url,
                                                                        text: res.ok
                                                                            ? res.message || `PR ready for ${run.worktreeBranch}`
                                                                            : res.error || 'PR creation failed',
                                                                    });
                                                                }}
                                                                className="px-2.5 py-1 rounded-lg border border-[#7c5cff]/35 text-[#5838d6] dark:text-[#a78bfa] hover:bg-[#7c5cff]/10 text-[11px] font-medium flex items-center gap-1"
                                                            >
                                                                <GitPullRequest size={11} />
                                                                <span>Create PR</span>
                                                            </button>
                                                        )}
                                                        <button
                                                            type="button"
                                                            onClick={() => void onDiscardWorktree(run)}
                                                            className="px-2.5 py-1 rounded-lg border border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 text-[11px] font-medium flex items-center gap-1"
                                                        >
                                                            <Trash2 size={11} />
                                                            <span>Reject</span>
                                                        </button>
                                                    </>
                                                )}
                                            </div>
                                        </div>

                                        {run.status === 'needs_approval' && run.pendingApproval && (
                                            <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 flex items-center justify-between gap-3">
                                                <div className="min-w-0">
                                                    <div className="font-semibold text-amber-800 dark:text-amber-200 text-[11px]">
                                                        Approval Required
                                                    </div>
                                                    <div className="font-mono text-[11px] truncate text-[#16151f] dark:text-white">
                                                        {run.pendingApproval.command}
                                                    </div>
                                                </div>
                                                <div className="flex items-center gap-1.5 shrink-0">
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            void onApprovePermission(run.id, run.pendingApproval!.approvalId, 'allow')
                                                        }
                                                        className="px-2.5 py-1 rounded-lg bg-[#5838d6] text-white text-[11px] flex items-center gap-1"
                                                    >
                                                        <Check size={11} />
                                                        <span>Allow</span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            void onApprovePermission(run.id, run.pendingApproval!.approvalId, 'always')
                                                        }
                                                        className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px]"
                                                    >
                                                        Always
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            void onApprovePermission(run.id, run.pendingApproval!.approvalId, 'reject')
                                                        }
                                                        className="px-2.5 py-1 rounded-lg border border-rose-500/40 text-rose-600 dark:text-rose-300 text-[11px]"
                                                    >
                                                        Deny
                                                    </button>
                                                </div>
                                            </div>
                                        )}

                                        {run.filesTouched.length > 0 && (
                                            <div className="flex items-center gap-1.5 flex-wrap pt-1">
                                                <span className="text-[10.5px] text-[#6d6b80]">Files ({run.filesTouched.length}):</span>
                                                {run.filesTouched.map((fc) => (
                                                    <span
                                                        key={fc.filePath}
                                                        className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06]"
                                                    >
                                                        {fc.name} +{fc.added}/-{fc.removed}
                                                    </span>
                                                ))}
                                            </div>
                                        )}

                                        {diffText && (
                                            <pre className="mt-2 p-3 rounded-xl bg-black/[0.04] dark:bg-black/40 border border-[rgba(22,21,40,0.08)] dark:border-white/10 font-mono text-[11px] overflow-x-auto max-h-48">
                                                {diffText}
                                            </pre>
                                        )}
                                    </div>
                                );
                            })
                        )}
                    </div>
                </div>
            </div>
        </div>
    );

    if (typeof document === 'undefined') return modal;
    return createPortal(modal, document.body);
};
