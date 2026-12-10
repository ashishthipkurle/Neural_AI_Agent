/**
 * LspManager: manages the lifecycle of LSP server instances per workspace root.
 * Each workspace root gets at most one tsserver and one generic-LSP server per language.
 */
import { BrowserWindow } from 'electron';
import path from 'path';
import { EventEmitter } from 'events';
import { StdioLspClient, LspDiagnostic } from './StdioLspClient';
import { TsServerAdapter } from './TsServerAdapter';
import { safeSendToWindow } from '../utils/safeIpcSend';
import {
    buildRemoteLspSpawnSpec,
    mapLocalFilePathToRemoteUri,
    type RemoteHostTarget,
} from '../services/remoteHostRuntime';
import {
    resolvePythonForModule,
    resolveExecutable,
    resolveTsServerPath,
    resolveNodeExecutable,
} from '../utils/toolchain';

// ─── Types ───────────────────────────────────────────────────────────

export type LspServerId = string; // "rootPath::languageGroup"

export interface LspServerInfo {
    id: LspServerId;
    name: string;
    rootPath: string;
    languages: string[];
    status: 'starting' | 'running' | 'stopped' | 'error';
    error?: string;
}

type UnifiedServer = StdioLspClient | TsServerAdapter;

interface ServerEntry {
    server: UnifiedServer;
    info: LspServerInfo;
    diagnosticsCache: Map<string, LspDiagnostic[]>; // uri → diagnostics
}

// ─── Language → Server mapping ───────────────────────────────────────

const TS_LANGUAGES = new Set(['typescript', 'typescriptreact', 'javascript', 'javascriptreact']);
const PY_LANGUAGES = new Set(['python']);
const RUST_LANGUAGES = new Set(['rust']);
const GO_LANGUAGES = new Set(['go']);
const C_LANGUAGES = new Set(['c', 'cpp', 'cuda', 'objective-c', 'objective-cpp']);

function getLanguageGroup(languageId: string): string {
    if (TS_LANGUAGES.has(languageId)) return 'ts';
    if (PY_LANGUAGES.has(languageId)) return 'python';
    if (RUST_LANGUAGES.has(languageId)) return 'rust';
    if (GO_LANGUAGES.has(languageId)) return 'go';
    if (C_LANGUAGES.has(languageId)) return 'c_cpp';
    return languageId;
}

function languageIdFromExtension(ext: string): string {
    const map: Record<string, string> = {
        '.ts': 'typescript', '.tsx': 'typescriptreact',
        '.js': 'javascript', '.jsx': 'javascriptreact',
        '.mjs': 'javascript', '.cjs': 'javascript',
        '.py': 'python', '.pyw': 'python',
        '.rs': 'rust',
        '.go': 'go',
        '.c': 'c', '.h': 'c', '.cpp': 'cpp', '.cxx': 'cpp',
        '.cc': 'cpp', '.hpp': 'cpp', '.hxx': 'cpp',
        '.cu': 'cuda', '.m': 'objective-c', '.mm': 'objective-cpp',
    };
    return map[ext.toLowerCase()] || '';
}

export function pathToFileUri(filePath: string): string {
    const normalized = filePath.replace(/\\/g, '/');
    if (/^[A-Za-z]:/.test(normalized)) {
        // Windows: D:\foo\bar.ts → file:///d%3A/foo/bar.ts
        // Simpler encoding: just use forward slashes
        return 'file:///' + normalized;
    }
    return 'file://' + normalized;
}

export function fileUriToPath(uri: string): string {
    if (uri.startsWith('file:///')) {
        let decoded = decodeURIComponent(uri.slice(8));
        // Windows drive letter
        if (/^[A-Za-z]:/.test(decoded) || /^[A-Za-z]%3[Aa]/.test(decoded)) {
            decoded = decodeURIComponent(decoded);
            return decoded.replace(/\//g, '\\');
        }
        return '/' + decoded;
    }
    return uri;
}

// ─── Manager ─────────────────────────────────────────────────────────

export class LspManager extends EventEmitter {
    private servers = new Map<LspServerId, ServerEntry>();
    private remoteTargets = new Map<string, RemoteHostTarget>();
    private mainWindow: BrowserWindow | null = null;

    setMainWindow(win: BrowserWindow | null): void {
        this.mainWindow = win;
    }

    /**
     * Associates a workspace root with a remote SSH, container, or WSL target so subsequent
     * LSP sessions spawn directly inside that remote host over stdio.
     */
    setRemoteTarget(rootPath: string, target: RemoteHostTarget | null): void {
        const key = path.resolve(rootPath || '.').toLowerCase();
        this.stopForRoot(rootPath);
        if (target) this.remoteTargets.set(key, target);
        else this.remoteTargets.delete(key);
    }

    getRemoteTarget(rootPath: string): RemoteHostTarget | null {
        const key = path.resolve(rootPath || '.').toLowerCase();
        return this.remoteTargets.get(key) || null;
    }

    private toTargetDocumentUri(rootPath: string, filePath: string): string {
        const remoteTarget = this.getRemoteTarget(rootPath);
        if (remoteTarget && remoteTarget.kind !== 'local_stdio') {
            return mapLocalFilePathToRemoteUri(filePath, rootPath, remoteTarget);
        }
        return pathToFileUri(filePath);
    }

    getStatus(): LspServerInfo[] {
        return Array.from(this.servers.values()).map(e => ({ ...e.info }));
    }

    getServerForFile(filePath: string, rootPath: string): ServerEntry | null {
        const ext = path.extname(filePath);
        const langId = languageIdFromExtension(ext);
        if (!langId) return null;
        const group = getLanguageGroup(langId);
        const id = `${rootPath}::${group}`;
        return this.servers.get(id) || null;
    }

    getOrStartServer(rootPath: string, languageId: string): ServerEntry | null {
        const group = getLanguageGroup(languageId);
        const id = `${rootPath}::${group}`;

        if (this.servers.has(id)) {
            return this.servers.get(id)!;
        }

        // Create the appropriate server
        let server: UnifiedServer | null = null;
        let serverName = '';
        let languages: string[] = [];

        const remoteTarget = this.getRemoteTarget(rootPath);
        if (remoteTarget && remoteTarget.kind !== 'local_stdio') {
            const remoteSpec = buildRemoteLspSpawnSpec(remoteTarget, group);
            if (!remoteSpec) {
                this.emit('log', `[LspManager] No remote LSP template configured for ${group}`);
                return null;
            }
            server = new StdioLspClient({
                name: remoteSpec.serverName,
                command: remoteSpec.command,
                args: remoteSpec.args,
                rootUri: remoteSpec.rootUri,
                skipLocalCwd: true,
            });
            serverName = remoteSpec.serverName;
            languages = remoteSpec.languages;
        } else if (group === 'ts') {
            const tsserverPath = resolveTsServerPath();
            const nodePath = resolveNodeExecutable();
            if (!tsserverPath) {
                this.emit('log', '[LspManager] tsserver.js not found — skipping TS/JS LSP');
                return null;
            }
            server = new TsServerAdapter({ nodePath, tsserverPath, rootPath });
            serverName = 'tsserver';
            languages = ['typescript', 'typescriptreact', 'javascript', 'javascriptreact'];
        } else if (group === 'python') {
            // Try pylsp first, fall back to pyright-langserver
            const pylsp = resolveExecutable(
                process.platform === 'win32' ? ['pylsp.exe', 'pylsp'] : ['pylsp'],
                ['D:\\CLASS\\Artificial Intelligence\\Anaconda\\Scripts\\pylsp.exe']
            );
            if (pylsp) {
                server = new StdioLspClient({
                    name: 'pylsp',
                    command: pylsp,
                    args: ['-v'],
                    rootUri: pathToFileUri(rootPath),
                });
                serverName = 'pylsp';
            } else {
                // Try pyright
                const pyright = resolveExecutable(
                    process.platform === 'win32' ? ['pyright-langserver.exe', 'pyright-langserver'] : ['pyright-langserver'],
                );
                if (pyright) {
                    server = new StdioLspClient({
                        name: 'pyright',
                        command: pyright,
                        args: ['--stdio'],
                        rootUri: pathToFileUri(rootPath),
                    });
                    serverName = 'pyright';
                } else {
                    // Try python -m pylsp
                    const pyMod = resolvePythonForModule('pylsp', rootPath);
                    if (pyMod?.available) {
                        server = new StdioLspClient({
                            name: 'pylsp',
                            command: pyMod.pythonPath,
                            args: ['-m', 'pylsp', '-v'],
                            rootUri: pathToFileUri(rootPath),
                        });
                        serverName = 'pylsp';
                    } else {
                        this.emit('log', '[LspManager] No Python LSP server found (pylsp/pyright)');
                        return null;
                    }
                }
            }
            languages = ['python'];
        } else if (group === 'rust') {
            const ra = resolveExecutable(
                process.platform === 'win32' ? ['rust-analyzer.exe', 'rust-analyzer'] : ['rust-analyzer'],
            );
            if (!ra) {
                this.emit('log', '[LspManager] rust-analyzer not found');
                return null;
            }
            server = new StdioLspClient({
                name: 'rust-analyzer',
                command: ra,
                rootUri: pathToFileUri(rootPath),
            });
            serverName = 'rust-analyzer';
            languages = ['rust'];
        } else if (group === 'go') {
            const gopls = resolveExecutable(
                process.platform === 'win32' ? ['gopls.exe', 'gopls'] : ['gopls'],
            );
            if (!gopls) {
                this.emit('log', '[LspManager] gopls not found');
                return null;
            }
            server = new StdioLspClient({
                name: 'gopls',
                command: gopls,
                args: ['serve'],
                rootUri: pathToFileUri(rootPath),
            });
            serverName = 'gopls';
            languages = ['go'];
        } else if (group === 'c_cpp') {
            const clangd = resolveExecutable(
                process.platform === 'win32' ? ['clangd.exe', 'clangd'] : ['clangd'],
            );
            if (!clangd) {
                this.emit('log', '[LspManager] clangd not found');
                return null;
            }
            server = new StdioLspClient({
                name: 'clangd',
                command: clangd,
                args: ['--background-index', '--clang-tidy'],
                rootUri: pathToFileUri(rootPath),
            });
            serverName = 'clangd';
            languages = ['c', 'cpp', 'cuda', 'objective-c', 'objective-cpp'];
        }

        if (!server) return null;

        const info: LspServerInfo = {
            id,
            name: serverName,
            rootPath,
            languages,
            status: 'starting',
        };

        const entry: ServerEntry = {
            server,
            info,
            diagnosticsCache: new Map(),
        };

        this.servers.set(id, entry);

        // Wire events
        server.on('diagnostics', (uri: string, diagnostics: LspDiagnostic[]) => {
            entry.diagnosticsCache.set(uri, diagnostics);
            this.pushDiagnosticsToRenderer(uri, diagnostics, serverName);
        });

        server.on('log', (msg: string) => {
            this.emit('log', msg);
        });

        server.on('exit', () => {
            entry.info.status = 'stopped';
            this.servers.delete(id);
        });

        server.on('error', (err: Error) => {
            entry.info.status = 'error';
            entry.info.error = err.message;
        });

        // Start asynchronously
        server.start()
            .then(() => {
                entry.info.status = 'running';
                this.emit('log', `[LspManager] ${serverName} started for ${rootPath}`);
            })
            .catch((err: Error) => {
                entry.info.status = 'error';
                entry.info.error = err.message;
                this.emit('log', `[LspManager] ${serverName} failed to start: ${err.message}`);
                this.servers.delete(id);
            });

        return entry;
    }

    stopAll(): void {
        for (const [id, entry] of this.servers) {
            try {
                entry.server.stop();
            } catch (err) {
                this.emit('log', `[LspManager] Error stopping ${entry.info.name}: ${(err as Error).message}`);
            }
        }
        this.servers.clear();
    }

    stopForRoot(rootPath: string): void {
        for (const [id, entry] of this.servers) {
            if (entry.info.rootPath === rootPath) {
                try {
                    entry.server.stop();
                } catch {}
                this.servers.delete(id);
            }
        }
    }

    private pushDiagnosticsToRenderer(uri: string, diagnostics: LspDiagnostic[], source: string): void {
        safeSendToWindow(this.mainWindow, 'lsp:diagnostics', { uri, diagnostics, source });
    }

    // ─── Proxy methods for IPC ───────────────────────────────────────

    async didOpen(rootPath: string, filePath: string, languageId: string, version: number, text: string): Promise<void> {
        if (!languageId) {
            languageId = languageIdFromExtension(path.extname(filePath));
        }
        if (!languageId) return;
        const entry = this.getOrStartServer(rootPath, languageId);
        if (!entry) return;

        // Wait for server to finish starting
        if (entry.info.status === 'starting') {
            await new Promise<void>((resolve) => {
                const check = () => {
                    if (entry.info.status !== 'starting') { resolve(); return; }
                    setTimeout(check, 100);
                };
                setTimeout(check, 100);
            });
        }

        if (entry.info.status !== 'running') return;
        const uri = this.toTargetDocumentUri(rootPath, filePath);
        entry.server.didOpen(uri, languageId, version, text);
    }

    didChange(rootPath: string, filePath: string, version: number, text: string): void {
        const entry = this.getServerForFile(filePath, rootPath);
        if (!entry || entry.info.status !== 'running') return;
        const uri = this.toTargetDocumentUri(rootPath, filePath);
        entry.server.didChange(uri, version, text);
    }

    didClose(rootPath: string, filePath: string): void {
        const entry = this.getServerForFile(filePath, rootPath);
        if (!entry || entry.info.status !== 'running') return;
        const uri = this.toTargetDocumentUri(rootPath, filePath);
        entry.server.didClose(uri);
    }

    async completion(rootPath: string, filePath: string, line: number, character: number): Promise<any[]> {
        const entry = this.getServerForFile(filePath, rootPath);
        if (!entry || entry.info.status !== 'running') return [];
        const uri = this.toTargetDocumentUri(rootPath, filePath);
        return await entry.server.completion(uri, { line, character });
    }

    async hover(rootPath: string, filePath: string, line: number, character: number): Promise<any> {
        const entry = this.getServerForFile(filePath, rootPath);
        if (!entry || entry.info.status !== 'running') return null;
        const uri = this.toTargetDocumentUri(rootPath, filePath);
        return await entry.server.hover(uri, { line, character });
    }

    async definition(rootPath: string, filePath: string, line: number, character: number): Promise<any> {
        const entry = this.getServerForFile(filePath, rootPath);
        if (!entry || entry.info.status !== 'running') return null;
        const uri = this.toTargetDocumentUri(rootPath, filePath);
        return await entry.server.definition(uri, { line, character });
    }

    async references(rootPath: string, filePath: string, line: number, character: number): Promise<any[]> {
        const entry = this.getServerForFile(filePath, rootPath);
        if (!entry || entry.info.status !== 'running') return [];
        const uri = this.toTargetDocumentUri(rootPath, filePath);
        return await (entry.server as any).references?.(uri, { line, character }) || [];
    }

    async signatureHelp(rootPath: string, filePath: string, line: number, character: number): Promise<any> {
        const entry = this.getServerForFile(filePath, rootPath);
        if (!entry || entry.info.status !== 'running') return null;
        const uri = this.toTargetDocumentUri(rootPath, filePath);
        return await entry.server.signatureHelp(uri, { line, character });
    }

    async documentSymbol(rootPath: string, filePath: string): Promise<any[]> {
        const entry = this.getServerForFile(filePath, rootPath);
        if (!entry || entry.info.status !== 'running') return [];
        const uri = this.toTargetDocumentUri(rootPath, filePath);
        return await entry.server.documentSymbol(uri);
    }

    async codeAction(rootPath: string, filePath: string, range: any, diagnostics: any[]): Promise<any[]> {
        const entry = this.getServerForFile(filePath, rootPath);
        if (!entry || entry.info.status !== 'running') return [];
        const uri = this.toTargetDocumentUri(rootPath, filePath);
        return await entry.server.codeAction(uri, range, diagnostics);
    }

    getDiagnosticsForFile(rootPath: string, filePath: string): LspDiagnostic[] {
        const entry = this.getServerForFile(filePath, rootPath);
        if (!entry) return [];
        const uri = this.toTargetDocumentUri(rootPath, filePath);
        return entry.diagnosticsCache.get(uri) || [];
    }

    getAllDiagnostics(rootPath: string): Array<{ uri: string; filePath: string; diagnostics: LspDiagnostic[] }> {
        const result: Array<{ uri: string; filePath: string; diagnostics: LspDiagnostic[] }> = [];
        for (const entry of this.servers.values()) {
            if (entry.info.rootPath !== rootPath) continue;
            for (const [uri, diags] of entry.diagnosticsCache) {
                if (diags.length > 0) {
                    result.push({ uri, filePath: fileUriToPath(uri), diagnostics: diags });
                }
            }
        }
        return result;
    }
}

// Singleton
export const lspManager = new LspManager();
