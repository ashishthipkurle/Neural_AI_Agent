import React, { useState, useEffect, useRef } from 'react'
import {
    Bot,
    Send,
    Square,
    Sparkles,
    CheckCircle2,
    Circle,
    RotateCcw,
    Check,
    AlertCircle,
    ChevronDown,
    ChevronUp,
    Copy,
    FileText,
    GitBranch,
    Plus,
    X,
    ExternalLink,
    Terminal,
    RefreshCw,
    Wrench,
    SlidersHorizontal
} from 'lucide-react'
import {
    AgentStatus,
    ModelOption,
    AVAILABLE_MODELS,
    TimelineEntry,
    PlanStep
} from './codeAgentTypes'

interface AgentPanelProps {
    status: AgentStatus
    timeline: TimelineEntry[]
    currentFilePath: string | null
    openFiles: string[]
    selectedModel: string
    onSelectModel: (modelId: string) => void
    onSendMessage: (text: string) => void
    onStopAgent: () => void
    onNewChat: () => void
    onKeepChanges: () => void
    onUndoChanges: () => void
    onApplyCodeBlock?: (code: string) => void
    askBeforeEditing: boolean
    onToggleAskBeforeEditing: (val: boolean) => void
    onApprovePlan?: () => void
    pendingPlan?: PlanStep[]
}

export const AgentPanel: React.FC<AgentPanelProps> = ({
    status,
    timeline,
    currentFilePath,
    openFiles,
    selectedModel,
    onSelectModel,
    onSendMessage,
    onStopAgent,
    onNewChat,
    onKeepChanges,
    onUndoChanges,
    onApplyCodeBlock,
    askBeforeEditing,
    onToggleAskBeforeEditing,
    onApprovePlan,
    pendingPlan
}) => {
    const [input, setInput] = useState('')
    const [selectedContexts, setSelectedContexts] = useState<string[]>(['Current file'])
    const [copiedIndex, setCopiedIndex] = useState<number | null>(null)
    const [showTechnicalDetails, setShowTechnicalDetails] = useState<Record<string, boolean>>({})
    const timelineEndRef = useRef<HTMLDivElement>(null)

    const activeModel = AVAILABLE_MODELS.find((m) => m.id === selectedModel) || AVAILABLE_MODELS[0]

    useEffect(() => {
        timelineEndRef.current?.scrollIntoView({ behavior: 'smooth' })
    }, [timeline])

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            if (input.trim() && status !== 'planning' && status !== 'coding') {
                onSendMessage(input.trim())
                setInput('')
            }
        }
    }

    const copyText = (text: string, index: number) => {
        navigator.clipboard.writeText(text)
        setCopiedIndex(index)
        setTimeout(() => setCopiedIndex(null), 2000)
    }

    const toggleTechnical = (id: string) => {
        setShowTechnicalDetails((prev) => ({ ...prev, [id]: !prev[id] }))
    }

    const statusBadge = () => {
        switch (status) {
            case 'planning':
                return (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#7c5cff]/15 text-[#5838d6] flex items-center gap-1.5 animate-pulse">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#7c5cff]" />
                        Planning
                    </span>
                )
            case 'coding':
                return (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#0ea5e9]/15 text-[#0369a1] flex items-center gap-1.5 animate-pulse">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#0ea5e9]" />
                        Coding
                    </span>
                )
            case 'error':
                return (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#e5484d]/15 text-[#e5484d] flex items-center gap-1.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#e5484d]" />
                        Error
                    </span>
                )
            default:
                return (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#0f9d74]/15 text-[#0f9d74] flex items-center gap-1.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#0f9d74]" />
                        Ready
                    </span>
                )
        }
    }

    return (
        <aside
            aria-label="Code Agent panel"
            className="w-full h-full neural-glass-card flex flex-col justify-between shrink-0 select-none overflow-hidden animate-panel-rise"
            style={{ animationDelay: '150ms' }}
        >
            {/* 1. Header: Logo tile, "Code Agent", Animated status chip, New-chat button */}
            <div className="h-12 px-3.5 border-b border-[rgba(22,21,40,0.08)] bg-white/70 flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-lg bg-gradient-to-tr from-[#5838d6] to-[#7c5cff] flex items-center justify-center text-white shadow-sm shadow-[#7c5cff]/30">
                        <Bot size={15} />
                    </div>
                    <div>
                        <span className="text-xs font-semibold text-[#16151f] tracking-tight">Code Agent</span>
                    </div>
                    {statusBadge()}
                </div>
                <button
                    onClick={onNewChat}
                    title="New conversation"
                    className="p-1.5 rounded-lg text-[#6d6b80] hover:text-[#16151f] hover:bg-black/[0.05] transition-colors"
                >
                    <Plus size={15} />
                </button>
            </div>

            {/* 2. Model Selection Row + Retired Warning Banner */}
            <div className="px-3.5 pt-2.5 pb-2 border-b border-[rgba(22,21,40,0.06)] bg-white/40 flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                    <label className="text-[11px] font-medium text-[#6d6b80] flex items-center gap-1">
                        <SlidersHorizontal size={11} />
                        Model:
                    </label>
                    <div className="relative flex-1">
                        <select
                            value={selectedModel}
                            onChange={(e) => onSelectModel(e.target.value)}
                            className="w-full text-xs font-mono py-1 pl-2.5 pr-6 rounded-lg bg-white border border-[rgba(22,21,40,0.12)] text-[#16151f] focus:outline-none focus:border-[#7c5cff] appearance-none"
                        >
                            {AVAILABLE_MODELS.map((m) => (
                                <option key={m.id} value={m.id}>
                                    {m.name} [{m.tag}]
                                </option>
                            ))}
                        </select>
                        <ChevronDown size={12} className="absolute right-2 top-2.5 text-[#8a879c] pointer-events-none" />
                    </div>
                </div>

                {/* Retired or Unavailable Model Banner */}
                {activeModel.retired && (
                    <div className="px-2.5 py-1.5 rounded-lg bg-[#d97706]/10 border border-[#d97706]/30 text-[#d97706] text-[11px] flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                            <AlertCircle size={12} className="shrink-0" />
                            <span>
                                <strong>{activeModel.name}</strong> was retired ({activeModel.retiredDate}).
                            </span>
                        </div>
                        {activeModel.suggestedReplacement && (
                            <button
                                onClick={() => onSelectModel(activeModel.suggestedReplacement!)}
                                className="underline font-semibold hover:text-[#b45309] shrink-0 ml-1"
                            >
                                Switch
                            </button>
                        )}
                    </div>
                )}
            </div>

            {/* 3. Context Row */}
            <div className="px-3.5 py-2 border-b border-[rgba(22,21,40,0.06)] bg-white/20 flex items-center gap-1.5 overflow-x-auto text-[11px]">
                <span className="text-[#8a879c] text-[10px] uppercase font-semibold">Context:</span>
                {currentFilePath && (
                    <span className="px-2 py-0.5 rounded-full bg-white border border-[rgba(22,21,40,0.10)] text-[#16151f] font-mono flex items-center gap-1">
                        <FileText size={10} className="text-[#7c5cff]" />
                        {currentFilePath.split(/[\\/]/).pop()}
                    </span>
                )}
                {openFiles.length > 1 && (
                    <span className="px-2 py-0.5 rounded-full bg-white/70 border border-[rgba(22,21,40,0.08)] text-[#6d6b80] hover:text-[#16151f] cursor-pointer">
                        +{openFiles.length - 1} tabs
                    </span>
                )}
                <button
                    onClick={() => {}}
                    className="px-2 py-0.5 rounded-full border border-dashed border-[#7c5cff]/40 text-[#5838d6] hover:bg-[#7c5cff]/10 transition-colors"
                >
                    @ Add context
                </button>
            </div>

            {/* 4. Timeline */}
            <div className="flex-1 overflow-y-auto px-3.5 py-3 flex flex-col gap-3 font-['Geist'] text-xs">
                {timeline.map((entry, idx) => {
                    // User message bubble
                    if (entry.role === 'user') {
                        return (
                            <div key={entry.id} className="flex justify-end">
                                <div className="max-w-[85%] px-3 py-2 rounded-2xl rounded-tr-sm bg-[#5838d6] text-white shadow-sm leading-relaxed text-xs">
                                    {entry.content}
                                </div>
                            </div>
                        )
                    }

                    // Step line
                    if (entry.role === 'step') {
                        return (
                            <div key={entry.id} className="flex items-start gap-2 text-[11px] text-[#6d6b80] pl-1">
                                <div className="w-1.5 h-1.5 rounded-full bg-[#7c5cff] mt-1 shrink-0" />
                                <span>{entry.content}</span>
                            </div>
                        )
                    }

                    // Plan card
                    if (entry.role === 'plan' && entry.steps) {
                        return (
                            <div
                                key={entry.id}
                                className="p-3 rounded-2xl bg-white/85 border border-[rgba(22,21,40,0.10)] shadow-sm flex flex-col gap-2"
                            >
                                <div className="flex items-center justify-between text-xs font-semibold text-[#16151f]">
                                    <div className="flex items-center gap-1.5">
                                        <Sparkles size={13} className="text-[#5838d6]" />
                                        <span>Implementation Plan</span>
                                    </div>
                                    <span className="text-[10px] text-[#8a879c] font-normal">
                                        {entry.steps.filter((s) => s.status === 'completed').length}/{entry.steps.length} done
                                    </span>
                                </div>

                                <div className="flex flex-col gap-1.5 my-1">
                                    {entry.steps.map((st) => (
                                        <div key={st.id} className="flex items-start gap-2 text-xs">
                                            {st.status === 'completed' ? (
                                                <CheckCircle2 size={13} className="text-[#0f9d74] mt-0.5 shrink-0" />
                                            ) : st.status === 'in_progress' ? (
                                                <span className="w-3 h-3 rounded-full border-2 border-[#7c5cff] border-t-transparent animate-spin mt-0.5 shrink-0" />
                                            ) : (
                                                <Circle size={13} className="text-[#8a879c] mt-0.5 shrink-0" />
                                            )}
                                            <span
                                                className={`leading-snug ${
                                                    st.status === 'completed'
                                                        ? 'line-through text-[#8a879c]'
                                                        : 'text-[#16151f]'
                                                }`}
                                            >
                                                {st.title}
                                            </span>
                                        </div>
                                    ))}
                                </div>

                                {/* Ask before editing toggle if plan touches multiple files */}
                                <div className="pt-2 border-t border-[rgba(22,21,40,0.06)] flex items-center justify-between text-[11px] text-[#6d6b80]">
                                    <span>Ask before editing:</span>
                                    <button
                                        onClick={() => onToggleAskBeforeEditing(!askBeforeEditing)}
                                        className={`px-2 py-0.5 rounded-full font-mono font-medium transition-colors ${
                                            askBeforeEditing
                                                ? 'bg-[#7c5cff]/15 text-[#5838d6]'
                                                : 'bg-black/[0.05] text-[#8a879c]'
                                        }`}
                                    >
                                        {askBeforeEditing ? 'ON' : 'OFF'}
                                    </button>
                                </div>

                                {onApprovePlan && status === 'planning' && (
                                    <button
                                        onClick={onApprovePlan}
                                        className="mt-1 w-full py-1.5 rounded-xl bg-[#5838d6] hover:bg-[#492bc4] text-white font-medium text-xs shadow-sm transition-colors"
                                    >
                                        Approve & Apply Plan
                                    </button>
                                )}
                            </div>
                        )
                    }

                    // Result card: Done + Keep / Undo
                    if (entry.role === 'result') {
                        return (
                            <div
                                key={entry.id}
                                className="p-3 rounded-2xl bg-white/90 border border-[rgba(15,157,116,0.25)] shadow-sm flex flex-col gap-2"
                            >
                                <div className="flex items-center justify-between text-xs font-semibold text-[#16151f]">
                                    <div className="flex items-center gap-1.5 text-[#0f9d74]">
                                        <CheckCircle2 size={14} />
                                        <span>Done · {entry.filesChanged?.length || 1} file(s) changed</span>
                                    </div>
                                    {entry.diff && (
                                        <span className="font-mono text-[10px]">
                                            <span className="text-[#0f9d74]">+{entry.diff.added}</span>{' '}
                                            <span className="text-[#e5484d]">-{entry.diff.deleted}</span>
                                        </span>
                                    )}
                                </div>

                                <p className="text-[11px] text-[#6d6b80] leading-relaxed">
                                    Changes have been staged in memory. You can keep the edits or undo back to the
                                    previous snapshot.
                                </p>

                                <div className="flex items-center gap-2 pt-1">
                                    <button
                                        onClick={onKeepChanges}
                                        className="flex-1 py-1.5 rounded-xl bg-[#0f9d74] hover:bg-[#0c825f] text-white font-medium text-xs shadow-sm transition-colors flex items-center justify-center gap-1"
                                    >
                                        <Check size={13} />
                                        <span>Keep</span>
                                    </button>
                                    <button
                                        onClick={onUndoChanges}
                                        className="flex-1 py-1.5 rounded-xl border border-[rgba(22,21,40,0.14)] text-[#16151f] hover:bg-black/[0.04] font-medium text-xs transition-colors flex items-center justify-center gap-1"
                                    >
                                        <RotateCcw size={13} />
                                        <span>Undo</span>
                                    </button>
                                </div>
                            </div>
                        )
                    }

                    // Real Error Handling (matches user screenshot with 410 / retired models)
                    if (entry.role === 'error' && entry.errorDetails) {
                        const err = entry.errorDetails
                        const is410 = err.code === 410 || err.title.toLowerCase().includes('retired')

                        return (
                            <div
                                key={entry.id}
                                className="p-3.5 rounded-2xl bg-white/95 border border-[#e5484d]/30 shadow-sm flex flex-col gap-2.5 animate-in fade-in"
                            >
                                <div className="flex items-center gap-2 text-[#e5484d]">
                                    <AlertCircle size={15} className="shrink-0" />
                                    <span className="font-semibold text-xs text-[#16151f]">
                                        {is410 ? 'Model retired' : err.title || 'Model unavailable'}
                                    </span>
                                </div>

                                <p className="text-xs text-[#6d6b80] leading-relaxed">
                                    {is410
                                        ? `${selectedModel} was retired by the provider. Switched to suggested replacement: ${err.suggestedModel || 'glm-5.3-flash:cloud'}.`
                                        : err.message}
                                </p>

                                {/* Action Buttons */}
                                <div className="flex flex-col gap-1.5 pt-1">
                                    {err.suggestedModel && (
                                        <button
                                            onClick={() => {
                                                onSelectModel(err.suggestedModel!)
                                                onSendMessage(timeline[timeline.length - 2]?.content || 'Continue')
                                            }}
                                            className="w-full py-1.5 rounded-xl bg-[#5838d6] hover:bg-[#492bc4] text-white font-medium text-xs shadow-sm transition-colors"
                                        >
                                            Switch to {err.suggestedModel} & retry
                                        </button>
                                    )}

                                    {/* Secondary compatible models */}
                                    <div className="flex items-center gap-1.5">
                                        <span className="text-[10px] text-[#8a879c]">Or try:</span>
                                        {AVAILABLE_MODELS.filter((m) => !m.retired && m.id !== err.suggestedModel)
                                            .slice(0, 2)
                                            .map((m) => (
                                                <button
                                                    key={m.id}
                                                    onClick={() => onSelectModel(m.id)}
                                                    className="px-2 py-0.5 rounded-md bg-black/[0.05] hover:bg-black/[0.08] text-[10px] font-mono text-[#16151f]"
                                                >
                                                    {m.name.split(' ')[0]}
                                                </button>
                                            ))}
                                    </div>
                                </div>

                                {/* Collapsed Technical Details */}
                                <div className="pt-2 border-t border-[rgba(22,21,40,0.06)]">
                                    <button
                                        onClick={() => toggleTechnical(entry.id)}
                                        className="text-[10px] text-[#8a879c] hover:text-[#16151f] flex items-center gap-1"
                                    >
                                        <span>Technical details</span>
                                        {showTechnicalDetails[entry.id] ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                                    </button>

                                    {showTechnicalDetails[entry.id] && (
                                        <div className="mt-2 p-2 rounded-lg bg-black/[0.03] text-[10px] font-mono text-[#6d6b80] flex flex-col gap-1 overflow-x-auto">
                                            <div>Status code: {err.code || 410}</div>
                                            {err.requestId && <div>Request ID: {err.requestId}</div>}
                                            <div className="text-[#e5484d]">{err.raw || err.message}</div>
                                            <div className="pt-1 flex items-center justify-between">
                                                <span>ollama pull {err.suggestedModel || 'deepseek-coder-v2:16b'}</span>
                                                <button
                                                    onClick={() => copyText(`ollama pull ${err.suggestedModel || 'deepseek-coder-v2:16b'}`, idx)}
                                                    className="p-1 hover:text-[#16151f]"
                                                >
                                                    <Copy size={11} />
                                                </button>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>
                        )
                    }

                    // Default assistant message
                    return (
                        <div
                            key={entry.id}
                            className="p-3 rounded-2xl bg-white/80 border border-[rgba(22,21,40,0.08)] shadow-sm text-xs text-[#16151f] leading-relaxed flex flex-col gap-2"
                        >
                            <div>{entry.content}</div>
                            {onApplyCodeBlock && entry.content?.includes('```') && (
                                <button
                                    onClick={() => onApplyCodeBlock(entry.content!)}
                                    className="self-start px-2.5 py-1 rounded-lg bg-[#7c5cff]/10 hover:bg-[#7c5cff]/20 text-[#5838d6] font-medium text-[11px] flex items-center gap-1 transition-colors"
                                >
                                    <Wrench size={11} />
                                    <span>Apply to active file</span>
                                </button>
                            )}
                        </div>
                    )
                })}
                <div ref={timelineEndRef} />
            </div>

            {/* 5. Input Area */}
            <div className="p-3 border-t border-[rgba(22,21,40,0.08)] bg-white/80 flex flex-col gap-2">
                <div className="relative rounded-xl border border-[rgba(22,21,40,0.12)] bg-white focus-within:border-[#7c5cff] shadow-sm transition-colors">
                    <textarea
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={handleKeyDown}
                        placeholder={
                            status === 'planning' || status === 'coding'
                                ? 'Agent is working…'
                                : 'Ask Code Agent (/fix, /explain, /refactor)…'
                        }
                        rows={2}
                        className="w-full resize-none p-2.5 text-xs text-[#16151f] placeholder:text-[#8a879c] focus:outline-none bg-transparent"
                    />

                    <div className="flex items-center justify-between px-2.5 pb-2">
                        <div className="text-[10px] text-[#8a879c] flex items-center gap-1 font-mono">
                            <span>Press Enter to send</span>
                        </div>

                        {status === 'planning' || status === 'coding' ? (
                            <button
                                onClick={onStopAgent}
                                title="Stop agent"
                                className="p-1.5 rounded-lg bg-[#e5484d] text-white hover:bg-[#d03d42] transition-colors"
                            >
                                <Square size={13} fill="currentColor" />
                            </button>
                        ) : (
                            <button
                                onClick={() => {
                                    if (input.trim()) {
                                        onSendMessage(input.trim())
                                        setInput('')
                                    }
                                }}
                                disabled={!input.trim()}
                                title="Send"
                                className="p-1.5 rounded-lg bg-[#5838d6] disabled:bg-black/[0.08] text-white disabled:text-[#8a879c] hover:bg-[#492bc4] transition-colors"
                            >
                                <Send size={13} />
                            </button>
                        )}
                    </div>
                </div>
            </div>
        </aside>
    )
}
