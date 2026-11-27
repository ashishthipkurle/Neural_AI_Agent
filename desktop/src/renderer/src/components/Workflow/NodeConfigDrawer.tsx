import React, { useState, useEffect } from 'react';
import {
    X,
    Sliders,
    Zap,
    Clock,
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
    WorkflowNode,
    NODE_CONFIG_SCHEMAS,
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

interface NodeConfigDrawerProps {
    node: WorkflowNode | null;
    onUpdateNode: (nodeId: string, updates: Partial<WorkflowNode>) => void;
    onClose: () => void;
}

export const NodeConfigDrawer: React.FC<NodeConfigDrawerProps> = ({
    node,
    onUpdateNode,
    onClose
}) => {
    if (!node) return null;

    const color = COLOR_TOKENS[node.color] || COLOR_TOKENS.amber;
    const IconComp = ICON_MAP[node.icon] || Zap;
    const fields = NODE_CONFIG_SCHEMAS[node.tool_id] || [];

    const [labelDraft, setLabelDraft] = useState(node.label);
    const [configDraft, setConfigDraft] = useState<Record<string, any>>(node.config || {});

    useEffect(() => {
        setLabelDraft(node.label);
        setConfigDraft(node.config || {});
    }, [node.id, node.label, node.config]);

    const handleFieldChange = (key: string, value: any) => {
        const next = { ...configDraft, [key]: value };
        setConfigDraft(next);
        onUpdateNode(node.id, { config: next });
    };

    const handleLabelBlur = () => {
        const trimmed = labelDraft.trim();
        if (trimmed && trimmed !== node.label) {
            onUpdateNode(node.id, { label: trimmed });
        }
    };

    return (
        <aside
            className="absolute top-0 right-0 bottom-0 w-80 bg-white/95 border-l border-[rgba(22,21,40,0.10)] shadow-2xl z-40 flex flex-col backdrop-blur-xl animate-in slide-in-from-right duration-200"
            aria-label="Node Configuration Panel"
        >
            {/* Header */}
            <div className="p-4 border-b border-[rgba(22,21,40,0.08)] flex items-center justify-between bg-black/[0.01]">
                <div className="flex items-center gap-2.5 min-w-0">
                    <div
                        className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 shadow-xs"
                        style={{ backgroundColor: color.bg, border: `1px solid ${color.border}` }}
                    >
                        <IconComp size={15} className="text-[#16151f]" />
                    </div>
                    <div className="min-w-0">
                        <input
                            type="text"
                            value={labelDraft}
                            onChange={(e) => setLabelDraft(e.target.value)}
                            onBlur={handleLabelBlur}
                            className="text-xs font-semibold text-[#16151f] bg-transparent border-b border-transparent hover:border-[#f59e0b] focus:border-[#f59e0b] outline-none truncate w-full"
                            title="Click to rename step"
                        />
                        <div className="text-[10px] text-[#6d6b80] uppercase tracking-wider">
                            {node.category} · {node.tool_id}
                        </div>
                    </div>
                </div>

                <button
                    type="button"
                    onClick={onClose}
                    className="p-1.5 rounded-lg hover:bg-black/[0.05] text-[#8a879c] hover:text-[#16151f] transition-colors"
                    title="Close properties"
                    aria-label="Close configuration"
                >
                    <X size={14} />
                </button>
            </div>

            {/* Config Fields */}
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {fields.length === 0 ? (
                    <div className="py-8 text-center text-xs text-[#8a879c] italic">
                        This node does not require additional configuration.
                    </div>
                ) : (
                    fields.map(field => {
                        const val = configDraft[field.key] ?? '';

                        return (
                            <div key={field.key} className="space-y-1.5">
                                <label className="block text-[11px] font-medium text-[#16151f]">
                                    {field.label}
                                </label>

                                {field.type === 'textarea' ? (
                                    <textarea
                                        value={val}
                                        onChange={(e) => handleFieldChange(field.key, e.target.value)}
                                        placeholder={field.placeholder}
                                        rows={3}
                                        className="w-full px-3 py-2 rounded-xl bg-black/[0.02] border border-[rgba(22,21,40,0.12)] text-xs text-[#16151f] placeholder:text-[#8a879c] outline-none focus:border-[#f59e0b] focus:bg-white resize-none shadow-2xs transition-all font-sans"
                                    />
                                ) : field.type === 'select' ? (
                                    <select
                                        value={val || field.options?.[0] || ''}
                                        onChange={(e) => handleFieldChange(field.key, e.target.value)}
                                        className="w-full px-3 py-2 rounded-xl bg-black/[0.02] border border-[rgba(22,21,40,0.12)] text-xs text-[#16151f] outline-none focus:border-[#f59e0b] focus:bg-white shadow-2xs transition-all font-sans"
                                    >
                                        {field.options?.map(opt => (
                                            <option key={opt} value={opt}>
                                                {opt}
                                            </option>
                                        ))}
                                    </select>
                                ) : (
                                    <input
                                        type={field.type}
                                        value={val}
                                        onChange={(e) => handleFieldChange(field.key, field.type === 'number' ? Number(e.target.value) : e.target.value)}
                                        placeholder={field.placeholder}
                                        className="w-full px-3 py-2 rounded-xl bg-black/[0.02] border border-[rgba(22,21,40,0.12)] text-xs text-[#16151f] placeholder:text-[#8a879c] outline-none focus:border-[#f59e0b] focus:bg-white shadow-2xs transition-all font-sans"
                                    />
                                )}
                            </div>
                        );
                    })
                )}
            </div>
        </aside>
    );
};
