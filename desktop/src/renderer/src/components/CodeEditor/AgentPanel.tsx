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
    Folder,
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
    Upload,
    Cpu,
    Cloud,
    Brain,
    SlidersHorizontal,
    Bot,
    Plug,
    History,
    ClipboardList,
    Users,
    Globe,
} from 'lucide-react'
import type { AcpAgentEntry, ContextSkillItem, ArtifactRecord } from '../../types/electron'
import {
    AgentStatus,
    AgentEngineMode,
    AgentPlanningMode,
    ModelOption,
    ModelFolderGroup,
    AVAILABLE_MODELS,
    TimelineEntry,
    PlanStep,
    AgentChatSession,
    ToolCallItem,
    ImageAttachment,
    ContextFileAttachment,
    PendingCommandApproval,
    filterChatSessions,
    resolveModelProviderFolder,
    groupModelsByProvider,
    formatModelRowBracketSpecs
} from './codeAgentTypes'
import { deriveInitialPhaseLabel, getAgentPanelHeaderLayout, summarizeToolGroup } from './turnProgressHelpers'
import type { PatchEntry } from './editor-core/types'
import { safeCopyToClipboard } from '../../lib/clipboard'
import { formatCostUsd, formatTokenCount } from '../../lib/tokenCostTracker'
import {
    getActiveHtml5DragItem,
    setActiveHtml5DragItem,
    subscribeWorkspaceDragState,
    subscribeWorkspaceFileDrop,
    type WorkspaceDragItem,
} from './workspaceDrag'
import { MentionSlashPopover, type MentionSlashPopoverHandle } from './MentionSlashPopover'
import {
    detectComposerTrigger,
    applyTriggerReplacement,
    buildMentionInsertText,
    getAllSlashCommands,
    loadSavedPrompts,
    saveCustomPrompt,
    deleteCustomPrompt,
    loadComposerPromptHistory,
    recordComposerPromptHistory,
    buildComposerPromptHistory,
    stepPromptHistory,
    type PromptHistoryNavState,
    type MentionItem,
    type ComposerTriggerMatch,
    type SlashCommand,
    type SavedPrompt,
} from './mentionSlashTypes'
import { CheckpointBadge, buildCheckpoints, type Checkpoint } from './CheckpointUI'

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
    agentEngine?: AgentEngineMode
    onChangeAgentEngine?: (engine: AgentEngineMode) => void
    onOpenProviderSettings?: () => void
    onOpenProtocolsSettings?: () => void
    acpAgents?: AcpAgentEntry[]
    contextSkills?: ContextSkillItem[]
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
    planningMode?: AgentPlanningMode
    onTogglePlanningMode?: (mode: AgentPlanningMode) => void
    artifacts?: ArtifactRecord[]
    onOpenArtifacts?: (artifactId?: string) => void
    onOpenManager?: () => void
    managedAgentCount?: number
    managedAgentNeedsApproval?: boolean
    onToggleBrowser?: () => void
    isBrowserOpen?: boolean
    browserAgentActive?: boolean
    onApprovePlan?: () => void
    pendingPlan?: PlanStep[]
    sessions?: AgentChatSession[]
    activeSessionId?: string
    onSelectSession?: (sessionId: string) => void
    onDeleteSession?: (sessionId: string) => void
    onRenameSession?: (sessionId: string, newTitle: string) => void
    onForkSession?: (sessionId: string) => void
    problems?: Array<{ filePath: string; line: number; message: string; severity: string }>
    gitDiffFiles?: string[]
    terminalLastOutput?: string
    editorSelection?: string
    onRestoreCheckpoint?: (checkpoint: Checkpoint) => void
    workspaceFiles?: string[]
    workspaceFolders?: string[]
    composerDraftRequest?: { nonce: number; text: string } | null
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
}

function toolIcon(item: ToolCallItem, turnIsWorking = true) {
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
    agentEngine = 'auto',
    onChangeAgentEngine,
    onOpenProviderSettings,
    onOpenProtocolsSettings,
    acpAgents = [],
    contextSkills = [],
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
    planningMode = 'fast',
    onTogglePlanningMode,
    artifacts = [],
    onOpenArtifacts,
    onOpenManager,
    managedAgentCount = 0,
    managedAgentNeedsApproval = false,
    onToggleBrowser,
    isBrowserOpen = false,
    browserAgentActive = false,
    onApprovePlan,
    sessions,
    activeSessionId,
    onSelectSession,
    onDeleteSession,
    onRenameSession,
    onForkSession,
    problems = [],
    gitDiffFiles = [],
    terminalLastOutput = '',
    editorSelection = '',
    onRestoreCheckpoint,
    workspaceFiles = [],
    workspaceFolders = [],
    composerDraftRequest = null,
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
    const [expandedPhaseSegs, setExpandedPhaseSegs] = useState<Record<string, boolean>>({})
    const [expandedToolIds, setExpandedToolIds] = useState<Record<string, boolean>>({})
    const [expandedThoughts, setExpandedThoughts] = useState<Record<string, boolean>>({})
    const [expandedTurnFiles, setExpandedTurnFiles] = useState<Record<string, boolean>>({})
    const [changesTrayOpen, setChangesTrayOpen] = useState(true)
    const [showSessionDropdown, setShowSessionDropdown] = useState(false)
    const [sessionSearchQuery, setSessionSearchQuery] = useState('')
    const [customModelMode, setCustomModelMode] = useState(false)
    const [customModelInput, setCustomModelInput] = useState('')
    const [showModelPicker, setShowModelPicker] = useState(false)
    const [showEngineDropdown, setShowEngineDropdown] = useState(false)
    const [modelSearchQuery, setModelSearchQuery] = useState('')
    const [modelFilterTab, setModelFilterTab] = useState<'all' | 'cloud' | 'local'>('all')
    const [expandedModelFolders, setExpandedModelFolders] = useState<Record<string, boolean>>({})
    const sessionDropdownRef = useRef<HTMLDivElement>(null)
    const contextMenuRef = useRef<HTMLDivElement>(null)
    const modelPickerRef = useRef<HTMLDivElement>(null)
    const engineDropdownRef = useRef<HTMLDivElement>(null)
    const modelSearchRef = useRef<HTMLInputElement>(null)
    const imageInputRef = useRef<HTMLInputElement>(null)
    const fileInputRef = useRef<HTMLInputElement>(null)
    const composerInputRef = useRef<HTMLTextAreaElement>(null)
    const popoverRef = useRef<MentionSlashPopoverHandle>(null)
    const [composerTrigger, setComposerTrigger] = useState<ComposerTriggerMatch | null>(null)
    const [savedPrompts, setSavedPrompts] = useState<SavedPrompt[]>(() => loadSavedPrompts())
    const [persistedPromptHistory, setPersistedPromptHistory] = useState<string[]>(() => loadComposerPromptHistory())
    const promptHistoryNavRef = useRef<PromptHistoryNavState>({ historyIndex: -1, draftBeforeHistory: '' })
    const promptHistoryBrowsingUneditedRef = useRef(false)

    useEffect(() => {
        promptHistoryNavRef.current = { historyIndex: -1, draftBeforeHistory: '' }
        promptHistoryBrowsingUneditedRef.current = false
    }, [activeSessionId])

    useEffect(() => {
        if (!composerDraftRequest || !composerDraftRequest.text) return
        setInput((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${composerDraftRequest.text}` : composerDraftRequest.text))
        window.setTimeout(() => {
            composerInputRef.current?.focus()
        }, 20)
    }, [composerDraftRequest?.nonce])
    const [showSavePromptModal, setShowSavePromptModal] = useState(false)
    const [newPromptCommand, setNewPromptCommand] = useState('')
    const [newPromptLabel, setNewPromptLabel] = useState('')
    const [newPromptDesc, setNewPromptDesc] = useState('')
    const [newPromptTemplate, setNewPromptTemplate] = useState('')
    const timelineEndRef = useRef<HTMLDivElement>(null)
    const panelAsideRef = useRef<HTMLElement>(null)
    const [panelWidth, setPanelWidth] = useState<number>(380)

    useEffect(() => {
        const el = panelAsideRef.current
        if (!el || typeof ResizeObserver === 'undefined') return
        const updateWidth = () => {
            const w = Math.round(el.getBoundingClientRect().width)
            if (w > 0) setPanelWidth(w)
        }
        updateWidth()
        const ro = new ResizeObserver((entries) => {
            const w = Math.round(entries[0]?.contentRect?.width || el.getBoundingClientRect().width || 0)
            if (w > 0) setPanelWidth(w)
        })
        ro.observe(el)
        return () => ro.disconnect()
    }, [])

    const {
        compactHeaderLabels: isCompactHeaderLabels,
        compactSessionTitle: isCompactPanel,
        ultraNarrow: isUltraNarrowPanel,
        compactStatusLabel: isCompactStatusLabel,
    } = getAgentPanelHeaderLayout(panelWidth)

    const checkpoints = React.useMemo(() => buildCheckpoints(timeline), [timeline])
    const checkpointByTurnId = React.useMemo(() => {
        const m = new Map<string, Checkpoint>()
        for (const cp of checkpoints) m.set(cp.id, cp)
        return m
    }, [checkpoints])

    // ─── Mention & Slash autocomplete ────────────────────────────────
    const mentionItems = React.useMemo<MentionItem[]>(() => {
        const items: MentionItem[] = []
        const seenFileKeys = new Set<string>()
        const normKey = (p: string) => p.replace(/\\/g, '/').toLowerCase()
        const toRel = (fp: string) => {
            if (!workspaceRoot) return fp
            const nr = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '')
            const nfp = fp.replace(/\\/g, '/')
            if (nfp.toLowerCase().startsWith(nr.toLowerCase() + '/')) {
                return nfp.slice(nr.length + 1)
            }
            return fp
        }

        for (const fp of openFiles) {
            if (fp.startsWith('diff://')) continue
            const k = normKey(fp)
            if (seenFileKeys.has(k)) continue
            seenFileKeys.add(k)
            const name = fp.split(/[\\/]/).pop() || fp
            const rel = toRel(fp)
            const item: MentionItem = { kind: 'file', label: name, detail: rel, insertText: '', filePath: fp }
            item.insertText = buildMentionInsertText(item)
            items.push(item)
        }

        for (const fp of workspaceFiles.slice(0, 200)) {
            const k = normKey(fp)
            if (seenFileKeys.has(k)) continue
            seenFileKeys.add(k)
            const name = fp.split(/[\\/]/).pop() || fp
            const rel = toRel(fp)
            const item: MentionItem = { kind: 'file', label: name, detail: rel, insertText: '', filePath: fp }
            item.insertText = buildMentionInsertText(item)
            items.push(item)
        }

        for (const dir of workspaceFolders.slice(0, 80)) {
            const name = dir.split(/[\\/]/).pop() || dir
            const rel = toRel(dir)
            const item: MentionItem = { kind: 'folder', label: name, detail: rel, insertText: '', filePath: dir }
            item.insertText = buildMentionInsertText(item)
            items.push(item)
        }

        // Extract top-level / common symbols from open files for @symbol:
        if (openFileContents) {
            const seenSymbols = new Set<string>()
            const symRe = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|interface|type|enum|def|const)\s+([A-Za-z_][A-Za-z0-9_]*)/gm
            for (const [fp, content] of Object.entries(openFileContents)) {
                if (!content || fp.startsWith('diff://')) continue
                const rel = toRel(fp)
                symRe.lastIndex = 0
                let m: RegExpExecArray | null
                while ((m = symRe.exec(content)) !== null && seenSymbols.size < 80) {
                    const symName = m[1]
                    if (symName.length < 2 || seenSymbols.has(symName)) continue
                    seenSymbols.add(symName)
                    items.push({
                        kind: 'symbol',
                        label: symName,
                        detail: rel,
                        insertText: `@symbol:${symName}`,
                        filePath: fp,
                    })
                }
            }
        }

        items.push({
            kind: 'selection',
            label: '@selection',
            detail: editorSelection ? `${editorSelection.split('\n').length} line(s) selected` : 'No active selection',
            insertText: '@selection',
        })
        items.push({
            kind: 'problems',
            label: '@problems',
            detail: `${problems.length} diagnostic${problems.length === 1 ? '' : 's'}`,
            insertText: '@problems',
        })
        items.push({
            kind: 'diff',
            label: '@diff',
            detail: `${gitDiffFiles.length} changed file${gitDiffFiles.length === 1 ? '' : 's'}`,
            insertText: '@diff',
        })
        items.push({
            kind: 'terminal',
            label: '@terminal',
            detail: terminalLastOutput ? 'Recent terminal output' : 'No recent output',
            insertText: '@terminal',
        })
        return items
    }, [workspaceFiles, workspaceFolders, openFiles, openFileContents, workspaceRoot, problems.length, gitDiffFiles.length, terminalLastOutput, editorSelection])

    const slashCommands = React.useMemo<SlashCommand[]>(() => {
        const base = getAllSlashCommands(savedPrompts)
        const seen = new Set(base.map((c) => c.command.toLowerCase()))
        const skillCmds: SlashCommand[] = (contextSkills || [])
            .filter((s) => s.enabled && !seen.has(`/${s.name.toLowerCase()}`))
            .map((s) => ({
                command: `/${s.name}`,
                label: s.name,
                description: `[Skill] ${s.description}`,
                icon: 'BookOpen',
                promptTemplate: `Follow the "${s.name}" skill instructions (${s.filePath}):\n\n${s.instructions}`,
                category: 'general' as const,
                isCustom: false,
                id: s.id,
            }))
        return [...base, ...skillCmds]
    }, [savedPrompts, contextSkills])

    const promptHistory = React.useMemo(
        () => buildComposerPromptHistory(timeline, persistedPromptHistory),
        [timeline, persistedPromptHistory]
    )

    const refreshTriggerAtCursor = (val: string, cursorPos: number) => {
        setComposerTrigger(detectComposerTrigger(val, cursorPos))
    }

    const handleComposerChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        const val = e.target.value
        promptHistoryNavRef.current = { historyIndex: -1, draftBeforeHistory: '' }
        promptHistoryBrowsingUneditedRef.current = false
        setInput(val)
        refreshTriggerAtCursor(val, e.target.selectionStart ?? val.length)
    }

    const handleSelectMention = (item: MentionItem) => {
        const el = composerInputRef.current
        const trigger = composerTrigger
        if (!el || !trigger) return
        const cursorPos = el.selectionStart ?? input.length
        const token = item.insertText || buildMentionInsertText(item)
        const { nextValue, nextCursorPos } = applyTriggerReplacement(input, trigger.start, cursorPos, token)
        setInput(nextValue)
        setComposerTrigger(null)
        setTimeout(() => {
            el.focus()
            el.setSelectionRange(nextCursorPos, nextCursorPos)
        }, 0)
    }

    const handleSelectSlash = (cmd: SlashCommand) => {
        const el = composerInputRef.current
        const trigger = composerTrigger
        if (!el || !trigger) return
        const cursorPos = el.selectionStart ?? input.length
        const { nextValue, nextCursorPos } = applyTriggerReplacement(input, trigger.start, cursorPos, cmd.command)
        setInput(nextValue)
        setComposerTrigger(null)
        setTimeout(() => {
            el.focus()
            el.setSelectionRange(nextCursorPos, nextCursorPos)
        }, 0)
    }

    const handleOpenSavePrompt = () => {
        setComposerTrigger(null)
        setNewPromptCommand('')
        setNewPromptLabel('')
        setNewPromptDesc('')
        setNewPromptTemplate(input.trim() && !input.trim().startsWith('/') ? input.trim() : '{{selection_or_file}}')
        setShowSavePromptModal(true)
    }

    const handleSavePromptSubmit = () => {
        if (!newPromptCommand.trim() || !newPromptTemplate.trim()) return
        const updated = saveCustomPrompt({
            command: newPromptCommand,
            label: newPromptLabel.trim() || undefined,
            description: newPromptDesc.trim() || undefined,
            promptTemplate: newPromptTemplate,
        })
        setSavedPrompts(updated)
        setShowSavePromptModal(false)
    }

    const handleDeleteSavedPrompt = (idOrCmd: string) => {
        const updated = deleteCustomPrompt(idOrCmd)
        setSavedPrompts(updated)
    }

    const autoModelOption: ModelOption = AVAILABLE_MODELS.find((m) => m.id === 'auto') || {
        id: 'auto',
        name: 'Auto (Smart Route)',
        tag: 'local',
        capacity: 'Best working model',
    }
    const modelOptions = availableModels && availableModels.length > 0 ? availableModels : [autoModelOption]
    const usableModels = modelOptions.filter(
        (m) => m.id !== 'auto' && m.available !== false && !m.retired && !m.visionOnly
    )
    const readyModels = usableModels.filter((m) => !m.heavy)
    const heavyModels = usableModels.filter((m) => m.heavy)
    const cloudModels = usableModels.filter((m) => m.tag === 'cloud' || m.tag === 'cloud free')
    const localModels = usableModels
        .filter((m) => m.tag !== 'cloud' && m.tag !== 'cloud free')
        .sort((a, b) => Number(Boolean(a.heavy)) - Number(Boolean(b.heavy)))
    const hasStrongerReadyModel = readyModels.some(
        (m) => !/phi3|phi-3|1\.5b|0\.5b|1\.3b|tiny/i.test(m.id)
    )
    const hasCustomSelected = !modelOptions.some((m) => m.id === selectedModel)
    const activeModel = modelOptions.find((m) => m.id === selectedModel) || {
        id: selectedModel,
        name: selectedModel,
        tag: /(:cloud|-cloud)$/i.test(selectedModel) ? ('cloud' as const) : ('local' as const),
        capacity: 'Custom',
    }
    const activeSession = (sessions && sessions.find((s) => s.id === activeSessionId)) || (sessions && sessions[0])
    const isBusy = status === 'planning' || status === 'coding'

    const formatModelMeta = (m: ModelOption) => {
        const folder = resolveModelProviderFolder(m)
        if (m.id === 'auto') {
            return {
                displayName: 'Auto',
                bracketSpecs: 'Smart Route · Best Fit',
                rowBracketSpecs: 'Smart Route · Best Fit',
                isCloud: false,
                isAuto: true,
                specsList: ['Smart Route', 'Best Fit'] as string[],
                folder,
            }
        }
        const isCloud = m.tag === 'cloud' || m.tag === 'cloud free'
        const rawId = m.id || ''
        const idParamMatch = rawId.match(/(\d+(?:\.\d+)?[bm])(?=$|[^a-z0-9])/i)
        const capParamMatch = (m.capacity || '').match(/(\d+(?:\.\d+)?[bm])/i)
        const param =
            m.params ||
            (idParamMatch ? idParamMatch[1].toUpperCase() : undefined) ||
            (capParamMatch ? capParamMatch[1].toUpperCase() : undefined)

        let cleanName = (m.name || m.id || '').replace(/\s*\(Ollama\)\s*/i, '').replace(/\s+Cloud$/i, '').trim()
        if (param) {
            const escaped = param.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            cleanName = cleanName.replace(new RegExp(`\\s+${escaped}$`, 'i'), '').trim() || cleanName
        }

        const thinking =
            typeof m.thinking === 'boolean'
                ? m.thinking
                : /(r1|reasoner|o1|o3|o4|sonnet-4|opus-4|gemini-2\.5|qwen3|gpt-oss|kimi-k2|glm-5|minimax-m2)/i.test(rawId)
        const vision =
            typeof m.vision === 'boolean'
                ? m.vision
                : /(gpt-4o|gpt-4\.1|claude|gemini|-vl|llava|kimi-k2)/i.test(rawId)
        const tools = Boolean(m.tools)

        const specsList: string[] = []
        if (param) specsList.push(param)
        if (thinking) specsList.push('Thinking')
        if (vision) specsList.push('Vision')
        if (tools) specsList.push('Tools')
        if (!isCloud && typeof m.sizeGb === 'number' && m.sizeGb > 0) {
            specsList.push(`${m.sizeGb.toFixed(1)}GB`)
        }
        if (m.heavy) specsList.push('Low RAM')
        if (specsList.length <= (param ? 1 : 0)) {
            if (/mini|1\.5b|compact|light/i.test(rawId + ' ' + (m.capacity || ''))) specsList.push('Fast')
            else if (/coder|code/i.test(rawId)) specsList.push('Code')
        }

        const rowBracketSpecs = formatModelRowBracketSpecs({
            param,
            isCloud,
            sizeGb: m.sizeGb,
            rawId,
            capacity: m.capacity,
            hasCapabilityPills: Boolean(thinking || vision || tools || m.heavy),
        })

        return {
            displayName: cleanName,
            bracketSpecs: specsList.join(' · '),
            rowBracketSpecs,
            isCloud,
            isAuto: false,
            specsList,
            thinking,
            vision,
            tools,
            param,
            folder,
        }
    }

    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (sessionDropdownRef.current && !sessionDropdownRef.current.contains(e.target as Node)) {
                setShowSessionDropdown(false)
            }
            if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
                setShowContextMenu(false)
            }
            if (modelPickerRef.current && !modelPickerRef.current.contains(e.target as Node)) {
                setShowModelPicker(false)
                setModelSearchQuery('')
            }
            if (engineDropdownRef.current && !engineDropdownRef.current.contains(e.target as Node)) {
                setShowEngineDropdown(false)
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
        if (trimmed) {
            setPersistedPromptHistory(recordComposerPromptHistory(trimmed))
        }
        promptHistoryNavRef.current = { historyIndex: -1, draftBeforeHistory: '' }
        promptHistoryBrowsingUneditedRef.current = false
        onSendMessage(finalText, {
            images: pendingImages.length > 0 ? pendingImages : undefined,
            files: pendingFiles.length > 0 ? pendingFiles : undefined,
        })
        setInput('')
        setComposerTrigger(null)
        setPendingImages([])
        setPendingFiles([])
        setShowContextMenu(false)
    }

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        // Let the popover handle navigation keys first
        if (composerTrigger && popoverRef.current) {
            const handled = popoverRef.current.handleKeyDown(e)
            if (handled) {
                return
            }
        }
        if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
            const selStart = e.currentTarget.selectionStart ?? input.length
            const selEnd = e.currentTarget.selectionEnd ?? input.length
            const step = stepPromptHistory({
                direction: e.key === 'ArrowUp' ? 'up' : 'down',
                currentValue: input,
                selectionStart: selStart,
                selectionEnd: selEnd,
                history: promptHistory,
                state: promptHistoryNavRef.current,
                browsingUnedited: promptHistoryBrowsingUneditedRef.current,
            })
            if (step.handled) {
                e.preventDefault()
                promptHistoryNavRef.current = step.nextState
                promptHistoryBrowsingUneditedRef.current = step.nextState.historyIndex >= 0
                setInput(step.nextValue)
                setComposerTrigger(null)
                window.requestAnimationFrame(() => {
                    const el = composerInputRef.current
                    if (el) {
                        el.focus()
                        const pos = step.nextValue.length
                        el.setSelectionRange(pos, pos)
                    }
                })
                return
            }
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
            promptHistoryBrowsingUneditedRef.current = false
        }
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
            ref={panelAsideRef}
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
            className="w-full h-full bg-[#fafbfe] dark:bg-[#141320] flex flex-col justify-between shrink-0 overflow-hidden"
        >
            {/* 1. Minimalist Header */}
            <div className={`relative h-11 ${isUltraNarrowPanel ? 'px-2' : 'px-3'} border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-1 shrink-0 min-w-0`}>
                <div className="flex items-center gap-1.5 shrink-0 min-w-0">
                    <span className={`${isUltraNarrowPanel ? 'w-5 h-5' : 'w-6 h-6'} rounded-lg bg-[#5b46e8]/[0.11] dark:bg-[#7c5cff]/20 text-[#5b46e8] dark:text-[#9a82ff] flex items-center justify-center shrink-0`}>
                        <Sparkles size={isUltraNarrowPanel ? 11 : 13} />
                    </span>
                    <span className={`${isUltraNarrowPanel ? 'text-[12px]' : 'text-[12.5px]'} font-semibold text-[var(--ink)] dark:text-white tracking-tight shrink-0`}>
                        Shilpi
                    </span>
                    {isBusy ? (
                        <span
                            title="Working"
                            className={`${isUltraNarrowPanel ? 'px-1 py-0.5 text-[9.5px]' : 'px-1.5 py-0.5 text-[10px]'} rounded-full font-medium bg-[#5b46e8]/[0.10] text-[#5b46e8] dark:text-[#a792ff] flex items-center gap-1 shrink-0 whitespace-nowrap`}
                        >
                            <span className="w-1.5 h-1.5 rounded-full bg-[#5b46e8] dark:bg-[#9a82ff] animate-pulse" />
                            {!isCompactStatusLabel && <span>Working</span>}
                        </span>
                    ) : status === 'error' ? (
                        <span
                            title="Issue"
                            className={`${isUltraNarrowPanel ? 'px-1 py-0.5 text-[9.5px]' : 'px-1.5 py-0.5 text-[10px]'} rounded-full font-medium bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center gap-1 shrink-0 whitespace-nowrap`}
                        >
                            <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                            {!isCompactStatusLabel && <span>Issue</span>}
                        </span>
                    ) : (
                        <span
                            title="Ready"
                            className={`${isUltraNarrowPanel ? 'px-1 py-0.5 text-[9.5px]' : 'px-1.5 py-0.5 text-[10px]'} rounded-full font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 flex items-center gap-1 shrink-0 whitespace-nowrap`}
                        >
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                            {!isCompactStatusLabel && <span>Ready</span>}
                        </span>
                    )}
                </div>

                <div className="flex items-center justify-end gap-0.5 min-w-0 flex-1">
                    {sessions && sessions.length > 0 && (
                        <div
                            className={
                                isCompactHeaderLabels
                                    ? `static min-w-0 ${isCompactPanel ? 'shrink-0' : 'shrink max-w-[88px]'}`
                                    : 'relative min-w-0 shrink max-w-[88px]'
                            }
                            ref={sessionDropdownRef}
                        >
                            <button
                                onClick={() => setShowSessionDropdown((prev) => !prev)}
                                className={`flex items-center gap-1 w-full min-w-0 overflow-hidden ${isCompactPanel ? 'px-1 py-1' : 'px-1.5 py-1'} rounded-lg text-[10.5px] font-medium text-[var(--ink-2)] dark:text-slate-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.07] transition-colors`}
                                title={activeSession?.title ? `Switch chat (${activeSession.title})` : 'Switch chat'}
                            >
                                <MessageSquare size={11} className="text-[var(--ink-3)] shrink-0" />
                                {!isCompactPanel && (
                                    <span className="truncate min-w-0 flex-1">{activeSession?.title || 'Chat 1'}</span>
                                )}
                                <ChevronDown size={10} className="text-[var(--ink-3)] shrink-0" />
                            </button>

                            {showSessionDropdown && (
                                <div className={`absolute ${isCompactHeaderLabels ? 'left-2 right-2 top-full mt-1' : 'right-0 top-full mt-1.5 w-64'} rounded-xl bg-white dark:bg-[#1e2030] shadow-xl border border-black/[0.09] dark:border-white/10 p-1.5 z-50 text-xs`}>
                                    <div className="px-2 py-1 text-[10px] font-semibold tracking-wider text-[var(--ink-3)] uppercase border-b border-black/[0.06] dark:border-white/10 flex items-center justify-between">
                                        <span>Chats ({sessions.length})</span>
                                        <button
                                            onClick={() => {
                                                setShowSessionDropdown(false)
                                                setSessionSearchQuery('')
                                                onNewChat()
                                            }}
                                            className="text-[#5b46e8] dark:text-indigo-300 hover:underline flex items-center gap-0.5 lowercase font-medium"
                                        >
                                            <Plus size={10} /> new
                                        </button>
                                    </div>
                                    <div className="px-1.5 py-1.5 border-b border-black/[0.06] dark:border-white/10">
                                        <div className="relative flex items-center">
                                            <Search size={11} className="absolute left-2 text-[var(--ink-3)] pointer-events-none" />
                                            <input
                                                type="text"
                                                value={sessionSearchQuery}
                                                onChange={(e) => setSessionSearchQuery(e.target.value)}
                                                onClick={(e) => e.stopPropagation()}
                                                placeholder="Search chats..."
                                                className="w-full pl-6 pr-2 py-1 rounded-lg bg-black/[0.04] dark:bg-white/[0.06] text-[11px] text-[var(--ink)] dark:text-slate-200 placeholder:text-[var(--ink-3)] outline-none focus:ring-1 focus:ring-[#5b46e8]/40"
                                            />
                                        </div>
                                    </div>
                                    <div className="max-h-52 overflow-y-auto py-1 space-y-0.5">
                                        {filterChatSessions(sessions, sessionSearchQuery).map((s) => {
                                            const isCurr = s.id === (activeSessionId || activeSession?.id)
                                            const msgCount = (s.timeline || []).filter((t) => t.role === 'user').length
                                            return (
                                                <div
                                                    key={s.id}
                                                    onClick={() => {
                                                        onSelectSession?.(s.id)
                                                        setShowSessionDropdown(false)
                                                        setSessionSearchQuery('')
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
                                                        {onForkSession && (
                                                            <button
                                                                onClick={(e) => {
                                                                    e.stopPropagation()
                                                                    onForkSession(s.id)
                                                                    setShowSessionDropdown(false)
                                                                    setSessionSearchQuery('')
                                                                }}
                                                                title="Fork conversation"
                                                                className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-[var(--ink-3)] hover:text-[#5b46e8] transition-opacity"
                                                            >
                                                                <Copy size={11} />
                                                            </button>
                                                        )}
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
                                        {filterChatSessions(sessions, sessionSearchQuery).length === 0 && (
                                            <div className="px-2.5 py-2 text-[11px] text-[var(--ink-3)] text-center">
                                                No matching chats
                                            </div>
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {onToggleBrowser && (
                        <button
                            type="button"
                            onClick={onToggleBrowser}
                            title="Toggle Embedded Browser Subagent Pane"
                            className={`${isUltraNarrowPanel || isCompactHeaderLabels ? 'p-1' : 'px-1.5 py-1'} rounded-lg text-[10.5px] font-medium flex items-center gap-1 shrink-0 transition-colors ${
                                isBrowserOpen
                                    ? 'bg-[#5b46e8]/15 text-[#5b46e8] dark:text-[#a792ff]'
                                    : 'text-[var(--ink-2)] dark:text-slate-300 hover:text-[var(--ink)] hover:bg-black/[0.04] dark:hover:bg-white/[0.07]'
                            }`}
                        >
                            <Globe size={11} className={browserAgentActive ? 'text-amber-500 animate-pulse' : 'text-[#5b46e8] dark:text-[#a792ff]'} />
                            {!isCompactHeaderLabels && <span>Browser</span>}
                        </button>
                    )}

                    {onOpenManager && (
                        <button
                            type="button"
                            onClick={onOpenManager}
                            title={managedAgentCount > 0 ? `Multi-Agent Manager (${managedAgentCount} active)` : 'Open Multi-Agent Manager & Parallel Git Worktrees'}
                            className={`${isUltraNarrowPanel || isCompactHeaderLabels ? 'p-1' : 'px-1.5 py-1'} rounded-lg text-[10.5px] font-medium text-[var(--ink-2)] dark:text-slate-300 hover:text-[var(--ink)] hover:bg-black/[0.04] dark:hover:bg-white/[0.07] flex items-center gap-0.5 shrink-0 transition-colors`}
                        >
                            <Users size={11} className={managedAgentNeedsApproval ? 'text-amber-500 animate-pulse' : 'text-[#5b46e8] dark:text-[#a792ff]'} />
                            {!isCompactHeaderLabels && <span>Agents</span>}
                            {managedAgentCount > 0 && (
                                <span
                                    className={`px-1 rounded text-[9px] font-mono ${
                                        managedAgentNeedsApproval
                                            ? 'bg-amber-500 text-white'
                                            : 'bg-[#5b46e8]/15 text-[#5b46e8] dark:text-[#a792ff]'
                                    }`}
                                >
                                    {managedAgentCount}
                                </span>
                            )}
                        </button>
                    )}

                    {onOpenArtifacts && (
                        <button
                            type="button"
                            onClick={() => onOpenArtifacts()}
                            title={`View Artifacts, Plans & Inline Review History (${artifacts.length})`}
                            className={`${isUltraNarrowPanel || isCompactHeaderLabels ? 'p-1' : 'px-1.5 py-1'} rounded-lg text-[10.5px] font-medium text-[var(--ink-2)] dark:text-slate-300 hover:text-[var(--ink)] hover:bg-black/[0.04] dark:hover:bg-white/[0.07] flex items-center gap-0.5 shrink-0 transition-colors`}
                        >
                            <History size={11} className="text-[#5b46e8] dark:text-[#a792ff]" />
                            {!isCompactHeaderLabels && <span>Artifacts</span>}
                            {artifacts.length > 0 && (
                                <span className="px-1 rounded bg-[#5b46e8]/15 text-[#5b46e8] dark:text-[#a792ff] text-[9px] font-mono">
                                    {artifacts.length}
                                </span>
                            )}
                        </button>
                    )}

                    <button
                        onClick={onNewChat}
                        title="New Chat"
                        className="p-1 rounded-lg text-[var(--ink-2)] dark:text-slate-300 hover:text-[var(--ink)] hover:bg-black/[0.04] dark:hover:bg-white/[0.07] shrink-0 transition-colors"
                    >
                        <Plus size={13} />
                    </button>
                </div>
            </div>

            {/* 2. Compact Minimalist Context & Mode Strip */}
            <div className={`relative ${isUltraNarrowPanel ? 'px-2.5' : 'px-3.5'} py-1.5 border-b border-black/[0.05] dark:border-white/[0.07] bg-black/[0.012] dark:bg-white/[0.015] flex flex-col gap-1.5 shrink-0`}>
                <div className="flex items-center justify-between gap-1 min-w-0 flex-wrap gap-y-1">
                    <div className="min-w-0 flex-1 flex items-center overflow-hidden">
                        {currentFilePath ? (
                            <button
                                type="button"
                                onClick={() => onOpenFile?.(currentFilePath)}
                                className="px-2 py-0.5 rounded-lg bg-black/[0.03] dark:bg-white/[0.05] hover:bg-black/[0.06] text-[var(--ink-2)] dark:text-slate-300 text-[10.5px] font-mono flex items-center gap-1 min-w-0 max-w-full overflow-hidden transition-colors"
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
                    </div>

                    <div className="flex items-center gap-1 shrink-0 ml-auto">
                    {onChangeAgentEngine && (
                        <div ref={engineDropdownRef} className={isCompactPanel ? 'static shrink-0' : 'relative shrink-0'}>
                            {(() => {
                                const isAcp = agentEngine.startsWith('acp:')
                                const enabledAcp = (acpAgents || []).filter((a) => a.enabled)
                                const activeAcp = isAcp
                                    ? enabledAcp.find((a) => `acp:${a.id}` === agentEngine) ||
                                      (acpAgents || []).find((a) => `acp:${a.id}` === agentEngine)
                                    : undefined
                                const label = isAcp
                                    ? activeAcp?.name || 'ACP Agent'
                                    : agentEngine === 'auto'
                                    ? 'Hybrid'
                                    : agentEngine === 'opencode'
                                    ? 'Shilpi 2'
                                    : 'Shilpi Classic'
                                return (
                                    <>
                                        <button
                                            type="button"
                                            onClick={() => setShowEngineDropdown((p) => !p)}
                                            className={`px-1.5 py-0.5 rounded-lg text-[10px] font-medium flex items-center gap-1 shrink-0 transition-colors ${
                                                isAcp
                                                    ? 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                                                    : agentEngine === 'opencode'
                                                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                                    : agentEngine === 'classic'
                                                    ? 'bg-amber-500/12 text-amber-700 dark:text-amber-300'
                                                    : 'bg-black/[0.03] dark:bg-white/[0.05] text-[var(--ink-2)] dark:text-slate-300 hover:bg-black/[0.06]'
                                            }`}
                                            title="Switch coding engine or external ACP agent"
                                        >
                                            {isAcp ? (
                                                <Bot size={10} className="shrink-0" />
                                            ) : (
                                                <Cpu size={10} className="shrink-0" />
                                            )}
                                            <span className={`${isUltraNarrowPanel ? 'max-w-[66px]' : 'max-w-[92px]'} truncate`}>{label}</span>
                                            <ChevronDown size={9} className="shrink-0 opacity-70" />
                                        </button>

                                        {showEngineDropdown && (
                                            <div className={`absolute ${isCompactPanel ? 'left-2 right-2 top-[calc(100%+4px)]' : 'right-0 top-[calc(100%+4px)] w-56'} rounded-xl border border-black/[0.10] dark:border-white/[0.12] bg-white dark:bg-[#191b27] shadow-xl z-50 py-1 text-[11px]`}>
                                                <div className="px-2.5 py-1 text-[9.5px] font-semibold uppercase tracking-wider text-[var(--ink-3)]">
                                                    Built-in Engines
                                                </div>
                                                {(
                                                    [
                                                        { id: 'auto', title: 'Hybrid (Auto)', desc: 'Shilpi 2 + Classic fallback' },
                                                        { id: 'opencode', title: 'Shilpi 2', desc: 'OpenCode + LSP + MCP' },
                                                        { id: 'classic', title: 'Shilpi Classic', desc: 'Compact harness + MCP' },
                                                    ] as const
                                                ).map((item) => (
                                                    <button
                                                        key={item.id}
                                                        type="button"
                                                        onClick={() => {
                                                            onChangeAgentEngine(item.id)
                                                            setShowEngineDropdown(false)
                                                        }}
                                                        className={`w-full px-2.5 py-1.5 text-left flex items-center justify-between hover:bg-black/[0.04] dark:hover:bg-white/[0.06] ${
                                                            agentEngine === item.id
                                                                ? 'text-[#5b46e8] dark:text-[#a78bfa] font-semibold'
                                                                : 'text-[var(--ink)] dark:text-slate-200'
                                                        }`}
                                                    >
                                                        <div>
                                                            <div>{item.title}</div>
                                                            <div className="text-[9.5px] text-[var(--ink-3)] font-normal">
                                                                {item.desc}
                                                            </div>
                                                        </div>
                                                        {agentEngine === item.id && <Check size={11} />}
                                                    </button>
                                                ))}

                                                {enabledAcp.length > 0 && (
                                                    <>
                                                        <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />
                                                        <div className="px-2.5 py-1 text-[9.5px] font-semibold uppercase tracking-wider text-[var(--ink-3)]">
                                                            External ACP Agents
                                                        </div>
                                                        {enabledAcp.map((ag) => {
                                                            const modeId: AgentEngineMode = `acp:${ag.id}`
                                                            const selected = agentEngine === modeId
                                                            return (
                                                                <button
                                                                    key={ag.id}
                                                                    type="button"
                                                                    onClick={() => {
                                                                        onChangeAgentEngine(modeId)
                                                                        setShowEngineDropdown(false)
                                                                    }}
                                                                    className={`w-full px-2.5 py-1.5 text-left flex items-center justify-between hover:bg-black/[0.04] dark:hover:bg-white/[0.06] ${
                                                                        selected
                                                                            ? 'text-indigo-600 dark:text-indigo-300 font-semibold'
                                                                            : 'text-[var(--ink)] dark:text-slate-200'
                                                                    }`}
                                                                >
                                                                    <div className="min-w-0">
                                                                        <div className="truncate flex items-center gap-1">
                                                                            <Bot size={10} className="shrink-0" />
                                                                            <span className="truncate">{ag.name}</span>
                                                                        </div>
                                                                        <div className="text-[9.5px] font-mono text-[var(--ink-3)] truncate">
                                                                            {ag.command}
                                                                        </div>
                                                                    </div>
                                                                    {selected && <Check size={11} className="shrink-0" />}
                                                                </button>
                                                            )
                                                        })}
                                                    </>
                                                )}

                                                {onOpenProtocolsSettings && (
                                                    <>
                                                        <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setShowEngineDropdown(false)
                                                                onOpenProtocolsSettings()
                                                            }}
                                                            className="w-full px-2.5 py-1.5 text-left flex items-center gap-1.5 text-[#5b46e8] dark:text-[#a78bfa] hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                                                        >
                                                            <Plug size={11} />
                                                            <span>Configure MCP / ACP...</span>
                                                        </button>
                                                    </>
                                                )}
                                            </div>
                                        )}
                                    </>
                                )
                            })()}
                        </div>
                    )}

                    {onOpenProviderSettings && (
                        <button
                            type="button"
                            onClick={onOpenProviderSettings}
                            className="p-1 rounded-lg bg-black/[0.03] dark:bg-white/[0.05] hover:bg-black/[0.06] text-[var(--ink-3)] hover:text-[var(--ink)] dark:hover:text-white shrink-0 transition-colors"
                            title="Configure Local Servers & Cloud API Keys"
                        >
                            <SlidersHorizontal size={10} />
                        </button>
                    )}

                    {onTogglePlanningMode && (
                        <button
                            type="button"
                            onClick={() => onTogglePlanningMode(planningMode === 'plan' ? 'fast' : 'plan')}
                            className={`${isUltraNarrowPanel ? 'px-1.5' : 'px-2'} py-0.5 rounded-lg text-[10.5px] font-medium flex items-center gap-1 shrink-0 transition-colors ${
                                planningMode === 'plan'
                                    ? 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                                    : 'bg-black/[0.03] dark:bg-white/[0.05] text-[var(--ink-3)] dark:text-slate-400 hover:text-[var(--ink)]'
                            }`}
                            title={
                                planningMode === 'plan'
                                    ? 'Plan Mode: drafts an implementation plan for your approval before making edits'
                                    : 'Fast Mode: executes edits directly — click to switch to Plan Mode'
                            }
                        >
                            <ClipboardList size={10} />
                            <span>{planningMode === 'plan' ? 'Plan' : 'Fast'}</span>
                        </button>
                    )}

                    <button
                        type="button"
                        onClick={() => onToggleAskBeforeEditing(!askBeforeEditing)}
                        className={`${isUltraNarrowPanel ? 'px-1.5' : 'px-2'} py-0.5 rounded-lg text-[10.5px] font-medium shrink-0 transition-colors ${
                            askBeforeEditing
                                ? 'bg-[#5b46e8]/12 text-[#5b46e8] dark:text-[#a792ff]'
                                : 'bg-black/[0.03] dark:bg-white/[0.05] text-[var(--ink-3)] dark:text-slate-400 hover:text-[var(--ink)]'
                        }`}
                        title="Auto-edit applies changes live with instant Reject rollback; Review first previews before saving"
                    >
                        {askBeforeEditing ? 'Review' : 'Auto'}
                    </button>
                    </div>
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
            <div className="flex-1 overflow-y-auto overflow-x-hidden px-4 py-4 flex flex-col gap-4 font-['Geist'] text-xs min-h-0 shilpi-chat-selectable select-text cursor-auto">
                {timeline.map((entry, idx) => {
                    // User Prompt Bubble + Image/File attachments + Copy / Redo controls
                    if (entry.role === 'user') {
                        const msgText = entry.content || ''
                        const imgs = entry.attachedImages || []
                        const ctxFiles = entry.attachedFiles || []
                        const isCopied = copiedMsgId === entry.id
                        return (
                            <div key={entry.id} className="group flex flex-col items-end gap-1.5 shrink-0 min-w-0 max-w-full">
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
                                <div className="max-w-[90%] px-3.5 py-2.5 rounded-2xl rounded-tr-sm bg-[#edeafd] dark:bg-[#272445] text-[#16151f] dark:text-[#f3f2f8] border border-[#5b46e8]/18 dark:border-[#7c5cff]/25 leading-[1.55] text-[12.5px] select-text min-w-0 break-words [overflow-wrap:anywhere]">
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

                    // Antigravity-Style Turn Block (Working -> Thinking -> Single Task Card + Single Dropdown -> Completion)
                    if (entry.role === 'turn') {
                        const tools = entry.tools || []
                        const steps = entry.steps || []
                        const phaseSegments = entry.phaseSegments || []
                        const archivedCount = entry.archivedToolCount || 0
                        const activeTools = tools.slice(archivedCount)
                        const fileChanges = entry.fileChanges || []
                        const turnFilesExpanded = !!expandedTurnFiles[entry.id]
                        const totalAdded = entry.totalAdded ?? fileChanges.reduce((acc, f) => acc + (f.added || 0), 0)
                        const totalRemoved = entry.totalRemoved ?? fileChanges.reduce((acc, f) => acc + (f.removed || 0), 0)
                        const processOpen = expandedProcesses[entry.id] ?? false
                        const isEarlyPhase = steps.length === 0 && activeTools.length === 0 && phaseSegments.length === 0
                        const hasVisibleBody =
                            entry.isWorking ||
                            steps.length > 0 ||
                            tools.length > 0 ||
                            phaseSegments.length > 0 ||
                            fileChanges.length > 0 ||
                            Boolean(entry.summary || entry.content || entry.thoughtText)
                        if (!hasVisibleBody) return null
                        const hasActiveDropdown = activeTools.length > 0 || (entry.isWorking && !isEarlyPhase) || (!entry.isWorking && !!entry.thoughtText && tools.length === 0)
                        const headerSummary = entry.isWorking
                            ? entry.currentActivity || (activeTools.length > 0 ? summarizeToolGroup(activeTools) : 'Working')
                            : summarizeToolGroup(activeTools.length > 0 ? activeTools : tools)
                        const canClickFile = (t: string) => /\.[a-zA-Z0-9]{1,8}$/.test(t) && !t.includes(' ')

                        const renderToolRows = (toolList: ToolCallItem[]) =>
                            toolList.map((tool) => {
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
                                            <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
                                                {toolIcon(tool, entry.isWorking !== false)}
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
                                                        isRunning={tool.status === 'running' && entry.isWorking !== false}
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
                                            <div className={`mx-2 mb-1 px-2.5 py-1.5 rounded-lg text-[10.5px] font-mono leading-relaxed whitespace-pre-wrap break-words border select-text ${
                                                tool.status === 'error'
                                                    ? 'bg-rose-500/[0.06] border-rose-500/20 text-rose-700 dark:text-rose-300'
                                                    : 'bg-black/[0.03] dark:bg-white/[0.04] border-black/[0.06] dark:border-white/[0.08] text-[var(--ink-2)] dark:text-slate-300'
                                            }`}>
                                                {tool.detail}
                                            </div>
                                        )}
                                    </div>
                                )
                            })

                        return (
                            <div key={entry.id} className="flex flex-col gap-2.5 animate-in fade-in duration-150 shrink-0 min-w-0 max-w-full">
                                {/* Stage 1: Clean "Working" / "Thinking" State before Tasks Card arrives */}
                                {isEarlyPhase && entry.isWorking && (
                                    <div className="flex flex-col gap-1.5">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                if (entry.thoughtText) {
                                                    setExpandedThoughts((p) => ({ ...p, [entry.id]: !p[entry.id] }))
                                                }
                                            }}
                                            className={`w-full flex items-center justify-between gap-2 px-1 py-0.5 rounded-lg text-left ${
                                                entry.thoughtText ? 'hover:bg-black/[0.03] dark:hover:bg-white/[0.04]' : 'cursor-default'
                                            }`}
                                        >
                                            <div className="flex items-center gap-2 min-w-0">
                                                <ShilpiSpinner size={14} />
                                                <span className="text-[12px] font-medium shilpi-working-text">
                                                    {deriveInitialPhaseLabel(entry)}
                                                </span>
                                            </div>
                                            <div className="flex items-center gap-1.5 shrink-0 text-[11px] text-[var(--ink-3)] dark:text-slate-400">
                                                <LiveElapsedTimer
                                                    startedAt={entry.startedAt || entry.timestamp}
                                                    durationMs={entry.thinkingMs}
                                                    isRunning
                                                />
                                                {entry.thoughtText && (expandedThoughts[entry.id] ? <ChevronDown size={12} /> : <ChevronRight size={12} />)}
                                            </div>
                                        </button>
                                        {entry.thoughtText && expandedThoughts[entry.id] && (
                                            <div className="px-2.5 py-1.5 rounded-lg border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.025] text-[11px] text-[var(--ink-3)] dark:text-slate-400 leading-relaxed whitespace-pre-wrap max-h-44 overflow-y-auto select-text">
                                                {entry.thoughtText}
                                            </div>
                                        )}
                                    </div>
                                )}

                                {/* Collapsed Completed Phases (keeps finished steps concise above active Task Card) */}
                                {phaseSegments.length > 0 && (
                                    <div className="flex flex-col gap-1">
                                        {phaseSegments.map((seg) => {
                                            const segOpen = !!expandedPhaseSegs[seg.id]
                                            return (
                                                <div key={seg.id} className="flex flex-col gap-0.5">
                                                    <button
                                                        type="button"
                                                        onClick={() => setExpandedPhaseSegs((p) => ({ ...p, [seg.id]: !segOpen }))}
                                                        className="w-fit flex items-center gap-1.5 px-1 py-0.5 rounded-md text-[11.5px] text-[var(--ink-3)] dark:text-slate-400 hover:text-[var(--ink)] dark:hover:text-white hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors"
                                                    >
                                                        <span>{seg.summary}</span>
                                                        {segOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                                                    </button>
                                                    {seg.note && (
                                                        <div className="px-1 text-[11.5px] text-[var(--ink-2)] dark:text-slate-300 leading-relaxed">
                                                            {seg.note}
                                                        </div>
                                                    )}
                                                    {segOpen && seg.tools.length > 0 && (
                                                        <div className="pl-2.5 ml-1.5 border-l border-black/[0.08] dark:border-white/[0.10] flex flex-col gap-0.5 py-0.5">
                                                            {renderToolRows(seg.tools)}
                                                        </div>
                                                    )}
                                                </div>
                                            )
                                        })}
                                    </div>
                                )}

                                {/* Intermediate Explanation right above Task Checklist Card */}
                                {entry.isWorking && entry.progressNote && !phaseSegments.some((s) => s.note === entry.progressNote) && (
                                    <div className="px-1 text-[11.5px] text-[var(--ink-2)] dark:text-slate-300 leading-relaxed">
                                        {entry.progressNote}
                                    </div>
                                )}

                                {/* THE SINGLE Task Checklist Card — Positioned Directly Above the Active Activity Dropdown */}
                                {steps.length > 0 && (
                                    <div className="rounded-xl border border-black/[0.08] dark:border-white/[0.09] bg-black/[0.015] dark:bg-white/[0.025] px-3 py-2.5 flex flex-col gap-1.5">
                                        {steps.map((st) => (
                                            <div key={st.id} className="flex items-center gap-2 text-[11.5px]">
                                                {(() => {
                                                    const effectiveStatus =
                                                        st.status === 'in_progress' && entry.isWorking === false
                                                            ? 'failed'
                                                            : st.status
                                                    return (
                                                        <>
                                                            {effectiveStatus === 'completed' ? (
                                                                <CheckCircle2 size={13} className="text-[#0f9d74] dark:text-emerald-400 shrink-0" />
                                                            ) : effectiveStatus === 'in_progress' ? (
                                                                <ShilpiStepDots size={13} />
                                                            ) : effectiveStatus === 'failed' ? (
                                                                <AlertCircle size={13} className="text-[#e5484d] shrink-0" />
                                                            ) : (
                                                                <Circle size={13} strokeWidth={1.6} className="text-[var(--ink-3)] shrink-0 opacity-55" />
                                                            )}
                                                            <span
                                                                className={
                                                                    effectiveStatus === 'in_progress'
                                                                        ? 'font-medium text-[var(--ink)] dark:text-white'
                                                                        : effectiveStatus === 'completed'
                                                                        ? 'text-[var(--ink-2)] dark:text-slate-300'
                                                                        : effectiveStatus === 'failed'
                                                                        ? 'text-rose-600 dark:text-rose-400'
                                                                        : 'text-[var(--ink-3)] dark:text-slate-500'
                                                                }
                                                            >
                                                                {st.title}
                                                            </span>
                                                        </>
                                                    )
                                                })()}
                                            </div>
                                        ))}
                                    </div>
                                )}

                                {/* THE SINGLE Collapsible Activity Dropdown — Directly Below the Task Checklist Card */}
                                {hasActiveDropdown && (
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

                                        {processOpen && (activeTools.length > 0 || entry.thoughtText) && (
                                            <div className="pl-2.5 ml-1.5 border-l border-black/[0.08] dark:border-white/[0.10] flex flex-col gap-1 py-0.5">
                                                {entry.thoughtText && (() => {
                                                    const thoughtOpen = !!expandedThoughts[entry.id]
                                                    const thoughtCopyId = `${entry.id}-thought`
                                                    return (
                                                        <div className="rounded-lg border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.025] shrink-0 overflow-hidden my-0.5">
                                                            <div className="flex items-center justify-between gap-2 px-2 py-1">
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setExpandedThoughts((p) => ({ ...p, [entry.id]: !thoughtOpen }))}
                                                                    className="flex items-center gap-1.5 text-[10.5px] font-medium text-[var(--ink-2)] dark:text-slate-300 hover:text-[var(--ink)] dark:hover:text-white transition-colors min-w-0"
                                                                >
                                                                    {thoughtOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                                                                    <span>Thinking trace</span>
                                                                    <span className="text-[10px] font-mono text-[var(--ink-3)] opacity-75">
                                                                        ({entry.thoughtText.length.toLocaleString()} chars)
                                                                    </span>
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => copyUserMessage(entry.thoughtText || '', thoughtCopyId)}
                                                                    className="px-1.5 py-0.5 rounded hover:bg-black/[0.05] dark:hover:bg-white/[0.08] text-[10px] text-[var(--ink-3)] hover:text-[var(--ink)] dark:hover:text-white flex items-center gap-1 shrink-0"
                                                                    title="Copy thinking trace"
                                                                >
                                                                    {copiedMsgId === thoughtCopyId ? <Check size={10} className="text-emerald-500" /> : <Copy size={10} />}
                                                                    <span>{copiedMsgId === thoughtCopyId ? 'Copied' : 'Copy'}</span>
                                                                </button>
                                                            </div>
                                                            {thoughtOpen && (
                                                                <div className="px-2.5 pb-2 pt-1 border-t border-black/[0.05] dark:border-white/[0.06] text-[11px] text-[var(--ink-3)] dark:text-slate-400 leading-relaxed whitespace-pre-wrap max-h-48 overflow-y-auto select-text">
                                                                    {entry.thoughtText}
                                                                </div>
                                                            )}
                                                        </div>
                                                    )
                                                })()}
                                                {renderToolRows(activeTools)}
                                            </div>
                                        )}
                                    </div>
                                )}

                                {/* Borderless Clean Summary Prose */}
                                {(entry.summary || entry.content) && (() => {
                                    const replyText = entry.summary || entry.content || ''
                                    const replyCopyId = `${entry.id}-reply`
                                    return (
                                        <div className="group/reply pt-0.5 flex flex-col gap-1">
                                            <MarkdownContent
                                                content={replyText}
                                                onOpenFile={onOpenFile}
                                                onApplyCodeBlock={onApplyCodeBlock}
                                            />
                                            {!entry.isWorking && (
                                                <div className="flex items-center justify-end">
                                                    <button
                                                        type="button"
                                                        onClick={() => copyUserMessage(replyText, replyCopyId)}
                                                        className="px-1.5 py-0.5 rounded-md text-[10.5px] text-[var(--ink-3)] dark:text-slate-400 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] hover:text-[var(--ink)] dark:hover:text-white flex items-center gap-1 transition-colors"
                                                        title="Copy response"
                                                    >
                                                        {copiedMsgId === replyCopyId ? (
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
                                                </div>
                                            )}
                                        </div>
                                    )
                                })()}

                                {/* Sleek Per-Turn Changed Files Pill */}
                                {fileChanges.length > 0 && (
                                    <div className="rounded-xl border border-black/[0.08] dark:border-white/[0.10] bg-black/[0.02] dark:bg-white/[0.03] shrink-0 overflow-hidden">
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

                                {/* Phase B: Inline Turn Checkpoint Badge */}
                                {onRestoreCheckpoint && checkpointByTurnId.has(entry.id) && (
                                    <CheckpointBadge
                                        checkpoint={checkpointByTurnId.get(entry.id)!}
                                        isLatest={checkpoints.length > 0 && checkpoints[checkpoints.length - 1].id === entry.id}
                                        onRestore={(cp) => onRestoreCheckpoint(cp)}
                                    />
                                )}

                                {/* Phase D: Turn Artifact Review Chips */}
                                {onOpenArtifacts && (() => {
                                    const turnArtifacts = artifacts.filter(
                                        (a) => a.turnId === entry.id || a.id === entry.planArtifactId || entry.artifactIds?.includes(a.id)
                                    )
                                    if (turnArtifacts.length === 0) return null
                                    return (
                                        <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                                            {turnArtifacts.map((art) => {
                                                const openCnt = (art.comments || []).filter((c) => c.status === 'open').length
                                                return (
                                                    <button
                                                        key={art.id}
                                                        type="button"
                                                        onClick={() => onOpenArtifacts(art.id)}
                                                        className={`px-2 py-0.5 rounded-lg text-[10.5px] font-medium border flex items-center gap-1 transition-colors ${
                                                            art.kind === 'plan' && art.status !== 'approved'
                                                                ? 'border-[#5b46e8]/40 bg-[#5b46e8]/12 text-[#5b46e8] dark:text-[#a792ff] hover:bg-[#5b46e8]/20'
                                                                : 'border-black/[0.08] dark:border-white/[0.10] bg-black/[0.02] dark:bg-white/[0.03] text-[var(--ink-2)] dark:text-slate-300 hover:border-[#5b46e8]/40'
                                                        }`}
                                                    >
                                                        <History size={10} />
                                                        <span>
                                                            {art.kind === 'plan'
                                                                ? art.status === 'approved'
                                                                    ? 'Plan (Approved)'
                                                                    : 'Review Plan'
                                                                : art.kind === 'walkthrough'
                                                                ? 'Walkthrough'
                                                                : art.kind === 'diff'
                                                                ? 'Diff Artifact'
                                                                : art.kind === 'task_list'
                                                                ? 'Task List'
                                                                : art.title}
                                                        </span>
                                                        {openCnt > 0 && (
                                                            <span className="px-1 rounded-full bg-[#5b46e8] text-white text-[9px]">
                                                                {openCnt}
                                                            </span>
                                                        )}
                                                    </button>
                                                )
                                            })}
                                        </div>
                                    )
                                })()}

                                {entry.tokenUsage && entry.tokenUsage.totalTokens > 0 && !entry.isWorking && (
                                    <div
                                        className="text-[10px] font-mono text-[var(--ink-3)] dark:text-slate-500 pt-0.5 flex items-center gap-1.5"
                                        title={`Input: ${entry.tokenUsage.inputTokens} tok · Output: ${entry.tokenUsage.outputTokens} tok${entry.tokenUsage.estimated ? ' (estimated)' : ''}`}
                                    >
                                        <span>
                                            {entry.tokenUsage.estimated ? '~' : ''}
                                            {formatTokenCount(entry.tokenUsage.totalTokens)}
                                        </span>
                                        <span>·</span>
                                        <span>{formatCostUsd(entry.tokenUsage.estimatedCostUsd)}</span>
                                    </div>
                                )}
                            </div>
                        )
                    }

                    // Legacy step line
                    if (entry.role === 'step') {
                        return (
                            <div key={entry.id} className="flex items-start gap-2 text-[11px] text-[var(--ink-3)] dark:text-slate-400 pl-1 shrink-0 min-w-0 max-w-full">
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
                                className="p-3 rounded-xl border border-black/[0.08] dark:border-white/10 bg-black/[0.02] dark:bg-white/[0.03] flex flex-col gap-2 shrink-0 min-w-0 max-w-full"
                            >
                                <div className="flex items-center justify-between text-xs font-semibold text-[var(--ink)] dark:text-white">
                                    <span>Implementation Plan</span>
                                    <span className="text-[10px] text-[var(--ink-3)] font-normal">
                                        {entry.steps.filter((s) => s.status === 'completed').length}/{entry.steps.length} done
                                    </span>
                                </div>
                                <div className="flex flex-col gap-1.5">
                                    {entry.steps.map((st) => {
                                        const effectiveStatus =
                                            st.status === 'in_progress' && entry.isWorking === false ? 'failed' : st.status
                                        return (
                                            <div key={st.id} className="flex items-start gap-2 text-xs">
                                                {effectiveStatus === 'completed' ? (
                                                    <CheckCircle2 size={13} className="text-[#0f9d74] mt-0.5 shrink-0" />
                                                ) : effectiveStatus === 'in_progress' ? (
                                                    <ShilpiSpinner size={13} className="mt-0.5" />
                                                ) : effectiveStatus === 'failed' ? (
                                                    <AlertCircle size={13} className="text-[#e5484d] mt-0.5 shrink-0" />
                                                ) : (
                                                    <Circle size={13} className="text-[var(--ink-3)] mt-0.5 shrink-0" />
                                                )}
                                                <span className="leading-snug text-[var(--ink)] dark:text-slate-100">{st.title}</span>
                                            </div>
                                        )
                                    })}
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
                                className="px-3 py-2 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.05] flex items-center justify-between text-[11.5px] shrink-0 min-w-0 max-w-full"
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
                                className="p-3 rounded-xl border border-rose-500/25 bg-rose-500/[0.04] flex flex-col gap-2 shrink-0 min-w-0 max-w-full overflow-hidden"
                            >
                                <div className="flex items-start justify-between gap-2 text-rose-600 dark:text-rose-400 min-w-0">
                                    <div className="flex items-start gap-2 min-w-0 flex-1">
                                        <AlertCircle size={14} className="shrink-0 mt-0.5" />
                                        <span className="font-semibold text-xs text-[var(--ink)] dark:text-white min-w-0 break-words [overflow-wrap:anywhere]">
                                            {is410 ? 'Model retired' : err.title || 'Unable to complete'}
                                        </span>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => copyUserMessage(err.message || err.title, `${entry.id}-err`)}
                                        className="px-1.5 py-0.5 rounded hover:bg-rose-500/10 text-[10.5px] text-[var(--ink-3)] hover:text-[var(--ink)] dark:hover:text-white flex items-center gap-1 shrink-0"
                                        title="Copy error message"
                                    >
                                        {copiedMsgId === `${entry.id}-err` ? <Check size={10} className="text-emerald-500" /> : <Copy size={10} />}
                                        <span>{copiedMsgId === `${entry.id}-err` ? 'Copied' : 'Copy'}</span>
                                    </button>
                                </div>
                                <p className="text-xs text-[var(--ink-2)] dark:text-slate-300 leading-relaxed select-text min-w-0 break-words [overflow-wrap:anywhere]">
                                    {is410
                                        ? `Selected model was retired. Suggested replacement: ${err.suggestedModel || 'phi3:mini'}.`
                                        : err.message}
                                </p>
                                <div className="flex flex-col gap-1.5 pt-0.5 min-w-0">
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
                                            className="w-full px-2.5 py-1.5 rounded-lg bg-[#5b46e8] hover:bg-[#4c38d4] text-white font-medium text-xs transition-colors whitespace-normal break-words [overflow-wrap:anywhere] text-center"
                                        >
                                            Switch to {err.suggestedModel} & retry
                                        </button>
                                    )}
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="text-[10px] text-[var(--ink-3)]">Try:</span>
                                        {(() => {
                                            const activeBare = (selectedModel || '')
                                                .toLowerCase()
                                                .replace(/^(google|gemini|ollama|openai|anthropic|openrouter|deepseek|groq)[/:]/i, '')
                                            const seenBare = new Set<string>(activeBare ? [activeBare] : [])
                                            return (readyModels.length > 0 ? readyModels : modelOptions)
                                                .filter((m) => {
                                                    if (m.retired || m.id === 'auto' || m.id === err.suggestedModel) return false
                                                    const bare = m.id
                                                        .toLowerCase()
                                                        .replace(/^(google|gemini|ollama|openai|anthropic|openrouter|deepseek|groq)[/:]/i, '')
                                                    if (bare && seenBare.has(bare)) return false
                                                    if (/^gemini-2\./i.test(activeBare) && /^gemini-2\./i.test(bare)) return false
                                                    if (bare) seenBare.add(bare)
                                                    return true
                                                })
                                                .slice(0, 2)
                                        })()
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
                                        <div className="mt-1.5 p-2 rounded-lg bg-black/[0.03] dark:bg-black/30 text-[10px] font-mono text-[var(--ink-2)] dark:text-slate-300 flex flex-col gap-1 overflow-x-auto min-w-0">
                                            <div>Status: {err.code || 500}</div>
                                            <div className="text-rose-600 dark:text-rose-400 break-words [overflow-wrap:anywhere]">{err.raw || err.message}</div>
                                            {err.suggestedModel && !/^auto$/i.test(err.suggestedModel) && !/^(google|gemini|anthropic|openai|openrouter|deepseek|groq|huggingface_api)[/:]/i.test(err.suggestedModel) && !/^(gemini-|gemma-|claude-|gpt-|o[134]-)/i.test(err.suggestedModel) && !/(:cloud|-cloud)$/i.test(err.suggestedModel) && (
                                                <div className="pt-1 flex items-center justify-between">
                                                    <span>ollama pull {err.suggestedModel}</span>
                                                    <button
                                                        onClick={() => copyText(`ollama pull ${err.suggestedModel}`, idx)}
                                                        className="p-1 hover:text-[var(--ink)]"
                                                    >
                                                        {copiedIndex === idx ? <Check size={11} /> : <Copy size={11} />}
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            </div>
                        )
                    }

                    // Minimalist Assistant Message (initial greeting or prose)
                    return (
                        <div key={entry.id} className="text-[12.5px] leading-[1.6] text-[var(--ink-2)] dark:text-slate-300 shrink-0 min-w-0 max-w-full">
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

            {/* 4. Sticky Minimalist "N File(s) With Changes" Review Tray directly ABOVE Composer */}
            {pendingPatches.length > 0 && (() => {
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
            })()}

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
                            <div className="flex items-center justify-end gap-1.5 pt-0.5 flex-wrap">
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
                    className={`relative rounded-2xl border bg-white dark:bg-[#191b27] shadow-sm transition-colors ${
                        isDraggingOver
                            ? 'border-[#5b46e8] ring-2 ring-[#5b46e8]/25 bg-[#5b46e8]/[0.03]'
                            : 'border-black/[0.10] dark:border-white/[0.12] focus-within:border-[#5b46e8]/60'
                    }`}
                >
                    {/* @mention / /slash autocomplete popover */}
                    <MentionSlashPopover
                        ref={popoverRef}
                        mode={composerTrigger?.mode ?? null}
                        query={composerTrigger?.query ?? ''}
                        mentionItems={mentionItems}
                        slashCommands={slashCommands}
                        onSelectMention={handleSelectMention}
                        onSelectSlash={handleSelectSlash}
                        onOpenSavePrompt={handleOpenSavePrompt}
                        onDeleteSavedPrompt={handleDeleteSavedPrompt}
                        onClose={() => setComposerTrigger(null)}
                    />

                    {/* Inline Save Custom Prompt drawer */}
                    {showSavePromptModal && (
                        <div className="absolute bottom-[calc(100%+4px)] left-0 right-0 z-50 rounded-xl border border-black/[0.12] dark:border-white/[0.14] bg-white dark:bg-[#1d1f2e] shadow-xl p-3 flex flex-col gap-2">
                            <div className="flex items-center justify-between">
                                <span className="text-[11px] font-semibold text-[var(--ink)] dark:text-white">
                                    Save Custom /Slash Prompt
                                </span>
                                <button
                                    type="button"
                                    onClick={() => setShowSavePromptModal(false)}
                                    className="p-0.5 rounded text-[var(--ink-3)] hover:text-[var(--ink)]"
                                >
                                    <X size={12} />
                                </button>
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                                <input
                                    type="text"
                                    value={newPromptCommand}
                                    onChange={(e) => setNewPromptCommand(e.target.value)}
                                    placeholder="/my-command"
                                    className="px-2 py-1 rounded-lg border border-black/[0.10] dark:border-white/[0.12] bg-transparent text-[11px] font-mono text-[var(--ink)] dark:text-white focus:outline-none focus:border-[#5b46e8]"
                                />
                                <input
                                    type="text"
                                    value={newPromptLabel}
                                    onChange={(e) => setNewPromptLabel(e.target.value)}
                                    placeholder="Label (optional)"
                                    className="px-2 py-1 rounded-lg border border-black/[0.10] dark:border-white/[0.12] bg-transparent text-[11px] text-[var(--ink)] dark:text-white focus:outline-none focus:border-[#5b46e8]"
                                />
                            </div>
                            <input
                                type="text"
                                value={newPromptDesc}
                                onChange={(e) => setNewPromptDesc(e.target.value)}
                                placeholder="Short description (optional)"
                                className="px-2 py-1 rounded-lg border border-black/[0.10] dark:border-white/[0.12] bg-transparent text-[11px] text-[var(--ink)] dark:text-white focus:outline-none focus:border-[#5b46e8]"
                            />
                            <textarea
                                value={newPromptTemplate}
                                onChange={(e) => setNewPromptTemplate(e.target.value)}
                                rows={3}
                                placeholder="Prompt template (supports {{selection_or_file}}, {{problems}}, {{diff}}, {{terminal}})"
                                className="px-2 py-1 rounded-lg border border-black/[0.10] dark:border-white/[0.12] bg-transparent text-[11px] font-mono text-[var(--ink)] dark:text-white focus:outline-none focus:border-[#5b46e8] resize-none"
                            />
                            <div className="flex items-center justify-end gap-1.5">
                                <button
                                    type="button"
                                    onClick={() => setShowSavePromptModal(false)}
                                    className="px-2.5 py-1 rounded-lg text-[11px] text-[var(--ink-2)] dark:text-slate-300 hover:bg-black/5 dark:hover:bg-white/10"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    onClick={handleSavePromptSubmit}
                                    disabled={!newPromptCommand.trim() || !newPromptTemplate.trim()}
                                    className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-[#5b46e8] text-white hover:bg-[#4c38d4] disabled:opacity-40"
                                >
                                    Save Prompt
                                </button>
                            </div>
                        </div>
                    )}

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
                        onChange={handleComposerChange}
                        onKeyDown={handleKeyDown}
                        onClick={(e) => {
                            promptHistoryBrowsingUneditedRef.current = false
                            refreshTriggerAtCursor(e.currentTarget.value, e.currentTarget.selectionStart ?? e.currentTarget.value.length)
                        }}
                        onKeyUp={(e) => refreshTriggerAtCursor(e.currentTarget.value, e.currentTarget.selectionStart ?? e.currentTarget.value.length)}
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
                                : 'Ask Shilpi… Type @ to mention files/context, / for commands'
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
                            ) : (() => {
                                const activeMeta = formatModelMeta(activeModel)
                                const activeTagLabel = activeMeta.isAuto
                                    ? activeMeta.bracketSpecs
                                    : [activeMeta.isCloud ? 'Cloud' : 'Local', activeMeta.bracketSpecs]
                                          .filter(Boolean)
                                          .join(' · ')
                                const q = modelSearchQuery.trim().toLowerCase()
                                const matchesModelSearch = (m: ModelOption, meta: ReturnType<typeof formatModelMeta>) => {
                                    if (!q) return true
                                    const hay = `${m.name} ${m.id} ${meta.displayName} ${meta.bracketSpecs} ${meta.folder.label} ${m.capacity || ''} ${meta.isCloud ? 'cloud' : 'local'}`.toLowerCase()
                                    return hay.includes(q)
                                }
                                const matchAuto =
                                    modelFilterTab === 'all' &&
                                    (!q || 'auto smart route best fit'.includes(q))
                                const filteredCloud =
                                    modelFilterTab === 'local'
                                        ? []
                                        : cloudModels.filter((m) => matchesModelSearch(m, formatModelMeta(m)))
                                const filteredLocal =
                                    modelFilterTab === 'cloud'
                                        ? []
                                        : localModels.filter((m) => matchesModelSearch(m, formatModelMeta(m)))
                                const cloudFolders = groupModelsByProvider(filteredCloud)
                                const localFolders = groupModelsByProvider(filteredLocal)

                                const selectAndClosePicker = (modelId: string) => {
                                    onSelectModel(modelId)
                                    setShowModelPicker(false)
                                    setModelSearchQuery('')
                                }

                                const renderModelRow = (m: ModelOption) => {
                                    const meta = formatModelMeta(m)
                                    const isSelected = selectedModel === m.id
                                    const dotColor = meta.isCloud
                                        ? 'bg-sky-500'
                                        : m.heavy
                                        ? 'bg-amber-500'
                                        : 'bg-emerald-500'
                                    const providerLabels: Record<string, string> = {
                                        anthropic: 'Anthropic API',
                                        openai: 'OpenAI API',
                                        gemini: 'Google AI',
                                        google: 'Google AI',
                                        huggingface_api: 'Hugging Face API',
                                        huggingface_local: 'HF Local',
                                        openrouter: 'OpenRouter',
                                        deepseek: 'DeepSeek API',
                                        groq: 'Groq API',
                                        lm_studio: 'Local Server',
                                        local_custom: 'Local Server',
                                        llamacpp_local: 'Local GGUF',
                                    }
                                    const providerShort =
                                        (m.provider === 'ollama' ? (meta.isCloud ? 'Ollama Cloud' : 'Ollama') : undefined) ||
                                        (m.provider && providerLabels[m.provider]) ||
                                        (m.provider && m.provider.startsWith('custom_') && m.capacity) ||
                                        (meta.isCloud ? 'Cloud' : 'Offline PC')

                                    return (
                                        <button
                                            key={m.id}
                                            type="button"
                                            onClick={() => selectAndClosePicker(m.id)}
                                            className={`model-picker-item w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left transition-all ${
                                                isSelected
                                                    ? 'bg-[#5b46e8]/10 dark:bg-[#5b46e8]/22 ring-1 ring-[#5b46e8]/25'
                                                    : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                                            }`}
                                        >
                                            <span className={`inline-block w-2 h-2 rounded-full shrink-0 ${dotColor}`} />
                                            <div className="flex-1 min-w-0">
                                                <div className="flex items-baseline gap-1 min-w-0">
                                                    <span className="text-[11.5px] font-semibold text-[var(--ink)] dark:text-white truncate shrink-0">
                                                        {meta.displayName}
                                                    </span>
                                                    {meta.rowBracketSpecs && (
                                                        <span className="text-[10px] font-mono text-[var(--ink-3)] dark:text-slate-400 truncate">
                                                            ({meta.rowBracketSpecs})
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="mt-0.5 flex flex-wrap items-center gap-1">
                                                    <span
                                                        className={`inline-flex items-center gap-1 px-1.5 py-[1px] rounded-md text-[9px] font-medium ${
                                                            meta.isCloud
                                                                ? 'bg-sky-500/12 text-sky-700 dark:text-sky-300'
                                                                : m.heavy
                                                                ? 'bg-amber-500/14 text-amber-700 dark:text-amber-300'
                                                                : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                                        }`}
                                                    >
                                                        {meta.isCloud ? <Cloud size={8.5} /> : <Cpu size={8.5} />}
                                                        <span>{m.heavy ? 'Heavy · Low RAM' : providerShort}</span>
                                                    </span>
                                                    {meta.thinking && (
                                                        <span className="inline-flex items-center gap-0.5 px-1.5 py-[1px] rounded-md bg-violet-500/12 text-violet-700 dark:text-violet-300 text-[9px] font-medium">
                                                            <Brain size={8.5} />
                                                            <span>Thinking</span>
                                                        </span>
                                                    )}
                                                    {meta.vision && (
                                                        <span className="px-1.5 py-[1px] rounded-md bg-fuchsia-500/12 text-fuchsia-700 dark:text-fuchsia-300 text-[9px] font-medium">
                                                            Vision
                                                        </span>
                                                    )}
                                                    {meta.tools && (
                                                        <span className="px-1.5 py-[1px] rounded-md bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 text-[9px] font-medium">
                                                            Tools
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                            {isSelected && <Check size={13} className="text-[#5b46e8] shrink-0" />}
                                        </button>
                                    )
                                }

                                const renderFolderGroup = (folder: ModelFolderGroup) => {
                                    const hasSelectedInFolder = folder.models.some((m) => m.id === selectedModel)
                                    const isExpanded =
                                        q.length > 0
                                            ? true
                                            : Object.prototype.hasOwnProperty.call(expandedModelFolders, folder.key)
                                            ? Boolean(expandedModelFolders[folder.key])
                                            : hasSelectedInFolder || (!folder.isCloud && localFolders.length === 1 && folder.models.length <= 5)

                                    return (
                                        <div key={folder.key} className="flex flex-col gap-0.5">
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    setExpandedModelFolders((prev) => ({
                                                        ...prev,
                                                        [folder.key]: !isExpanded,
                                                    }))
                                                }
                                                className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-left transition-colors ${
                                                    hasSelectedInFolder && !isExpanded
                                                        ? 'bg-[#5b46e8]/[0.07] dark:bg-[#5b46e8]/15 hover:bg-[#5b46e8]/12'
                                                        : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                                                }`}
                                            >
                                                {isExpanded ? (
                                                    <ChevronDown size={11} className="text-[var(--ink-3)] shrink-0" />
                                                ) : (
                                                    <ChevronRight size={11} className="text-[var(--ink-3)] shrink-0" />
                                                )}
                                                {isExpanded ? (
                                                    <FolderOpen
                                                        size={12}
                                                        className={folder.isCloud ? 'text-sky-500 shrink-0' : 'text-emerald-500 shrink-0'}
                                                    />
                                                ) : (
                                                    <Folder
                                                        size={12}
                                                        className={folder.isCloud ? 'text-sky-500 shrink-0' : 'text-emerald-500 shrink-0'}
                                                    />
                                                )}
                                                <span className="text-[11px] font-semibold text-[var(--ink)] dark:text-white truncate flex-1">
                                                    {folder.label}
                                                </span>
                                                {hasSelectedInFolder && (
                                                    <span className="w-1.5 h-1.5 rounded-full bg-[#5b46e8] shrink-0" title="Active model inside" />
                                                )}
                                                <span className="px-1.5 py-[1px] rounded-md bg-black/[0.05] dark:bg-white/[0.08] text-[9.5px] font-mono text-[var(--ink-3)] dark:text-slate-400 shrink-0">
                                                    {folder.models.length}
                                                </span>
                                            </button>
                                            {isExpanded && (
                                                <div className="pl-2 ml-2 border-l border-black/[0.07] dark:border-white/[0.09] flex flex-col gap-0.5 mb-0.5">
                                                    {folder.models.map(renderModelRow)}
                                                </div>
                                            )}
                                        </div>
                                    )
                                }

                                return (
                                    <div ref={modelPickerRef} className="relative flex-1 min-w-0">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setShowModelPicker((p) => !p)
                                                setModelSearchQuery('')
                                                setTimeout(() => modelSearchRef.current?.focus(), 60)
                                            }}
                                            className="w-full min-w-0 flex items-center gap-1.5 text-[10.5px] py-1 pl-2 pr-5 rounded-lg bg-black/[0.03] dark:bg-white/[0.05] hover:bg-black/[0.06] dark:hover:bg-white/[0.08] border border-transparent hover:border-black/[0.07] dark:hover:border-white/[0.08] text-[var(--ink-2)] dark:text-slate-200 focus:outline-none cursor-pointer transition-colors truncate"
                                            title={`${activeMeta.displayName}${activeTagLabel ? ` (${activeTagLabel})` : ''}`}
                                        >
                                            {activeMeta.isAuto ? (
                                                <Sparkles size={11} className="text-[#5b46e8] shrink-0" />
                                            ) : activeMeta.isCloud ? (
                                                <Cloud size={11} className="text-sky-500 shrink-0" />
                                            ) : (
                                                <Cpu
                                                    size={11}
                                                    className={activeModel.heavy ? 'text-amber-500 shrink-0' : 'text-emerald-500 shrink-0'}
                                                />
                                            )}
                                            <span className="font-semibold text-[var(--ink)] dark:text-white truncate min-w-0">
                                                {activeMeta.displayName}
                                            </span>
                                            {activeTagLabel && (
                                                <span className="text-[10px] font-mono text-[var(--ink-3)] dark:text-slate-400 truncate">
                                                    ({activeTagLabel})
                                                </span>
                                            )}
                                        </button>
                                        <ChevronDown size={10} className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[var(--ink-3)] pointer-events-none" />

                                        {showModelPicker && (
                                            <div className={`model-picker-popover absolute bottom-[calc(100%+8px)] ${isCompactPanel ? 'left-[-54px] right-[-36px] w-auto' : 'left-[-44px] w-[310px] max-w-[calc(100vw-24px)]'} max-h-[420px] flex flex-col rounded-2xl border border-black/[0.1] dark:border-white/[0.12] bg-white/95 dark:bg-[#181a24]/95 shadow-2xl z-50 overflow-hidden animate-in fade-in slide-in-from-bottom-2 duration-150`}>
                                                {/* Search + Cloud/Local Segmented Filter */}
                                                <div className="p-2.5 pb-2 border-b border-black/[0.06] dark:border-white/[0.08] flex flex-col gap-2">
                                                    <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-black/[0.04] dark:bg-white/[0.06] border border-transparent focus-within:border-[#5b46e8]/45 transition-colors">
                                                        <Search size={12} className="text-[var(--ink-3)] shrink-0" />
                                                        <input
                                                            ref={modelSearchRef}
                                                            value={modelSearchQuery}
                                                            onChange={(e) => setModelSearchQuery(e.target.value)}
                                                            onKeyDown={(e) => {
                                                                if (e.key === 'Escape') {
                                                                    setShowModelPicker(false)
                                                                    setModelSearchQuery('')
                                                                }
                                                            }}
                                                            placeholder="Search model, 3.8B, thinking, cloud, local..."
                                                            className="flex-1 min-w-0 text-[11px] bg-transparent text-[var(--ink)] dark:text-white placeholder:text-[var(--ink-3)] focus:outline-none"
                                                        />
                                                        {modelSearchQuery && (
                                                            <button
                                                                type="button"
                                                                onClick={() => setModelSearchQuery('')}
                                                                className="text-[var(--ink-3)] hover:text-[var(--ink)]"
                                                            >
                                                                <X size={11} />
                                                            </button>
                                                        )}
                                                    </div>

                                                    <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-black/[0.04] dark:bg-white/[0.06]">
                                                        <button
                                                            type="button"
                                                            onClick={() => setModelFilterTab('all')}
                                                            className={`py-1 px-2 rounded-lg text-[10px] font-medium transition-all ${
                                                                modelFilterTab === 'all'
                                                                    ? 'bg-white dark:bg-[#262938] text-[var(--ink)] dark:text-white shadow-sm'
                                                                    : 'text-[var(--ink-3)] hover:text-[var(--ink)] dark:hover:text-white'
                                                            }`}
                                                        >
                                                            All ({usableModels.length})
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => setModelFilterTab('cloud')}
                                                            className={`py-1 px-2 rounded-lg text-[10px] font-medium flex items-center justify-center gap-1 transition-all ${
                                                                modelFilterTab === 'cloud'
                                                                    ? 'bg-white dark:bg-[#262938] text-sky-600 dark:text-sky-300 shadow-sm'
                                                                    : 'text-[var(--ink-3)] hover:text-sky-600 dark:hover:text-sky-300'
                                                            }`}
                                                        >
                                                            <Cloud size={10} />
                                                            <span>Cloud ({cloudModels.length})</span>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => setModelFilterTab('local')}
                                                            className={`py-1 px-2 rounded-lg text-[10px] font-medium flex items-center justify-center gap-1 transition-all ${
                                                                modelFilterTab === 'local'
                                                                    ? 'bg-white dark:bg-[#262938] text-emerald-600 dark:text-emerald-300 shadow-sm'
                                                                    : 'text-[var(--ink-3)] hover:text-emerald-600 dark:hover:text-emerald-300'
                                                            }`}
                                                        >
                                                            <Cpu size={10} />
                                                            <span>Local ({localModels.length})</span>
                                                        </button>
                                                    </div>
                                                </div>

                                                {/* Scrollable List */}
                                                <div className="flex-1 overflow-y-auto p-1.5 flex flex-col gap-0.5 model-picker-scroll">
                                                    {matchAuto && (
                                                        <button
                                                            type="button"
                                                            onClick={() => selectAndClosePicker(autoModelOption.id)}
                                                            className={`model-picker-item w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left transition-all ${
                                                                selectedModel === 'auto'
                                                                    ? 'bg-[#5b46e8]/10 dark:bg-[#5b46e8]/22 ring-1 ring-[#5b46e8]/25'
                                                                    : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                                                            }`}
                                                        >
                                                            <span className="w-5 h-5 rounded-lg bg-[#5b46e8]/15 text-[#5b46e8] dark:text-[#a792ff] flex items-center justify-center shrink-0">
                                                                <Sparkles size={11} />
                                                            </span>
                                                            <div className="flex-1 min-w-0">
                                                                <div className="flex items-baseline gap-1">
                                                                    <span className="text-[11.5px] font-semibold text-[var(--ink)] dark:text-white">
                                                                        Auto
                                                                    </span>
                                                                    <span className="text-[10px] font-mono text-[var(--ink-3)] dark:text-slate-400">
                                                                        (Smart Route · Best Fit)
                                                                    </span>
                                                                </div>
                                                                <div className="text-[10px] text-[var(--ink-3)] dark:text-slate-400 truncate">
                                                                    Picks strongest working Cloud or Local model automatically
                                                                </div>
                                                            </div>
                                                            {selectedModel === 'auto' && <Check size={13} className="text-[#5b46e8] shrink-0" />}
                                                        </button>
                                                    )}

                                                    {cloudFolders.length > 0 && (
                                                        <div className="mt-1 flex flex-col gap-0.5">
                                                            <div className="px-2.5 pt-1.5 pb-1 flex items-center gap-1.5 text-[9.5px] font-semibold uppercase tracking-wider text-sky-600 dark:text-sky-400">
                                                                <Cloud size={10} />
                                                                <span>Cloud Models · Zero Local RAM ({filteredCloud.length})</span>
                                                            </div>
                                                            {cloudFolders.map(renderFolderGroup)}
                                                        </div>
                                                    )}

                                                    {localFolders.length > 0 && (
                                                        <div className="mt-1 flex flex-col gap-0.5">
                                                            <div className="px-2.5 pt-1.5 pb-1 flex items-center gap-1.5 text-[9.5px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                                                                <Cpu size={10} />
                                                                <span>Local Models · On Your PC ({filteredLocal.length})</span>
                                                            </div>
                                                            {localFolders.map(renderFolderGroup)}
                                                        </div>
                                                    )}

                                                    {!matchAuto && cloudFolders.length === 0 && localFolders.length === 0 && (
                                                        <div className="px-3 py-6 text-center text-[11px] text-[var(--ink-3)]">
                                                            No matching models
                                                        </div>
                                                    )}
                                                </div>

                                                {/* Footer: Custom ID + Refresh */}
                                                <div className="px-3 py-2 border-t border-black/[0.06] dark:border-white/[0.08] bg-black/[0.015] dark:bg-white/[0.02] flex items-center justify-between gap-2">
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setShowModelPicker(false)
                                                            setModelSearchQuery('')
                                                            setCustomModelInput(hasCustomSelected ? selectedModel : '')
                                                            setCustomModelMode(true)
                                                        }}
                                                        className="flex items-center gap-1 text-[10.5px] font-medium text-[var(--ink-3)] dark:text-slate-400 hover:text-[#5b46e8] dark:hover:text-[#a792ff] transition-colors"
                                                    >
                                                        <Plus size={11} />
                                                        <span>Custom model ID</span>
                                                    </button>
                                                    {onRefreshModels && (
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                onRefreshModels()
                                                            }}
                                                            disabled={modelsLoading}
                                                            className="flex items-center gap-1 text-[10.5px] text-[var(--ink-3)] dark:text-slate-400 hover:text-[var(--ink)] dark:hover:text-white disabled:opacity-50 transition-colors"
                                                        >
                                                            <RotateCcw size={10} className={modelsLoading ? 'animate-spin text-[#5b46e8]' : ''} />
                                                            <span>{modelsLoading ? 'Refreshing...' : 'Refresh'}</span>
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                )
                            })()}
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
