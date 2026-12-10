import React, { useCallback, useEffect, useState } from 'react';
import {
    AlertCircle,
    Check,
    Code2,
    Copy,
    KeyRound,
    Laptop,
    Play,
    RefreshCw,
    ShieldAlert,
    Smartphone,
    Square,
    Terminal,
    Trash2,
    Wifi,
    Box,
    Plus,
} from 'lucide-react';
import type { PairedDeviceRecord, RemoteConnectionInfo } from '../../types/electron';

interface RemoteControlTabProps {
    workspaceRoot?: string | null;
    inputCls: string;
}

export const RemoteControlTab: React.FC<RemoteControlTabProps> = ({ workspaceRoot, inputCls }) => {
    const [status, setStatus] = useState<RemoteConnectionInfo | null>(null);
    const [bindHost, setBindHost] = useState<'127.0.0.1' | '0.0.0.0'>('127.0.0.1');
    const [portInput, setPortInput] = useState('8787');
    const [busy, setBusy] = useState(false);
    const [pairingCode, setPairingCode] = useState<{ code: string; expiresAt: number } | null>(null);
    const [copiedKey, setCopiedKey] = useState<string | null>(null);
    const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
    const [remoteEnv, setRemoteEnv] = useState<any>(null);
    const [remoteProfiles, setRemoteProfiles] = useState<any[]>([]);
    const [sshTargetInput, setSshTargetInput] = useState('dev@server:/workspace/repo');
    const [sshCommands, setSshCommands] = useState<{ headlessRun: string; acpTunnel: string; remotePair: string } | null>(null);
    const [hostTransport, setHostTransport] = useState<{ transportMode?: string; remoteTarget?: any; status?: string } | null>(null);

    const flash = (ok: boolean, text: string) => {
        setNotice({ ok, text });
        setTimeout(() => setNotice(null), 3500);
    };

    const copyText = async (key: string, value: string) => {
        try {
            const clip = (window.electronAPI || window.api) as any;
            if (clip?.clipboard?.writeText) {
                clip.clipboard.writeText(value);
            } else if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(value);
            }
            setCopiedKey(key);
            setTimeout(() => setCopiedKey(null), 1800);
        } catch {
            flash(false, 'Clipboard copy failed.');
        }
    };

    const refresh = useCallback(async () => {
        const remote = (window.electronAPI || window.api)?.remote;
        if (!remote) return;
        try {
            const info = await remote.getStatus();
            setStatus(info);
            if (info?.host === '0.0.0.0') setBindHost('0.0.0.0');
            if (info?.port && info.port > 0) setPortInput(String(info.port));
        } catch (err: any) {
            flash(false, err?.message || 'Failed to read remote status.');
        }
    }, []);

    const refreshRemoteEnvironment = useCallback(async () => {
        const apiRoot = (window.electronAPI || window.api) as any;
        const wsApi = apiRoot?.workspace;
        const extApi = apiRoot?.extensions;
        try {
            const [envInfo, profs, extHostState] = await Promise.all([
                wsApi?.inspectRemoteEnvironment
                    ? wsApi.inspectRemoteEnvironment({ workspaceRoot: workspaceRoot || null, sshTarget: sshTargetInput })
                    : Promise.resolve(null),
                wsApi?.listRemoteProfiles ? wsApi.listRemoteProfiles() : Promise.resolve([]),
                extApi?.hostState ? extApi.hostState() : Promise.resolve(null),
            ]);
            if (envInfo) {
                setRemoteEnv(envInfo);
                if (envInfo?.sshExampleCommands) setSshCommands(envInfo.sshExampleCommands);
            }
            setRemoteProfiles(Array.isArray(profs) ? profs : []);
            if (extHostState) setHostTransport(extHostState);
        } catch {
            // non-fatal remote environment probe failure
        }
    }, [workspaceRoot, sshTargetInput]);

    useEffect(() => {
        void refresh();
        void refreshRemoteEnvironment();
        const remote = (window.electronAPI || window.api)?.remote;
        if (!remote?.onEvent) return;
        return remote.onEvent((ev) => {
            if (ev?.type === 'run_started' || ev?.type === 'run_finished' || ev?.type === 'aborted') {
                void refresh();
            }
        });
    }, [refresh, refreshRemoteEnvironment]);

    const handleSaveSshProfile = async () => {
        const wsApi = (window.electronAPI || window.api)?.workspace;
        if (!wsApi?.saveRemoteProfile || !sshTargetInput.trim()) return;
        try {
            const res = await wsApi.saveRemoteProfile({
                name: sshTargetInput.trim(),
                kind: 'ssh',
                sshTarget: sshTargetInput.trim(),
                remotePath: '~/workspace',
            });
            if (res?.commands) setSshCommands(res.commands);
            await refreshRemoteEnvironment();
            flash(true, 'Saved SSH remote workspace profile.');
        } catch (err: any) {
            flash(false, err?.message || 'Invalid SSH target format.');
        }
    };

    const handleDeleteRemoteProfile = async (id: string) => {
        const wsApi = (window.electronAPI || window.api)?.workspace;
        if (!wsApi?.deleteRemoteProfile) return;
        await wsApi.deleteRemoteProfile(id);
        await refreshRemoteEnvironment();
    };

    const parseSshTargetString = (raw: string) => {
        const trimmed = raw.trim();
        const colonIdx = trimmed.indexOf(':');
        const hostPart = colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed;
        const remotePath = colonIdx >= 0 && trimmed.slice(colonIdx + 1).trim() ? trimmed.slice(colonIdx + 1).trim() : '~/workspace';
        const atIdx = hostPart.lastIndexOf('@');
        const user = atIdx > 0 ? hostPart.slice(0, atIdx) : undefined;
        const host = atIdx >= 0 ? hostPart.slice(atIdx + 1) : hostPart;
        return { kind: 'ssh' as const, host, ...(user ? { user } : {}), remoteWorkspace: remotePath };
    };

    const handleConnectRemoteHost = async (target: any) => {
        const wsApi = (window.electronAPI || window.api)?.workspace;
        if (!wsApi?.connectRemoteHost) return;
        setBusy(true);
        try {
            const res = await wsApi.connectRemoteHost({ workspaceRoot: workspaceRoot || undefined, target });
            if (res?.hostState) setHostTransport(res.hostState);
            await refreshRemoteEnvironment();
            flash(true, `Connected remote Extension Host & LSP (--stdio) to ${target.host || target.distro || target.containerId || 'remote'}.`);
        } catch (err: any) {
            flash(false, err?.message || 'Failed to connect remote host.');
        } finally {
            setBusy(false);
        }
    };

    const handleDisconnectRemoteHost = async () => {
        const wsApi = (window.electronAPI || window.api)?.workspace;
        if (!wsApi?.disconnectRemoteHost) return;
        setBusy(true);
        try {
            const res = await wsApi.disconnectRemoteHost({ workspaceRoot: workspaceRoot || undefined });
            if (res?.hostState) setHostTransport(res.hostState);
            await refreshRemoteEnvironment();
            flash(true, 'Disconnected remote host and restored local Extension Host.');
        } catch (err: any) {
            flash(false, err?.message || 'Failed to disconnect remote host.');
        } finally {
            setBusy(false);
        }
    };

    const handleToggleServer = async () => {
        const remote = (window.electronAPI || window.api)?.remote;
        if (!remote) return;
        setBusy(true);
        try {
            if (status?.running) {
                const next = await remote.stop();
                setStatus(next);
                setPairingCode(null);
                flash(true, 'Remote Control server stopped.');
            } else {
                const parsedPort = Number(portInput);
                const next = await remote.start({
                    host: bindHost,
                    port: Number.isFinite(parsedPort) && parsedPort >= 0 ? parsedPort : 0,
                });
                setStatus(next);
                flash(true, `Remote Control listening on ${next.url}`);
            }
        } catch (err: any) {
            flash(false, err?.message || 'Failed to toggle remote server.');
        } finally {
            setBusy(false);
        }
    };

    const handleCreatePairingCode = async () => {
        const remote = (window.electronAPI || window.api)?.remote;
        if (!remote) return;
        setBusy(true);
        try {
            const parsedPort = Number(portInput);
            const res = await remote.createPairingCode({
                host: bindHost,
                port: Number.isFinite(parsedPort) && parsedPort >= 0 ? parsedPort : 0,
            });
            setPairingCode({ code: res.code, expiresAt: res.expiresAt });
            await refresh();
            flash(true, `Pairing code ${res.code} active for 5 minutes.`);
        } catch (err: any) {
            flash(false, err?.message || 'Failed to create pairing code.');
        } finally {
            setBusy(false);
        }
    };

    const handleRevokeDevice = async (dev: PairedDeviceRecord) => {
        const remote = (window.electronAPI || window.api)?.remote;
        if (!remote) return;
        await remote.revokeDevice(dev.id);
        await refresh();
        flash(true, `Revoked ${dev.name}.`);
    };

    const handleRevokeAll = async () => {
        const remote = (window.electronAPI || window.api)?.remote;
        if (!remote) return;
        const res = await remote.revokeAll();
        await refresh();
        flash(true, `Revoked ${res.count} device(s).`);
    };

    const activeUrl = status?.url || `http://127.0.0.1:${portInput || '8787'}`;
    const sshPort = status?.port && status.port > 0 ? status.port : Number(portInput) || 8787;
    const activeDevices = (status?.devices || []).filter((d) => !d.revoked);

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
                    <AlertCircle size={13} />
                    <span>{notice.text}</span>
                </div>
            )}

            {/* Server Status & Bind Configuration */}
            <div className="rounded-xl border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] bg-[#f7f7fc] dark:bg-[#1e1d30] p-4 space-y-3.5">
                <div className="flex items-start justify-between gap-3">
                    <div>
                        <div className="flex items-center gap-2 font-semibold text-[13px]">
                            <Wifi size={14} className="text-[#7c5cff]" />
                            <span>Web Remote Control Server</span>
                            <span
                                className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                                    status?.running
                                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                                        : 'bg-[rgba(22,21,40,0.08)] dark:bg-[rgba(255,255,255,0.1)] text-[#5e5d74] dark:text-[#9896b0]'
                                }`}
                            >
                                {status?.running ? 'Running' : 'Stopped'}
                            </span>
                        </div>
                        <p className="text-[11px] text-[#5e5d74] dark:text-[#9896b0] mt-1">
                            Trigger tasks, stream live progress, and approve risky commands from your phone, browser, or SSH CLI using temporary 6-char pairing codes.
                        </p>
                    </div>
                    <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleToggleServer()}
                        className={`px-3 py-1.5 rounded-lg text-[11px] font-medium flex items-center gap-1.5 shrink-0 transition ${
                            status?.running
                                ? 'bg-red-500/15 text-red-600 dark:text-red-400 hover:bg-red-500/25'
                                : 'bg-[#7c5cff] hover:bg-[#6a48f0] text-white'
                        }`}
                    >
                        {status?.running ? <Square size={12} /> : <Play size={12} />}
                        <span>{status?.running ? 'Stop Server' : 'Start Server'}</span>
                    </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block">
                        <span className="text-[11px] font-medium text-[#5e5d74] dark:text-[#9896b0]">Bind Address</span>
                        <select
                            value={bindHost}
                            disabled={!!status?.running}
                            onChange={(e) => setBindHost(e.target.value as '127.0.0.1' | '0.0.0.0')}
                            className={`${inputCls} mt-1`}
                        >
                            <option value="127.0.0.1">Localhost / SSH Tunnel (127.0.0.1)</option>
                            <option value="0.0.0.0">LAN / Tailscale (0.0.0.0)</option>
                        </select>
                    </label>

                    <label className="block">
                        <span className="text-[11px] font-medium text-[#5e5d74] dark:text-[#9896b0]">Port (0 = auto)</span>
                        <input
                            type="number"
                            min={0}
                            max={65535}
                            disabled={!!status?.running}
                            value={portInput}
                            onChange={(e) => setPortInput(e.target.value)}
                            className={`${inputCls} mt-1`}
                        />
                    </label>
                </div>

                {status?.running && status.url && (
                    <div className="space-y-2 pt-1 border-t border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)]">
                        <div className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 bg-white dark:bg-[#151422] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)]">
                            <span className="font-mono text-[11px] truncate">{status.url}</span>
                            <button
                                type="button"
                                onClick={() => void copyText('url', status.url!)}
                                className="text-[11px] text-[#7c5cff] hover:underline flex items-center gap-1 shrink-0"
                            >
                                {copiedKey === 'url' ? <Check size={12} /> : <Copy size={12} />}
                                <span>Copy URL</span>
                            </button>
                        </div>
                        <div className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 bg-white dark:bg-[#151422] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)]">
                            <span className="font-mono text-[11px] truncate text-[#5e5d74] dark:text-[#9896b0]">
                                ssh -N -L {sshPort}:127.0.0.1:{sshPort} &lt;user&gt;@&lt;host&gt;
                            </span>
                            <button
                                type="button"
                                onClick={() => void copyText('ssh', `ssh -N -L ${sshPort}:127.0.0.1:${sshPort} user@host`)}
                                className="text-[11px] text-[#7c5cff] hover:underline flex items-center gap-1 shrink-0"
                            >
                                {copiedKey === 'ssh' ? <Check size={12} /> : <Copy size={12} />}
                                <span>Copy SSH</span>
                            </button>
                        </div>
                    </div>
                )}
            </div>

            {/* Device Pairing */}
            <div className="rounded-xl border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] bg-[#f7f7fc] dark:bg-[#1e1d30] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold text-[13px]">
                        <Smartphone size={14} className="text-[#7c5cff]" />
                        <span>Pair Device or CLI</span>
                    </div>
                    <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleCreatePairingCode()}
                        className="px-3 py-1.5 rounded-lg text-[11px] font-medium bg-[#7c5cff] hover:bg-[#6a48f0] text-white flex items-center gap-1.5"
                    >
                        <KeyRound size={12} />
                        <span>Generate 6-Char Code</span>
                    </button>
                </div>

                {pairingCode && (
                    <div className="rounded-lg p-3 bg-white dark:bg-[#151422] border border-[#7c5cff]/35 space-y-2">
                        <div className="flex items-center justify-between">
                            <div>
                                <div className="text-[10px] uppercase tracking-wider text-[#5e5d74] dark:text-[#9896b0]">
                                    One-time Pairing Code (expires in 5 min)
                                </div>
                                <div className="font-mono text-[22px] font-bold tracking-[0.28em] text-[#7c5cff] mt-0.5">
                                    {pairingCode.code}
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => void copyText('code', pairingCode.code)}
                                className="px-2.5 py-1.5 rounded-lg text-[11px] border border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.12)] flex items-center gap-1"
                            >
                                {copiedKey === 'code' ? <Check size={12} /> : <Copy size={12} />}
                                <span>Copy</span>
                            </button>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[11px] font-mono bg-[#f7f7fc] dark:bg-[#1e1d30] px-2.5 py-1.5 rounded">
                            <span className="truncate">
                                node cli/shilpi.mjs pair --remote {activeUrl} --code {pairingCode.code}
                            </span>
                            <button
                                type="button"
                                onClick={() =>
                                    void copyText('paircmd', `node cli/shilpi.mjs pair --remote ${activeUrl} --code ${pairingCode.code}`)
                                }
                                className="text-[#7c5cff] hover:underline shrink-0"
                            >
                                {copiedKey === 'paircmd' ? 'Copied' : 'Copy CLI'}
                            </button>
                        </div>
                    </div>
                )}

                <div className="flex items-center justify-between pt-1">
                    <span className="text-[11px] font-medium text-[#5e5d74] dark:text-[#9896b0]">
                        Paired Devices ({activeDevices.length} active)
                    </span>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => void refresh()}
                            className="text-[11px] text-[#5e5d74] dark:text-[#9896b0] hover:text-[#7c5cff] flex items-center gap-1"
                        >
                            <RefreshCw size={11} />
                            <span>Refresh</span>
                        </button>
                        {(status?.devices || []).length > 0 && (
                            <button
                                type="button"
                                onClick={() => void handleRevokeAll()}
                                className="text-[11px] text-red-500 hover:underline flex items-center gap-1"
                            >
                                <ShieldAlert size={11} />
                                <span>Revoke All</span>
                            </button>
                        )}
                    </div>
                </div>

                {(status?.devices || []).length === 0 ? (
                    <div className="text-[11px] text-[#5e5d74] dark:text-[#9896b0] py-2">
                        No devices paired yet. Generate a pairing code to connect a phone, remote browser, or CLI client.
                    </div>
                ) : (
                    <div className="space-y-1.5">
                        {(status?.devices || []).map((dev) => (
                            <div
                                key={dev.id}
                                className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 bg-white dark:bg-[#151422] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)]"
                            >
                                <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                        <Laptop size={12} className="text-[#7c5cff] shrink-0" />
                                        <span className="font-medium truncate">{dev.name}</span>
                                        <span className="font-mono text-[10px] text-[#5e5d74] dark:text-[#9896b0]">
                                            {dev.tokenHint}
                                        </span>
                                        {dev.revoked && (
                                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-500/15 text-red-500">
                                                Revoked
                                            </span>
                                        )}
                                    </div>
                                    <div className="text-[10px] text-[#5e5d74] dark:text-[#9896b0] mt-0.5">
                                        Last seen: {new Date(dev.lastSeenAt).toLocaleString()}
                                    </div>
                                </div>
                                {!dev.revoked && (
                                    <button
                                        type="button"
                                        onClick={() => void handleRevokeDevice(dev)}
                                        className="px-2 py-1 rounded text-[11px] text-red-500 hover:bg-red-500/10 flex items-center gap-1 shrink-0"
                                    >
                                        <Trash2 size={11} />
                                        <span>Revoke</span>
                                    </button>
                                )}
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {/* Standalone CLI & SDK Quickstart */}
            <div className="rounded-xl border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] bg-[#f7f7fc] dark:bg-[#1e1d30] p-4 space-y-2.5">
                <div className="flex items-center gap-2 font-semibold text-[13px]">
                    <Terminal size={14} className="text-[#7c5cff]" />
                    <span>Standalone CLI &amp; Agent SDKs</span>
                </div>
                <div className="space-y-1.5 text-[11px] font-mono">
                    <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-white dark:bg-[#151422] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)]">
                        <span className="truncate">node cli/shilpi.mjs --prompt "Audit auth middleware"</span>
                        <button
                            type="button"
                            onClick={() => void copyText('nodecli', 'node cli/shilpi.mjs --prompt "Audit auth middleware"')}
                            className="text-[#7c5cff] hover:underline shrink-0 font-sans"
                        >
                            {copiedKey === 'nodecli' ? 'Copied' : 'Copy'}
                        </button>
                    </div>
                    <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-white dark:bg-[#151422] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)]">
                        <span className="truncate">python -m agent.cli --prompt "Fix failing tests" --json</span>
                        <button
                            type="button"
                            onClick={() => void copyText('pycli', 'python -m agent.cli --prompt "Fix failing tests" --json')}
                            className="text-[#7c5cff] hover:underline shrink-0 font-sans"
                        >
                            {copiedKey === 'pycli' ? 'Copied' : 'Copy'}
                        </button>
                    </div>
                    <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-white dark:bg-[#151422] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)]">
                        <span className="truncate flex items-center gap-1.5">
                            <Code2 size={12} className="text-[#7c5cff] shrink-0" />
                            <span>SDKs: sdk/python/shilpi_sdk.py · sdk/typescript/shilpiSdk.ts</span>
                        </span>
                    </div>
                </div>
            </div>

            {/* Dev Containers, WSL & SSH Workspaces */}
            <div className="rounded-xl border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] bg-[#f7f7fc] dark:bg-[#1e1d30] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold text-[13px]">
                        <Box size={14} className="text-[#7c5cff]" />
                        <span>Dev Containers, WSL &amp; SSH Workspaces</span>
                    </div>
                    <button
                        type="button"
                        onClick={() => void refreshRemoteEnvironment()}
                        className="text-[11px] text-[#5e5d74] dark:text-[#9896b0] hover:text-[#7c5cff] flex items-center gap-1"
                    >
                        <RefreshCw size={11} />
                        <span>Probe</span>
                    </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                    <div className="rounded-lg p-2.5 bg-white dark:bg-[#151422] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] space-y-1">
                        <div className="font-medium flex items-center justify-between">
                            <span>Dev Container</span>
                            <span className={remoteEnv?.dockerAvailable ? 'text-emerald-600 dark:text-emerald-400 text-[10px]' : 'text-[#5e5d74] dark:text-[#9896b0] text-[10px]'}>
                                {remoteEnv?.dockerAvailable ? 'Docker Ready' : 'Docker Offline'}
                            </span>
                        </div>
                        {remoteEnv?.devContainer?.found && remoteEnv.devContainer.config ? (
                            <div className="text-[10.5px] text-[#5e5d74] dark:text-[#9896b0] space-y-0.5 font-mono">
                                <div className="truncate text-[#161528] dark:text-[#eef0f8]">
                                    {remoteEnv.devContainer.config.name || remoteEnv.devContainer.config.image || 'devcontainer.json'}
                                </div>
                                {remoteEnv.devContainer.config.forwardPorts?.length > 0 && (
                                    <div>Ports: {remoteEnv.devContainer.config.forwardPorts.join(', ')}</div>
                                )}
                                {remoteEnv.devContainer.config.vscodeExtensions?.length > 0 && (
                                    <div>Extensions: {remoteEnv.devContainer.config.vscodeExtensions.length}</div>
                                )}
                            </div>
                        ) : (
                            <div className="text-[10.5px] text-[#5e5d74] dark:text-[#9896b0]">
                                No `.devcontainer/devcontainer.json` in current workspace.
                            </div>
                        )}
                    </div>

                    <div className="rounded-lg p-2.5 bg-white dark:bg-[#151422] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] space-y-1">
                        <div className="font-medium flex items-center justify-between">
                            <span>WSL Path Mapping</span>
                            <span className="text-[10px] text-[#5e5d74] dark:text-[#9896b0]">
                                {remoteEnv?.wslAvailable ? `${remoteEnv.wslDistros?.length || 0} distro(s)` : 'Local OS'}
                            </span>
                        </div>
                        {remoteEnv?.wslPath?.mountedWslPath ? (
                            <div className="text-[10.5px] font-mono text-[#5e5d74] dark:text-[#9896b0] truncate" title={remoteEnv.wslPath.mountedWslPath}>
                                WSL: {remoteEnv.wslPath.mountedWslPath}
                            </div>
                        ) : remoteEnv?.wslPath?.posixPath ? (
                            <div className="text-[10.5px] font-mono text-[#5e5d74] dark:text-[#9896b0] truncate" title={remoteEnv.wslPath.posixPath}>
                                POSIX: {remoteEnv.wslPath.posixPath}
                            </div>
                        ) : (
                            <div className="text-[10.5px] text-[#5e5d74] dark:text-[#9896b0]">
                                Open a folder or UNC `\\wsl$` path to map cross-OS roots.
                            </div>
                        )}
                    </div>
                </div>

                <div className="flex items-center gap-2">
                    <input
                        type="text"
                        value={sshTargetInput}
                        onChange={(e) => setSshTargetInput(e.target.value)}
                        placeholder="user@host:/path/to/repo"
                        className={inputCls}
                    />
                    <button
                        type="button"
                        onClick={() => void handleSaveSshProfile()}
                        className="px-3 py-1.5 rounded-lg text-[11px] font-medium bg-[#7c5cff] hover:bg-[#6a48f0] text-white flex items-center gap-1 shrink-0"
                    >
                        <Plus size={12} />
                        <span>Save SSH</span>
                    </button>
                    {hostTransport?.transportMode === 'stdio' ? (
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDisconnectRemoteHost()}
                            className="px-3 py-1.5 rounded-lg text-[11px] font-medium bg-red-600 hover:bg-red-700 text-white shrink-0 disabled:opacity-50"
                        >
                            Disconnect Host
                        </button>
                    ) : (
                        <button
                            type="button"
                            disabled={busy || !sshTargetInput.trim()}
                            onClick={() => void handleConnectRemoteHost(parseSshTargetString(sshTargetInput))}
                            className="px-3 py-1.5 rounded-lg text-[11px] font-medium bg-emerald-600 hover:bg-emerald-700 text-white shrink-0 disabled:opacity-50"
                        >
                            Connect Host
                        </button>
                    )}
                </div>

                {hostTransport?.transportMode === 'stdio' && (
                    <div className="text-[11px] px-2.5 py-1.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20">
                        Remote `--stdio` Extension Host &amp; LSP active ({hostTransport.remoteTarget?.host || hostTransport.remoteTarget?.distro || hostTransport.remoteTarget?.containerId || 'stdio'}).
                    </div>
                )}

                {sshCommands && (
                    <div className="space-y-1 text-[10.5px] font-mono">
                        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-white dark:bg-[#151422] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)]">
                            <span className="truncate">{sshCommands.headlessRun}</span>
                            <button
                                type="button"
                                onClick={() => void copyText('sshHeadless', sshCommands.headlessRun)}
                                className="text-[#7c5cff] hover:underline shrink-0 font-sans"
                            >
                                {copiedKey === 'sshHeadless' ? 'Copied' : 'Copy'}
                            </button>
                        </div>
                        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-white dark:bg-[#151422] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)]">
                            <span className="truncate">{sshCommands.acpTunnel}</span>
                            <button
                                type="button"
                                onClick={() => void copyText('sshAcp', sshCommands.acpTunnel)}
                                className="text-[#7c5cff] hover:underline shrink-0 font-sans"
                            >
                                {copiedKey === 'sshAcp' ? 'Copied' : 'Copy ACP'}
                            </button>
                        </div>
                    </div>
                )}

                {remoteProfiles.length > 0 && (
                    <div className="space-y-1 pt-1">
                        {remoteProfiles.slice(0, 4).map((rp) => (
                            <div
                                key={rp.id}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-white dark:bg-[#151422] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] text-[11px]"
                            >
                                <span className="font-mono truncate">{rp.name}</span>
                                <div className="flex items-center gap-2 shrink-0">
                                    <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() =>
                                            void handleConnectRemoteHost(
                                                rp.kind === 'wsl'
                                                    ? { kind: 'wsl', distro: rp.distro, remoteWorkspace: rp.remotePath }
                                                    : rp.kind === 'devcontainer'
                                                      ? { kind: 'container', containerId: rp.host || rp.name, remoteWorkspace: rp.remotePath }
                                                      : { kind: 'ssh', host: rp.host || rp.name, user: rp.user, port: rp.port, remoteWorkspace: rp.remotePath }
                                            )
                                        }
                                        className="text-emerald-600 dark:text-emerald-400 hover:underline text-[10.5px]"
                                    >
                                        Connect
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => void handleDeleteRemoteProfile(rp.id)}
                                        className="text-red-500 hover:underline text-[10.5px]"
                                    >
                                        Remove
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
};
