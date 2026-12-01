import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
    X,
    FileText,
    FileDiff,
    CheckSquare,
    FlaskConical,
    Image as ImageIcon,
    Video,
    BookOpen,
    MessageSquarePlus,
    MessageSquare,
    CheckCircle2,
    Send,
    Trash2,
    RotateCcw,
    Play,
    AlertCircle,
    History,
} from 'lucide-react';
import {
    formatReviewCommentsPrompt,
    parsePlanSections,
    type ArtifactComment,
    type ArtifactKind,
    type ArtifactRecord,
} from './artifactHelpers';

interface ArtifactViewerModalProps {
    open: boolean;
    onClose: () => void;
    darkMode?: boolean;
    artifacts: ArtifactRecord[];
    activeArtifactId?: string | null;
    activeSessionId?: string;
    onSelectArtifact: (id: string) => void;
    onAddComment: (params: {
        artifactId: string;
        targetLabel: string;
        filePath?: string;
        lineStart?: number;
        quote?: string;
        text: string;
    }) => Promise<void>;
    onResolveComment: (artifactId: string, commentId: string, status: 'open' | 'resolved') => Promise<void>;
    onDeleteComment: (artifactId: string, commentId: string) => Promise<void>;
    onDeleteArtifact: (artifactId: string) => Promise<void>;
    onSendFeedback: (artifact: ArtifactRecord, formattedFeedback: string) => Promise<void>;
    onApprovePlanArtifact: (artifact: ArtifactRecord) => Promise<void>;
}

const KIND_META: Record<ArtifactKind, { label: string; badgeCls: string }> = {
    plan: {
        label: 'Plan',
        badgeCls: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300',
    },
    walkthrough: {
        label: 'Walkthrough',
        badgeCls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    },
    diff: {
        label: 'Diff',
        badgeCls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
    },
    task_list: {
        label: 'Tasks',
        badgeCls: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
    },
    test_result: {
        label: 'Tests',
        badgeCls: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300',
    },
    screenshot: {
        label: 'Screenshot',
        badgeCls: 'bg-purple-500/15 text-purple-700 dark:text-purple-300',
    },
    browser_recording: {
        label: 'Recording',
        badgeCls: 'bg-pink-500/15 text-pink-700 dark:text-pink-300',
    },
};

function renderKindIcon(kind: ArtifactKind) {
    switch (kind) {
        case 'plan':
            return <FileText size={13} className="text-indigo-500" />;
        case 'walkthrough':
            return <BookOpen size={13} className="text-emerald-500" />;
        case 'diff':
            return <FileDiff size={13} className="text-amber-500" />;
        case 'task_list':
            return <CheckSquare size={13} className="text-sky-500" />;
        case 'test_result':
            return <FlaskConical size={13} className="text-cyan-500" />;
        case 'screenshot':
            return <ImageIcon size={13} className="text-purple-500" />;
        case 'browser_recording':
            return <Video size={13} className="text-pink-500" />;
    }
}

export const ArtifactViewerModal: React.FC<ArtifactViewerModalProps> = ({
    open,
    onClose,
    darkMode = false,
    artifacts,
    activeArtifactId,
    activeSessionId,
    onSelectArtifact,
    onAddComment,
    onResolveComment,
    onDeleteComment,
    onDeleteArtifact,
    onSendFeedback,
    onApprovePlanArtifact,
}) => {
    const [scopeFilter, setScopeFilter] = useState<'session' | 'all'>('all');
    const [kindFilter, setKindFilter] = useState<'all' | ArtifactKind>('all');
    const [activeDiffIdx, setActiveDiffIdx] = useState(0);
    const [draftAnchor, setDraftAnchor] = useState<{
        targetLabel: string;
        filePath?: string;
        lineStart?: number;
        quote?: string;
    } | null>(null);
    const [draftText, setDraftText] = useState('');
    const [extraFeedbackNote, setExtraFeedbackNote] = useState('');
    const [busyAction, setBusyAction] = useState(false);
    const [recFrameIdx, setRecFrameIdx] = useState(0);
    const [recPlaying, setRecPlaying] = useState(false);

    useEffect(() => {
        setActiveDiffIdx(0);
        setDraftAnchor(null);
        setDraftText('');
        setExtraFeedbackNote('');
        setRecFrameIdx(0);
        setRecPlaying(false);
    }, [activeArtifactId]);

    const filteredArtifacts = useMemo(() => {
        return artifacts.filter((a) => {
            if (scopeFilter === 'session' && activeSessionId && a.sessionId !== activeSessionId) {
                return false;
            }
            if (kindFilter !== 'all' && a.kind !== kindFilter) {
                return false;
            }
            return true;
        });
    }, [artifacts, scopeFilter, activeSessionId, kindFilter]);

    const activeArtifact = useMemo(() => {
        if (activeArtifactId) {
            const exact = artifacts.find((a) => a.id === activeArtifactId);
            if (exact) return exact;
        }
        return filteredArtifacts[0] || artifacts[0] || null;
    }, [artifacts, filteredArtifacts, activeArtifactId]);

    const recFrames: Array<{ timestamp: number; url: string; dataUrl: string }> =
        Array.isArray(activeArtifact?.metadata?.frames) ? activeArtifact.metadata.frames : [];

    useEffect(() => {
        if (!recPlaying || recFrames.length <= 1) return;
        const t = setInterval(() => {
            setRecFrameIdx((prev) => (prev + 1) % recFrames.length);
        }, 650);
        return () => clearInterval(t);
    }, [recPlaying, recFrames.length]);

    if (!open) return null;

    const openComments = (activeArtifact?.comments || []).filter((c) => c.status === 'open');
    const parsedPlan = activeArtifact?.kind === 'plan' ? parsePlanSections(activeArtifact.content) : null;

    const handleSaveInlineComment = async () => {
        if (!activeArtifact || !draftAnchor || !draftText.trim()) return;
        setBusyAction(true);
        try {
            await onAddComment({
                artifactId: activeArtifact.id,
                targetLabel: draftAnchor.targetLabel,
                filePath: draftAnchor.filePath,
                lineStart: draftAnchor.lineStart,
                quote: draftAnchor.quote,
                text: draftText.trim(),
            });
            setDraftAnchor(null);
            setDraftText('');
        } finally {
            setBusyAction(false);
        }
    };

    const handleTriggerFeedback = async () => {
        if (!activeArtifact) return;
        if (openComments.length === 0 && !extraFeedbackNote.trim()) return;
        setBusyAction(true);
        try {
            const prompt = formatReviewCommentsPrompt(
                activeArtifact,
                openComments,
                extraFeedbackNote.trim() || undefined
            );
            setExtraFeedbackNote('');
            await onSendFeedback(activeArtifact, prompt);
        } finally {
            setBusyAction(false);
        }
    };

    const renderCommentCards = (matchingComments: ArtifactComment[]) => {
        if (!activeArtifact || matchingComments.length === 0) return null;
        return (
            <div className="my-1.5 ml-8 mr-2 space-y-1.5 border-l-2 border-[#7c5cff]/50 pl-3">
                {matchingComments.map((c) => (
                    <div
                        key={c.id}
                        className={`rounded-xl border px-3 py-2 text-xs ${
                            c.status === 'resolved'
                                ? 'border-[rgba(22,21,40,0.08)] dark:border-white/[0.06] bg-black/[0.02] dark:bg-white/[0.02] opacity-65'
                                : 'border-[#7c5cff]/35 bg-[#7c5cff]/[0.06] dark:bg-[#7c5cff]/[0.12]'
                        }`}
                    >
                        <div className="flex items-center justify-between gap-2 mb-1">
                            <span className="text-[10.5px] font-mono font-medium text-[#5838d6] dark:text-[#a78bfa]">
                                {c.targetLabel}
                                {c.lineStart ? ` · L${c.lineStart}` : ''}
                            </span>
                            <div className="flex items-center gap-1">
                                <button
                                    type="button"
                                    onClick={() =>
                                        void onResolveComment(
                                            activeArtifact.id,
                                            c.id,
                                            c.status === 'open' ? 'resolved' : 'open'
                                        )
                                    }
                                    title={c.status === 'open' ? 'Mark resolved' : 'Reopen comment'}
                                    className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 text-[#6d6b80] hover:text-emerald-600"
                                >
                                    {c.status === 'open' ? <CheckCircle2 size={12} /> : <RotateCcw size={12} />}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => void onDeleteComment(activeArtifact.id, c.id)}
                                    title="Delete comment"
                                    className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 text-[#6d6b80] hover:text-rose-600"
                                >
                                    <Trash2 size={12} />
                                </button>
                            </div>
                        </div>
                        <div className="text-[#16151f] dark:text-[#f3f2f8] whitespace-pre-wrap">{c.text}</div>
                    </div>
                ))}
            </div>
        );
    };

    const renderDraftComposer = (lineNumber?: number, filePath?: string) => {
        if (!draftAnchor) return null;
        if (draftAnchor.lineStart !== lineNumber || draftAnchor.filePath !== filePath) return null;
        return (
            <div className="my-2 ml-8 mr-2 rounded-xl border border-[#7c5cff]/50 bg-white dark:bg-[#191826] p-3 shadow-sm space-y-2">
                <div className="text-[10.5px] font-mono text-[#5838d6] dark:text-[#a78bfa] flex items-center justify-between">
                    <span>
                        Comment on {draftAnchor.targetLabel}
                        {draftAnchor.lineStart ? ` (Line ${draftAnchor.lineStart})` : ''}
                    </span>
                    <button
                        type="button"
                        onClick={() => setDraftAnchor(null)}
                        className="text-[#6d6b80] hover:text-[#16151f] dark:hover:text-white"
                    >
                        <X size={12} />
                    </button>
                </div>
                <textarea
                    rows={2}
                    autoFocus
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                    onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                            e.preventDefault();
                            void handleSaveInlineComment();
                        }
                    }}
                    placeholder="Write inline feedback for the agent (Ctrl+Enter to add)..."
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 bg-black/[0.02] dark:bg-[#13121e] text-xs text-[#16151f] dark:text-[#f3f2f8] focus:outline-none focus:border-[#7c5cff]"
                />
                <div className="flex justify-end gap-1.5">
                    <button
                        type="button"
                        onClick={() => setDraftAnchor(null)}
                        className="px-2.5 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px]"
                    >
                        Cancel
                    </button>
                    <button
                        type="button"
                        disabled={!draftText.trim() || busyAction}
                        onClick={() => void handleSaveInlineComment()}
                        className="px-3 py-1 rounded-lg bg-[#5838d6] hover:bg-[#492bb8] text-white text-[11px] font-medium disabled:opacity-40"
                    >
                        Add Comment
                    </button>
                </div>
            </div>
        );
    };

    const renderCommentableLines = (rawText: string, defaultLabel: string, filePath?: string) => {
        const lines = (rawText || '').split(/\r?\n/);
        const comments = activeArtifact?.comments || [];
        return (
            <div className="font-mono text-[12px] leading-relaxed rounded-xl border border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] bg-white dark:bg-[#161522] overflow-hidden">
                {lines.map((lineText, idx) => {
                    const lineNum = idx + 1;
                    const lineComments = comments.filter(
                        (c) =>
                            c.lineStart === lineNum &&
                            ((!filePath && !c.filePath) || c.filePath === filePath)
                    );
                    const isDiffAdd = activeArtifact?.kind === 'diff' && lineText.startsWith('+') && !lineText.startsWith('+++');
                    const isDiffDel = activeArtifact?.kind === 'diff' && lineText.startsWith('-') && !lineText.startsWith('---');
                    const isDiffHunk = activeArtifact?.kind === 'diff' && lineText.startsWith('@@');
                    const isHeading = activeArtifact?.kind !== 'diff' && /^#{1,4}\s+/.test(lineText);

                    return (
                        <React.Fragment key={lineNum}>
                            <div
                                className={`group flex items-start gap-2 px-3 py-0.5 hover:bg-[#7c5cff]/[0.05] transition-colors ${
                                    isDiffAdd
                                        ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                                        : isDiffDel
                                        ? 'bg-rose-500/10 text-rose-800 dark:text-rose-200'
                                        : isDiffHunk
                                        ? 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 font-semibold'
                                        : isHeading
                                        ? 'font-sans font-semibold text-[#16151f] dark:text-white pt-2'
                                        : 'text-[#16151f] dark:text-[#e5e3f3]'
                                }`}
                            >
                                <button
                                    type="button"
                                    onClick={() =>
                                        setDraftAnchor({
                                            targetLabel: filePath
                                                ? filePath.split(/[\\/]/).pop() || defaultLabel
                                                : defaultLabel,
                                            filePath,
                                            lineStart: lineNum,
                                            quote: lineText.trim(),
                                        })
                                    }
                                    title="Add inline review comment on this line"
                                    className="opacity-0 group-hover:opacity-100 transition-opacity w-5 h-5 mt-0.5 rounded flex items-center justify-center bg-[#5838d6] text-white shrink-0"
                                >
                                    <MessageSquarePlus size={11} />
                                </button>
                                <span className="w-8 text-right select-none text-[10.5px] text-[#6d6b80] dark:text-[#7c7996] shrink-0 pt-0.5">
                                    {lineNum}
                                </span>
                                <span className="flex-1 min-w-0 whitespace-pre-wrap break-words">
                                    {lineText || ' '}
                                </span>
                            </div>
                            {renderCommentCards(lineComments)}
                            {renderDraftComposer(lineNum, filePath)}
                        </React.Fragment>
                    );
                })}
            </div>
        );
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
                    className="w-full max-w-[1120px] h-[86vh] rounded-[20px] bg-white/95 dark:bg-[#13121e]/95 backdrop-blur-[24px] border border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.10)] shadow-[0_28px_80px_-15px_rgba(0,0,0,0.45)] overflow-hidden flex flex-col select-text"
                    onClick={(e) => e.stopPropagation()}
                >
                    {/* Top Header */}
                    <div className="px-5 py-3.5 border-b border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] flex items-center justify-between gap-4 shrink-0">
                        <div className="flex items-center gap-3 min-w-0">
                            <div className="w-8 h-8 rounded-xl bg-[#7c5cff]/12 text-[#5838d6] dark:text-[#a78bfa] flex items-center justify-center shrink-0">
                                <History size={16} />
                            </div>
                            <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                    <h2 className="text-sm font-semibold text-[#16151f] dark:text-[#f3f2f8] truncate">
                                        {activeArtifact ? activeArtifact.title : 'Artifacts & Review History'}
                                    </h2>
                                    {activeArtifact && (
                                        <span
                                            className={`text-[10px] font-mono px-1.5 py-0.5 rounded uppercase ${KIND_META[activeArtifact.kind].badgeCls}`}
                                        >
                                            {KIND_META[activeArtifact.kind].label}
                                        </span>
                                    )}
                                    {activeArtifact?.status && (
                                        <span
                                            className={`text-[10px] font-mono px-1.5 py-0.5 rounded uppercase ${
                                                activeArtifact.status === 'approved'
                                                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                                    : activeArtifact.status === 'changes_requested'
                                                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                                    : 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                                            }`}
                                        >
                                            {activeArtifact.status.replace('_', ' ')}
                                        </span>
                                    )}
                                </div>
                                <p className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0] truncate">
                                    Hover any line to add inline review comments and send them back to Shilpi as feedback.
                                </p>
                            </div>
                        </div>

                        <button
                            type="button"
                            onClick={onClose}
                            className="w-8 h-8 rounded-lg flex items-center justify-center text-[#6d6b80] hover:text-[#16151f] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5"
                        >
                            <X size={16} />
                        </button>
                    </div>

                    {/* Main Split Body */}
                    <div className="flex-1 flex min-h-0 overflow-hidden">
                        {/* Left Sidebar: Persistent History */}
                        <div className="w-64 shrink-0 border-r border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] bg-black/[0.015] dark:bg-white/[0.015] flex flex-col min-h-0">
                            <div className="p-2.5 border-b border-[rgba(22,21,40,0.06)] dark:border-white/[0.06] space-y-2">
                                <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-black/[0.04] dark:bg-white/[0.06] text-[10.5px]">
                                    <button
                                        type="button"
                                        onClick={() => setScopeFilter('all')}
                                        className={`py-1 rounded-md font-medium ${
                                            scopeFilter === 'all'
                                                ? 'bg-white dark:bg-[#191826] text-[#16151f] dark:text-white shadow-xs'
                                                : 'text-[#6d6b80]'
                                        }`}
                                    >
                                        All ({artifacts.length})
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setScopeFilter('session')}
                                        className={`py-1 rounded-md font-medium ${
                                            scopeFilter === 'session'
                                                ? 'bg-white dark:bg-[#191826] text-[#16151f] dark:text-white shadow-xs'
                                                : 'text-[#6d6b80]'
                                        }`}
                                    >
                                        This Session
                                    </button>
                                </div>

                                <select
                                    value={kindFilter}
                                    onChange={(e) => setKindFilter(e.target.value as any)}
                                    className="w-full px-2 py-1 rounded-lg border border-[rgba(22,21,40,0.1)] dark:border-white/10 bg-white dark:bg-[#191826] text-[11px] text-[#16151f] dark:text-[#f3f2f8]"
                                >
                                    <option value="all">All Artifact Types</option>
                                    <option value="plan">Plans</option>
                                    <option value="walkthrough">Walkthroughs</option>
                                    <option value="diff">Diffs</option>
                                    <option value="task_list">Task Lists</option>
                                    <option value="test_result">Test Results</option>
                                    <option value="screenshot">Screenshots</option>
                                    <option value="browser_recording">Recordings</option>
                                </select>
                            </div>

                            <div className="flex-1 overflow-y-auto p-2 space-y-1 custom-scrollbar">
                                {filteredArtifacts.map((item) => {
                                    const isSel = activeArtifact?.id === item.id;
                                    const openCnt = (item.comments || []).filter((c) => c.status === 'open').length;
                                    return (
                                        <div
                                            key={item.id}
                                            className={`group flex items-start gap-2 p-2 rounded-xl cursor-pointer transition-colors ${
                                                isSel
                                                    ? 'bg-[#7c5cff]/12 border border-[#7c5cff]/35'
                                                    : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.04] border border-transparent'
                                            }`}
                                            onClick={() => onSelectArtifact(item.id)}
                                        >
                                            <div className="mt-0.5 shrink-0">{renderKindIcon(item.kind)}</div>
                                            <div className="min-w-0 flex-1">
                                                <div className="text-[11.5px] font-medium text-[#16151f] dark:text-[#f3f2f8] truncate">
                                                    {item.title}
                                                </div>
                                                <div className="text-[10px] text-[#6d6b80] dark:text-[#9a97b0] flex items-center gap-1.5 mt-0.5">
                                                    <span>{KIND_META[item.kind].label}</span>
                                                    <span>·</span>
                                                    <span>{new Date(item.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                                                    {openCnt > 0 && (
                                                        <span className="ml-auto px-1.5 rounded-full bg-[#5838d6] text-white text-[9.5px]">
                                                            {openCnt}
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    void onDeleteArtifact(item.id);
                                                }}
                                                title="Delete artifact"
                                                className="opacity-0 group-hover:opacity-100 p-1 rounded text-[#6d6b80] hover:text-rose-600"
                                            >
                                                <Trash2 size={11} />
                                            </button>
                                        </div>
                                    );
                                })}
                                {filteredArtifacts.length === 0 && (
                                    <div className="text-center text-[11px] text-[#6d6b80] p-4">
                                        No artifacts stored yet for this filter.
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Right Canvas */}
                        <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
                            {!activeArtifact ? (
                                <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-xs text-[#6d6b80]">
                                    Run a prompt (especially in Plan mode), edit files, attach a screenshot, or run tests to generate session artifacts.
                                </div>
                            ) : (
                                <div className="flex-1 overflow-y-auto p-5 space-y-4 custom-scrollbar">
                                    {/* Parsed overview cards for Plans */}
                                    {parsedPlan && (parsedPlan.filesToModify.length > 0 || parsedPlan.newFiles.length > 0 || parsedPlan.steps.length > 0) && (
                                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                                            <div className="rounded-xl border border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.02] p-3">
                                                <div className="text-[10px] uppercase tracking-wider font-semibold text-[#6d6b80] mb-1">
                                                    Files To Modify ({parsedPlan.filesToModify.length})
                                                </div>
                                                <div className="text-[11px] font-mono space-y-0.5 max-h-24 overflow-y-auto">
                                                    {parsedPlan.filesToModify.length > 0
                                                        ? parsedPlan.filesToModify.map((f, i) => <div key={i} className="truncate">{f}</div>)
                                                        : <span className="text-[#6d6b80] italic">None listed</span>}
                                                </div>
                                            </div>
                                            <div className="rounded-xl border border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.02] p-3">
                                                <div className="text-[10px] uppercase tracking-wider font-semibold text-[#6d6b80] mb-1">
                                                    New Files ({parsedPlan.newFiles.length})
                                                </div>
                                                <div className="text-[11px] font-mono space-y-0.5 max-h-24 overflow-y-auto text-emerald-700 dark:text-emerald-300">
                                                    {parsedPlan.newFiles.length > 0
                                                        ? parsedPlan.newFiles.map((f, i) => <div key={i} className="truncate">{f}</div>)
                                                        : <span className="text-[#6d6b80] italic">None listed</span>}
                                                </div>
                                            </div>
                                            <div className="rounded-xl border border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.02] p-3">
                                                <div className="text-[10px] uppercase tracking-wider font-semibold text-[#6d6b80] mb-1">
                                                    Plan Steps ({parsedPlan.steps.length})
                                                </div>
                                                <div className="text-[11px] space-y-0.5 max-h-24 overflow-y-auto">
                                                    {parsedPlan.steps.slice(0, 4).map((s, i) => <div key={i} className="truncate">{i + 1}. {s}</div>)}
                                                    {parsedPlan.steps.length === 0 && <span className="text-[#6d6b80] italic">See full plan below</span>}
                                                </div>
                                            </div>
                                        </div>
                                    )}

                                    {/* Diff File Tabs if diff artifact */}
                                    {activeArtifact.kind === 'diff' && activeArtifact.diffFiles && activeArtifact.diffFiles.length > 0 ? (
                                        <div className="space-y-2.5">
                                            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                                                {activeArtifact.diffFiles.map((df, i) => {
                                                    const name = (df.relPath || df.filePath).split(/[\\/]/).pop() || df.filePath;
                                                    return (
                                                        <button
                                                            key={df.filePath}
                                                            type="button"
                                                            onClick={() => setActiveDiffIdx(i)}
                                                            className={`px-2.5 py-1 rounded-lg text-[11px] font-mono border flex items-center gap-1.5 whitespace-nowrap ${
                                                                activeDiffIdx === i
                                                                    ? 'border-[#7c5cff] bg-[#7c5cff]/12 text-[#5838d6] dark:text-[#a78bfa]'
                                                                    : 'border-[rgba(22,21,40,0.1)] dark:border-white/10 text-[#6d6b80]'
                                                            }`}
                                                        >
                                                            <span>{name}</span>
                                                            <span className="text-emerald-600">+{df.added}</span>
                                                            <span className="text-rose-600">-{df.removed}</span>
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                            {(() => {
                                                const df = activeArtifact.diffFiles[Math.min(activeDiffIdx, activeArtifact.diffFiles.length - 1)];
                                                return renderCommentableLines(
                                                    df?.diff || activeArtifact.content,
                                                    df?.relPath || df?.filePath || 'Diff',
                                                    df?.filePath
                                                );
                                            })()}
                                        </div>
                                    ) : activeArtifact.kind === 'screenshot' && activeArtifact.mediaUrl ? (
                                        <div className="space-y-3">
                                            <div className="rounded-xl border border-[rgba(22,21,40,0.1)] dark:border-white/10 overflow-hidden bg-black/5">
                                                <img
                                                    src={activeArtifact.mediaUrl}
                                                    alt={activeArtifact.title}
                                                    className="max-h-[45vh] mx-auto object-contain"
                                                />
                                            </div>
                                            {renderCommentableLines(activeArtifact.content, activeArtifact.title)}
                                        </div>
                                    ) : activeArtifact.kind === 'browser_recording' && (activeArtifact.mediaUrl || recFrames.length > 0) ? (
                                        <div className="space-y-3">
                                            {activeArtifact.mediaUrl?.startsWith('data:video/') ? (
                                                <video
                                                    src={activeArtifact.mediaUrl}
                                                    controls
                                                    className="w-full max-h-[45vh] rounded-xl border border-white/10 bg-black"
                                                />
                                            ) : recFrames.length > 0 ? (
                                                <div className="rounded-xl border border-[rgba(22,21,40,0.1)] dark:border-white/10 overflow-hidden bg-black/90">
                                                    <img
                                                        src={recFrames[Math.min(recFrameIdx, recFrames.length - 1)]?.dataUrl || activeArtifact.mediaUrl}
                                                        alt={activeArtifact.title}
                                                        className="max-h-[42vh] mx-auto object-contain"
                                                    />
                                                    <div className="px-3 py-2 bg-[#161522] border-t border-white/10 flex items-center gap-2 text-[11px] text-slate-200 font-mono">
                                                        <button
                                                            type="button"
                                                            onClick={() => setRecPlaying((p) => !p)}
                                                            className="px-2 py-0.5 rounded bg-[#7c5cff] hover:bg-[#6a48ef] text-white"
                                                        >
                                                            {recPlaying ? 'Pause' : 'Play'}
                                                        </button>
                                                        <input
                                                            type="range"
                                                            min={0}
                                                            max={Math.max(0, recFrames.length - 1)}
                                                            value={Math.min(recFrameIdx, Math.max(0, recFrames.length - 1))}
                                                            onChange={(e) => {
                                                                setRecPlaying(false);
                                                                setRecFrameIdx(Number(e.target.value));
                                                            }}
                                                            className="flex-1 accent-[#7c5cff]"
                                                        />
                                                        <span className="shrink-0 text-slate-400">
                                                            Frame {Math.min(recFrameIdx + 1, recFrames.length)}/{recFrames.length}
                                                        </span>
                                                    </div>
                                                </div>
                                            ) : (
                                                <img
                                                    src={activeArtifact.mediaUrl}
                                                    alt={activeArtifact.title}
                                                    className="max-h-[45vh] mx-auto object-contain rounded-xl border border-white/10"
                                                />
                                            )}
                                            {renderCommentableLines(activeArtifact.content, activeArtifact.title)}
                                        </div>
                                    ) : (
                                        renderCommentableLines(activeArtifact.content, activeArtifact.title)
                                    )}

                                    {/* General / Section Comment Bar */}
                                    <div className="flex items-center justify-between pt-2">
                                        <button
                                            type="button"
                                            onClick={() =>
                                                setDraftAnchor({
                                                    targetLabel: 'General Review',
                                                })
                                            }
                                            className="px-2.5 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px] font-medium hover:border-[#7c5cff] flex items-center gap-1.5"
                                        >
                                            <MessageSquare size={12} className="text-[#7c5cff]" />
                                            <span>Add General Artifact Comment</span>
                                        </button>
                                        <span className="text-[11px] text-[#6d6b80]">
                                            {openComments.length} open comment(s)
                                        </span>
                                    </div>
                                    {renderCommentCards((activeArtifact.comments || []).filter((c) => c.lineStart === undefined))}
                                    {renderDraftComposer(undefined, undefined)}
                                </div>
                            )}

                            {/* Bottom Action & Feedback Footer */}
                            {activeArtifact && (
                                <div className="px-5 py-3 border-t border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.02] flex items-center justify-between gap-3 flex-wrap shrink-0">
                                    <input
                                        type="text"
                                        value={extraFeedbackNote}
                                        onChange={(e) => setExtraFeedbackNote(e.target.value)}
                                        placeholder="Optional summary feedback note to include when sending to Shilpi..."
                                        className="flex-1 min-w-[220px] px-3 py-1.5 rounded-xl border border-[rgba(22,21,40,0.12)] dark:border-white/10 bg-white dark:bg-[#191826] text-xs text-[#16151f] dark:text-[#f3f2f8] focus:outline-none focus:border-[#7c5cff]"
                                    />

                                    <div className="flex items-center gap-2 shrink-0">
                                        <button
                                            type="button"
                                            disabled={busyAction || (openComments.length === 0 && !extraFeedbackNote.trim())}
                                            onClick={() => void handleTriggerFeedback()}
                                            className="px-3.5 py-1.5 rounded-xl border border-[#7c5cff] text-[#5838d6] dark:text-[#a78bfa] hover:bg-[#7c5cff]/10 text-xs font-medium flex items-center gap-1.5 disabled:opacity-40"
                                        >
                                            <Send size={12} />
                                            <span>Send Feedback ({openComments.length})</span>
                                        </button>

                                        {activeArtifact.kind === 'plan' && activeArtifact.status !== 'approved' && (
                                            <button
                                                type="button"
                                                disabled={busyAction}
                                                onClick={async () => {
                                                    setBusyAction(true);
                                                    try {
                                                        await onApprovePlanArtifact(activeArtifact);
                                                    } finally {
                                                        setBusyAction(false);
                                                    }
                                                }}
                                                className="px-4 py-1.5 rounded-xl bg-[#5838d6] hover:bg-[#492bb8] text-white text-xs font-medium flex items-center gap-1.5 shadow-sm disabled:opacity-50"
                                            >
                                                <Play size={12} />
                                                <span>Approve &amp; Execute Plan</span>
                                            </button>
                                        )}

                                        {activeArtifact.kind === 'plan' && activeArtifact.status === 'approved' && (
                                            <span className="px-3 py-1.5 rounded-xl bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-xs font-medium flex items-center gap-1">
                                                <AlertCircle size={12} />
                                                <span>Approved</span>
                                            </span>
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );

    if (typeof document === 'undefined') return modal;
    return createPortal(modal, document.body);
};
