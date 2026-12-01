import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
    Search,
    Package,
    Download,
    Star,
    CheckCircle2,
    Trash2,
    Power,
    Palette,
    Code2,
    Sparkles,
    GitBranch,
    Terminal,
    Zap,
    Radio,
    ShieldCheck,
    MoreHorizontal,
    X,
    Loader2,
    RefreshCw,
    SlidersHorizontal,
    ExternalLink
} from 'lucide-react';
import type { ExtensionItem } from '../../types/electron';
import { api } from '../../lib/api';

interface ExtensionsPanelProps {
    rootPath: string | null;
    onExtensionStateChanged?: () => void;
    onOpenGitGraph?: () => void;
}

// Icon mapper for extension visual badges when no URL image exists
function renderExtensionIcon(iconName?: string, installed?: boolean, enabled?: boolean) {
    const className = `w-4 h-4 ${installed && enabled ? 'text-[#5838d6]' : 'text-[#6d6b80]'
        }`;

    switch (iconName?.toLowerCase()) {
        case 'palette': return <Palette className={className} />;
        case 'code2': return <Code2 className={className} />;
        case 'sparkles': return <Sparkles className={className} />;
        case 'gitbranch': return <GitBranch className={className} />;
        case 'terminal': return <Terminal className={className} />;
        case 'zap': return <Zap className={className} />;
        case 'radio': return <Radio className={className} />;
        case 'checkcircle2': return <CheckCircle2 className={className} />;
        default: return <Package className={className} />;
    }
}

function formatDownloads(count: number): string {
    if (count >= 1000000) return `${(count / 1000000).toFixed(1)}M`;
    if (count >= 1000) return `${Math.round(count / 1000)}k`;
    return String(count);
}

export function ExtensionsPanel({ rootPath, onExtensionStateChanged, onOpenGitGraph }: ExtensionsPanelProps) {
    const [extensions, setExtensions] = useState<ExtensionItem[]>([]);
    const [searchQuery, setSearchQuery] = useState('');
    const [filterCategory, setFilterCategory] = useState<'All' | 'Installed' | 'Recommended' | 'Themes' | 'Linters' | 'Formatters'>('All');
    const [loadingId, setLoadingId] = useState<string | null>(null);
    const [isSearching, setIsSearching] = useState(false);
    const [showMoreMenu, setShowMoreMenu] = useState(false);
    const [imgErrors, setImgErrors] = useState<Record<string, boolean>>({});

    const moreMenuRef = useRef<HTMLDivElement>(null);
    const searchDebounceRef = useRef<any>(null);

    // Dismiss more actions menu on click outside
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
                setShowMoreMenu(false);
            }
        };
        window.addEventListener('mousedown', handleClickOutside);
        return () => window.removeEventListener('mousedown', handleClickOutside);
    }, []);

    // Load initial extensions list
    const loadExtensions = useCallback(async () => {
        try {
            if (api?.extensions?.list) {
                const list = await api.extensions.list(rootPath || undefined);
                if (Array.isArray(list)) {
                    setExtensions(list);
                }
            }
        } catch (err) {
            console.warn('[extensions] Failed to query extensions list:', err);
        }
    }, [rootPath]);

    useEffect(() => {
        loadExtensions();
    }, [loadExtensions]);

    // Dynamic search from Open VSX Marketplace with debounce
    useEffect(() => {
        if (searchDebounceRef.current) {
            clearTimeout(searchDebounceRef.current);
        }

        const query = searchQuery.trim();
        if (!query) {
            loadExtensions();
            setIsSearching(false);
            return;
        }

        setIsSearching(true);
        searchDebounceRef.current = setTimeout(async () => {
            try {
                if (api?.extensions?.search) {
                    const results = await api.extensions.search(query);
                    if (Array.isArray(results)) {
                        setExtensions(results);
                    }
                } else if (api?.extensions?.list) {
                    // Fallback to local list filtering if search endpoint unavailable
                    const all = await api.extensions.list(rootPath || undefined);
                    const qLower = query.toLowerCase();
                    setExtensions(
                        all.filter(
                            (e) =>
                                e.name.toLowerCase().includes(qLower) ||
                                e.displayName.toLowerCase().includes(qLower) ||
                                e.publisher.toLowerCase().includes(qLower) ||
                                e.description.toLowerCase().includes(qLower)
                        )
                    );
                }
            } catch (err) {
                console.error('[extensions] Search error:', err);
            } finally {
                setIsSearching(false);
            }
        }, 280);

        return () => {
            if (searchDebounceRef.current) {
                clearTimeout(searchDebounceRef.current);
            }
        };
    }, [searchQuery, loadExtensions, rootPath]);

    const handleInstall = async (ext: ExtensionItem) => {
        setLoadingId(ext.id);
        try {
            if (api?.extensions?.install) {
                await api.extensions.install(ext as any);
            }
            setExtensions((prev) =>
                prev.map((e) => (e.id === ext.id ? { ...e, installed: true, enabled: true } : e))
            );
            onExtensionStateChanged?.();
        } catch (err) {
            console.error('Failed to install extension:', err);
        } finally {
            setLoadingId(null);
        }
    };

    const handleUninstall = async (ext: ExtensionItem) => {
        setLoadingId(ext.id);
        try {
            if (api?.extensions?.uninstall) {
                await api.extensions.uninstall(ext.id);
            }
            setExtensions((prev) =>
                prev.map((e) => (e.id === ext.id ? { ...e, installed: false, enabled: false } : e))
            );
            onExtensionStateChanged?.();
        } catch (err) {
            console.error('Failed to uninstall extension:', err);
        } finally {
            setLoadingId(null);
        }
    };

    const handleToggle = async (ext: ExtensionItem) => {
        setLoadingId(ext.id);
        const nextEnabled = !ext.enabled;
        try {
            if (api?.extensions?.toggle) {
                await api.extensions.toggle({ extensionId: ext.id, enabled: nextEnabled });
            }
            setExtensions((prev) =>
                prev.map((e) => (e.id === ext.id ? { ...e, enabled: nextEnabled } : e))
            );
            onExtensionStateChanged?.();
        } catch (err) {
            console.error('Failed to toggle extension:', err);
        } finally {
            setLoadingId(null);
        }
    };

    const filteredExtensions = useMemo(() => {
        return extensions.filter((ext) => {
            if (filterCategory === 'Installed' && !ext.installed) return false;
            if (filterCategory === 'Recommended' && ext.installed) return false;
            if (filterCategory === 'Themes' && ext.category !== 'Themes') return false;
            if (filterCategory === 'Linters' && ext.category !== 'Linters') return false;
            if (filterCategory === 'Formatters' && ext.category !== 'Formatters') return false;
            return true;
        });
    }, [extensions, filterCategory]);

    const installedCount = useMemo(() => extensions.filter((e) => e.installed).length, [extensions]);

    return (
        <div className="flex-1 flex flex-col h-full bg-transparent overflow-hidden select-none">
            {/* ================= HEADER / SEARCH RAIL ================= */}
            <div className="p-3 border-b border-[rgba(22,21,40,0.08)] bg-white/40 backdrop-blur-md shrink-0 space-y-2">
                {/* Title & More Actions */}
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#6d6b80]">
                        <Package size={13} className="text-[#5838d6]" />
                        <span>Extensions: Marketplace</span>
                    </div>

                    <div className="relative" ref={moreMenuRef}>
                        <button
                            onClick={() => setShowMoreMenu((p) => !p)}
                            className="p-1 rounded hover:bg-black/[0.05] text-[#8a879c] hover:text-[#16151f] transition-colors"
                            title="More Actions..."
                            aria-label="More Actions"
                        >
                            <MoreHorizontal size={13} />
                        </button>

                        {showMoreMenu && (
                            <div className="absolute right-0 top-full mt-1 w-52 bg-white rounded-xl shadow-xl border border-[rgba(22,21,40,0.12)] py-1 z-50 text-xs font-mono">
                                <button
                                    onClick={() => {
                                        setShowMoreMenu(false);
                                        loadExtensions();
                                    }}
                                    className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[#16151f] flex items-center justify-between"
                                >
                                    <span>Check for Updates</span>
                                    <RefreshCw size={11} className="text-[#8a879c]" />
                                </button>
                                <button
                                    onClick={() => {
                                        setFilterCategory('Installed');
                                        setShowMoreMenu(false);
                                    }}
                                    className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[#16151f]"
                                >
                                    Show Installed Extensions
                                </button>
                                <button
                                    onClick={() => {
                                        setFilterCategory('Recommended');
                                        setShowMoreMenu(false);
                                    }}
                                    className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[#16151f]"
                                >
                                    Show Recommended Extensions
                                </button>
                                <div className="my-1 border-t border-[rgba(22,21,40,0.06)]" />
                                <button
                                    onClick={async () => {
                                        setShowMoreMenu(false);
                                        const res = await api?.extensions?.installVsix?.();
                                        if (res?.success) {
                                            await loadExtensions();
                                            setFilterCategory('Installed');
                                            onExtensionStateChanged?.();
                                        }
                                    }}
                                    className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[#16151f]"
                                >
                                    Install from Local .vsix...
                                </button>
                                <button
                                    onClick={async () => {
                                        setShowMoreMenu(false);
                                        const url = window.prompt('Enter .vsix download URL:');
                                        if (url && api?.extensions?.installVsix) {
                                            const res = await api.extensions.installVsix({ vsixUrl: url.trim() });
                                            if (res?.success) {
                                                await loadExtensions();
                                                setFilterCategory('Installed');
                                                onExtensionStateChanged?.();
                                            }
                                        }
                                    }}
                                    className="w-full text-left px-3 py-1.5 hover:bg-black/[0.05] text-[#16151f]"
                                >
                                    Install from VSIX URL...
                                </button>
                            </div>
                        )}
                    </div>
                </div>

                {/* Subtitle matching Antigravity IDE */}
                <p className="text-[10px] text-[#8a879c] leading-tight">
                    By default, Neural IDE uses Open VSX as a marketplace. This can be configured in settings.
                </p>

                {/* Search Input Box */}
                <div className="relative">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[#8a879c]" />
                    <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search Extensions in Marketplace..."
                        className="w-full pl-8 pr-7 py-1.5 text-xs rounded-xl bg-white/80 border border-[rgba(22,21,40,0.1)] focus:border-[#7c5cff] focus:ring-2 focus:ring-[#7c5cff]/20 outline-none text-[#16151f] placeholder:text-[#8a879c] transition-all font-mono"
                    />
                    {isSearching ? (
                        <Loader2 className="absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[#7c5cff] animate-spin" />
                    ) : searchQuery ? (
                        <button
                            onClick={() => setSearchQuery('')}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#8a879c] hover:text-[#16151f]"
                            title="Clear search"
                        >
                            <X size={12} />
                        </button>
                    ) : null}
                </div>

                {/* Category Filter Pills */}
                <div className="flex items-center gap-1 overflow-x-auto no-scrollbar pb-0.5">
                    {(['All', 'Installed', 'Recommended', 'Themes', 'Linters'] as const).map((cat) => (
                        <button
                            key={cat}
                            onClick={() => setFilterCategory(cat)}
                            className={`px-2 py-0.5 text-[11px] font-medium rounded-lg shrink-0 transition-all ${filterCategory === cat
                                ? 'bg-[#7c5cff]/15 text-[#5838d6] shadow-sm font-semibold'
                                : 'text-[#6d6b80] hover:text-[#16151f] hover:bg-black/[0.04]'
                                }`}
                        >
                            {cat}
                            {cat === 'Installed' && (
                                <span className="ml-1 px-1.5 py-0.2 rounded-full text-[9px] bg-white/80 border border-[rgba(22,21,40,0.08)] font-mono">
                                    {installedCount}
                                </span>
                            )}
                        </button>
                    ))}
                </div>
            </div>

            {/* ================= EXTENSION CARDS LIST ================= */}
            <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
                {searchQuery.trim() && (
                    <div className="px-1 text-[10px] text-[#8a879c] font-mono flex items-center justify-between">
                        <span>
                            {isSearching
                                ? 'Searching Open VSX Marketplace...'
                                : `${filteredExtensions.length} results for "${searchQuery}"`}
                        </span>
                        {!isSearching && (
                            <span className="text-[#0284c7] bg-[#0284c7]/10 px-1.5 py-0.2 rounded">
                                Open VSX Live
                            </span>
                        )}
                    </div>
                )}

                {filteredExtensions.map((ext) => {
                    const isBusy = loadingId === ext.id;
                    const hasValidImg =
                        ext.icon &&
                        (ext.icon.startsWith('http://') || ext.icon.startsWith('https://')) &&
                        !imgErrors[ext.id];

                    return (
                        <div
                            key={ext.id}
                            className={`group relative p-3 rounded-2xl border transition-all ${ext.installed && ext.enabled
                                ? 'bg-white/85 border-[rgba(22,21,40,0.1)] shadow-sm'
                                : 'bg-white/50 border-[rgba(22,21,40,0.06)] hover:bg-white/75 hover:border-[rgba(22,21,40,0.12)]'
                                }`}
                        >
                            <div className="flex items-start gap-3">
                                {/* Extension Icon Badge */}
                                <div
                                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border overflow-hidden ${ext.installed && ext.enabled
                                        ? 'bg-[#7c5cff]/10 border-[#7c5cff]/25'
                                        : 'bg-black/[0.03] border-[rgba(22,21,40,0.08)]'
                                        }`}
                                >
                                    {hasValidImg ? (
                                        <img
                                            src={ext.icon}
                                            alt={ext.displayName}
                                            className="w-full h-full object-contain p-1"
                                            onError={() =>
                                                setImgErrors((prev) => ({ ...prev, [ext.id]: true }))
                                            }
                                        />
                                    ) : (
                                        renderExtensionIcon(ext.icon, ext.installed, ext.enabled)
                                    )}
                                </div>

                                {/* Text & Metadata */}
                                <div className="flex-1 min-w-0">
                                    <div className="flex items-start justify-between gap-1.5">
                                        <h4 className="text-xs font-semibold text-[#16151f] truncate leading-tight">
                                            {ext.displayName}
                                        </h4>
                                        <div className="flex items-center gap-1 shrink-0 text-[10px] text-[#8a879c] font-mono">
                                            <Download className="w-3 h-3 text-[#6d6b80]" />
                                            <span>{formatDownloads(ext.downloads)}</span>
                                        </div>
                                    </div>

                                    {/* Description */}
                                    <p className="text-[11px] text-[#6d6b80] mt-1 line-clamp-2 leading-relaxed">
                                        {ext.description}
                                    </p>

                                    {/* Publisher & Stats */}
                                    <div className="flex items-center justify-between gap-2 mt-2 pt-1 border-t border-[rgba(22,21,40,0.04)]">
                                        <div className="flex items-center gap-1.5 text-[10px] text-[#8a879c] font-mono truncate">
                                            <span className="text-[#0284c7] font-medium truncate">
                                                {ext.publisher}
                                            </span>
                                            <span>•</span>
                                            <span className="flex items-center gap-0.5 text-amber-600 font-semibold">
                                                <Star className="w-3 h-3 fill-amber-500 text-amber-500" />
                                                {ext.rating ? ext.rating.toFixed(1) : '4.8'}
                                            </span>
                                        </div>

                                        {/* Action Button */}
                                        <div className="shrink-0 flex items-center gap-1">
                                            {onOpenGitGraph &&
                                                (ext.id.toLowerCase().includes('graph') ||
                                                    ext.name.toLowerCase().includes('graph')) && (
                                                    <button
                                                        onClick={onOpenGitGraph}
                                                        className="px-2 py-0.5 text-[10px] font-semibold rounded-md bg-[#5838d6]/10 hover:bg-[#5838d6]/20 text-[#5838d6] border border-[#5838d6]/20 transition-colors flex items-center gap-1"
                                                        title="Open Git Graph View"
                                                    >
                                                        <GitBranch size={10} />
                                                        <span>View Graph</span>
                                                    </button>
                                                )}
                                            {ext.installed ? (
                                                <>
                                                    <button
                                                        disabled={isBusy}
                                                        onClick={() => handleToggle(ext)}
                                                        className={`px-2 py-0.5 text-[10px] font-medium rounded-md border transition-all flex items-center gap-1 ${ext.enabled
                                                            ? 'bg-amber-50 border-amber-200 text-amber-800 hover:bg-amber-100'
                                                            : 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                                                            }`}
                                                    >
                                                        <Power className="w-2.5 h-2.5" />
                                                        {ext.enabled ? 'Disable' : 'Enable'}
                                                    </button>
                                                    <button
                                                        disabled={isBusy}
                                                        onClick={() => handleUninstall(ext)}
                                                        title="Uninstall extension"
                                                        className="p-1 rounded-md text-[#8a879c] hover:text-rose-600 hover:bg-rose-50 transition-colors"
                                                    >
                                                        <Trash2 className="w-3 h-3" />
                                                    </button>
                                                </>
                                            ) : (
                                                <button
                                                    disabled={isBusy}
                                                    onClick={() => handleInstall(ext)}
                                                    className="h-6 px-3 rounded-md bg-[#0284c7] hover:bg-[#0369a1] text-white text-[11px] font-semibold flex items-center gap-1 shadow-2xs transition-colors disabled:opacity-50"
                                                    title={`Install ${ext.displayName}`}
                                                >
                                                    {isBusy ? (
                                                        <Loader2 className="w-3 h-3 animate-spin" />
                                                    ) : (
                                                        <Download className="w-3 h-3" />
                                                    )}
                                                    <span>{isBusy ? 'Installing...' : 'Install'}</span>
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    );
                })}

                {filteredExtensions.length === 0 && !isSearching && (
                    <div className="flex flex-col items-center justify-center py-12 text-center px-4">
                        <Package className="w-8 h-8 text-[#8a879c]/50 mb-2" />
                        <h5 className="text-xs font-semibold text-[#16151f]">No extensions found</h5>
                        <p className="text-[11px] text-[#6d6b80] mt-1 max-w-[220px]">
                            Try searching with another keyword (e.g. "graph", "python", "git") or switch the category filter to "All".
                        </p>
                    </div>
                )}
            </div>
        </div>
    );
}
