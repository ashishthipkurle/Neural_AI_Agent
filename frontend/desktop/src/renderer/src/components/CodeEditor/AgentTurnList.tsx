import React from 'react'
import {
    AlertCircle,
    Check,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    ChevronUp,
    Circle,
    Copy,
    CornerUpLeft,
    FileCode2,
    FileDiff,
    History,
    Sparkles,
} from 'lucide-react'
import type { ArtifactRecord } from '../../types/electron'
import type { AgentStatus, ModelOption, TimelineEntry, ToolCallItem } from './codeAgentTypes'
import { ModelCompanyIcon } from './ModelCompanyIcon'
import { deriveInitialPhaseLabel, summarizeToolGroup } from './turnProgressHelpers'
import { formatCostUsd, formatTokenCount } from '../../lib/tokenCostTracker'
import { CheckpointBadge, type Checkpoint } from './CheckpointUI'
import {
    LiveElapsedTimer,
    MarkdownContent,
    ShilpiSpinner,
    ShilpiStepDots,
    toolIcon,
} from './AgentMarkdownAndIcons'

export interface AgentTurnListProps {
    timeline: TimelineEntry[]
    visibleTurnCount: number
    setVisibleTurnCount: React.Dispatch<React.SetStateAction<number>>
    expandedProcesses: Record<string, boolean>
    setExpandedProcesses: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
    expandedToolIds: Record<string, boolean>
    setExpandedToolIds: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
    expandedTurnFiles: Record<string, boolean>
    setExpandedTurnFiles: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
    expandedThoughts: Record<string, boolean>
    setExpandedThoughts: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
    expandedPhaseSegs: Record<string, boolean>
    setExpandedPhaseSegs: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
    showTechnicalDetails: Record<string, boolean>
    setShowTechnicalDetails: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
    copiedMsgId: string | null
    copiedIndex: number | null
    copyUserMessage: (text: string, msgId: string) => void
    copyText: (text: string, index: number) => void
    setLightboxUrl: React.Dispatch<React.SetStateAction<string | null>>
    onRedoMessage?: (entryId: string) => void
    onOpenFile?: (filePath: string) => void
    onApplyCodeBlock?: (code: string, lang?: string) => void
    onReviewChanges?: (filePath?: string) => void
    checkpoints: Checkpoint[]
    checkpointByTurnId: Map<string, Checkpoint>
    onRestoreCheckpoint?: (cp: Checkpoint) => void
    artifacts: ArtifactRecord[]
    onOpenArtifacts?: (artifactId?: string) => void
    status: AgentStatus
    onApprovePlan?: () => void
    selectedModel: string
    readyModels: ModelOption[]
    modelOptions: ModelOption[]
    onSelectModel: (modelId: string) => void
    onSendMessage: (msg: string, opts?: any) => void
    timelineEndRef: React.RefObject<HTMLDivElement>
}

export const AgentTurnList: React.FC<AgentTurnListProps> = ({
    timeline,
    visibleTurnCount,
    setVisibleTurnCount,
    expandedProcesses,
    setExpandedProcesses,
    expandedToolIds,
    setExpandedToolIds,
    expandedTurnFiles,
    setExpandedTurnFiles,
    expandedThoughts,
    setExpandedThoughts,
    expandedPhaseSegs,
    setExpandedPhaseSegs,
    showTechnicalDetails,
    setShowTechnicalDetails,
    copiedMsgId,
    copiedIndex,
    copyUserMessage,
    copyText,
    setLightboxUrl,
    onRedoMessage,
    onOpenFile,
    onApplyCodeBlock,
    onReviewChanges,
    checkpoints,
    checkpointByTurnId,
    onRestoreCheckpoint,
    artifacts,
    onOpenArtifacts,
    status,
    onApprovePlan,
    selectedModel,
    readyModels,
    modelOptions,
    onSelectModel,
    onSendMessage,
    timelineEndRef,
}) => {
    const hiddenCount = Math.max(0, timeline.length - visibleTurnCount)
    const visibleEntries = hiddenCount > 0 ? timeline.slice(hiddenCount) : timeline

    return (
        <div className="flex-1 overflow-y-auto overflow-x-hidden px-4 py-4 flex flex-col gap-4 font-['Geist'] text-xs min-h-0 shilpi-chat-selectable select-text cursor-auto">
            {hiddenCount > 0 && (
                <div className="flex justify-center">
                    <button
                        type="button"
                        onClick={() => setVisibleTurnCount((prev) => prev + 24)}
                        className="px-3 py-1 rounded-full border border-black/[0.08] dark:border-white/[0.10] bg-white/80 dark:bg-white/[0.04] hover:bg-black/[0.04] dark:hover:bg-white/[0.08] text-[10.5px] font-medium text-[var(--ink-2)] dark:text-slate-300 transition-colors"
                    >
                        Show {Math.min(24, hiddenCount)} earlier messages ({hiddenCount} hidden)
                    </button>
                </div>
            )}

            {visibleEntries.map((entry, idx) => {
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

                            {/* Collapsed Completed Phases */}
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

                            {/* Intermediate Explanation */}
                            {entry.isWorking && entry.progressNote && !phaseSegments.some((s) => s.note === entry.progressNote) && (
                                <div className="px-1 text-[11.5px] text-[var(--ink-2)] dark:text-slate-300 leading-relaxed">
                                    {entry.progressNote}
                                </div>
                            )}

                            {/* Single Task Checklist Card */}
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

                            {/* Collapsible Activity Dropdown */}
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

                            {/* Summary Prose */}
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

                            {/* Per-Turn Changed Files Pill */}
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

                            {/* Turn Checkpoint Badge */}
                            {onRestoreCheckpoint && checkpointByTurnId.has(entry.id) && (
                                <CheckpointBadge
                                    checkpoint={checkpointByTurnId.get(entry.id)!}
                                    isLatest={checkpoints.length > 0 && checkpoints[checkpoints.length - 1].id === entry.id}
                                    onRestore={(cp) => onRestoreCheckpoint(cp)}
                                />
                            )}

                            {/* Turn Artifact Review Chips */}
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
                                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#5b46e8] hover:bg-[#4c38d4] text-white font-medium text-xs transition-colors whitespace-normal break-words [overflow-wrap:anywhere] text-center inline-flex items-center justify-center gap-1.5"
                                    >
                                        <ModelCompanyIcon model={err.suggestedModel} size={12} className="!text-white" />
                                        <span>Switch to {err.suggestedModel} & retry</span>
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
                                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-black/[0.05] dark:bg-white/10 hover:bg-black/[0.08] text-[10px] font-mono text-[var(--ink)] dark:text-slate-200"
                                            >
                                                <ModelCompanyIcon model={m} size={11} />
                                                <span>{m.name.split(' ')[0]}</span>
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

                // Minimalist Assistant Message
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
    )
}
