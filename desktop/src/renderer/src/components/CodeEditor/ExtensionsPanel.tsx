import React, { useState, useEffect, useMemo, useCallback } from 'react';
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
    ShieldCheck
} from 'lucide-react';
import type { ExtensionItem } from '../../types/electron';
import { api } from '../../lib/api';

interface ExtensionsPanelProps {
    rootPath: string | null;
    onExtensionStateChanged?: () => void;
}

// Icon mapper for extension visual badges
function renderExtensionIcon(iconName?: string, installed?: boolean, enabled?: boolean) {
    const className = `w-4 h-4 ${
        installed && enabled ? 'text-[#5838d6]' : 'text-[#6d6b80]'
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

export function ExtensionsPanel({ rootPath, onExtensionStateChanged }: ExtensionsPanelProps) {
    const [extensions, setExtensions] = useState<ExtensionItem[]>([]);
    const [searchQuery, setSearchQuery] = useState('');
    const [filterCategory, setFilterCategory] = useState<'All' | 'Installed' | 'Recommended' | 'Themes' | 'Linters' | 'Formatters'>('All');
    const [loadingId, setLoadingId] = useState<string | null>(null);

    // Fetch extensions from IPC or fallback
    const loadExtensions = useCallback(async () => {
        try {
            if (api?.extensions?.list) {
                const list = await api.extensions.list(rootPath || undefined);
                if (Array.isArray(list) && list.length > 0) {
                    setExtensions(list);
                    return;
                }
            }
        } catch (err) {
            console.warn('[extensions] Failed to query extensions IPC:', err);
        }
    }, [rootPath]);

    useEffect(() => {
        loadExtensions();
    }, [loadExtensions]);

    const handleInstall = async (ext: ExtensionItem) => {
        setLoadingId(ext.id);
        try {
            if (api?.extensions?.install) {
                await api.extensions.install(ext.id);
            }
            setExtensions(prev =>
                prev.map(e => e.id === ext.id ? { ...e, installed: true, enabled: true } : e)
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
            setExtensions(prev =>
                prev.map(e => e.id === ext.id ? { ...e, installed: false, enabled: false } : e)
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
            setExtensions(prev =>
                prev.map(e => e.id === ext.id ? { ...e, enabled: nextEnabled } : e)
            );
            onExtensionStateChanged?.();
        } catch (err) {
            console.error('Failed to toggle extension:', err);
        } finally {
            setLoadingId(null);
        }
    };

    const filteredExtensions = useMemo(() => {
        const q = searchQuery.toLowerCase().trim();
        return extensions.filter(ext => {
            // Category tab filter
            if (filterCategory === 'Installed' && !ext.installed) return false;
            if (filterCategory === 'Recommended' && ext.installed) return false;
            if (filterCategory === 'Themes' && ext.category !== 'Themes') return false;
            if (filterCategory === 'Linters' && ext.category !== 'Linters') return false;
            if (filterCategory === 'Formatters' && ext.category !== 'Formatters') return false;

            // Search query filter
            if (!q) return true;
            return (
                ext.name.toLowerCase().includes(q) ||
                ext.displayName.toLowerCase().includes(q) ||
                ext.publisher.toLowerCase().includes(q) ||
                ext.description.toLowerCase().includes(q) ||
                ext.category.toLowerCase().includes(q)
            );
        });
    }, [extensions, searchQuery, filterCategory]);

    const installedCount = useMemo(() => extensions.filter(e => e.installed).length, [extensions]);

    return (
        <div className="flex-1 flex flex-col h-full bg-transparent overflow-hidden select-none">
            {/* Header / Search Rail */}
            <div className="p-3 border-b border-[rgba(22,21,40,0.08)] bg-white/40 backdrop-blur-md shrink-0">
                <div className="relative">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[#8a879c]" />
                    <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search extensions and themes..."
                        className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl bg-white/80 border border-[rgba(22,21,40,0.1)] focus:border-[#7c5cff] focus:ring-2 focus:ring-[#7c5cff]/20 outline-none text-[#16151f] placeholder:text-[#8a879c] transition-all"
                    />
                </div>

                {/* Filter Pills */}
                <div className="flex items-center gap-1 mt-2.5 overflow-x-auto no-scrollbar pb-0.5">
                    {(['All', 'Installed', 'Recommended', 'Themes', 'Linters'] as const).map((cat) => (
                        <button
                            key={cat}
                            onClick={() => setFilterCategory(cat)}
                            className={`px-2.5 py-1 text-[11px] font-medium rounded-lg shrink-0 transition-all ${
                                filterCategory === cat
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

            {/* Extension Cards List */}
            <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
                {filteredExtensions.map((ext) => {
                    const isBusy = loadingId === ext.id;
                    return (
                        <div
                            key={ext.id}
                            className={`group relative p-3 rounded-2xl border transition-all ${
                                ext.installed && ext.enabled
                                    ? 'bg-white/85 border-[rgba(22,21,40,0.1)] shadow-sm'
                                    : 'bg-white/50 border-[rgba(22,21,40,0.06)] hover:bg-white/75 hover:border-[rgba(22,21,40,0.12)]'
                            }`}
                        >
                            <div className="flex items-start gap-3">
                                {/* Icon Badge */}
                                <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
                                    ext.installed && ext.enabled
                                        ? 'bg-[#7c5cff]/10 border-[#7c5cff]/25'
                                        : 'bg-black/[0.03] border-[rgba(22,21,40,0.08)]'
                                }`}>
                                    {renderExtensionIcon(ext.icon, ext.installed, ext.enabled)}
                                </div>

                                {/* Text & Metadata */}
                                <div className="flex-1 min-w-0">
                                    <div className="flex items-center justify-between gap-1.5">
                                        <h4 className="text-xs font-semibold text-[#16151f] truncate leading-tight">
                                            {ext.displayName}
                                        </h4>
                                        <span className="text-[10px] text-[#8a879c] font-mono shrink-0">
                                            v{ext.version}
                                        </span>
                                    </div>

                                    <div className="flex items-center gap-1.5 mt-0.5">
                                        <span className="text-[11px] text-[#6d6b80] font-medium truncate">
                                            {ext.publisher}
                                        </span>
                                        <span className="text-[9px] text-[#8a879c]">•</span>
                                        <span className="text-[10px] text-[#8a879c] px-1.5 py-0.2 rounded bg-black/[0.04]">
                                            {ext.category}
                                        </span>
                                    </div>

                                    <p className="text-[11px] text-[#6d6b80] mt-1.5 line-clamp-2 leading-relaxed">
                                        {ext.description}
                                    </p>

                                    {/* Stats (Downloads & Ratings) */}
                                    <div className="flex items-center gap-3 mt-2 text-[10px] text-[#8a879c] font-mono">
                                        <span className="flex items-center gap-1">
                                            <Download className="w-3 h-3 text-[#6d6b80]" />
                                            {formatDownloads(ext.downloads)}
                                        </span>
                                        <span className="flex items-center gap-1 text-amber-600 font-semibold">
                                            <Star className="w-3 h-3 fill-amber-500 text-amber-500" />
                                            {ext.rating.toFixed(1)}
                                        </span>
                                        {ext.contributes?.commands && ext.contributes.commands.length > 0 && (
                                            <span className="text-[#5838d6] bg-[#7c5cff]/10 px-1.5 py-0.2 rounded text-[9px]">
                                                {ext.contributes.commands.length} cmd{ext.contributes.commands.length > 1 ? 's' : ''}
                                            </span>
                                        )}
                                    </div>
                                </div>
                            </div>

                            {/* Actions Rail */}
                            <div className="mt-2.5 pt-2 border-t border-[rgba(22,21,40,0.06)] flex items-center justify-between">
                                <div className="flex items-center gap-1.5">
                                    {ext.installed ? (
                                        <>
                                            <button
                                                disabled={isBusy}
                                                onClick={() => handleToggle(ext)}
                                                className={`px-2.5 py-1 text-[11px] font-medium rounded-lg border transition-all flex items-center gap-1 ${
                                                    ext.enabled
                                                        ? 'bg-amber-50 border-amber-200 text-amber-800 hover:bg-amber-100'
                                                        : 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                                                }`}
                                            >
                                                <Power className="w-3 h-3" />
                                                {ext.enabled ? 'Disable' : 'Enable'}
                                            </button>

                                            <button
                                                disabled={isBusy}
                                                onClick={() => handleUninstall(ext)}
                                                title="Uninstall extension"
                                                className="p-1 rounded-lg text-[#8a879c] hover:text-rose-600 hover:bg-rose-50 transition-colors"
                                            >
                                                <Trash2 className="w-3.5 h-3.5" />
                                            </button>
                                        </>
                                    ) : (
                                        <button
                                            disabled={isBusy}
                                            onClick={() => handleInstall(ext)}
                                            className="px-3 py-1 text-[11px] font-semibold rounded-lg bg-[#5838d6] hover:bg-[#7c5cff] text-white shadow-sm transition-all flex items-center gap-1"
                                        >
                                            <Download className="w-3 h-3" />
                                            Install
                                        </button>
                                    )}
                                </div>

                                <div className="text-[10px] text-[#8a879c] flex items-center gap-1">
                                    {ext.installed && ext.enabled && (
                                        <span className="flex items-center gap-1 text-emerald-700 font-medium">
                                            <ShieldCheck className="w-3 h-3 text-emerald-600" />
                                            Active
                                        </span>
                                    )}
                                    {ext.installed && !ext.enabled && (
                                        <span className="text-amber-700 font-medium">
                                            Disabled
                                        </span>
                                    )}
                                </div>
                            </div>
                        </div>
                    );
                })}

                {filteredExtensions.length === 0 && (
                    <div className="flex flex-col items-center justify-center py-12 text-center px-4">
                        <Package className="w-8 h-8 text-[#8a879c]/50 mb-2" />
                        <h5 className="text-xs font-semibold text-[#16151f]">No extensions found</h5>
                        <p className="text-[11px] text-[#6d6b80] mt-1 max-w-[200px]">
                            Try searching with another keyword or select the "All" category filter.
                        </p>
                    </div>
                )}
            </div>
        </div>
    );
}
