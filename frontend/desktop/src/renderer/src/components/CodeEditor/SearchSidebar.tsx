import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
    Search,
    CaseSensitive,
    WholeWord,
    Regex,
    RefreshCw,
    X,
    ChevronRight,
    ChevronDown,
    FileText,
    Replace,
    Check,
    AlertCircle
} from 'lucide-react';

export interface SearchMatch {
    lineNumber: number;
    lineContent: string;
    matchStart: number;
    matchEnd: number;
}

export interface FileSearchResult {
    filePath: string;
    relativePath: string;
    fileName: string;
    matches: SearchMatch[];
}

interface SearchSidebarProps {
    rootPath: string | null;
    workspaceRoots?: string[];
    onClose?: () => void;
    onSelectMatch?: (filePath: string, lineNumber: number, column?: number) => void;
}

export const SearchSidebar: React.FC<SearchSidebarProps> = ({
    rootPath,
    workspaceRoots,
    onClose,
    onSelectMatch
}) => {
    const activeRoots = React.useMemo(() => {
        const list = workspaceRoots && workspaceRoots.length > 0 ? workspaceRoots : (rootPath ? [rootPath] : []);
        return Array.from(new Set(list.filter(Boolean)));
    }, [workspaceRoots, rootPath]);
    const [query, setQuery] = useState('');
    const [replaceText, setReplaceText] = useState('');
    const [showReplace, setShowReplace] = useState(false);
    const [matchCase, setMatchCase] = useState(false);
    const [matchWord, setMatchWord] = useState(false);
    const [useRegex, setUseRegex] = useState(false);
    const [filesToInclude, setFilesToInclude] = useState('');
    const [filesToExclude, setFilesToExclude] = useState('');
    const [showDetails, setShowDetails] = useState(false);

    const [isSearching, setIsSearching] = useState(false);
    const [searchResults, setSearchResults] = useState<FileSearchResult[]>([]);
    const [collapsedFiles, setCollapsedFiles] = useState<Set<string>>(new Set());
    const [searchError, setSearchError] = useState<string | null>(null);
    const [replaceSuccess, setReplaceSuccess] = useState<string | null>(null);

    const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);

    const executeSearch = useCallback(async () => {
        if (!query.trim() || activeRoots.length === 0) {
            setSearchResults([]);
            setSearchError(null);
            return;
        }

        setIsSearching(true);
        setSearchError(null);
        setReplaceSuccess(null);

        try {
            const perRootBudget = Math.max(150, Math.floor(1000 / activeRoots.length));
            const allBatches = await Promise.all(
                activeRoots.map(async (r) => {
                    const batch = await window.electronAPI.fs.searchWorkspace({
                        rootPath: r,
                        query,
                        isRegex: useRegex,
                        isCaseSensitive: matchCase,
                        isWholeWord: matchWord,
                        includeGlob: filesToInclude.trim(),
                        excludeGlob: filesToExclude.trim(),
                        maxResults: perRootBudget
                    });
                    if (activeRoots.length <= 1) return batch;
                    const rName = r.split(/[\\/]/).pop() || r;
                    return batch.map((item) => ({
                        ...item,
                        relativePath: `${rName}/${item.relativePath}`
                    }));
                })
            );
            setSearchResults(allBatches.flat());
        } catch (err: any) {
            setSearchError(err?.message || 'Search failed');
            setSearchResults([]);
        } finally {
            setIsSearching(false);
        }
    }, [activeRoots, query, useRegex, matchCase, matchWord, filesToInclude, filesToExclude]);

    // Debounced search on input change
    useEffect(() => {
        if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
        if (!query.trim()) {
            setSearchResults([]);
            return;
        }

        debounceTimerRef.current = setTimeout(() => {
            executeSearch();
        }, 320);

        return () => {
            if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
        };
    }, [query, matchCase, matchWord, useRegex, filesToInclude, filesToExclude, executeSearch]);

    const toggleFileCollapse = (filePath: string) => {
        setCollapsedFiles((prev) => {
            const next = new Set(prev);
            if (next.has(filePath)) next.delete(filePath);
            else next.add(filePath);
            return next;
        });
    };

    const handleReplaceInFile = async (e: React.MouseEvent, filePath: string) => {
        e.stopPropagation();
        if (!query) return;

        try {
            await window.electronAPI.fs.replaceInFile(
                filePath,
                query,
                replaceText,
                useRegex,
                matchCase,
                matchWord
            );
            executeSearch();
        } catch (err: any) {
            alert(`Replace failed: ${err?.message}`);
        }
    };

    const handleReplaceAll = async () => {
        if (!query || activeRoots.length === 0) return;
        const totalMatches = searchResults.reduce((acc, r) => acc + r.matches.length, 0);
        if (totalMatches === 0) return;

        const confirmed = window.confirm(
            `Replace ${totalMatches} occurrence${totalMatches > 1 ? 's' : ''} across ${searchResults.length} file${searchResults.length > 1 ? 's' : ''} with "${replaceText}"?`
        );
        if (!confirmed) return;

        try {
            let filesModified = 0;
            let totalReplacements = 0;
            for (const r of activeRoots) {
                const res = await window.electronAPI.fs.replaceAll({
                    rootPath: r,
                    query,
                    replacement: replaceText,
                    isRegex: useRegex,
                    isCaseSensitive: matchCase,
                    isWholeWord: matchWord,
                    includeGlob: filesToInclude.trim(),
                    excludeGlob: filesToExclude.trim()
                });
                filesModified += res.filesModified;
                totalReplacements += res.totalReplacements;
            }
            setReplaceSuccess(`Replaced ${totalReplacements} occurrences in ${filesModified} files.`);
            setTimeout(() => setReplaceSuccess(null), 4000);
            executeSearch();
        } catch (err: any) {
            alert(`Replace All failed: ${err?.message}`);
        }
    };

    const totalMatchCount = searchResults.reduce((acc, r) => acc + r.matches.length, 0);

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

    return (
        <section
            aria-label="Search workspace"
            className="w-full h-full bg-[#fafbfe] dark:bg-[#141320] flex flex-col select-none overflow-hidden"
        >
            {/* Header */}
            <div className="h-10 px-3 border-b border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)] flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#6d6b80] dark:text-[#9a97b0]">
                    Search Workspace
                </span>
                <div className="flex items-center gap-1">
                    <button
                        onClick={executeSearch}
                        title="Rerun search"
                        disabled={isSearching}
                        className="p-1 rounded hover:bg-black/[0.05] dark:hover:bg-white/[0.05] text-[#8a879c] hover:text-[#16151f] dark:hover:text-white transition-colors"
                    >
                        <RefreshCw size={12} className={isSearching ? 'animate-spin text-[#7c5cff]' : ''} />
                    </button>
                    {onClose && (
                        <button
                            onClick={onClose}
                            className="p-1 rounded hover:bg-black/[0.05] dark:hover:bg-white/[0.05] text-[#8a879c] hover:text-[#16151f] dark:hover:text-white transition-colors"
                        >
                            <X size={13} />
                        </button>
                    )}
                </div>
            </div>

            {/* Inputs & Options */}
            <div className="p-3 border-b border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)] space-y-2">
                {/* Search Input */}
                <div className="relative flex items-center">
                    <input
                        type="text"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') executeSearch();
                        }}
                        placeholder="Search in files…"
                        className="w-full h-8 pl-8 pr-18 rounded-xl bg-white/90 dark:bg-[#1a1829]/90 border border-[rgba(22,21,40,0.10)] dark:border-[rgba(255,255,255,0.10)] text-xs font-mono text-[#16151f] dark:text-[#f3f2f8] placeholder-[#8a879c] focus:outline-none focus:border-[#7c5cff]"
                    />
                    <Search size={14} className="absolute left-2.5 text-[#8a879c]" />
                    <div className="absolute right-1.5 flex items-center gap-0.5">
                        <button
                            onClick={() => setMatchCase(!matchCase)}
                            title="Match Case (Alt+C)"
                            className={`p-1 rounded transition-colors ${
                                matchCase ? 'bg-[#7c5cff]/15 text-[#5838d6] font-bold' : 'text-[#8a879c] hover:text-[#16151f]'
                            }`}
                        >
                            <CaseSensitive size={13} />
                        </button>
                        <button
                            onClick={() => setMatchWord(!matchWord)}
                            title="Match Whole Word (Alt+W)"
                            className={`p-1 rounded transition-colors ${
                                matchWord ? 'bg-[#7c5cff]/15 text-[#5838d6] font-bold' : 'text-[#8a879c] hover:text-[#16151f]'
                            }`}
                        >
                            <WholeWord size={13} />
                        </button>
                        <button
                            onClick={() => setUseRegex(!useRegex)}
                            title="Use Regular Expression (Alt+R)"
                            className={`p-1 rounded transition-colors ${
                                useRegex ? 'bg-[#7c5cff]/15 text-[#5838d6] font-bold' : 'text-[#8a879c] hover:text-[#16151f]'
                            }`}
                        >
                            <Regex size={13} />
                        </button>
                    </div>
                </div>

                {/* Replace Toggle & Input */}
                <div>
                    <button
                        onClick={() => setShowReplace(!showReplace)}
                        className="text-[10px] text-[#6d6b80] dark:text-[#9a97b0] hover:text-[#7c5cff] flex items-center gap-1 font-medium transition-colors"
                    >
                        <ChevronRight
                            size={11}
                            className={`transform transition-transform ${showReplace ? 'rotate-90' : ''}`}
                        />
                        <span>Toggle Replace</span>
                    </button>

                    {showReplace && (
                        <div className="mt-1.5 flex items-center gap-1 animate-in fade-in slide-in-from-top-1">
                            <input
                                type="text"
                                value={replaceText}
                                onChange={(e) => setReplaceText(e.target.value)}
                                placeholder="Replace with…"
                                className="flex-1 h-7 px-2.5 rounded-lg bg-white/90 dark:bg-[#1a1829]/90 border border-[rgba(22,21,40,0.10)] dark:border-[rgba(255,255,255,0.10)] text-xs font-mono text-[#16151f] dark:text-[#f3f2f8] placeholder-[#8a879c]/80 focus:outline-none focus:border-[#7c5cff]"
                            />
                            <button
                                onClick={handleReplaceAll}
                                disabled={totalMatchCount === 0}
                                title="Replace All across workspace"
                                className="h-7 px-2.5 rounded-lg bg-[#7c5cff] text-white hover:bg-[#6844ed] disabled:opacity-40 text-[11px] font-medium flex items-center gap-1 transition-colors shrink-0 shadow-sm"
                            >
                                <Replace size={12} />
                                <span>All</span>
                            </button>
                        </div>
                    )}
                </div>

                {/* Filters Toggle & Inputs */}
                <div>
                    <button
                        onClick={() => setShowDetails(!showDetails)}
                        className="text-[10px] text-[#8a879c] hover:text-[#6d6b80] flex items-center gap-1 transition-colors"
                    >
                        <ChevronRight
                            size={11}
                            className={`transform transition-transform ${showDetails ? 'rotate-90' : ''}`}
                        />
                        <span>File filters (include/exclude)</span>
                    </button>

                    {showDetails && (
                        <div className="mt-1.5 space-y-1.5 animate-in fade-in slide-in-from-top-1">
                            <input
                                type="text"
                                value={filesToInclude}
                                onChange={(e) => setFilesToInclude(e.target.value)}
                                placeholder="files to include (e.g. *.ts, src/**)"
                                className="w-full h-7 px-2 rounded-lg bg-black/[0.02] dark:bg-white/[0.02] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] text-[11px] font-mono text-[#16151f] dark:text-[#f3f2f8] placeholder-[#8a879c]/80 focus:outline-none focus:border-[#7c5cff]"
                            />
                            <input
                                type="text"
                                value={filesToExclude}
                                onChange={(e) => setFilesToExclude(e.target.value)}
                                placeholder="files to exclude (e.g. tests/**)"
                                className="w-full h-7 px-2 rounded-lg bg-black/[0.02] dark:bg-white/[0.02] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] text-[11px] font-mono text-[#16151f] dark:text-[#f3f2f8] placeholder-[#8a879c]/80 focus:outline-none focus:border-[#7c5cff]"
                            />
                        </div>
                    )}
                </div>

                {/* Status Bar */}
                {query.trim() && (
                    <div className="pt-1 flex items-center justify-between text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                        <span>
                            {isSearching
                                ? 'Scanning files…'
                                : `${totalMatchCount} match${totalMatchCount !== 1 ? 'es' : ''} in ${searchResults.length} file${searchResults.length !== 1 ? 's' : ''}`}
                        </span>
                    </div>
                )}
            </div>

            {/* Error or Success Notice */}
            {searchError && (
                <div className="p-2.5 mx-3 mt-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/50 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2">
                    <AlertCircle size={14} className="shrink-0" />
                    <span className="truncate">{searchError}</span>
                </div>
            )}
            {replaceSuccess && (
                <div className="p-2.5 mx-3 mt-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/50 text-emerald-700 dark:text-emerald-300 text-xs flex items-center gap-2 animate-in fade-in">
                    <Check size={14} className="shrink-0" />
                    <span className="truncate">{replaceSuccess}</span>
                </div>
            )}

            {/* Search Results Tree */}
            <div className="flex-1 overflow-y-auto p-1.5 focus:outline-none space-y-1">
                {!rootPath ? (
                    <div className="p-6 text-center text-xs text-[#8a879c]">
                        Open a folder to search in files
                    </div>
                ) : !query.trim() ? (
                    <div className="p-8 text-center text-xs text-[#8a879c] dark:text-[#6c6984] space-y-2">
                        <Search size={24} className="mx-auto opacity-30" />
                        <p>Type a search term above to scan workspace files.</p>
                    </div>
                ) : searchResults.length === 0 && !isSearching ? (
                    <div className="p-8 text-center text-xs text-[#8a879c] dark:text-[#6c6984]">
                        No matches found for "{query}"
                    </div>
                ) : (
                    searchResults.map((file) => {
                        const isCollapsed = collapsedFiles.has(file.filePath);

                        return (
                            <div key={file.filePath} className="rounded-xl overflow-hidden bg-black/[0.015] dark:bg-white/[0.015] border border-[rgba(22,21,40,0.04)] dark:border-[rgba(255,255,255,0.04)]">
                                {/* File Header */}
                                <div
                                    onClick={() => toggleFileCollapse(file.filePath)}
                                    className="h-7 px-2 flex items-center gap-1.5 text-xs font-mono cursor-pointer hover:bg-black/[0.04] dark:hover:bg-white/[0.04] text-[#16151f] dark:text-[#f3f2f8] transition-colors"
                                >
                                    <ChevronDown
                                        size={12}
                                        className={`text-[#8a879c] transform transition-transform ${isCollapsed ? '-rotate-90' : ''}`}
                                    />
                                    {getBadge(file.fileName)}
                                    <span className="truncate flex-1 font-medium text-[11px]">
                                        {file.relativePath || file.fileName}
                                    </span>
                                    <span className="px-1.5 py-0.5 rounded-full text-[9px] font-mono font-bold bg-[#7c5cff]/10 text-[#5838d6] dark:text-[#a78bfa]">
                                        {file.matches.length}
                                    </span>
                                    {showReplace && replaceText && (
                                        <button
                                            onClick={(e) => handleReplaceInFile(e, file.filePath)}
                                            title="Replace in this file"
                                            className="p-1 rounded hover:bg-[#7c5cff]/15 text-[#7c5cff] transition-colors"
                                        >
                                            <Replace size={11} />
                                        </button>
                                    )}
                                </div>

                                {/* Matches List */}
                                {!isCollapsed && (
                                    <div className="py-0.5 pl-6 pr-2 space-y-0.5 border-t border-[rgba(22,21,40,0.03)] dark:border-[rgba(255,255,255,0.03)]">
                                        {file.matches.map((m, idx) => {
                                            const before = m.lineContent.slice(0, m.matchStart);
                                            const matched = m.lineContent.slice(m.matchStart, m.matchEnd);
                                            const after = m.lineContent.slice(m.matchEnd);

                                            return (
                                                <div
                                                    key={`${m.lineNumber}-${idx}`}
                                                    onClick={() => onSelectMatch?.(file.filePath, m.lineNumber, m.matchStart + 1)}
                                                    className="py-1 px-1.5 rounded-lg flex items-baseline gap-2 text-[11px] font-mono text-[#6d6b80] dark:text-[#9a97b0] hover:bg-black/[0.04] dark:hover:bg-white/[0.04] hover:text-[#16151f] dark:hover:text-[#f3f2f8] cursor-pointer group transition-colors"
                                                >
                                                    <span className="text-[10px] text-[#8a879c] font-medium shrink-0 w-7 text-right">
                                                        {m.lineNumber}:
                                                    </span>
                                                    <span className="truncate flex-1">
                                                        <span>{before}</span>
                                                        <mark className="bg-[#7c5cff]/25 text-[#5838d6] dark:text-[#c4b5fd] font-semibold rounded px-0.5">
                                                            {matched}
                                                        </mark>
                                                        <span>{after}</span>
                                                    </span>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        );
                    })
                )}
            </div>
        </section>
    );
};
