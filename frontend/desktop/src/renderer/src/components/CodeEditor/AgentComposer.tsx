import React from 'react'
import {
    FileCode2,
    ImagePlus,
    Paperclip,
    Send,
    Square,
    Terminal as TerminalIcon,
    Upload,
    X,
} from 'lucide-react'
import { MentionSlashPopover, type MentionSlashPopoverHandle } from './MentionSlashPopover'
import type { ComposerTriggerMatch, MentionItem, SlashCommand } from './mentionSlashTypes'
import type { ContextFileAttachment, ImageAttachment, PendingCommandApproval } from './codeAgentTypes'

export interface AgentComposerProps {
    isBusy: boolean
    input: string
    selectedModel: string
    isDraggingOver: boolean
    setIsDraggingOver: React.Dispatch<React.SetStateAction<boolean>>
    draggingLabel: string
    isFileDropEvent: (e: React.DragEvent) => boolean
    handleComposerDrop: (e: React.DragEvent) => Promise<void>
    composerInputRef: React.RefObject<HTMLTextAreaElement>
    popoverRef: React.RefObject<MentionSlashPopoverHandle>
    contextMenuRef: React.RefObject<HTMLDivElement>
    imageInputRef: React.RefObject<HTMLInputElement>
    fileInputRef: React.RefObject<HTMLInputElement>
    promptHistoryBrowsingUneditedRef: React.MutableRefObject<boolean>
    showContextMenu: boolean
    setShowContextMenu: React.Dispatch<React.SetStateAction<boolean>>
    contextSearch: string
    setContextSearch: React.Dispatch<React.SetStateAction<string>>
    openFiles: string[]
    workspaceFileList: Array<{ name: string; relativePath: string; absolutePath: string }>
    pendingImages: ImageAttachment[]
    setPendingImages: React.Dispatch<React.SetStateAction<ImageAttachment[]>>
    pendingFiles: ContextFileAttachment[]
    setPendingFiles: React.Dispatch<React.SetStateAction<ContextFileAttachment[]>>
    attachWorkspaceFile: (fp: string) => Promise<void>
    setLightboxUrl: React.Dispatch<React.SetStateAction<string | null>>
    pendingCommandApproval?: PendingCommandApproval | null
    onCommandDecision?: (approvalId: string, decision: 'allow' | 'always' | 'reject') => void
    composerTrigger: ComposerTriggerMatch | null
    setComposerTrigger: React.Dispatch<React.SetStateAction<ComposerTriggerMatch | null>>
    mentionItems: MentionItem[]
    slashCommands: SlashCommand[]
    handleSelectMention: (item: MentionItem) => void
    handleSelectSlash: (cmd: SlashCommand) => void
    handleOpenSavePrompt: () => void
    handleDeleteSavedPrompt: (command: string) => void
    showSavePromptModal: boolean
    setShowSavePromptModal: React.Dispatch<React.SetStateAction<boolean>>
    newPromptCommand: string
    setNewPromptCommand: React.Dispatch<React.SetStateAction<string>>
    newPromptLabel: string
    setNewPromptLabel: React.Dispatch<React.SetStateAction<string>>
    newPromptDesc: string
    setNewPromptDesc: React.Dispatch<React.SetStateAction<string>>
    newPromptTemplate: string
    setNewPromptTemplate: React.Dispatch<React.SetStateAction<string>>
    handleSavePromptSubmit: () => void
    handleComposerChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => void
    handleKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void
    handleComposerPaste: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void
    refreshTriggerAtCursor: (val: string, cursorPos: number) => void
    customModelMode: boolean
    setCustomModelMode: React.Dispatch<React.SetStateAction<boolean>>
    customModelInput: string
    setCustomModelInput: React.Dispatch<React.SetStateAction<string>>
    onSelectModel: (modelId: string) => void
    onStopAgent: () => void
    handleSendWithAttachments: () => void
    modelPickerSlot: React.ReactNode
}

export const AgentComposer: React.FC<AgentComposerProps> = ({
    isBusy,
    input,
    isDraggingOver,
    setIsDraggingOver,
    draggingLabel,
    isFileDropEvent,
    handleComposerDrop,
    composerInputRef,
    popoverRef,
    contextMenuRef,
    imageInputRef,
    fileInputRef,
    promptHistoryBrowsingUneditedRef,
    showContextMenu,
    setShowContextMenu,
    contextSearch,
    setContextSearch,
    openFiles,
    workspaceFileList,
    pendingImages,
    setPendingImages,
    pendingFiles,
    setPendingFiles,
    attachWorkspaceFile,
    setLightboxUrl,
    pendingCommandApproval,
    onCommandDecision,
    composerTrigger,
    setComposerTrigger,
    mentionItems,
    slashCommands,
    handleSelectMention,
    handleSelectSlash,
    handleOpenSavePrompt,
    handleDeleteSavedPrompt,
    showSavePromptModal,
    setShowSavePromptModal,
    newPromptCommand,
    setNewPromptCommand,
    newPromptLabel,
    setNewPromptLabel,
    newPromptDesc,
    setNewPromptDesc,
    newPromptTemplate,
    setNewPromptTemplate,
    handleSavePromptSubmit,
    handleComposerChange,
    handleKeyDown,
    handleComposerPaste,
    refreshTriggerAtCursor,
    customModelMode,
    setCustomModelMode,
    customModelInput,
    setCustomModelInput,
    onSelectModel,
    onStopAgent,
    handleSendWithAttachments,
    modelPickerSlot,
}) => {
    return (
        <>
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
                        ) : (
                            modelPickerSlot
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
        </>
    )
}
