import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
    AlertCircle,
    ArrowDownToLine,
    CheckCircle2,
    FileCode2,
    FolderSync,
    Layers,
    RefreshCw,
    Sparkles,
    Terminal,
    Activity,
    Download,
} from 'lucide-react';
import type {
    MigrationScope,
    MigrationApplyResult,
    MigrationCandidate,
    MigrationEditorPreferences,
    MigrationScanResult,
    MigrationSourceId,
} from '../../types/electron';

interface MigrateTabProps {
    workspaceRoot?: string | null;
    inputCls?: string;
    onApplyEditorPrefs?: (prefs: MigrationEditorPreferences) => void;
}

const KIND_LABELS: Record<MigrationCandidate['kind'], string> = {
    rule: 'Rule',
    skill: 'Skill',
    mcp: 'MCP Server',
    hook: 'Hook',
    editor_settings: 'Editor Prefs',
    keybindings: 'Keybindings',
    extensions: 'Extensions',
};

const PARITY_CAPABILITIES = [
    { label: 'LSP / DAP / 3-Way Merge / Test Runner / Multi-Root', detail: 'TypeScript & stdio LSP, Debugpy & Node DAP, .code-workspace' },
    { label: 'Agent UX (@-mentions, /slash, Inline Edit, Checkpoints, Next-Edit)', detail: 'Diff previews, ghost edits, rewind snapshots' },
    { label: 'Context Engine, Rules/Skills, Knowledge, MCP & ACP', detail: 'Stdio/HTTP MCP + stdio JSON-RPC ACP agents' },
    { label: 'Artifacts, Plan Approval Gate & Inline Review Comments', detail: 'Implementation plans, walkthroughs, frame reels' },
    { label: 'SecretVault, Prompt Guard, Audit Log & Git Worktrees', detail: 'Tamper-evident hash chain + isolated parallel agents' },
    { label: 'Embedded Browser Subagent & Built-In Browser MCP Server', detail: 'DOM/network/console fencing + live takeover' },
    { label: 'Lifecycle Hooks, Ed25519 Plugins & Cron Scheduler', detail: 'PreToolUse/PostToolUse gates + background cron runs' },
    { label: 'Standalone CLIs, Python/TS SDKs & Web Remote Control', detail: 'Pairing codes, SHA-256 device tokens, SSH REPL/headless' },
];

export const MigrateTab: React.FC<MigrateTabProps> = ({ workspaceRoot, inputCls, onApplyEditorPrefs }) => {
    const [scanResult, setScanResult] = useState<MigrationScanResult | null>(null);
    const [scanning, setScanning] = useState(false);
    const [applying, setApplying] = useState(false);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [sourceFilter, setSourceFilter] = useState<'all' | MigrationSourceId>('all');
    const [scopeOverride, setScopeOverride] = useState<'auto' | MigrationScope>('auto');
    const [lastApply, setLastApply] = useState<MigrationApplyResult | null>(null);
    const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
    const [updateStatus, setUpdateStatus] = useState<{
        currentVersion: string;
        channel: 'stable' | 'beta' | 'nightly';
        rolloutBucket: number;
        lastCheck: any;
    } | null>(null);
    const [checkingUpdate, setCheckingUpdate] = useState(false);
    const [perfMetrics, setPerfMetrics] = useState<{
        startupMs: number;
        startupBudgetMs: number;
        startupWithinBudget: boolean;
        rssMb: number;
        heapUsedMb: number;
        memoryBudgetMb: number;
        memoryWithinBudget: boolean;
    } | null>(null);

    const flash = (ok: boolean, text: string) => {
        setNotice({ ok, text });
        setTimeout(() => setNotice(null), 4000);
    };

    const runScan = useCallback(async () => {
        const api = (window.electronAPI || window.api)?.migration;
        if (!api) return;
        setScanning(true);
        try {
            const res = await api.scan(workspaceRoot);
            setScanResult(res);
            const autoIds = new Set(
                (res.items || []).filter((item) => !item.alreadyImported).map((item) => item.id)
            );
            setSelectedIds(autoIds);
        } catch (err: any) {
            flash(false, err?.message || 'Failed to scan external IDE configs.');
        } finally {
            setScanning(false);
        }
    }, [workspaceRoot]);

    const loadSystemDiagnostics = useCallback(async () => {
        const sysApi = (window.electronAPI || window.api)?.system;
        if (!sysApi) return;
        try {
            const [upd, perf] = await Promise.all([
                sysApi.getUpdateStatus ? sysApi.getUpdateStatus() : Promise.resolve(null),
                sysApi.getPerfMetrics ? sysApi.getPerfMetrics() : Promise.resolve(null),
            ]);
            if (upd) setUpdateStatus(upd);
            if (perf) setPerfMetrics(perf);
        } catch {
            // non-fatal diagnostics error
        }
    }, []);

    useEffect(() => {
        void runScan();
        void loadSystemDiagnostics();
    }, [runScan, loadSystemDiagnostics]);

    const filteredItems = useMemo(() => {
        const all = scanResult?.items || [];
        if (sourceFilter === 'all') return all;
        return all.filter((i) => i.source === sourceFilter);
    }, [scanResult, sourceFilter]);

    const toggleItem = (id: string) => {
        setSelectedIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const handleImportSelected = async () => {
        const api = (window.electronAPI || window.api)?.migration;
        if (!api || selectedIds.size === 0) return;
        setApplying(true);
        try {
            const res = await api.apply({
                workspaceRoot,
                itemIds: Array.from(selectedIds),
                scopeOverride: scopeOverride === 'auto' ? undefined : scopeOverride,
            });
            setLastApply(res);
            if (onApplyEditorPrefs && res.editorPreferences && Object.keys(res.editorPreferences).length > 0) {
                onApplyEditorPrefs(res.editorPreferences);
            }
            flash(
                res.errors.length === 0,
                `Imported ${res.appliedCount} item(s)${res.errors.length ? ` with ${res.errors.length} error(s)` : ''}.`
            );
            await runScan();
        } catch (err: any) {
            flash(false, err?.message || 'Import failed.');
        } finally {
            setApplying(false);
        }
    };

    return (
        <div className="space-y-5 text-[12px] text-[#161528] dark:text-[#eef0f8]">
            {notice && (
                <div
                    className={`flex items-center gap-2 px-3 py-2 rounded-lg text-[11px] border ${
                        notice.ok
                            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                            : 'bg-red-500/10 border-red-500/30 text-red-700 dark:text-red-300'
                    }`}
                >
                    {notice.ok ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />}
                    <span>{notice.text}</span>
                </div>
            )}

            {/* Header & Scan Controls */}
            <div className="rounded-xl border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] bg-[#f7f7fc] dark:bg-[#1e1d30] p-4 space-y-3.5">
                <div className="flex items-start justify-between gap-3">
                    <div>
                        <div className="flex items-center gap-2 font-semibold text-[13px]">
                            <FolderSync size={14} className="text-[#7c5cff]" />
                            <span>Import Settings, Rules, MCP &amp; Hooks</span>
                        </div>
                        <p className="text-[11px] text-[#5e5d74] dark:text-[#9896b0] mt-1">
                            Scan workspace and user configs from VS Code, Cursor, Claude Code, and Antigravity and selectively import them into Shilpi&apos;s Rules, Skills, MCP Servers, Hooks, and Editor Settings.
                        </p>
                    </div>
                    <button
                        type="button"
                        disabled={scanning}
                        onClick={() => void runScan()}
                        className="px-3 py-1.5 rounded-lg text-[11px] font-medium border border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.12)] bg-white dark:bg-[#151422] hover:border-[#7c5cff] flex items-center gap-1.5 shrink-0"
                    >
                        <RefreshCw size={12} className={scanning ? 'animate-spin' : ''} />
                        <span>{scanning ? 'Scanning...' : 'Re-Scan'}</span>
                    </button>
                </div>

                {/* Detected Source Pills */}
                <div className="flex items-center gap-2 flex-wrap">
                    <button
                        type="button"
                        onClick={() => setSourceFilter('all')}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition ${
                            sourceFilter === 'all'
                                ? 'bg-[#7c5cff] border-[#7c5cff] text-white'
                                : 'bg-white dark:bg-[#151422] border-[rgba(22,21,40,0.1)] dark:border-[rgba(255,255,255,0.1)] text-[#5e5d74] dark:text-[#9896b0]'
                        }`}
                    >
                        All ({scanResult?.items.length || 0})
                    </button>
                    {(scanResult?.sourcesDetected || []).map((src) => (
                        <button
                            key={src.source}
                            type="button"
                            onClick={() => setSourceFilter(src.source)}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition ${
                                sourceFilter === src.source
                                    ? 'bg-[#7c5cff] border-[#7c5cff] text-white'
                                    : src.detected
                                        ? 'bg-white dark:bg-[#151422] border-[#7c5cff]/35 text-[#5838d6] dark:text-[#a78bfa]'
                                        : 'bg-white/60 dark:bg-[#151422]/60 border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] text-[#8b89a0]'
                            }`}
                        >
                            {src.label} ({src.itemCount})
                        </button>
                    ))}
                </div>

                {/* Selection & Scope Bar */}
                <div className="flex items-center justify-between gap-2 flex-wrap pt-1 border-t border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)]">
                    <div className="flex items-center gap-2">
                        <select
                            value={scopeOverride}
                            onChange={(e) => setScopeOverride(e.target.value as 'auto' | MigrationScope)}
                            className={inputCls || 'px-2.5 py-1 rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-[#151422] text-[11px]'}
                        >
                            <option value="auto">Target: Preserve Source Scope</option>
                            {workspaceRoot && <option value="workspace">Target: Workspace Only</option>}
                            <option value="global">Target: Global Profile</option>
                        </select>
                        <button
                            type="button"
                            onClick={() => setSelectedIds(new Set(filteredItems.map((i) => i.id)))}
                            className="text-[11px] text-[#7c5cff] hover:underline"
                        >
                            Select All
                        </button>
                        <button
                            type="button"
                            onClick={() => setSelectedIds(new Set())}
                            className="text-[11px] text-[#5e5d74] dark:text-[#9896b0] hover:underline"
                        >
                            Clear
                        </button>
                    </div>

                    <button
                        type="button"
                        disabled={applying || selectedIds.size === 0}
                        onClick={() => void handleImportSelected()}
                        className="px-3.5 py-1.5 rounded-lg text-[11px] font-medium bg-[#7c5cff] hover:bg-[#6a48f0] disabled:opacity-50 text-white flex items-center gap-1.5"
                    >
                        <ArrowDownToLine size={12} />
                        <span>{applying ? 'Importing...' : `Import Selected (${selectedIds.size})`}</span>
                    </button>
                </div>

                {/* Discovered Items */}
                {filteredItems.length === 0 ? (
                    <div className="rounded-lg bg-white dark:bg-[#151422] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] p-4 text-[11px] text-[#5e5d74] dark:text-[#9896b0]">
                        No importable configuration items found for the current filter and workspace.
                    </div>
                ) : (
                    <div className="space-y-2 max-h-[290px] overflow-y-auto pr-1">
                        {filteredItems.map((item) => {
                            const checked = selectedIds.has(item.id);
                            return (
                                <label
                                    key={item.id}
                                    className={`block rounded-lg p-2.5 border cursor-pointer transition ${
                                        checked
                                            ? 'bg-white dark:bg-[#151422] border-[#7c5cff]/50'
                                            : 'bg-white/70 dark:bg-[#151422]/70 border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)]'
                                    }`}
                                >
                                    <div className="flex items-start gap-2.5">
                                        <input
                                            type="checkbox"
                                            checked={checked}
                                            onChange={() => toggleItem(item.id)}
                                            className="mt-0.5 accent-[#7c5cff]"
                                        />
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                                <span className="font-semibold text-[12px] truncate">{item.name}</span>
                                                <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-[#7c5cff]/12 text-[#5838d6] dark:text-[#a78bfa]">
                                                    {KIND_LABELS[item.kind]}
                                                </span>
                                                <span className="px-1.5 py-0.5 rounded text-[10px] bg-black/5 dark:bg-white/10 text-[#5e5d74] dark:text-[#9896b0]">
                                                    {item.source} · {item.scope}
                                                </span>
                                                {item.alreadyImported && (
                                                    <span className="px-1.5 py-0.5 rounded text-[10px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                                                        Already imported
                                                    </span>
                                                )}
                                            </div>
                                            <div className="text-[11px] text-[#5e5d74] dark:text-[#9896b0] mt-0.5">
                                                {item.description}
                                            </div>
                                            <div className="text-[10px] font-mono text-[#7c7994] truncate mt-0.5">
                                                {item.sourcePath}
                                            </div>
                                        </div>
                                    </div>
                                </label>
                            );
                        })}
                    </div>
                )}

                {lastApply && (
                    <div className="rounded-lg bg-white dark:bg-[#151422] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] p-2.5 text-[11px]">
                        <div className="font-medium flex items-center gap-1.5">
                            <Sparkles size={12} className="text-[#7c5cff]" />
                            <span>
                                Last Import: {lastApply.appliedCount} applied, {lastApply.skippedCount} skipped,{' '}
                                {lastApply.errors.length} error(s)
                            </span>
                        </div>
                        {lastApply.editorPreferences.recommendedExtensions?.length ? (
                            <div className="text-[10.5px] text-[#5e5d74] dark:text-[#9896b0] mt-1 font-mono truncate">
                                Recommended VS Code extensions: {lastApply.editorPreferences.recommendedExtensions.join(', ')}
                            </div>
                        ) : null}
                        {lastApply.editorPreferences.keybindings?.length ? (
                            <div className="text-[10.5px] text-[#5e5d74] dark:text-[#9896b0] mt-1 font-mono truncate">
                                Imported keybinding rules: {lastApply.editorPreferences.keybindings.length} (synced to active profile)
                            </div>
                        ) : null}
                        {lastApply.editorPreferences.installedExtensions?.length ? (
                            <div className="text-[10.5px] text-[#5e5d74] dark:text-[#9896b0] mt-1 font-mono truncate">
                                Detected installed extensions ({lastApply.editorPreferences.installedExtensions.length}): {lastApply.editorPreferences.installedExtensions.slice(0, 6).join(', ')}
                            </div>
                        ) : null}
                    </div>
                )}
            </div>

            {/* Platform Feature Parity & Test Suite Summary */}
            <div className="rounded-xl border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] bg-[#f7f7fc] dark:bg-[#1e1d30] p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold text-[13px]">
                        <Layers size={14} className="text-[#7c5cff]" />
                        <span>Shilpi Parity Matrix &amp; Test Suite</span>
                    </div>
                    <span className="text-[10.5px] font-mono px-2 py-0.5 rounded bg-white dark:bg-[#151422] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] flex items-center gap-1">
                        <Terminal size={11} className="text-[#7c5cff]" />
                        <span>npm --prefix desktop test</span>
                    </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {PARITY_CAPABILITIES.map((cap) => (
                        <div
                            key={cap.label}
                            className="rounded-lg px-2.5 py-2 bg-white dark:bg-[#151422] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)]"
                        >
                            <div className="flex items-center gap-1.5 font-medium text-[11px]">
                                <FileCode2 size={11} className="text-[#7c5cff] shrink-0" />
                                <span className="truncate">{cap.label}</span>
                            </div>
                            <div className="text-[10.5px] text-[#5e5d74] dark:text-[#9896b0] mt-0.5 truncate">
                                {cap.detail}
                            </div>
                        </div>
                    ))}
                </div>
            </div>

            {/* Auto-Update Channel, Rollout & Runtime Perf Budget */}
            <div className="rounded-xl border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] bg-[#f7f7fc] dark:bg-[#1e1d30] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 font-semibold text-[13px]">
                        <Activity size={14} className="text-[#7c5cff]" />
                        <span>Updates (Staged Rollout), URI Protocol &amp; Perf Budget</span>
                    </div>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-white dark:bg-[#151422] border border-[rgba(22,21,40,0.08)] dark:border-white/10">
                        shilpi://open | shilpi://agent
                    </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px]">
                    <div className="rounded-lg bg-white dark:bg-[#151422] border border-[rgba(22,21,40,0.08)] dark:border-white/10 p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold">Release Channel</span>
                            <span className="font-mono text-[10px] text-[#6d6b80]">
                                v{updateStatus?.currentVersion || '1.0.0'} · bucket #{updateStatus?.rolloutBucket ?? 0}
                            </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                            {(['stable', 'beta', 'nightly'] as const).map((ch) => (
                                <button
                                    key={ch}
                                    type="button"
                                    onClick={async () => {
                                        const sysApi = (window.electronAPI || window.api)?.system;
                                        if (!sysApi?.setUpdateChannel) return;
                                        await sysApi.setUpdateChannel(ch);
                                        await loadSystemDiagnostics();
                                    }}
                                    className={`px-2 py-1 rounded-md border text-[10.5px] font-mono capitalize ${
                                        (updateStatus?.channel || 'stable') === ch
                                            ? 'border-[#7c5cff] bg-[#7c5cff]/10 text-[#5838d6] dark:text-[#a78bfa] font-semibold'
                                            : 'border-[rgba(22,21,40,0.1)] dark:border-white/10 text-[#6d6b80]'
                                    }`}
                                >
                                    {ch}
                                </button>
                            ))}
                            <button
                                type="button"
                                disabled={checkingUpdate}
                                onClick={async () => {
                                    const sysApi = (window.electronAPI || window.api)?.system;
                                    if (!sysApi?.checkForUpdates) return;
                                    setCheckingUpdate(true);
                                    try {
                                        await sysApi.checkForUpdates();
                                        await loadSystemDiagnostics();
                                    } finally {
                                        setCheckingUpdate(false);
                                    }
                                }}
                                className="ml-auto px-2.5 py-1 rounded-md bg-[#5838d6] hover:bg-[#492bb8] text-white text-[10.5px] font-medium flex items-center gap-1 disabled:opacity-50"
                            >
                                <Download size={10} />
                                <span>{checkingUpdate ? 'Checking...' : 'Check'}</span>
                            </button>
                        </div>
                        {updateStatus?.lastCheck && (
                            <div className="text-[10px] font-mono text-[#6d6b80] dark:text-[#9a97b0]">
                                {updateStatus.lastCheck.updateAvailable
                                    ? `Update v${updateStatus.lastCheck.latestVersion} ready (${updateStatus.lastCheck.rolloutPercent}% rollout)`
                                    : `Up to date on ${updateStatus.channel} (${updateStatus.lastCheck.feedSource})`}
                            </div>
                        )}
                    </div>

                    <div className="rounded-lg bg-white dark:bg-[#151422] border border-[rgba(22,21,40,0.08)] dark:border-white/10 p-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold">Startup &amp; Memory Budget</span>
                            <button
                                type="button"
                                onClick={() => void loadSystemDiagnostics()}
                                className="text-[10px] text-[#5838d6] dark:text-[#a78bfa] hover:underline flex items-center gap-1"
                            >
                                <RefreshCw size={10} />
                                <span>Sample</span>
                            </button>
                        </div>
                        {perfMetrics ? (
                            <div className="space-y-1 font-mono text-[10.5px]">
                                <div className="flex justify-between">
                                    <span className="text-[#6d6b80]">Main Startup:</span>
                                    <span className={perfMetrics.startupWithinBudget ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600'}>
                                        {perfMetrics.startupMs}ms / {perfMetrics.startupBudgetMs}ms
                                    </span>
                                </div>
                                <div className="flex justify-between">
                                    <span className="text-[#6d6b80]">Main Process RSS:</span>
                                    <span className={perfMetrics.memoryWithinBudget ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600'}>
                                        {perfMetrics.rssMb}MB / {perfMetrics.memoryBudgetMb}MB (heap {perfMetrics.heapUsedMb}MB)
                                    </span>
                                </div>
                            </div>
                        ) : (
                            <div className="text-[10.5px] text-[#6d6b80]">Perf telemetry available in Electron runtime.</div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};
