/**
 * Adapter that wraps TypeScript's tsserver process and exposes an LSP-like interface.
 * tsserver uses its own newline-delimited JSON protocol, not standard LSP JSON-RPC.
 */
import { ChildProcess, spawn } from 'child_process';
import { EventEmitter } from 'events';
import path from 'path';
import { withNodeRuntimeEnv } from '../utils/toolchain';
import type { LspCodeAction, LspCompletionItem, LspDiagnostic, LspDocumentSymbol, LspHoverResult, LspLocation, LspPosition, LspRange, LspSignatureHelp } from './StdioLspClient';

interface TsServerRequest {
    seq: number;
    type: 'request';
    command: string;
    arguments?: any;
}

interface TsServerResponse {
    seq: number;
    type: 'response';
    command: string;
    request_seq: number;
    success: boolean;
    body?: any;
    message?: string;
}

interface TsServerEvent {
    seq: number;
    type: 'event';
    event: string;
    body?: any;
}

export class TsServerAdapter extends EventEmitter {
    private proc: ChildProcess | null = null;
    private buffer = '';
    private nextSeq = 1;
    private pendingRequests = new Map<number, { resolve: (val: any) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>();
    private _initialized = false;
    private _nodePath: string;
    private _tsserverPath: string;
    private _rootPath: string;
    private openFiles = new Set<string>();
    private fileVersions = new Map<string, number>();

    constructor(opts: {
        nodePath: string;
        tsserverPath: string;
        rootPath: string;
    }) {
        super();
        this._nodePath = opts.nodePath;
        this._tsserverPath = opts.tsserverPath;
        this._rootPath = opts.rootPath;
    }

    get name(): string { return 'tsserver'; }
    get initialized(): boolean { return this._initialized; }

    async start(): Promise<void> {
        if (this.proc) return;

        this.proc = spawn(this._nodePath, [
            this._tsserverPath,
            '--useInferredProjectConfig',
            '--disableAutomaticTypingAcquisition',
        ], {
            stdio: ['pipe', 'pipe', 'pipe'],
            cwd: this._rootPath,
            env: withNodeRuntimeEnv(this._nodePath, { ...process.env, TSS_LOG: '' }),
            windowsHide: true,
        });

        this.proc.stdout!.on('data', (data: Buffer) => {
            this.buffer += data.toString('utf-8');
            this.processBuffer();
        });

        this.proc.stderr!.on('data', (data: Buffer) => {
            const text = data.toString('utf-8').trim();
            if (text) this.emit('log', `[tsserver stderr] ${text}`);
        });

        this.proc.on('exit', (code) => {
            this.emit('log', `[tsserver] exited with code ${code}`);
            this._initialized = false;
            this.rejectAll(new Error(`tsserver exited (code ${code})`));
            this.emit('exit', code);
        });

        this.proc.on('error', (err) => {
            this.emit('log', `[tsserver] spawn error: ${err.message}`);
            this.emit('error', err);
        });

        // Configure the project
        await this.tsRequest('configure', {
            hostInfo: 'SutraIDE',
            preferences: {
                providePrefixAndSuffixTextForRename: true,
                includeCompletionsForModuleExports: true,
                includeCompletionsWithInsertText: true,
                includeAutomaticOptionalChainCompletions: true,
                includeCompletionsWithSnippetText: true,
                allowIncompleteCompletions: true,
            },
        });

        // Set compiler options for inferred project
        await this.tsRequest('compilerOptionsForInferredProjects', {
            options: {
                target: 'ES2020',
                module: 'ESNext',
                moduleResolution: 'node',
                jsx: 'react-jsx',
                allowJs: true,
                checkJs: false,
                strict: false,
                esModuleInterop: true,
                skipLibCheck: true,
                forceConsistentCasingInFileNames: false,
            },
        });

        this._initialized = true;
    }

    stop(): void {
        if (!this.proc) return;
        this._initialized = false;
        try {
            this.tsRequest('exit', undefined).catch(() => {});
        } catch {}
        setTimeout(() => {
            try { this.proc?.kill('SIGKILL'); } catch {}
            this.proc = null;
        }, 500);
        this.rejectAll(new Error('tsserver stopped'));
    }

    // ─── LSP-like interface ──────────────────────────────────────────

    didOpen(uri: string, _languageId: string, version: number, text: string): void {
        const filePath = this.uriToPath(uri);
        if (!filePath) return;
        this.openFiles.add(filePath);
        this.fileVersions.set(filePath, version);
        this.tsRequest('open', { file: filePath, fileContent: text, scriptKindName: this.getScriptKind(filePath) }).catch(() => {});
        // Request initial diagnostics
        setTimeout(() => this.requestDiagnostics(filePath), 300);
    }

    didChange(uri: string, version: number, text: string): void {
        const filePath = this.uriToPath(uri);
        if (!filePath || !this.openFiles.has(filePath)) return;
        this.fileVersions.set(filePath, version);
        // For full-document sync, we reload the entire file content
        this.tsRequest('open', { file: filePath, fileContent: text, scriptKindName: this.getScriptKind(filePath) }).catch(() => {});
        // Request diagnostics after a small delay (debounce on caller side)
        setTimeout(() => this.requestDiagnostics(filePath), 500);
    }

    didClose(uri: string): void {
        const filePath = this.uriToPath(uri);
        if (!filePath) return;
        this.openFiles.delete(filePath);
        this.fileVersions.delete(filePath);
        this.tsRequest('close', { file: filePath }).catch(() => {});
    }

    async completion(uri: string, position: LspPosition): Promise<LspCompletionItem[]> {
        const filePath = this.uriToPath(uri);
        if (!filePath) return [];
        try {
            const body = await this.tsRequest('completionInfo', {
                file: filePath,
                line: position.line + 1,
                offset: position.character + 1,
                includeExternalModuleExports: true,
                includeInsertTextCompletions: true,
                triggerReason: { kind: 'invoked' },
            });
            if (!body || !body.entries) return [];
            return body.entries.slice(0, 100).map((e: any) => this.convertCompletionEntry(e));
        } catch {
            return [];
        }
    }

    async hover(uri: string, position: LspPosition): Promise<LspHoverResult | null> {
        const filePath = this.uriToPath(uri);
        if (!filePath) return null;
        try {
            const body = await this.tsRequest('quickinfo', {
                file: filePath,
                line: position.line + 1,
                offset: position.character + 1,
            });
            if (!body) return null;
            const display = body.displayString || '';
            const doc = body.documentation || '';
            const contents: string[] = [];
            if (display) contents.push('```typescript\n' + display + '\n```');
            if (doc) contents.push(doc);
            if (contents.length === 0) return null;
            return {
                contents: { kind: 'markdown', value: contents.join('\n\n') },
                range: body.start && body.end ? {
                    start: { line: body.start.line - 1, character: body.start.offset - 1 },
                    end: { line: body.end.line - 1, character: body.end.offset - 1 },
                } : undefined,
            };
        } catch {
            return null;
        }
    }

    async definition(uri: string, position: LspPosition): Promise<LspLocation[]> {
        const filePath = this.uriToPath(uri);
        if (!filePath) return [];
        try {
            const body = await this.tsRequest('definition', {
                file: filePath,
                line: position.line + 1,
                offset: position.character + 1,
            });
            if (!body || !Array.isArray(body)) return [];
            return body.map((d: any) => ({
                uri: this.pathToUri(d.file),
                range: {
                    start: { line: (d.start?.line || 1) - 1, character: (d.start?.offset || 1) - 1 },
                    end: { line: (d.end?.line || d.start?.line || 1) - 1, character: (d.end?.offset || d.start?.offset || 1) - 1 },
                },
            }));
        } catch {
            return [];
        }
    }

    async references(uri: string, position: LspPosition): Promise<LspLocation[]> {
        const filePath = this.uriToPath(uri);
        if (!filePath) return [];
        try {
            const body = await this.tsRequest('references', {
                file: filePath,
                line: position.line + 1,
                offset: position.character + 1,
            });
            if (!body || !body.refs) return [];
            return body.refs.map((r: any) => ({
                uri: this.pathToUri(r.file),
                range: {
                    start: { line: (r.start?.line || 1) - 1, character: (r.start?.offset || 1) - 1 },
                    end: { line: (r.end?.line || 1) - 1, character: (r.end?.offset || 1) - 1 },
                },
            }));
        } catch {
            return [];
        }
    }

    async signatureHelp(uri: string, position: LspPosition): Promise<LspSignatureHelp | null> {
        const filePath = this.uriToPath(uri);
        if (!filePath) return null;
        try {
            const body = await this.tsRequest('signatureHelp', {
                file: filePath,
                line: position.line + 1,
                offset: position.character + 1,
            });
            if (!body || !body.items || body.items.length === 0) return null;
            return {
                signatures: body.items.map((item: any) => ({
                    label: (item.prefixDisplayParts?.map((p: any) => p.text).join('') || '') +
                           (item.parameters?.map((p: any) => p.displayParts?.map((d: any) => d.text).join('')).join(', ') || '') +
                           (item.suffixDisplayParts?.map((p: any) => p.text).join('') || ''),
                    documentation: item.documentation?.map((d: any) => d.text).join('') || undefined,
                    parameters: item.parameters?.map((p: any) => ({
                        label: p.displayParts?.map((d: any) => d.text).join('') || '',
                        documentation: p.documentation?.map((d: any) => d.text).join('') || undefined,
                    })),
                })),
                activeSignature: body.selectedItemIndex || 0,
                activeParameter: body.argumentIndex || 0,
            };
        } catch {
            return null;
        }
    }

    async documentSymbol(uri: string): Promise<LspDocumentSymbol[]> {
        const filePath = this.uriToPath(uri);
        if (!filePath) return [];
        try {
            const body = await this.tsRequest('navtree', { file: filePath });
            if (!body) return [];
            return this.convertNavTree(body);
        } catch {
            return [];
        }
    }

    async codeAction(uri: string, range: LspRange, diagnostics: LspDiagnostic[]): Promise<LspCodeAction[]> {
        const filePath = this.uriToPath(uri);
        if (!filePath) return [];
        try {
            const errorCodes = diagnostics
                .filter(d => d.code !== undefined)
                .map(d => typeof d.code === 'number' ? d.code : parseInt(String(d.code), 10))
                .filter(c => !isNaN(c));

            const body = await this.tsRequest('getCodeFixes', {
                file: filePath,
                startLine: range.start.line + 1,
                startOffset: range.start.character + 1,
                endLine: range.end.line + 1,
                endOffset: range.end.character + 1,
                errorCodes: errorCodes.length > 0 ? errorCodes : [0],
            });
            if (!body || !Array.isArray(body)) return [];
            return body.map((fix: any) => ({
                title: fix.description || 'Fix',
                kind: 'quickfix',
                edit: fix.changes ? {
                    changes: Object.fromEntries(
                        fix.changes.map((c: any) => [
                            this.pathToUri(c.fileName),
                            (c.textChanges || []).map((tc: any) => ({
                                range: {
                                    start: { line: (tc.start?.line || 1) - 1, character: (tc.start?.offset || 1) - 1 },
                                    end: { line: (tc.end?.line || 1) - 1, character: (tc.end?.offset || 1) - 1 },
                                },
                                newText: tc.newText || '',
                            })),
                        ])
                    ),
                } : undefined,
            }));
        } catch {
            return [];
        }
    }

    // ─── Diagnostics ─────────────────────────────────────────────────

    private async requestDiagnostics(filePath: string): Promise<void> {
        if (!this._initialized || !this.openFiles.has(filePath)) return;
        const allDiags: LspDiagnostic[] = [];
        try {
            const [semantic, syntactic, suggestion] = await Promise.allSettled([
                this.tsRequest('semanticDiagnosticsSync', { file: filePath, includeLinePosition: true }),
                this.tsRequest('syntacticDiagnosticsSync', { file: filePath, includeLinePosition: true }),
                this.tsRequest('suggestionDiagnosticsSync', { file: filePath, includeLinePosition: true }),
            ]);

            for (const result of [syntactic, semantic, suggestion]) {
                if (result.status === 'fulfilled' && Array.isArray(result.value)) {
                    for (const d of result.value) {
                        allDiags.push(this.convertDiagnostic(d, result === suggestion ? 4 : undefined));
                    }
                }
            }
        } catch {
            // ignore
        }
        const uri = this.pathToUri(filePath);
        this.emit('diagnostics', uri, allDiags);
    }

    private convertDiagnostic(d: any, defaultSeverity?: number): LspDiagnostic {
        const startLine = (d.startLocation?.line ?? d.start?.line ?? 1) - 1;
        const startChar = (d.startLocation?.offset ?? d.start?.offset ?? 1) - 1;
        const endLine = (d.endLocation?.line ?? d.end?.line ?? startLine + 1) - 1;
        const endChar = (d.endLocation?.offset ?? d.end?.offset ?? startChar + 1) - 1;

        let severity = defaultSeverity;
        if (!severity) {
            const cat = d.category;
            if (cat === 'error') severity = 1;
            else if (cat === 'warning') severity = 2;
            else if (cat === 'suggestion') severity = 4;
            else severity = 3;
        }

        return {
            range: {
                start: { line: Math.max(0, startLine), character: Math.max(0, startChar) },
                end: { line: Math.max(0, endLine), character: Math.max(0, endChar) },
            },
            severity,
            code: d.code,
            source: 'ts',
            message: typeof d.text === 'string' ? d.text : (d.message || d.messageText || ''),
        };
    }

    // ─── tsserver protocol ───────────────────────────────────────────

    private tsRequest(command: string, args: any, timeoutMs = 12000): Promise<any> {
        return new Promise((resolve, reject) => {
            if (!this.proc?.stdin?.writable) {
                return reject(new Error('tsserver not connected'));
            }
            const seq = this.nextSeq++;
            const timer = setTimeout(() => {
                this.pendingRequests.delete(seq);
                reject(new Error(`tsserver request ${command} timed out`));
            }, timeoutMs);
            this.pendingRequests.set(seq, { resolve, reject, timer });

            const request: TsServerRequest = { seq, type: 'request', command, arguments: args };
            try {
                this.proc.stdin.write(JSON.stringify(request) + '\n', 'utf-8');
            } catch (err) {
                this.pendingRequests.delete(seq);
                clearTimeout(timer);
                reject(err);
            }
        });
    }

    private processBuffer(): void {
        const lines = this.buffer.split('\n');
        this.buffer = lines.pop() || ''; // Keep incomplete last line

        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('Content-Length:')) continue;

            try {
                const msg = JSON.parse(trimmed);
                if (msg.type === 'response') {
                    this.handleResponse(msg as TsServerResponse);
                } else if (msg.type === 'event') {
                    this.handleEvent(msg as TsServerEvent);
                }
            } catch {
                // ignore non-JSON lines (tsserver sometimes emits raw text)
            }
        }
    }

    private handleResponse(msg: TsServerResponse): void {
        const pending = this.pendingRequests.get(msg.request_seq);
        if (!pending) return;
        this.pendingRequests.delete(msg.request_seq);
        clearTimeout(pending.timer);
        if (msg.success) {
            pending.resolve(msg.body);
        } else {
            pending.reject(new Error(`tsserver ${msg.command}: ${msg.message || 'failed'}`));
        }
    }

    private handleEvent(msg: TsServerEvent): void {
        if (msg.event === 'semanticDiag' || msg.event === 'syntaxDiag' || msg.event === 'suggestionDiag') {
            if (msg.body?.file && Array.isArray(msg.body.diagnostics)) {
                const uri = this.pathToUri(msg.body.file);
                const diags = msg.body.diagnostics.map((d: any) =>
                    this.convertDiagnostic(d, msg.event === 'suggestionDiag' ? 4 : undefined)
                );
                this.emit('diagnostics', uri, diags);
            }
        } else if (msg.event === 'projectLoadingFinish') {
            this.emit('log', `[tsserver] Project loaded: ${msg.body?.projectName || 'unknown'}`);
        }
    }

    // ─── Conversion helpers ──────────────────────────────────────────

    private convertCompletionEntry(e: any): LspCompletionItem {
        const kindMap: Record<string, number> = {
            'keyword': 14, 'script': 17, 'module': 9, 'class': 7, 'interface': 8,
            'type': 25, 'enum': 13, 'enum member': 20, 'var': 6, 'local var': 6,
            'function': 3, 'local function': 3, 'method': 2, 'getter': 2, 'setter': 2,
            'property': 10, 'constructor': 4, 'parameter': 6, 'type parameter': 25,
            'primitive type': 25, 'label': 21, 'alias': 25, 'const': 21,
            'let': 6, 'warning': 1, 'directory': 19, 'external module name': 9,
            'string': 15,
        };
        return {
            label: e.name,
            kind: kindMap[e.kind] || 6,
            detail: e.kind,
            sortText: e.sortText,
            insertText: e.insertText || e.name,
            insertTextFormat: e.isSnippet ? 2 : 1,
        };
    }

    private convertNavTree(node: any, depth = 0): LspDocumentSymbol[] {
        const result: LspDocumentSymbol[] = [];
        if (depth > 0 && node.text && node.spans?.[0]) {
            const span = node.spans[0];
            const kindMap: Record<string, number> = {
                'module': 2, 'class': 5, 'interface': 11, 'enum': 10,
                'function': 12, 'method': 6, 'property': 7, 'var': 13,
                'let': 13, 'const': 14, 'constructor': 9, 'type': 26,
            };
            const sym: LspDocumentSymbol = {
                name: node.text,
                kind: kindMap[node.kind] || 13,
                range: {
                    start: { line: (span.start?.line || 1) - 1, character: (span.start?.offset || 1) - 1 },
                    end: { line: (span.end?.line || 1) - 1, character: (span.end?.offset || 1) - 1 },
                },
                selectionRange: {
                    start: { line: (span.start?.line || 1) - 1, character: (span.start?.offset || 1) - 1 },
                    end: { line: (span.start?.line || 1) - 1, character: (span.start?.offset || 1) - 1 + (node.text?.length || 0) },
                },
                children: [],
            };
            if (node.childItems) {
                for (const child of node.childItems) {
                    sym.children!.push(...this.convertNavTree(child, depth + 1));
                }
            }
            result.push(sym);
        } else if (node.childItems) {
            for (const child of node.childItems) {
                result.push(...this.convertNavTree(child, depth + 1));
            }
        }
        return result;
    }

    private getScriptKind(filePath: string): string {
        const ext = path.extname(filePath).toLowerCase();
        switch (ext) {
            case '.ts': return 'TS';
            case '.tsx': return 'TSX';
            case '.js': return 'JS';
            case '.jsx': return 'JSX';
            default: return 'TS';
        }
    }

    private uriToPath(uri: string): string | null {
        if (uri.startsWith('file:///')) {
            const decoded = decodeURIComponent(uri.slice(8));
            if (/^[A-Za-z]:/.test(decoded)) return decoded.replace(/\//g, '\\');
            return '/' + decoded;
        }
        // Already a path
        if (/^[A-Za-z]:/.test(uri) || uri.startsWith('/')) return uri;
        return null;
    }

    pathToUri(filePath: string): string {
        const normalized = filePath.replace(/\\/g, '/');
        if (/^[A-Za-z]:/.test(normalized)) {
            return 'file:///' + encodeURIComponent(normalized.charAt(0)).toLowerCase() + ':' + normalized.slice(2).split('/').map(encodeURIComponent).join('/');
        }
        return 'file://' + normalized.split('/').map(encodeURIComponent).join('/');
    }

    private rejectAll(err: Error): void {
        for (const [, pending] of this.pendingRequests) {
            clearTimeout(pending.timer);
            pending.reject(err);
        }
        this.pendingRequests.clear();
    }
}
