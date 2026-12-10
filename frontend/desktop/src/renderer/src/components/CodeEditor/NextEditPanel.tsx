/**
 * Phase B — Next-Edit Suggestions Panel
 *
 * Shows suggested next edits after an agent turn or inline edit.
 * Clicking a row jumps straight to that file/line; clicking "Propose" opens
 * an inline edit or agent fix for that location. Alt+N / Alt+P cycles through.
 */
import React from 'react'
import {
    Lightbulb,
    FileText,
    AlertCircle,
    TestTube2,
    Link2,
    Clipboard,
    ChevronRight,
    Sparkles,
} from 'lucide-react'
import type { NextEditSuggestion } from './nextEditSuggestions'

const KIND_ICON: Record<string, React.ReactNode> = {
    todo: <Clipboard size={12} className="text-amber-500 dark:text-amber-400" />,
    import: <Link2 size={12} className="text-sky-500 dark:text-sky-400" />,
    test: <TestTube2 size={12} className="text-emerald-500 dark:text-emerald-400" />,
    dependent: <Link2 size={12} className="text-cyan-500 dark:text-cyan-400" />,
    pattern: <ChevronRight size={12} className="text-purple-500 dark:text-purple-400" />,
    diagnostic: <AlertCircle size={12} className="text-rose-500 dark:text-rose-400" />,
}

export interface NextEditPanelProps {
    suggestions: NextEditSuggestion[]
    activeIndex: number
    onSelect: (suggestion: NextEditSuggestion) => void
    onProposeEdit?: (suggestion: NextEditSuggestion) => void
    onDismiss: () => void
}

const NextEditPanel: React.FC<NextEditPanelProps> = ({
    suggestions,
    activeIndex,
    onSelect,
    onProposeEdit,
    onDismiss,
}) => {
    if (suggestions.length === 0) return null

    return (
        <div className="mx-3 mb-2 rounded-xl border border-black/[0.09] dark:border-white/[0.12] bg-white/95 dark:bg-[#1b1d2a] shadow-sm overflow-hidden shrink-0">
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 border-b border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.03]">
                <Lightbulb size={12} className="text-amber-500 shrink-0" />
                <span className="text-[11px] font-semibold text-[var(--ink)] dark:text-white">
                    Next-Edit Suggestions
                </span>
                <span className="text-[9.5px] font-mono text-[var(--ink-3)] dark:text-slate-400 ml-auto">
                    {suggestions.length} · Alt+N/P
                </span>
                <button
                    type="button"
                    onClick={onDismiss}
                    className="text-[10px] text-[var(--ink-3)] hover:text-[var(--ink)] dark:hover:text-white px-1.5 py-0.5 rounded"
                >
                    Dismiss
                </button>
            </div>

            <div className="max-h-32 overflow-y-auto divide-y divide-black/[0.04] dark:divide-white/[0.05]">
                {suggestions.map((s, i) => {
                    const basename = s.filePath.split(/[\\/]/).pop() || s.filePath
                    return (
                        <div
                            key={s.id}
                            onClick={() => onSelect(s)}
                            className={`group flex items-center gap-2 px-2.5 py-1.5 text-left cursor-pointer transition-colors ${
                                i === activeIndex
                                    ? 'bg-[#5b46e8]/10 dark:bg-[#7c5cff]/14 border-l-2 border-[#5b46e8] dark:border-[#a792ff]'
                                    : 'hover:bg-black/[0.025] dark:hover:bg-white/[0.04] border-l-2 border-transparent'
                            }`}
                        >
                            <span className="shrink-0">
                                {KIND_ICON[s.kind] || <FileText size={12} className="text-[var(--ink-3)]" />}
                            </span>
                            <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-1.5">
                                    <span className="text-[11px] font-mono font-medium text-[var(--ink)] dark:text-slate-100 truncate">
                                        {basename}
                                    </span>
                                    <span className="text-[9.5px] font-mono text-[var(--ink-3)] dark:text-slate-400 tabular-nums shrink-0">
                                        :{s.line}
                                    </span>
                                </div>
                                <div className="text-[10px] text-[var(--ink-3)] dark:text-slate-400 truncate">
                                    {s.reason}
                                </div>
                            </div>
                            {onProposeEdit && (
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation()
                                        onProposeEdit(s)
                                    }}
                                    className="opacity-0 group-hover:opacity-100 px-1.5 py-0.5 rounded-md bg-[#5b46e8]/10 dark:bg-[#7c5cff]/20 text-[#5b46e8] dark:text-[#a792ff] text-[10px] font-medium flex items-center gap-1 hover:bg-[#5b46e8] hover:text-white transition-all shrink-0"
                                    title="Jump here and propose edit"
                                >
                                    <Sparkles size={9.5} />
                                    <span>Propose</span>
                                </button>
                            )}
                        </div>
                    )
                })}
            </div>
        </div>
    )
}

export { NextEditPanel }
export default NextEditPanel
