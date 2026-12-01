/**
 * Phase B — Mention & Slash-Command Popover
 *
 * Renders a compact autocomplete dropdown above the chat composer textarea.
 * Triggered by typing "@" (mentions) or "/" (slash commands & saved prompts).
 */
import React, { useState, useEffect, useRef, useMemo, useCallback, useImperativeHandle } from 'react'
import {
    FileText,
    FolderOpen,
    Hash,
    Terminal as TerminalIcon,
    AlertCircle,
    GitBranch,
    MousePointerClick,
    BookOpen,
    Wrench,
    TestTube2,
    Sparkles,
    Zap,
    Type as TypeIcon,
    Shield,
    GitCommit,
    FileCode2,
    Bookmark,
    Plus,
    Trash2,
} from 'lucide-react'
import type { MentionItem, MentionKind, SlashCommand } from './mentionSlashTypes'
import {
    filterMentionItems,
    filterSlashCommands,
    BUILTIN_SLASH_COMMANDS,
} from './mentionSlashTypes'

const MENTION_KIND_ICON: Record<MentionKind, React.ReactNode> = {
    file: <FileText size={13} className="text-sky-500 dark:text-sky-400" />,
    folder: <FolderOpen size={13} className="text-amber-500 dark:text-amber-400" />,
    symbol: <Hash size={13} className="text-purple-500 dark:text-purple-400" />,
    terminal: <TerminalIcon size={13} className="text-emerald-500 dark:text-emerald-400" />,
    problems: <AlertCircle size={13} className="text-rose-500 dark:text-rose-400" />,
    diff: <GitBranch size={13} className="text-orange-500 dark:text-orange-400" />,
    selection: <MousePointerClick size={13} className="text-cyan-500 dark:text-cyan-400" />,
}

const SLASH_ICON_MAP: Record<string, React.ReactNode> = {
    BookOpen: <BookOpen size={13} className="text-sky-500 dark:text-sky-400" />,
    Wrench: <Wrench size={13} className="text-amber-500 dark:text-amber-400" />,
    TestTube2: <TestTube2 size={13} className="text-emerald-500 dark:text-emerald-400" />,
    Sparkles: <Sparkles size={13} className="text-purple-500 dark:text-purple-400" />,
    FileText: <FileText size={13} className="text-sky-500 dark:text-sky-400" />,
    Zap: <Zap size={13} className="text-amber-500 dark:text-amber-400" />,
    Type: <TypeIcon size={13} className="text-cyan-500 dark:text-cyan-400" />,
    Shield: <Shield size={13} className="text-rose-500 dark:text-rose-400" />,
    GitCommit: <GitCommit size={13} className="text-orange-500 dark:text-orange-400" />,
    Terminal: <TerminalIcon size={13} className="text-emerald-500 dark:text-emerald-400" />,
}

export type PopoverMode = 'mention' | 'slash' | null

export interface MentionSlashPopoverHandle {
    handleKeyDown: (e: React.KeyboardEvent) => boolean
}

export interface MentionSlashPopoverProps {
    mode: PopoverMode
    query: string
    mentionItems: MentionItem[]
    slashCommands?: SlashCommand[]
    onSelectMention: (item: MentionItem) => void
    onSelectSlash: (cmd: SlashCommand) => void
    onOpenSavePrompt?: () => void
    onDeleteSavedPrompt?: (command: string) => void
    onClose: () => void
    maxHeight?: number
}

export const MentionSlashPopover = React.forwardRef<MentionSlashPopoverHandle, MentionSlashPopoverProps>(
    (
        {
            mode,
            query,
            mentionItems,
            slashCommands = BUILTIN_SLASH_COMMANDS,
            onSelectMention,
            onSelectSlash,
            onOpenSavePrompt,
            onDeleteSavedPrompt,
            onClose,
            maxHeight = 250,
        },
        ref
    ) => {
        const [selectedIndex, setSelectedIndex] = useState(0)
        const listRef = useRef<HTMLDivElement>(null)

        const filteredMentions = useMemo(
            () => (mode === 'mention' ? filterMentionItems(mentionItems, query) : []),
            [mode, mentionItems, query]
        )

        const filteredSlash = useMemo(
            () => (mode === 'slash' ? filterSlashCommands(slashCommands, query) : []),
            [mode, slashCommands, query]
        )

        const totalItems = mode === 'mention' ? filteredMentions.length : filteredSlash.length

        useEffect(() => {
            setSelectedIndex(0)
        }, [query, mode])

        useEffect(() => {
            const list = listRef.current
            if (!list) return
            const active = list.querySelector('[data-active="true"]')
            if (active) {
                active.scrollIntoView({ block: 'nearest' })
            }
        }, [selectedIndex])

        const handleKeyDown = useCallback(
            (e: React.KeyboardEvent): boolean => {
                if (!mode) return false
                if (e.key === 'Escape') {
                    e.preventDefault()
                    onClose()
                    return true
                }
                if (totalItems === 0) return false

                if (e.key === 'ArrowDown') {
                    e.preventDefault()
                    setSelectedIndex((i) => (i + 1) % totalItems)
                    return true
                }
                if (e.key === 'ArrowUp') {
                    e.preventDefault()
                    setSelectedIndex((i) => (i - 1 + totalItems) % totalItems)
                    return true
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                    e.preventDefault()
                    if (mode === 'mention' && filteredMentions[selectedIndex]) {
                        onSelectMention(filteredMentions[selectedIndex])
                    } else if (mode === 'slash' && filteredSlash[selectedIndex]) {
                        onSelectSlash(filteredSlash[selectedIndex])
                    }
                    return true
                }
                return false
            },
            [mode, totalItems, selectedIndex, filteredMentions, filteredSlash, onSelectMention, onSelectSlash, onClose]
        )

        useImperativeHandle(ref, () => ({ handleKeyDown }), [handleKeyDown])

        if (!mode || (totalItems === 0 && !(mode === 'slash' && onOpenSavePrompt))) return null

        return (
            <div
                className="absolute bottom-[calc(100%+4px)] left-0 right-0 z-50 rounded-xl border border-black/[0.10] dark:border-white/[0.12] bg-white dark:bg-[#1d1f2e] shadow-xl overflow-hidden flex flex-col"
                style={{ maxHeight }}
                onMouseDown={(e) => {
                    // Prevent textarea blur when clicking inside popover
                    e.preventDefault()
                }}
            >
                <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-3)] dark:text-slate-400 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between select-none shrink-0">
                    <span>{mode === 'mention' ? '@ Reference Context' : '/ Commands & Saved Prompts'}</span>
                    <span className="font-mono normal-case text-[9.5px] opacity-75">
                        ↑↓ navigate · ↵ select
                    </span>
                </div>

                <div ref={listRef} className="overflow-y-auto flex-1">
                    {totalItems === 0 && (
                        <div className="px-3 py-4 text-center text-[11px] text-[var(--ink-3)]">
                            No matching items
                        </div>
                    )}

                    {mode === 'mention' &&
                        filteredMentions.map((item, i) => (
                            <button
                                key={`${item.kind}-${item.label}-${item.filePath || i}`}
                                type="button"
                                data-active={i === selectedIndex}
                                className={`w-full flex items-center gap-2 px-3 py-1.5 text-left text-[11.5px] transition-colors ${
                                    i === selectedIndex
                                        ? 'bg-[#5b46e8]/10 dark:bg-[#7c5cff]/18 text-[#5b46e8] dark:text-[#a792ff]'
                                        : 'text-[var(--ink)] dark:text-slate-200 hover:bg-black/[0.03] dark:hover:bg-white/[0.05]'
                                }`}
                                onClick={() => onSelectMention(item)}
                                onMouseEnter={() => setSelectedIndex(i)}
                            >
                                <span className="shrink-0">{MENTION_KIND_ICON[item.kind]}</span>
                                <span className="truncate font-medium font-mono text-[11px]">{item.label}</span>
                                <span className="px-1.5 py-0.2 rounded bg-black/[0.04] dark:bg-white/[0.07] text-[9px] uppercase tracking-wide text-[var(--ink-3)] shrink-0">
                                    {item.kind}
                                </span>
                                {item.detail && (
                                    <span className="ml-auto text-[10px] text-[var(--ink-3)] dark:text-slate-400 truncate max-w-[140px]">
                                        {item.detail}
                                    </span>
                                )}
                            </button>
                        ))}

                    {mode === 'slash' &&
                        filteredSlash.map((cmd, i) => (
                            <div
                                key={cmd.command}
                                data-active={i === selectedIndex}
                                onClick={() => onSelectSlash(cmd)}
                                onMouseEnter={() => setSelectedIndex(i)}
                                className={`group w-full flex items-center gap-2 px-3 py-1.5 text-left text-[11.5px] cursor-pointer transition-colors ${
                                    i === selectedIndex
                                        ? 'bg-[#5b46e8]/10 dark:bg-[#7c5cff]/18 text-[#5b46e8] dark:text-[#a792ff]'
                                        : 'text-[var(--ink)] dark:text-slate-200 hover:bg-black/[0.03] dark:hover:bg-white/[0.05]'
                                }`}
                            >
                                <span className="shrink-0">
                                    {cmd.isCustom ? (
                                        <Bookmark size={13} className="text-[#5b46e8] dark:text-[#a792ff]" />
                                    ) : cmd.icon && SLASH_ICON_MAP[cmd.icon] ? (
                                        SLASH_ICON_MAP[cmd.icon]
                                    ) : (
                                        <FileCode2 size={13} className="text-[var(--ink-3)]" />
                                    )}
                                </span>
                                <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                        <span className="font-mono font-semibold text-[11px]">{cmd.command}</span>
                                        <span className="text-[10.5px] opacity-80 truncate">{cmd.label}</span>
                                    </div>
                                    <div className="text-[10px] text-[var(--ink-3)] dark:text-slate-400 truncate">
                                        {cmd.description}
                                    </div>
                                </div>
                                {cmd.isCustom && onDeleteSavedPrompt && (
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            e.stopPropagation()
                                            onDeleteSavedPrompt(cmd.id || cmd.command)
                                        }}
                                        className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-rose-500/15 text-[var(--ink-3)] hover:text-rose-500 shrink-0 transition-opacity"
                                        title="Delete saved prompt"
                                    >
                                        <Trash2 size={11} />
                                    </button>
                                )}
                            </div>
                        ))}
                </div>

                {mode === 'slash' && onOpenSavePrompt && (
                    <div className="px-3 py-1.5 border-t border-black/[0.06] dark:border-white/[0.08] bg-black/[0.015] dark:bg-white/[0.02] flex items-center justify-between shrink-0">
                        <button
                            type="button"
                            onClick={onOpenSavePrompt}
                            className="flex items-center gap-1 text-[10.5px] font-medium text-[#5b46e8] dark:text-[#a792ff] hover:underline"
                        >
                            <Plus size={11} />
                            <span>Save new prompt…</span>
                        </button>
                        <span className="text-[9.5px] text-[var(--ink-3)]">Supports {'{{selection_or_file}}'}, {'{{problems}}'}</span>
                    </div>
                )}
            </div>
        )
    }
)

MentionSlashPopover.displayName = 'MentionSlashPopover'
export default MentionSlashPopover
