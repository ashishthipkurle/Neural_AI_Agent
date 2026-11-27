import React, { useState, useEffect, useRef } from 'react'
import {
    Sparkles,
    Send,
    Square,
    CheckCircle2,
    Circle,
    RotateCcw,
    Check,
    AlertCircle,
    ChevronDown,
    ChevronRight,
    ChevronUp,
    Copy,
    FileText,
    FileCode2,
    FilePlus2,
    FileDiff,
    Eye,
    Search,
    FolderOpen,
    Terminal as TerminalIcon,
    ShieldCheck,
    Plus,
    MessageSquare,
    Trash2,
    X,
    CornerUpLeft,
    ImagePlus,
    Paperclip,
    Upload
} from 'lucide-react'
import {
    AgentStatus,
    ModelOption,
    AVAILABLE_MODELS,
    TimelineEntry,
    PlanStep,
    AgentChatSession,
    ToolCallItem,
    ImageAttachment,
    ContextFileAttachment,
    PendingCommandApproval
} from './codeAgentTypes'
import type { PatchEntry } from './editor-core/types'
import { safeCopyToClipboard } from '../../lib/clipboard'
import {
    getActiveHtml5DragItem,
    setActiveHtml5DragItem,
    subscribeWorkspaceDragState,
    subscribeWorkspaceFileDrop,
    type WorkspaceDragItem,
} from './workspaceDrag'

export interface SendMessageAttachments {
    images?: ImageAttachment[]
    files?: ContextFileAttachment[]
    modelOverride?: string
}

interface AgentPanelProps {
    status: AgentStatus
    timeline: TimelineEntry[]
    currentFilePath: string | null
    openFiles: string[]
    openFileContents?: Record<string, string>
    workspaceRoot?: string | null
    selectedModel: string
    availableModels?: ModelOption[]
    modelsLoading?: boolean
    onRefreshModels?: () => void
    onSelectModel: (modelId: string) => void
    onSendMessage: (text: string, attachments?: SendMessageAttachments) => void
    onRedoMessage?: (userMessageId: string) => void
    onStopAgent: () => void
    onNewChat: () => void
    onKeepChanges: () => void
    onUndoChanges: () => void
    onAcceptFile?: (filePath: string) => void
    onRejectFile?: (filePath: string) => void
    onReviewChanges?: (filePath?: string) => void
    onOpenFile?: (filePath: string) => void
    pendingPatches?: PatchEntry[]
    pendingCommandApproval?: PendingCommandApproval | null
    onCommandDecision?: (approvalId: string, decision: 'allow' | 'always' | 'reject') => void
    onApplyCodeBlock?: (code: string) => void
    askBeforeEditing: boolean
    onToggleAskBeforeEditing: (val: boolean) => void
    onApprovePlan?: () => void
    pendingPlan?: PlanStep[]
    sessions?: AgentChatSession[]
    activeSessionId?: string
    onSelectSession?: (sessionId: string) => void
    onDeleteSession?: (sessionId: string) => void
    onRenameSession?: (sessionId: string, newTitle: string) => void
}

function formatDuration(ms: number, compactSubSecond = false): string {
    if (!Number.isFinite(ms) || ms <= 0) return compactSubSecond ? '0.1s' : '0s'
    if (compactSubSecond && ms < 1000) return `${Math.max(0.1, ms / 1000).toFixed(1)}s`
    const totalSec = Math.max(0, Math.floor(ms / 1000))
    const mins = Math.floor(totalSec / 60)
    const secs = totalSec % 60
    if (mins > 0) return `${mins}m ${secs}s`
    return `${secs}s`
}

const LiveElapsedTimer: React.FC<{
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

    const elapsed =
        typeof durationMs === 'number' && !isRunning
            ? durationMs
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
const ShilpiStepDots: React.FC<{ size?: number }> = React.memo(({ size = 13 }) => (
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

function summarizeProcessActivity(tools: ToolCallItem[]): string {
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
const ShilpiSpinner: React.FC<{ size?: number; className?: string }> = React.memo(({ size = 14, className = '' }) => {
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

function renderInlineMarkdown(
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
                        className="px-1.5 py-0.5 mx-0.5 rounded-md bg-[#5b46e8]/[0.08] dark:bg-white/[0.08] hover:bg-[#5b46e8]/[0.16] text-[#4c38d4] dark:text-indigo-300 font-mono text-[11px] transition-colors"
                        title={`Open ${inner}`}
                    >
                        {inner}
                    </button>
                )
            }
            return (
                <code
                    key={idx}
                    className="px-1.5 py-0.5 mx-0.5 rounded-md bg-black/[0.05] dark:bg-white/[0.08] text-[#4b495d] dark:text-amber-300 font-mono text-[11px]"
                >
                    {inner}
                </code>
            )
        }
        return <React.Fragment key={idx}>{tok}</React.Fragment>
    })
}

const MarkdownContent: React.FC<{
    content: string
    onOpenFile?: (filePath: string) => void
    onApplyCodeBlock?: (code: string) => void
}> = ({ content, onOpenFile, onApplyCodeBlock }) => {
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
        <div className="flex flex-col gap-1.5 text-[12.5px] leading-[1.6] text-[var(--ink)] dark:text-slate-200 select-text">
            {segments.map((seg, sIdx) => {
                if (seg.kind === 'code') {
                    const langLow = (seg.lang || 'text').toLowerCase()
                    const isOutputBlock = ['text', 'txt', 'output', 'console', 'log', 'stderr', 'stdout', 'terminal', 'shell', 'bash', 'sh', 'cmd', 'powershell', 'ps1'].includes(langLow)
                        || /\b(?:fatal error|compilation terminated|exited with code|traceback)\b/i.test(seg.body)
                    return (
                        <div
                            key={sIdx}
                            className="rounded-xl border border-black/[0.08] dark:border-white/10 bg-[#171823] text-slate-100 overflow-hidden my-1"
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
                    <div key={sIdx} className="flex flex-col gap-1">
                        {lines.map((rawLine, lIdx) => {
                            const line = rawLine.trimEnd()
                            if (!line.trim()) return <div key={lIdx} className="h-0.5" />
                            const headingMatch = line.match(/^(#{1,3})\s+(.+)$/)
                            if (headingMatch) {
                                return (
                                    <div key={lIdx} className="font-semibold text-[12.5px] text-[var(--ink)] dark:text-white mt-0.5">
                                        {renderInlineMarkdown(headingMatch[2], onOpenFile)}
                                    </div>
                                )
                            }
                            const bulletMatch = line.match(/^\s*[-*•]\s+(.+)$/)
                            if (bulletMatch) {
                                return (
                                    <div key={lIdx} className="flex items-start gap-2 pl-0.5">
                                        <span className="w-1 h-1 rounded-full bg-[var(--ink-3)] dark:bg-slate-400 mt-[8px] shrink-0" />
                                        <span className="flex-1 min-w-0">{renderInlineMarkdown(bulletMatch[1], onOpenFile)}</span>
                                    </div>
                                )
                            }
                            const numMatch = line.match(/^\s*(\d+\.)\s+(.+)$/)
                            if (numMatch) {
                                return (
                                    <div key={lIdx} className="flex items-start gap-1.5 pl-0.5">
                                        <span className="font-mono text-[11px] text-[var(--ink-3)] shrink-0 mt-0.5">{numMatch[1]}</span>
                                        <span className="flex-1 min-w-0">{renderInlineMarkdown(numMatch[2], onOpenFile)}</span>
                                    </div>
                                )
                            }
                            return <div key={lIdx}>{renderInlineMarkdown(line, onOpenFile)}</div>
                        })}
                    </div>
                )
            })}
        </div>
    )
}

function toolIcon(item: ToolCallItem) {
    if (item.status === 'running') {
        return <ShilpiSpinner size={12} className="text-[var(--brand)]" />
    }
    if (item.status === 'error') {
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

export const AgentPanel: React.FC<AgentPanelProps> = ({
    status,
    timeline,
    currentFilePath,
    openFiles,
    openFileContents,
    workspaceRoot,
    selectedModel,
    availableModels,
    modelsLoading = false,
    onRefreshModels,
    onSelectModel,
    onSendMessage,
    onRedoMessage,
    onStopAgent,
    onNewChat,
    onKeepChanges,
    onUndoChanges,
    onAcceptFile,
    onRejectFile,
    onReviewChanges,
    onOpenFile,
    pendingPatches = [],
    pendingCommandApproval = null,
    onCommandDecision,
    onApplyCodeBlock,
    askBeforeEditing,
    onToggleAskBeforeEditing,
    onApprovePlan,
    sessions,
    activeSessionId,
    onSelectSession,
    onDeleteSession,
}) => {
    const [input, setInput] = useState('')
    const [pendingImages, setPendingImages] = useState<ImageAttachment[]>([])
    const [pendingFiles, setPendingFiles] = useState<ContextFileAttachment[]>([])
    const [showContextMenu, setShowContextMenu] = useState(false)
    const [workspaceFileList, setWorkspaceFileList] = useState<Array<{ name: string; relativePath: string; absolutePath: string }>>([])
    const [contextSearch, setContextSearch] = useState('')
    const [isDraggingOver, setIsDraggingOver] = useState(false)
    const [draggingLabel, setDraggingLabel] = useState<string>('')
    const [lightboxUrl, setLightboxUrl] = useState<string | null>(null)
    const [copiedIndex, setCopiedIndex] = useState<number | null>(null)
    const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null)
    const [showTechnicalDetails, setShowTechnicalDetails] = useState<Record<string, boolean>>({})
    const [expandedProcesses, setExpandedProcesses] = useState<Record<string, boolean>>({})
    const [expandedToolIds, setExpandedToolIds] = useState<Record<string, boolean>>({})
    const [expandedThoughts, setExpandedThoughts] = useState<Record<string, boolean>>({})
    const [expandedTurnFiles, setExpandedTurnFiles] = useState<Record<string, boolean>>({})
    const [changesTrayOpen, setChangesTrayOpen] = useState(true)
    const [showSessionDropdown, setShowSessionDropdown] = useState(false)
    const [customModelMode, setCustomModelMode] = useState(false)
    const [customModelInput, setCustomModelInput] = useState('')
    const sessionDropdownRef = useRef<HTMLDivElement>(null)
    const contextMenuRef = useRef<HTMLDivElement>(null)
    const imageInputRef = useRef<HTMLInputElement>(null)
    const fileInputRef = useRef<HTMLInputElement>(null)
    const composerInputRef = useRef<HTMLTextAreaElement>(null)
    const timelineEndRef = useRef<HTMLDivElement>(null)

    const autoModelOption: ModelOption = AVAILABLE_MODELS.find((m) => m.id === 'auto') || {
        id: 'auto',
        name: 'Auto (Smart Route)',
        tag: 'local',
        capacity: 'Best working model',
    }
    const modelOptions = availableModels && availableModels.length > 0 ? availableModels : [autoModelOption]
    const readyModels = modelOptions.filter(
        (m) => m.id !== 'auto' && !m.heavy && m.available !== false && !m.retired && !m.visionOnly
    )
    const heavyModels = modelOptions.filter(
        (m) => m.id !== 'auto' && m.heavy && m.available !== false && !m.retired && !m.visionOnly
    )
    const hasStrongerReadyModel = readyModels.some(
        (m) => !/phi3|phi-3|1\.5b|0\.5b|1\.3b|tiny/i.test(m.id)
    )
    const hasCustomSelected = !modelOptions.some((m) => m.id === selectedModel)
    const activeModel = modelOptions.find((m) => m.id === selectedModel) || {
        id: selectedModel,
        name: selectedModel,
        tag: 'local' as const,
        capacity: 'Custom',
    }
    const activeSession = (sessions && sessions.find((s) => s.id === activeSessionId)) || (sessions && sessions[0])
    const isBusy = status === 'planning' || status === 'coding'

    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (sessionDropdownRef.current && !sessionDropdownRef.current.contains(e.target as Node)) {
                setShowSessionDropdown(false)
            }
            if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
                setShowContextMenu(false)
            }
        }
        document.addEventListener('mousedown', handleClickOutside)
        return () => document.removeEventListener('mousedown', handleClickOutside)
    }, [])

    useEffect(() => {
        if (!showContextMenu || !workspaceRoot) return
        let cancelled = false
        window.electronAPI?.fs
            ?.listFilesRecursive(workspaceRoot, 3)
            .then((items) => {
                if (cancelled || !Array.isArray(items)) return
                setWorkspaceFileList(
                    items
                        .filter((it) => !it.isDirectory)
                        .slice(0, 60)
                        .map((it) => ({
                            name: it.name,
                            relativePath: it.relativePath || it.name,
                            absolutePath: it.absolutePath,
                        }))
                )
            })
            .catch(() => {})
        return () => {
            cancelled = true
        }
    }, [showContextMenu, workspaceRoot])

    useEffect(() => {
        timelineEndRef.current?.scrollIntoView({ behavior: 'smooth' })
    }, [timeline])

    const addImageFiles = (files: FileList | File[]) => {
        Array.from(files).forEach((file) => {
            if (!file.type.startsWith('image/')) return
            const reader = new FileReader()
            reader.onload = (ev) => {
                const dataUrl = String(ev.target?.result || '')
                const commaIdx = dataUrl.indexOf(',')
                const dataBase64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl
                if (!dataBase64) return
                setPendingImages((prev) => [
                    ...prev.slice(-5),
                    {
                        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                        name: file.name || 'image.png',
                        mimeType: file.type || 'image/png',
                        dataBase64,
                        previewUrl: dataUrl,
                    },
                ])
            }
            reader.readAsDataURL(file)
        })
    }

    const addUploadedFiles = (files: FileList | File[]) => {
        Array.from(files).forEach((file) => {
            if (file.type.startsWith('image/')) {
                addImageFiles([file])
                return
            }
            if (file.size > 512 * 1024) return
            const reader = new FileReader()
            reader.onload = (ev) => {
                const text = String(ev.target?.result || '')
                const rel = file.name || 'attached.txt'
                setPendingFiles((prev) => {
                    if (prev.some((p) => p.path === rel)) return prev
                    return [
                        ...prev,
                        {
                            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                            path: rel,
                            name: rel,
                            content: text,
                            source: 'upload',
                        },
                    ]
                })
            }
            reader.readAsText(file)
        })
    }

    const normPathKey = (p: string) => p.replace(/\\/g, '/').toLowerCase()

    const findOpenFileContent = (filePath: string): string | undefined => {
        if (!openFileContents) return undefined
        if (filePath in openFileContents) return openFileContents[filePath]
        const target = normPathKey(filePath)
        for (const [k, v] of Object.entries(openFileContents)) {
            if (normPathKey(k) === target) return v
        }
        return undefined
    }

    const attachWorkspaceFile = async (filePath: string) => {
        const cleanName = filePath.split(/[\\/]/).pop() || filePath
        const targetNorm = normPathKey(filePath)
        if (pendingFiles.some((f) => normPathKey(f.path) === targetNorm)) {
            setShowContextMenu(false)
            return
        }
        let content = findOpenFileContent(filePath) ?? ''
        if (!content && window.electronAPI?.fs?.readFile) {
            try {
                content = await window.electronAPI.fs.readFile(filePath)
            } catch {
                content = ''
            }
        }
        setPendingFiles((prev) => {
            if (prev.some((f) => normPathKey(f.path) === targetNorm)) return prev
            return [
                ...prev,
                {
                    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                    path: filePath,
                    name: cleanName,
                    content,
                    source: 'workspace',
                },
            ]
        })
        setShowContextMenu(false)
    }

    const attachWorkspaceFolder = async (dirPath: string) => {
        if (!window.electronAPI?.fs?.listFilesRecursive) {
            await attachWorkspaceFile(dirPath)
            return
        }
        try {
            const items = await window.electronAPI.fs.listFilesRecursive(dirPath, 2)
            const files = (Array.isArray(items) ? items : [])
                .filter((it) => !it.isDirectory && it.absolutePath)
                .slice(0, 8)
            for (const it of files) {
                await attachWorkspaceFile(it.absolutePath)
            }
        } catch {
            // ignore folder listing error
        }
    }

    const handleDroppedWorkspaceItem = async (item: WorkspaceDragItem) => {
        if (!item?.path) return
        if (item.type === 'directory') {
            await attachWorkspaceFolder(item.path)
        } else if (/\.(png|jpe?g|gif|webp|bmp)$/i.test(item.name || item.path)) {
            await attachWorkspaceFile(item.path)
        } else {
            await attachWorkspaceFile(item.path)
        }
        setTimeout(() => composerInputRef.current?.focus(), 20)
    }

    const handleDroppedWorkspaceItemRef = useRef(handleDroppedWorkspaceItem)
    handleDroppedWorkspaceItemRef.current = handleDroppedWorkspaceItem

    useEffect(() => {
        const unsubState = subscribeWorkspaceDragState((st) => {
            setIsDraggingOver(st.active && st.overDropzone)
            setDraggingLabel(st.active && st.overDropzone && st.item ? st.item.name : '')
        })
        const unsubDrop = subscribeWorkspaceFileDrop((item) => {
            setIsDraggingOver(false)
            setDraggingLabel('')
            void handleDroppedWorkspaceItemRef.current(item)
        })
        return () => {
            unsubState()
            unsubDrop()
        }
    }, [])

    const isFileDropEvent = (e: React.DragEvent): boolean => {
        if (getActiveHtml5DragItem()) return true
        const types = Array.from(e.dataTransfer?.types || []).map((t) => t.toLowerCase())
        return (
            types.includes('application/x-shilpi-file') ||
            types.includes('files') ||
            types.includes('text/uri-list')
        )
    }

    const handleComposerDrop = async (e: React.DragEvent) => {
        const shilpiPayload = e.dataTransfer?.getData('application/x-shilpi-file')
        if (shilpiPayload) {
            e.preventDefault()
            e.stopPropagation()
            setIsDraggingOver(false)
            setDraggingLabel('')
            setActiveHtml5DragItem(null)
            try {
                const parsed = JSON.parse(shilpiPayload)
                if (parsed?.path) {
                    await handleDroppedWorkspaceItem(parsed)
                }
            } catch {
                // fallback handled below
            }
            return
        }

        const activeDrag = getActiveHtml5DragItem()
        if (activeDrag) {
            e.preventDefault()
            e.stopPropagation()
            setIsDraggingOver(false)
            setDraggingLabel('')
            setActiveHtml5DragItem(null)
            await handleDroppedWorkspaceItem(activeDrag)
            return
        }

        if (e.dataTransfer?.files?.length) {
            e.preventDefault()
            e.stopPropagation()
            setIsDraggingOver(false)
            setDraggingLabel('')
            const droppedFiles = Array.from(e.dataTransfer.files)
            const imageFiles: File[] = []
            const nonImageFiles: File[] = []
            for (const f of droppedFiles) {
                if (f.type.startsWith('image/')) {
                    imageFiles.push(f)
                } else {
                    nonImageFiles.push(f)
                }
            }
            if (imageFiles.length > 0) addImageFiles(imageFiles)
            for (const f of nonImageFiles) {
                const diskPath = (f as any)?.path
                if (typeof diskPath === 'string' && diskPath.trim()) {
                    await attachWorkspaceFile(diskPath.trim())
                } else {
                    addUploadedFiles([f])
                }
            }
            setTimeout(() => composerInputRef.current?.focus(), 20)
            return
        }

        const uriList = e.dataTransfer?.getData('text/uri-list') || ''
        if (uriList.trim()) {
            e.preventDefault()
            e.stopPropagation()
            setIsDraggingOver(false)
            setDraggingLabel('')
            const firstUri = uriList.split(/\r?\n/).find((l) => l && !l.startsWith('#')) || ''
            const decoded = decodeURIComponent(firstUri.replace(/^file:\/\//i, '').replace(/^\/([a-zA-Z]:)/, '$1'))
            if (decoded) {
                await attachWorkspaceFile(decoded)
                setTimeout(() => composerInputRef.current?.focus(), 20)
            }
        }
    }

    const handleSendWithAttachments = () => {
        const trimmed = input.trim()
        if (!trimmed && pendingImages.length === 0 && pendingFiles.length === 0) return
        const finalText = trimmed || (pendingImages.length > 0 ? 'Inspect the attached error/UI screenshot and fix the issue in the code.' : 'Use the attached file(s) as context.')
        onSendMessage(finalText, {
            images: pendingImages.length > 0 ? pendingImages : undefined,
            files: pendingFiles.length > 0 ? pendingFiles : undefined,
        })
        setInput('')
        setPendingImages([])
        setPendingFiles([])
        setShowContextMenu(false)
    }

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            if (!isBusy) handleSendWithAttachments()
        }
    }

    const handleComposerPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
        const items = e.clipboardData?.items
        if (!items) return
        const imgFiles: File[] = []
        for (let i = 0; i < items.length; i++) {
            const it = items[i]
            if (it.kind === 'file' && it.type.startsWith('image/')) {
                const f = it.getAsFile()
                if (f) imgFiles.push(f)
            }
        }
        if (imgFiles.length > 0) {
            e.preventDefault()
            addImageFiles(imgFiles)
        }
    }

    const copyText = (text: string, index: number) => {
        void safeCopyToClipboard(text)
        setCopiedIndex(index)
        setTimeout(() => setCopiedIndex(null), 1600)
    }

    const copyUserMessage = (text: string, msgId: string) => {
        void safeCopyToClipboard(text)
        setCopiedMsgId(msgId)
        setTimeout(() => setCopiedMsgId(null), 1600)
    }

    const countPatchStats = (p: PatchEntry) => {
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

    return (
        <aside
            aria-label="Code Agent panel"
            data-shilpi-dropzone="true"
            onDragOver={(e) => {
                if (isFileDropEvent(e)) {
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'copy'
                    setIsDraggingOver(true)
                }
            }}
            onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                    setIsDraggingOver(false)
                }
            }}
            onDrop={(e) => {
                if (isFileDropEvent(e)) {
                    void handleComposerDrop(e)
                }
            }}
            className="w-full h-full bg-[#fafbfe] dark:bg-[#141320] flex flex-col justify-between shrink-0 select-none overflow-hidden"
        >
            {/* 1. Minimalist Header */}
            <div className="h-11 px-3.5 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                    <span className="w-6 h-6 rounded-lg bg-[#5b46e8]/[0.11] dark:bg-[#7c5cff]/20 text-[#5b46e8] dark:text-[#9a82ff] flex items-center justify-center shrink-0">
                        <Sparkles size={13} />
                    </span>
                    <span className="text-[12.5px] font-semibold text-[var(--ink)] dark:text-white tracking-tight shrink-0">
                        Shilpi
                    </span>
                    {isBusy ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#5b46e8]/[0.10] text-[#5b46e8] dark:text-[#a792ff] flex items-center gap-1.5">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#5b46e8] dark:bg-[#9a82ff] animate-pulse" />
                            Working
                        </span>
                    ) : status === 'error' ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center gap-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                            Issue
                        </span>
                    ) : (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                            Ready
                        </span>
                    )}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                    {sessions && sessions.length > 0 && (
                        <div className="relative" ref={sessionDropdownRef}>
                            <button
                                onClick={() => setShowSessionDropdown((prev) => !prev)}
                                className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-[var(--ink-2)] dark:text-slate-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.07] transition-colors max-w-[120px]"
                                title="Switch chat"
                            >
                                <MessageSquare size={11} className="text-[var(--ink-3)] shrink-0" />
                                <span className="truncate">{activeSession?.title || 'Chat 1'}</span>
                                <ChevronDown size={11} className="text-[var(--ink-3)] shrink-0" />
                            </button>

                            {showSessionDropdown && (
                                <div className="absolute right-0 top-full mt-1.5 w-60 rounded-xl bg-white dark:bg-[#1e2030] shadow-xl border border-black/[0.09] dark:border-white/10 p-1.5 z-50 text-xs">
                                    <div className="px-2 py-1 text-[10px] font-semibold tracking-wider text-[var(--ink-3)] uppercase border-b border-black/[0.06] dark:border-white/10 flex items-center justify-between">
                                        <span>Chats ({sessions.length})</span>
                                        <button
                                            onClick={() => {
                                                setShowSessionDropdown(false)
                                                onNewChat()
                                            }}
                                            className="text-[#5b46e8] dark:text-indigo-300 hover:underline flex items-center gap-0.5 lowercase font-medium"
                                        >
                                            <Plus size={10} /> new
                                        </button>
                                    </div>
                                    <div className="max-h-48 overflow-y-auto py-1 space-y-0.5">
                                        {sessions.map((s) => {
                                            const isCurr = s.id === (activeSessionId || activeSession?.id)
                                            const msgCount = (s.timeline || []).filter((t) => t.role === 'user').length
                                            return (
                                                <div
                                                    key={s.id}
                                                    onClick={() => {
                                                        onSelectSession?.(s.id)
                                                        setShowSessionDropdown(false)
                                                    }}
                                                    className={`group flex items-center justify-between px-2.5 py-1.5 rounded-lg cursor-pointer transition-colors ${
                                                        isCurr
                                                            ? 'bg-[#5b46e8]/10 text-[#5b46e8] dark:text-indigo-300 font-semibold'
                                                            : 'text-[var(--ink)] dark:text-slate-200 hover:bg-black/[0.04] dark:hover:bg-white/5'
                                                    }`}
                                                >
                                                    <div className="flex items-center gap-2 truncate flex-1 min-w-0 mr-1.5">
                                                        <MessageSquare size={11} className={isCurr ? 'text-[#5b46e8]' : 'text-[var(--ink-3)]'} />
                                                        <span className="truncate">{s.title}</span>
                                                    </div>
                                                    <div className="flex items-center gap-1 shrink-0">
                                                        <span className="text-[10px] text-[var(--ink-3)] font-mono">
                                                            {msgCount}
                                                        </span>
                                                        {sessions.length > 1 && onDeleteSession && (
                                                            <button
                                                                onClick={(e) => {
                                                                    e.stopPropagation()
                                                                    onDeleteSession(s.id)
                                                                }}
                                                                title="Delete chat"
                                                                className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-[var(--ink-3)] hover:text-rose-500 transition-opacity"
                                                            >
                                                                <Trash2 size={11} />
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>
                                            )
                                        })}
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    <button
                        onClick={onNewChat}
                        title="New Chat"
                        className="p-1.5 rounded-lg text-[var(--ink-2)] dark:text-slate-300 hover:text-[var(--ink)] hover:bg-black/[0.04] dark:hover:bg-white/[0.07] transition-colors"
                    >
                        <Plus size={14} />
                    </button>
                </div>
            </div>

            {/* 2. Compact Minimalist Context & Mode Strip */}
            <div className="px-3.5 py-1.5 border-b border-black/[0.05] dark:border-white/[0.07] bg-black/[0.012] dark:bg-white/[0.015] flex flex-col gap-1.5 shrink-0">
                <div className="flex items-center justify-between gap-2 min-w-0">
                    {currentFilePath ? (
                        <button
                            type="button"
                            onClick={() => onOpenFile?.(currentFilePath)}
                            className="px-2 py-0.5 rounded-lg bg-black/[0.03] dark:bg-white/[0.05] hover:bg-black/[0.06] text-[var(--ink-2)] dark:text-slate-300 text-[10.5px] font-mono flex items-center gap-1 min-w-0 max-w-[180px] transition-colors"
                            title={currentFilePath}
                        >
                            <FileText size={10} className="text-[#5b46e8] shrink-0" />
                            <span className="truncate">{currentFilePath.split(/[\\/]/).pop()}</span>
                        </button>
                    ) : (
                        <span className="text-[10.5px] text-[var(--ink-3)] truncate">
                            Workspace Context
                        </span>
                    )}

                    <button
                        type="button"
                        onClick={() => onToggleAskBeforeEditing(!askBeforeEditing)}
                        className={`px-2 py-0.5 rounded-lg text-[10.5px] font-medium shrink-0 transition-colors ${
                            askBeforeEditing
                                ? 'bg-[#5b46e8]/12 text-[#5b46e8] dark:text-[#a792ff]'
                                : 'bg-black/[0.03] dark:bg-white/[0.05] text-[var(--ink-3)] dark:text-slate-400 hover:text-[var(--ink)]'
                        }`}
                        title="Auto-edit applies changes live with instant Reject rollback; Review first previews before saving"
                    >
                        {askBeforeEditing ? 'Review' : 'Auto'}
                    </button>
                </div>

                {activeModel.retired && (
                    <div className="px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/25 text-amber-700 dark:text-amber-300 text-[11px] flex items-center justify-between">
                        <span className="truncate">
                            <strong>{activeModel.name}</strong> is retired.
                        </span>
                        {activeModel.suggestedReplacement && (
                            <button
                                onClick={() => onSelectModel(activeModel.suggestedReplacement!)}
                                className="underline font-semibold shrink-0 ml-2"
                            >
                                Switch
                            </button>
                        )}
                    </div>
                )}

                {!activeModel.retired && /phi3|phi-3|1\.5b|0\.5b|1\.3b|tiny/i.test(selectedModel) && hasStrongerReadyModel && (
                    <div className="px-2.5 py-1 rounded-lg bg-[#5b46e8]/[0.06] dark:bg-[#7c5cff]/10 border border-[#5b46e8]/15 text-[10.5px] text-[var(--ink-2)] dark:text-slate-300 flex items-center justify-between gap-2">
                        <span className="truncate">
                            Compact local model · stronger working model available
                        </span>
                        <button
                            type="button"
                            onClick={() => onSelectModel('auto')}
                            className="px-2 py-0.5 rounded-md bg-[#5b46e8] hover:bg-[#4c38d4] text-white font-semibold shrink-0 transition-colors"
                        >
                            Use Auto
                        </button>
                    </div>
                )}
            </div>

            {/* 3. Minimalist Antigravity Conversation Timeline */}
            <div className="flex-1 overflow-y-auto px-4 py-4 flex flex-col gap-4 font-['Geist'] text-xs min-h-0">
                {timeline.map((entry, idx) => {
                    // User Prompt Bubble + Image/File attachments + Copy / Redo controls
                    if (entry.role === 'user') {
                        const msgText = entry.content || ''
                        const imgs = entry.attachedImages || []
                        const ctxFiles = entry.attachedFiles || []
                        const isCopied = copiedMsgId === entry.id
                        return (
                            <div key={entry.id} className="group flex flex-col items-end gap-1.5">
                                {(imgs.length > 0 || ctxFiles.length > 0) && (
                                    <div className="max-w-[90%] flex flex-wrap justify-end gap-1.5">
                                        {imgs.map((img) => (
                                            <button
                                                key={img.id}
                                                type="button"
                                                onClick={() => setLightboxUrl(img.previewUrl)}
                                                className="w-12 h-12 rounded-xl overflow-hidden border border-black/[0.10] dark:border-white/[0.14] shadow-sm hover:scale-[1.03] transition-transform bg-white dark:bg-[#161824]"
                                                title={img.name}
                                            >
                                                <img src={img.previewUrl} alt={img.name} className="w-full h-full object-cover" />
                                            </button>
                                        ))}
                                        {ctxFiles.map((cf) => (
                                            <button
                                                key={cf.id}
                                                type="button"
                                                onClick={() => cf.source === 'workspace' && onOpenFile?.(cf.path)}
                                                className="px-2 py-1 rounded-lg bg-black/[0.04] dark:bg-white/[0.08] border border-black/[0.07] dark:border-white/[0.10] text-[10.5px] font-mono text-[var(--ink-2)] dark:text-slate-200 flex items-center gap-1 max-w-[160px]"
                                            >
                                                <FileCode2 size={10} className="text-[#5b46e8] dark:text-[#9a82ff] shrink-0" />
                                                <span className="truncate">{cf.name}</span>
                                            </button>
                                        ))}
                                    </div>
                                )}
                                <div className="max-w-[90%] px-3.5 py-2.5 rounded-2xl rounded-tr-sm bg-[#edeafd] dark:bg-[#272445] text-[#16151f] dark:text-[#f3f2f8] border border-[#5b46e8]/18 dark:border-[#7c5cff]/25 leading-[1.55] text-[12.5px] select-text">
                                    {msgText}
                                </div>
                                <div className="flex items-center gap-1 pr-0.5 text-[10.5px] text-[var(--ink-3)] dark:text-slate-400">
                                    <button
                                        type="button"
                                        onClick={() => copyUserMessage(msgText, entry.id)}
                                        className="px-1.5 py-0.5 rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.08] hover:text-[var(--ink)] dark:hover:text-white flex items-center gap-1 transition-colors"
                                        title="Copy message"
                                    >
                                        {isCopied ? (
                                            <>
                                                <Check size={10} className="text-emerald-600 dark:text-emerald-400" />
                                                <span className="text-emerald-600 dark:text-emerald-400">Copied</span>
                                            </>
                                        ) : (
                                            <>
                                                <Copy size={10} />
                                                <span>Copy</span>
                                            </>
                                        )}
                                    </button>
                                    {onRedoMessage && (
                                        <button
                                            type="button"
                                            onClick={() => onRedoMessage(entry.id)}
                                            className="px-1.5 py-0.5 rounded-md hover:bg-[#5b46e8]/10 hover:text-[#5b46e8] dark:hover:text-[#a792ff] flex items-center gap-1 transition-colors"
                                            title="Discard all changes made from this point and run again"
                                        >
                                            <CornerUpLeft size={10} />
                                            <span>Redo</span>
                                        </button>
                                    )}
                                </div>
                            </div>
                        )
                    }

                    // Antigravity-Style Turn Block (Task Card + Expandable Process Dropdown w/ Live Durations)
                    if (entry.role === 'turn') {
                        const tools = entry.tools || []
                        const steps = entry.steps || []
                        const fileChanges = entry.fileChanges || []
                        const turnFilesExpanded = !!expandedTurnFiles[entry.id]
                        const totalAdded = entry.totalAdded ?? fileChanges.reduce((acc, f) => acc + (f.added || 0), 0)
                        const totalRemoved = entry.totalRemoved ?? fileChanges.reduce((acc, f) => acc + (f.removed || 0), 0)
                        const processOpen = expandedProcesses[entry.id] ?? !!entry.isWorking
                        const hasToolsOrThoughts = tools.length > 0 || !!entry.thoughtText || !!entry.isWorking
                        const headerSummary = entry.isWorking
                            ? entry.currentActivity || 'Shilpi is working...'
                            : summarizeProcessActivity(tools)
                        const canClickFile = (t: string) => /\.[a-zA-Z0-9]{1,8}$/.test(t) && !t.includes(' ')

                        return (
                            <div key={entry.id} className="flex flex-col gap-2.5 animate-in fade-in duration-150">
                                {/* Task Checklist Card */}
                                {steps.length > 0 && (
                                    <div className="rounded-xl border border-black/[0.08] dark:border-white/[0.09] bg-black/[0.015] dark:bg-white/[0.025] px-3 py-2.5 flex flex-col gap-1.5">
                                        {steps.map((st) => (
                                            <div key={st.id} className="flex items-center gap-2 text-[11.5px]">
                                                {st.status === 'completed' ? (
                                                    <CheckCircle2 size={13} className="text-[#0f9d74] dark:text-emerald-400 shrink-0" />
                                                ) : st.status === 'in_progress' ? (
                                                    <ShilpiStepDots size={13} />
                                                ) : st.status === 'failed' ? (
                                                    <AlertCircle size={13} className="text-[#e5484d] shrink-0" />
                                                ) : (
                                                    <Circle size={13} strokeWidth={1.6} className="text-[var(--ink-3)] shrink-0 opacity-55" />
                                                )}
                                                <span
                                                    className={
                                                        st.status === 'in_progress'
                                                            ? 'font-medium text-[var(--ink)] dark:text-white'
                                                            : st.status === 'completed'
                                                            ? 'text-[var(--ink-2)] dark:text-slate-300'
                                                            : st.status === 'failed'
                                                            ? 'text-rose-600 dark:text-rose-400'
                                                            : 'text-[var(--ink-3)] dark:text-slate-500'
                                                    }
                                                >
                                                    {st.title}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                )}

                                {/* Collapsible Process Activity Bar + Live Duration */}
                                {hasToolsOrThoughts && (
                                    <div className="flex flex-col gap-1.5">
                                        <button
                                            type="button"
                                            onClick={() => setExpandedProcesses((p) => ({ ...p, [entry.id]: !processOpen }))}
                                            className="w-full flex items-center justify-between gap-2 px-1 py-0.5 rounded-lg hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors text-left"
                                        >
                                            <div className="flex items-center gap-2 min-w-0">
                                                {entry.isWorking ? (
                                                    <ShilpiSpinner size={14} />
                                                ) : (
                                                    <Sparkles size={12} className="text-[#5b46e8] dark:text-[#9a82ff] shrink-0" />
                                                )}
                                                <span
                                                    className={`text-[11.5px] font-medium truncate ${
                                                        entry.isWorking
                                                            ? 'shilpi-working-text'
                                                            : 'text-[var(--ink-2)] dark:text-slate-300'
                                                    }`}
                                                >
                                                    {headerSummary}
                                                </span>
                                            </div>

                                            <div className="flex items-center gap-1.5 shrink-0 text-[11px] text-[var(--ink-3)] dark:text-slate-400">
                                                <LiveElapsedTimer
                                                    startedAt={entry.startedAt || entry.timestamp}
                                                    durationMs={entry.thinkingMs}
                                                    isRunning={entry.isWorking}
                                                />
                                                {processOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                                            </div>
                                        </button>

                                        {entry.isWorking && (
                                            <div className="h-[2px] w-full rounded-full bg-black/[0.05] dark:bg-white/[0.07] overflow-hidden">
                                                <div className="h-full shilpi-sweep-bar rounded-full" />
                                            </div>
                                        )}

                                        {processOpen && (tools.length > 0 || entry.thoughtText) && (
                                            <div className="pl-2.5 ml-1.5 border-l border-black/[0.08] dark:border-white/[0.10] flex flex-col gap-1 py-0.5">
                                                {entry.thoughtText && (
                                                    <div className="px-2 py-1 text-[11px] text-[var(--ink-3)] dark:text-slate-400 leading-relaxed whitespace-pre-wrap">
                                                        {entry.thoughtText}
                                                    </div>
                                                )}
                                                {tools.map((tool) => {
                                                    const detailOpen = !!expandedToolIds[tool.id]
                                                    const clickableDetail = !!tool.detail
                                                    return (
                                                        <div key={tool.id} className="flex flex-col">
                                                            <div
                                                                onClick={() => {
                                                                    if (clickableDetail) {
                                                                        setExpandedToolIds((p) => ({ ...p, [tool.id]: !p[tool.id] }))
                                                                    }
                                                                }}
                                                                className={`px-2 py-1 rounded-lg flex items-center justify-between gap-2 text-[11.5px] transition-colors ${
                                                                    clickableDetail
                                                                        ? 'cursor-pointer hover:bg-black/[0.03] dark:hover:bg-white/[0.04]'
                                                                        : ''
                                                                }`}
                                                            >
                                                                <div className="flex items-center gap-1.5 min-w-0">
                                                                    {toolIcon(tool)}
                                                                    <span className="text-[var(--ink-3)] dark:text-slate-400 shrink-0">
                                                                        {tool.label}
                                                                    </span>
                                                                    {canClickFile(tool.target) && onOpenFile ? (
                                                                        <button
                                                                            type="button"
                                                                            onClick={(e) => {
                                                                                e.stopPropagation()
                                                                                onOpenFile(tool.target)
                                                                            }}
                                                                            className="font-mono text-[var(--ink)] dark:text-slate-100 truncate hover:text-[#5b46e8] transition-colors"
                                                                        >
                                                                            {tool.target}
                                                                        </button>
                                                                    ) : (
                                                                        <span className="font-mono text-[var(--ink)] dark:text-slate-100 truncate">
                                                                            {tool.target}
                                                                        </span>
                                                                    )}
                                                                </div>

                                                                <div className="flex items-center gap-1.5 shrink-0 font-mono text-[10.5px]">
                                                                    {typeof tool.added === 'number' && (
                                                                        <span className="text-emerald-600 dark:text-emerald-400">+{tool.added}</span>
                                                                    )}
                                                                    {typeof tool.removed === 'number' && (
                                                                        <span className="text-rose-600 dark:text-rose-400">-{tool.removed}</span>
                                                                    )}
                                                                    {tool.tool === 'verify' && tool.detail && (
                                                                        <span className={tool.status === 'error' ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}>
                                                                            {tool.status === 'error' ? 'issue' : 'ok'}
                                                                        </span>
                                                                    )}
                                                                    {(tool.status === 'running' || typeof tool.durationMs === 'number') && (
                                                                        <LiveElapsedTimer
                                                                            startedAt={tool.startedAt}
                                                                            durationMs={tool.durationMs}
                                                                            isRunning={tool.status === 'running'}
                                                                            compactSubSecond
                                                                            className="text-[10px] text-[var(--ink-3)] dark:text-slate-500"
                                                                        />
                                                                    )}
                                                                    {clickableDetail && (
                                                                        detailOpen ? <ChevronDown size={11} className="text-[var(--ink-3)]" /> : <ChevronRight size={11} className="text-[var(--ink-3)]" />
                                                                    )}
                                                                </div>
                                                            </div>

                                                            {detailOpen && tool.detail && (
                                                                <div className={`mx-2 mb-1 px-2.5 py-1.5 rounded-lg text-[10.5px] font-mono leading-relaxed whitespace-pre-wrap break-words border ${
                                                                    tool.status === 'error'
                                                                        ? 'bg-rose-500/[0.06] border-rose-500/20 text-rose-700 dark:text-rose-300'
                                                                        : 'bg-black/[0.03] dark:bg-white/[0.04] border-black/[0.06] dark:border-white/[0.08] text-[var(--ink-2)] dark:text-slate-300'
                                                                }`}>
                                                                    {tool.detail}
                                                                </div>
                                                            )}
                                                        </div>
                                                    )
                                                })}
                                            </div>
                                        )}
                                    </div>
                                )}

                                {/* Borderless Clean Summary Prose */}
                                {(entry.summary || entry.content) && (
                                    <div className="pt-0.5">
                                        <MarkdownContent
                                            content={entry.summary || entry.content || ''}
                                            onOpenFile={onOpenFile}
                                            onApplyCodeBlock={onApplyCodeBlock}
                                        />
                                    </div>
                                )}

                                {/* Sleek Per-Turn Changed Files Pill */}
                                {fileChanges.length > 0 && (
                                    <div className="rounded-xl border border-black/[0.08] dark:border-white/[0.10] bg-black/[0.02] dark:bg-white/[0.03] overflow-hidden">
                                        <div className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11.5px]">
                                            <button
                                                type="button"
                                                onClick={() => setExpandedTurnFiles((p) => ({ ...p, [entry.id]: !p[entry.id] }))}
                                                className="flex items-center gap-1.5 text-[var(--ink)] dark:text-slate-100 font-medium hover:text-[#5b46e8] transition-colors min-w-0"
                                            >
                                                <span>
                                                    {fileChanges.length} file{fileChanges.length === 1 ? '' : 's'} changed
                                                </span>
                                                <span className="font-mono text-emerald-600 dark:text-emerald-400">+{totalAdded}</span>
                                                <span className="font-mono text-rose-600 dark:text-rose-400">-{totalRemoved}</span>
                                                {turnFilesExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => onReviewChanges?.(fileChanges[0]?.filePath)}
                                                className="px-2 py-0.5 rounded-md bg-white dark:bg-white/[0.08] border border-black/[0.08] dark:border-white/10 hover:border-[#5b46e8]/40 text-[var(--ink)] dark:text-slate-100 font-medium text-[11px] flex items-center gap-1 transition-colors shrink-0"
                                            >
                                                <FileDiff size={11} />
                                                <span>Review</span>
                                            </button>
                                        </div>

                                        {turnFilesExpanded && (
                                            <div className="border-t border-black/[0.06] dark:border-white/[0.08] divide-y divide-black/[0.04] dark:divide-white/[0.05]">
                                                {fileChanges.map((fc) => (
                                                    <div
                                                        key={fc.filePath}
                                                        onClick={() => onOpenFile?.(fc.filePath)}
                                                        className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11px] cursor-pointer hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                                                    >
                                                        <div className="flex items-center gap-2 min-w-0">
                                                            <span
                                                                className={`w-4 h-4 rounded text-[9px] font-bold flex items-center justify-center shrink-0 ${
                                                                    fc.isNew
                                                                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                                                                        : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                                                                }`}
                                                            >
                                                                {fc.isNew ? 'A' : 'M'}
                                                            </span>
                                                            <span className="font-mono text-[var(--ink)] dark:text-slate-100 truncate">{fc.name}</span>
                                                        </div>
                                                        <div className="flex items-center gap-1.5 font-mono text-[10px] shrink-0">
                                                            <span className="text-emerald-600 dark:text-emerald-400">+{fc.added}</span>
                                                            <span className="text-rose-600 dark:text-rose-400">-{fc.removed}</span>
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        )
                    }

                    // Legacy step line
                    if (entry.role === 'step') {
                        return (
                            <div key={entry.id} className="flex items-start gap-2 text-[11px] text-[var(--ink-3)] dark:text-slate-400 pl-1">
                                <div className="w-1 h-1 rounded-full bg-[var(--ink-3)] mt-1.5 shrink-0" />
                                <span>{entry.content}</span>
                            </div>
                        )
                    }

                    // Legacy Plan card
                    if (entry.role === 'plan' && entry.steps) {
                        return (
                            <div
                                key={entry.id}
                                className="p-3 rounded-xl border border-black/[0.08] dark:border-white/10 bg-black/[0.02] dark:bg-white/[0.03] flex flex-col gap-2"
                            >
                                <div className="flex items-center justify-between text-xs font-semibold text-[var(--ink)] dark:text-white">
                                    <span>Implementation Plan</span>
                                    <span className="text-[10px] text-[var(--ink-3)] font-normal">
                                        {entry.steps.filter((s) => s.status === 'completed').length}/{entry.steps.length} done
                                    </span>
                                </div>
                                <div className="flex flex-col gap-1.5">
                                    {entry.steps.map((st) => (
                                        <div key={st.id} className="flex items-start gap-2 text-xs">
                                            {st.status === 'completed' ? (
                                                <CheckCircle2 size={13} className="text-[#0f9d74] mt-0.5 shrink-0" />
                                            ) : st.status === 'in_progress' ? (
                                                <ShilpiSpinner size={13} className="mt-0.5" />
                                            ) : (
                                                <Circle size={13} className="text-[var(--ink-3)] mt-0.5 shrink-0" />
                                            )}
                                            <span className="leading-snug text-[var(--ink)] dark:text-slate-100">{st.title}</span>
                                        </div>
                                    ))}
                                </div>
                                {onApprovePlan && status === 'planning' && (
                                    <button
                                        onClick={onApprovePlan}
                                        className="mt-1 w-full py-1.5 rounded-lg bg-[#5b46e8] hover:bg-[#4c38d4] text-white font-medium text-xs transition-colors"
                                    >
                                        Approve & Apply Plan
                                    </button>
                                )}
                            </div>
                        )
                    }

                    // Legacy Result card
                    if (entry.role === 'result') {
                        return (
                            <div
                                key={entry.id}
                                className="px-3 py-2 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.05] flex items-center justify-between text-[11.5px]"
                            >
                                <div className="flex items-center gap-1.5 text-[#0f9d74] dark:text-emerald-400 font-medium">
                                    <CheckCircle2 size={13} />
                                    <span>Done · {entry.filesChanged?.length || 1} file(s) changed</span>
                                </div>
                                {entry.diff && (
                                    <span className="font-mono text-[10.5px]">
                                        <span className="text-[#0f9d74]">+{entry.diff.added}</span>{' '}
                                        <span className="text-[#e5484d]">-{entry.diff.deleted}</span>
                                    </span>
                                )}
                            </div>
                        )
                    }

                    // Error card
                    if (entry.role === 'error' && entry.errorDetails) {
                        const err = entry.errorDetails
                        const is410 = err.code === 410 || err.title.toLowerCase().includes('retired')
                        return (
                            <div
                                key={entry.id}
                                className="p-3 rounded-xl border border-rose-500/25 bg-rose-500/[0.04] flex flex-col gap-2"
                            >
                                <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
                                    <AlertCircle size={14} className="shrink-0" />
                                    <span className="font-semibold text-xs text-[var(--ink)] dark:text-white">
                                        {is410 ? 'Model retired' : err.title || 'Unable to complete'}
                                    </span>
                                </div>
                                <p className="text-xs text-[var(--ink-2)] dark:text-slate-300 leading-relaxed">
                                    {is410
                                        ? `Selected model was retired. Suggested replacement: ${err.suggestedModel || 'phi3:mini'}.`
                                        : err.message}
                                </p>
                                <div className="flex flex-col gap-1.5 pt-0.5">
                                    {err.suggestedModel && (
                                        <button
                                            onClick={() => {
                                                const nextModel = err.suggestedModel!
                                                onSelectModel(nextModel)
                                                const lastUser = [...timeline].reverse().find((t) => t.role === 'user')
                                                if (lastUser?.content) {
                                                    onSendMessage(lastUser.content, {
                                                        images: lastUser.attachedImages,
                                                        files: lastUser.attachedFiles,
                                                        modelOverride: nextModel,
                                                    })
                                                }
                                            }}
                                            className="w-full py-1.5 rounded-lg bg-[#5b46e8] hover:bg-[#4c38d4] text-white font-medium text-xs transition-colors"
                                        >
                                            Switch to {err.suggestedModel} & retry
                                        </button>
                                    )}
                                    <div className="flex items-center gap-1.5">
                                        <span className="text-[10px] text-[var(--ink-3)]">Try:</span>
                                        {(readyModels.length > 0 ? readyModels : modelOptions)
                                            .filter((m) => !m.retired && m.id !== 'auto' && m.id !== err.suggestedModel)
                                            .slice(0, 2)
                                            .map((m) => (
                                                <button
                                                    key={m.id}
                                                    onClick={() => onSelectModel(m.id)}
                                                    className="px-2 py-0.5 rounded-md bg-black/[0.05] dark:bg-white/10 hover:bg-black/[0.08] text-[10px] font-mono text-[var(--ink)] dark:text-slate-200"
                                                >
                                                    {m.name.split(' ')[0]}
                                                </button>
                                            ))}
                                    </div>
                                </div>
                                <div className="pt-1.5 border-t border-black/[0.06] dark:border-white/10">
                                    <button
                                        onClick={() => setShowTechnicalDetails((p) => ({ ...p, [entry.id]: !p[entry.id] }))}
                                        className="text-[10px] text-[var(--ink-3)] hover:text-[var(--ink)] flex items-center gap-1"
                                    >
                                        <span>Technical details</span>
                                        {showTechnicalDetails[entry.id] ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                                    </button>
                                    {showTechnicalDetails[entry.id] && (
                                        <div className="mt-1.5 p-2 rounded-lg bg-black/[0.03] dark:bg-black/30 text-[10px] font-mono text-[var(--ink-2)] dark:text-slate-300 flex flex-col gap-1 overflow-x-auto">
                                            <div>Status: {err.code || 500}</div>
                                            <div className="text-rose-600 dark:text-rose-400">{err.raw || err.message}</div>
                                            <div className="pt-1 flex items-center justify-between">
                                                <span>ollama pull {err.suggestedModel || 'phi3:mini'}</span>
                                                <button
                                                    onClick={() => copyText(`ollama pull ${err.suggestedModel || 'phi3:mini'}`, idx)}
                                                    className="p-1 hover:text-[var(--ink)]"
                                                >
                                                    {copiedIndex === idx ? <Check size={11} /> : <Copy size={11} />}
                                                </button>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>
                        )
                    }

                    // Minimalist Assistant Message (initial greeting or prose)
                    return (
                        <div key={entry.id} className="text-[12.5px] leading-[1.6] text-[var(--ink-2)] dark:text-slate-300">
                            <MarkdownContent
                                content={entry.content || ''}
                                onOpenFile={onOpenFile}
                                onApplyCodeBlock={onApplyCodeBlock}
                            />
                        </div>
                    )
                })}
                <div ref={timelineEndRef} />
            </div>

            {/* 4. Sticky Minimalist "N File(s) With Changes" Review Tray */}
            {pendingPatches.length > 0 && (
                <div className="mx-3 mb-2 rounded-xl border border-black/[0.09] dark:border-white/[0.12] bg-white/95 dark:bg-[#1b1d2a] shadow-sm overflow-hidden shrink-0">
                    <div className="px-2.5 py-2 flex items-center justify-between gap-2 bg-black/[0.02] dark:bg-white/[0.03]">
                        <button
                            type="button"
                            onClick={() => setChangesTrayOpen((p) => !p)}
                            className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--ink)] dark:text-white min-w-0"
                        >
                            <FileText size={12} className="text-[#5b46e8] dark:text-[#9a82ff] shrink-0" />
                            <span className="truncate">
                                {pendingPatches.length} File{pendingPatches.length === 1 ? '' : 's'} With Changes
                            </span>
                            {changesTrayOpen ? <ChevronDown size={12} /> : <ChevronUp size={12} />}
                        </button>
                        <div className="flex items-center gap-1.5 shrink-0">
                            <button
                                type="button"
                                onClick={onUndoChanges}
                                className="px-2 py-1 rounded-md text-[10.5px] font-medium text-[var(--ink-2)] dark:text-slate-300 hover:bg-black/[0.06] dark:hover:bg-white/10 transition-colors"
                            >
                                Reject all
                            </button>
                            <button
                                type="button"
                                onClick={onKeepChanges}
                                className="px-2.5 py-1 rounded-md bg-[#5b46e8] hover:bg-[#4c38d4] text-white text-[10.5px] font-semibold shadow-sm transition-colors"
                            >
                                Accept all
                            </button>
                        </div>
                    </div>

                    {changesTrayOpen && (
                        <div className="max-h-36 overflow-y-auto border-t border-black/[0.06] dark:border-white/[0.08] divide-y divide-black/[0.04] dark:divide-white/[0.05]">
                            {pendingPatches.map((p) => {
                                const name = p.filePath.split(/[\\/]/).pop() || p.filePath
                                const stats = countPatchStats(p)
                                return (
                                    <div
                                        key={p.filePath}
                                        className="group px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px] hover:bg-black/[0.025] dark:hover:bg-white/[0.04]"
                                    >
                                        <button
                                            type="button"
                                            onClick={() => onOpenFile?.(p.filePath)}
                                            className="flex items-center gap-1.5 min-w-0 text-left flex-1"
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
                                            <span className="font-mono font-medium text-[var(--ink)] dark:text-slate-100 truncate">
                                                {name}
                                            </span>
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
                </div>
            )}

            {/* 5. Antigravity Composer with Image + File Context Attachments */}
            <div className="p-3 pt-1.5 flex flex-col shrink-0 relative">
                {/* Hidden Pickers */}
                <input
                    ref={imageInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                        if (e.target.files) addImageFiles(e.target.files)
                        e.target.value = ''
                    }}
                />
                <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                        if (e.target.files) addUploadedFiles(e.target.files)
                        e.target.value = ''
                    }}
                />

                {/* Workspace / File Context Picker Popover */}
                {showContextMenu && (
                    <div
                        ref={contextMenuRef}
                        className="absolute bottom-[calc(100%-4px)] left-3 right-3 mb-1.5 rounded-xl bg-white dark:bg-[#1d1f2e] border border-black/[0.10] dark:border-white/[0.12] shadow-xl p-2 z-40 flex flex-col gap-1.5"
                    >
                        <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-black/[0.06] dark:border-white/[0.08]">
                            <span className="text-[11px] font-semibold text-[var(--ink)] dark:text-white">
                                Add context to prompt
                            </span>
                            <div className="flex items-center gap-1">
                                <button
                                    type="button"
                                    onClick={() => {
                                        setShowContextMenu(false)
                                        imageInputRef.current?.click()
                                    }}
                                    className="px-2 py-0.5 rounded-md bg-black/[0.04] dark:bg-white/[0.08] hover:bg-[#5b46e8]/12 text-[10.5px] font-medium text-[var(--ink)] dark:text-slate-100 flex items-center gap-1"
                                >
                                    <ImagePlus size={10} /> Image
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setShowContextMenu(false)
                                        fileInputRef.current?.click()
                                    }}
                                    className="px-2 py-0.5 rounded-md bg-black/[0.04] dark:bg-white/[0.08] hover:bg-[#5b46e8]/12 text-[10.5px] font-medium text-[var(--ink)] dark:text-slate-100 flex items-center gap-1"
                                >
                                    <Upload size={10} /> Disk file
                                </button>
                            </div>
                        </div>

                        <input
                            autoFocus
                            value={contextSearch}
                            onChange={(e) => setContextSearch(e.target.value)}
                            placeholder="Filter workspace or open files..."
                            className="w-full px-2.5 py-1 rounded-lg bg-black/[0.03] dark:bg-white/[0.06] text-[11px] text-[var(--ink)] dark:text-slate-100 placeholder:text-[var(--ink-3)] focus:outline-none"
                        />

                        <div className="max-h-36 overflow-y-auto flex flex-col gap-0.5">
                            {Array.from(
                                new Set([
                                    ...openFiles,
                                    ...workspaceFileList.map((w) => w.absolutePath),
                                ])
                            )
                                .filter((fp) => {
                                    if (!fp || fp.includes('?agent=1')) return false
                                    if (!contextSearch.trim()) return true
                                    return fp.toLowerCase().includes(contextSearch.trim().toLowerCase())
                                })
                                .slice(0, 20)
                                .map((fp) => {
                                    const bname = fp.split(/[\\/]/).pop() || fp
                                    const attached = pendingFiles.some((pf) => pf.path === fp)
                                    return (
                                        <button
                                            key={fp}
                                            type="button"
                                            onClick={() => void attachWorkspaceFile(fp)}
                                            className="w-full px-2 py-1 rounded-lg hover:bg-black/[0.04] dark:hover:bg-white/[0.06] flex items-center justify-between gap-2 text-left text-[11px]"
                                        >
                                            <span className="flex items-center gap-1.5 min-w-0 font-mono text-[var(--ink)] dark:text-slate-200 truncate">
                                                <FileCode2 size={11} className="text-[#5b46e8] shrink-0" />
                                                <span className="truncate">{bname}</span>
                                            </span>
                                            <span className="text-[10px] text-[var(--ink-3)] truncate max-w-[120px]">
                                                {attached ? 'added' : fp.startsWith('unsaved/') ? 'tab' : fp.split(/[\\/]/).slice(-2, -1)[0] || ''}
                                            </span>
                                        </button>
                                    )
                                })}
                        </div>
                    </div>
                )}

                {/* Antigravity Terminal Command Permission Prompt */}
                {pendingCommandApproval && onCommandDecision && (
                    <div className="mb-2.5 rounded-2xl border border-[#5b46e8]/30 dark:border-[#7c5cff]/40 bg-white dark:bg-[#191b27] shadow-lg overflow-hidden animate-in fade-in duration-150">
                        <div className="px-3 py-2 bg-[#5b46e8]/[0.07] dark:bg-[#7c5cff]/15 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0">
                                <TerminalIcon size={12} className="text-[#5b46e8] dark:text-[#a792ff] shrink-0" />
                                <span className="text-[11px] font-semibold text-[var(--ink)] dark:text-white truncate">
                                    Run command in terminal?
                                </span>
                            </div>
                            {pendingCommandApproval.cwd && (
                                <span className="text-[10px] font-mono text-[var(--ink-3)] dark:text-slate-400 truncate max-w-[140px]" title={pendingCommandApproval.cwd}>
                                    {pendingCommandApproval.cwd === '(scratch workspace)'
                                        ? 'scratch'
                                        : pendingCommandApproval.cwd.split(/[\\/]/).pop() || pendingCommandApproval.cwd}
                                </span>
                            )}
                        </div>
                        <div className="px-3 py-2 flex flex-col gap-2">
                            {pendingCommandApproval.reason && (
                                <div className="text-[11px] text-[var(--ink-2)] dark:text-slate-300 leading-snug">
                                    {pendingCommandApproval.reason}
                                    {pendingCommandApproval.isScratch && (
                                        <span className="block text-[10px] text-amber-600 dark:text-amber-400 mt-0.5">
                                            Scratch workspace has no folder on disk — Reject to rewrite using built-in Node modules instead.
                                        </span>
                                    )}
                                </div>
                            )}
                            <pre className="px-2.5 py-1.5 rounded-xl bg-[#151621] text-slate-100 text-[11px] font-mono overflow-x-auto border border-white/10">
                                {pendingCommandApproval.command}
                            </pre>
                            <div className="flex items-center justify-end gap-1.5 pt-0.5">
                                <button
                                    type="button"
                                    onClick={() => onCommandDecision(pendingCommandApproval.approvalId, 'reject')}
                                    className="px-2.5 py-1 rounded-lg text-[11px] font-medium border border-black/[0.10] dark:border-white/[0.14] text-[var(--ink-2)] dark:text-slate-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.07] transition-colors"
                                >
                                    Reject
                                </button>
                                <button
                                    type="button"
                                    onClick={() => onCommandDecision(pendingCommandApproval.approvalId, 'always')}
                                    className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-black/[0.04] dark:bg-white/[0.07] text-[var(--ink)] dark:text-slate-100 hover:bg-black/[0.08] dark:hover:bg-white/[0.12] transition-colors"
                                    title="Allow Shilpi to run commands automatically for this workspace"
                                >
                                    Always Allow
                                </button>
                                <button
                                    type="button"
                                    onClick={() => onCommandDecision(pendingCommandApproval.approvalId, 'allow')}
                                    className="px-3 py-1 rounded-lg text-[11px] font-semibold bg-[#5b46e8] hover:bg-[#4c38d4] text-white shadow-sm flex items-center gap-1 transition-colors"
                                >
                                    <TerminalIcon size={10} />
                                    <span>Run</span>
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                <div
                    onDragOver={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
                        setIsDraggingOver(true)
                    }}
                    onDragLeave={(e) => {
                        const nextTarget = e.relatedTarget as HTMLElement | null
                        if (!e.currentTarget.contains(nextTarget) && !nextTarget?.closest?.('[aria-label="Code Agent panel"]')) {
                            setIsDraggingOver(false)
                        }
                    }}
                    onDrop={(e) => {
                        void handleComposerDrop(e)
                    }}
                    className={`rounded-2xl border bg-white dark:bg-[#191b27] shadow-sm transition-colors ${
                        isDraggingOver
                            ? 'border-[#5b46e8] ring-2 ring-[#5b46e8]/25 bg-[#5b46e8]/[0.03]'
                            : 'border-black/[0.10] dark:border-white/[0.12] focus-within:border-[#5b46e8]/60'
                    }`}
                >
                    {isDraggingOver && (
                        <div className="mx-3 mt-2 px-2.5 py-1 rounded-lg bg-[#5b46e8]/10 border border-dashed border-[#5b46e8]/45 text-[11px] font-medium text-[#5b46e8] dark:text-[#a792ff] flex items-center gap-1.5 pointer-events-none">
                            <Paperclip size={11} />
                            <span>Drop {draggingLabel || 'file'} to add to message</span>
                        </div>
                    )}
                    {/* Pending Attachment Chips */}
                    {(pendingImages.length > 0 || pendingFiles.length > 0) && (
                        <div className="px-3 pt-2.5 flex flex-wrap items-center gap-1.5">
                            {pendingImages.map((img) => (
                                <div
                                    key={img.id}
                                    className="relative group w-11 h-11 rounded-lg overflow-hidden border border-black/[0.10] dark:border-white/[0.14] bg-black/[0.02] shrink-0"
                                >
                                    <img
                                        src={img.previewUrl}
                                        alt={img.name}
                                        onClick={() => setLightboxUrl(img.previewUrl)}
                                        className="w-full h-full object-cover cursor-pointer"
                                    />
                                    <button
                                        type="button"
                                        onClick={() => setPendingImages((prev) => prev.filter((p) => p.id !== img.id))}
                                        className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/70 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                                    >
                                        <X size={9} />
                                    </button>
                                </div>
                            ))}
                            {pendingFiles.map((cf) => (
                                <div
                                    key={cf.id}
                                    className="px-2 py-1 rounded-lg bg-[#5b46e8]/[0.07] dark:bg-[#7c5cff]/15 border border-[#5b46e8]/20 text-[10.5px] font-mono text-[var(--ink)] dark:text-slate-100 flex items-center gap-1.5 max-w-[165px]"
                                >
                                    <FileCode2 size={10} className="text-[#5b46e8] dark:text-[#a792ff] shrink-0" />
                                    <span className="truncate">{cf.name}</span>
                                    <button
                                        type="button"
                                        onClick={() => setPendingFiles((prev) => prev.filter((p) => p.id !== cf.id))}
                                        className="text-[var(--ink-3)] hover:text-rose-500 shrink-0"
                                    >
                                        <X size={10} />
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}

                    <textarea
                        ref={composerInputRef}
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={handleKeyDown}
                        onPaste={handleComposerPaste}
                        onDragOver={(e) => {
                            if (isFileDropEvent(e)) {
                                e.preventDefault()
                                e.stopPropagation()
                                if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
                                setIsDraggingOver(true)
                            }
                        }}
                        onDrop={(e) => {
                            if (isFileDropEvent(e)) {
                                void handleComposerDrop(e)
                            }
                        }}
                        placeholder={
                            isBusy
                                ? 'Shilpi is working…'
                                : 'Ask Shilpi to write, edit, or run code… (paste or drop images/files)'
                        }
                        rows={2}
                        className="w-full resize-none px-3.5 pt-2.5 pb-1.5 text-[12.5px] text-[var(--ink)] dark:text-slate-100 placeholder:text-[var(--ink-3)] focus:outline-none bg-transparent leading-relaxed"
                    />

                    <div className="flex items-center justify-between px-2.5 pb-2 gap-1.5 min-w-0">
                        <div className="flex items-center gap-1 flex-1 min-w-0">
                            <button
                                type="button"
                                onClick={() => imageInputRef.current?.click()}
                                disabled={isBusy}
                                title="Attach images (or paste screenshot)"
                                className="p-1.5 rounded-lg text-[var(--ink-3)] dark:text-slate-400 hover:text-[#5b46e8] dark:hover:text-[#a792ff] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] disabled:opacity-40 transition-colors shrink-0"
                            >
                                <ImagePlus size={14} />
                            </button>
                            <button
                                type="button"
                                onClick={() => setShowContextMenu((p) => !p)}
                                disabled={isBusy}
                                title="Attach files or workspace context"
                                className={`p-1.5 rounded-lg disabled:opacity-40 transition-colors shrink-0 ${
                                    showContextMenu
                                        ? 'bg-[#5b46e8]/12 text-[#5b46e8] dark:text-[#a792ff]'
                                        : 'text-[var(--ink-3)] dark:text-slate-400 hover:text-[#5b46e8] dark:hover:text-[#a792ff] hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                                }`}
                            >
                                <Paperclip size={14} />
                            </button>

                            {customModelMode ? (
                                <div className="flex-1 min-w-0 flex items-center gap-1">
                                    <input
                                        autoFocus
                                        value={customModelInput}
                                        onChange={(e) => setCustomModelInput(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter' && customModelInput.trim()) {
                                                onSelectModel(customModelInput.trim())
                                                setCustomModelMode(false)
                                            } else if (e.key === 'Escape') {
                                                setCustomModelMode(false)
                                            }
                                        }}
                                        placeholder="claude-sonnet-4 / gpt-4o / qwen2.5-coder:7b"
                                        className="flex-1 min-w-0 text-[10.5px] font-mono py-1 px-2 rounded-lg bg-white dark:bg-[#1a1c28] border border-[#5b46e8] text-[var(--ink)] dark:text-white focus:outline-none"
                                    />
                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (customModelInput.trim()) onSelectModel(customModelInput.trim())
                                            setCustomModelMode(false)
                                        }}
                                        className="px-2 py-1 rounded-lg bg-[#5b46e8] text-white text-[10px] font-medium shrink-0"
                                    >
                                        Set
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setCustomModelMode(false)}
                                        className="p-1 text-[var(--ink-3)] hover:text-[var(--ink)] shrink-0"
                                    >
                                        <X size={11} />
                                    </button>
                                </div>
                            ) : (
                                <>
                                    <div className="relative flex-1 min-w-0">
                                        <select
                                            value={selectedModel}
                                            onChange={(e) => {
                                                if (e.target.value === '__custom__') {
                                                    setCustomModelInput(hasCustomSelected ? selectedModel : '')
                                                    setCustomModelMode(true)
                                                    return
                                                }
                                                onSelectModel(e.target.value)
                                            }}
                                            className="w-full min-w-0 text-[10.5px] font-medium py-1 pl-2 pr-5 rounded-lg bg-black/[0.03] dark:bg-white/[0.05] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] border border-transparent focus:border-[#5b46e8]/40 text-[var(--ink-2)] dark:text-slate-300 focus:outline-none appearance-none truncate cursor-pointer transition-colors"
                                            title="Select working coding model"
                                        >
                                            {hasCustomSelected && (
                                                <option value={selectedModel}>{selectedModel} (Custom)</option>
                                            )}
                                            <option value={autoModelOption.id}>
                                                {autoModelOption.name} · {autoModelOption.capacity || 'Best working model'}
                                            </option>
                                            {readyModels.length > 0 && (
                                                <optgroup label={`Ready & Working (${readyModels.length})`}>
                                                    {readyModels.map((m) => (
                                                        <option key={m.id} value={m.id}>
                                                            {m.name} {m.capacity ? `· ${m.capacity}` : ''}
                                                        </option>
                                                    ))}
                                                </optgroup>
                                            )}
                                            {heavyModels.length > 0 && (
                                                <optgroup label="Installed · Heavy (Slow on low RAM)">
                                                    {heavyModels.map((m) => (
                                                        <option key={m.id} value={m.id}>
                                                            {m.name} {m.capacity ? `· ${m.capacity}` : ''}
                                                        </option>
                                                    ))}
                                                </optgroup>
                                            )}
                                            <option value="__custom__">+ Custom model ID...</option>
                                        </select>
                                        <ChevronDown size={10} className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[var(--ink-3)] pointer-events-none" />
                                    </div>

                                    {onRefreshModels && (
                                        <button
                                            type="button"
                                            onClick={onRefreshModels}
                                            disabled={modelsLoading}
                                            className="p-1 rounded-lg bg-black/[0.03] dark:bg-white/[0.05] hover:bg-black/[0.06] text-[var(--ink-3)] hover:text-[var(--ink)] dark:hover:text-white shrink-0 transition-colors disabled:opacity-50"
                                            title="Refresh working models"
                                        >
                                            <RotateCcw size={10} className={modelsLoading ? 'animate-spin text-[#5b46e8]' : ''} />
                                        </button>
                                    )}
                                </>
                            )}
                        </div>

                        {isBusy ? (
                            <button
                                onClick={onStopAgent}
                                title="Stop Shilpi"
                                className="p-1.5 rounded-xl bg-[#e5484d] hover:brightness-110 text-white transition-all shadow-sm shrink-0"
                            >
                                <Square size={12} fill="currentColor" />
                            </button>
                        ) : (
                            <button
                                onClick={handleSendWithAttachments}
                                disabled={!input.trim() && pendingImages.length === 0 && pendingFiles.length === 0}
                                title="Send"
                                className="p-1.5 rounded-xl bg-[#5b46e8] hover:bg-[#4c38d4] disabled:bg-black/[0.07] dark:disabled:bg-white/10 text-white disabled:text-[var(--ink-3)] transition-all shadow-sm disabled:shadow-none shrink-0"
                            >
                                <Send size={12} />
                            </button>
                        )}
                    </div>
                </div>
            </div>

            {/* Image Lightbox Modal */}
            {lightboxUrl && (
                <div
                    onClick={() => setLightboxUrl(null)}
                    className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-6"
                >
                    <div className="relative max-w-3xl max-h-[85vh]">
                        <img
                            src={lightboxUrl}
                            alt="Attachment preview"
                            className="max-w-full max-h-[82vh] rounded-xl shadow-2xl border border-white/15 object-contain"
                        />
                        <button
                            type="button"
                            onClick={() => setLightboxUrl(null)}
                            className="absolute -top-3 -right-3 w-7 h-7 rounded-full bg-white text-black shadow-lg flex items-center justify-center hover:scale-105 transition-transform"
                        >
                            <X size={14} />
                        </button>
                    </div>
                </div>
            )}
        </aside>
    )
}
