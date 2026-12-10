import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
    Blocks,
    CheckCircle2,
    Download,
    Plus,
    RefreshCw,
    Search,
    ShieldCheck,
    Trash2,
    Webhook,
    AlertCircle,
    FileCode2,
} from 'lucide-react';
import type {
    HookExecutionRecord,
    LifecycleHookRule,
    McpRegistryEntry,
    ShilpiPluginManifest,
} from '../../types/electron';

interface PluginsRegistryTabProps {
    workspaceRoot?: string | null;
    inputCls: string;
    onChanged?: () => void;
}

const ToggleSwitch: React.FC<{ checked: boolean; onClick: () => void }> = ({ checked, onClick }) => (
    <button
        type="button"
        onClick={onClick}
        className={`w-9 h-5 rounded-full transition-colors relative shrink-0 ${
            checked ? 'bg-[#7c5cff]' : 'bg-[rgba(22,21,40,0.2)] dark:bg-[rgba(255,255,255,0.2)]'
        }`}
    >
        <div
            className={`w-3.5 h-3.5 rounded-full bg-white transition-transform absolute top-[3px] ${
                checked ? 'left-5' : 'left-1'
            }`}
        />
    </button>
);

export const PluginsRegistryTab: React.FC<PluginsRegistryTabProps> = ({
    workspaceRoot,
    inputCls,
    onChanged,
}) => {
    const [subTab, setSubTab] = useState<'plugins' | 'registry' | 'hooks'>('plugins');
    const [plugins, setPlugins] = useState<ShilpiPluginManifest[]>([]);
    const [mcpRegistry, setMcpRegistry] = useState<McpRegistryEntry[]>([]);
    const [hooks, setHooks] = useState<LifecycleHookRule[]>([]);
    const [hookHistory, setHookHistory] = useState<HookExecutionRecord[]>([]);
    const [loading, setLoading] = useState(false);
    const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);

    // Search/filter for MCP registry & Plugins
    const [searchQuery, setSearchQuery] = useState('');
    const [regCategory, setRegCategory] = useState<string>('All');
    const [envDrafts, setEnvDrafts] = useState<Record<string, Record<string, string>>>({});
    const [installScope, setInstallScope] = useState<'global' | 'workspace'>('global');

    // Import custom JSON plugin modal/drawer
    const [showImportManifest, setShowImportManifest] = useState(false);
    const [customManifestJson, setCustomManifestJson] = useState('');

    // Hook creator + JSON raw editor
    const [showHookForm, setShowHookForm] = useState(false);
    const [hookName, setHookName] = useState('');
    const [hookEvent, setHookEvent] = useState<LifecycleHookRule['event']>('PreToolUse');
    const [hookMatcher, setHookMatcher] = useState('*');
    const [hookCommand, setHookCommand] = useState('');
    const [hookBlockOnNonZero, setHookBlockOnNonZero] = useState(true);
    const [showRawHooksJson, setShowRawHooksJson] = useState(false);
    const [rawHooksJson, setRawHooksJson] = useState('');

    const refresh = useCallback(async () => {
        const plugs = window.electronAPI?.plugins;
        const hooksApi = window.electronAPI?.hooks;
        setLoading(true);
        try {
            const [cat, hList, hHist] = await Promise.all([
                plugs ? plugs.catalog() : Promise.resolve({ plugins: [], mcpRegistry: [], installed: [] }),
                hooksApi ? hooksApi.list(workspaceRoot) : Promise.resolve([]),
                hooksApi ? hooksApi.history(30) : Promise.resolve([]),
            ]);
            setPlugins(cat.plugins || []);
            setMcpRegistry(cat.mcpRegistry || []);
            setHooks(hList || []);
            setHookHistory(hHist || []);
            if (hooksApi) {
                const exp = await hooksApi.exportJson({
                    scope: workspaceRoot ? 'workspace' : 'global',
                    workspaceRoot,
                });
                setRawHooksJson(exp);
            }
        } finally {
            setLoading(false);
        }
    }, [workspaceRoot]);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    const flash = (ok: boolean, text: string) => {
        setStatusMsg({ ok, text });
        setTimeout(() => setStatusMsg(null), 3500);
    };

    const categories = useMemo(
        () => ['All', ...Array.from(new Set(mcpRegistry.map((e) => e.category)))],
        [mcpRegistry]
    );

    const filteredRegistry = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return mcpRegistry.filter((entry) => {
            if (regCategory !== 'All' && entry.category !== regCategory) return false;
            if (!q) return true;
            return (
                entry.name.toLowerCase().includes(q) ||
                entry.description.toLowerCase().includes(q) ||
                entry.category.toLowerCase().includes(q)
            );
        });
    }, [mcpRegistry, regCategory, searchQuery]);

    const filteredPlugins = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return plugins;
        return plugins.filter(
            (p) =>
                p.name.toLowerCase().includes(q) ||
                p.description.toLowerCase().includes(q) ||
                p.category.toLowerCase().includes(q)
        );
    }, [plugins, searchQuery]);

    const handleInstallPlugin = async (manifest: ShilpiPluginManifest) => {
        const api = window.electronAPI?.plugins;
        if (!api) return;
        const res = await api.install({
            manifest,
            scope: installScope === 'workspace' && workspaceRoot ? 'workspace' : 'global',
            workspaceRoot,
        });
        if (!res.ok) {
            flash(false, res.error || 'Failed to install plugin.');
            return;
        }
        flash(true, `Installed ${manifest.name} v${manifest.version} (verified).`);
        await refresh();
        onChanged?.();
    };

    const handleImportCustomPlugin = async () => {
        try {
            const parsed = JSON.parse(customManifestJson);
            await handleInstallPlugin(parsed);
            setShowImportManifest(false);
            setCustomManifestJson('');
        } catch (err: any) {
            flash(false, `Invalid plugin JSON: ${err?.message || String(err)}`);
        }
    };

    const handleInstallMcpEntry = async (entry: McpRegistryEntry) => {
        const api = window.electronAPI?.plugins;
        if (!api) return;
        const envOverrides = envDrafts[entry.id] || {};
        await api.installMcpFromRegistry({
            entryId: entry.id,
            scope: installScope === 'workspace' && workspaceRoot ? 'workspace' : 'global',
            workspaceRoot,
            envOverrides,
        });
        flash(true, `Added "${entry.name}" MCP server. Open Protocols tab to inspect or connect.`);
        onChanged?.();
    };

    const handleSaveHook = async () => {
        const api = window.electronAPI?.hooks;
        if (!api || !hookName.trim() || !hookCommand.trim()) {
            flash(false, 'Hook name and command are required.');
            return;
        }
        await api.save({
            name: hookName.trim(),
            event: hookEvent,
            matcher: hookMatcher.trim() || '*',
            command: hookCommand.trim(),
            scope: installScope === 'workspace' && workspaceRoot ? 'workspace' : 'global',
            workspaceRoot,
            blockOnNonZero: hookBlockOnNonZero,
            enabled: true,
        });
        setShowHookForm(false);
        setHookName('');
        setHookCommand('');
        flash(true, 'Lifecycle hook saved.');
        await refresh();
    };

    const handleSaveRawHooksJson = async () => {
        const api = window.electronAPI?.hooks;
        if (!api) return;
        try {
            await api.importJson({
                rawJson: rawHooksJson,
                scope: workspaceRoot ? 'workspace' : 'global',
                workspaceRoot,
            });
            setShowRawHooksJson(false);
            flash(true, 'Imported hooks.json cleanly.');
            await refresh();
        } catch (err: any) {
            flash(false, `JSON error: ${err?.message || String(err)}`);
        }
    };

    return (
        <div className="space-y-4">
            {statusMsg && (
                <div
                    className={`px-3 py-2 rounded-xl text-xs flex items-center gap-1.5 ${
                        statusMsg.ok
                            ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                            : 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                    }`}
                >
                    {statusMsg.ok ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />}
                    <span>{statusMsg.text}</span>
                </div>
            )}

            {/* Sub-tab header */}
            <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1 p-1 rounded-xl bg-black/[0.04] dark:bg-white/[0.05] text-xs">
                    <button
                        type="button"
                        onClick={() => setSubTab('plugins')}
                        className={`px-3 py-1 rounded-lg font-medium flex items-center gap-1.5 ${
                            subTab === 'plugins'
                                ? 'bg-white dark:bg-[#191826] text-[#5838d6] dark:text-[#a78bfa] shadow-xs'
                                : 'text-[#6d6b80]'
                        }`}
                    >
                        <Blocks size={12} />
                        <span>Plugin Bundles ({plugins.length})</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setSubTab('registry')}
                        className={`px-3 py-1 rounded-lg font-medium flex items-center gap-1.5 ${
                            subTab === 'registry'
                                ? 'bg-white dark:bg-[#191826] text-[#5838d6] dark:text-[#a78bfa] shadow-xs'
                                : 'text-[#6d6b80]'
                        }`}
                    >
                        <Download size={12} />
                        <span>MCP Registry ({mcpRegistry.length})</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setSubTab('hooks')}
                        className={`px-3 py-1 rounded-lg font-medium flex items-center gap-1.5 ${
                            subTab === 'hooks'
                                ? 'bg-white dark:bg-[#191826] text-[#5838d6] dark:text-[#a78bfa] shadow-xs'
                                : 'text-[#6d6b80]'
                        }`}
                    >
                        <Webhook size={12} />
                        <span>Lifecycle Hooks ({hooks.length})</span>
                    </button>
                </div>

                <div className="flex items-center gap-2 text-[11px]">
                    {workspaceRoot && (
                        <select
                            value={installScope}
                            onChange={(e) => setInstallScope(e.target.value as any)}
                            className="px-2 py-1 rounded-lg border border-[rgba(22,21,40,0.1)] dark:border-white/10 bg-white dark:bg-[#191826] text-[#16151f] dark:text-[#f3f2f8]"
                        >
                            <option value="global">Global Scope</option>
                            <option value="workspace">Workspace Scope</option>
                        </select>
                    )}
                    <button
                        type="button"
                        onClick={() => void refresh()}
                        className="p-1.5 rounded-lg border border-[rgba(22,21,40,0.1)] dark:border-white/10 text-[#6d6b80] hover:text-[#16151f] dark:hover:text-white"
                        title="Refresh"
                    >
                        <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
                    </button>
                </div>
            </div>

            {subTab !== 'hooks' && (
                <div className="flex items-center gap-2">
                    <div className="flex-1 flex items-center gap-2 px-2.5 py-1.5 rounded-xl border border-[rgba(22,21,40,0.1)] dark:border-white/10 bg-white dark:bg-[#191826]">
                        <Search size={13} className="text-[#6d6b80]" />
                        <input
                            type="text"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder={
                                subTab === 'plugins'
                                    ? 'Search plugin bundles (skills, rules, hooks, MCP)...'
                                    : 'Search official & community MCP servers...'
                            }
                            className="w-full bg-transparent text-xs text-[#16151f] dark:text-[#f3f2f8] focus:outline-none"
                        />
                    </div>
                    {subTab === 'plugins' && (
                        <button
                            type="button"
                            onClick={() => setShowImportManifest((v) => !v)}
                            className="px-3 py-1.5 rounded-xl border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-xs font-medium hover:border-[#7c5cff] flex items-center gap-1 shrink-0"
                        >
                            <Plus size={12} />
                            <span>Import Manifest JSON</span>
                        </button>
                    )}
                </div>
            )}

            {/* PLUGIN BUNDLES */}
            {subTab === 'plugins' && (
                <div className="space-y-3">
                    {showImportManifest && (
                        <div className="rounded-2xl border border-[#7c5cff]/35 bg-[#7c5cff]/[0.04] p-3.5 space-y-2 text-xs">
                            <div className="font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                                Install Custom Plugin Bundle Manifest (SHA-256 / Ed25519 verified)
                            </div>
                            <textarea
                                rows={6}
                                value={customManifestJson}
                                onChange={(e) => setCustomManifestJson(e.target.value)}
                                placeholder='{"id":"my-pack","name":"My Bundle","version":"1.0.0","author":"Me","category":"Custom","description":"...","rules":[],"skills":[],"hooks":[],"mcpServers":[]}'
                                className={inputCls}
                            />
                            <div className="flex justify-end gap-2">
                                <button
                                    type="button"
                                    onClick={() => setShowImportManifest(false)}
                                    className="px-3 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    onClick={() => void handleImportCustomPlugin()}
                                    className="px-3.5 py-1 rounded-lg bg-[#5838d6] text-white font-medium"
                                >
                                    Verify &amp; Install
                                </button>
                            </div>
                        </div>
                    )}

                    {filteredPlugins.map((plugin) => {
                        const inst = plugin.installed;
                        return (
                            <div
                                key={plugin.id}
                                className="rounded-2xl border border-[rgba(22,21,40,0.09)] dark:border-white/[0.08] bg-white dark:bg-[#191826] p-4 flex items-start justify-between gap-3 text-xs"
                            >
                                <div className="space-y-1 min-w-0">
                                    <div className="flex items-center gap-2 flex-wrap">
                                        <span className="font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                                            {plugin.name}
                                        </span>
                                        <span className="px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.07] font-mono text-[10px]">
                                            v{plugin.version}
                                        </span>
                                        {plugin.verified && (
                                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-mono flex items-center gap-1">
                                                <ShieldCheck size={10} />
                                                <span>SHA-256 Verified</span>
                                            </span>
                                        )}
                                        <span className="text-[10.5px] text-[#6d6b80]">by {plugin.author}</span>
                                    </div>
                                    <p className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                                        {plugin.description}
                                    </p>
                                    <div className="flex items-center gap-2 text-[10px] font-mono text-[#6d6b80] pt-1">
                                        {(plugin.skills?.length || 0) > 0 && (
                                            <span>{plugin.skills!.length} skill(s)</span>
                                        )}
                                        {(plugin.rules?.length || 0) > 0 && (
                                            <span>· {plugin.rules!.length} rule(s)</span>
                                        )}
                                        {(plugin.hooks?.length || 0) > 0 && (
                                            <span>· {plugin.hooks!.length} hook(s)</span>
                                        )}
                                        {(plugin.mcpServers?.length || 0) > 0 && (
                                            <span>· {plugin.mcpServers!.length} MCP server(s)</span>
                                        )}
                                    </div>
                                </div>

                                <div className="flex items-center gap-2 shrink-0">
                                    {inst ? (
                                        <>
                                            <ToggleSwitch
                                                checked={inst.enabled}
                                                onClick={async () => {
                                                    await window.electronAPI?.plugins?.toggle({
                                                        id: plugin.id,
                                                        enabled: !inst.enabled,
                                                        workspaceRoot,
                                                    });
                                                    await refresh();
                                                    onChanged?.();
                                                }}
                                            />
                                            <button
                                                type="button"
                                                onClick={async () => {
                                                    await window.electronAPI?.plugins?.uninstall({
                                                        id: plugin.id,
                                                        workspaceRoot,
                                                    });
                                                    flash(true, `Uninstalled ${plugin.name}.`);
                                                    await refresh();
                                                    onChanged?.();
                                                }}
                                                title="Uninstall plugin bundle"
                                                className="p-1.5 rounded-lg text-[#6d6b80] hover:text-rose-600"
                                            >
                                                <Trash2 size={13} />
                                            </button>
                                        </>
                                    ) : (
                                        <button
                                            type="button"
                                            onClick={() => void handleInstallPlugin(plugin)}
                                            className="px-3 py-1.5 rounded-xl bg-[#5838d6] hover:bg-[#492bb8] text-white text-[11px] font-medium flex items-center gap-1"
                                        >
                                            <Download size={11} />
                                            <span>Install Bundle</span>
                                        </button>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {/* MCP REGISTRY BROWSER */}
            {subTab === 'registry' && (
                <div className="space-y-3">
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                        {categories.map((cat) => (
                            <button
                                key={cat}
                                type="button"
                                onClick={() => setRegCategory(cat)}
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap ${
                                    regCategory === cat
                                        ? 'bg-[#7c5cff] text-white'
                                        : 'bg-black/[0.04] dark:bg-white/[0.05] text-[#6d6b80]'
                                }`}
                            >
                                {cat}
                            </button>
                        ))}
                    </div>

                    <div className="grid grid-cols-1 gap-2.5">
                        {filteredRegistry.map((entry) => (
                            <div
                                key={entry.id}
                                className="rounded-2xl border border-[rgba(22,21,40,0.09)] dark:border-white/[0.08] bg-white dark:bg-[#191826] p-3.5 space-y-2 text-xs"
                            >
                                <div className="flex items-start justify-between gap-3">
                                    <div className="min-w-0">
                                        <div className="flex items-center gap-2 flex-wrap">
                                            <span className="font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                                                {entry.name}
                                            </span>
                                            <span className="px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.07] font-mono text-[10px]">
                                                {entry.category}
                                            </span>
                                            {entry.verified && (
                                                <ShieldCheck size={12} className="text-emerald-600" />
                                            )}
                                        </div>
                                        <p className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0] mt-0.5">
                                            {entry.description}
                                        </p>
                                        <div className="text-[10.5px] font-mono text-[#5838d6] dark:text-[#a78bfa] mt-1 truncate">
                                            {entry.command} {(entry.args || []).join(' ')}
                                        </div>
                                    </div>

                                    <button
                                        type="button"
                                        onClick={() => void handleInstallMcpEntry(entry)}
                                        className="px-3 py-1.5 rounded-xl bg-[#5838d6] hover:bg-[#492bb8] text-white text-[11px] font-medium flex items-center gap-1 shrink-0"
                                    >
                                        <Plus size={12} />
                                        <span>Add to MCP</span>
                                    </button>
                                </div>

                                {entry.envKeys && entry.envKeys.length > 0 && (
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                                        {entry.envKeys.map((envKey) => (
                                            <input
                                                key={envKey}
                                                type="password"
                                                value={envDrafts[entry.id]?.[envKey] || ''}
                                                onChange={(e) =>
                                                    setEnvDrafts((prev) => ({
                                                        ...prev,
                                                        [entry.id]: {
                                                            ...(prev[entry.id] || {}),
                                                            [envKey]: e.target.value,
                                                        },
                                                    }))
                                                }
                                                placeholder={`${envKey} (optional)`}
                                                className={inputCls}
                                            />
                                        ))}
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* LIFECYCLE HOOKS */}
            {subTab === 'hooks' && (
                <div className="space-y-3 text-xs">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                        <p className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                            Run shell scripts on <code className="font-mono">PreToolUse</code> (can block or return{' '}
                            <code className="font-mono">{`{"updatedArgs":{...}}`}</code>), <code className="font-mono">PostToolUse</code>,{' '}
                            <code className="font-mono">OnStop</code>, and <code className="font-mono">OnError</code>.
                        </p>
                        <div className="flex items-center gap-1.5">
                            <button
                                type="button"
                                onClick={() => setShowRawHooksJson((v) => !v)}
                                className="px-2.5 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px] flex items-center gap-1"
                            >
                                <FileCode2 size={12} />
                                <span>Edit hooks.json</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => setShowHookForm((v) => !v)}
                                className="px-3 py-1 rounded-lg bg-[#5838d6] text-white text-[11px] font-medium flex items-center gap-1"
                            >
                                <Plus size={12} />
                                <span>New Hook</span>
                            </button>
                        </div>
                    </div>

                    {showRawHooksJson && (
                        <div className="rounded-2xl border border-[#7c5cff]/35 bg-[#7c5cff]/[0.04] p-3.5 space-y-2">
                            <div className="font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                                Raw JSON ({workspaceRoot ? '.agents/hooks.json' : 'Global hooks.json'})
                            </div>
                            <textarea
                                rows={7}
                                value={rawHooksJson}
                                onChange={(e) => setRawHooksJson(e.target.value)}
                                className={inputCls}
                            />
                            <div className="flex justify-end gap-2">
                                <button
                                    type="button"
                                    onClick={() => setShowRawHooksJson(false)}
                                    className="px-3 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    onClick={() => void handleSaveRawHooksJson()}
                                    className="px-3.5 py-1 rounded-lg bg-[#5838d6] text-white font-medium"
                                >
                                    Apply hooks.json
                                </button>
                            </div>
                        </div>
                    )}

                    {showHookForm && (
                        <div className="rounded-2xl border border-[#7c5cff]/35 bg-[#7c5cff]/[0.04] p-3.5 space-y-2.5">
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                <input
                                    type="text"
                                    value={hookName}
                                    onChange={(e) => setHookName(e.target.value)}
                                    placeholder="Hook Name (e.g. Block rm)"
                                    className={inputCls}
                                />
                                <select
                                    value={hookEvent}
                                    onChange={(e) => setHookEvent(e.target.value as any)}
                                    className={inputCls}
                                >
                                    <option value="PreToolUse">PreToolUse</option>
                                    <option value="PostToolUse">PostToolUse</option>
                                    <option value="OnStop">OnStop</option>
                                    <option value="OnError">OnError</option>
                                </select>
                                <input
                                    type="text"
                                    value={hookMatcher}
                                    onChange={(e) => setHookMatcher(e.target.value)}
                                    placeholder="Tool regex/matcher (e.g. run_command|*)"
                                    className={inputCls}
                                />
                            </div>
                            <input
                                type="text"
                                value={hookCommand}
                                onChange={(e) => setHookCommand(e.target.value)}
                                placeholder="Shell command (receives JSON payload on stdin)"
                                className={inputCls}
                            />
                            <div className="flex items-center justify-between">
                                <label className="flex items-center gap-2 text-[11px] text-[#6d6b80]">
                                    <input
                                        type="checkbox"
                                        checked={hookBlockOnNonZero}
                                        onChange={(e) => setHookBlockOnNonZero(e.target.checked)}
                                    />
                                    <span>Block PreToolUse if hook exits non-zero</span>
                                </label>
                                <div className="flex gap-2">
                                    <button
                                        type="button"
                                        onClick={() => setShowHookForm(false)}
                                        className="px-3 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => void handleSaveHook()}
                                        className="px-3.5 py-1 rounded-lg bg-[#5838d6] text-white font-medium"
                                    >
                                        Save Hook
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}

                    <div className="space-y-2">
                        {hooks.map((h) => (
                            <div
                                key={h.id}
                                className="rounded-2xl border border-[rgba(22,21,40,0.09)] dark:border-white/[0.08] bg-white dark:bg-[#191826] p-3 flex items-center justify-between gap-3"
                            >
                                <div className="min-w-0">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="font-semibold text-[#16151f] dark:text-[#f3f2f8]">{h.name}</span>
                                        <span className="px-1.5 py-0.5 rounded bg-[#7c5cff]/15 text-[#5838d6] dark:text-[#a78bfa] font-mono text-[10px]">
                                            {h.event}
                                        </span>
                                        <span className="px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.07] font-mono text-[10px]">
                                            {h.matcher || '*'}
                                        </span>
                                        <span className="px-1.5 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06] font-mono text-[10px] uppercase">
                                            {h.scope}
                                        </span>
                                    </div>
                                    <div className="font-mono text-[10.5px] text-[#6d6b80] mt-1 truncate">
                                        {h.command}
                                    </div>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                    <ToggleSwitch
                                        checked={h.enabled}
                                        onClick={async () => {
                                            await window.electronAPI?.hooks?.toggle({
                                                id: h.id,
                                                enabled: !h.enabled,
                                                workspaceRoot,
                                            });
                                            await refresh();
                                        }}
                                    />
                                    <button
                                        type="button"
                                        onClick={async () => {
                                            await window.electronAPI?.hooks?.delete({ id: h.id, workspaceRoot });
                                            await refresh();
                                        }}
                                        className="p-1 text-[#6d6b80] hover:text-rose-600"
                                    >
                                        <Trash2 size={13} />
                                    </button>
                                </div>
                            </div>
                        ))}
                        {hooks.length === 0 && (
                            <div className="rounded-2xl border border-dashed border-[rgba(22,21,40,0.14)] dark:border-white/10 p-4 text-center text-[#6d6b80]">
                                No lifecycle hooks configured yet.
                            </div>
                        )}
                    </div>

                    {hookHistory.length > 0 && (
                        <div className="rounded-2xl border border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] p-3 space-y-1.5">
                            <div className="font-semibold text-[11px] text-[#16151f] dark:text-[#f3f2f8]">
                                Recent Hook Executions ({hookHistory.length})
                            </div>
                            <div className="max-h-32 overflow-y-auto space-y-1 font-mono text-[10.5px]">
                                {hookHistory.slice(0, 12).map((rec) => (
                                    <div key={rec.id} className="flex items-center justify-between gap-2 text-[#6d6b80]">
                                        <span className="truncate">
                                            [{rec.event}] {rec.hookName} ({rec.tool || '-'}) -&gt;{' '}
                                            <b
                                                className={
                                                    rec.decision === 'block' || rec.decision === 'error'
                                                        ? 'text-rose-500'
                                                        : 'text-emerald-600'
                                                }
                                            >
                                                {rec.decision}
                                            </b>
                                            {rec.reason ? ` (${rec.reason})` : ''}
                                        </span>
                                        <span className="shrink-0">{rec.durationMs}ms</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};
