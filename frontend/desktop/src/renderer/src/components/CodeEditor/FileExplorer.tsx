import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { safeCopyToClipboard } from '../../lib/clipboard';
import { startPointerWorkspaceDrag, shouldSuppressExplorerClick } from './workspaceDrag';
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
    Check,
    Scissors,
    Clipboard,
    CopyPlus,
    X,
    Layers
} from 'lucide-react';

export interface FileNode {
    name: string;
    path: string;
    type: 'file' | 'directory';
    children?: FileNode[];
    isWorkspaceRoot?: boolean;
    isNew?: boolean;
    pendingStatus?: 'A' | 'M' | 'U';
    errorCount?: number;
    warningCount?: number;
    newTimestamp?: number;
    isIgnored?: boolean;
    isHidden?: boolean;
    isLoaded?: boolean;
    error?: string;
    isSynthetic?: boolean;
    syntheticType?: 'loading' | 'empty' | 'error';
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
    workspaceRoots?: string[];
    files: FileNode[];
    activeFilePath: string | null;
    onSelectFile: (path: string) => void;
    onToggleExpand?: (path: string) => Promise<void> | void;
    onCreateFile: () => void;
    onCreateFolder?: () => void;
    onRefresh: () => void;
    onDeletePath?: (path: string) => Promise<void> | void;
    onRenamePath?: (oldPath: string, newPath: string) => Promise<void> | void;
    onCreateFileInDir?: (dirPath: string, name: string) => Promise<void> | void;
    onCreateFolderInDir?: (dirPath: string, name: string) => Promise<void> | void;
    onRevealPath?: (path: string) => void;
    onAddWorkspaceFolder?: () => void;
    onRemoveWorkspaceFolder?: (rootPath: string) => void;
}

export const FileExplorer: React.FC<FileExplorerProps> = ({
    rootPath,
    rootName,
    workspaceRoots,
    files,
    activeFilePath,
    onSelectFile,
    onToggleExpand,
    onCreateFile,
    onCreateFolder,
    onRefresh,
    onDeletePath,
    onRenamePath,
    onCreateFileInDir,
    onCreateFolderInDir,
    onRevealPath,
    onAddWorkspaceFolder,
    onRemoveWorkspaceFolder
}) => {
    const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());

    // Auto-expand top-level multi-root workspace root folders
    useEffect(() => {
        const rootNodes = files.filter((f) => f.isWorkspaceRoot && f.type === 'directory').map((f) => f.path);
        if (rootNodes.length === 0) return;
        setExpandedFolders((prev) => {
            let changed = false;
            const next = new Set(prev);
            for (const rp of rootNodes) {
                if (!next.has(rp)) {
                    next.add(rp);
                    changed = true;
                }
            }
            return changed ? next : prev;
        });
    }, [files]);
    const [loadingFolders, setLoadingFolders] = useState<Set<string>>(new Set());
    const [selectedIndex, setSelectedIndex] = useState<number>(-1);
    const [isTreeFocused, setIsTreeFocused] = useState<boolean>(false);
    const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
    const [inlineAction, setInlineAction] = useState<InlineActionState | null>(null);
    const [inlineInputValue, setInlineInputValue] = useState('');
    const [copiedPathNotice, setCopiedPathNotice] = useState<string | null>(null);
    const [clipboard, setClipboard] = useState<{ mode: 'copy' | 'cut'; node: FileNode } | null>(null);

    const listRef = useRef<HTMLDivElement>(null);
    const inlineInputRef = useRef<HTMLInputElement>(null);
    const contextMenuRef = useRef<HTMLDivElement>(null);

    const getParentDir = (filePath: string): string => {
        const sep = filePath.includes('\\') ? '\\' : '/';
        const idx = filePath.lastIndexOf(sep);
        return idx > 0 ? filePath.slice(0, idx) : (rootPath || '');
    };

    const handleCut = (node: FileNode) => {
        setClipboard({ mode: 'cut', node });
        setContextMenu(null);
    };

    const handleCopy = (node: FileNode) => {
        setClipboard({ mode: 'copy', node });
        setContextMenu(null);
    };

    const handlePaste = async (targetNode: FileNode | null) => {
        if (!clipboard) return;
        const sourceNode = clipboard.node;
        let destDir = rootPath || '';
        if (targetNode) {
            if (targetNode.type === 'directory') {
                destDir = targetNode.path;
            } else {
                destDir = getParentDir(targetNode.path);
            }
        }
        if (!destDir) return;

        const sep = destDir.includes('\\') ? '\\' : '/';
        let targetFileName = sourceNode.name;
        let destPath = `${destDir}${sep}${targetFileName}`;

        try {
            if (clipboard.mode === 'cut') {
                if (destPath !== sourceNode.path && window.electronAPI?.fs?.rename) {
                    await window.electronAPI.fs.rename(sourceNode.path, destPath);
                }
                setClipboard(null);
            } else {
                if (destPath === sourceNode.path) {
                    const dotIdx = targetFileName.lastIndexOf('.');
                    if (dotIdx > 0) {
                        targetFileName = `${targetFileName.slice(0, dotIdx)} copy${targetFileName.slice(dotIdx)}`;
                    } else {
                        targetFileName = `${targetFileName} copy`;
                    }
                    destPath = `${destDir}${sep}${targetFileName}`;
                }

                if (window.electronAPI?.fs?.copyPath) {
                    await window.electronAPI.fs.copyPath(sourceNode.path, destPath);
                } else if (window.electronAPI?.fs?.readFile && window.electronAPI?.fs?.createFile) {
                    const content = await window.electronAPI.fs.readFile(sourceNode.path);
                    await window.electronAPI.fs.createFile(destPath, content);
                }
            }
            onRefresh();
        } catch (err: any) {
            console.error('Failed to paste item:', err);
            alert(`Paste failed: ${err?.message || err}`);
        } finally {
            setContextMenu(null);
        }
    };

    const handleDuplicate = async (node: FileNode) => {
        setContextMenu(null);
        const sep = node.path.includes('\\') ? '\\' : '/';
        const parentDir = getParentDir(node.path);
        const dotIdx = node.name.lastIndexOf('.');
        let newName = '';
        if (dotIdx > 0) {
            newName = `${node.name.slice(0, dotIdx)} copy${node.name.slice(dotIdx)}`;
        } else {
            newName = `${node.name} copy`;
        }
        const newPath = `${parentDir}${sep}${newName}`;

        try {
            if (window.electronAPI?.fs?.copyPath) {
                await window.electronAPI.fs.copyPath(node.path, newPath);
            } else if (window.electronAPI?.fs?.readFile && window.electronAPI?.fs?.createFile) {
                const content = await window.electronAPI.fs.readFile(node.path);
                await window.electronAPI.fs.createFile(newPath, content);
            }
            onRefresh();
        } catch (err: any) {
            console.error('Failed to duplicate item:', err);
            alert(`Duplicate failed: ${err?.message || err}`);
        }
    };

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
            if (n.type === 'directory' && expandedFolders.has(n.path)) {
                if (loadingFolders.has(n.path)) {
                    result.push({
                        node: {
                            name: 'Loading...',
                            path: `${n.path}__loading`,
                            type: 'file',
                            isSynthetic: true,
                            syntheticType: 'loading'
                        },
                        depth: depth + 1
                    });
                } else if (n.error) {
                    result.push({
                        node: {
                            name: `Can't read this folder: ${n.error}`,
                            path: `${n.path}__error`,
                            type: 'file',
                            isSynthetic: true,
                            syntheticType: 'error'
                        },
                        depth: depth + 1
                    });
                } else if (n.isLoaded && (!n.children || n.children.length === 0)) {
                    result.push({
                        node: {
                            name: '(empty)',
                            path: `${n.path}__empty`,
                            type: 'file',
                            isSynthetic: true,
                            syntheticType: 'empty'
                        },
                        depth: depth + 1
                    });
                } else if (n.children && n.children.length > 0) {
                    result = result.concat(flattenNodes(n.children, depth + 1));
                }
            }
        }
        return result;
    };

    const visibleItems = React.useMemo(() => flattenNodes(files), [files, expandedFolders, loadingFolders]);

    const toggleFolder = async (folderPath: string, node?: FileNode) => {
        const isCurrentlyExpanded = expandedFolders.has(folderPath);
        if (isCurrentlyExpanded) {
            setExpandedFolders((prev) => {
                const next = new Set(prev);
                next.delete(folderPath);
                return next;
            });
            return;
        }

        setExpandedFolders((prev) => new Set(prev).add(folderPath));

        if (onToggleExpand && (!node?.children || node.children.length === 0 || !node.isLoaded)) {
            setLoadingFolders((prev) => new Set(prev).add(folderPath));
            try {
                await onToggleExpand(folderPath);
            } catch (err) {
                console.error(`Failed to expand folder: ${folderPath}`, err);
            } finally {
                setLoadingFolders((prev) => {
                    const next = new Set(prev);
                    next.delete(folderPath);
                    return next;
                });
            }
        }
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
        void safeCopyToClipboard(textToCopy);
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
            } else if (e.key === 'c' && (e.ctrlKey || e.metaKey)) {
                const item = visibleItems[selectedIndex];
                if (item && !item.node.isSynthetic) {
                    e.preventDefault();
                    handleCopy(item.node);
                }
            } else if (e.key === 'x' && (e.ctrlKey || e.metaKey)) {
                const item = visibleItems[selectedIndex];
                if (item && !item.node.isSynthetic) {
                    e.preventDefault();
                    handleCut(item.node);
                }
            } else if (e.key === 'v' && (e.ctrlKey || e.metaKey)) {
                const item = visibleItems[selectedIndex];
                e.preventDefault();
                handlePaste(item?.node || null);
            } else if (e.key === 'Enter') {
                e.preventDefault();
                const item = visibleItems[selectedIndex];
                if (item && !item.node.isSynthetic) {
                    if (item.node.type === 'directory') toggleFolder(item.node.path, item.node);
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
                    const isVirtual = !rootPath || item.node.path.startsWith('unsaved/') || item.node.path.startsWith('scratch:') || item.node.path.startsWith('untitled');
                    const prompt = isVirtual ? `Delete "${item.node.name}"?` : `Move "${item.node.name}" to trash?`;
                    if (window.confirm(prompt)) {
                        Promise.resolve(onDeletePath(item.node.path)).catch((err) => console.warn('Delete failed:', err));
                    }
                }
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [visibleItems, selectedIndex, onSelectFile, onDeletePath, inlineAction]);

    // Fixed-row-height viewport virtualization for 100k-file monorepo scalability
    const ROW_HEIGHT_PX = 24;
    const VIRTUAL_OVERSCAN = 14;
    const [scrollTop, setScrollTop] = useState(0);
    const [viewportHeight, setViewportHeight] = useState(640);

    useEffect(() => {
        const el = listRef.current;
        if (!el || typeof ResizeObserver === 'undefined') return;
        const measure = () => {
            const h = el.clientHeight;
            if (h > 0) setViewportHeight(h);
        };
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    const shouldVirtualize = visibleItems.length > 100 && !inlineAction;
    const virtualStartIdx = shouldVirtualize
        ? Math.max(0, Math.floor(scrollTop / ROW_HEIGHT_PX) - VIRTUAL_OVERSCAN)
        : 0;
    const virtualEndIdx = shouldVirtualize
        ? Math.min(visibleItems.length, Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT_PX) + VIRTUAL_OVERSCAN)
        : visibleItems.length;
    const renderedItems = visibleItems.slice(virtualStartIdx, virtualEndIdx);
    const topSpacerPx = virtualStartIdx * ROW_HEIGHT_PX;
    const bottomSpacerPx = Math.max(0, (visibleItems.length - virtualEndIdx) * ROW_HEIGHT_PX);

    return (
        <section
            aria-label="Explorer panel"
            onContextMenu={(e) => handleContextMenu(e, null)}
            className="w-full h-full bg-[#fafbfe] dark:bg-[#141320] flex flex-col select-none overflow-hidden relative"
        >
            {/* Header: Title + actions */}
            <div className="h-10 px-3 border-b border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)] flex items-center justify-between">
                <div className="flex items-center gap-1.5 min-w-0 max-w-[130px]">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[#6d6b80] dark:text-[#9a97b0] truncate">
                        {workspaceRoots && workspaceRoots.length > 1 ? `Workspace (${workspaceRoots.length})` : (rootName || 'Explorer')}
                    </span>
                </div>
                <div className="flex items-center gap-1 text-[#6d6b80] dark:text-[#9a97b0]">
                    {onAddWorkspaceFolder && (
                        <button
                            onClick={onAddWorkspaceFolder}
                            title="Add Folder to Workspace…"
                            className="explorer-action-btn p-1 rounded hover:bg-black/[0.05] dark:hover:bg-white/[0.05] hover:text-[#5838d6] dark:hover:text-[#a78bfa] transition-colors"
                        >
                            <Layers size={12} />
                        </button>
                    )}
                    <button
                        onClick={onCreateFile}
                        title="New file"
                        className="explorer-action-btn p-1 rounded hover:bg-black/[0.05] dark:hover:bg-white/[0.05] hover:text-[#16151f] dark:hover:text-white transition-colors"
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
                        className="explorer-action-btn p-1 rounded hover:bg-black/[0.05] dark:hover:bg-white/[0.05] hover:text-[#16151f] dark:hover:text-white transition-colors"
                    >
                        <FolderPlus size={13} />
                    </button>
                    <button
                        onClick={onRefresh}
                        title="Refresh explorer"
                        className="explorer-action-btn p-1 rounded hover:bg-black/[0.05] dark:hover:bg-white/[0.05] hover:text-[#16151f] dark:hover:text-white transition-colors"
                    >
                        <RefreshCw size={12} />
                    </button>
                </div>
            </div>

            {/* Tree List */}
            <div
                ref={listRef}
                tabIndex={0}
                onFocus={() => setIsTreeFocused(true)}
                onBlur={() => setIsTreeFocused(false)}
                onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
                className="flex-1 overflow-y-auto overflow-x-hidden px-0 py-1 focus:outline-none"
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
                    <>
                        {topSpacerPx > 0 && <div style={{ height: `${topSpacerPx}px` }} aria-hidden="true" />}
                        {renderedItems.map(({ node, depth }, localIdx) => {
                            const idx = virtualStartIdx + localIdx;
                        const isActive = !!(
                            activeFilePath &&
                            node.path &&
                            activeFilePath.replace(/\\/g, '/').toLowerCase() === node.path.replace(/\\/g, '/').toLowerCase()
                        );
                        const isSelected = selectedIndex === idx;
                        const isExpanded = expandedFolders.has(node.path);

                        // 6-second fading "new" badge
                        const isNewlyCreated =
                            node.isNew || (node.newTimestamp && Date.now() - node.newTimestamp < 6000);

                        const isRenamingThis =
                            inlineAction &&
                            inlineAction.mode === 'rename' &&
                            inlineAction.targetNode?.path === node.path;

                        if (node.isSynthetic) {
                            if (node.syntheticType === 'loading') {
                                return (
                                    <div
                                        key={node.path}
                                        style={{ paddingLeft: `${depth * 14 + 18}px` }}
                                        className="h-[26px] flex items-center gap-2 text-[11px] text-[#8a879c] dark:text-[#6d6b80] italic font-mono select-none"
                                    >
                                        <RefreshCw size={11} className="animate-spin text-[#7c5cff]" />
                                        <span>Loading...</span>
                                    </div>
                                );
                            }
                            if (node.syntheticType === 'error') {
                                return (
                                    <div
                                        key={node.path}
                                        style={{ paddingLeft: `${depth * 14 + 18}px` }}
                                        className="h-[26px] flex items-center gap-1.5 text-[11px] text-[#e5484d] font-mono select-none truncate"
                                        title={node.name}
                                    >
                                        <span className="w-1.5 h-1.5 rounded-full bg-[#e5484d] shrink-0" />
                                        <span className="truncate">{node.name}</span>
                                    </div>
                                );
                            }
                            // Empty
                            return (
                                <div
                                    key={node.path}
                                    style={{ paddingLeft: `${depth * 14 + 18}px` }}
                                    className="h-[26px] flex items-center text-[11px] text-[#8a879c] dark:text-[#6d6b80] italic font-mono select-none"
                                >
                                    (empty)
                                </div>
                            );
                        }

                        const errCount = node.errorCount || 0;
                        const warnCount = node.warningCount || 0;
                        const hasErrors = errCount > 0;
                        const hasWarnings = warnCount > 0;
                        const statusKind = node.pendingStatus;
                        const isAddedOrUntracked = statusKind === 'A' || statusKind === 'U' || isNewlyCreated;
                        const isModified = statusKind === 'M';

                        const rowTextColorClass = hasErrors
                            ? 'text-[#dc2626] dark:text-[#f87171]'
                            : isModified
                                ? 'text-[#9a6700] dark:text-[#d2a84c]'
                                : isAddedOrUntracked
                                    ? 'text-[#15803d] dark:text-[#73c991]'
                                    : hasWarnings
                                        ? 'text-[#b45309] dark:text-[#cca700]'
                                        : 'text-[#2b2938] dark:text-[#cccccc]';

                        return (
                            <div key={node.path}>
                                <div
                                    onMouseDown={(e) => {
                                        if (!isRenamingThis && !node.isSynthetic) {
                                            startPointerWorkspaceDrag(e, {
                                                path: node.path,
                                                name: node.name,
                                                type: node.type,
                                            });
                                        }
                                    }}
                                    onClick={() => {
                                        if (shouldSuppressExplorerClick()) return;
                                        setSelectedIndex(idx);
                                        if (node.type === 'directory') toggleFolder(node.path, node);
                                        else onSelectFile(node.path);
                                    }}
                                    onContextMenu={(e) => handleContextMenu(e, node)}
                                    style={{ paddingLeft: `${depth * 14 + 8}px` }}
                                    className={`file-tree-row h-[24px] pr-2.5 rounded-none flex items-center gap-1.5 text-[12px] cursor-pointer group transition-colors select-none ${
                                        node.isIgnored ? 'opacity-50 hover:opacity-85' : ''
                                    } ${isActive
                                        ? 'bg-black/[0.06] dark:bg-white/[0.08]'
                                        : isSelected && isTreeFocused
                                            ? 'bg-black/[0.04] dark:bg-white/[0.05]'
                                            : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.04]'
                                    } ${rowTextColorClass}`}
                                >
                                    {/* Chevron or Spacer */}
                                    {node.type === 'directory' ? (
                                        <span
                                            className={`transform transition-transform text-[#8a879c] ${isExpanded ? 'rotate-90' : ''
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
                                            <FolderOpen size={14} className="text-[#737186] dark:text-[#9a97b0] shrink-0" />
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
                                        <span className={`truncate flex-1 font-mono ${node.isWorkspaceRoot ? 'text-[11px] font-bold uppercase tracking-wide text-[#5838d6] dark:text-[#c4b5fd]' : 'text-[11.5px]'}`}>
                                            {node.name}
                                        </span>
                                    )}

                                    {node.isWorkspaceRoot && onRemoveWorkspaceFolder && (
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                onRemoveWorkspaceFolder(node.path);
                                            }}
                                            title="Remove folder from workspace"
                                            className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-black/[0.08] dark:hover:bg-white/10 text-[#8a879c] hover:text-rose-500 transition-opacity shrink-0"
                                        >
                                            <X size={11} />
                                        </button>
                                    )}

                                    {/* Antigravity-style clean status indicator: borderless red error count / git letter / folder dot */}
                                    {!isRenamingThis && node.type === 'directory' && (hasErrors || isModified || isAddedOrUntracked || hasWarnings) && (
                                        <span
                                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                                hasErrors
                                                    ? 'bg-[#e5484d]'
                                                    : isModified
                                                        ? 'bg-[#b45309] dark:bg-[#d2a84c]'
                                                        : isAddedOrUntracked
                                                            ? 'bg-[#16a34a] dark:bg-[#73c991]'
                                                            : 'bg-[#d97706]'
                                            }`}
                                            title={
                                                hasErrors
                                                    ? `${errCount} error${errCount === 1 ? '' : 's'} in folder`
                                                    : isModified
                                                        ? 'Contains modified files'
                                                        : isAddedOrUntracked
                                                            ? 'Contains new / untracked files'
                                                            : `${warnCount} warning${warnCount === 1 ? '' : 's'} in folder`
                                            }
                                        />
                                    )}
                                    {!isRenamingThis && node.type === 'file' && hasErrors && (
                                        <span
                                            className="text-[10.5px] font-mono font-semibold text-[#dc2626] dark:text-[#f87171] shrink-0"
                                            title={`${errCount} error${errCount === 1 ? '' : 's'}`}
                                        >
                                            {errCount > 9 ? '9+' : errCount}
                                        </span>
                                    )}
                                    {!isRenamingThis && node.type === 'file' && !hasErrors && (isModified || isAddedOrUntracked) && (
                                        <span
                                            className={`text-[10px] font-mono font-semibold shrink-0 ${
                                                isModified
                                                    ? 'text-[#9a6700] dark:text-[#d2a84c]'
                                                    : 'text-[#15803d] dark:text-[#73c991]'
                                            }`}
                                            title={
                                                statusKind === 'A'
                                                    ? 'Added'
                                                    : statusKind === 'U'
                                                        ? 'Untracked'
                                                        : isModified
                                                            ? 'Modified'
                                                            : 'New file'
                                            }
                                        >
                                            {statusKind === 'U' ? 'U' : isModified ? 'M' : 'A'}
                                        </span>
                                    )}
                                    {!isRenamingThis && node.type === 'file' && !hasErrors && !isModified && !isAddedOrUntracked && hasWarnings && (
                                        <span
                                            className="text-[10.5px] font-mono font-semibold text-[#b45309] dark:text-[#cca700] shrink-0"
                                            title={`${warnCount} warning${warnCount === 1 ? '' : 's'}`}
                                        >
                                            {warnCount > 9 ? '9+' : warnCount}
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
                    })}
                        {bottomSpacerPx > 0 && <div style={{ height: `${bottomSpacerPx}px` }} aria-hidden="true" />}
                    </>
                )}
            </div>

            {/* Toast notice for copied path */}
            {copiedPathNotice && (
                <div className="absolute bottom-2 left-1/2 -translate-x-1/2 px-2.5 py-1 rounded-lg bg-black/80 text-white text-[10px] font-medium flex items-center gap-1.5 z-50 animate-in fade-in slide-in-from-bottom-1">
                    <Check size={11} className="text-emerald-400" />
                    <span>{copiedPathNotice}</span>
                </div>
            )}

            {/* Right-Click Context Menu rendered into document.body portal */}
            {contextMenu && createPortal(
                <div
                    ref={contextMenuRef}
                    style={{
                        position: 'fixed',
                        left: `${contextMenu.x}px`,
                        top: `${contextMenu.y}px`,
                        zIndex: 99999
                    }}
                    className="w-56 py-1.5 rounded-2xl bg-white/95 dark:bg-[#1a1829]/95 backdrop-blur-2xl border border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.12)] shadow-2xl text-[12px] text-[#16151f] dark:text-[#f3f2f8] animate-in fade-in zoom-in-95 duration-100 select-none"
                >
                    {contextMenu.targetNode ? (
                        <>
                            {/* File / Folder Creation */}
                            <button
                                onClick={() => {
                                    const node = contextMenu.targetNode!;
                                    const p = node.type === 'directory' ? node.path : getParentDir(node.path);
                                    if (node.type === 'directory') {
                                        setExpandedFolders((prev) => new Set(prev).add(node.path));
                                    }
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
                                    const node = contextMenu.targetNode!;
                                    const p = node.type === 'directory' ? node.path : getParentDir(node.path);
                                    if (node.type === 'directory') {
                                        setExpandedFolders((prev) => new Set(prev).add(node.path));
                                    }
                                    setInlineAction({ mode: 'newFolder', parentPath: p });
                                    setContextMenu(null);
                                }}
                                className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] transition-colors"
                            >
                                <FolderPlus size={13} />
                                <span>New Folder…</span>
                            </button>

                            <div className="my-1 border-t border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)]" />

                            {/* Cut / Copy / Paste / Duplicate */}
                            <button
                                onClick={() => handleCut(contextMenu.targetNode!)}
                                className="w-full px-3 py-1.5 text-left flex items-center justify-between hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] transition-colors"
                            >
                                <span className="flex items-center gap-2">
                                    <Scissors size={13} />
                                    <span>Cut</span>
                                </span>
                                <span className="text-[10px] text-[#8a879c]">Ctrl+X</span>
                            </button>

                            <button
                                onClick={() => handleCopy(contextMenu.targetNode!)}
                                className="w-full px-3 py-1.5 text-left flex items-center justify-between hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] transition-colors"
                            >
                                <span className="flex items-center gap-2">
                                    <Copy size={13} />
                                    <span>Copy</span>
                                </span>
                                <span className="text-[10px] text-[#8a879c]">Ctrl+C</span>
                            </button>

                            <button
                                disabled={!clipboard}
                                onClick={() => handlePaste(contextMenu.targetNode)}
                                className={`w-full px-3 py-1.5 text-left flex items-center justify-between transition-colors ${clipboard
                                    ? 'hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] cursor-pointer'
                                    : 'opacity-40 cursor-not-allowed'
                                    }`}
                            >
                                <span className="flex items-center gap-2">
                                    <Clipboard size={13} />
                                    <span>Paste</span>
                                </span>
                                <span className="text-[10px] text-[#8a879c]">Ctrl+V</span>
                            </button>

                            <button
                                onClick={() => handleDuplicate(contextMenu.targetNode!)}
                                className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] transition-colors"
                            >
                                <CopyPlus size={13} />
                                <span>Duplicate</span>
                            </button>

                            <div className="my-1 border-t border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)]" />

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
                                    const isVirtual = !rootPath || node.path.startsWith('unsaved/') || node.path.startsWith('scratch:') || node.path.startsWith('untitled');
                                    const prompt = isVirtual ? `Delete "${node.name}"?` : `Move "${node.name}" to trash?`;
                                    if (window.confirm(prompt)) {
                                        Promise.resolve(onDeletePath?.(node.path)).catch((err) => console.warn('Delete failed:', err));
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
                                    const targetPath = contextMenu.targetNode!.path;
                                    const isVirtual = !rootPath || targetPath.startsWith('unsaved/') || targetPath.startsWith('scratch:') || targetPath.startsWith('untitled');
                                    if (!isVirtual) {
                                        if (onRevealPath) {
                                            onRevealPath(targetPath);
                                        } else {
                                            window.electronAPI?.fs?.reveal?.(targetPath);
                                        }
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

                            {contextMenu.targetNode.isWorkspaceRoot && onRemoveWorkspaceFolder && (
                                <>
                                    <div className="my-1 border-t border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)]" />
                                    <button
                                        onClick={() => {
                                            const rp = contextMenu.targetNode!.path;
                                            setContextMenu(null);
                                            onRemoveWorkspaceFolder(rp);
                                        }}
                                        className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/30 transition-colors"
                                    >
                                        <X size={13} />
                                        <span>Remove Folder from Workspace</span>
                                    </button>
                                </>
                            )}
                        </>
                    ) : (
                        <>
                            <button
                                onClick={() => {
                                    if (rootPath) {
                                        setInlineAction({ mode: 'newFile', parentPath: rootPath });
                                    } else {
                                        onCreateFile();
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
                                    } else if (onCreateFolder) {
                                        onCreateFolder();
                                    }
                                    setContextMenu(null);
                                }}
                                className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] transition-colors"
                            >
                                <FolderPlus size={13} />
                                <span>New Folder…</span>
                            </button>

                            <button
                                disabled={!clipboard}
                                onClick={() => handlePaste(null)}
                                className={`w-full px-3 py-1.5 text-left flex items-center justify-between transition-colors ${clipboard
                                    ? 'hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] cursor-pointer'
                                    : 'opacity-40 cursor-not-allowed'
                                    }`}
                            >
                                <span className="flex items-center gap-2">
                                    <Clipboard size={13} />
                                    <span>Paste</span>
                                </span>
                                <span className="text-[10px] text-[#8a879c]">Ctrl+V</span>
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
                            {onAddWorkspaceFolder && (
                                <button
                                    onClick={() => {
                                        onAddWorkspaceFolder();
                                        setContextMenu(null);
                                    }}
                                    className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-[#7c5cff]/10 hover:text-[#5838d6] dark:hover:text-[#a78bfa] transition-colors"
                                >
                                    <Layers size={13} />
                                    <span>Add Folder to Workspace…</span>
                                </button>
                            )}
                        </>
                    )}
                </div>,
                document.body
            )}
        </section>
    );
};
