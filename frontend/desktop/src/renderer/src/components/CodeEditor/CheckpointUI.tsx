/**
 * Phase B — Turn Checkpoint & Rollback UI
 *
 * Displays a checkpoint marker after each agent turn in the timeline.
 * Users can click "Restore" to roll back all file changes to a point-in-time
 * snapshot.  Checkpoints are built from the existing preTurnFiles data
 * already captured by CodeEditorView.
 */
import React, { useState, useMemo } from 'react'
import { History, RotateCcw, ChevronDown, ChevronRight, FileText, FilePlus2 } from 'lucide-react'
import type { TimelineEntry, FileSnapshot } from './codeAgentTypes'

// ─── Types ───────────────────────────────────────────────────────────────────

export interface Checkpoint {
    id: string              // matches the turn's TimelineEntry.id
    turnIndex: number       // position in timeline
    timestamp: number
    summary: string         // what the agent did
    filesSnapshot: FileSnapshot[]
    filesChanged: string[]
    modelUsed?: string
}

// ─── Build checkpoints from timeline ────────────────────────────────────────

export function buildCheckpoints(timeline: TimelineEntry[]): Checkpoint[] {
    const checkpoints: Checkpoint[] = []

    for (let i = 0; i < timeline.length; i++) {
        const entry = timeline[i]
        if (entry.role !== 'turn') continue
        if (!entry.preTurnFiles || entry.preTurnFiles.length === 0) continue
        if (entry.isWorking) continue  // skip in-progress turns

        checkpoints.push({
            id: entry.id,
            turnIndex: i,
            timestamp: entry.timestamp,
            summary: entry.summary || entry.currentActivity || `Turn ${checkpoints.length + 1}`,
            filesSnapshot: entry.preTurnFiles,
            filesChanged: entry.fileChanges?.map(fc => fc.filePath) || entry.filesChanged || [],
            modelUsed: entry.modelUsed,
        })
    }

    return checkpoints
}

// ─── Checkpoint Badge (inline in timeline) ──────────────────────────────────

export const CheckpointBadge: React.FC<{
    checkpoint: Checkpoint
    isLatest?: boolean
    onRestore: (checkpoint: Checkpoint) => void
}> = ({ checkpoint, onRestore }) => {
    const [expanded, setExpanded] = useState(false)

    const fileCount = checkpoint.filesChanged.length || checkpoint.filesSnapshot.length
    const timeStr = new Date(checkpoint.timestamp).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
    })

    return (
        <div className="my-0.5 rounded-lg border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.015] dark:bg-white/[0.025] overflow-hidden">
            <div className="flex items-center gap-1.5 px-2.5 py-1">
                <History size={11} className="text-[#5b46e8] dark:text-[#a792ff] shrink-0" />
                <span className="text-[10px] font-medium text-[var(--ink-2)] dark:text-slate-300 truncate flex-1">
                    Checkpoint · {timeStr}
                </span>
                <span className="text-[9.5px] font-mono text-[var(--ink-3)] dark:text-slate-400 tabular-nums">
                    {fileCount} file{fileCount !== 1 ? 's' : ''}
                </span>
                <button
                    type="button"
                    onClick={() => onRestore(checkpoint)}
                    className="flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium text-[#5b46e8] dark:text-[#a792ff] hover:bg-[#5b46e8]/10 dark:hover:bg-[#7c5cff]/18 transition-colors"
                    title="Restore workspace files to before this turn"
                >
                    <RotateCcw size={9.5} />
                    <span>Restore</span>
                </button>
                {fileCount > 0 && (
                    <button
                        type="button"
                        onClick={() => setExpanded(!expanded)}
                        className="p-0.5 rounded text-[var(--ink-3)] hover:text-[var(--ink)]"
                        title="Show checkpoint files"
                    >
                        {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                    </button>
                )}
            </div>

            {expanded && checkpoint.filesChanged.length > 0 && (
                <div className="border-t border-[rgba(22,21,40,0.04)] dark:border-white/5 px-3 py-1.5">
                    {checkpoint.filesChanged.map((fp) => {
                        const snap = checkpoint.filesSnapshot.find(s => s.path === fp)
                        const isNew = snap?.isNew
                        const basename = fp.split(/[\\/]/).pop() || fp
                        return (
                            <div
                                key={fp}
                                className="flex items-center gap-1.5 py-0.5 text-[10px] text-[var(--ink-2)] dark:text-slate-400"
                            >
                                {isNew ? (
                                    <FilePlus2 size={10} className="text-green-500" />
                                ) : (
                                    <FileText size={10} className="text-blue-400" />
                                )}
                                <span className="truncate">{basename}</span>
                            </div>
                        )
                    })}
                </div>
            )}
        </div>
    )
}

// ─── Checkpoint Timeline Panel ──────────────────────────────────────────────
// Full checkpoint history view, can be shown as a panel or popover.

export const CheckpointTimeline: React.FC<{
    timeline: TimelineEntry[]
    onRestore: (checkpoint: Checkpoint) => void
}> = ({ timeline, onRestore }) => {
    const checkpoints = useMemo(() => buildCheckpoints(timeline), [timeline])

    if (checkpoints.length === 0) {
        return (
            <div className="flex flex-col items-center justify-center py-8 text-[var(--ink-3)]">
                <History size={24} className="mb-2 opacity-40" />
                <span className="text-[11px]">No checkpoints yet</span>
                <span className="text-[10px] mt-0.5 opacity-60">
                    Checkpoints are created after each agent turn
                </span>
            </div>
        )
    }

    return (
        <div className="flex flex-col gap-0.5 py-2">
            {checkpoints.map((cp, i) => (
                <CheckpointBadge
                    key={cp.id}
                    checkpoint={cp}
                    isLatest={i === checkpoints.length - 1}
                    onRestore={onRestore}
                />
            ))}
        </div>
    )
}
