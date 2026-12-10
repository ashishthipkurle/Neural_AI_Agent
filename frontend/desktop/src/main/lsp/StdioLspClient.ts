/**
 * JSON-RPC 2.0 over stdio with Content-Length framing.
 * Used by standard LSP servers (pylsp, clangd, gopls, rust-analyzer, pyright, etc.)
 */
import { ChildProcess, spawn } from 'child_process';
import { EventEmitter } from 'events';
import path from 'path';

// ─── Types ───────────────────────────────────────────────────────────

export interface LspDiagnostic {
    range: {
        start: { line: number; character: number };
        end: { line: number; character: number };
    };
    severity?: number; // 1=Error, 2=Warning, 3=Info, 4=Hint
    code?: string | number;
    source?: string;
    message: string;
}

export interface LspPosition {
    line: number;
    character: number;
}

export interface LspRange {
    start: LspPosition;
    end: LspPosition;
}

export interface LspLocation {
    uri: string;
    range: LspRange;
}

export interface LspCompletionItem {
    label: string;
    kind?: number;
    detail?: string;
    documentation?: string | { kind: string; value: string };
    insertText?: string;
    insertTextFormat?: number; // 1=PlainText, 2=Snippet
    sortText?: string;
    filterText?: string;
    textEdit?: {
        range: LspRange;
        newText: string;
    };
}

export interface LspHoverResult {
    contents: string | { kind: string; value: string } | Array<string | { kind: string; value: string }>;
    range?: LspRange;
}

export interface LspSignatureHelp {
    signatures: Array<{
        label: string;
        documentation?: string | { kind: string; value: string };
        parameters?: Array<{
            label: string | [number, number];
            documentation?: string | { kind: string; value: string };
        }>;
    }>;
    activeSignature?: number;
    activeParameter?: number;
}

export interface LspDocumentSymbol {
    name: string;
    kind: number;
    range: LspRange;
    selectionRange: LspRange;
    detail?: string;
    children?: LspDocumentSymbol[];
}

export interface LspCodeAction {
    title: string;
    kind?: string;
    diagnostics?: LspDiagnostic[];
    edit?: {
        changes?: Record<string, Array<{ range: LspRange; newText: string }>>;
        documentChanges?: any[];
    };
    command?: { title: string; command: string; arguments?: any[] };
    isPreferred?: boolean;
}

// ─── Content-Length Framed JSON-RPC ──────────────────────────────────

export class StdioLspClient extends EventEmitter {
    private proc: ChildProcess | null = null;
    private buffer: Buffer = Buffer.alloc(0);
    private nextId = 1;
    private pendingRequests = new Map<number, { resolve: (value: any) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>();
    private _initialized = false;
    private _serverCapabilities: any = null;
    private _rootUri: string;
    private _command: string;
    private _args: string[];
    private _env: Record<string, string>;
    private _name: string;
    private _skipLocalCwd: boolean;

    constructor(opts: {
        name: string;
        command: string;
        args?: string[];
        rootUri: string;
        env?: Record<string, string>;
        skipLocalCwd?: boolean;
    }) {
        super();
        this._name = opts.name;
        this._command = opts.command;
        this._args = opts.args || [];
        this._rootUri = opts.rootUri;
        this._env = opts.env || {};
        this._skipLocalCwd = Boolean(opts.skipLocalCwd);
    }

    get name(): string { return this._name; }
    get initialized(): boolean { return this._initialized; }
    get capabilities(): any { return this._serverCapabilities; }

    async start(): Promise<void> {
        if (this.proc) return;

        const env = { ...process.env, ...this._env };
        this.proc = spawn(this._command, this._args, {
            stdio: ['pipe', 'pipe', 'pipe'],
            cwd: this._skipLocalCwd ? undefined : (this.uriToPath(this._rootUri) || undefined),
            env,
            windowsHide: true,
        });

        this.proc.stdout!.on('data', (data: Buffer) => this.onData(data));
        this.proc.stderr!.on('data', (data: Buffer) => {
            const text = data.toString('utf-8');
            if (text.trim()) {
                this.emit('log', `[${this._name} stderr] ${text.trimEnd()}`);
            }
        });
        this.proc.on('exit', (code) => {
            this.emit('log', `[${this._name}] exited with code ${code}`);
            this._initialized = false;
            this.rejectAll(new Error(`LSP server ${this._name} exited (code ${code})`));
            this.emit('exit', code);
        });
        this.proc.on('error', (err) => {
            this.emit('log', `[${this._name}] spawn error: ${err.message}`);
            this.emit('error', err);
        });

        // Send initialize
        const initResult = await this.request('initialize', {
            processId: process.pid,
            rootUri: this._rootUri,
            capabilities: {
                textDocument: {
                    synchronization: { dynamicRegistration: false, willSave: false, didSave: true, willSaveWaitUntil: false },
                    completion: {
                        dynamicRegistration: false,
                        completionItem: { snippetSupport: true, documentationFormat: ['markdown', 'plaintext'], deprecatedSupport: true, resolveSupport: { properties: ['documentation', 'detail'] } },
                        contextSupport: true,
                    },
                    hover: { dynamicRegistration: false, contentFormat: ['markdown', 'plaintext'] },
                    signatureHelp: { dynamicRegistration: false, signatureInformation: { documentationFormat: ['markdown', 'plaintext'], parameterInformation: { labelOffsetSupport: true } } },
                    definition: { dynamicRegistration: false },
                    references: { dynamicRegistration: false },
                    documentSymbol: { dynamicRegistration: false, hierarchicalDocumentSymbolSupport: true },
                    codeAction: { dynamicRegistration: false, codeActionLiteralSupport: { codeActionKind: { valueSet: ['quickfix', 'refactor', 'refactor.extract', 'refactor.inline', 'refactor.rewrite', 'source', 'source.organizeImports'] } } },
                    publishDiagnostics: { relatedInformation: true, tagSupport: { valueSet: [1, 2] } },
                },
                workspace: {
                    workspaceFolders: true,
                    didChangeConfiguration: { dynamicRegistration: false },
                },
            },
            workspaceFolders: [{ uri: this._rootUri, name: path.basename(this.uriToPath(this._rootUri) || '') }],
        });

        this._serverCapabilities = initResult?.capabilities || {};
        this._initialized = true;

        // Send initialized notification
        this.notify('initialized', {});
    }

    stop(): void {
        if (!this.proc) return;
        this._initialized = false;
        try {
            this.notify('shutdown', null);
            setTimeout(() => {
                try { this.notify('exit', null); } catch {}
                setTimeout(() => {
                    try { this.proc?.kill('SIGKILL'); } catch {}
                    this.proc = null;
                }, 500);
            }, 300);
        } catch {
            try { this.proc?.kill('SIGKILL'); } catch {}
            this.proc = null;
        }
        this.rejectAll(new Error('LSP server stopped'));
    }

    // ─── LSP protocol methods ────────────────────────────────────────

    didOpen(uri: string, languageId: string, version: number, text: string): void {
        this.notify('textDocument/didOpen', {
            textDocument: { uri, languageId, version, text },
        });
    }

    didChange(uri: string, version: number, text: string): void {
        this.notify('textDocument/didChange', {
            textDocument: { uri, version },
            contentChanges: [{ text }],
        });
    }

    didClose(uri: string): void {
        this.notify('textDocument/didClose', {
            textDocument: { uri },
        });
    }

    didSave(uri: string, text?: string): void {
        const params: any = { textDocument: { uri } };
        if (text !== undefined) params.text = text;
        this.notify('textDocument/didSave', params);
    }

    async completion(uri: string, position: LspPosition): Promise<LspCompletionItem[]> {
        const result = await this.request('textDocument/completion', {
            textDocument: { uri },
            position,
        });
        if (!result) return [];
        const items = Array.isArray(result) ? result : (result.items || []);
        return items as LspCompletionItem[];
    }

    async hover(uri: string, position: LspPosition): Promise<LspHoverResult | null> {
        return await this.request('textDocument/hover', {
            textDocument: { uri },
            position,
        });
    }

    async definition(uri: string, position: LspPosition): Promise<LspLocation | LspLocation[] | null> {
        return await this.request('textDocument/definition', {
            textDocument: { uri },
            position,
        });
    }

    async references(uri: string, position: LspPosition, includeDeclaration = true): Promise<LspLocation[]> {
        const result = await this.request('textDocument/references', {
            textDocument: { uri },
            position,
            context: { includeDeclaration },
        });
        return result || [];
    }

    async signatureHelp(uri: string, position: LspPosition): Promise<LspSignatureHelp | null> {
        return await this.request('textDocument/signatureHelp', {
            textDocument: { uri },
            position,
        });
    }

    async documentSymbol(uri: string): Promise<LspDocumentSymbol[]> {
        const result = await this.request('textDocument/documentSymbol', {
            textDocument: { uri },
        });
        return result || [];
    }

    async codeAction(uri: string, range: LspRange, diagnostics: LspDiagnostic[]): Promise<LspCodeAction[]> {
        const result = await this.request('textDocument/codeAction', {
            textDocument: { uri },
            range,
            context: { diagnostics },
        });
        return result || [];
    }

    // ─── JSON-RPC transport ──────────────────────────────────────────

    request(method: string, params: any, timeoutMs = 15000): Promise<any> {
        return new Promise((resolve, reject) => {
            if (!this.proc || !this.proc.stdin?.writable) {
                return reject(new Error(`LSP ${this._name}: not connected`));
            }
            const id = this.nextId++;
            const timer = setTimeout(() => {
                this.pendingRequests.delete(id);
                reject(new Error(`LSP ${this._name}: request ${method} timed out`));
            }, timeoutMs);
            this.pendingRequests.set(id, { resolve, reject, timer });
            this.send({ jsonrpc: '2.0', id, method, params });
        });
    }

    notify(method: string, params: any): void {
        this.send({ jsonrpc: '2.0', method, params });
    }

    private send(msg: any): void {
        if (!this.proc?.stdin?.writable) return;
        const body = JSON.stringify(msg);
        const header = `Content-Length: ${Buffer.byteLength(body, 'utf-8')}\r\n\r\n`;
        try {
            this.proc.stdin.write(header + body, 'utf-8');
        } catch (err) {
            this.emit('log', `[${this._name}] write error: ${(err as Error).message}`);
        }
    }

    private onData(chunk: Buffer): void {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        while (true) {
            const headerEnd = this.buffer.indexOf('\r\n\r\n');
            if (headerEnd < 0) break;

            const headerStr = this.buffer.subarray(0, headerEnd).toString('utf-8');
            const match = headerStr.match(/Content-Length:\s*(\d+)/i);
            if (!match) {
                // Corrupted header - try to recover by advancing past it
                this.buffer = this.buffer.subarray(headerEnd + 4);
                continue;
            }

            const contentLength = parseInt(match[1], 10);
            const bodyStart = headerEnd + 4;
            if (this.buffer.length < bodyStart + contentLength) break; // Not enough data yet

            const body = this.buffer.subarray(bodyStart, bodyStart + contentLength).toString('utf-8');
            this.buffer = this.buffer.subarray(bodyStart + contentLength);

            try {
                const msg = JSON.parse(body);
                this.handleMessage(msg);
            } catch (err) {
                this.emit('log', `[${this._name}] JSON parse error: ${(err as Error).message}`);
            }
        }
    }

    private handleMessage(msg: any): void {
        // Response to a request
        if (msg.id !== undefined && msg.id !== null && this.pendingRequests.has(msg.id)) {
            const pending = this.pendingRequests.get(msg.id)!;
            this.pendingRequests.delete(msg.id);
            clearTimeout(pending.timer);
            if (msg.error) {
                pending.reject(new Error(`LSP error ${msg.error.code}: ${msg.error.message}`));
            } else {
                pending.resolve(msg.result);
            }
            return;
        }

        // Server notification
        if (msg.method) {
            this.emit('notification', msg.method, msg.params);
            if (msg.method === 'textDocument/publishDiagnostics') {
                this.emit('diagnostics', msg.params?.uri, msg.params?.diagnostics || []);
            } else if (msg.method === 'window/logMessage' || msg.method === 'window/showMessage') {
                this.emit('log', `[${this._name}] ${msg.params?.message || ''}`);
            }
            // Auto-respond to server requests that need a response
            if (msg.id !== undefined && msg.id !== null) {
                // Server-initiated request (e.g. window/showMessageRequest, workspace/configuration)
                if (msg.method === 'workspace/configuration') {
                    this.send({ jsonrpc: '2.0', id: msg.id, result: (msg.params?.items || []).map(() => ({})) });
                } else if (msg.method === 'client/registerCapability') {
                    this.send({ jsonrpc: '2.0', id: msg.id, result: null });
                } else {
                    this.send({ jsonrpc: '2.0', id: msg.id, result: null });
                }
            }
        }
    }

    private rejectAll(err: Error): void {
        for (const [, pending] of this.pendingRequests) {
            clearTimeout(pending.timer);
            pending.reject(err);
        }
        this.pendingRequests.clear();
    }

    // ─── Utility ─────────────────────────────────────────────────────

    private uriToPath(uri: string): string | null {
        try {
            if (uri.startsWith('file:///')) {
                const decoded = decodeURIComponent(uri.slice(8));
                // Windows: file:///C:/... → C:\...
                if (/^[A-Za-z]:/.test(decoded) || /^[A-Za-z]%3[Aa]/.test(decoded)) {
                    return decoded.replace(/\//g, '\\');
                }
                return '/' + decoded;
            }
            return uri;
        } catch {
            return uri;
        }
    }
}
