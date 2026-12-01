import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Check, MessageSquarePlus, Send, Trash2 } from 'lucide-react';
import { formatReviewCommentsPrompt, type ArtifactComment } from './artifactHelpers';

interface DiffPreviewProps {
    open: boolean;
    patches: Array<{ filePath: string; diff: string; proposalId?: string; isNewFile?: boolean }>;
    onClose: () => void;
    onReject: () => void;
    onApply: (proposalIds: string[]) => void;
    onApplyOne: (filePath: string) => void;
    onSendFeedback?: (formattedPrompt: string) => void;
}

export const DiffPreview: React.FC<DiffPreviewProps> = ({
    open,
    patches,
    onClose,
    onReject,
    onApply,
    onApplyOne,
    onSendFeedback,
}) => {
    const [activeIndex, setActiveIndex] = useState(0);
    const [comments, setComments] = useState<ArtifactComment[]>([]);
    const [draftAnchor, setDraftAnchor] = useState<{ filePath: string; lineStart: number; quote: string } | null>(null);
    const [draftText, setDraftText] = useState('');

    const safePatches = patches ?? [];
    const active = safePatches[Math.min(activeIndex, Math.max(0, safePatches.length - 1))];

    const proposalIds = useMemo(() => {
        return safePatches.map((p) => p.proposalId).filter((x): x is string => !!x && x.trim().length > 0);
    }, [safePatches]);

    if (!open) return null;

    const canApplyCurrent = !!active;
    const activeFilePath = active?.filePath || '';
    const diffLines = (active?.diff || '(no diff)').split(/\r?\n/);

    const addInlineComment = () => {
        if (!draftAnchor || !draftText.trim()) return;
        const next: ArtifactComment = {
            id: `diff-cmt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            targetLabel: draftAnchor.filePath.split(/[\\/]/).pop() || draftAnchor.filePath,
            filePath: draftAnchor.filePath,
            lineStart: draftAnchor.lineStart,
            quote: draftAnchor.quote,
            text: draftText.trim(),
            author: 'user',
            status: 'open',
            createdAt: Date.now(),
        };
        setComments((prev) => [...prev, next]);
        setDraftAnchor(null);
        setDraftText('');
    };

    const handleSendAllFeedback = () => {
        if (!onSendFeedback || comments.length === 0) return;
        const prompt = formatReviewCommentsPrompt(
            { title: 'Review Patch Set', kind: 'diff', comments },
            comments
        );
        setComments([]);
        onClose();
        onSendFeedback(prompt);
    };

    const modal = (
        <div className="fixed inset-0 z-[100000] flex items-center justify-center bg-black/50 backdrop-blur-sm">
            <div className="bg-[#1e1e1e] border border-[#333] rounded-lg shadow-2xl w-4/5 max-h-[85vh] flex flex-col">
                {/* Header */}
                <div className="flex items-center justify-between px-4 py-3 border-b border-[#333]">
                    <div className="min-w-0">
                        <h3 className="text-white font-medium text-sm">Review Patch Set</h3>
                        <div className="text-[11px] text-white/50 truncate">
                            {safePatches.length} file(s)
                            {active?.filePath ? ` • ${active.filePath}` : ''}
                            {comments.length > 0 ? ` • ${comments.length} comment(s)` : ''}
                        </div>
                    </div>
                    <button onClick={onClose} className="p-1 hover:bg-white/10 rounded text-white/60 hover:text-white">
                        <X size={16} />
                    </button>
                </div>

                {/* Tabs */}
                {safePatches.length > 1 ? (
                    <div className="flex items-center gap-1 px-3 py-2 border-b border-[#333] bg-[#171717] overflow-x-auto">
                        {safePatches.map((p, idx) => {
                            const name = p.filePath.split(/[\\/]/).pop() || p.filePath;
                            const isActive = idx === activeIndex;
                            const fileCmtCount = comments.filter((c) => c.filePath === p.filePath).length;
                            return (
                                <button
                                    key={p.filePath}
                                    onClick={() => setActiveIndex(idx)}
                                    className={`px-3 py-1.5 rounded text-[11px] font-mono border transition-colors whitespace-nowrap flex items-center gap-1.5 ${
                                        isActive
                                            ? 'bg-white/10 border-white/20 text-white'
                                            : 'bg-transparent border-transparent text-white/50 hover:text-white hover:bg-white/5'
                                    }`}
                                    title={p.filePath}
                                >
                                    <span>{name}</span>
                                    {fileCmtCount > 0 && (
                                        <span className="px-1.5 rounded-full bg-indigo-500 text-white text-[10px]">
                                            {fileCmtCount}
                                        </span>
                                    )}
                                </button>
                            );
                        })}
                    </div>
                ) : null}

                {/* Interactive Line-by-Line Diff Content */}
                <div className="flex-1 overflow-auto p-3 bg-[#111] font-mono text-[12px]">
                    {diffLines.map((line, idx) => {
                        const lineNum = idx + 1;
                        const isAdd = line.startsWith('+') && !line.startsWith('+++');
                        const isDel = line.startsWith('-') && !line.startsWith('---');
                        const isHunk = line.startsWith('@@');
                        const lineComments = comments.filter(
                            (c) => c.filePath === activeFilePath && c.lineStart === lineNum
                        );
                        const isDraftHere =
                            draftAnchor?.filePath === activeFilePath && draftAnchor?.lineStart === lineNum;

                        return (
                            <React.Fragment key={lineNum}>
                                <div
                                    className={`group flex items-start gap-2 px-2 py-0.5 rounded hover:bg-white/[0.04] ${
                                        isAdd
                                            ? 'bg-emerald-500/10 text-emerald-300'
                                            : isDel
                                            ? 'bg-rose-500/10 text-rose-300'
                                            : isHunk
                                            ? 'bg-indigo-500/15 text-indigo-300'
                                            : 'text-gray-300'
                                    }`}
                                >
                                    {onSendFeedback && activeFilePath && (
                                        <button
                                            type="button"
                                            onClick={() =>
                                                setDraftAnchor({
                                                    filePath: activeFilePath,
                                                    lineStart: lineNum,
                                                    quote: line.trim(),
                                                })
                                            }
                                            title="Comment on this diff line"
                                            className="opacity-0 group-hover:opacity-100 w-5 h-5 rounded bg-indigo-600 text-white flex items-center justify-center shrink-0 transition-opacity"
                                        >
                                            <MessageSquarePlus size={11} />
                                        </button>
                                    )}
                                    <span className="w-8 text-right text-white/30 select-none shrink-0">{lineNum}</span>
                                    <span className="flex-1 whitespace-pre-wrap break-words">{line || ' '}</span>
                                </div>

                                {lineComments.map((c) => (
                                    <div
                                        key={c.id}
                                        className="my-1 ml-10 mr-4 px-3 py-2 rounded bg-indigo-500/15 border border-indigo-400/35 text-xs font-sans flex items-start justify-between gap-2 text-indigo-100"
                                    >
                                        <div>
                                            <div className="text-[10px] text-indigo-300 font-mono mb-0.5">
                                                Line {c.lineStart} comment
                                            </div>
                                            <div>{c.text}</div>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => setComments((prev) => prev.filter((x) => x.id !== c.id))}
                                            className="text-white/40 hover:text-rose-400 p-1"
                                        >
                                            <Trash2 size={12} />
                                        </button>
                                    </div>
                                ))}

                                {isDraftHere && (
                                    <div className="my-1.5 ml-10 mr-4 p-2.5 rounded bg-[#1b1b24] border border-indigo-500/50 space-y-2 font-sans">
                                        <textarea
                                            rows={2}
                                            autoFocus
                                            value={draftText}
                                            onChange={(e) => setDraftText(e.target.value)}
                                            onKeyDown={(e) => {
                                                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                                                    e.preventDefault();
                                                    addInlineComment();
                                                }
                                            }}
                                            placeholder="Write review comment on this line (Ctrl+Enter to add)..."
                                            className="w-full px-2.5 py-1.5 rounded bg-[#111] border border-white/15 text-xs text-white focus:outline-none focus:border-indigo-400"
                                        />
                                        <div className="flex justify-end gap-2">
                                            <button
                                                type="button"
                                                onClick={() => setDraftAnchor(null)}
                                                className="px-2.5 py-1 rounded text-xs text-white/70 hover:bg-white/10"
                                            >
                                                Cancel
                                            </button>
                                            <button
                                                type="button"
                                                disabled={!draftText.trim()}
                                                onClick={addInlineComment}
                                                className="px-3 py-1 rounded text-xs bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-40"
                                            >
                                                Add Comment
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </React.Fragment>
                        );
                    })}
                </div>

                {/* Footer */}
                <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-[#333] bg-[#252526]">
                    <div>
                        {onSendFeedback && (
                            <button
                                type="button"
                                disabled={comments.length === 0}
                                onClick={handleSendAllFeedback}
                                className="px-3.5 py-2 rounded text-xs font-medium bg-indigo-600/20 hover:bg-indigo-600/35 border border-indigo-400/40 text-indigo-200 flex items-center gap-1.5 transition-colors disabled:opacity-40"
                            >
                                <Send size={13} />
                                <span>Send Feedback ({comments.length})</span>
                            </button>
                        )}
                    </div>
                    <div className="flex items-center gap-3">
                        <button
                            onClick={onReject}
                            className="px-4 py-2 rounded text-sm font-medium text-red-400 hover:bg-red-500/10 border border-transparent transition-colors"
                        >
                            Reject All
                        </button>
                        <button
                            onClick={() => active?.filePath && onApplyOne(active.filePath)}
                            disabled={!canApplyCurrent}
                            className="px-4 py-2 rounded text-sm font-medium bg-white/10 hover:bg-white/15 text-white flex items-center gap-2 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                            title={canApplyCurrent ? 'Accept only the currently selected file' : 'Current file has no apply action'}
                        >
                            Accept File
                        </button>
                        <button
                            onClick={() => onApply(proposalIds)}
                            disabled={safePatches.length === 0}
                            className="px-4 py-2 rounded text-sm font-medium bg-green-600 hover:bg-green-500 text-white flex items-center gap-2 transition-colors disabled:opacity-40"
                        >
                            <Check size={16} />
                            Accept All
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );

    if (typeof document === 'undefined') return modal;
    return createPortal(modal, document.body);
};
