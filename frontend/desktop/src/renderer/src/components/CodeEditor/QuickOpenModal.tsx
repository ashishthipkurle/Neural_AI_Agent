import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
    Search,
    FileText,
    Command,
    ArrowRight,
    CornerDownLeft,
    Folder,
    Moon,
    Sun,
    Terminal,
    Sparkles,
    Settings,
    Save,
    RotateCcw
} from 'lucide-react';

export interface QuickFileItem {
    name: string;
    relativePath: string;
    absolutePath: string;
}

export interface PaletteCommand {
    id: string;
    title: string;
    category?: string;
    shortcut?: string;
    icon?: React.ReactNode;
    action: () => void;
}

interface QuickOpenModalProps {
    isOpen: boolean;
    mode: 'files' | 'commands';
    files: QuickFileItem[];
    commands: PaletteCommand[];
    onClose: () => void;
    onSelectFile: (filePath: string) => void;
}

// Fuzzy matching score
export function fuzzyMatch(pattern: string, str: string): { matches: boolean; score: number; indices: number[] } {
    pattern = pattern.toLowerCase();
    const target = str.toLowerCase();

    if (!pattern) return { matches: true, score: 0, indices: [] };

    let pIdx = 0;
    let score = 0;
    const indices: number[] = [];

    // Exact match bonus
    if (target === pattern) {
        return { matches: true, score: 1000, indices: Array.from({ length: target.length }, (_, i) => i) };
    }

    // Basename contains bonus
    const lastSlash = target.lastIndexOf('/');
    const lastBackslash = target.lastIndexOf('\\');
    const baseIdx = Math.max(lastSlash, lastBackslash) + 1;
    const basename = target.slice(baseIdx);

    if (basename.startsWith(pattern)) {
        score += 200;
    } else if (basename.includes(pattern)) {
        score += 100;
    }

    for (let tIdx = 0; tIdx < target.length && pIdx < pattern.length; tIdx++) {
        if (target[tIdx] === pattern[pIdx]) {
            indices.push(tIdx);
            score += 10;
            // Consecutive match bonus
            if (indices.length > 1 && indices[indices.length - 2] === tIdx - 1) {
                score += 15;
            }
            // Word boundary match bonus
            if (tIdx === 0 || target[tIdx - 1] === '/' || target[tIdx - 1] === '\\' || target[tIdx - 1] === '_' || target[tIdx - 1] === '-' || target[tIdx - 1] === '.') {
                score += 30;
            }
            pIdx++;
        }
    }

    const matches = pIdx === pattern.length;
    return { matches, score: matches ? score : 0, indices: matches ? indices : [] };
}

export const QuickOpenModal: React.FC<QuickOpenModalProps> = ({
    isOpen,
    mode: initialMode,
    files,
    commands,
    onClose,
    onSelectFile
}) => {
    const [inputQuery, setInputQuery] = useState('');
    const [selectedIndex, setSelectedIndex] = useState(0);
    const inputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);

    // Auto-switch to command mode if query starts with '>'
    const isCommandMode = inputQuery.startsWith('>') || initialMode === 'commands';
    const filterQuery = inputQuery.startsWith('>') ? inputQuery.slice(1).trim() : inputQuery.trim();

    useEffect(() => {
        if (isOpen) {
            setInputQuery(initialMode === 'commands' ? '>' : '');
            setSelectedIndex(0);
            setTimeout(() => {
                inputRef.current?.focus();
                inputRef.current?.select();
            }, 30);
        }
    }, [isOpen, initialMode]);

    // Filter and score items
    const filteredFiles = useMemo(() => {
        if (isCommandMode) return [];
        if (!filterQuery) return files.slice(0, 50);

        return files
            .map((f) => {
                const match = fuzzyMatch(filterQuery, f.relativePath);
                return { file: f, ...match };
            })
            .filter((item) => item.matches)
            .sort((a, b) => b.score - a.score)
            .slice(0, 50)
            .map((item) => item.file);
    }, [files, filterQuery, isCommandMode]);

    const filteredCommands = useMemo(() => {
        if (!isCommandMode) return [];
        if (!filterQuery) return commands;

        return commands
            .map((cmd) => {
                const text = `${cmd.category || ''} ${cmd.title}`;
                const match = fuzzyMatch(filterQuery, text);
                return { cmd, ...match };
            })
            .filter((item) => item.matches)
            .sort((a, b) => b.score - a.score)
            .map((item) => item.cmd);
    }, [commands, filterQuery, isCommandMode]);

    const currentItemsCount = isCommandMode ? filteredCommands.length : filteredFiles.length;

    // Reset index on filter change
    useEffect(() => {
        setSelectedIndex(0);
    }, [filterQuery, isCommandMode]);

    // Keyboard handlers
    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setSelectedIndex((prev) => (currentItemsCount > 0 ? (prev + 1) % currentItemsCount : 0));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setSelectedIndex((prev) => (currentItemsCount > 0 ? (prev - 1 + currentItemsCount) % currentItemsCount : 0));
        } else if (e.key === 'Enter') {
            e.preventDefault();
            if (isCommandMode) {
                const cmd = filteredCommands[selectedIndex];
                if (cmd) {
                    cmd.action();
                    onClose();
                }
            } else {
                const file = filteredFiles[selectedIndex];
                if (file) {
                    onSelectFile(file.absolutePath);
                    onClose();
                }
            }
        } else if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
        }
    };

    // Scroll selected into view
    useEffect(() => {
        const activeElem = listRef.current?.querySelector(`[data-index="${selectedIndex}"]`);
        activeElem?.scrollIntoView({ block: 'nearest' });
    }, [selectedIndex]);

    if (!isOpen) return null;

    const getBadge = (fileName: string) => {
        const ext = fileName.split('.').pop()?.toLowerCase() || '';
        let color = '#8a879c';
        let label = ext.toUpperCase();

        if (ext === 'js') { color = '#d4a017'; label = 'JS'; }
        else if (ext === 'jsx') { color = '#0ea5e9'; label = 'JSX'; }
        else if (ext === 'ts') { color = '#3178c6'; label = 'TS'; }
        else if (ext === 'tsx') { color = '#0ea5e9'; label = 'TSX'; }
        else if (ext === 'json') { color = '#d97706'; label = 'JSON'; }
        else if (ext === 'css' || ext === 'scss') { color = '#7c4dff'; label = 'CSS'; }
        else if (ext === 'md') { color = '#6d6b80'; label = 'MD'; }
        else if (ext === 'html') { color = '#e5484d'; label = 'HTML'; }
        else if (ext === 'py') { color = '#0f9d74'; label = 'PY'; }

        return (
            <span
                style={{ color, borderColor: `${color}40`, backgroundColor: `${color}18` }}
                className="h-[15px] px-1 rounded-[4px] border text-[8.5px] font-mono font-bold flex items-center justify-center shrink-0"
            >
                {label.slice(0, 3)}
            </span>
        );
    };

    const modal = (
        <div
            onClick={onClose}
            className="fixed inset-0 z-[99999] bg-black/50 backdrop-blur-sm flex items-start justify-center pt-[10vh] animate-in fade-in duration-150"
        >
            <div
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-[620px] rounded-2xl bg-white/95 dark:bg-[#1a1829]/95 backdrop-blur-2xl border border-[rgba(22,21,40,0.14)] dark:border-[rgba(255,255,255,0.14)] shadow-2xl overflow-hidden flex flex-col max-h-[460px] animate-in zoom-in-95 duration-150"
            >
                {/* Search Bar */}
                <div className="h-12 px-4 border-b border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] flex items-center gap-3 bg-white/60 dark:bg-black/20">
                    {isCommandMode ? (
                        <Command size={18} className="text-[#7c5cff] shrink-0" />
                    ) : (
                        <Search size={18} className="text-[#8a879c] shrink-0" />
                    )}
                    <input
                        ref={inputRef}
                        type="text"
                        value={inputQuery}
                        onChange={(e) => setInputQuery(e.target.value)}
                        onKeyDown={handleKeyDown}
                        placeholder={
                            isCommandMode
                                ? 'Type a command…'
                                : 'Search files by name (type > for commands)…'
                        }
                        className="flex-1 bg-transparent text-sm font-mono text-[#16151f] dark:text-[#f3f2f8] placeholder-[#8a879c] focus:outline-none"
                    />
                    <span className="text-[10px] font-mono text-[#8a879c] px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.05]">
                        ESC
                    </span>
                </div>

                {/* Results List */}
                <div
                    ref={listRef}
                    className="flex-1 overflow-y-auto p-1.5 space-y-0.5 focus:outline-none"
                >
                    {isCommandMode ? (
                        filteredCommands.length === 0 ? (
                            <div className="p-8 text-center text-xs text-[#8a879c]">
                                No commands matching "{filterQuery}"
                            </div>
                        ) : (
                            filteredCommands.map((cmd, idx) => {
                                const isSelected = selectedIndex === idx;
                                return (
                                    <div
                                        key={cmd.id}
                                        data-index={idx}
                                        onClick={() => {
                                            cmd.action();
                                            onClose();
                                        }}
                                        className={`h-9 px-3 rounded-xl flex items-center justify-between text-xs cursor-pointer transition-colors ${
                                            isSelected
                                                ? 'bg-[#7c5cff]/15 text-[#5838d6] dark:text-[#a78bfa] font-medium'
                                                : 'text-[#16151f] dark:text-[#f3f2f8] hover:bg-black/[0.04] dark:hover:bg-white/[0.04]'
                                        }`}
                                    >
                                        <div className="flex items-center gap-2.5 truncate">
                                            {cmd.icon ? (
                                                <span className="opacity-70">{cmd.icon}</span>
                                            ) : (
                                                <Command size={14} className="opacity-60" />
                                            )}
                                            {cmd.category && (
                                                <span className="text-[11px] text-[#8a879c] font-normal">
                                                    {cmd.category}:
                                                </span>
                                            )}
                                            <span className="truncate">{cmd.title}</span>
                                        </div>
                                        {cmd.shortcut && (
                                            <span className="text-[10px] font-mono text-[#8a879c] px-1.5 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.04] shrink-0">
                                                {cmd.shortcut}
                                            </span>
                                        )}
                                    </div>
                                );
                            })
                        )
                    ) : filteredFiles.length === 0 ? (
                        <div className="p-8 text-center text-xs text-[#8a879c]">
                            {files.length === 0 ? 'No files in workspace' : `No files matching "${filterQuery}"`}
                        </div>
                    ) : (
                        filteredFiles.map((f, idx) => {
                            const isSelected = selectedIndex === idx;
                            return (
                                <div
                                    key={f.absolutePath}
                                    data-index={idx}
                                    onClick={() => {
                                        onSelectFile(f.absolutePath);
                                        onClose();
                                    }}
                                    className={`h-9 px-3 rounded-xl flex items-center justify-between text-xs cursor-pointer transition-colors ${
                                        isSelected
                                            ? 'bg-[#7c5cff]/15 text-[#5838d6] dark:text-[#a78bfa] font-medium'
                                            : 'text-[#16151f] dark:text-[#f3f2f8] hover:bg-black/[0.04] dark:hover:bg-white/[0.04]'
                                    }`}
                                >
                                    <div className="flex items-center gap-2 truncate">
                                        {getBadge(f.name)}
                                        <span className="font-mono text-xs truncate font-medium">
                                            {f.name}
                                        </span>
                                        <span className="font-mono text-[11px] text-[#8a879c] truncate">
                                            {f.relativePath}
                                        </span>
                                    </div>
                                    <CornerDownLeft size={12} className="opacity-40 shrink-0" />
                                </div>
                            );
                        })
                    )}
                </div>

                {/* Footer hints */}
                <div className="h-8 px-4 border-t border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)] flex items-center justify-between text-[11px] text-[#8a879c] bg-white/40 dark:bg-black/10">
                    <span className="flex items-center gap-2">
                        <span>Navigate: <kbd className="font-mono text-[10px]">↑↓</kbd></span>
                        <span>Open: <kbd className="font-mono text-[10px]">↵</kbd></span>
                    </span>
                    <span>
                        {!isCommandMode ? (
                            <span>Type <kbd className="font-mono text-[10px] text-[#7c5cff] font-bold">&gt;</kbd> for commands</span>
                        ) : (
                            <span>Backspace to search files</span>
                        )}
                    </span>
                </div>
            </div>
        </div>
    );

    if (typeof document === 'undefined') return modal;
    return createPortal(modal, document.body);
};
