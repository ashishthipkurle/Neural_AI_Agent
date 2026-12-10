/**
 * Phase B — Inline Edit Widget (Cmd+K / Ctrl+K)
 *
 * When the user selects code (or presses Cmd+K anywhere in an editable file),
 * a compact floating widget anchors near the cursor. User types an instruction,
 * sees a streamed diff preview inside Monaco, and clicks Accept or Discard.
 */
import React, { useState, useRef, useEffect, useCallback } from 'react'
import { Sparkles, X, Loader2, Check, RotateCcw, AlertCircle } from 'lucide-react'

export type InlineEditStatus = 'input' | 'generating' | 'streaming' | 'preview' | 'error' | 'idle'

export interface InlineEditRequest {
    filePath: string
    originalCode: string
    instruction: string
    selectionRange: {
        startLine: number
        startCol: number
        endLine: number
        endCol: number
    }
}

export interface InlineEditResult {
    newCode: string
    explanation?: string
}

export interface InlineEditWidgetProps {
    visible: boolean
    status: InlineEditStatus
    filePath: string
    selectedCode: string
    initialInstruction?: string
    generatedCode?: string
    explanation?: string
    errorMessage?: string
    onSubmit: (instruction: string) => void
    onAccept: () => void
    onReject: () => void
    onClose: () => void
    style?: React.CSSProperties
}

const InlineEditWidget: React.FC<InlineEditWidgetProps> = ({
    visible,
    status,
    filePath,
    selectedCode,
    initialInstruction = '',
    generatedCode,
    explanation,
    errorMessage,
    onSubmit,
    onAccept,
    onReject,
    onClose,
    style,
}) => {
    const [instruction, setInstruction] = useState(initialInstruction)
    const inputRef = useRef<HTMLInputElement>(null)

    useEffect(() => {
        if (visible && status === 'input') {
            setInstruction(initialInstruction)
            setTimeout(() => {
                inputRef.current?.focus()
                inputRef.current?.select()
            }, 40)
        }
    }, [visible, status, initialInstruction])

    useEffect(() => {
        if (!visible) setInstruction('')
    }, [visible])

    useEffect(() => {
        if (!visible) return
        const onWindowKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault()
                if (status === 'preview' || status === 'streaming') {
                    onReject()
                } else {
                    onClose()
                }
            } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && status === 'preview') {
                e.preventDefault()
                onAccept()
            }
        }
        window.addEventListener('keydown', onWindowKey)
        return () => window.removeEventListener('keydown', onWindowKey)
    }, [visible, status, onAccept, onReject, onClose])

    const handleKeyDown = useCallback(
        (e: React.KeyboardEvent) => {
            if (e.key === 'Enter' && !e.shiftKey && instruction.trim()) {
                e.preventDefault()
                onSubmit(instruction.trim())
            } else if (e.key === 'Escape') {
                e.preventDefault()
                onClose()
            }
        },
        [instruction, onSubmit, onClose]
    )

    if (!visible) return null

    const fileName = filePath.split(/[\\/]/).pop() || filePath
    const lineCount = selectedCode ? selectedCode.split('\n').length : 1
    const streamedLines = generatedCode ? generatedCode.split('\n').length : 0

    return (
        <div
            className="inline-edit-widget z-40 rounded-xl border border-black/[0.12] dark:border-white/[0.14] bg-white/95 dark:bg-[#191b27]/95 backdrop-blur-md shadow-2xl overflow-hidden"
            style={{
                width: 470,
                maxWidth: 'calc(100% - 24px)',
                ...style,
            }}
        >
            {/* Header */}
            <div className="flex items-center gap-2 px-3 py-1.5 border-b border-black/[0.06] dark:border-white/[0.08] bg-black/[0.015] dark:bg-white/[0.025]">
                <Sparkles size={12} className="text-[#5b46e8] dark:text-[#a792ff] shrink-0" />
                <span className="text-[11px] font-semibold text-[var(--ink)] dark:text-white truncate">
                    Inline Edit — {fileName}
                </span>
                <span className="ml-auto text-[10px] text-[var(--ink-3)] dark:text-slate-400 font-mono shrink-0">
                    {lineCount} line{lineCount !== 1 ? 's' : ''}
                </span>
                <button
                    type="button"
                    onClick={() => (status === 'preview' || status === 'streaming' ? onReject() : onClose())}
                    className="p-0.5 rounded hover:bg-black/5 dark:hover:bg-white/10 text-[var(--ink-3)]"
                    title="Close (Esc)"
                >
                    <X size={12} />
                </button>
            </div>

            {/* Input mode */}
            {(status === 'input' || status === 'error') && (
                <div>
                    {status === 'error' && errorMessage && (
                        <div className="px-3 py-1.5 bg-rose-500/[0.08] border-b border-rose-500/20 flex items-center gap-1.5 text-[11px] text-rose-600 dark:text-rose-400">
                            <AlertCircle size={12} className="shrink-0" />
                            <span className="truncate">{errorMessage}</span>
                        </div>
                    )}
                    <div className="flex items-center gap-2 px-3 py-2">
                        <input
                            ref={inputRef}
                            type="text"
                            value={instruction}
                            onChange={(e) => setInstruction(e.target.value)}
                            onKeyDown={handleKeyDown}
                            placeholder="Describe the edit… (e.g., 'add validation', 'convert to async')"
                            className="flex-1 text-[12px] bg-transparent outline-none text-[var(--ink)] dark:text-slate-100 placeholder:text-[var(--ink-3)]"
                        />
                        <button
                            type="button"
                            onClick={() => instruction.trim() && onSubmit(instruction.trim())}
                            disabled={!instruction.trim()}
                            className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-[#5b46e8] text-white hover:bg-[#4c38d4] disabled:opacity-40 disabled:cursor-not-allowed transition-colors shrink-0"
                        >
                            Generate
                        </button>
                    </div>
                </div>
            )}

            {/* Generating / Streaming */}
            {(status === 'generating' || status === 'streaming') && (
                <div>
                    <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                        <div className="flex items-center gap-2 min-w-0">
                            <Loader2 size={13} className="animate-spin text-[#5b46e8] dark:text-[#a792ff] shrink-0" />
                            <span className="text-[11.5px] text-[var(--ink-2)] dark:text-slate-300 truncate">
                                {status === 'streaming'
                                    ? `Streaming edit (${streamedLines} line${streamedLines !== 1 ? 's' : ''})…`
                                    : 'Generating edit…'}
                            </span>
                        </div>
                        <button
                            type="button"
                            onClick={onReject}
                            className="px-2 py-0.5 rounded-md text-[10.5px] text-[var(--ink-3)] hover:text-rose-500 hover:bg-black/5 dark:hover:bg-white/10"
                        >
                            Cancel
                        </button>
                    </div>
                    {status === 'streaming' && generatedCode && (
                        <pre className="mx-3 mb-2.5 max-h-40 overflow-auto rounded-lg border border-black/[0.08] dark:border-white/[0.1] bg-black/[0.02] dark:bg-black/25 p-2 text-[11px] font-mono leading-relaxed text-emerald-700 dark:text-emerald-300">
                            {generatedCode}
                        </pre>
                    )}
                </div>
            )}

            {/* Preview mode */}
            {status === 'preview' && (
                <div>
                    {explanation && (
                        <div className="px-3 py-1.5 text-[11px] text-[var(--ink-2)] dark:text-slate-300 border-b border-black/[0.05] dark:border-white/[0.06] truncate">
                            {explanation}
                        </div>
                    )}
                    <div className="max-h-52 overflow-auto border-b border-black/[0.06] dark:border-white/[0.08] bg-black/[0.015] dark:bg-black/25 font-mono text-[11px] leading-[1.45]">
                        {selectedCode.trim() && (
                            <div className="px-2.5 py-1.5 bg-rose-500/[0.07] dark:bg-rose-500/[0.12] border-l-2 border-rose-500/70">
                                {selectedCode.split('\n').map((ln, idx) => (
                                    <div key={`orig-${idx}`} className="text-rose-700 dark:text-rose-300 whitespace-pre-wrap break-all">
                                        <span className="select-none opacity-60 mr-1.5">-</span>{ln}
                                    </div>
                                ))}
                            </div>
                        )}
                        {generatedCode !== undefined && (
                            <div className="px-2.5 py-1.5 bg-emerald-500/[0.07] dark:bg-emerald-500/[0.12] border-l-2 border-emerald-500/70">
                                {generatedCode.split('\n').map((ln, idx) => (
                                    <div key={`new-${idx}`} className="text-emerald-700 dark:text-emerald-300 whitespace-pre-wrap break-all">
                                        <span className="select-none opacity-60 mr-1.5">+</span>{ln}
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                    <div className="flex items-center justify-between gap-2 px-3 py-2">
                        <span className="text-[10px] text-[var(--ink-3)] dark:text-slate-400">
                            <kbd className="px-1 py-0.5 rounded bg-black/5 dark:bg-white/10 font-mono">Ctrl+Enter</kbd> accept ·{' '}
                            <kbd className="px-1 py-0.5 rounded bg-black/5 dark:bg-white/10 font-mono">Esc</kbd> discard
                        </span>
                        <div className="flex items-center gap-1.5">
                            <button
                                type="button"
                                onClick={onReject}
                                className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium text-[var(--ink-2)] dark:text-slate-300 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                            >
                                <RotateCcw size={11} />
                                Discard
                            </button>
                            <button
                                type="button"
                                onClick={onAccept}
                                className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-emerald-600 text-white hover:bg-emerald-700 transition-colors"
                            >
                                <Check size={11} />
                                Accept
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Keyboard shortcut hint */}
            {status === 'input' && (
                <div className="px-3 py-1 text-[9.5px] text-[var(--ink-3)] dark:text-slate-400 border-t border-black/[0.05] dark:border-white/[0.06] flex items-center gap-3 select-none">
                    <span>
                        <kbd className="px-1 py-0.5 rounded bg-black/5 dark:bg-white/10 font-mono">Enter</kbd> to generate
                    </span>
                    <span>
                        <kbd className="px-1 py-0.5 rounded bg-black/5 dark:bg-white/10 font-mono">Esc</kbd> to close
                    </span>
                </div>
            )}
        </div>
    )
}

export { InlineEditWidget }
export default InlineEditWidget
