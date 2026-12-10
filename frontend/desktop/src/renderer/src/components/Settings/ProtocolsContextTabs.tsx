import React, { useCallback, useEffect, useState } from 'react';
import {
    Plus,
    Trash2,
    RefreshCw,
    Zap,
    Plug,
    Bot,
    Play,
    ChevronDown,
    ChevronRight,
    FileText,
    BookOpen,
    Brain,
    Edit3,
    AlertCircle,
    CheckCircle2,
} from 'lucide-react';
import type {
    AcpAgentEntry,
    ContextKnowledgeEntry,
    ContextRuleItem,
    ContextSkillItem,
    McpServerEntry,
} from '../../types/electron';

interface ProtocolsTabProps {
    workspaceRoot?: string | null;
    inputCls: string;
    onChanged?: () => void;
}

interface ContextTabProps {
    workspaceRoot?: string | null;
    inputCls: string;
    onChanged?: () => void;
}

function parseKeyValLines(raw: string, sep: '=' | ':'): Record<string, string> {
    const out: Record<string, string> = {};
    for (const line of raw.split(/\r?\n/)) {
        const idx = line.indexOf(sep);
        if (idx <= 0) continue;
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim();
        if (k) out[k] = v;
    }
    return out;
}

function splitCommandArgs(raw: string): string[] {
    const matches = raw.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g);
    if (!matches) return [];
    return matches.map((m) => m.replace(/^["']|["']$/g, ''));
}

const ToggleSwitch: React.FC<{ checked: boolean; onClick: () => void; title?: string }> = ({
    checked,
    onClick,
    title,
}) => (
    <button
        type="button"
        title={title}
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

export const ProtocolsTab: React.FC<ProtocolsTabProps> = ({ workspaceRoot, inputCls, onChanged }) => {
    const [mcpServers, setMcpServers] = useState<McpServerEntry[]>([]);
    const [acpAgents, setAcpAgents] = useState<AcpAgentEntry[]>([]);
    const [acpPresets, setAcpPresets] = useState<
        Array<{ name: string; description: string; command: string; args: string[] }>
    >([]);
    const [loading, setLoading] = useState(false);
    const [busyId, setBusyId] = useState<string | null>(null);
    const [expandedMcp, setExpandedMcp] = useState<Record<string, boolean>>({});
    const [toolArgsDraft, setToolArgsDraft] = useState<Record<string, string>>({});
    const [toolRunResult, setToolRunResult] = useState<Record<string, { ok: boolean; text: string }>>({});
    const [acpTestResults, setAcpTestResults] = useState<
        Record<string, { ok: boolean; msg: string }>
    >({});

    // New MCP Server form
    const [showMcpForm, setShowMcpForm] = useState(false);
    const [mcpName, setMcpName] = useState('');
    const [mcpScope, setMcpScope] = useState<'global' | 'workspace'>('global');
    const [mcpTransport, setMcpTransport] = useState<'stdio' | 'http'>('stdio');
    const [mcpCommand, setMcpCommand] = useState('');
    const [mcpArgs, setMcpArgs] = useState('');
    const [mcpEnvText, setMcpEnvText] = useState('');
    const [mcpUrl, setMcpUrl] = useState('');
    const [mcpHeadersText, setMcpHeadersText] = useState('');
    const [mcpFormErr, setMcpFormErr] = useState('');

    // New ACP Agent form
    const [showAcpForm, setShowAcpForm] = useState(false);
    const [acpEditingId, setAcpEditingId] = useState<string | undefined>(undefined);
    const [acpName, setAcpName] = useState('');
    const [acpDesc, setAcpDesc] = useState('');
    const [acpCommand, setAcpCommand] = useState('');
    const [acpArgs, setAcpArgs] = useState('');
    const [acpEnvText, setAcpEnvText] = useState('');
    const [acpFormErr, setAcpFormErr] = useState('');

    const refresh = useCallback(async () => {
        const mcpApi = window.electronAPI?.mcp;
        const acpApi = window.electronAPI?.acp;
        setLoading(true);
        try {
            const [srvs, agents, presets] = await Promise.all([
                mcpApi ? mcpApi.listServers(workspaceRoot) : Promise.resolve([]),
                acpApi ? acpApi.listAgents() : Promise.resolve([]),
                acpApi ? acpApi.listPresets() : Promise.resolve([]),
            ]);
            setMcpServers(srvs || []);
            setAcpAgents(agents || []);
            setAcpPresets(presets || []);
        } catch {
            // Ignore transient load error
        } finally {
            setLoading(false);
        }
    }, [workspaceRoot]);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    const handleSaveMcp = async () => {
        const mcpApi = window.electronAPI?.mcp;
        if (!mcpApi) return;
        if (!mcpName.trim()) {
            setMcpFormErr('Server name is required.');
            return;
        }
        if (mcpTransport === 'stdio' && !mcpCommand.trim()) {
            setMcpFormErr('Command is required for stdio MCP servers.');
            return;
        }
        if (mcpTransport === 'http' && !mcpUrl.trim()) {
            setMcpFormErr('URL is required for HTTP MCP servers.');
            return;
        }
        setMcpFormErr('');
        try {
            await mcpApi.saveServer({
                name: mcpName.trim(),
                scope: mcpScope === 'workspace' && workspaceRoot ? 'workspace' : 'global',
                workspaceRoot: mcpScope === 'workspace' ? workspaceRoot : null,
                transport: mcpTransport,
                command: mcpTransport === 'stdio' ? mcpCommand.trim() : undefined,
                args: mcpTransport === 'stdio' ? splitCommandArgs(mcpArgs) : undefined,
                env: mcpTransport === 'stdio' ? parseKeyValLines(mcpEnvText, '=') : undefined,
                url: mcpTransport === 'http' ? mcpUrl.trim() : undefined,
                headers: mcpTransport === 'http' ? parseKeyValLines(mcpHeadersText, ':') : undefined,
                enabled: true,
            });
            setShowMcpForm(false);
            setMcpName('');
            setMcpCommand('');
            setMcpArgs('');
            setMcpEnvText('');
            setMcpUrl('');
            setMcpHeadersText('');
            await refresh();
            onChanged?.();
        } catch (err: any) {
            setMcpFormErr(err?.message || 'Failed to save MCP server.');
        }
    };

    const handleConnectMcp = async (srv: McpServerEntry) => {
        const mcpApi = window.electronAPI?.mcp;
        if (!mcpApi) return;
        setBusyId(srv.id);
        try {
            if (srv.runtime.status === 'connected') {
                await mcpApi.disconnectServer(srv.id);
            } else {
                await mcpApi.connectServer({ id: srv.id, workspaceRoot });
                setExpandedMcp((prev) => ({ ...prev, [srv.id]: true }));
            }
            await refresh();
        } finally {
            setBusyId(null);
        }
    };

    const handleRunMcpTool = async (serverId: string, toolName: string) => {
        const mcpApi = window.electronAPI?.mcp;
        if (!mcpApi) return;
        const key = `${serverId}:${toolName}`;
        let parsedArgs: Record<string, any> = {};
        const raw = (toolArgsDraft[key] || '').trim();
        if (raw) {
            try {
                parsedArgs = JSON.parse(raw);
            } catch {
                setToolRunResult((prev) => ({
                    ...prev,
                    [key]: { ok: false, text: 'Arguments must be valid JSON.' },
                }));
                return;
            }
        }
        setBusyId(key);
        try {
            const res = await mcpApi.callTool({ serverId, toolName, args: parsedArgs, workspaceRoot });
            setToolRunResult((prev) => ({
                ...prev,
                [key]: { ok: true, text: typeof res === 'string' ? res : JSON.stringify(res, null, 2) },
            }));
        } catch (err: any) {
            setToolRunResult((prev) => ({
                ...prev,
                [key]: { ok: false, text: err?.message || 'Tool execution failed' },
            }));
        } finally {
            setBusyId(null);
        }
    };

    const handleSaveAcp = async () => {
        const acpApi = window.electronAPI?.acp;
        if (!acpApi) return;
        if (!acpName.trim() || !acpCommand.trim()) {
            setAcpFormErr('Agent name and command are required.');
            return;
        }
        setAcpFormErr('');
        try {
            await acpApi.saveAgent({
                id: acpEditingId,
                name: acpName.trim(),
                description: acpDesc.trim() || undefined,
                command: acpCommand.trim(),
                args: splitCommandArgs(acpArgs),
                env: parseKeyValLines(acpEnvText, '='),
                enabled: true,
            });
            setShowAcpForm(false);
            setAcpEditingId(undefined);
            setAcpName('');
            setAcpDesc('');
            setAcpCommand('');
            setAcpArgs('');
            setAcpEnvText('');
            await refresh();
            onChanged?.();
        } catch (err: any) {
            setAcpFormErr(err?.message || 'Failed to save ACP agent.');
        }
    };

    const handleTestAcp = async (agent: AcpAgentEntry) => {
        const acpApi = window.electronAPI?.acp;
        if (!acpApi) return;
        setBusyId(`acp:${agent.id}`);
        try {
            const res = await acpApi.testAgent({ id: agent.id, workspaceRoot });
            if (res.ok) {
                const title = res.agentInfo?.title || res.agentInfo?.name || agent.name;
                setAcpTestResults((prev) => ({
                    ...prev,
                    [agent.id]: {
                        ok: true,
                        msg: `Handshake OK · ${title} (proto v${res.protocolVersion ?? 1}) in ${res.latencyMs}ms`,
                    },
                }));
            } else {
                setAcpTestResults((prev) => ({
                    ...prev,
                    [agent.id]: { ok: false, msg: res.error || 'Handshake failed' },
                }));
            }
        } catch (err: any) {
            setAcpTestResults((prev) => ({
                ...prev,
                [agent.id]: { ok: false, msg: err?.message || 'Handshake failed' },
            }));
        } finally {
            setBusyId(null);
        }
    };

    return (
        <div className="space-y-6">
            {/* MCP Section */}
            <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                    <div>
                        <h3 className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8] flex items-center gap-1.5">
                            <Plug size={14} className="text-[#7c5cff]" />
                            <span>MCP Servers (Model Context Protocol)</span>
                        </h3>
                        <p className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0] mt-0.5">
                            Enabled stdio or HTTP/SSE MCP servers are shared automatically with Shilpi 2, Shilpi Classic, and ACP agents.
                        </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                        <button
                            type="button"
                            onClick={() => void refresh()}
                            disabled={loading}
                            className="p-1.5 rounded-lg border border-[rgba(22,21,40,0.1)] dark:border-white/10 text-[#6d6b80] hover:text-[#16151f] dark:hover:text-white transition-colors"
                            title="Refresh MCP servers"
                        >
                            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
                        </button>
                        <button
                            type="button"
                            onClick={() => setShowMcpForm((v) => !v)}
                            className="px-2.5 py-1.5 rounded-lg bg-[#5838d6] hover:bg-[#492bb8] text-white text-[11px] font-medium flex items-center gap-1 transition-colors"
                        >
                            <Plus size={12} />
                            <span>Add MCP Server</span>
                        </button>
                    </div>
                </div>

                {showMcpForm && (
                    <div className="rounded-2xl border border-[#7c5cff]/35 bg-white dark:bg-[#191826] p-4 space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                            <label className="block">
                                <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                    Server Name
                                </span>
                                <input
                                    type="text"
                                    value={mcpName}
                                    onChange={(e) => setMcpName(e.target.value)}
                                    placeholder="e.g. filesystem, github"
                                    className={inputCls}
                                />
                            </label>
                            <label className="block">
                                <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                    Scope
                                </span>
                                <select
                                    value={mcpScope}
                                    onChange={(e) => setMcpScope(e.target.value as 'global' | 'workspace')}
                                    className={inputCls}
                                >
                                    <option value="global">Global</option>
                                    {workspaceRoot && <option value="workspace">Current Workspace</option>}
                                </select>
                            </label>
                            <label className="block">
                                <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                    Transport
                                </span>
                                <select
                                    value={mcpTransport}
                                    onChange={(e) => setMcpTransport(e.target.value as 'stdio' | 'http')}
                                    className={inputCls}
                                >
                                    <option value="stdio">Stdio Subprocess</option>
                                    <option value="http">HTTP / Streamable SSE</option>
                                </select>
                            </label>
                        </div>

                        {mcpTransport === 'stdio' ? (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                                <label className="block">
                                    <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                        Command
                                    </span>
                                    <input
                                        type="text"
                                        value={mcpCommand}
                                        onChange={(e) => setMcpCommand(e.target.value)}
                                        placeholder="npx or uvx or node"
                                        className={inputCls}
                                    />
                                </label>
                                <label className="block">
                                    <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                        Arguments
                                    </span>
                                    <input
                                        type="text"
                                        value={mcpArgs}
                                        onChange={(e) => setMcpArgs(e.target.value)}
                                        placeholder="-y @modelcontextprotocol/server-filesystem ."
                                        className={inputCls}
                                    />
                                </label>
                                <label className="block sm:col-span-2">
                                    <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                        Environment Variables (optional KEY=VALUE per line)
                                    </span>
                                    <textarea
                                        rows={2}
                                        value={mcpEnvText}
                                        onChange={(e) => setMcpEnvText(e.target.value)}
                                        placeholder="GITHUB_TOKEN=ghp_..."
                                        className={inputCls}
                                    />
                                </label>
                            </div>
                        ) : (
                            <div className="grid grid-cols-1 gap-2.5 text-xs">
                                <label className="block">
                                    <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                        MCP Endpoint URL
                                    </span>
                                    <input
                                        type="text"
                                        value={mcpUrl}
                                        onChange={(e) => setMcpUrl(e.target.value)}
                                        placeholder="http://127.0.0.1:8787/mcp"
                                        className={inputCls}
                                    />
                                </label>
                                <label className="block">
                                    <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                        Headers (optional Header: Value per line)
                                    </span>
                                    <textarea
                                        rows={2}
                                        value={mcpHeadersText}
                                        onChange={(e) => setMcpHeadersText(e.target.value)}
                                        placeholder="Authorization: Bearer ..."
                                        className={inputCls}
                                    />
                                </label>
                            </div>
                        )}

                        {mcpFormErr && <div className="text-[11px] text-rose-600 dark:text-rose-400">{mcpFormErr}</div>}

                        <div className="flex items-center justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setShowMcpForm(false)}
                                className="px-3 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px]"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={() => void handleSaveMcp()}
                                className="px-3.5 py-1 rounded-lg bg-[#5838d6] hover:bg-[#492bb8] text-white text-[11px] font-medium"
                            >
                                Save Server
                            </button>
                        </div>
                    </div>
                )}

                {mcpServers.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-[rgba(22,21,40,0.14)] dark:border-white/10 p-5 text-center text-xs text-[#6d6b80] dark:text-[#9a97b0]">
                        No MCP servers configured yet. Click <span className="font-semibold">Add MCP Server</span> to connect tools like GitHub, Postgres, Filesystem, or custom HTTP endpoints.
                    </div>
                ) : (
                    <div className="space-y-2.5">
                        {mcpServers.map((srv) => {
                            const isConn = srv.runtime.status === 'connected';
                            const isExp = Boolean(expandedMcp[srv.id]);
                            const targetDesc =
                                srv.transport === 'http'
                                    ? srv.url
                                    : [srv.command, ...(srv.args || [])].join(' ');
                            return (
                                <div
                                    key={srv.id}
                                    className="rounded-2xl border border-[rgba(22,21,40,0.09)] dark:border-white/[0.08] bg-white dark:bg-[#191826] p-3.5 space-y-2.5"
                                >
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                                <span className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                                                    {srv.name}
                                                </span>
                                                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.07] uppercase">
                                                    {srv.scope}
                                                </span>
                                                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 uppercase">
                                                    {srv.transport}
                                                </span>
                                                <span
                                                    className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                                                        isConn
                                                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                                            : srv.runtime.status === 'error'
                                                              ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                                              : 'bg-slate-500/15 text-slate-600 dark:text-slate-300'
                                                    }`}
                                                >
                                                    {srv.runtime.status}
                                                    {isConn && srv.runtime.latencyMs ? ` · ${srv.runtime.latencyMs}ms` : ''}
                                                </span>
                                            </div>
                                            <div className="text-[11px] font-mono text-[#6d6b80] dark:text-[#9a97b0] truncate mt-0.5">
                                                {targetDesc}
                                            </div>
                                            {srv.runtime.error && (
                                                <div className="text-[11px] text-rose-600 dark:text-rose-400 mt-1">
                                                    {srv.runtime.error}
                                                </div>
                                            )}
                                        </div>

                                        <div className="flex items-center gap-2 shrink-0">
                                            <button
                                                type="button"
                                                onClick={() => void handleConnectMcp(srv)}
                                                disabled={busyId === srv.id}
                                                className="px-2.5 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] hover:border-[#7c5cff] flex items-center gap-1 disabled:opacity-50"
                                            >
                                                <Zap size={11} className="text-[#7c5cff]" />
                                                <span>{busyId === srv.id ? 'Connecting...' : isConn ? 'Disconnect' : 'Connect'}</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={async () => {
                                                    await window.electronAPI?.mcp?.deleteServer(srv.id);
                                                    await refresh();
                                                    onChanged?.();
                                                }}
                                                title="Delete MCP server"
                                                className="p-1 rounded-lg text-[#6d6b80] hover:text-rose-600 hover:bg-rose-500/10"
                                            >
                                                <Trash2 size={13} />
                                            </button>
                                            <ToggleSwitch
                                                checked={srv.enabled}
                                                title={srv.enabled ? 'Disable server' : 'Enable server'}
                                                onClick={async () => {
                                                    await window.electronAPI?.mcp?.toggleServer({
                                                        id: srv.id,
                                                        enabled: !srv.enabled,
                                                    });
                                                    await refresh();
                                                    onChanged?.();
                                                }}
                                            />
                                        </div>
                                    </div>

                                    {isConn && (
                                        <div>
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    setExpandedMcp((prev) => ({ ...prev, [srv.id]: !prev[srv.id] }))
                                                }
                                                className="text-[11px] font-medium text-[#5838d6] dark:text-[#a78bfa] flex items-center gap-1"
                                            >
                                                {isExp ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                                                <span>
                                                    {srv.runtime.tools.length} tool(s), {srv.runtime.resources.length} resource(s)
                                                </span>
                                            </button>

                                            {isExp && (
                                                <div className="mt-2 space-y-2 pl-3 border-l border-[#7c5cff]/25">
                                                    {srv.runtime.tools.map((t) => {
                                                        const tKey = `${srv.id}:${t.name}`;
                                                        const res = toolRunResult[tKey];
                                                        return (
                                                            <div
                                                                key={t.name}
                                                                className="rounded-xl bg-black/[0.025] dark:bg-white/[0.03] p-2.5 space-y-1.5"
                                                            >
                                                                <div className="flex items-center justify-between gap-2">
                                                                    <span className="text-[11px] font-mono font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                                                                        {t.name}
                                                                    </span>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => void handleRunMcpTool(srv.id, t.name)}
                                                                        disabled={busyId === tKey}
                                                                        className="px-2 py-0.5 rounded bg-[#5838d6] text-white text-[10px] flex items-center gap-1"
                                                                    >
                                                                        <Play size={10} />
                                                                        <span>{busyId === tKey ? 'Running' : 'Test Call'}</span>
                                                                    </button>
                                                                </div>
                                                                {t.description && (
                                                                    <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                                                                        {t.description}
                                                                    </div>
                                                                )}
                                                                <input
                                                                    type="text"
                                                                    value={toolArgsDraft[tKey] || ''}
                                                                    onChange={(e) =>
                                                                        setToolArgsDraft((prev) => ({
                                                                            ...prev,
                                                                            [tKey]: e.target.value,
                                                                        }))
                                                                    }
                                                                    placeholder='JSON arguments, e.g. {"path": "."}'
                                                                    className={inputCls}
                                                                />
                                                                {res && (
                                                                    <pre
                                                                        className={`text-[10.5px] font-mono p-2 rounded-lg overflow-x-auto max-h-32 ${
                                                                            res.ok
                                                                                ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                                                                                : 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                                                                        }`}
                                                                    >
                                                                        {res.text}
                                                                    </pre>
                                                                )}
                                                            </div>
                                                        );
                                                    })}
                                                    {srv.runtime.tools.length === 0 && (
                                                        <div className="text-[11px] text-[#6d6b80]">
                                                            Server reported 0 tools.
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>

            {/* ACP Section */}
            <div className="pt-4 border-t border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] space-y-3">
                <div className="flex items-center justify-between gap-2">
                    <div>
                        <h3 className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8] flex items-center gap-1.5">
                            <Bot size={14} className="text-[#7c5cff]" />
                            <span>ACP Agents (Agent Client Protocol)</span>
                        </h3>
                        <p className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0] mt-0.5">
                            Connect external ACP-compatible coding agents (Gemini CLI, Goose, Shilpi Daemon) directly in the Agent engine selector.
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={() => {
                            setAcpEditingId(undefined);
                            setAcpName('');
                            setAcpDesc('');
                            setAcpCommand('');
                            setAcpArgs('');
                            setAcpEnvText('');
                            setShowAcpForm((v) => !v);
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-[#5838d6] hover:bg-[#492bb8] text-white text-[11px] font-medium flex items-center gap-1 shrink-0"
                    >
                        <Plus size={12} />
                        <span>Add ACP Agent</span>
                    </button>
                </div>

                {acpPresets.length > 0 && (
                    <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[10.5px] text-[#6d6b80] dark:text-[#9a97b0]">Presets:</span>
                        {acpPresets.map((pr) => (
                            <button
                                key={pr.name}
                                type="button"
                                onClick={() => {
                                    setAcpEditingId(undefined);
                                    setAcpName(pr.name);
                                    setAcpDesc(pr.description);
                                    setAcpCommand(pr.command);
                                    setAcpArgs((pr.args || []).join(' '));
                                    setAcpEnvText('');
                                    setShowAcpForm(true);
                                }}
                                className="px-2 py-0.5 rounded-md bg-black/[0.04] dark:bg-white/[0.06] hover:bg-[#7c5cff]/15 text-[10.5px] text-[#16151f] dark:text-slate-200 transition-colors"
                            >
                                + {pr.name}
                            </button>
                        ))}
                    </div>
                )}

                {showAcpForm && (
                    <div className="rounded-2xl border border-[#7c5cff]/35 bg-white dark:bg-[#191826] p-4 space-y-3 text-xs">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <label className="block">
                                <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                    Agent Name
                                </span>
                                <input
                                    type="text"
                                    value={acpName}
                                    onChange={(e) => setAcpName(e.target.value)}
                                    placeholder="e.g. Gemini CLI"
                                    className={inputCls}
                                />
                            </label>
                            <label className="block">
                                <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                    Description (optional)
                                </span>
                                <input
                                    type="text"
                                    value={acpDesc}
                                    onChange={(e) => setAcpDesc(e.target.value)}
                                    placeholder="External ACP stdio coding agent"
                                    className={inputCls}
                                />
                            </label>
                            <label className="block">
                                <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                    Command
                                </span>
                                <input
                                    type="text"
                                    value={acpCommand}
                                    onChange={(e) => setAcpCommand(e.target.value)}
                                    placeholder="gemini or goose or python"
                                    className={inputCls}
                                />
                            </label>
                            <label className="block">
                                <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                    Arguments
                                </span>
                                <input
                                    type="text"
                                    value={acpArgs}
                                    onChange={(e) => setAcpArgs(e.target.value)}
                                    placeholder="--experimental-acp"
                                    className={inputCls}
                                />
                            </label>
                        </div>
                        <label className="block">
                            <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                Environment Variables (optional KEY=VALUE per line)
                            </span>
                            <textarea
                                rows={2}
                                value={acpEnvText}
                                onChange={(e) => setAcpEnvText(e.target.value)}
                                className={inputCls}
                            />
                        </label>
                        {acpFormErr && <div className="text-[11px] text-rose-600 dark:text-rose-400">{acpFormErr}</div>}
                        <div className="flex justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setShowAcpForm(false)}
                                className="px-3 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px]"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={() => void handleSaveAcp()}
                                className="px-3.5 py-1 rounded-lg bg-[#5838d6] hover:bg-[#492bb8] text-white text-[11px] font-medium"
                            >
                                Save Agent
                            </button>
                        </div>
                    </div>
                )}

                {acpAgents.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-[rgba(22,21,40,0.14)] dark:border-white/10 p-4 text-center text-xs text-[#6d6b80] dark:text-[#9a97b0]">
                        No external ACP agents configured. Click a preset above or <span className="font-semibold">Add ACP Agent</span>.
                    </div>
                ) : (
                    <div className="space-y-2.5">
                        {acpAgents.map((ag) => {
                            const test = acpTestResults[ag.id];
                            return (
                                <div
                                    key={ag.id}
                                    className="rounded-2xl border border-[rgba(22,21,40,0.09)] dark:border-white/[0.08] bg-white dark:bg-[#191826] p-3.5 space-y-2"
                                >
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="min-w-0">
                                            <div className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                                                {ag.name}
                                            </div>
                                            {ag.description && (
                                                <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                                                    {ag.description}
                                                </div>
                                            )}
                                            <div className="text-[11px] font-mono text-[#6d6b80] dark:text-[#9a97b0] truncate mt-0.5">
                                                {[ag.command, ...(ag.args || [])].join(' ')}
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-2 shrink-0">
                                            <button
                                                type="button"
                                                onClick={() => void handleTestAcp(ag)}
                                                disabled={busyId === `acp:${ag.id}`}
                                                className="px-2.5 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px] font-medium hover:border-[#7c5cff] flex items-center gap-1 disabled:opacity-50"
                                            >
                                                <Zap size={11} className="text-[#7c5cff]" />
                                                <span>{busyId === `acp:${ag.id}` ? 'Testing...' : 'Test Handshake'}</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={async () => {
                                                    await window.electronAPI?.acp?.deleteAgent(ag.id);
                                                    await refresh();
                                                    onChanged?.();
                                                }}
                                                title="Delete ACP agent"
                                                className="p-1 rounded-lg text-[#6d6b80] hover:text-rose-600 hover:bg-rose-500/10"
                                            >
                                                <Trash2 size={13} />
                                            </button>
                                            <ToggleSwitch
                                                checked={ag.enabled}
                                                title={ag.enabled ? 'Disable agent' : 'Enable agent'}
                                                onClick={async () => {
                                                    await window.electronAPI?.acp?.toggleAgent({
                                                        id: ag.id,
                                                        enabled: !ag.enabled,
                                                    });
                                                    await refresh();
                                                    onChanged?.();
                                                }}
                                            />
                                        </div>
                                    </div>
                                    {test && (
                                        <div
                                            className={`text-[11px] flex items-center gap-1.5 ${
                                                test.ok
                                                    ? 'text-emerald-700 dark:text-emerald-300'
                                                    : 'text-rose-600 dark:text-rose-400'
                                            }`}
                                        >
                                            {test.ok ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />}
                                            <span>{test.msg}</span>
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
};

export const ContextTab: React.FC<ContextTabProps> = ({ workspaceRoot, inputCls, onChanged }) => {
    const [subTab, setSubTab] = useState<'rules' | 'skills' | 'knowledge'>('rules');
    const [rules, setRules] = useState<ContextRuleItem[]>([]);
    const [skills, setSkills] = useState<ContextSkillItem[]>([]);
    const [knowledge, setKnowledge] = useState<ContextKnowledgeEntry[]>([]);
    const [autoLearn, setAutoLearn] = useState(false);

    // Rule editor state
    const [showRuleForm, setShowRuleForm] = useState(false);
    const [ruleFilePath, setRuleFilePath] = useState<string | undefined>(undefined);
    const [ruleScope, setRuleScope] = useState<'workspace' | 'global'>(workspaceRoot ? 'workspace' : 'global');
    const [ruleName, setRuleName] = useState('');
    const [ruleDesc, setRuleDesc] = useState('');
    const [ruleMode, setRuleMode] = useState<'always' | 'glob' | 'manual'>('always');
    const [ruleGlobs, setRuleGlobs] = useState('');
    const [ruleContent, setRuleContent] = useState('');

    // Skill editor state
    const [showSkillForm, setShowSkillForm] = useState(false);
    const [skillDirPath, setSkillDirPath] = useState<string | undefined>(undefined);
    const [skillScope, setSkillScope] = useState<'workspace' | 'global'>(workspaceRoot ? 'workspace' : 'global');
    const [skillName, setSkillName] = useState('');
    const [skillDesc, setSkillDesc] = useState('');
    const [skillInstructions, setSkillInstructions] = useState('');

    // Knowledge editor state
    const [showKnowForm, setShowKnowForm] = useState(false);
    const [knowId, setKnowId] = useState<string | undefined>(undefined);
    const [knowTopic, setKnowTopic] = useState('');
    const [knowCat, setKnowCat] = useState('general');
    const [knowContent, setKnowContent] = useState('');

    const refresh = useCallback(async () => {
        const ctx = window.electronAPI?.context;
        if (!ctx) return;
        const [r, s, k] = await Promise.all([
            ctx.listRules(workspaceRoot),
            ctx.listSkills(workspaceRoot),
            ctx.getKnowledge(workspaceRoot),
        ]);
        setRules(r || []);
        setSkills(s || []);
        setAutoLearn(Boolean(k?.autoLearnEnabled));
        setKnowledge(k?.entries || []);
    }, [workspaceRoot]);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    const saveRule = async () => {
        const ctx = window.electronAPI?.context;
        if (!ctx || !ruleName.trim() || !ruleContent.trim()) return;
        await ctx.saveRule({
            filePath: ruleFilePath,
            scope: ruleScope === 'workspace' && workspaceRoot ? 'workspace' : 'global',
            workspaceRoot: ruleScope === 'workspace' ? workspaceRoot : null,
            name: ruleName.trim(),
            description: ruleDesc.trim() || undefined,
            mode: ruleMode,
            globs:
                ruleMode === 'glob'
                    ? ruleGlobs
                          .split(',')
                          .map((g) => g.trim())
                          .filter(Boolean)
                    : [],
            content: ruleContent,
        });
        setShowRuleForm(false);
        setRuleFilePath(undefined);
        await refresh();
        onChanged?.();
    };

    const saveSkill = async () => {
        const ctx = window.electronAPI?.context;
        if (!ctx || !skillName.trim() || !skillInstructions.trim()) return;
        await ctx.saveSkill({
            dirPath: skillDirPath,
            scope: skillScope === 'workspace' && workspaceRoot ? 'workspace' : 'global',
            workspaceRoot: skillScope === 'workspace' ? workspaceRoot : null,
            name: skillName.trim(),
            description: skillDesc.trim() || skillName.trim(),
            instructions: skillInstructions,
        });
        setShowSkillForm(false);
        setSkillDirPath(undefined);
        await refresh();
        onChanged?.();
    };

    const saveKnowledge = async () => {
        const ctx = window.electronAPI?.context;
        if (!ctx || !knowTopic.trim() || !knowContent.trim()) return;
        await ctx.upsertKnowledge({
            workspaceRoot,
            id: knowId,
            topic: knowTopic.trim(),
            category: knowCat.trim() || 'general',
            content: knowContent.trim(),
            source: 'user',
            enabled: true,
        });
        setShowKnowForm(false);
        setKnowId(undefined);
        await refresh();
        onChanged?.();
    };

    return (
        <div className="space-y-4">
            {/* Sub-pills */}
            <div className="flex items-center gap-1.5 flex-wrap">
                {[
                    { id: 'rules' as const, label: `Rules (${rules.length})`, icon: <FileText size={12} /> },
                    { id: 'skills' as const, label: `Skills (${skills.length})`, icon: <BookOpen size={12} /> },
                    { id: 'knowledge' as const, label: `Knowledge (${knowledge.length})`, icon: <Brain size={12} /> },
                ].map((item) => (
                    <button
                        key={item.id}
                        type="button"
                        onClick={() => setSubTab(item.id)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1.5 transition-colors ${
                            subTab === item.id
                                ? 'bg-[#5838d6] text-white'
                                : 'bg-black/[0.04] dark:bg-white/[0.06] text-[#16151f] dark:text-[#f3f2f8] hover:bg-[#7c5cff]/12'
                        }`}
                    >
                        {item.icon}
                        <span>{item.label}</span>
                    </button>
                ))}
            </div>

            {subTab === 'rules' && (
                <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                        <p className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                            Auto-discovered from <span className="font-mono">AGENTS.md</span>,{' '}
                            <span className="font-mono">SHILPI.md</span>,{' '}
                            <span className="font-mono">.agents/rules/*.md</span>, and global rules.
                        </p>
                        <button
                            type="button"
                            onClick={() => {
                                setRuleFilePath(undefined);
                                setRuleScope(workspaceRoot ? 'workspace' : 'global');
                                setRuleName('');
                                setRuleDesc('');
                                setRuleMode('always');
                                setRuleGlobs('**/*.ts, **/*.tsx');
                                setRuleContent('');
                                setShowRuleForm((v) => !v);
                            }}
                            className="px-2.5 py-1 rounded-lg bg-[#5838d6] hover:bg-[#492bb8] text-white text-[11px] font-medium flex items-center gap-1 shrink-0"
                        >
                            <Plus size={12} />
                            <span>New Rule</span>
                        </button>
                    </div>

                    {showRuleForm && (
                        <div className="rounded-2xl border border-[#7c5cff]/35 bg-white dark:bg-[#191826] p-4 space-y-2.5 text-xs">
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                <input
                                    type="text"
                                    value={ruleName}
                                    onChange={(e) => setRuleName(e.target.value)}
                                    placeholder="Rule name (e.g. TypeScript Strict)"
                                    className={inputCls}
                                />
                                <select
                                    value={ruleScope}
                                    disabled={Boolean(ruleFilePath)}
                                    onChange={(e) => setRuleScope(e.target.value as 'workspace' | 'global')}
                                    className={inputCls}
                                >
                                    {workspaceRoot && <option value="workspace">Workspace (.shilpi/rules)</option>}
                                    <option value="global">Global</option>
                                </select>
                                <select
                                    value={ruleMode}
                                    onChange={(e) => setRuleMode(e.target.value as 'always' | 'glob' | 'manual')}
                                    className={inputCls}
                                >
                                    <option value="always">Always Active</option>
                                    <option value="glob">Glob-Triggered</option>
                                    <option value="manual">Manual Only</option>
                                </select>
                            </div>
                            {ruleMode === 'glob' && (
                                <input
                                    type="text"
                                    value={ruleGlobs}
                                    onChange={(e) => setRuleGlobs(e.target.value)}
                                    placeholder="Glob patterns (comma-separated), e.g. **/*.py, agent/**"
                                    className={inputCls}
                                />
                            )}
                            <input
                                type="text"
                                value={ruleDesc}
                                onChange={(e) => setRuleDesc(e.target.value)}
                                placeholder="Short description (optional)"
                                className={inputCls}
                            />
                            <textarea
                                rows={4}
                                value={ruleContent}
                                onChange={(e) => setRuleContent(e.target.value)}
                                placeholder="Markdown instructions for Shilpi..."
                                className={inputCls}
                            />
                            <div className="flex justify-end gap-2">
                                <button
                                    type="button"
                                    onClick={() => setShowRuleForm(false)}
                                    className="px-3 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px]"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    onClick={() => void saveRule()}
                                    className="px-3.5 py-1 rounded-lg bg-[#5838d6] text-white text-[11px] font-medium"
                                >
                                    Save Rule
                                </button>
                            </div>
                        </div>
                    )}

                    <div className="space-y-2">
                        {rules.map((r) => (
                            <div
                                key={r.id}
                                className="rounded-2xl border border-[rgba(22,21,40,0.09)] dark:border-white/[0.08] bg-white dark:bg-[#191826] p-3 flex items-start justify-between gap-3"
                            >
                                <div className="min-w-0">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                                            {r.name}
                                        </span>
                                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.07] uppercase">
                                            {r.scope}
                                        </span>
                                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 uppercase">
                                            {r.mode}
                                        </span>
                                        {r.globs.map((g) => (
                                            <span
                                                key={g}
                                                className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-500/12 text-amber-700 dark:text-amber-300"
                                            >
                                                {g}
                                            </span>
                                        ))}
                                    </div>
                                    <div className="text-[10.5px] font-mono text-[#6d6b80] dark:text-[#9a97b0] truncate mt-0.5">
                                        {r.filePath}
                                    </div>
                                    <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0] line-clamp-2 mt-1">
                                        {r.content}
                                    </div>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setRuleFilePath(r.filePath);
                                            setRuleScope(r.scope);
                                            setRuleName(r.name);
                                            setRuleDesc(r.description || '');
                                            setRuleMode(r.mode);
                                            setRuleGlobs(r.globs.join(', '));
                                            setRuleContent(r.content);
                                            setShowRuleForm(true);
                                        }}
                                        title="Edit rule"
                                        className="p-1 rounded-lg text-[#6d6b80] hover:text-[#5838d6]"
                                    >
                                        <Edit3 size={13} />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={async () => {
                                            await window.electronAPI?.context?.deleteRule(r.filePath);
                                            await refresh();
                                            onChanged?.();
                                        }}
                                        title="Delete rule file"
                                        className="p-1 rounded-lg text-[#6d6b80] hover:text-rose-600"
                                    >
                                        <Trash2 size={13} />
                                    </button>
                                    <ToggleSwitch
                                        checked={r.enabled}
                                        onClick={async () => {
                                            await window.electronAPI?.context?.toggleRule({
                                                id: r.id,
                                                enabled: !r.enabled,
                                            });
                                            await refresh();
                                            onChanged?.();
                                        }}
                                    />
                                </div>
                            </div>
                        ))}
                        {rules.length === 0 && (
                            <div className="rounded-2xl border border-dashed border-[rgba(22,21,40,0.14)] dark:border-white/10 p-4 text-center text-xs text-[#6d6b80]">
                                No rules found yet. Create one or add an <span className="font-mono">AGENTS.md</span> file in your workspace.
                            </div>
                        )}
                    </div>
                </div>
            )}

            {subTab === 'skills' && (
                <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                        <p className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                            Indexed cleanly into system context; full <span className="font-mono">SKILL.md</span> instructions load on <span className="font-mono">/skill-name</span> invocation.
                        </p>
                        <button
                            type="button"
                            onClick={() => {
                                setSkillDirPath(undefined);
                                setSkillScope(workspaceRoot ? 'workspace' : 'global');
                                setSkillName('');
                                setSkillDesc('');
                                setSkillInstructions('');
                                setShowSkillForm((v) => !v);
                            }}
                            className="px-2.5 py-1 rounded-lg bg-[#5838d6] hover:bg-[#492bb8] text-white text-[11px] font-medium flex items-center gap-1 shrink-0"
                        >
                            <Plus size={12} />
                            <span>New Skill</span>
                        </button>
                    </div>

                    {showSkillForm && (
                        <div className="rounded-2xl border border-[#7c5cff]/35 bg-white dark:bg-[#191826] p-4 space-y-2.5 text-xs">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <input
                                    type="text"
                                    value={skillName}
                                    onChange={(e) => setSkillName(e.target.value)}
                                    placeholder="Skill slug (e.g. api-reviewer)"
                                    className={inputCls}
                                />
                                <select
                                    value={skillScope}
                                    disabled={Boolean(skillDirPath)}
                                    onChange={(e) => setSkillScope(e.target.value as 'workspace' | 'global')}
                                    className={inputCls}
                                >
                                    {workspaceRoot && <option value="workspace">Workspace (.shilpi/skills)</option>}
                                    <option value="global">Global</option>
                                </select>
                            </div>
                            <input
                                type="text"
                                value={skillDesc}
                                onChange={(e) => setSkillDesc(e.target.value)}
                                placeholder="One-line description shown in slash autocomplete and index"
                                className={inputCls}
                            />
                            <textarea
                                rows={5}
                                value={skillInstructions}
                                onChange={(e) => setSkillInstructions(e.target.value)}
                                placeholder="Step-by-step instructions loaded when /skill-slug is invoked..."
                                className={inputCls}
                            />
                            <div className="flex justify-end gap-2">
                                <button
                                    type="button"
                                    onClick={() => setShowSkillForm(false)}
                                    className="px-3 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px]"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    onClick={() => void saveSkill()}
                                    className="px-3.5 py-1 rounded-lg bg-[#5838d6] text-white text-[11px] font-medium"
                                >
                                    Save Skill
                                </button>
                            </div>
                        </div>
                    )}

                    <div className="space-y-2">
                        {skills.map((s) => (
                            <div
                                key={s.id}
                                className="rounded-2xl border border-[rgba(22,21,40,0.09)] dark:border-white/[0.08] bg-white dark:bg-[#191826] p-3 flex items-start justify-between gap-3"
                            >
                                <div className="min-w-0">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="text-xs font-mono font-semibold text-[#5838d6] dark:text-[#a78bfa]">
                                            /{s.name}
                                        </span>
                                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.07] uppercase">
                                            {s.scope}
                                        </span>
                                        {s.scripts.length > 0 && (
                                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/12 text-emerald-700 dark:text-emerald-300">
                                                {s.scripts.length} script(s)
                                            </span>
                                        )}
                                    </div>
                                    <div className="text-[11px] text-[#16151f] dark:text-[#f3f2f8] mt-0.5">
                                        {s.description}
                                    </div>
                                    <div className="text-[10.5px] font-mono text-[#6d6b80] dark:text-[#9a97b0] truncate mt-0.5">
                                        {s.filePath}
                                    </div>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setSkillDirPath(s.dirPath);
                                            setSkillScope(s.scope);
                                            setSkillName(s.name);
                                            setSkillDesc(s.description);
                                            setSkillInstructions(s.instructions);
                                            setShowSkillForm(true);
                                        }}
                                        title="Edit skill"
                                        className="p-1 rounded-lg text-[#6d6b80] hover:text-[#5838d6]"
                                    >
                                        <Edit3 size={13} />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={async () => {
                                            await window.electronAPI?.context?.deleteSkill(s.dirPath);
                                            await refresh();
                                            onChanged?.();
                                        }}
                                        title="Delete skill folder"
                                        className="p-1 rounded-lg text-[#6d6b80] hover:text-rose-600"
                                    >
                                        <Trash2 size={13} />
                                    </button>
                                    <ToggleSwitch
                                        checked={s.enabled}
                                        onClick={async () => {
                                            await window.electronAPI?.context?.toggleSkill({
                                                id: s.id,
                                                enabled: !s.enabled,
                                            });
                                            await refresh();
                                            onChanged?.();
                                        }}
                                    />
                                </div>
                            </div>
                        ))}
                        {skills.length === 0 && (
                            <div className="rounded-2xl border border-dashed border-[rgba(22,21,40,0.14)] dark:border-white/10 p-4 text-center text-xs text-[#6d6b80]">
                                No skills found yet. Add a skill in <span className="font-mono">.agents/skills/&lt;name&gt;/SKILL.md</span> or click <span className="font-semibold">New Skill</span>.
                            </div>
                        )}
                    </div>
                </div>
            )}

            {subTab === 'knowledge' && (
                <div className="space-y-3">
                    <div className="rounded-2xl border border-[rgba(22,21,40,0.09)] dark:border-white/[0.08] bg-white dark:bg-[#191826] p-3.5 flex items-center justify-between gap-3">
                        <div>
                            <div className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                                Auto-learn Project Knowledge (Opt-in)
                            </div>
                            <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                                Off by default. When enabled, Shilpi may save concise architectural notes per workspace; every entry is inspectable and editable here.
                            </div>
                        </div>
                        <ToggleSwitch
                            checked={autoLearn}
                            onClick={async () => {
                                await window.electronAPI?.context?.setAutoLearn(!autoLearn);
                                await refresh();
                                onChanged?.();
                            }}
                        />
                    </div>

                    <div className="flex items-center justify-end gap-2">
                        {knowledge.length > 0 && (
                            <button
                                type="button"
                                onClick={async () => {
                                    await window.electronAPI?.context?.clearKnowledge(workspaceRoot);
                                    await refresh();
                                    onChanged?.();
                                }}
                                className="px-2.5 py-1 rounded-lg border border-rose-500/30 text-rose-600 dark:text-rose-400 text-[11px]"
                            >
                                Clear All
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => {
                                setKnowId(undefined);
                                setKnowTopic('');
                                setKnowCat('general');
                                setKnowContent('');
                                setShowKnowForm((v) => !v);
                            }}
                            className="px-2.5 py-1 rounded-lg bg-[#5838d6] hover:bg-[#492bb8] text-white text-[11px] font-medium flex items-center gap-1"
                        >
                            <Plus size={12} />
                            <span>Add Knowledge</span>
                        </button>
                    </div>

                    {showKnowForm && (
                        <div className="rounded-2xl border border-[#7c5cff]/35 bg-white dark:bg-[#191826] p-4 space-y-2.5 text-xs">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <input
                                    type="text"
                                    value={knowTopic}
                                    onChange={(e) => setKnowTopic(e.target.value)}
                                    placeholder="Topic (e.g. Build & Test Commands)"
                                    className={inputCls}
                                />
                                <input
                                    type="text"
                                    value={knowCat}
                                    onChange={(e) => setKnowCat(e.target.value)}
                                    placeholder="Category (architecture, conventions, pitfalls...)"
                                    className={inputCls}
                                />
                            </div>
                            <textarea
                                rows={3}
                                value={knowContent}
                                onChange={(e) => setKnowContent(e.target.value)}
                                placeholder="Concise reusable insight for this workspace..."
                                className={inputCls}
                            />
                            <div className="flex justify-end gap-2">
                                <button
                                    type="button"
                                    onClick={() => setShowKnowForm(false)}
                                    className="px-3 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px]"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    onClick={() => void saveKnowledge()}
                                    className="px-3.5 py-1 rounded-lg bg-[#5838d6] text-white text-[11px] font-medium"
                                >
                                    Save Memory
                                </button>
                            </div>
                        </div>
                    )}

                    <div className="space-y-2">
                        {knowledge.map((entry) => (
                            <div
                                key={entry.id}
                                className="rounded-2xl border border-[rgba(22,21,40,0.09)] dark:border-white/[0.08] bg-white dark:bg-[#191826] p-3 flex items-start justify-between gap-3"
                            >
                                <div className="min-w-0">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                                            {entry.topic}
                                        </span>
                                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.07]">
                                            {entry.category}
                                        </span>
                                        <span
                                            className={`text-[10px] font-mono px-1.5 py-0.5 rounded uppercase ${
                                                entry.source === 'agent'
                                                    ? 'bg-purple-500/15 text-purple-700 dark:text-purple-300'
                                                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                            }`}
                                        >
                                            {entry.source}
                                        </span>
                                    </div>
                                    <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0] mt-1">
                                        {entry.content}
                                    </div>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setKnowId(entry.id);
                                            setKnowTopic(entry.topic);
                                            setKnowCat(entry.category);
                                            setKnowContent(entry.content);
                                            setShowKnowForm(true);
                                        }}
                                        title="Edit memory"
                                        className="p-1 rounded-lg text-[#6d6b80] hover:text-[#5838d6]"
                                    >
                                        <Edit3 size={13} />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={async () => {
                                            await window.electronAPI?.context?.deleteKnowledge({
                                                workspaceRoot,
                                                id: entry.id,
                                            });
                                            await refresh();
                                            onChanged?.();
                                        }}
                                        title="Delete memory"
                                        className="p-1 rounded-lg text-[#6d6b80] hover:text-rose-600"
                                    >
                                        <Trash2 size={13} />
                                    </button>
                                    <ToggleSwitch
                                        checked={entry.enabled}
                                        onClick={async () => {
                                            await window.electronAPI?.context?.upsertKnowledge({
                                                workspaceRoot,
                                                id: entry.id,
                                                topic: entry.topic,
                                                category: entry.category,
                                                content: entry.content,
                                                source: entry.source,
                                                enabled: !entry.enabled,
                                            });
                                            await refresh();
                                            onChanged?.();
                                        }}
                                    />
                                </div>
                            </div>
                        ))}
                        {knowledge.length === 0 && (
                            <div className="rounded-2xl border border-dashed border-[rgba(22,21,40,0.14)] dark:border-white/10 p-4 text-center text-xs text-[#6d6b80]">
                                No stored memories for this workspace yet.
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
};
