import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Play, Search, X, Terminal, Cpu, CheckCircle2 } from 'lucide-react';
import type { DetectedTask } from '../../types/electron';

interface TaskRunnerModalProps {
    open: boolean;
    tasks: DetectedTask[];
    onClose: () => void;
    onRunTask: (task: DetectedTask) => void;
}

export const TaskRunnerModal: React.FC<TaskRunnerModalProps> = ({
    open,
    tasks,
    onClose,
    onRunTask
}) => {
    const [query, setQuery] = useState('');
    const [selectedIndex, setSelectedIndex] = useState(0);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (open) {
            setQuery('');
            setSelectedIndex(0);
            setTimeout(() => inputRef.current?.focus(), 50);
        }
    }, [open]);

    const filtered = useMemo(() => {
        if (!query.trim()) return tasks;
        const q = query.toLowerCase();
        return tasks.filter(t =>
            t.name.toLowerCase().includes(q) ||
            t.command.toLowerCase().includes(q) ||
            (t.description && t.description.toLowerCase().includes(q))
        );
    }, [tasks, query]);

    useEffect(() => {
        setSelectedIndex(0);
    }, [filtered.length]);

    if (!open) return null;

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
        } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            setSelectedIndex(prev => (prev + 1) % Math.max(1, filtered.length));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setSelectedIndex(prev => (prev - 1 + filtered.length) % Math.max(1, filtered.length));
        } else if (e.key === 'Enter') {
            e.preventDefault();
            if (filtered[selectedIndex]) {
                onRunTask(filtered[selectedIndex]);
                onClose();
            }
        }
    };

    const modal = (
        <div
            className="fixed inset-0 z-[99999] flex items-start justify-center pt-24 bg-black/50 backdrop-blur-sm select-none animate-in fade-in duration-150"
            onClick={onClose}
        >
            <div
                className="w-full max-w-lg bg-white/95 dark:bg-[#141320]/95 backdrop-blur-xl border border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.12)] rounded-2xl shadow-2xl overflow-hidden flex flex-col font-mono text-xs"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={handleKeyDown}
            >
                {/* Search Bar Header */}
                <div className="flex items-center px-3.5 py-3 border-b border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] gap-2.5">
                    <Terminal size={15} className="text-[#5838d6] dark:text-[#a78bfa] shrink-0" />
                    <input
                        ref={inputRef}
                        type="text"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Select task to run..."
                        className="flex-1 bg-transparent border-none text-xs text-[#16151f] dark:text-[#f3f2f8] placeholder-[#8a879c] focus:outline-none"
                    />
                    <button
                        onClick={onClose}
                        className="p-1 rounded-md text-[#8a879c] hover:text-[#16151f] dark:hover:text-white"
                    >
                        <X size={13} />
                    </button>
                </div>

                {/* Tasks List */}
                <div className="max-h-72 overflow-y-auto p-1.5 space-y-0.5">
                    {filtered.length === 0 ? (
                        <div className="py-8 text-center text-[#8a879c] text-xs">
                            No runnable tasks found
                        </div>
                    ) : (
                        filtered.map((task, idx) => {
                            const isSelected = idx === selectedIndex;
                            return (
                                <div
                                    key={task.id}
                                    onClick={() => {
                                        onRunTask(task);
                                        onClose();
                                    }}
                                    onMouseEnter={() => setSelectedIndex(idx)}
                                    className={`px-3 py-2 rounded-xl flex items-center justify-between cursor-pointer transition-colors ${
                                        isSelected
                                            ? 'bg-[#7c5cff]/15 text-[#5838d6] dark:text-[#a78bfa] font-medium'
                                            : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.04] text-[#16151f] dark:text-[#f3f2f8]'
                                    }`}
                                >
                                    <div className="flex items-center gap-2 min-w-0">
                                        <Play size={11} className="text-[#0f9d74] shrink-0" fill="currentColor" />
                                        <span className="truncate">{task.name}</span>
                                        <span className="text-[10px] text-[#8a879c] dark:text-[#6c6984] truncate">
                                            {task.command}
                                        </span>
                                    </div>

                                    <span className="text-[9px] uppercase px-1.5 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06] text-[#8a879c] font-semibold shrink-0">
                                        {task.source}
                                    </span>
                                </div>
                            );
                        })
                    )}
                </div>

                {/* Footer hints */}
                <div className="px-3.5 py-2 border-t border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)] flex items-center justify-between text-[10px] text-[#8a879c]">
                    <span>Use ↑ ↓ to navigate, Enter to run, Esc to close</span>
                    <span>{filtered.length} tasks available</span>
                </div>
            </div>
        </div>
    );

    if (typeof document === 'undefined') return modal;
    return createPortal(modal, document.body);
};
