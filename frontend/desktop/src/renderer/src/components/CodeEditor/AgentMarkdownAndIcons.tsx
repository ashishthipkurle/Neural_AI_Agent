import React, { useState, useEffect } from 'react'
import {
    Sparkles,
    CheckCircle2,
    AlertCircle,
    Copy,
    Check,
    FileCode2,
    FilePlus2,
    Eye,
    Search,
    FolderOpen,
    Terminal as TerminalIcon,
    ShieldCheck,
} from 'lucide-react'
import type { ToolCallItem } from './codeAgentTypes'
import { safeCopyToClipboard } from '../../lib/clipboard'

export function formatDuration(ms: number, compactSubSecond = false): string {
    if (!Number.isFinite(ms) || ms <= 0) return compactSubSecond ? '0.1s' : '0s'
    if (compactSubSecond && ms < 1000) return `${Math.max(0.1, ms / 1000).toFixed(1)}s`
    const totalSec = Math.max(0, Math.floor(ms / 1000))
    const mins = Math.floor(totalSec / 60)
    const secs = totalSec % 60
    if (mins > 0) return `${mins}m ${secs}s`
    return `${secs}s`
}

export const LiveElapsedTimer: React.FC<{
    startedAt?: number
    durationMs?: number
    isRunning?: boolean
    compactSubSecond?: boolean
    className?: string
}> = ({ startedAt, durationMs, isRunning, compactSubSecond = false, className = '' }) => {
    const [now, setNow] = useState(() => Date.now())

    useEffect(() => {
        if (!isRunning || !startedAt) return
        setNow(Date.now())
        const id = window.setInterval(() => setNow(Date.now()), 1000)
        return () => window.clearInterval(id)
    }, [isRunning, startedAt])

    const elapsed = !isRunning
        ? typeof durationMs === 'number'
            ? durationMs
            : 0
        : startedAt
        ? Math.max(0, now - startedAt)
        : durationMs ?? 0

    return (
        <span className={`font-mono tabular-nums ${className}`}>
            {formatDuration(elapsed, compactSubSecond)}
        </span>
    )
}

/** Antigravity 4-dot active step grid indicator */
export const ShilpiStepDots: React.FC<{ size?: number }> = React.memo(({ size = 13 }) => (
    <span
        className="inline-grid grid-cols-2 gap-[2px] items-center justify-center shrink-0"
        style={{ width: size, height: size, padding: 1.5 }}
        aria-hidden="true"
    >
        <span className="w-[3.5px] h-[3.5px] rounded-full bg-[#5b46e8] dark:bg-[#a792ff] shilpi-grid-dot-1" />
        <span className="w-[3.5px] h-[3.5px] rounded-full bg-[#5b46e8] dark:bg-[#a792ff] shilpi-grid-dot-2" />
        <span className="w-[3.5px] h-[3.5px] rounded-full bg-[#5b46e8] dark:bg-[#a792ff] shilpi-grid-dot-4" />
        <span className="w-[3.5px] h-[3.5px] rounded-full bg-[#5b46e8] dark:bg-[#a792ff] shilpi-grid-dot-3" />
    </span>
))

export function summarizeProcessActivity(tools: ToolCallItem[]): string {
    if (!tools || tools.length === 0) return 'Process timeline'
    const parts: string[] = []
    if (tools.some((t) => ['inspect_workspace', 'read_file', 'list_dir', 'grep_files'].includes(t.tool) && t.status !== 'error')) {
        parts.push('Checked workspace')
    }
    if (tools.some((t) => t.tool === 'vision' && t.status !== 'error')) {
        parts.push('inspected images')
    }
    if (tools.some((t) => t.tool === 'write_file' && t.label === 'Creating' && t.status === 'done')) {
        parts.push('created files')
    } else if (tools.some((t) => (t.tool === 'write_file' || t.tool === 'edit_file') && t.status === 'done')) {
        parts.push('edited files')
    } else if (tools.some((t) => t.tool === 'create_dir' && t.status === 'done')) {
        parts.push('created folders')
    }
    if (tools.some((t) => t.tool === 'verify')) {
        parts.push('checked syntax')
    }
    if (tools.some((t) => t.tool === 'run_command')) {
        parts.push('ran commands')
    }
    if (parts.length === 0) return `${tools.length} step${tools.length === 1 ? '' : 's'}`
    const joined = parts.join(', ')
    return joined.charAt(0).toUpperCase() + joined.slice(1)
}

/** Smooth 60fps orbital spinner (memoized so live event updates never reset CSS rotation). */
export const ShilpiSpinner: React.FC<{ size?: number; className?: string }> = React.memo(({ size = 14, className = '' }) => {
    const px = size % 2 === 0 ? size : size + 1
    return (
        <span
            className={`inline-flex items-center justify-center shrink-0 ${className}`}
            style={{ width: px, height: px }}
            aria-hidden="true"
        >
            <svg
                width={px}
                height={px}
                viewBox="0 0 24 24"
                fill="none"
                className="shilpi-spin-ring block"
            >
                <circle
                    cx="12"
                    cy="12"
                    r="9"
                    stroke="currentColor"
                    strokeOpacity="0.16"
                    strokeWidth="2.5"
                />
                <circle
                    cx="12"
                    cy="12"
                    r="9"
                    stroke="var(--brand)"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                    strokeDasharray="40 20"
                />
            </svg>
        </span>
    )
})

export function renderInlineMarkdown(
    text: string,
    onOpenFile?: (filePath: string) => void
): React.ReactNode[] {
    const tokens = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g)
    return tokens.map((tok, idx) => {
        if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
            return (
                <strong key={idx} className="font-semibold text-[var(--ink)] dark:text-white">
                    {tok.slice(2, -2)}
                </strong>
            )
        }
        if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
            const inner = tok.slice(1, -1)
            const looksLikeFile = /\.[a-zA-Z0-9]{1,8}$/.test(inner) && !inner.includes(' ')
            if (looksLikeFile && onOpenFile) {
                return (
                    <button
                        key={idx}
                        type="button"
                        onClick={() => onOpenFile(inner)}
                        className="px-1.5 py-0.5 mx-0.5 rounded-md bg-[#5b46e8]/[0.08] dark:bg-white/[0.08] hover:bg-[#5b46e8]/[0.16] text-[#4c38d4] dark:text-indigo-300 font-mono text-[11px] transition-colors break-words [overflow-wrap:anywhere] max-w-full text-left"
                        title={`Open ${inner}`}
                    >
                        {inner}
                    </button>
                )
            }
            return (
                <code
                    key={idx}
                    className="px-1.5 py-0.5 mx-0.5 rounded-md bg-black/[0.05] dark:bg-white/[0.08] text-[#4b495d] dark:text-amber-300 font-mono text-[11px] break-words [overflow-wrap:anywhere]"
                >
                    {inner}
                </code>
            )
        }
        return <React.Fragment key={idx}>{tok}</React.Fragment>
    })
}

export const MarkdownContent: React.FC<{
    content: string
    onOpenFile?: (filePath: string) => void
    onApplyCodeBlock?: (code: string) => void
}> = React.memo(({ content, onOpenFile, onApplyCodeBlock }) => {
    const [copiedBlock, setCopiedBlock] = useState<number | null>(null)
    if (!content) return null

    const segments: Array<{ kind: 'text' | 'code'; lang?: string; body: string }> = []
    const fenceRe = /```([a-zA-Z0-9_+-]*)\r?\n([\s\S]*?)```/g
    let lastIdx = 0
    let match: RegExpExecArray | null
    while ((match = fenceRe.exec(content)) !== null) {
        if (match.index > lastIdx) {
            segments.push({ kind: 'text', body: content.slice(lastIdx, match.index) })
        }
        segments.push({ kind: 'code', lang: match[1] || 'text', body: match[2].replace(/\n$/, '') })
        lastIdx = fenceRe.lastIndex
    }
    if (lastIdx < content.length) {
        segments.push({ kind: 'text', body: content.slice(lastIdx) })
    }

    return (
        <div className="flex flex-col gap-1.5 text-[12.5px] leading-[1.6] text-[var(--ink)] dark:text-slate-200 select-text min-w-0 max-w-full break-words [overflow-wrap:anywhere]">
            {segments.map((seg, sIdx) => {
                if (seg.kind === 'code') {
                    const langLow = (seg.lang || 'text').toLowerCase()
                    const isOutputBlock = ['text', 'txt', 'output', 'console', 'log', 'stderr', 'stdout', 'terminal', 'shell', 'bash', 'sh', 'cmd', 'powershell', 'ps1'].includes(langLow)
                        || /\b(?:fatal error|compilation terminated|exited with code|traceback)\b/i.test(seg.body)
                    return (
                        <div
                            key={sIdx}
                            className="rounded-xl border border-black/[0.08] dark:border-white/10 bg-[#171823] text-slate-100 overflow-hidden my-1 min-w-0 max-w-full"
                        >
                            <div className="flex items-center justify-between px-2.5 py-1 bg-white/[0.04] border-b border-white/[0.08] text-[10px] font-mono text-slate-400">
                                <span>{seg.lang || 'code'}</span>
                                <div className="flex items-center gap-1.5">
                                    {onApplyCodeBlock && !isOutputBlock && (
                                        <button
                                            type="button"
                                            onClick={() => onApplyCodeBlock(seg.body)}
                                            className="px-1.5 py-0.5 rounded bg-indigo-500/25 hover:bg-indigo-500/40 text-indigo-200 transition-colors"
                                        >
                                            Apply
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => {
                                            void safeCopyToClipboard(seg.body)
                                            setCopiedBlock(sIdx)
                                            setTimeout(() => setCopiedBlock(null), 1500)
                                        }}
                                        className="p-0.5 hover:text-white transition-colors"
                                        title="Copy code"
                                    >
                                        {copiedBlock === sIdx ? <Check size={11} className="text-emerald-400" /> : <Copy size={11} />}
                                    </button>
                                </div>
                            </div>
                            <pre className="p-2.5 text-[11px] font-mono overflow-x-auto max-h-56 leading-snug whitespace-pre">
                                {seg.body}
                            </pre>
                        </div>
                    )
                }

                const lines = seg.body.split(/\r?\n/)
                return (
                    <div key={sIdx} className="flex flex-col gap-1 min-w-0">
                        {lines.map((rawLine, lIdx) => {
                            const line = rawLine.trimEnd()
                            if (!line.trim()) return <div key={lIdx} className="h-0.5" />
                            const headingMatch = line.match(/^(#{1,3})\s+(.+)$/)
                            if (headingMatch) {
                                return (
                                    <div key={lIdx} className="font-semibold text-[12.5px] text-[var(--ink)] dark:text-white mt-0.5 break-words [overflow-wrap:anywhere]">
                                        {renderInlineMarkdown(headingMatch[2], onOpenFile)}
                                    </div>
                                )
                            }
                            const bulletMatch = line.match(/^\s*[-*•]\s+(.+)$/)
                            if (bulletMatch) {
                                return (
                                    <div key={lIdx} className="flex items-start gap-2 pl-0.5 min-w-0">
                                        <span className="w-1 h-1 rounded-full bg-[var(--ink-3)] dark:bg-slate-400 mt-[8px] shrink-0" />
                                        <span className="flex-1 min-w-0 break-words [overflow-wrap:anywhere]">{renderInlineMarkdown(bulletMatch[1], onOpenFile)}</span>
                                    </div>
                                )
                            }
                            const numMatch = line.match(/^\s*(\d+\.)\s+(.+)$/)
                            if (numMatch) {
                                return (
                                    <div key={lIdx} className="flex items-start gap-1.5 pl-0.5 min-w-0">
                                        <span className="font-mono text-[11px] text-[var(--ink-3)] shrink-0 mt-0.5">{numMatch[1]}</span>
                                        <span className="flex-1 min-w-0 break-words [overflow-wrap:anywhere]">{renderInlineMarkdown(numMatch[2], onOpenFile)}</span>
                                    </div>
                                )
                            }
                            return <div key={lIdx} className="min-w-0 break-words [overflow-wrap:anywhere]">{renderInlineMarkdown(line, onOpenFile)}</div>
                        })}
                    </div>
                )
            })}
        </div>
    )
})

export function toolIcon(item: ToolCallItem, turnIsWorking = true) {
    if (item.status === 'running' && turnIsWorking) {
        return <ShilpiSpinner size={12} className="text-[var(--brand)]" />
    }
    if (item.status === 'error' || (item.status === 'running' && !turnIsWorking)) {
        return <AlertCircle size={12} className="text-[var(--warn)] shrink-0" />
    }
    switch (item.tool) {
        case 'inspect_workspace':
            return <FolderOpen size={12} className="text-[#5b46e8] dark:text-[#9a82ff] shrink-0" />
        case 'vision':
            return <Eye size={12} className="text-fuchsia-600 dark:text-fuchsia-400 shrink-0" />
        case 'read_file':
            return <Eye size={12} className="text-sky-600 dark:text-sky-400 shrink-0" />
        case 'write_file':
            return <FilePlus2 size={12} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
        case 'generate':
            return <Sparkles size={12} className="text-[#5b46e8] dark:text-[#9a82ff] shrink-0" />
        case 'edit_file':
            return <FileCode2 size={12} className="text-indigo-600 dark:text-indigo-400 shrink-0" />
        case 'grep_files':
            return <Search size={12} className="text-violet-600 dark:text-violet-400 shrink-0" />
        case 'list_dir':
            return <FolderOpen size={12} className="text-amber-600 dark:text-amber-400 shrink-0" />
        case 'run_command':
            return <TerminalIcon size={12} className="text-slate-600 dark:text-slate-300 shrink-0" />
        case 'verify':
            return <ShieldCheck size={12} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
        default:
            return <CheckCircle2 size={12} className="text-emerald-600 shrink-0" />
    }
}
