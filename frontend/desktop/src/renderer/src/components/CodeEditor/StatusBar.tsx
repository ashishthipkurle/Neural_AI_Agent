import React, { useState } from 'react';
import {
    GitBranch,
    Radio,
    Terminal,
    Share2,
    Check,
    ChevronUp
} from 'lucide-react';
import { AgentStatus, DiffSummary } from './codeAgentTypes';

interface StatusBarProps {
    cursorPos: { line: number; column: number };
    language: string;
    agentStatus: AgentStatus;
    hasActiveEditor?: boolean;
    buildStamp?: string;
    diffSummary?: DiffSummary;
    gitBranch?: string;
    syncCounts?: { ahead: number; behind: number };
    isGitDirty?: boolean;
    tabSize?: number;
    encoding?: string;
    formatOnSave?: boolean;
    onToggleFormatOnSave?: () => void;
    onToggleTerminal: () => void;
    isTerminalOpen: boolean;
    hasNewTerminalOutput?: boolean;
    onChangeTabSize?: (size: number) => void;
    onChangeLanguage?: (lang: string) => void;
    onInitGit?: () => void;
    extensionStatusItems?: Array<{
        id: string;
        text: string;
        tooltip?: string;
        command?: string;
        alignment?: number;
    }>;
    onClickExtensionCommand?: (commandId: string) => void;
}

export const StatusBar: React.FC<StatusBarProps> = ({
    cursorPos,
    language,
    agentStatus,
    hasActiveEditor = false,
    buildStamp,
    diffSummary,
    gitBranch = '',
    syncCounts = { ahead: 0, behind: 0 },
    isGitDirty = false,
    tabSize = 2,
    encoding = 'UTF-8',
    formatOnSave = false,
    onToggleFormatOnSave,
    onToggleTerminal,
    isTerminalOpen,
    hasNewTerminalOutput,
    onChangeTabSize,
    onChangeLanguage,
    onInitGit,
    extensionStatusItems = [],
    onClickExtensionCommand
}) => {
    const [isRemote, setIsRemote] = useState(false);
    const [showLangMenu, setShowLangMenu] = useState(false);

    const languages = ['TypeScript', 'JavaScript', 'HTML', 'CSS', 'JSON', 'Markdown', 'Python'];

    return (
        <footer
            aria-label="Status bar"
            title={buildStamp ? `Neural Code · Build ${buildStamp}` : 'Neural Code'}
            className="h-[26px] w-full bg-[#f5f6fb] dark:bg-[#12111c] border-t border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] rounded-none flex items-center justify-between px-3 select-none text-[11px] font-mono text-[#6d6b80] dark:text-[#9a97b0] shrink-0 z-40"
        >
            {/* Left side items: Remote/Local, Live Share, Git Branch + Sync, Diff, Agent status */}
            <div className="flex items-center gap-3">
                {/* Remote / Local Toggle Chip */}
                <button
                    onClick={() => setIsRemote(!isRemote)}
                    title="Toggle Local/Remote Workspace"
                    className="px-2 py-0.5 rounded-full bg-[#7c5cff] text-white font-medium text-[10px] flex items-center gap-1 shadow-sm hover:bg-[#6844e3] transition-colors"
                >
                    <Radio size={10} />
                    <span>{isRemote ? 'Remote' : 'Local'}</span>
                </button>

                {/* Live Share (Disabled with tooltip) */}
                <div
                    title="Live Share (Coming in Phase 5)"
                    className="flex items-center gap-1 text-[#8a879c] dark:text-[#6c6984] cursor-not-allowed opacity-75 hover:opacity-100 transition-opacity"
                >
                    <Share2 size={11} />
                    <span className="text-[10px]">Share</span>
                </div>

                {/* Git branch + sync counts */}
                {gitBranch ? (
                    <div className="flex items-center gap-1 hover:text-[#16151f] dark:hover:text-[#f3f2f8] cursor-pointer transition-colors">
                        <GitBranch size={12} />
                        <span>{gitBranch}</span>
                        {isGitDirty && <span className="text-[#d97706] font-bold">*</span>}
                        {(syncCounts.ahead > 0 || syncCounts.behind > 0) && (
                            <span className="text-[10px] text-[#8a879c] dark:text-[#6c6984] ml-0.5">
                                {syncCounts.ahead > 0 ? `↑${syncCounts.ahead}` : ''}{syncCounts.behind > 0 ? ` ↓${syncCounts.behind}` : ''}
                            </span>
                        )}
                    </div>
                ) : onInitGit ? (
                    <button
                        onClick={onInitGit}
                        title="Click to initialize git repository for this workspace"
                        className="flex items-center gap-1 text-[#7c5cff] hover:text-[#5838d6] font-medium transition-colors cursor-pointer"
                    >
                        <GitBranch size={12} />
                        <span>Initialize repository</span>
                    </button>
                ) : null}

                {/* Mini Diff bar */}
                {diffSummary && (diffSummary.added > 0 || diffSummary.deleted > 0) && (
                    <div className="flex items-center gap-1 font-semibold text-[10px]">
                        {diffSummary.added > 0 && <span className="text-[#0f9d74]">+{diffSummary.added}</span>}
                        {diffSummary.deleted > 0 && <span className="text-[#e5484d]">-{diffSummary.deleted}</span>}
                    </div>
                )}

                {/* Agent Status with colored dot */}
                <div className="flex items-center gap-1.5 ml-1">
                    <span
                        className={`w-2 h-2 rounded-full ${
                            agentStatus === 'coding'
                                ? 'bg-[#7c5cff] animate-ping'
                                : agentStatus === 'planning'
                                ? 'bg-[#d97706] animate-pulse'
                                : agentStatus === 'error'
                                ? 'bg-[#e5484d]'
                                : 'bg-[#0f9d74]'
                        }`}
                    />
                    <span className="capitalize text-[#16151f] dark:text-[#f3f2f8] font-sans font-medium text-[11px]">
                        Agent: {agentStatus}
                    </span>
                </div>
            </div>

            {/* Right side items: Extension Status Items, Terminal toggle, Ln/Col, Spaces, Encoding, Language */}
            <div className="flex items-center gap-3 relative">
                {extensionStatusItems.map((item) => (
                    <button
                        key={item.id}
                        type="button"
                        title={item.tooltip || item.text}
                        onClick={() => item.command && onClickExtensionCommand?.(item.command)}
                        className="px-1.5 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06] hover:text-[#16151f] dark:hover:text-[#f3f2f8] text-[10px] truncate max-w-[140px]"
                    >
                        {item.text.replace(/\$\([^)]+\)\s*/g, '')}
                    </button>
                ))}
                {/* Terminal toggle button */}
                <button
                    onClick={onToggleTerminal}
                    title="Toggle Terminal (Ctrl+`)"
                    className={`flex items-center gap-1 px-2 py-0.5 rounded-md transition-colors ${
                        isTerminalOpen
                            ? 'bg-black/[0.06] dark:bg-white/[0.08] text-[#16151f] dark:text-[#f3f2f8]'
                            : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.04] text-[#6d6b80] dark:text-[#9a97b0]'
                    }`}
                >
                    <Terminal size={11} />
                    <span>Terminal</span>
                    {hasNewTerminalOutput && !isTerminalOpen && (
                        <span className="w-1.5 h-1.5 rounded-full bg-[#7c5cff] animate-ping ml-0.5" />
                    )}
                </button>

                {/* Active Editor Metadata (Only visible when an editor tab is open) */}
                {hasActiveEditor && (
                    <>
                        {/* Line / Column (Clickable to trigger Go to Line) */}
                        <div
                            title="Current cursor position"
                            className="hover:text-[#16151f] dark:hover:text-[#f3f2f8] cursor-pointer transition-colors"
                        >
                            Ln {cursorPos.line}, Col {cursorPos.column}
                        </div>

                        {/* Indentation (Clickable to toggle 2 vs 4 spaces) */}
                        <button
                            onClick={() => {
                                if (onChangeTabSize) {
                                    onChangeTabSize(tabSize === 2 ? 4 : 2);
                                }
                            }}
                            title="Click to toggle tab width (2 or 4)"
                            className="hover:text-[#16151f] dark:hover:text-[#f3f2f8] transition-colors"
                        >
                            Spaces: {tabSize}
                        </button>

                        {/* Format on Save toggle */}
                        {onToggleFormatOnSave && (
                            <button
                                onClick={onToggleFormatOnSave}
                                title={formatOnSave ? 'Format on Save: Enabled (click to disable)' : 'Format on Save: Disabled (click to enable)'}
                                className={`px-1.5 py-0.5 rounded text-[10px] transition-colors ${
                                    formatOnSave
                                        ? 'bg-[#5b46e8]/12 text-[#5b46e8] dark:text-[#a78bfa] font-semibold'
                                        : 'hover:text-[#16151f] dark:hover:text-[#f3f2f8]'
                                }`}
                            >
                                Fmt: {formatOnSave ? 'On' : 'Off'}
                            </button>
                        )}

                        {/* Encoding */}
                        <div title="File encoding" className="hover:text-[#16151f] dark:hover:text-[#f3f2f8] transition-colors">
                            {encoding}
                        </div>

                        {/* Language Mode (Clickable popover) */}
                        <div className="relative">
                            <button
                                onClick={() => setShowLangMenu(!showLangMenu)}
                                title="Click to select language mode"
                                className="hover:text-[#16151f] dark:hover:text-[#f3f2f8] capitalize transition-colors flex items-center gap-0.5"
                            >
                                <span>{language || 'Plain Text'}</span>
                                <ChevronUp size={11} className={showLangMenu ? 'rotate-180 transition-transform' : ''} />
                            </button>

                            {showLangMenu && (
                                <div
                                    onMouseLeave={() => setShowLangMenu(false)}
                                    className="absolute bottom-full right-0 mb-2 w-36 rounded-xl bg-white/95 dark:bg-[#141320]/95 backdrop-blur-xl border border-[rgba(22,21,40,0.10)] dark:border-[rgba(255,255,255,0.10)] shadow-xl py-1 text-xs text-[#16151f] dark:text-[#f3f2f8] z-50 animate-in fade-in slide-in-from-bottom-1"
                                >
                                    <div className="px-2.5 py-1 text-[10px] text-[#8a879c] uppercase font-semibold">Language</div>
                                    {languages.map((lang) => (
                                        <button
                                            key={lang}
                                            onClick={() => {
                                                if (onChangeLanguage) onChangeLanguage(lang.toLowerCase());
                                                setShowLangMenu(false);
                                            }}
                                            className="w-full px-2.5 py-1 text-left hover:bg-[#7c5cff]/10 hover:text-[#5838d6] flex items-center justify-between"
                                        >
                                            <span>{lang}</span>
                                            {language?.toLowerCase() === lang.toLowerCase() && (
                                                <Check size={12} className="text-[#0f9d74]" />
                                            )}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    </>
                )}
            </div>
        </footer>
    );
};
