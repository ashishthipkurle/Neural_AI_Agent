import React from 'react';
import {
    Files,
    Search,
    GitBranch,
    Blocks,
    Play,
    Settings,
    MessageSquareCode
} from 'lucide-react';

export type ActivityTool = 'explorer' | 'search' | 'git' | 'extensions' | 'agent' | 'settings';

interface ActivityRailProps {
    activeTool: ActivityTool | null;
    isAgentPanelOpen: boolean;
    onSelectTool: (tool: ActivityTool) => void;
    onToggleAgentPanel: () => void;
    agentHasPendingPlan?: boolean;
    gitChangeCount?: number;
    extensionUpdateCount?: number;
    onOpenSettings?: () => void;
}

export const ActivityRail: React.FC<ActivityRailProps> = ({
    activeTool,
    isAgentPanelOpen,
    onSelectTool,
    onToggleAgentPanel,
    agentHasPendingPlan,
    gitChangeCount = 2,
    extensionUpdateCount = 1,
    onOpenSettings
}) => {
    return (
        <aside
            aria-label="Activity rail"
            className="w-[56px] h-full neural-glass-card flex flex-col items-center justify-between py-2.5 shrink-0 select-none z-30 animate-panel-rise"
            style={{ animationDelay: '0ms' }}
        >
            {/* Top group: Explorer, Search, Source Control, Extensions, Run & Debug */}
            <div className="w-full flex flex-col items-center gap-1.5">
                {/* Explorer */}
                <button
                    title="Explorer (Ctrl+Shift+E)"
                    aria-label="Explorer"
                    onClick={() => onSelectTool('explorer')}
                    className={`w-10 h-10 rounded-[13px] relative flex items-center justify-center transition-colors group ${
                        activeTool === 'explorer'
                            ? 'bg-[#7c5cff]/[0.14] text-[#5838d6] dark:text-[#a78bfa]'
                            : 'text-[#6d6b80] dark:text-[#9a97b0] hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.04]'
                    }`}
                >
                    {activeTool === 'explorer' && (
                        <div className="absolute left-0 top-2 bottom-2 w-[3px] bg-[#7c5cff] rounded-r" />
                    )}
                    <Files size={19} strokeWidth={1.8} className="group-hover:scale-105 transition-transform" />
                </button>

                {/* Search */}
                <button
                    title="Search (Ctrl+Shift+F)"
                    aria-label="Search"
                    onClick={() => onSelectTool('search')}
                    className={`w-10 h-10 rounded-[13px] relative flex items-center justify-center transition-colors group ${
                        activeTool === 'search'
                            ? 'bg-[#7c5cff]/[0.14] text-[#5838d6] dark:text-[#a78bfa]'
                            : 'text-[#6d6b80] dark:text-[#9a97b0] hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.04]'
                    }`}
                >
                    {activeTool === 'search' && (
                        <div className="absolute left-0 top-2 bottom-2 w-[3px] bg-[#7c5cff] rounded-r" />
                    )}
                    <Search size={19} strokeWidth={1.8} className="group-hover:scale-105 transition-transform" />
                </button>

                {/* Source Control */}
                <button
                    title="Source Control (Ctrl+Shift+G)"
                    aria-label="Source Control"
                    onClick={() => onSelectTool('git')}
                    className={`w-10 h-10 rounded-[13px] relative flex items-center justify-center transition-colors group ${
                        activeTool === 'git'
                            ? 'bg-[#7c5cff]/[0.14] text-[#5838d6] dark:text-[#a78bfa]'
                            : 'text-[#6d6b80] dark:text-[#9a97b0] hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.04]'
                    }`}
                >
                    {activeTool === 'git' && (
                        <div className="absolute left-0 top-2 bottom-2 w-[3px] bg-[#7c5cff] rounded-r" />
                    )}
                    <GitBranch size={19} strokeWidth={1.8} className="group-hover:scale-105 transition-transform" />
                    {gitChangeCount > 0 && (
                        <span className="absolute top-1 right-1 px-1 min-w-[14px] h-[14px] rounded-full bg-[#7c5cff] text-white text-[9px] font-mono font-semibold flex items-center justify-center shadow-sm">
                            {gitChangeCount}
                        </span>
                    )}
                </button>

                {/* Extensions */}
                <button
                    title="Extensions (Ctrl+Shift+X)"
                    aria-label="Extensions"
                    onClick={() => onSelectTool('extensions')}
                    className={`w-10 h-10 rounded-[13px] relative flex items-center justify-center transition-colors group ${
                        activeTool === 'extensions'
                            ? 'bg-[#7c5cff]/[0.14] text-[#5838d6] dark:text-[#a78bfa]'
                            : 'text-[#6d6b80] dark:text-[#9a97b0] hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.04]'
                    }`}
                >
                    {activeTool === 'extensions' && (
                        <div className="absolute left-0 top-2 bottom-2 w-[3px] bg-[#7c5cff] rounded-r" />
                    )}
                    <Blocks size={19} strokeWidth={1.8} className="group-hover:scale-105 transition-transform" />
                    {extensionUpdateCount > 0 && (
                        <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-[#0ea5e9] shadow-sm" />
                    )}
                </button>

                {/* Run & Debug */}
                <button
                    title="Run & Debug (Coming in Phase 4)"
                    aria-label="Run & Debug"
                    className="w-10 h-10 rounded-[13px] relative flex items-center justify-center text-[#6d6b80]/50 dark:text-[#9a97b0]/50 hover:text-[#6d6b80] cursor-not-allowed group"
                >
                    <Play size={18} strokeWidth={1.8} />
                </button>
            </div>

            {/* Bottom group: Agent & Settings */}
            <div className="w-full flex flex-col items-center gap-1.5">
                {/* Agent Toggle */}
                <button
                    title="Code Agent (Toggle)"
                    aria-label="Code Agent"
                    onClick={onToggleAgentPanel}
                    className={`w-10 h-10 rounded-[13px] relative flex items-center justify-center transition-colors group ${
                        isAgentPanelOpen
                            ? 'bg-[#7c5cff]/[0.16] text-[#5838d6] dark:text-[#a78bfa]'
                            : 'text-[#6d6b80] dark:text-[#9a97b0] hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.04]'
                    }`}
                >
                    {isAgentPanelOpen && (
                        <div className="absolute left-0 top-2 bottom-2 w-[3px] bg-[#7c5cff] rounded-r" />
                    )}
                    <MessageSquareCode size={19} strokeWidth={1.8} className="group-hover:scale-105 transition-transform" />
                    {agentHasPendingPlan && (
                        <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#7c5cff] animate-ping" />
                    )}
                </button>

                {/* Settings */}
                <button
                    title="Settings"
                    aria-label="Settings"
                    onClick={() => {
                        if (onOpenSettings) onOpenSettings();
                        else onSelectTool('settings');
                    }}
                    className={`w-10 h-10 rounded-[13px] relative flex items-center justify-center transition-colors group ${
                        activeTool === 'settings'
                            ? 'bg-[#7c5cff]/[0.14] text-[#5838d6] dark:text-[#a78bfa]'
                            : 'text-[#6d6b80] dark:text-[#9a97b0] hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.04]'
                    }`}
                >
                    <Settings size={19} strokeWidth={1.8} className="group-hover:rotate-45 transition-transform duration-300" />
                </button>
            </div>
        </aside>
    );
};
