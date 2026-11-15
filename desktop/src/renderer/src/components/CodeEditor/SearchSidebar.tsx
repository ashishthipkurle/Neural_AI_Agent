import React, { useState } from 'react';
import { Search, CaseSensitive, WholeWord, Regex, RefreshCw, X, ChevronRight, FileText } from 'lucide-react';

interface SearchSidebarProps {
    onClose?: () => void;
}

export const SearchSidebar: React.FC<SearchSidebarProps> = ({ onClose }) => {
    const [query, setQuery] = useState('');
    const [matchCase, setMatchCase] = useState(false);
    const [matchWord, setMatchWord] = useState(false);
    const [useRegex, setUseRegex] = useState(false);
    const [filesToInclude, setFilesToInclude] = useState('');

    return (
        <section
            aria-label="Search workspace"
            className="w-full h-full neural-glass-card flex flex-col select-none overflow-hidden animate-panel-rise"
            style={{ animationDelay: '50ms' }}
        >
            {/* Header */}
            <div className="h-10 px-3 border-b border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)] flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#6d6b80] dark:text-[#9a97b0]">
                    Search Workspace
                </span>
                {onClose && (
                    <button
                        onClick={onClose}
                        className="p-1 rounded hover:bg-black/[0.05] dark:hover:bg-white/[0.05] text-[#8a879c] hover:text-[#16151f] dark:hover:text-white transition-colors"
                    >
                        <X size={13} />
                    </button>
                )}
            </div>

            {/* Inputs & Options */}
            <div className="p-3 border-b border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)] space-y-2">
                <div className="relative flex items-center">
                    <input
                        type="text"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Search in files…"
                        className="w-full h-8 pl-8 pr-16 rounded-xl bg-white/90 dark:bg-[#1a1829]/90 border border-[rgba(22,21,40,0.10)] dark:border-[rgba(255,255,255,0.10)] text-xs font-mono text-[#16151f] dark:text-[#f3f2f8] placeholder-[#8a879c] focus:outline-none focus:border-[#7c5cff]"
                    />
                    <Search size={14} className="absolute left-2.5 text-[#8a879c]" />
                    <div className="absolute right-1.5 flex items-center gap-0.5">
                        <button
                            onClick={() => setMatchCase(!matchCase)}
                            title="Match Case (Alt+C)"
                            className={`p-1 rounded ${matchCase ? 'bg-[#7c5cff]/15 text-[#5838d6]' : 'text-[#8a879c] hover:text-[#16151f]'}`}
                        >
                            <CaseSensitive size={12} />
                        </button>
                        <button
                            onClick={() => setMatchWord(!matchWord)}
                            title="Match Whole Word (Alt+W)"
                            className={`p-1 rounded ${matchWord ? 'bg-[#7c5cff]/15 text-[#5838d6]' : 'text-[#8a879c] hover:text-[#16151f]'}`}
                        >
                            <WholeWord size={12} />
                        </button>
                        <button
                            onClick={() => setUseRegex(!useRegex)}
                            title="Use Regular Expression (Alt+R)"
                            className={`p-1 rounded ${useRegex ? 'bg-[#7c5cff]/15 text-[#5838d6]' : 'text-[#8a879c] hover:text-[#16151f]'}`}
                        >
                            <Regex size={12} />
                        </button>
                    </div>
                </div>

                <div className="text-[11px]">
                    <input
                        type="text"
                        value={filesToInclude}
                        onChange={(e) => setFilesToInclude(e.target.value)}
                        placeholder="files to include (e.g. *.ts, src/**)"
                        className="w-full h-7 px-2.5 rounded-lg bg-black/[0.02] dark:bg-white/[0.02] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] text-[11px] font-mono text-[#16151f] dark:text-[#f3f2f8] placeholder-[#8a879c]/80 focus:outline-none focus:border-[#7c5cff]"
                    />
                </div>
            </div>

            {/* Results or Readiness Notice */}
            <div className="flex-1 p-4 flex flex-col items-center justify-center text-center text-xs text-[#8a879c] dark:text-[#6c6984]">
                {query.trim() ? (
                    <div className="space-y-2">
                        <div className="w-8 h-8 rounded-full bg-[#7c5cff]/10 text-[#5838d6] flex items-center justify-center mx-auto">
                            <Search size={16} />
                        </div>
                        <p className="font-medium text-[#16151f] dark:text-[#f3f2f8]">
                            Searching for "{query}"
                        </p>
                        <p className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0] max-w-[200px]">
                            ripgrep utility process integration arriving in Phase 3.
                        </p>
                    </div>
                ) : (
                    <div className="space-y-1">
                        <Search size={22} className="mx-auto opacity-40 mb-2" />
                        <p>Type a search term above to scan workspace files.</p>
                    </div>
                )}
            </div>
        </section>
    );
};
