import { spawn } from 'node:child_process';

export interface ShilpiAgentConfig {
    name?: string;
    model?: string;
    provider?: string;
    apiKey?: string;
    baseUrl?: string;
    workspaceRoot?: string;
    systemPrompt?: string;
    askBeforeEditing?: boolean;
    autoApproveCommands?: boolean;
    mcpServers?: Array<Record<string, any>>;
    hooks?: Array<Record<string, any>>;
}

export interface RegisteredSdkTool {
    name: string;
    description: string;
    parameters?: Record<string, any>;
    handler: (args: Record<string, any>) => Promise<any> | any;
}

export interface ShilpiClientOptions {
    daemonUrl?: string;
    remoteUrl?: string;
    remoteToken?: string;
}

export class ShilpiSdkAgent {
    private readonly tools = new Map<string, RegisteredSdkTool>();

    constructor(
        private readonly client: ShilpiClient,
        public readonly config: ShilpiAgentConfig
    ) {}

    registerTool(tool: RegisteredSdkTool): RegisteredSdkTool {
        this.tools.set(tool.name, tool);
        return tool;
    }

    async invokeRegisteredTool(name: string, args: Record<string, any> = {}): Promise<any> {
        const t = this.tools.get(name) || this.client.getRegisteredTool(name);
        if (!t) throw new Error(`Registered tool "${name}" not found`);
        return await t.handler(args);
    }

    private buildContextInstructions(): string | undefined {
        const parts: string[] = [];
        if (this.config.systemPrompt) parts.push(this.config.systemPrompt);
        const combined = [...this.client.listRegisteredTools(), ...this.tools.values()];
        if (combined.length > 0) {
            parts.push(
                'Registered SDK Tools:\n' +
                    combined.map((t) => `- \`${t.name}\`: ${t.description}`).join('\n')
            );
        }
        return parts.length > 0 ? parts.join('\n\n') : undefined;
    }

    async runStream(
        instruction: string,
        onEvent?: (ev: Record<string, any>) => void,
        opts: { workspaceRoot?: string; history?: Array<{ role: string; content: string }>; signal?: AbortSignal } = {}
    ): Promise<Array<Record<string, any>>> {
        const ws = opts.workspaceRoot || this.config.workspaceRoot || process.cwd();
        if (this.client.remoteUrl && this.client.remoteToken) {
            return this.client.runRemoteStream(instruction, {
                workspaceRoot: ws,
                model: this.config.model,
                onEvent,
                signal: opts.signal,
            });
        }
        const events: Array<Record<string, any>> = [];
        await this.client.streamDaemonRun(
            {
                instruction,
                model_name: this.config.model || 'auto',
                provider: this.config.provider,
                api_key: this.config.apiKey,
                base_url: this.config.baseUrl,
                workspace_root: ws,
                history: opts.history || [],
                ask_before_editing: Boolean(this.config.askBeforeEditing),
                auto_approve_commands: Boolean(this.config.autoApproveCommands),
                context_instructions: this.buildContextInstructions(),
                mcp_servers: this.config.mcpServers || [],
                hooks: this.config.hooks || [],
            },
            (ev) => {
                events.push(ev);
                onEvent?.(ev);
            },
            opts.signal
        );
        return events;
    }

    async run(
        instruction: string,
        opts: { workspaceRoot?: string; signal?: AbortSignal } = {}
    ): Promise<Record<string, any>> {
        const events = await this.runStream(instruction, undefined, opts);
        for (let i = events.length - 1; i >= 0; i--) {
            if (['final', 'error', 'aborted', 'run_finished'].includes(events[i].type)) {
                return events[i];
            }
        }
        return events[events.length - 1] || { type: 'error', message: 'No events received' };
    }

    async spawnSubagents(
        tasks: string[],
        opts: { workspaceRoot?: string } = {}
    ): Promise<Array<Record<string, any>>> {
        return Promise.all(
            tasks.map((t) =>
                this.run(t, opts).catch((err: any) => ({
                    type: 'error',
                    message: err?.message || String(err),
                }))
            )
        );
    }
}

export class ShilpiClient {
    public readonly daemonUrl: string;
    public remoteUrl?: string;
    public remoteToken?: string;
    private readonly tools = new Map<string, RegisteredSdkTool>();

    constructor(opts: ShilpiClientOptions = {}) {
        this.daemonUrl = (opts.daemonUrl || 'http://127.0.0.1:8000').replace(/\/+$/, '');
        if (opts.remoteUrl) this.remoteUrl = opts.remoteUrl.replace(/\/+$/, '');
        this.remoteToken = opts.remoteToken;
    }

    registerTool(tool: RegisteredSdkTool): RegisteredSdkTool {
        this.tools.set(tool.name, tool);
        return tool;
    }

    getRegisteredTool(name: string): RegisteredSdkTool | undefined {
        return this.tools.get(name);
    }

    listRegisteredTools(): RegisteredSdkTool[] {
        return Array.from(this.tools.values());
    }

    createAgent(config: ShilpiAgentConfig = {}): ShilpiSdkAgent {
        return new ShilpiSdkAgent(this, config);
    }

    async pairDevice(code: string, deviceName = 'Shilpi TS SDK', remoteUrl?: string): Promise<any> {
        const target = (remoteUrl || this.remoteUrl || '').replace(/\/+$/, '');
        if (!target) throw new Error('remoteUrl is required to pairDevice');
        const res = await fetch(`${target}/api/remote/pair`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: code.trim(), deviceName }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        if (data?.token) {
            this.remoteUrl = target;
            this.remoteToken = String(data.token);
        }
        return data;
    }

    async getStatus(since = 0): Promise<any> {
        if (this.remoteUrl && this.remoteToken) {
            const res = await fetch(`${this.remoteUrl}/api/remote/status?since=${since}`, {
                headers: { Authorization: `Bearer ${this.remoteToken}` },
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
            return data;
        }
        const res = await fetch(`${this.daemonUrl}/api/health`);
        return res.json();
    }

    async listModels(): Promise<any[]> {
        const res = await fetch(`${this.daemonUrl}/api/coding/models`);
        const data = await res.json();
        return Array.isArray(data?.models) ? data.models : [];
    }

    async approveCommand(approvalId: string, decision: 'allow' | 'always' | 'reject'): Promise<any> {
        if (this.remoteUrl && this.remoteToken) {
            const res = await fetch(`${this.remoteUrl}/api/remote/approve`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${this.remoteToken}`,
                },
                body: JSON.stringify({ approvalId, decision }),
            });
            return res.json();
        }
        const res = await fetch(`${this.daemonUrl}/api/coding/command-decision`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ approval_id: approvalId, decision }),
        });
        return res.json();
    }

    async streamDaemonRun(
        body: Record<string, any>,
        onEvent: (ev: Record<string, any>) => void,
        signal?: AbortSignal
    ): Promise<void> {
        const res = await fetch(`${this.daemonUrl}/api/coding/run-stream`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal,
        });
        if (!res.ok || !res.body) {
            throw new Error(await res.text().catch(() => `HTTP ${res.status}`));
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';
            for (const line of lines) {
                const tr = line.trim();
                if (!tr) continue;
                try {
                    onEvent(JSON.parse(tr));
                } catch {}
            }
        }
        if (buffer.trim()) {
            try {
                onEvent(JSON.parse(buffer.trim()));
            } catch {}
        }
    }

    async runRemoteStream(
        instruction: string,
        opts: { workspaceRoot?: string; model?: string; onEvent?: (ev: Record<string, any>) => void; signal?: AbortSignal } = {}
    ): Promise<Array<Record<string, any>>> {
        if (!this.remoteUrl || !this.remoteToken) {
            throw new Error('Remote URL and token required');
        }
        const startSnap = await this.getStatus(0);
        let seenSeq = Math.max(0, ...(startSnap.recentEvents || []).map((e: any) => Number(e.seq || 0)));

        const startRes = await fetch(`${this.remoteUrl}/api/remote/run`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${this.remoteToken}`,
            },
            body: JSON.stringify({
                instruction,
                workspaceRoot: opts.workspaceRoot,
                model: opts.model,
            }),
            signal: opts.signal,
        });
        const started = await startRes.json();
        if (!startRes.ok) throw new Error(started?.error || `HTTP ${startRes.status}`);
        const runId = started.runId;
        const collected: Array<Record<string, any>> = [];

        while (!opts.signal?.aborted) {
            const snap = await this.getStatus(seenSeq);
            for (const pkt of snap.recentEvents || []) {
                if (Number(pkt.seq) > seenSeq) seenSeq = Number(pkt.seq);
                const ev = pkt.event || {};
                if (runId && ev.runId && ev.runId !== runId) continue;
                collected.push(ev);
                opts.onEvent?.(ev);
                if (['run_finished', 'final', 'aborted'].includes(ev.type)) {
                    return collected;
                }
            }
            await new Promise((r) => setTimeout(r, 350));
        }
        return collected;
    }

    async subscribeEvents(
        onEvent: (packet: { seq: number; timestamp: number; event: Record<string, any> }) => void,
        opts: { sinceSeq?: number; signal?: AbortSignal } = {}
    ): Promise<void> {
        if (!this.remoteUrl || !this.remoteToken) {
            throw new Error('subscribeEvents requires remoteUrl & remoteToken');
        }
        const res = await fetch(
            `${this.remoteUrl}/api/remote/events?since=${opts.sinceSeq || 0}`,
            {
                headers: { Authorization: `Bearer ${this.remoteToken}` },
                signal: opts.signal,
            }
        );
        if (!res.ok || !res.body) {
            throw new Error(`SSE HTTP ${res.status}`);
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.split(/\r?\n\r?\n/);
            buffer = blocks.pop() || '';
            for (const blk of blocks) {
                const dataLines = blk
                    .split(/\r?\n/)
                    .filter((l) => l.startsWith('data:'))
                    .map((l) => l.slice(5).trim());
                if (dataLines.length > 0) {
                    try {
                        onEvent(JSON.parse(dataLines.join('\n')));
                    } catch {}
                }
            }
        }
    }

    async runAcpStdio(params: {
        command?: string;
        args?: string[];
        cwd?: string;
        workspaceRoot?: string;
        instruction: string;
        onEvent?: (ev: Record<string, any>) => void;
    }): Promise<any> {
        const targetWorkspace = params.workspaceRoot || params.cwd || process.cwd();
        const serverCwd = params.cwd && !params.workspaceRoot ? process.cwd() : params.cwd || process.cwd();
        const proc = spawn(params.command || 'python', params.args || ['-m', 'agent.acp_server'], {
            cwd: serverCwd,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
        });
        let nextId = 1;
        let buf = '';
        let stderrBuf = '';
        const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

        const rejectAllPending = (err: Error) => {
            for (const entry of pending.values()) {
                entry.reject(err);
            }
            pending.clear();
        };

        proc.stderr?.on('data', (chunk: Buffer) => {
            stderrBuf += chunk.toString('utf-8');
        });
        proc.on('error', (err: Error) => {
            rejectAllPending(err);
        });
        proc.on('close', (code: number | null) => {
            if (pending.size > 0) {
                rejectAllPending(
                    new Error(`ACP server exited with code ${code}${stderrBuf ? `: ${stderrBuf.trim()}` : ''}`)
                );
            }
        });

        proc.stdout?.on('data', (chunk: Buffer) => {
            buf += chunk.toString('utf-8');
            const lines = buf.split(/\r?\n/);
            buf = lines.pop() || '';
            for (const line of lines) {
                const tr = line.trim();
                if (!tr) continue;
                try {
                    const msg = JSON.parse(tr);
                    if (msg.method === 'session/update') {
                        params.onEvent?.(msg.params || {});
                    }
                    if (typeof msg.id === 'number' && pending.has(msg.id)) {
                        const entry = pending.get(msg.id)!;
                        pending.delete(msg.id);
                        if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
                        else entry.resolve(msg.result);
                    }
                } catch {}
            }
        });

        const rpc = (method: string, rpcParams: Record<string, any>) =>
            new Promise<any>((resolve, reject) => {
                if (proc.exitCode !== null || proc.killed) {
                    reject(new Error(`ACP server is not running (exit=${proc.exitCode})`));
                    return;
                }
                const id = nextId++;
                pending.set(id, { resolve, reject });
                proc.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: rpcParams }) + '\n');
            });

        try {
            await rpc('initialize', { protocolVersion: 1, clientInfo: { name: 'shilpi-ts-sdk', version: '1.0.0' } });
            const sess = await rpc('session/new', { cwd: targetWorkspace, mcpServers: [] });
            return await rpc('session/prompt', {
                sessionId: sess.sessionId,
                prompt: [{ type: 'text', text: params.instruction }],
            });
        } finally {
            try {
                proc.kill();
            } catch {}
        }
    }
}
