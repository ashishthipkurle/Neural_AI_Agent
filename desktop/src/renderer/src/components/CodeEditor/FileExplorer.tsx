import React, { useState, useEffect, useRef } from 'react'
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
    FolderPlus
} from 'lucide-react'

export interface FileNode {
    name: string
    path: string
    type: 'file' | 'directory'
    children?: FileNode[]
    isNew?: boolean
    newTimestamp?: number
}

interface FileExplorerProps {
    rootPath: string | null
    rootName: string
    files: FileNode[]
    activeFilePath: string | null
    onSelectFile: (path: string) => void
    onCreateFile: () => void
    onCreateFolder?: () => void
    onRefresh: () => void
    onDeletePath?: (path: string) => void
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
    onDeletePath
}) => {
    const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set())
    const [selectedIndex, setSelectedIndex] = useState<number>(0)
    const listRef = useRef<HTMLDivElement>(null)

    // Flat list of visible nodes for keyboard navigation
    const flattenNodes = (nodes: FileNode[], depth = 0): Array<{ node: FileNode; depth: number }> => {
        let result: Array<{ node: FileNode; depth: number }> = []
        for (const n of nodes) {
            result.push({ node: n, depth })
            if (n.type === 'directory' && expandedFolders.has(n.path) && n.children) {
                result = result.concat(flattenNodes(n.children, depth + 1))
            }
        }
        return result
    }

    const visibleItems = React.useMemo(() => flattenNodes(files), [files, expandedFolders])

    const toggleFolder = (path: string) => {
        setExpandedFolders((prev) => {
            const next = new Set(prev)
            if (next.has(path)) next.delete(path)
            else next.add(path)
            return next
        })
    }

    // Badge styling per extension
    const getBadge = (fileName: string) => {
        const ext = fileName.split('.').pop()?.toLowerCase() || ''
        let color = '#8a879c'
        let label = ext.toUpperCase()

        if (ext === 'js') { color = '#d4a017'; label = 'JS' }
        else if (ext === 'jsx') { color = '#0ea5e9'; label = 'JSX' }
        else if (ext === 'ts') { color = '#3178c6'; label = 'TS' }
        else if (ext === 'tsx') { color = '#0ea5e9'; label = 'TSX' }
        else if (ext === 'json') { color = '#d97706'; label = 'JSON' }
        else if (ext === 'css' || ext === 'scss') { color = '#7c4dff'; label = 'CSS' }
        else if (ext === 'md') { color = '#6d6b80'; label = 'MD' }
        else if (ext === 'html') { color = '#e5484d'; label = 'HTML' }
        else if (ext === 'py') { color = '#0f9d74'; label = 'PY' }

        return (
            <span
                style={{ color, borderColor: `${color}40`, backgroundColor: `${color}18` }}
                className="h-[16px] px-1 rounded-[5px] border text-[9px] font-mono font-bold flex items-center justify-center tracking-tighter shrink-0"
            >
                {label.slice(0, 3)}
            </span>
        )
    }

    // Keyboard navigation
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (!listRef.current?.contains(document.activeElement)) return

            if (e.key === 'ArrowDown') {
                e.preventDefault()
                setSelectedIndex((prev) => Math.min(visibleItems.length - 1, prev + 1))
            } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSelectedIndex((prev) => Math.max(0, prev - 1))
            } else if (e.key === 'Enter') {
                e.preventDefault()
                const item = visibleItems[selectedIndex]
                if (item) {
                    if (item.node.type === 'directory') toggleFolder(item.node.path)
                    else onSelectFile(item.node.path)
                }
            } else if (e.key === 'Delete') {
                const item = visibleItems[selectedIndex]
                if (item && onDeletePath) {
                    if (confirm(`Are you sure you want to delete "${item.node.name}"?`)) {
                        onDeletePath(item.node.path)
                    }
                }
            }
        }

        window.addEventListener('keydown', handleKeyDown)
        return () => window.removeEventListener('keydown', handleKeyDown)
    }, [visibleItems, selectedIndex, onSelectFile, onDeletePath])

    return (
        <section
            aria-label="Explorer panel"
            className="w-full h-full neural-glass-card flex flex-col select-none overflow-hidden animate-panel-rise"
            style={{ animationDelay: '50ms' }}
        >
            {/* Header: Title + actions */}
            <div className="h-10 px-3 border-b border-[rgba(22,21,40,0.06)] flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#6d6b80]">
                    {rootName || 'Explorer'}
                </span>
                <div className="flex items-center gap-1 text-[#6d6b80]">
                    <button
                        onClick={onCreateFile}
                        title="New file"
                        className="p-1 rounded hover:bg-black/[0.05] hover:text-[#16151f] transition-colors"
                    >
                        <Plus size={13} />
                    </button>
                    {onCreateFolder && (
                        <button
                            onClick={onCreateFolder}
                            title="New folder"
                            className="p-1 rounded hover:bg-black/[0.05] hover:text-[#16151f] transition-colors"
                        >
                            <FolderPlus size={13} />
                        </button>
                    )}
                    <button
                        onClick={onRefresh}
                        title="Refresh explorer"
                        className="p-1 rounded hover:bg-black/[0.05] hover:text-[#16151f] transition-colors"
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
                {visibleItems.length === 0 ? (
                    <div className="p-4 text-center text-xs text-[#8a879c]">
                        No files in workspace
                    </div>
                ) : (
                    visibleItems.map(({ node, depth }, idx) => {
                        const isActive = activeFilePath === node.path
                        const isSelected = selectedIndex === idx
                        const isExpanded = expandedFolders.has(node.path)

                        // 6-second fading "new" badge
                        const isNewlyCreated =
                            node.isNew || (node.newTimestamp && Date.now() - node.newTimestamp < 6000)

                        return (
                            <div
                                key={node.path}
                                onClick={() => {
                                    setSelectedIndex(idx)
                                    if (node.type === 'directory') toggleFolder(node.path)
                                    else onSelectFile(node.path)
                                }}
                                style={{ paddingLeft: `${depth * 14 + 8}px` }}
                                className={`h-[28px] pr-2 rounded-lg flex items-center gap-1.5 text-xs cursor-pointer group transition-colors ${
                                    isActive
                                        ? 'bg-[#7c5cff]/[0.10] text-[#5838d6] font-medium'
                                        : isSelected
                                        ? 'bg-black/[0.04] text-[#16151f]'
                                        : 'text-[#6d6b80] hover:text-[#16151f] hover:bg-black/[0.03]'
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
                                        <FolderOpen size={14} className="text-[#5838d6] shrink-0" />
                                    ) : (
                                        <Folder size={14} className="text-[#8a879c] group-hover:text-[#6d6b80] shrink-0" />
                                    )
                                ) : (
                                    getBadge(node.name)
                                )}

                                {/* File/Folder Name */}
                                <span className="truncate flex-1 font-mono text-[11px]">
                                    {node.name}
                                </span>

                                {/* 6s Fading "new" Badge */}
                                {isNewlyCreated && (
                                    <span className="px-1 py-0.2 rounded text-[9px] font-semibold bg-[#0f9d74]/15 text-[#0f9d74] animate-pulse">
                                        new
                                    </span>
                                )}
                            </div>
                        )
                    })
                )}
            </div>
        </section>
    )
}
