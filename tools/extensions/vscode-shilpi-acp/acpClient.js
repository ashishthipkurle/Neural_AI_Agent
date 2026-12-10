'use strict';

const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');

/**
 * Zero-dependency newline-delimited JSON-RPC 2.0 ACP stdio client
 * compatible with `python -m agent.acp_server` and other ACP agents.
 */
class ShilpiAcpStdioClient extends EventEmitter {
    /**
     * @param {{ command?: string; args?: string[]; cwd?: string; env?: Record<string, string | undefined>; requestTimeoutMs?: number }} [options]
     */
    constructor(options = {}) {
        super();
        this.command = options.command || 'python';
        this.args = Array.isArray(options.args) ? options.args : ['-m', 'agent.acp_server'];
        this.cwd = options.cwd || process.cwd();
        this.env = { ...process.env, ...(options.env || {}) };
        this.requestTimeoutMs = options.requestTimeoutMs || 60000;
        this.proc = null;
        this.nextId = 1;
        this.pending = new Map();
        this.buffer = '';
        this.sessionId = null;
        this.initializedInfo = null;
    }

    start() {
        if (this.proc) return;
        this.proc = spawn(this.command, this.args, {
            cwd: this.cwd,
            env: this.env,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
        });

        this.proc.stdout.setEncoding('utf8');
        this.proc.stdout.on('data', (chunk) => this._handleStdout(chunk));

        this.proc.stderr.setEncoding('utf8');
        this.proc.stderr.on('data', (chunk) => {
            this.emit('stderr', String(chunk));
        });

        this.proc.on('exit', (code, signal) => {
            for (const [id, entry] of this.pending.entries()) {
                clearTimeout(entry.timer);
                entry.reject(new Error(`ACP server exited (code=${code}, signal=${signal}) before resolving request ${id}`));
            }
            this.pending.clear();
            this.proc = null;
            this.sessionId = null;
            this.emit('exit', { code, signal });
        });

        this.proc.on('error', (err) => {
            this.emit('error', err);
        });
    }

    _handleStdout(chunk) {
        this.buffer += chunk;
        let idx;
        while ((idx = this.buffer.indexOf('\n')) >= 0) {
            const rawLine = this.buffer.slice(0, idx).trim();
            this.buffer = this.buffer.slice(idx + 1);
            if (!rawLine) continue;
            let msg;
            try {
                msg = JSON.parse(rawLine);
            } catch {
                continue;
            }
            this._dispatchMessage(msg);
        }
    }

    _dispatchMessage(msg) {
        if (!msg || typeof msg !== 'object') return;
        if (Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== null && !msg.method) {
            const entry = this.pending.get(msg.id);
            if (!entry) return;
            clearTimeout(entry.timer);
            this.pending.delete(msg.id);
            if (msg.error) {
                const err = new Error(msg.error.message || 'ACP JSON-RPC error');
                err.code = msg.error.code;
                entry.reject(err);
            } else {
                entry.resolve(msg.result);
            }
            return;
        }
        if (msg.method === 'session/update') {
            this.emit('update', msg.params || {});
        } else if (typeof msg.method === 'string') {
            this.emit('notification', msg);
        }
    }

    request(method, params = {}, timeoutMs = this.requestTimeoutMs) {
        this.start();
        const id = this.nextId++;
        const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';

        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`ACP request "${method}" timed out after ${timeoutMs}ms`));
            }, timeoutMs);
            this.pending.set(id, { resolve, reject, timer });
            this.proc.stdin.write(payload, 'utf8');
        });
    }

    notify(method, params = {}) {
        if (!this.proc || !this.proc.stdin.writable) return;
        const payload = JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n';
        this.proc.stdin.write(payload, 'utf8');
    }

    async initialize() {
        const result = await this.request('initialize', {
            protocolVersion: 1,
            clientInfo: { name: 'vscode-shilpi-acp', version: '1.0.0' },
        });
        this.initializedInfo = result;
        return result;
    }

    async ensureSession(cwd = this.cwd, mcpServers = []) {
        if (!this.initializedInfo) {
            await this.initialize();
        }
        if (!this.sessionId) {
            const created = await this.request('session/new', { cwd, mcpServers });
            this.sessionId = created.sessionId;
        }
        return this.sessionId;
    }

    async prompt(instruction, options = {}) {
        const sessionId = await this.ensureSession(options.cwd || this.cwd, options.mcpServers || []);
        return this.request(
            'session/prompt',
            {
                sessionId,
                prompt: [{ type: 'text', text: String(instruction || '') }],
            },
            options.timeoutMs || 180000
        );
    }

    cancel() {
        if (this.sessionId) {
            this.notify('session/cancel', { sessionId: this.sessionId });
        }
    }

    dispose() {
        if (this.proc) {
            try {
                this.proc.kill();
            } catch {
                // ignore kill error on exited child
            }
            this.proc = null;
        }
        this.sessionId = null;
        this.initializedInfo = null;
    }
}

module.exports = { ShilpiAcpStdioClient };
