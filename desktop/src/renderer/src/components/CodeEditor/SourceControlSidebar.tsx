import React, { useState } from 'react';
import { GitBranch, GitCommit, Check, RefreshCw, X, ChevronDown, Plus, Minus } from 'lucide-react';

interface SourceControlSidebarProps {
    branchName?: string;
    onClose?: () => void;
}

export const SourceControlSidebar: React.FC<SourceControlSidebarProps> = ({
    branchName = 'main',
    onClose
}) => {
    const [commitMessage, setCommitMessage] = useState('');
    const [isAmending, setIsAmending] = useState(false);

    return (
        <section
            aria-label="Source control"
            className="w-full h-full neural-glass-card flex flex-col select-none overflow-hidden animate-panel-rise"
            style={{ animationDelay: '50ms' }}
        >
            {/* Header */}
            <div className="h-10 px-3 border-b border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)] flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#6d6b80] dark:text-[#9a97b0]">
                    <GitBranch size={13} className="text-[#5838d6] dark:text-[#a78bfa]" />
                    <span>Source Control</span>
                    <span className="text-[10px] text-[#8a879c] lowercase">({branchName})</span>
                </div>
                {onClose && (
                    <button
                        onClick={onClose}
                        className="p-1 rounded hover:bg-black/[0.05] dark:hover:bg-white/[0.05] text-[#8a879c] hover:text-[#16151f] dark:hover:text-white transition-colors"
                    >
                        <X size={13} />
                    </button>
                )}
            </div>

            {/* Commit Message Box */}
            <div className="p-3 border-b border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)] space-y-2">
                <textarea
                    value={commitMessage}
                    onChange={(e) => setCommitMessage(e.target.value)}
                    placeholder="Message (Ctrl+Enter to commit)"
                    rows={2}
                    className="w-full p-2.5 rounded-xl bg-white/90 dark:bg-[#1a1829]/90 border border-[rgba(22,21,40,0.10)] dark:border-[rgba(255,255,255,0.10)] text-xs font-mono text-[#16151f] dark:text-[#f3f2f8] placeholder-[#8a879c] focus:outline-none focus:border-[#7c5cff] resize-none"
                />
                <button
                    disabled={!commitMessage.trim()}
                    className="w-full h-7 rounded-xl bg-[#5838d6] hover:bg-[#492bc4] disabled:opacity-40 disabled:hover:bg-[#5838d6] text-white text-xs font-medium flex items-center justify-center gap-1.5 shadow-sm transition-colors"
                >
                    <Check size={13} />
                    <span>Commit</span>
                </button>
            </div>

            {/* Changes list / Phase 3 notice */}
            <div className="flex-1 p-3 overflow-y-auto space-y-3">
                <div className="text-xs">
                    <div className="flex items-center justify-between py-1 text-[#6d6b80] dark:text-[#9a97b0] font-semibold text-[11px] uppercase tracking-wider">
                        <span>Changes (2)</span>
                    </div>
                    <div className="space-y-1">
                        <div className="flex items-center justify-between p-1.5 rounded-lg hover:bg-black/[0.03] dark:hover:bg-white/[0.03] font-mono text-[11px] text-[#16151f] dark:text-[#f3f2f8] cursor-pointer">
                            <span className="truncate">src/components/CodeEditor/CodeEditorView.tsx</span>
                            <span className="text-[#d97706] text-[10px] font-bold">M</span>
                        </div>
                        <div className="flex items-center justify-between p-1.5 rounded-lg hover:bg-black/[0.03] dark:hover:bg-white/[0.03] font-mono text-[11px] text-[#16151f] dark:text-[#f3f2f8] cursor-pointer">
                            <span className="truncate">src/theme/tokens.ts</span>
                            <span className="text-[#0f9d74] text-[10px] font-bold">U</span>
                        </div>
                    </div>
                </div>

                <div className="p-3 rounded-xl bg-[#7c5cff]/[0.06] border border-[#7c5cff]/15 text-[11px] text-[#5838d6] dark:text-[#a78bfa]">
                    Full git staging, diff editor, and commit graph integration arriving in Phase 3.
                </div>
            </div>
        </section>
    );
};
