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
    FileDiff,
    Eye,
    Search,
    Terminal as TerminalIcon,
    Plus,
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
} from 'lucide-react'
import { ModelCompanyIcon, resolveLlmCompany } from './ModelCompanyIcon'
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
import { type MentionSlashPopoverHandle } from './MentionSlashPopover'
import { AgentComposer } from './AgentComposer'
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
import {
    LiveElapsedTimer,
    ShilpiStepDots,
    summarizeProcessActivity,
    ShilpiSpinner,
    MarkdownContent,
    toolIcon,
} from './AgentMarkdownAndIcons'
import { AgentPanelHeader } from './AgentPanelHeader'
import { AgentPendingPatchesTray } from './AgentPendingPatchesTray'
import { AgentTurnList } from './AgentTurnList'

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
    const [visibleTurnCount, setVisibleTurnCount] = useState<number>(24)
    const [customModelMode, setCustomModelMode] = useState(false)
    const [customModelInput, setCustomModelInput] = useState('')
    const [showModelPicker, setShowModelPicker] = useState(false)
    const [showEngineDropdown, setShowEngineDropdown] = useState(false)
    const [modelSearchQuery, setModelSearchQuery] = useState('')
    const [modelFilterTab, setModelFilterTab] = useState<'all' | 'cloud' | 'local'>('all')
    const [expandedModelFolders, setExpandedModelFolders] = useState<Record<string, boolean>>({})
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
        setVisibleTurnCount(24)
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

    const typingPrewarmTimerRef = useRef<number | null>(null)

    const refreshTriggerAtCursor = (val: string, cursorPos: number) => {
        setComposerTrigger(detectComposerTrigger(val, cursorPos))
    }

    const handleComposerChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        const val = e.target.value
        promptHistoryNavRef.current = { historyIndex: -1, draftBeforeHistory: '' }
        promptHistoryBrowsingUneditedRef.current = false
        setInput(val)
        refreshTriggerAtCursor(val, e.target.selectionStart ?? val.length)
        if (val.trim().length >= 3) {
            if (typingPrewarmTimerRef.current !== null) {
                window.clearTimeout(typingPrewarmTimerRef.current)
            }
            typingPrewarmTimerRef.current = window.setTimeout(() => {
                typingPrewarmTimerRef.current = null
                const fn = (window as any)?.electronAPI?.opencode?.prewarm
                if (typeof fn === 'function') {
                    void fn({
                        workspaceRoot: workspaceRoot ?? null,
                        modelName: selectedModel,
                        chatSessionId: activeSessionId,
                    }).catch(() => undefined)
                }
            }, 600)
        }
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
            <AgentPanelHeader
                status={status}
                isBusy={isBusy}
                isUltraNarrowPanel={isUltraNarrowPanel}
                isCompactPanel={isCompactPanel}
                isCompactHeaderLabels={isCompactHeaderLabels}
                isCompactStatusLabel={isCompactStatusLabel}
                sessions={sessions}
                activeSession={activeSession}
                activeSessionId={activeSessionId}
                onSelectSession={onSelectSession}
                onDeleteSession={onDeleteSession}
                onForkSession={onForkSession}
                onNewChat={onNewChat}
                onToggleBrowser={onToggleBrowser}
                isBrowserOpen={isBrowserOpen}
                browserAgentActive={browserAgentActive}
                onOpenManager={onOpenManager}
                managedAgentCount={managedAgentCount}
                managedAgentNeedsApproval={managedAgentNeedsApproval}
                artifacts={artifacts}
                onOpenArtifacts={onOpenArtifacts}
            />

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

            {/* 3. Minimalist Antigravity Conversation Timeline (windowed for long sessions) */}
            <AgentTurnList
                timeline={timeline}
                visibleTurnCount={visibleTurnCount}
                setVisibleTurnCount={setVisibleTurnCount}
                expandedProcesses={expandedProcesses}
                setExpandedProcesses={setExpandedProcesses}
                expandedToolIds={expandedToolIds}
                setExpandedToolIds={setExpandedToolIds}
                expandedTurnFiles={expandedTurnFiles}
                setExpandedTurnFiles={setExpandedTurnFiles}
                expandedThoughts={expandedThoughts}
                setExpandedThoughts={setExpandedThoughts}
                expandedPhaseSegs={expandedPhaseSegs}
                setExpandedPhaseSegs={setExpandedPhaseSegs}
                showTechnicalDetails={showTechnicalDetails}
                setShowTechnicalDetails={setShowTechnicalDetails}
                copiedMsgId={copiedMsgId}
                copiedIndex={copiedIndex}
                copyUserMessage={copyUserMessage}
                copyText={copyText}
                setLightboxUrl={setLightboxUrl}
                onRedoMessage={onRedoMessage}
                onOpenFile={onOpenFile}
                onApplyCodeBlock={onApplyCodeBlock}
                onReviewChanges={onReviewChanges}
                checkpoints={checkpoints}
                checkpointByTurnId={checkpointByTurnId}
                onRestoreCheckpoint={onRestoreCheckpoint}
                artifacts={artifacts}
                onOpenArtifacts={onOpenArtifacts}
                status={status}
                onApprovePlan={onApprovePlan}
                selectedModel={selectedModel}
                readyModels={readyModels}
                modelOptions={modelOptions}
                onSelectModel={onSelectModel}
                onSendMessage={onSendMessage}
                timelineEndRef={timelineEndRef}
            />

            {/* 4. Sticky Minimalist "N File(s) With Changes" Review Tray directly ABOVE Composer */}
            <AgentPendingPatchesTray
                pendingPatches={pendingPatches}
                isCompactPanel={isCompactPanel}
                onReviewChanges={onReviewChanges}
                onOpenFile={onOpenFile}
                onAcceptFile={onAcceptFile}
                onRejectFile={onRejectFile}
                onKeepChanges={onKeepChanges}
                onUndoChanges={onUndoChanges}
            />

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

                <AgentComposer
                    isBusy={isBusy}
                    input={input}
                    selectedModel={selectedModel}
                    isDraggingOver={isDraggingOver}
                    setIsDraggingOver={setIsDraggingOver}
                    draggingLabel={draggingLabel}
                    isFileDropEvent={isFileDropEvent}
                    handleComposerDrop={handleComposerDrop}
                    composerInputRef={composerInputRef}
                    popoverRef={popoverRef}
                    contextMenuRef={contextMenuRef}
                    imageInputRef={imageInputRef}
                    fileInputRef={fileInputRef}
                    promptHistoryBrowsingUneditedRef={promptHistoryBrowsingUneditedRef}
                    showContextMenu={showContextMenu}
                    setShowContextMenu={setShowContextMenu}
                    contextSearch={contextSearch}
                    setContextSearch={setContextSearch}
                    openFiles={openFiles}
                    workspaceFileList={workspaceFileList}
                    pendingImages={pendingImages}
                    setPendingImages={setPendingImages}
                    pendingFiles={pendingFiles}
                    setPendingFiles={setPendingFiles}
                    attachWorkspaceFile={attachWorkspaceFile}
                    setLightboxUrl={setLightboxUrl}
                    pendingCommandApproval={pendingCommandApproval}
                    onCommandDecision={onCommandDecision}
                    composerTrigger={composerTrigger}
                    setComposerTrigger={setComposerTrigger}
                    mentionItems={mentionItems}
                    slashCommands={slashCommands}
                    handleSelectMention={handleSelectMention}
                    handleSelectSlash={handleSelectSlash}
                    handleOpenSavePrompt={handleOpenSavePrompt}
                    handleDeleteSavedPrompt={handleDeleteSavedPrompt}
                    showSavePromptModal={showSavePromptModal}
                    setShowSavePromptModal={setShowSavePromptModal}
                    newPromptCommand={newPromptCommand}
                    setNewPromptCommand={setNewPromptCommand}
                    newPromptLabel={newPromptLabel}
                    setNewPromptLabel={setNewPromptLabel}
                    newPromptDesc={newPromptDesc}
                    setNewPromptDesc={setNewPromptDesc}
                    newPromptTemplate={newPromptTemplate}
                    setNewPromptTemplate={setNewPromptTemplate}
                    handleSavePromptSubmit={handleSavePromptSubmit}
                    handleComposerChange={handleComposerChange}
                    handleKeyDown={handleKeyDown}
                    handleComposerPaste={handleComposerPaste}
                    refreshTriggerAtCursor={refreshTriggerAtCursor}
                    customModelMode={customModelMode}
                    setCustomModelMode={setCustomModelMode}
                    customModelInput={customModelInput}
                    setCustomModelInput={setCustomModelInput}
                    onSelectModel={onSelectModel}
                    onStopAgent={onStopAgent}
                    handleSendWithAttachments={handleSendWithAttachments}
                    modelPickerSlot={(() => {
                                const activeMeta = formatModelMeta(activeModel)
                                const activeTagLabel = activeMeta.isAuto
                                    ? activeMeta.bracketSpecs
                                    : [activeMeta.isCloud ? 'Cloud' : 'Local', activeMeta.bracketSpecs]
                                          .filter(Boolean)
                                          .join(' · ')
                                const q = modelSearchQuery.trim().toLowerCase()
                                const matchesModelSearch = (m: ModelOption, meta: ReturnType<typeof formatModelMeta>) => {
                                    if (!q) return true
                                    const companyName = resolveLlmCompany(m).name
                                    const hay = `${m.name} ${m.id} ${companyName} ${meta.displayName} ${meta.bracketSpecs} ${meta.folder.label} ${m.capacity || ''} ${meta.isCloud ? 'cloud' : 'local'}`.toLowerCase()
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
                                            <ModelCompanyIcon
                                                model={m}
                                                size={14}
                                                withBadge
                                                statusDot={meta.isCloud ? 'cloud' : m.heavy ? 'heavy' : 'local'}
                                            />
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
                                                <ModelCompanyIcon providerKey={folder.key} label={folder.label} size={13} withBadge />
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
                                            <ModelCompanyIcon model={activeModel} size={13} />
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
                />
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
