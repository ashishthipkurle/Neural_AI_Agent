import React from 'react';
import {
    Files,
    Search,
    GitBranch,
    Blocks,
    Play,
    FlaskConical,
    Settings,
    MessageSquareCode
} from 'lucide-react';

export type ActivityTool = 'explorer' | 'search' | 'git' | 'debug' | 'testing' | 'extensions' | 'agent' | 'settings';

interface ActivityRailProps {
    activeTool: ActivityTool | null;
    isAgentPanelOpen: boolean;
    onSelectTool: (tool: ActivityTool) => void;
    onToggleAgentPanel: () => void;
    agentHasPendingPlan?: boolean;
    gitChangeCount?: number;
    extensionUpdateCount?: number;
    testFailCount?: number;
    onOpenSettings?: () => void;
}

export const ActivityRail: React.FC<ActivityRailProps> = ({
    activeTool,
    isAgentPanelOpen,
    onSelectTool,
    onToggleAgentPanel,
    agentHasPendingPlan,
    gitChangeCount = 0,
    extensionUpdateCount = 0,
    testFailCount = 0,
    onOpenSettings
}) => {
    return (
        <aside
            aria-label="Activity rail"
            className="w-[52px] h-full bg-[#f6f7fb] dark:bg-[#12111c] border-r border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] flex flex-col items-center justify-between py-2.5 shrink-0 select-none z-30"
        >
            {/* Top group: Explorer, Search, Source Control, Extensions, Run & Debug */}
            <div className="w-full flex flex-col items-center gap-1.5">
                {/* Explorer */}
                <button
                    title="Explorer (Ctrl+Shift+E)"
                    aria-label="Explorer"
                    onClick={() => onSelectTool('explorer')}
                    className={`activity-rail-btn w-10 h-10 rounded-[13px] relative flex items-center justify-center transition-colors group ${activeTool === 'explorer'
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
                    className={`activity-rail-btn w-10 h-10 rounded-[13px] relative flex items-center justify-center transition-colors group ${activeTool === 'search'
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
                    className={`activity-rail-btn w-10 h-10 rounded-[13px] relative flex items-center justify-center transition-colors group ${activeTool === 'git'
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
                    className={`activity-rail-btn w-10 h-10 rounded-[13px] relative flex items-center justify-center transition-colors group ${activeTool === 'extensions'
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
                    onClick={() => onSelectTool('debug')}
                    title="Run & Debug (Ctrl+Shift+D)"
                    aria-label="Run & Debug"
                    className={`w-10 h-10 rounded-[13px] relative flex items-center justify-center transition-all group ${
                        activeTool === 'debug'
                            ? 'bg-gradient-to-br from-[#7c5cff] to-[#5838d6] text-white shadow-[0_6px_16px_rgba(124,92,255,0.28)]'
                            : 'text-[#6d6b80] dark:text-[#9a97b0] hover:text-[#16151f] dark:hover:text-[#f3f2f8] hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                    }`}
                >
                    <Play size={18} strokeWidth={1.8} />
                </button>

                {/* Testing */}
                <button
                    onClick={() => onSelectTool('testing')}
                    title="Testing"
                    aria-label="Testing"
                    className={`activity-rail-btn w-10 h-10 rounded-[13px] relative flex items-center justify-center transition-colors group ${activeTool === 'testing'
                        ? 'bg-[#7c5cff]/[0.14] text-[#5838d6] dark:text-[#a78bfa]'
                        : 'text-[#6d6b80] dark:text-[#9a97b0] hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.04]'
                        }`}
                >
                    {activeTool === 'testing' && (
                        <div className="absolute left-0 top-2 bottom-2 w-[3px] bg-[#7c5cff] rounded-r" />
                    )}
                    <FlaskConical size={18} strokeWidth={1.8} className="group-hover:scale-105 transition-transform" />
                    {testFailCount > 0 && (
                        <span className="absolute top-1 right-1 px-1 min-w-[14px] h-[14px] rounded-full bg-rose-500 text-white text-[9px] font-mono font-semibold flex items-center justify-center shadow-sm">
                            {testFailCount}
                        </span>
                    )}
                </button>
            </div>

            {/* Bottom group: Agent & Settings */}
            <div className="w-full flex flex-col items-center gap-1.5">
                {/* Agent Toggle */}
                <button
                    title="Code Agent (Toggle)"
                    aria-label="Code Agent"
                    onClick={onToggleAgentPanel}
                    className={`activity-rail-btn w-10 h-10 rounded-[13px] relative flex items-center justify-center transition-colors group ${isAgentPanelOpen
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
                    className={`activity-rail-btn w-10 h-10 rounded-[13px] relative flex items-center justify-center transition-colors group ${activeTool === 'settings'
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
