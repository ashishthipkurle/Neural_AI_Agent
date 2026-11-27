import React, { useState } from 'react';
import {
    FolderOpen,
    Trash2,
    X,
    Clock,
    ArrowRight,
    AlertCircle
} from 'lucide-react';
import { SavedWorkflow } from './types';

interface SavedWorkflowsDrawerProps {
    workflows: SavedWorkflow[];
    activeWorkflowId: string | null;
    onLoadWorkflow: (wf: SavedWorkflow, inNewPage?: boolean) => void;
    onDeleteWorkflow: (id: string) => void;
    onClose: () => void;
}

export const SavedWorkflowsDrawer: React.FC<SavedWorkflowsDrawerProps> = ({
    workflows,
    activeWorkflowId,
    onLoadWorkflow,
    onDeleteWorkflow,
    onClose
}) => {
    const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

    return (
        <aside
            className="absolute top-0 left-0 bottom-0 w-80 bg-white/95 border-r border-[rgba(22,21,40,0.10)] shadow-2xl z-40 flex flex-col backdrop-blur-xl animate-in slide-in-from-left duration-200"
            aria-label="Saved Workflows Panel"
        >
            {/* Header */}
            <div className="p-4 border-b border-[rgba(22,21,40,0.08)] flex items-center justify-between bg-black/[0.01]">
                <div className="flex items-center gap-2">
                    <FolderOpen size={16} className="text-[#d97706]" />
                    <h2 className="text-xs font-semibold text-[#16151f]">Saved Workflows</h2>
                </div>
                <button
                    type="button"
                    onClick={onClose}
                    className="p-1.5 rounded-lg hover:bg-black/[0.05] text-[#8a879c] hover:text-[#16151f] transition-colors"
                    title="Close saved workflows"
                    aria-label="Close"
                >
                    <X size={14} />
                </button>
            </div>

            {/* List */}
            <div className="flex-1 overflow-y-auto p-3 space-y-2">
                {workflows.length === 0 ? (
                    <div className="py-12 text-center text-xs text-[#8a879c] italic">
                        No saved workflows yet.<br />Click Save in the title bar to store one.
                    </div>
                ) : (
                    workflows.map(wf => {
                        const isActive = activeWorkflowId === wf.id;
                        const isDeleting = pendingDeleteId === wf.id;

                        return (
                            <div
                                key={wf.id}
                                className={`group p-3 rounded-2xl border transition-all cursor-pointer ${
                                    isActive
                                        ? 'bg-amber-500/10 border-[#f59e0b] shadow-xs'
                                        : 'bg-white border-[rgba(22,21,40,0.08)] hover:border-[#f59e0b]/50 hover:shadow-xs'
                                }`}
                                onClick={() => onLoadWorkflow(wf)}
                                role="button"
                                tabIndex={0}
                                aria-label={`Load workflow: ${wf.name}`}
                            >
                                <div className="flex items-center justify-between mb-1.5">
                                    <span className="text-xs font-semibold text-[#16151f] truncate pr-2">
                                        {wf.name}
                                    </span>

                                    {isDeleting ? (
                                        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    onDeleteWorkflow(wf.id);
                                                    setPendingDeleteId(null);
                                                }}
                                                className="px-1.5 py-0.5 rounded text-[10px] bg-[#e5484d] text-white font-medium hover:bg-[#dc2626]"
                                            >
                                                Confirm
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setPendingDeleteId(null)}
                                                className="px-1 py-0.5 rounded text-[10px] text-[#6d6b80] hover:bg-black/[0.05]"
                                            >
                                                Cancel
                                            </button>
                                        </div>
                                    ) : (
                                        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                            <button
                                                type="button"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    onLoadWorkflow(wf, true);
                                                }}
                                                className="px-1.5 py-0.5 rounded text-[10px] bg-amber-500/10 hover:bg-amber-500/20 text-[#d97706] font-medium transition-colors"
                                                title="Open this workflow in a new page"
                                            >
                                                + New Page
                                            </button>
                                            <button
                                                type="button"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    setPendingDeleteId(wf.id);
                                                }}
                                                className="p-1 rounded-md hover:bg-red-50 text-[#8a879c] hover:text-[#e5484d] transition-colors"
                                                title="Delete workflow"
                                                aria-label="Delete workflow"
                                            >
                                                <Trash2 size={12} />
                                            </button>
                                        </div>
                                    )}
                                </div>

                                <div className="flex items-center gap-2 text-[10px] text-[#8a879c] font-mono">
                                    <span>{wf.nodes?.length || 0} nodes</span>
                                    <span>·</span>
                                    <span>{wf.edges?.length || 0} edges</span>
                                    {wf.schedule?.is_active && (
                                        <>
                                            <span>·</span>
                                            <span className="text-[#d97706] flex items-center gap-0.5">
                                                <Clock size={9} />
                                                <span>Active</span>
                                            </span>
                                        </>
                                    )}
                                </div>
                            </div>
                        );
                    })
                )}
            </div>
        </aside>
    );
};
