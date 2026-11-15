import React, { useState, useEffect, useRef } from 'react';
import {
    ChevronRight,
    ChevronDown,
    File,
    Folder,
    FolderOpen,
    Plus,
    RefreshCw,
    Trash2,
    FileCode,
    FolderPlus,
    Edit2,
    ExternalLink,
    Copy,
    Check
} from 'lucide-react';

export interface FileNode {
    name: string;
    path: string;
    type: 'file' | 'directory';
    children?: FileNode[];
    isNew?: boolean;
    newTimestamp?: number;
}

interface ContextMenuState {
    x: number;
    y: number;
    targetNode: FileNode | null;
}

interface InlineActionState {
    mode: 'newFile' | 'newFolder' | 'rename';
    parentPath: string;
    targetNode?: FileNode;
    initialValue?: string;
}

interface FileExplorerProps {
    rootPath: string | null;
    rootName: string;
    files: FileNode[];
    activeFilePath: string | null;
    onSelectFile: (path: string) => void;
    onCreateFile: () => void;
    onCreateFolder?: () => void;
    onRefresh: () => void;
    onDeletePath?: (path: string) => Promise<void> | void;
    onRenamePath?: (oldPath: string, newPath: string) => Promise<void> | void;
    onCreateFileInDir?: (dirPath: string, name: string) => Promise<void> | void;
    onCreateFolderInDir?: (dirPath: string, name: string) => Promise<void> | void;
    onRevealPath?: (path: string) => void;
}

export const FileExplorer: React.FC<FileExplorerProps> = ({
    rootPath,
    rootName,
    files,
    activeFilePath,
    onSelectFile,
    onCreateFile,
    onCreateFolder,
    onRefresh,
    onDeletePath,
    onRenamePath,
    onCreateFileInDir,
    onCreateFolderInDir,
    onRevealPath
}) => {
    const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
    const [selectedIndex, setSelectedIndex] = useState<number>(0);
    const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
    const [inlineAction, setInlineAction] = useState<InlineActionState | null>(null);
    const [inlineInputValue, setInlineInputValue] = useState('');
    const [copiedPathNotice, setCopiedPathNotice] = useState<string | null>(null);

    const listRef = useRef<HTMLDivElement>(null);
    const inlineInputRef = useRef<HTMLInputElement>(null);
    const contextMenuRef = useRef<HTMLDivElement>(null);

    // Auto-focus inline input
    useEffect(() => {
        if (inlineAction) {
            setInlineInputValue(inlineAction.initialValue || '');
            setTimeout(() => {
                inlineInputRef.current?.focus();
                inlineInputRef.current?.select();
            }, 30);
        }
    }, [inlineAction]);

    // Close context menu on outside click or Esc
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
                setContextMenu(null);
            }
        };
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setContextMenu(null);
                setInlineAction(null);
            }
        };
        window.addEventListener('mousedown', handleClickOutside);
        window.addEventListener('keydown', handleKeyDown);
        return () => {
            window.removeEventListener('mousedown', handleClickOutside);
            window.removeEventListener('keydown', handleKeyDown);
        };
    }, []);

    // Flat list of visible nodes for keyboard navigation
    const flattenNodes = (nodes: FileNode[], depth = 0): Array<{ node: FileNode; depth: number }> => {
        let result: Array<{ node: FileNode; depth: number }> = [];
        for (const n of nodes) {
            result.push({ node: n, depth });
            if (n.type === 'directory' && expandedFolders.has(n.path) && n.children) {
                result = result.concat(flattenNodes(n.children, depth + 1));
            }
        }
        return result;
    };

    const visibleItems = React.useMemo(() => flattenNodes(files), [files, expandedFolders]);

    const toggleFolder = (path: string) => {
        setExpandedFolders((prev) => {
            const next = new Set(prev);
            if (next.has(path)) next.delete(path);
            else next.add(path);
            return next;
        });
    };

    // Badge styling per extension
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
                className="h-[16px] px-1 rounded-[5px] border text-[9px] font-mono font-bold flex items-center justify-center tracking-tighter shrink-0"
            >
                {label.slice(0, 3)}
            </span>
        );
    };

    const handleContextMenu = (e: React.MouseEvent, node: FileNode | null) => {
        e.preventDefault();
        e.stopPropagation();

        const x = Math.min(e.clientX, window.innerWidth - 220);
        const y = Math.min(e.clientY, window.innerHeight - 280);

        setContextMenu({ x, y, targetNode: node });
    };

    const handleCommitInline = async () => {
        if (!inlineAction || !inlineInputValue.trim()) {
            setInlineAction(null);
            return;
        }

        const name = inlineInputValue.trim();
        try {
            if (inlineAction.mode === 'newFile') {
                if (onCreateFileInDir) {
                    await onCreateFileInDir(inlineAction.parentPath, name);
                }
            } else if (inlineAction.mode === 'newFolder') {
                if (onCreateFolderInDir) {
                    await onCreateFolderInDir(inlineAction.parentPath, name);
                }
            } else if (inlineAction.mode === 'rename' && inlineAction.targetNode) {
                if (onRenamePath && name !== inlineAction.targetNode.name) {
                    const sep = inlineAction.targetNode.path.includes('\\') ? '\\' : '/';
                    const parent = inlineAction.targetNode.path.slice(0, inlineAction.targetNode.path.lastIndexOf(sep));
                    const newPath = `${parent}${sep}${name}`;
                    await onRenamePath(inlineAction.targetNode.path, newPath);
                }
            }
        } catch (err: any) {
            alert(`Operation failed: ${err?.message || err}`);
        } finally {
            setInlineAction(null);
            onRefresh();
        }
    };

    const handleCopyPath = (path: string, relativeOnly: boolean) => {
        let textToCopy = path;
        if (relativeOnly && rootPath) {
            const rel = path.startsWith(rootPath) ? path.slice(rootPath.length) : path;
            textToCopy = rel.replace(/^[\\/]/, '');
        }
        navigator.clipboard.writeText(textToCopy);
        setCopiedPathNotice(relativeOnly ? 'Relative path copied' : 'Path copied');
        setTimeout(() => setCopiedPathNotice(null), 2000);
        setContextMenu(null);
    };

    // Keyboard navigation
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (!listRef.current?.contains(document.activeElement)) return;
            if (inlineAction) return;

            if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIndex((prev) => Math.min(visibleItems.length - 1, prev + 1));
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIndex((prev) => Math.max(0, prev - 1));
            } else if (e.key === 'Enter') {
                e.preventDefault();
                const item = visibleItems[selectedIndex];
                if (item) {
                    if (item.node.type === 'directory') toggleFolder(item.node.path);
                    else onSelectFile(item.node.path);
                }
            } else if (e.key === 'F2') {
                e.preventDefault();
                const item = visibleItems[selectedIndex];
                if (item) {
                    setInlineAction({
                        mode: 'rename',
                        parentPath: item.node.path,
                        targetNode: item.node,
                        initialValue: item.node.name
                    });
                }
            } else if (e.key === 'Delete') {
                const item = visibleItems[selectedIndex];
                if (item && onDeletePath) {
                    if (window.confirm(`Move "${item.node.name}" to trash?`)) {
                        onDeletePath(item.node.path);
                    }
                }
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [visibleItems, selectedIndex, onSelectFile, onDeletePath, inlineAction]);

    return (
        <section
            aria-label="Explorer panel"
            onContextMenu={(e) => handleContextMenu(e, null)}
            className="w-full h-full neural-glass-card flex flex-col select-none overflow-hidden animate-panel-rise relative"
            style={{ animationDelay: '50ms' }}
        >
            {/* Header: Title + actions */}
            <div className="h-10 px-3 border-b border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)] flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#6d6b80] dark:text-[#9a97b0] truncate max-w-[130px]">
                    {rootName || 'Explorer'}
                </span>
                <div className="flex items-center gap-1 text-[#6d6b80] dark:text-[#9a97b0]">
                    <button
                        onClick={() => {
                            if (rootPath) {
                                setInlineAction({ mode: 'newFile', parentPath: rootPath });
                            } else {
                                onCreateFile();
                            }
                        }}
                        title="New file"
                        className="p-1 rounded hover:bg-black/[0.05] dark:hover:bg-white/[0.05] hover:text-[#16151f] dark:hover:text-white transition-colors"
                    >
                        <Plus size={13} />
                    </button>
                    <button
                        onClick={() => {
                            if (rootPath) {
                                setInlineAction({ mode: 'newFolder', parentPath: rootPath });
                            } else if (onCreateFolder) {
                                onCreateFolder();
                            }
                        }}
                        title="New folder"
                        className="p-1 rounded hover:bg-black/[0.05] dark:hover:bg-white/[0.05] hover:text-[#16151f] dark:hover:text-white transition-colors"
                    >
                        <FolderPlus size={13} />
                    </button>
                    <button
                        onClick={onRefresh}
                        title="Refresh explorer"
                        className="p-1 rounded hover:bg-black/[0.05] dark:hover:bg-white/[0.05] hover:text-[#16151f] dark:hover:text-white transition-colors"
                    >
                        <RefreshCw size={12} />
                    </button>
                </div>
            </div>

            {/* Tree List */}
            <div
                ref={listRef}
                tabIndex={0}
                className="flex-1 overflow-y-auto overflow-x-hidden p-1.5 focus:outline-none"
            >
                {/* Inline root file/folder creation */}
                {inlineAction && inlineAction.parentPath === rootPath && inlineAction.mode !== 'rename' && (
                    <div className="h-[28px] px-2 rounded-lg bg-[#7c5cff]/10 border border-[#7c5cff]/30 flex items-center gap-1.5 mb-1 animate-in fade-in">
                        {inlineAction.mode === 'newFolder' ? (
                            <Folder size={14} className="text-[#7c5cff] shrink-0" />
                        ) : (
                            <File size={14} className="text-[#7c5cff] shrink-0" />
                        )}
                        <input
                            ref={inlineInputRef}
                            type="text"
                            value={inlineInputValue}
                            onChange={(e) => setInlineInputValue(e.target.value)}
                            onBlur={handleCommitInline}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') handleCommitInline();
                                if (e.key === 'Escape') setInlineAction(null);
                            }}
                            placeholder={inlineAction.mode === 'newFolder' ? 'folder-name' : 'filename.ext'}
                            className="flex-1 bg-transparent text-[11px] font-mono text-[#16151f] dark:text-[#f3f2f8] focus:outline-none"
                        />
                    </div>
                )}

                {visibleItems.length === 0 ? (
                    <div className="p-6 text-center text-xs text-[#8a879c] dark:text-[#6c6984] space-y-2">
                        <Folder size={24} className="mx-auto opacity-30" />
                        <p>No files in workspace</p>
                    </div>
                ) : (
                    visibleItems.map(({ node, depth }, idx) => {
                        const isActive = activeFilePath === node.path;
                        const isSelected = selectedIndex === idx;
                        const isExpanded = expandedFolders.has(node.path);

                        // 6-second fading "new" badge
                        const isNewlyCreated =
                            node.isNew || (node.newTimestamp && Date.now() - node.newTimestamp < 6000);

                        const isRenamingThis =
                            inlineAction &&
                            inlineAction.mode === 'rename' &&
                            inlineAction.targetNode?.path === node.path;

                        return (
                            <div key={node.path}>
                                <div
                                    onClick={() => {
                                        setSelectedIndex(idx);
                                        if (node.type === 'directory') toggleFolder(node.path);
                                        else onSelectFile(node.path);
                                    }}
                                    onContextMenu={(e) => handleContextMenu(e, node)}
                                    style={{ paddingLeft: `${depth * 14 + 8}px` }}
                                    className={`h-[28px] pr-2 rounded-lg flex items-center gap-1.5 text-xs cursor-pointer group transition-colors ${
                                        isActive
                                            ? 'bg-[#7c5cff]/[0.10] text-[#5838d6] dark:text-[#a78bfa] font-medium'
                                            : isSelected
                                            ? 'bg-black/[0.04] dark:bg-white/[0.04] text-[#16151f] dark:text-white'
                                            : 'text-[#6d6b80] dark:text-[#9a97b0] hover:text-[#16151f] dark:hover:text-white hover:bg-black/[0.03] dark:hover:bg-white/[0.03]'
                                    }`}
                                >
                                    {/* Chevron or Spacer */}
                                    {node.type === 'directory' ? (
                                        <span
                                            className={`transform transition-transform text-[#8a879c] ${
                                                isExpanded ? 'rotate-90' : ''
                                            }`}
                                        >
                                            <ChevronRight size={13} />
                                        </span>
                                    ) : (
                                        <span className="w-3" />
                                    )}

                                    {/* Icon or Badge */}
                                    {node.type === 'directory' ? (
                                        isExpanded ? (
                                            <FolderOpen size={14} className="text-[#5838d6] dark:text-[#a78bfa] shrink-0" />
                                        ) : (
                                            <Folder size={14} className="text-[#8a879c] group-hover:text-[#6d6b80] shrink-0" />
                                        )
                                    ) : (
                                        getBadge(node.name)
                                    )}

                                    {/* File/Folder Name or Inline Edit Input */}
                                    {isRenamingThis ? (
                                        <input
                                            ref={inlineInputRef}
                                            type="text"
                                            value={inlineInputValue}
                                            onChange={(e) => setInlineInputValue(e.target.value)}
                                            onBlur={handleCommitInline}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter') handleCommitInline();
                                                if (e.key === 'Escape') setInlineAction(null);
                                            }}
                                            className="flex-1 bg-white dark:bg-[#1a1829] px-1 py-0.5 rounded border border-[#7c5cff] text-[11px] font-mono text-[#16151f] dark:text-[#f3f2f8] focus:outline-none"
                                        />
                                    ) : (
                                        <span className="truncate flex-1 font-mono text-[11px]">
                                            {node.name}
                                        </span>
                                    )}

                                    {/* 6s Fading "new" Badge */}
                                    {isNewlyCreated && !isRenamingThis && (
                                        <span className="px-1 py-0.2 rounded text-[9px] font-semibold bg-[#0f9d74]/15 text-[#0f9d74] animate-pulse">
                                            new
                                        </span>
                                    )}
                                </div>

                                {/* Inline creation inside this folder if expanded */}
                                {inlineAction &&
                                    inlineAction.parentPath === node.path &&
                                    inlineAction.mode !== 'rename' &&
                                    isExpanded && (
                                        <div
                                            style={{ paddingLeft: `${(depth + 1) * 14 + 8}px` }}
                                            className="h-[28px] pr-2 rounded-lg bg-[#7c5cff]/10 border border-[#7c5cff]/30 flex items-center gap-1.5 my-0.5 animate-in fade-in"
                                        >
                                            <span className="w-3" />
                                            {inlineAction.mode === 'newFolder' ? (
                                                <Folder size={14} className="text-[#7c5cff] shrink-0" />
                                            ) : (
                                                <File size={14} className="text-[#7c5cff] shrink-0" />
                                            )}
                                            <input
                                                ref={inlineInputRef}
                                                type="text"
                                                value={inlineInputValue}
                                                onChange={(e) => setInlineInputValue(e.target.value)}
                                                onBlur={handleCommitInline}
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter') handleCommitInline();
                                                    if (e.key === 'Escape') setInlineAction(null);
                                                }}
                                                placeholder={inlineAction.mode === 'newFolder' ? 'folder-name' : 'filename.ext'}
                                                className="flex-1 bg-transparent text-[11px] font-mono text-[#16151f] dark:text-[#f3f2f8] focus:outline-none"
                                            />
                                        </div>
                                    )}
                            </div>
                        );
                    })
                )}
            </div>

            {/* Toast notice for copied path */}
            {copiedPathNotice && (
                <div className="absolute bottom-2 left-1/2 -translate-x-1/2 px-2.5 py-1 rounded-lg bg-black/80 text-white text-[10px] font-medium flex items-center gap-1.5 z-50 animate-in fade-in slide-in-from-bottom-1">
                    <Check size={11} className="text-emerald-400" />
                    <span>{copiedPathNotice}</span>
                </div>
            )}

            {/* Right-Click Context Menu */}
            {contextMenu && (
                <div
                    ref={contextMenuRef}
                    style={{
                        position: 'fixed',
                        left: `${contextMenu.x}px`,
                        top: `${contextMenu.y}px`,
                        zIndex: 1000
                    }}
                    className="w-52 py-1.5 rounded-xl bg-white/95 dark:bg-[#1a1829]/95 backdrop-blur-xl border border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.12)] shadow-2xl text-[12px] text-[#16151f] dark:text-[#f3f2f8] animate-in fade-in zoom-in-95 duration-100"
                >
                    {contextMenu.targetNode ? (
                        <>
                            {contextMenu.targetNode.type === 'directory' ? (
                                <>
                                    <button
                                        onClick={() => {
                                            const p = contextMenu.targetNode!.path;
                                            setExpandedFolders((prev) => new Set(prev).add(p));
                                            setInlineAction({ mode: 'newFile', parentPath: p });
                                            setContextMenu(null);
                                        }}
                                        className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] transition-colors"
                                    >
                                        <Plus size={13} />
                                        <span>New File…</span>
                                    </button>
                                    <button
                                        onClick={() => {
                                            const p = contextMenu.targetNode!.path;
                                            setExpandedFolders((prev) => new Set(prev).add(p));
                                            setInlineAction({ mode: 'newFolder', parentPath: p });
                                            setContextMenu(null);
                                        }}
                                        className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] transition-colors"
                                    >
                                        <FolderPlus size={13} />
                                        <span>New Folder…</span>
                                    </button>
                                    <div className="my-1 border-t border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)]" />
                                </>
                            ) : null}

                            <button
                                onClick={() => {
                                    setInlineAction({
                                        mode: 'rename',
                                        parentPath: contextMenu.targetNode!.path,
                                        targetNode: contextMenu.targetNode!,
                                        initialValue: contextMenu.targetNode!.name
                                    });
                                    setContextMenu(null);
                                }}
                                className="w-full px-3 py-1.5 text-left flex items-center justify-between hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] transition-colors"
                            >
                                <span className="flex items-center gap-2">
                                    <Edit2 size={13} />
                                    <span>Rename…</span>
                                </span>
                                <span className="text-[10px] text-[#8a879c]">F2</span>
                            </button>

                            <button
                                onClick={() => {
                                    const node = contextMenu.targetNode!;
                                    setContextMenu(null);
                                    if (window.confirm(`Move "${node.name}" to trash?`)) {
                                        onDeletePath?.(node.path);
                                    }
                                }}
                                className="w-full px-3 py-1.5 text-left flex items-center justify-between text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                            >
                                <span className="flex items-center gap-2">
                                    <Trash2 size={13} />
                                    <span>Delete</span>
                                </span>
                                <span className="text-[10px] opacity-70">Del</span>
                            </button>

                            <div className="my-1 border-t border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)]" />

                            <button
                                onClick={() => {
                                    if (onRevealPath) {
                                        onRevealPath(contextMenu.targetNode!.path);
                                    } else {
                                        window.electronAPI.fs.reveal(contextMenu.targetNode!.path);
                                    }
                                    setContextMenu(null);
                                }}
                                className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-black/[0.04] dark:hover:bg-white/[0.04] transition-colors"
                            >
                                <ExternalLink size={13} />
                                <span>Reveal in File Manager</span>
                            </button>

                            <button
                                onClick={() => handleCopyPath(contextMenu.targetNode!.path, false)}
                                className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-black/[0.04] dark:hover:bg-white/[0.04] transition-colors"
                            >
                                <Copy size={13} />
                                <span>Copy Path</span>
                            </button>

                            <button
                                onClick={() => handleCopyPath(contextMenu.targetNode!.path, true)}
                                className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-black/[0.04] dark:hover:bg-white/[0.04] transition-colors"
                            >
                                <Copy size={13} />
                                <span>Copy Relative Path</span>
                            </button>
                        </>
                    ) : (
                        <>
                            <button
                                onClick={() => {
                                    if (rootPath) {
                                        setInlineAction({ mode: 'newFile', parentPath: rootPath });
                                    }
                                    setContextMenu(null);
                                }}
                                className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] transition-colors"
                            >
                                <Plus size={13} />
                                <span>New File…</span>
                            </button>
                            <button
                                onClick={() => {
                                    if (rootPath) {
                                        setInlineAction({ mode: 'newFolder', parentPath: rootPath });
                                    }
                                    setContextMenu(null);
                                }}
                                className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] transition-colors"
                            >
                                <FolderPlus size={13} />
                                <span>New Folder…</span>
                            </button>
                            <div className="my-1 border-t border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)]" />
                            <button
                                onClick={() => {
                                    onRefresh();
                                    setContextMenu(null);
                                }}
                                className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-black/[0.04] dark:hover:bg-white/[0.04] transition-colors"
                            >
                                <RefreshCw size={13} />
                                <span>Refresh</span>
                            </button>
                        </>
                    )}
                </div>
            )}
        </section>
    );
};
