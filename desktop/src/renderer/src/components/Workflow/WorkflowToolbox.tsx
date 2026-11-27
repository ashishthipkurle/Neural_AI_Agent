import React, { useState } from 'react';
import {
    GripVertical,
    Clock,
    Zap,
    Mail,
    Send,
    FileText,
    CheckSquare,
    CheckCircle,
    Calendar,
    CalendarCheck,
    Globe,
    Compass,
    Database,
    Save,
    Bell,
    GitBranch,
    Timer,
    Sparkles,
    Terminal,
    TrendingUp,
    LucideIcon
} from 'lucide-react';
import {
    ToolCategory,
    ToolCard,
    CATEGORIES,
    TOOL_CARDS,
    COLOR_TOKENS
} from './types';

const ICON_MAP: Record<string, LucideIcon> = {
    Clock,
    Zap,
    Mail,
    Send,
    FileText,
    CheckSquare,
    CheckCircle,
    Calendar,
    CalendarCheck,
    Globe,
    Compass,
    Database,
    Save,
    Bell,
    GitBranch,
    Timer,
    Sparkles,
    Terminal,
    TrendingUp
};

interface WorkflowToolboxProps {
    onSelectTool?: (tool: ToolCard) => void;
}

export const WorkflowToolbox: React.FC<WorkflowToolboxProps> = ({ onSelectTool }) => {
    const [activeCategory, setActiveCategory] = useState<ToolCategory>('All');

    const filteredTools = activeCategory === 'All'
        ? TOOL_CARDS
        : TOOL_CARDS.filter(t => t.category === activeCategory);

    return (
        <aside
            className="w-full shrink-0 border-t border-[rgba(22,21,40,0.08)] select-none"
            style={{
                backgroundColor: 'rgba(255, 255, 255, 0.78)',
                backdropFilter: 'blur(16px)',
                WebkitBackdropFilter: 'blur(16px)'
            }}
            aria-label="Workflow Toolbox"
        >
            {/* Category Filter Tabs */}
            <div className="flex items-center gap-1.5 px-4 pt-2 pb-1 overflow-x-auto no-scrollbar">
                {CATEGORIES.map(category => {
                    const isActive = activeCategory === category;
                    return (
                        <button
                            key={category}
                            type="button"
                            onClick={() => setActiveCategory(category)}
                            className={`px-3 py-1 rounded-xl text-[11px] font-medium transition-all whitespace-nowrap ${
                                isActive
                                    ? 'bg-[#16151f] text-white shadow-xs'
                                    : 'text-[#6d6b80] hover:text-[#16151f] hover:bg-black/[0.04]'
                            }`}
                            aria-pressed={isActive}
                        >
                            {category}
                        </button>
                    );
                })}
            </div>

            {/* Scrollable Tool Chips Row */}
            <div
                className="flex items-center gap-2.5 px-4 py-2 overflow-x-auto no-scrollbar"
                role="list"
                aria-label="Available tools"
            >
                {filteredTools.map(tool => {
                    const color = COLOR_TOKENS[tool.color] || COLOR_TOKENS.amber;
                    const IconComp = ICON_MAP[tool.icon] || Zap;

                    return (
                        <div
                            key={tool.id}
                            draggable
                            onDragStart={(e) => {
                                e.dataTransfer.setData('neural/tool-id', tool.id);
                                e.dataTransfer.effectAllowed = 'copy';
                            }}
                            onClick={() => onSelectTool?.(tool)}
                            className="tool-chip shrink-0 flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-white border border-[rgba(22,21,40,0.10)] hover:border-[#f59e0b] shadow-xs hover:shadow-md transition-all cursor-grab active:cursor-grabbing group hover:-translate-y-0.5"
                            role="listitem"
                            title={`Drag ${tool.label} onto canvas: ${tool.subtitle}`}
                            aria-label={`Draggable tool: ${tool.label}. ${tool.subtitle}`}
                        >
                            {/* Grip handle */}
                            <GripVertical size={12} className="text-[#8a879c] group-hover:text-[#6d6b80] shrink-0" />

                            {/* Coloured icon tile */}
                            <div
                                className="w-6 h-6 rounded-lg flex items-center justify-center shrink-0 transition-transform group-hover:scale-105"
                                style={{
                                    backgroundColor: color.bg,
                                    border: `1px solid ${color.border}`
                                }}
                            >
                                <IconComp size={12} className="text-[#16151f]" />
                            </div>

                            {/* Label */}
                            <span className="text-[11px] font-medium text-[#16151f] whitespace-nowrap pr-1">
                                {tool.label}
                            </span>
                        </div>
                    );
                })}
            </div>
        </aside>
    );
};
