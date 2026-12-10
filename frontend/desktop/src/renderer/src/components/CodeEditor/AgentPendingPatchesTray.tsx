import React, { useState } from 'react'
import { Check, ChevronDown, ChevronUp, FileDiff, FileText, RotateCcw } from 'lucide-react'
import type { PatchEntry } from './editor-core/types'

function countPatchStats(p: PatchEntry) {
    if (typeof p.addedLines === 'number' && typeof p.removedLines === 'number') {
        return { added: p.addedLines, removed: p.removedLines }
    }
    const diffLines = (p.unifiedDiff || '').split('\n')
    let added = 0
    let removed = 0
    for (const l of diffLines) {
        if (l.startsWith('+') && !l.startsWith('+++')) added++
        else if (l.startsWith('-') && !l.startsWith('---')) removed++
    }
    if (added === 0 && removed === 0 && p.patchedContent && p.originalContent !== p.patchedContent) {
        added = p.patchedContent.split('\n').length
    }
    return { added, removed }
}

export interface AgentPendingPatchesTrayProps {
    pendingPatches: PatchEntry[]
    isCompactPanel: boolean
    onReviewChanges?: (filePath?: string) => void
    onOpenFile?: (filePath: string) => void
    onAcceptFile?: (filePath: string) => void
    onRejectFile?: (filePath: string) => void
    onKeepChanges: () => void
    onUndoChanges: () => void
}

export const AgentPendingPatchesTray: React.FC<AgentPendingPatchesTrayProps> = ({
    pendingPatches,
    isCompactPanel,
    onReviewChanges,
    onOpenFile,
    onAcceptFile,
    onRejectFile,
    onKeepChanges,
    onUndoChanges,
}) => {
    const [changesTrayOpen, setChangesTrayOpen] = useState(true)
    if (pendingPatches.length === 0) return null

    const trayTotals = pendingPatches.reduce(
        (acc, p) => {
            const st = countPatchStats(p)
            return { added: acc.added + st.added, removed: acc.removed + st.removed }
        },
        { added: 0, removed: 0 }
    )

    return (
        <div className="mx-3 mb-2 rounded-xl border border-black/[0.09] dark:border-white/[0.12] bg-white/95 dark:bg-[#1b1d2a] shadow-sm overflow-hidden shrink-0">
            {changesTrayOpen && (
                <div className="max-h-40 overflow-y-auto border-b border-black/[0.06] dark:border-white/[0.08] divide-y divide-black/[0.04] dark:divide-white/[0.05]">
                    {pendingPatches.map((p) => {
                        const norm = p.filePath.replace(/\\/g, '/')
                        const name = norm.split('/').pop() || p.filePath
                        const compactPath = norm.length > 36 ? `...${norm.slice(-34)}` : norm
                        const stats = countPatchStats(p)
                        return (
                            <div
                                key={p.filePath}
                                className={`group ${isCompactPanel ? 'px-2' : 'px-2.5'} py-1.5 flex items-center justify-between gap-1.5 text-[11px] hover:bg-black/[0.025] dark:hover:bg-white/[0.04] min-w-0`}
                            >
                                <button
                                    type="button"
                                    onClick={() => (onReviewChanges ? onReviewChanges(p.filePath) : onOpenFile?.(p.filePath))}
                                    className="flex items-center gap-1.5 min-w-0 text-left flex-1 overflow-hidden"
                                    title={p.filePath}
                                >
                                    <span
                                        className={`w-3.5 h-3.5 rounded text-[9px] font-bold flex items-center justify-center shrink-0 ${
                                            p.isNewFile
                                                ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                                                : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                                        }`}
                                    >
                                        {p.isNewFile ? 'A' : 'M'}
                                    </span>
                                    <span className="font-mono text-emerald-600 dark:text-emerald-400 text-[10px] shrink-0">
                                        +{stats.added}
                                    </span>
                                    <span className="font-mono text-rose-600 dark:text-rose-400 text-[10px] shrink-0">
                                        -{stats.removed}
                                    </span>
                                    <span className={`font-mono font-medium text-[var(--ink)] dark:text-slate-100 truncate min-w-0 ${isCompactPanel ? '' : 'shrink-0'}`}>
                                        {name}
                                    </span>
                                    {!isCompactPanel && (
                                        <span className="font-mono text-[10px] text-[var(--ink-3)] dark:text-slate-500 truncate min-w-0">
                                            {compactPath}
                                        </span>
                                    )}
                                </button>

                                <div className="flex items-center gap-0.5 shrink-0">
                                    {onReviewChanges && (
                                        <button
                                            type="button"
                                            onClick={() => onReviewChanges(p.filePath)}
                                            className="p-1 rounded hover:bg-black/[0.06] dark:hover:bg-white/10 text-[var(--ink-3)] hover:text-[#5b46e8]"
                                            title="Review diff"
                                        >
                                            <FileDiff size={11} />
                                        </button>
                                    )}
                                    {onRejectFile && (
                                        <button
                                            type="button"
                                            onClick={() => onRejectFile(p.filePath)}
                                            className="p-1 rounded hover:bg-rose-500/15 text-[var(--ink-3)] hover:text-rose-600"
                                            title="Reject file"
                                        >
                                            <RotateCcw size={11} />
                                        </button>
                                    )}
                                    {onAcceptFile && (
                                        <button
                                            type="button"
                                            onClick={() => onAcceptFile(p.filePath)}
                                            className="p-1 rounded hover:bg-emerald-500/15 text-[var(--ink-3)] hover:text-emerald-600"
                                            title="Accept file"
                                        >
                                            <Check size={11} />
                                        </button>
                                    )}
                                </div>
                            </div>
                        )
                    })}
                </div>
            )}

            <div className={`${isCompactPanel ? 'px-2' : 'px-2.5'} py-1.5 flex items-center justify-between gap-1.5 flex-wrap bg-black/[0.02] dark:bg-white/[0.03]`}>
                <button
                    type="button"
                    onClick={() => setChangesTrayOpen((p) => !p)}
                    className="flex items-center gap-1 text-[11px] font-semibold text-[var(--ink)] dark:text-white min-w-0"
                >
                    <FileText size={12} className="text-[#5b46e8] dark:text-[#9a82ff] shrink-0" />
                    <span className="truncate">
                        {isCompactPanel
                            ? `${pendingPatches.length} File${pendingPatches.length === 1 ? '' : 's'}`
                            : `${pendingPatches.length} File${pendingPatches.length === 1 ? '' : 's'} With Changes`}
                    </span>
                    <span className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400 shrink-0">+{trayTotals.added}</span>
                    <span className="font-mono text-[10px] text-rose-600 dark:text-rose-400 shrink-0">-{trayTotals.removed}</span>
                    {changesTrayOpen ? <ChevronDown size={12} className="shrink-0" /> : <ChevronUp size={12} className="shrink-0" />}
                </button>
                <div className="flex items-center gap-1 shrink-0 ml-auto">
                    <button
                        type="button"
                        onClick={onUndoChanges}
                        className={`${isCompactPanel ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-1 text-[10.5px]'} rounded-md font-medium text-[var(--ink-2)] dark:text-slate-300 hover:bg-black/[0.06] dark:hover:bg-white/10 transition-colors`}
                    >
                        Reject all
                    </button>
                    <button
                        type="button"
                        onClick={onKeepChanges}
                        className={`${isCompactPanel ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-1 text-[10.5px]'} rounded-md bg-[#5b46e8] hover:bg-[#4c38d4] text-white font-semibold shadow-sm transition-colors`}
                    >
                        Accept all
                    </button>
                </div>
            </div>
        </div>
    )
}
