import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
    GitBranch,
    GitCommit,
    RefreshCw,
    Search,
    User,
    Calendar,
    Copy,
    Check,
    FileText,
    X,
    Filter,
    ChevronRight,
    ArrowUpRight,
    ExternalLink
} from 'lucide-react';
import { api } from '../../lib/api';
import { safeCopyToClipboard } from '../../lib/clipboard';

interface GitCommitItem {
    hash: string;
    shortHash: string;
    parents: string[];
    author: string;
    email: string;
    date: string;
    subject: string;
    refs: string[];
}

interface GitGraphTabProps {
    rootPath: string | null;
    onOpenFile?: (filePath: string) => void;
    onClose?: () => void;
}

const BRANCH_COLORS = [
    '#3b82f6', // blue
    '#10b981', // emerald
    '#f59e0b', // amber
    '#8b5cf6', // purple
    '#ec4899', // pink
    '#06b6d4', // cyan
    '#f97316'  // orange
];

export const GitGraphTab: React.FC<GitGraphTabProps> = ({ rootPath, onOpenFile, onClose }) => {
    const [commits, setCommits] = useState<GitCommitItem[]>([]);
    const [loading, setLoading] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [selectedBranch, setSelectedBranch] = useState<string>('all');
    const [branches, setBranches] = useState<string[]>([]);
    const [selectedCommit, setSelectedCommit] = useState<GitCommitItem | null>(null);
    const [commitFiles, setCommitFiles] = useState<Array<{ path: string; status: string }>>([]);
    const [loadingFiles, setLoadingFiles] = useState(false);
    const [copiedHash, setCopiedHash] = useState<string | null>(null);

    // Fetch git log
    const fetchLog = useCallback(async () => {
        if (!rootPath || !api?.git?.log) return;
        setLoading(true);
        try {
            const res = await api.git.log({ rootPath, maxCount: 200 });
            if (res?.commits) {
                setCommits(res.commits);

                // Collect unique branches from refs
                const branchSet = new Set<string>();
                for (const c of res.commits) {
                    for (const r of c.refs) {
                        const clean = r.replace('HEAD -> ', '').replace('tag: ', '').trim();
                        if (clean && !clean.startsWith('tag:')) {
                            branchSet.add(clean);
                        }
                    }
                }
                setBranches(Array.from(branchSet));
            }
        } catch (err) {
            console.error('Failed to load git log:', err);
        } finally {
            setLoading(false);
        }
    }, [rootPath]);

    useEffect(() => {
        fetchLog();
    }, [fetchLog]);

    // Fetch commit details when selected
    const handleSelectCommit = async (commit: GitCommitItem) => {
        setSelectedCommit(commit);
        if (!rootPath || !api?.git?.commitDetails) return;
        setLoadingFiles(true);
        try {
            const res = await api.git.commitDetails({ rootPath, hash: commit.hash });
            setCommitFiles(res.files || []);
        } catch {
            setCommitFiles([]);
        } finally {
            setLoadingFiles(false);
        }
    };

    const handleCopyHash = (hash: string, e?: React.MouseEvent) => {
        e?.stopPropagation();
        void safeCopyToClipboard(hash);
        setCopiedHash(hash);
        setTimeout(() => setCopiedHash(null), 2000);
    };

    // Filter commits
    const filteredCommits = useMemo(() => {
        const q = searchQuery.toLowerCase().trim();
        return commits.filter((c) => {
            if (selectedBranch !== 'all') {
                const matchesBranch = c.refs.some((r) => r.includes(selectedBranch));
                if (!matchesBranch) return false;
            }
            if (!q) return true;
            return (
                c.subject.toLowerCase().includes(q) ||
                c.author.toLowerCase().includes(q) ||
                c.shortHash.toLowerCase().includes(q) ||
                c.hash.toLowerCase().includes(q)
            );
        });
    }, [commits, searchQuery, selectedBranch]);

    // Assign lanes for SVG DAG visualization
    const commitLanes = useMemo(() => {
        const lanes: number[] = [];
        const activeBranches: string[] = [];

        for (let i = 0; i < filteredCommits.length; i++) {
            const commit = filteredCommits[i];
            let laneIndex = activeBranches.indexOf(commit.hash);
            if (laneIndex === -1) {
                // Find first free lane
                laneIndex = activeBranches.indexOf('');
                if (laneIndex === -1) {
                    laneIndex = activeBranches.length;
                    activeBranches.push(commit.hash);
                } else {
                    activeBranches[laneIndex] = commit.hash;
                }
            }

            lanes.push(laneIndex);

            // Update lane with first parent
            if (commit.parents.length > 0) {
                activeBranches[laneIndex] = commit.parents[0];
            } else {
                activeBranches[laneIndex] = '';
            }
        }
        return lanes;
    }, [filteredCommits]);

    const maxLanes = useMemo(() => Math.max(1, ...commitLanes) + 1, [commitLanes]);
    const svgWidth = Math.min(180, Math.max(48, maxLanes * 18 + 12));

    const formatDate = (raw: string) => {
        try {
            const d = new Date(raw);
            return d.toLocaleDateString(undefined, {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit'
            });
        } catch {
            return raw.split(' ')[0] || raw;
        }
    };

    return (
        <div className="w-full h-full flex flex-col bg-white/70 select-none overflow-hidden font-mono text-xs">
            {/* Top Toolbar */}
            <div className="h-10 px-4 border-b border-[rgba(22,21,40,0.08)] bg-white/90 backdrop-blur-md flex items-center justify-between shrink-0">
                <div className="flex items-center gap-3">
                    <div className="flex items-center gap-1.5 font-bold text-[#16151f] text-sm">
                        <GitBranch size={16} className="text-[#5838d6]" />
                        <span>Git Graph</span>
                    </div>

                    {/* Branch filter */}
                    <div className="flex items-center gap-1 text-[11px] text-[#6d6b80] bg-black/[0.04] px-2 py-0.5 rounded-lg border border-[rgba(22,21,40,0.08)]">
                        <Filter size={10} className="text-[#8a879c]" />
                        <select
                            value={selectedBranch}
                            onChange={(e) => setSelectedBranch(e.target.value)}
                            className="bg-transparent text-[#16151f] outline-none cursor-pointer"
                        >
                            <option value="all">All Branches</option>
                            {branches.map((b) => (
                                <option key={b} value={b}>{b}</option>
                            ))}
                        </select>
                    </div>

                    {/* Search */}
                    <div className="relative">
                        <Search size={11} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#8a879c]" />
                        <input
                            type="text"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder="Filter commits, authors, SHAs..."
                            className="w-48 pl-7 pr-2 py-1 text-[11px] rounded-lg bg-black/[0.03] border border-[rgba(22,21,40,0.08)] focus:border-[#7c5cff] outline-none text-[#16151f]"
                        />
                        {searchQuery && (
                            <button
                                onClick={() => setSearchQuery('')}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#8a879c] hover:text-[#16151f]"
                            >
                                <X size={10} />
                            </button>
                        )}
                    </div>
                </div>

                <div className="flex items-center gap-2">
                    <span className="text-[11px] text-[#8a879c] font-medium">
                        {filteredCommits.length} commits
                    </span>
                    <button
                        onClick={fetchLog}
                        disabled={loading}
                        className="p-1 rounded-lg hover:bg-black/[0.05] text-[#8a879c] hover:text-[#16151f] transition-colors"
                        title="Refresh Git Graph"
                    >
                        <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
                    </button>
                    {onClose && (
                        <button
                            onClick={onClose}
                            className="p-1 rounded-lg hover:bg-black/[0.05] text-[#8a879c] hover:text-[#16151f] transition-colors"
                            title="Close Git Graph Tab"
                        >
                            <X size={13} />
                        </button>
                    )}
                </div>
            </div>

            {/* Main Graph & Details Layout */}
            <div className="flex-1 flex overflow-hidden">
                {/* Commits List & SVG DAG */}
                <div className="flex-1 overflow-y-auto divide-y divide-[rgba(22,21,40,0.04)]">
                    {filteredCommits.map((commit, idx) => {
                        const lane = commitLanes[idx] || 0;
                        const color = BRANCH_COLORS[lane % BRANCH_COLORS.length];
                        const isSelected = selectedCommit?.hash === commit.hash;
                        const rowHeight = 36;
                        const cx = 16 + lane * 18;
                        const cy = rowHeight / 2;

                        return (
                            <div
                                key={commit.hash}
                                onClick={() => handleSelectCommit(commit)}
                                className={`flex items-center h-9 px-2 hover:bg-[#7c5cff]/[0.06] cursor-pointer transition-colors ${
                                    isSelected ? 'bg-[#7c5cff]/[0.12] border-l-2 border-[#5838d6]' : ''
                                }`}
                            >
                                {/* SVG Graph Track */}
                                <div style={{ width: svgWidth }} className="h-full shrink-0 relative flex items-center">
                                    <svg width={svgWidth} height={rowHeight} className="overflow-visible">
                                        {/* Vertical line through commit */}
                                        <line
                                            x1={cx}
                                            y1={0}
                                            x2={cx}
                                            y2={rowHeight}
                                            stroke={color}
                                            strokeWidth={2}
                                            opacity={0.8}
                                        />
                                        {/* Commit Circle */}
                                        <circle
                                            cx={cx}
                                            cy={cy}
                                            r={5}
                                            fill={color}
                                            stroke="#ffffff"
                                            strokeWidth={2}
                                        />
                                    </svg>
                                </div>

                                {/* Subject & Ref Badges */}
                                <div className="flex-1 min-w-0 flex items-center gap-2 pr-3">
                                    {/* Ref Tags (HEAD, master, origin/master, tags) */}
                                    {commit.refs.map((ref) => {
                                        const isHead = ref.includes('HEAD');
                                        const isTag = ref.startsWith('tag:');
                                        return (
                                            <span
                                                key={ref}
                                                className={`px-1.5 py-0.2 rounded text-[10px] font-semibold shrink-0 border ${
                                                    isHead
                                                        ? 'bg-blue-100 text-blue-700 border-blue-300'
                                                        : isTag
                                                        ? 'bg-amber-100 text-amber-800 border-amber-300'
                                                        : 'bg-purple-100 text-[#5838d6] border-purple-200'
                                                }`}
                                            >
                                                {ref.replace('tag: ', '')}
                                            </span>
                                        );
                                    })}

                                    <span className="text-[#16151f] font-medium truncate">
                                        {commit.subject}
                                    </span>
                                </div>

                                {/* Author */}
                                <div className="w-32 truncate text-[#6d6b80] text-[11px] shrink-0">
                                    {commit.author}
                                </div>

                                {/* Date */}
                                <div className="w-28 text-[#8a879c] text-[10px] shrink-0 text-right pr-2">
                                    {formatDate(commit.date)}
                                </div>

                                {/* SHA */}
                                <div
                                    onClick={(e) => handleCopyHash(commit.hash, e)}
                                    className="w-16 text-[#5838d6] hover:underline font-bold text-[11px] shrink-0 flex items-center justify-end gap-1"
                                    title="Click to copy full commit hash"
                                >
                                    <span>{commit.shortHash}</span>
                                    {copiedHash === commit.hash ? <Check size={10} className="text-emerald-600" /> : <Copy size={10} className="text-[#8a879c] opacity-50" />}
                                </div>
                            </div>
                        );
                    })}

                    {filteredCommits.length === 0 && (
                        <div className="py-16 text-center text-[#8a879c] space-y-2">
                            <GitCommit size={32} className="mx-auto text-[#5838d6]/50" />
                            <div className="text-sm font-semibold text-[#16151f]">No commits found</div>
                            <div className="text-xs text-[#8a879c]">Try clearing filters or initialize git repository.</div>
                        </div>
                    )}
                </div>

                {/* Selected Commit Details Drawer */}
                {selectedCommit && (
                    <div className="w-80 border-l border-[rgba(22,21,40,0.08)] bg-white/95 backdrop-blur-md flex flex-col shrink-0">
                        <div className="h-10 px-3 border-b border-[rgba(22,21,40,0.06)] flex items-center justify-between">
                            <span className="font-semibold text-xs text-[#16151f]">Commit Details</span>
                            <button
                                onClick={() => setSelectedCommit(null)}
                                className="p-1 rounded hover:bg-black/[0.05] text-[#8a879c]"
                            >
                                <X size={12} />
                            </button>
                        </div>

                        <div className="flex-1 overflow-y-auto p-3 space-y-3">
                            {/* Message */}
                            <div>
                                <span className="text-[10px] uppercase font-semibold text-[#8a879c]">Message</span>
                                <h4 className="text-xs font-bold text-[#16151f] mt-0.5 leading-snug">
                                    {selectedCommit.subject}
                                </h4>
                            </div>

                            {/* Author & Date */}
                            <div className="space-y-1 text-[11px]">
                                <div className="flex items-center gap-1.5 text-[#6d6b80]">
                                    <User size={12} className="text-[#8a879c]" />
                                    <span className="font-medium text-[#16151f]">{selectedCommit.author}</span>
                                    {selectedCommit.email && <span className="text-[10px] text-[#8a879c]">&lt;{selectedCommit.email}&gt;</span>}
                                </div>
                                <div className="flex items-center gap-1.5 text-[#6d6b80]">
                                    <Calendar size={12} className="text-[#8a879c]" />
                                    <span>{formatDate(selectedCommit.date)}</span>
                                </div>
                            </div>

                            {/* Full SHA */}
                            <div className="p-2 rounded-lg bg-black/[0.03] border border-[rgba(22,21,40,0.06)] flex items-center justify-between">
                                <span className="text-[10px] text-[#8a879c] font-mono truncate mr-2">
                                    {selectedCommit.hash}
                                </span>
                                <button
                                    onClick={() => handleCopyHash(selectedCommit.hash)}
                                    className="p-1 rounded hover:bg-black/[0.06] text-[#5838d6]"
                                    title="Copy SHA"
                                >
                                    {copiedHash === selectedCommit.hash ? <Check size={12} /> : <Copy size={12} />}
                                </button>
                            </div>

                            {/* Changed Files */}
                            <div>
                                <div className="flex items-center justify-between mb-1.5">
                                    <span className="text-[10px] uppercase font-semibold text-[#8a879c]">
                                        Changed Files ({commitFiles.length})
                                    </span>
                                </div>

                                {loadingFiles ? (
                                    <div className="py-4 text-center text-[#8a879c] text-xs">Loading changed files...</div>
                                ) : (
                                    <div className="space-y-0.5">
                                        {commitFiles.map((file) => {
                                            const basename = file.path.split(/[\\/]/).pop() || file.path;
                                            return (
                                                <div
                                                    key={file.path}
                                                    onClick={() => onOpenFile?.(file.path)}
                                                    className="group flex items-center justify-between px-2 py-1 rounded-lg hover:bg-[#7c5cff]/[0.08] cursor-pointer transition-colors"
                                                    title={`Open ${file.path}`}
                                                >
                                                    <div className="flex items-center gap-1.5 truncate pr-1">
                                                        <FileText size={11} className="text-[#8a879c] shrink-0" />
                                                        <span className="truncate text-[#16151f] text-[11px] font-medium">{basename}</span>
                                                    </div>
                                                    <span className={`text-[10px] font-bold font-mono ${
                                                        file.status === 'M' ? 'text-[#d97706]' : file.status === 'A' ? 'text-[#0f9d74]' : 'text-[#e5484d]'
                                                    }`}>
                                                        {file.status}
                                                    </span>
                                                </div>
                                            );
                                        })}
                                        {commitFiles.length === 0 && (
                                            <div className="text-[11px] text-[#8a879c] py-2">No file details found</div>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};
