import React, { useEffect, useRef, useState } from 'react'
import {
    Sparkles,
    MessageSquare,
    ChevronDown,
    Plus,
    Search,
    Copy,
    Trash2,
    Globe,
    Users,
    History,
} from 'lucide-react'
import { AgentChatSession, AgentStatus, filterChatSessions } from './codeAgentTypes'
import type { ArtifactRecord } from '../../types/electron'

export interface AgentPanelHeaderProps {
    status: AgentStatus
    isBusy: boolean
    isUltraNarrowPanel: boolean
    isCompactPanel: boolean
    isCompactHeaderLabels: boolean
    isCompactStatusLabel: boolean
    sessions?: AgentChatSession[]
    activeSession?: AgentChatSession
    activeSessionId?: string
    onSelectSession?: (sessionId: string) => void
    onDeleteSession?: (sessionId: string) => void
    onForkSession?: (sessionId: string) => void
    onNewChat: () => void
    onToggleBrowser?: () => void
    isBrowserOpen?: boolean
    browserAgentActive?: boolean
    onOpenManager?: () => void
    managedAgentCount?: number
    managedAgentNeedsApproval?: boolean
    artifacts?: ArtifactRecord[]
    onOpenArtifacts?: (artifactId?: string) => void
}

export const AgentPanelHeader: React.FC<AgentPanelHeaderProps> = ({
    status,
    isBusy,
    isUltraNarrowPanel,
    isCompactPanel,
    isCompactHeaderLabels,
    isCompactStatusLabel,
    sessions,
    activeSession,
    activeSessionId,
    onSelectSession,
    onDeleteSession,
    onForkSession,
    onNewChat,
    onToggleBrowser,
    isBrowserOpen = false,
    browserAgentActive = false,
    onOpenManager,
    managedAgentCount = 0,
    managedAgentNeedsApproval = false,
    artifacts = [],
    onOpenArtifacts,
}) => {
    const [showSessionDropdown, setShowSessionDropdown] = useState(false)
    const [sessionSearchQuery, setSessionSearchQuery] = useState('')
    const sessionDropdownRef = useRef<HTMLDivElement>(null)

    useEffect(() => {
        const handleOutside = (e: MouseEvent) => {
            if (sessionDropdownRef.current && !sessionDropdownRef.current.contains(e.target as Node)) {
                setShowSessionDropdown(false)
            }
        }
        document.addEventListener('mousedown', handleOutside)
        return () => document.removeEventListener('mousedown', handleOutside)
    }, [])

    return (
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
    )
}
