import { execFile, fork, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    loadPersistedExtensionsState,
    validateExtensionManifest,
    type ExtensionManifest,
} from '../services/vsixInstaller';
import {
    buildRemoteExtHostSpawnSpec,
    type RemoteHostTarget,
} from '../services/remoteHostRuntime';

export interface RunnableExtensionDescriptor {
    id: string;
    extensionPath: string;
    mainPath: string;
    activationEvents: string[];
    packageJSON: Record<string, any>;
    source: 'global' | 'workspace' | 'repo';
}

export interface HostStatusBarItem {
    id: string;
    extensionId: string;
    alignment: number;
    priority: number;
    text: string;
    tooltip: string;
    command: string;
    color: string;
    visible: boolean;
}

export interface HostOutputChannelState {
    channelId: string;
    name: string;
    extensionId: string;
    text: string;
}

export interface HostWebviewPanelState {
    panelId: string;
    extensionId: string;
    viewType: string;
    title: string;
    html: string;
    active: boolean;
}

export interface HostDiagnosticEntry {
    filePath: string;
    diagnostics: Array<{
        startLineNumber: number;
        startColumn: number;
        endLineNumber: number;
        endColumn: number;
        message: string;
        severity: number;
        source: string;
    }>;
}

export interface HostUiRequest {
    requestId: string;
    kind: 'inputBox' | 'quickPick' | 'message';
    extensionId: string;
    level?: 'info' | 'warn' | 'error';
    message?: string;
    actions?: string[];
    options?: Record<string, any>;
    items?: any[];
}

export interface HostTreeViewMeta {
    viewId: string;
    extensionId: string;
    title: string;
}

export interface ExtensionSecretStore {
    getSecret(key: string): string;
    setSecret(key: string, plainValue: string): any;
    deleteSecret(key: string): boolean;
    listSecretMeta?: () => Array<{ key: string }>;
}

export interface HostLanguageContribution {
    id: string;
    extensions?: string[];
    aliases?: string[];
    filenames?: string[];
    firstLine?: string;
    configurationJson?: Record<string, any> | null;
}

export interface HostGrammarContribution {
    extensionId: string;
    language?: string;
    scopeName: string;
    grammarJson: Record<string, any>;
}

export interface ExtensionHostStateSnapshot {
    status: 'stopped' | 'starting' | 'running' | 'crashed';
    workerPid: number | null;
    discoveredExtensions: Array<{
        id: string;
        activationEvents: string[];
        commands: Array<{ command: string; title: string; category?: string }>;
        source: string;
    }>;
    activeExtensions: string[];
    registeredCommands: Array<{ command: string; extensionId: string }>;
    statusBarItems: HostStatusBarItem[];
    outputChannels: HostOutputChannelState[];
    webviews: HostWebviewPanelState[];
    treeViews: HostTreeViewMeta[];
    fileSystemSchemes: string[];
    transportMode: 'ipc' | 'stdio';
    remoteTarget: { kind: string; host?: string; containerId?: string; distro?: string; remoteWorkspace?: string } | null;
    activationErrors: Record<string, string>;
}

export interface ExtensionHostOptions {
    workerPath?: string;
    globalExtensionsDir?: string;
    stateFile?: string;
    extraExtensionDirs?: string[];
    secretStore?: ExtensionSecretStore;
    onEvent?: (eventName: string, payload: any) => void;
    uiRequestHandler?: (req: HostUiRequest) => Promise<any>;
}

const DEFAULT_IGNORED_SCAN_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'build', '.venv', 'venv']);

export function resolveExtHostWorkerPath(explicit?: string): string {
    const rawCandidates = [
        explicit,
        path.resolve(__dirname, '../../resources/extHostWorker.cjs'),
        path.resolve(__dirname, '../../../resources/extHostWorker.cjs'),
        path.join(process.cwd(), 'desktop', 'resources', 'extHostWorker.cjs'),
        path.join(process.cwd(), 'resources', 'extHostWorker.cjs'),
    ].filter(Boolean) as string[];
    const candidates: string[] = [];
    for (const c of rawCandidates) {
        if (/app\.asar[\\/]/i.test(c)) {
            candidates.push(c.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1'));
        }
        candidates.push(c);
    }
    for (const c of candidates) {
        try {
            if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
        } catch {
            // keep searching
        }
    }
    return candidates[0] || path.join(process.cwd(), 'desktop', 'resources', 'extHostWorker.cjs');
}

export function resolveExtensionEntrypoint(extRoot: string, mainField: string): string | null {
    const raw = path.resolve(extRoot, mainField);
    const candidates = [raw, `${raw}.js`, `${raw}.cjs`, `${raw}.mjs`, path.join(raw, 'index.js')];
    for (const c of candidates) {
        try {
            if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
        } catch {
            // ignore inaccessible path
        }
    }
    return null;
}

let cachedSystemNodePath: string | null | undefined;
let systemNodeProbePromise: Promise<string | null> | null = null;

function findNodeOnPath(): string | null {
    const rawPath = process.env.PATH || process.env.Path || '';
    const dirs = rawPath
        .split(path.delimiter)
        .map((d) => d.trim().replace(/^"|"$/g, ''))
        .filter(Boolean);
    const binNames = process.platform === 'win32' ? ['node.exe', 'node.cmd', 'node'] : ['node'];
    for (const dir of dirs) {
        for (const name of binNames) {
            const candidate = path.join(dir, name);
            try {
                if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
                    return candidate;
                }
            } catch {
                // ignore inaccessible dir
            }
        }
    }
    return null;
}

async function resolveExtHostExecConfigAsync(): Promise<{ execPath: string; env: NodeJS.ProcessEnv }> {
    if (!process.versions.electron) {
        return { execPath: process.execPath, env: { ...process.env } };
    }
    if (cachedSystemNodePath === undefined) {
        if (!systemNodeProbePromise) {
            systemNodeProbePromise = (async () => {
                try {
                    const candidate = findNodeOnPath();
                    if (candidate && fs.existsSync(candidate)) {
                        const { stdout } = await execFileAsync(candidate, ['-v'], {
                            timeout: 1500,
                            encoding: 'utf8',
                            windowsHide: true,
                        });
                        const major = Number((String(stdout || '').trim().match(/^v(\d+)/) || [])[1] || 0);
                        cachedSystemNodePath = major >= 18 ? candidate : null;
                        return cachedSystemNodePath;
                    }
                } catch {
                    // fall back safely to ELECTRON_RUN_AS_NODE below
                }
                cachedSystemNodePath = null;
                return null;
            })();
        }
        await systemNodeProbePromise;
    }
    if (cachedSystemNodePath) {
        return { execPath: cachedSystemNodePath, env: { ...process.env } };
    }
    return { execPath: process.execPath, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } };
}

export function discoverRunnableExtensions(params: {
    workspaceRoots?: string[];
    globalExtensionsDir?: string;
    stateFile?: string;
    extraExtensionDirs?: string[];
}): RunnableExtensionDescriptor[] {
    const found = new Map<string, RunnableExtensionDescriptor>();
    const savedState = loadPersistedExtensionsState(params.stateFile);
    const neuralRoot = params.globalExtensionsDir || path.join(os.homedir(), '.neural', 'extensions');

    const inspectExtensionDir = (dirPath: string, source: 'global' | 'workspace' | 'repo') => {
        const candidates = [path.join(dirPath, 'extension'), dirPath];
        for (const extRoot of candidates) {
            const pkgPath = path.join(extRoot, 'package.json');
            if (!fs.existsSync(pkgPath)) continue;
            try {
                const rawJson = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
                const manifest = validateExtensionManifest(rawJson);
                const rawEntry = manifest?.main || manifest?.browser;
                if (!manifest || !rawEntry) continue;
                const extId = `${manifest.publisher}.${manifest.name}`;
                const saved = savedState[extId];
                if (saved && saved.enabled === false) continue;
                const mainPath = resolveExtensionEntrypoint(extRoot, rawEntry);
                if (!mainPath) continue;
                if (!found.has(extId)) {
                    found.set(extId, {
                        id: extId,
                        extensionPath: extRoot,
                        mainPath,
                        activationEvents: Array.isArray(manifest.activationEvents) ? manifest.activationEvents : [],
                        packageJSON: rawJson,
                        source,
                    });
                }
                break;
            } catch {
                // ignore unreadable manifest
            }
        }
    };

    const scanContainerDir = (containerDir: string, source: 'global' | 'workspace' | 'repo') => {
        if (!containerDir || !fs.existsSync(containerDir)) return;
        try {
            for (const entry of fs.readdirSync(containerDir, { withFileTypes: true })) {
                if (!entry.isDirectory()) continue;
                inspectExtensionDir(path.join(containerDir, entry.name), source);
            }
        } catch {
            // ignore inaccessible dir
        }
    };

    // 1. Global sideloaded .vsix directory (~/.neural/extensions)
    scanContainerDir(neuralRoot, 'global');

    // 2. Workspace local extensions (.neural/extensions, .vscode/extensions)
    for (const root of params.workspaceRoots || []) {
        if (!root) continue;
        scanContainerDir(path.join(root, '.neural', 'extensions'), 'workspace');
        scanContainerDir(path.join(root, '.vscode', 'extensions'), 'workspace');
    }

    // 3. Explicit extra extension dirs (e.g. bundled repo extensions/* or test fixtures)
    for (const dir of params.extraExtensionDirs || []) {
        if (!dir || !fs.existsSync(dir)) continue;
        if (fs.existsSync(path.join(dir, 'package.json'))) {
            inspectExtensionDir(dir, 'repo');
        } else {
            scanContainerDir(dir, 'repo');
        }
    }

    return Array.from(found.values());
}

export class ExtensionHostManager {
    private worker: ChildProcess | null = null;
    private status: ExtensionHostStateSnapshot['status'] = 'stopped';
    private startPromise: Promise<void> | null = null;
    private nextReqId = 1;
    private pendingCalls = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
    private eventListeners = new Set<(eventName: string, payload: any) => void>();
    private discovered = new Map<string, RunnableExtensionDescriptor>();
    private activeExtensions = new Set<string>();
    private activationInFlight = new Map<string, Promise<boolean>>();
    private activationErrors = new Map<string, string>();
    private registeredCommands = new Map<string, string>(); // commandId -> extensionId
    private statusBarItems = new Map<string, HostStatusBarItem>();
    private outputChannels = new Map<string, HostOutputChannelState>();
    private webviews = new Map<string, HostWebviewPanelState>();
    private treeViews = new Map<string, HostTreeViewMeta>();
    private diagnosticCollections = new Map<string, HostDiagnosticEntry[]>();
    private fileSystemSchemes = new Set<string>();
    private fallbackSecrets = new Map<string, string>();
    private pendingUiRequests = new Map<string, { resolve: (v: any) => void; timer: NodeJS.Timeout }>();
    private workspaceRoots: string[] = [];
    private openLanguages = new Set<string>();
    private restartCount = 0;
    private disposed = false;
    private transportMode: 'ipc' | 'stdio' = 'ipc';
    private activeRemoteTarget: RemoteHostTarget | null = null;

    constructor(private readonly options: ExtensionHostOptions = {}) {
        if (options.onEvent) this.eventListeners.add(options.onEvent);
    }

    addEventListener(fn: (eventName: string, payload: any) => void): () => void {
        this.eventListeners.add(fn);
        return () => this.eventListeners.delete(fn);
    }

    private emit(eventName: string, payload: any): void {
        for (const fn of this.eventListeners) {
            try { fn(eventName, payload); } catch {}
        }
    }

    private isWorkerConnected(): boolean {
        if (!this.worker || this.worker.killed) return false;
        if (this.transportMode === 'stdio') {
            return Boolean(this.worker.stdin && !this.worker.stdin.destroyed && this.worker.stdin.writable);
        }
        return Boolean(this.worker.connected);
    }

    private sendRpcToWorker(msg: Record<string, any>): boolean {
        if (!this.isWorkerConnected() || !this.worker) return false;
        if (this.transportMode === 'stdio') {
            try {
                this.worker.stdin!.write(`${JSON.stringify(msg)}\n`);
                return true;
            } catch {
                return false;
            }
        }
        try {
            this.worker.send(msg);
            return true;
        } catch {
            return false;
        }
    }

    private resetWorkerConnection(): void {
        for (const p of this.pendingCalls.values()) {
            clearTimeout(p.timer);
            p.reject(new Error('Extension host connection reset'));
        }
        this.pendingCalls.clear();
        this.activeExtensions.clear();
        const prev = this.worker;
        this.worker = null;
        this.status = 'stopped';
        if (prev) {
            try { prev.kill(); } catch {}
        }
    }

    /**
     * Spawns and connects `extHostWorker.cjs --stdio` directly inside an SSH host, container,
     * WSL distro, or standalone stdio child process over newline-delimited JSON-RPC.
     */
    async connectRemoteHost(target: RemoteHostTarget): Promise<ExtensionHostStateSnapshot> {
        if (this.disposed) throw new Error('ExtensionHostManager has been disposed');
        this.resetWorkerConnection();
        this.activeRemoteTarget = target;
        this.transportMode = 'stdio';
        this.workspaceRoots = target.remoteWorkspace ? [target.remoteWorkspace] : [];
        this.status = 'starting';

        const workerPath = resolveExtHostWorkerPath(this.options.workerPath);
        if (!fs.existsSync(workerPath)) {
            this.status = 'crashed';
            throw new Error(`extHostWorker.cjs missing at ${workerPath}`);
        }
        const spec = buildRemoteExtHostSpawnSpec(target, workerPath);

        this.startPromise = new Promise<void>((resolve, reject) => {
            const child = spawn(spec.command, spec.args, {
                cwd: spec.cwd,
                env: spec.env ? { ...process.env, ...spec.env } : process.env,
                stdio: ['pipe', 'pipe', 'pipe'],
                windowsHide: true,
            });
            this.worker = child;

            let settled = false;
            const readyTimer = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    this.status = 'running';
                    resolve();
                }
            }, 6000);

            const pushErrLog = (text: string) => {
                if (!text.trim()) return;
                const chId = 'shilpi.exthost::Remote Extension Host';
                const prev = this.outputChannels.get(chId)?.text || '';
                this.outputChannels.set(chId, {
                    channelId: chId,
                    name: 'Remote Extension Host',
                    extensionId: 'shilpi.exthost',
                    text: (prev + text).slice(-50_000),
                });
                this.emit('ext:outputAppend', { channelId: chId, name: 'Remote Extension Host', extensionId: 'shilpi.exthost', text });
            };

            let stdoutBuf = '';
            child.stdout?.on('data', (chunk: Buffer) => {
                stdoutBuf += chunk.toString('utf8');
                let idx: number;
                while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
                    const line = stdoutBuf.slice(0, idx).trim();
                    stdoutBuf = stdoutBuf.slice(idx + 1);
                    if (!line) continue;
                    try {
                        const msg = JSON.parse(line);
                        if (msg?.kind === 'rpc_event' && msg.event === 'ext:workerReady' && !settled) {
                            settled = true;
                            clearTimeout(readyTimer);
                            this.status = 'running';
                            this.restartCount = 0;
                            resolve();
                            continue;
                        }
                        if (msg && typeof msg === 'object') {
                            this.handleWorkerMessage(msg);
                        }
                    } catch {
                        pushErrLog(`${line}\n`);
                    }
                }
            });
            child.stderr?.on('data', (d: Buffer) => pushErrLog(d.toString('utf8')));
            child.on('error', (err) => {
                if (!settled) {
                    settled = true;
                    clearTimeout(readyTimer);
                    this.status = 'crashed';
                    reject(err);
                }
            });
            child.on('exit', (code) => {
                if (this.worker !== child) return;
                for (const p of this.pendingCalls.values()) {
                    clearTimeout(p.timer);
                    p.reject(new Error(`Remote extension host exited (code=${code})`));
                }
                this.pendingCalls.clear();
                this.worker = null;
                this.activeExtensions.clear();
                this.status = 'stopped';
                this.emit('ext:hostChanged', this.getStateSnapshot());
            });
        }).finally(() => {
            this.startPromise = null;
        });

        await this.startPromise;
        await this.callWorker('syncWorkspace', { roots: this.workspaceRoots, config: {} }).catch(() => undefined);
        this.emit('ext:hostChanged', this.getStateSnapshot());
        return this.getStateSnapshot();
    }

    async disconnectRemoteHost(): Promise<ExtensionHostStateSnapshot> {
        const proc = this.worker;
        if (proc && !proc.killed && proc.exitCode === null) {
            await new Promise<void>((resolve) => {
                const done = () => {
                    clearTimeout(timer);
                    resolve();
                };
                const timer = setTimeout(done, 400);
                proc.once('exit', done);
                try { proc.stdin?.end(); } catch {}
                try { proc.kill(); } catch { done(); }
            });
        }
        this.resetWorkerConnection();
        this.activeRemoteTarget = null;
        this.transportMode = 'ipc';
        this.emit('ext:hostChanged', this.getStateSnapshot());
        return this.getStateSnapshot();
    }

    async ensureStarted(): Promise<void> {
        if (this.disposed) return;
        if (this.worker && !this.worker.killed && this.status === 'running') return;
        if (this.startPromise) return this.startPromise;
        if (this.activeRemoteTarget) {
            await this.connectRemoteHost(this.activeRemoteTarget);
            return;
        }
        this.transportMode = 'ipc';

        this.status = 'starting';
        this.startPromise = (async () => {
            const workerPath = resolveExtHostWorkerPath(this.options.workerPath);
            if (!fs.existsSync(workerPath)) {
                this.status = 'crashed';
                throw new Error(`extHostWorker.cjs missing at ${workerPath}`);
            }

            const { execPath, env } = await resolveExtHostExecConfigAsync();
            await new Promise<void>((resolve, reject) => {
            const child = fork(workerPath, [], {
                execPath,
                env,
                stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
                silent: true,
            });
            this.worker = child;

            let settled = false;
            const readyTimer = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    this.status = 'running';
                    resolve();
                }
            }, 3000);

            const pushWorkerLog = (chunk: string) => {
                const text = String(chunk || '');
                if (!text.trim()) return;
                const chId = 'shilpi.exthost::Extension Host';
                const prev = this.outputChannels.get(chId)?.text || '';
                this.outputChannels.set(chId, {
                    channelId: chId,
                    name: 'Extension Host',
                    extensionId: 'shilpi.exthost',
                    text: (prev + text).slice(-50_000),
                });
                this.emit('ext:outputAppend', { channelId: chId, name: 'Extension Host', extensionId: 'shilpi.exthost', text });
            };

            child.stdout?.on('data', (d) => pushWorkerLog(d.toString('utf8')));
            child.stderr?.on('data', (d) => pushWorkerLog(`[stderr] ${d.toString('utf8')}`));

            child.on('message', (msg: any) => {
                if (!msg || typeof msg !== 'object') return;
                if (msg.kind === 'rpc_event' && msg.event === 'ext:workerReady' && !settled) {
                    settled = true;
                    clearTimeout(readyTimer);
                    this.status = 'running';
                    this.restartCount = 0;
                    resolve();
                    return;
                }
                this.handleWorkerMessage(msg);
            });

            child.on('error', (err) => {
                if (!settled) {
                    settled = true;
                    clearTimeout(readyTimer);
                    this.status = 'crashed';
                    reject(err);
                }
            });

            child.on('exit', (code) => {
                if (this.worker !== child) return;
                for (const p of this.pendingCalls.values()) {
                    clearTimeout(p.timer);
                    p.reject(new Error(`Extension host exited cleanly/unexpectedly (code=${code})`));
                }
                this.pendingCalls.clear();
                this.worker = null;
                this.activeExtensions.clear();
                if (!this.disposed && code !== 0 && this.restartCount < 2) {
                    this.status = 'crashed';
                    this.restartCount++;
                    setTimeout(() => {
                        void this.syncWorkspace(this.workspaceRoots).catch(() => undefined);
                    }, 300);
                } else {
                    this.status = 'stopped';
                }
                this.emit('ext:hostChanged', this.getStateSnapshot());
            });
            });
        })().finally(() => {
            this.startPromise = null;
        });

        return this.startPromise;
    }

    private callWorker(method: string, params: Record<string, any> = {}, timeoutMs = 20_000): Promise<any> {
        return new Promise((resolve, reject) => {
            if (!this.isWorkerConnected()) {
                reject(new Error('Extension host worker is not connected'));
                return;
            }
            const id = this.nextReqId++;
            const timer = setTimeout(() => {
                this.pendingCalls.delete(id);
                reject(new Error(`Extension host call timed out: ${method}`));
            }, timeoutMs);
            this.pendingCalls.set(id, { resolve, reject, timer });
            this.sendRpcToWorker({ kind: 'rpc_request', id, method, params });
        });
    }

    private handleWorkerMessage(msg: any): void {
        if (msg.kind === 'rpc_response') {
            const pending = this.pendingCalls.get(msg.id);
            if (!pending) return;
            clearTimeout(pending.timer);
            this.pendingCalls.delete(msg.id);
            if (msg.error) pending.reject(new Error(msg.error));
            else pending.resolve(msg.result);
            return;
        }
        if (msg.kind === 'rpc_request') {
            void this.handleReverseRpcRequest(msg.id, msg.method, msg.params || {});
            return;
        }
        if (msg.kind === 'rpc_event') {
            this.handleWorkerEvent(msg.event, msg.payload || {});
        }
    }

    private async handleReverseRpcRequest(id: number, method: string, params: Record<string, any>): Promise<void> {
        const reply = (result?: any, error?: string) => {
            this.sendRpcToWorker({ kind: 'rpc_response', id, ...(error ? { error } : { result }) });
        };
        try {
            if (method === 'window:showInputBox' || method === 'window:showQuickPick' || method === 'window:showMessage') {
                const req: HostUiRequest = {
                    requestId: `extui-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                    kind: method === 'window:showInputBox' ? 'inputBox' : method === 'window:showQuickPick' ? 'quickPick' : 'message',
                    extensionId: String(params.extensionId || ''),
                    level: params.level,
                    message: params.message,
                    actions: params.actions,
                    options: params.options,
                    items: params.items,
                };
                if (this.options.uiRequestHandler) {
                    const ans = await this.options.uiRequestHandler(req);
                    reply(ans);
                    return;
                }
                if (this.eventListeners.size === 0) {
                    reply(undefined);
                    return;
                }
                const result = await new Promise<any>((resolve) => {
                    const timer = setTimeout(() => {
                        this.pendingUiRequests.delete(req.requestId);
                        resolve(undefined);
                    }, req.kind === 'message' && (!req.actions || req.actions.length === 0) ? 200 : 120_000);
                    this.pendingUiRequests.set(req.requestId, { resolve, timer });
                    this.emit('ext:uiRequest', req);
                });
                reply(result);
                return;
            }
            if (method === 'workspace:applyEdits') {
                const filePath = String(params.filePath || '');
                const edits = Array.isArray(params.edits) ? params.edits : [];
                if (filePath && edits.length > 0 && fs.existsSync(filePath)) {
                    try {
                        const raw = fs.readFileSync(filePath, 'utf8');
                        const eol = raw.includes('\r\n') ? '\r\n' : '\n';
                        const lines = raw.split(/\r?\n/);
                        const offsetAt = (ln: number, ch: number): number => {
                            const clampedLine = Math.max(0, Math.min(lines.length, ln));
                            let off = 0;
                            for (let i = 0; i < clampedLine; i++) off += lines[i].length + 1;
                            if (clampedLine < lines.length) {
                                off += Math.max(0, Math.min(lines[clampedLine].length, ch));
                            }
                            return off;
                        };
                        const normalized = raw.replace(/\r\n/g, '\n');
                        const sorted = edits
                            .map((e: any) => ({
                                start: offsetAt(e?.range?.start?.line ?? 0, e?.range?.start?.character ?? 0),
                                end: offsetAt(e?.range?.end?.line ?? 0, e?.range?.end?.character ?? 0),
                                newText: String(e?.newText ?? ''),
                            }))
                            .sort((a, b) => (b.start !== a.start ? b.start - a.start : b.end - a.end));
                        let updated = normalized;
                        for (const ed of sorted) {
                            updated = updated.slice(0, ed.start) + ed.newText + updated.slice(ed.end);
                        }
                        const finalContent = eol === '\r\n' ? updated.replace(/\n/g, '\r\n') : updated;
                        fs.writeFileSync(filePath, finalContent, 'utf8');
                    } catch {
                        // Best-effort disk sync; UI event still emitted below
                    }
                }
                this.emit('ext:applyEdits', params);
                reply(true);
                return;
            }
            if (method === 'env:clipboardRead') {
                try {
                    if (process.versions.electron) {
                        const { clipboard } = require('electron');
                        reply(clipboard.readText());
                        return;
                    }
                } catch {}
                reply('');
                return;
            }
            if (method === 'env:clipboardWrite') {
                try {
                    if (process.versions.electron) {
                        const { clipboard } = require('electron');
                        clipboard.writeText(String(params.text || ''));
                    }
                } catch {}
                reply(null);
                return;
            }
            if (method === 'env:openExternal') {
                try {
                    const urlStr = String(params.url || '');
                    if (process.versions.electron && /^https?:\/\//i.test(urlStr)) {
                        const { shell } = require('electron');
                        await shell.openExternal(urlStr);
                        reply(true);
                        return;
                    }
                } catch {}
                reply(false);
                return;
            }
            if (method === 'workspace:findFiles') {
                const found = this.findWorkspaceFiles(String(params.include || '**/*'), Number(params.maxResults || 200));
                reply(found);
                return;
            }
            if (method === 'commands:executeBuiltin') {
                this.emit('ext:builtinCommand', params);
                reply(null);
                return;
            }
            if (method === 'debug:startDebugging') {
                this.emit('ext:startDebugging', params);
                reply(true);
                return;
            }
            if (method === 'secrets:get' || method === 'secrets:store' || method === 'secrets:delete') {
                const extId = String(params.extensionId || 'default');
                const key = String(params.key || '');
                const secretKey = `ext:${extId}:${key}`;
                const store = this.options.secretStore;
                if (method === 'secrets:get') {
                    if (store) {
                        const val = store.getSecret(secretKey);
                        if (val) {
                            reply(val);
                            return;
                        }
                        const hasStored = typeof store.listSecretMeta === 'function'
                            ? store.listSecretMeta().some((m) => m.key === secretKey)
                            : false;
                        reply(hasStored ? '' : undefined);
                        return;
                    }
                    reply(this.fallbackSecrets.has(secretKey) ? this.fallbackSecrets.get(secretKey) : undefined);
                    return;
                }
                if (method === 'secrets:store') {
                    const plain = String(params.value ?? '');
                    if (store) store.setSecret(secretKey, plain);
                    else this.fallbackSecrets.set(secretKey, plain);
                    reply(true);
                    return;
                }
                if (store) store.deleteSecret(secretKey);
                else this.fallbackSecrets.delete(secretKey);
                reply(true);
                return;
            }
            reply(null);
        } catch (err: any) {
            reply(undefined, err?.message || String(err));
        }
    }

    resolveUiRequest(requestId: string, value: any): boolean {
        const entry = this.pendingUiRequests.get(requestId);
        if (!entry) return false;
        clearTimeout(entry.timer);
        this.pendingUiRequests.delete(requestId);
        entry.resolve(value);
        return true;
    }

    private findWorkspaceFiles(includePattern: string, maxResults: number): string[] {
        const out: string[] = [];
        const needle = includePattern.replace(/^\*\*\/?/, '').replace(/\*/g, '').toLowerCase();
        const walk = (dir: string, depth: number) => {
            if (depth > 8 || out.length >= maxResults) return;
            let entries: fs.Dirent[];
            try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
            for (const e of entries) {
                if (out.length >= maxResults) break;
                if (DEFAULT_IGNORED_SCAN_DIRS.has(e.name)) continue;
                const full = path.join(dir, e.name);
                if (e.isDirectory()) walk(full, depth + 1);
                else if (!needle || full.toLowerCase().includes(needle)) out.push(full);
            }
        };
        for (const root of this.workspaceRoots) walk(root, 0);
        return out;
    }

    private handleWorkerEvent(event: string, payload: any): void {
        if (event === 'ext:commandRegistered' && payload.commandId) {
            this.registeredCommands.set(String(payload.commandId), String(payload.extensionId || ''));
        } else if (event === 'ext:statusBarUpdate' && payload.id) {
            this.statusBarItems.set(payload.id, payload as HostStatusBarItem);
        } else if (event === 'ext:statusBarDispose' && payload.id) {
            this.statusBarItems.delete(payload.id);
        } else if (event === 'ext:outputAppend' && payload.channelId) {
            const prev = this.outputChannels.get(payload.channelId)?.text || '';
            this.outputChannels.set(payload.channelId, {
                channelId: payload.channelId,
                name: payload.name || payload.channelId,
                extensionId: payload.extensionId || '',
                text: (prev + String(payload.text || '')).slice(-50_000),
            });
        } else if (event === 'ext:outputReplace' && payload.channelId) {
            this.outputChannels.set(payload.channelId, {
                channelId: payload.channelId,
                name: payload.name || payload.channelId,
                extensionId: payload.extensionId || '',
                text: String(payload.text || '').slice(-50_000),
            });
        } else if (event === 'ext:outputClear' && payload.channelId) {
            const cur = this.outputChannels.get(payload.channelId);
            if (cur) cur.text = '';
        } else if (event === 'ext:webviewPanel' && payload.panelId) {
            this.webviews.set(payload.panelId, payload as HostWebviewPanelState);
        } else if (event === 'ext:webviewDispose' && payload.panelId) {
            this.webviews.delete(payload.panelId);
        } else if (event === 'ext:treeViewRegistered' && payload.viewId) {
            this.treeViews.set(String(payload.viewId), {
                viewId: String(payload.viewId),
                extensionId: String(payload.extensionId || ''),
                title: String(payload.title || payload.viewId),
            });
        } else if (event === 'ext:treeViewsChanged' && Array.isArray(payload.treeViews)) {
            this.treeViews.clear();
            for (const tv of payload.treeViews) {
                if (tv?.viewId) {
                    this.treeViews.set(String(tv.viewId), {
                        viewId: String(tv.viewId),
                        extensionId: String(tv.extensionId || ''),
                        title: String(tv.title || tv.viewId),
                    });
                }
            }
        } else if (event === 'ext:diagnostics' && payload.collectionId) {
            this.diagnosticCollections.set(payload.collectionId, Array.isArray(payload.entries) ? payload.entries : []);
            this.emit('ext:diagnosticsMerged', this.getMergedDiagnostics());
        } else if (event === 'ext:fileSystemProviderRegistered' && payload.scheme) {
            this.fileSystemSchemes.add(String(payload.scheme));
        }
        this.emit(event, payload);
    }

    getMergedDiagnostics(): HostDiagnosticEntry[] {
        const byFile = new Map<string, HostDiagnosticEntry['diagnostics']>();
        for (const entries of this.diagnosticCollections.values()) {
            for (const item of entries) {
                const key = item.filePath;
                if (!byFile.has(key)) byFile.set(key, []);
                byFile.get(key)!.push(...(item.diagnostics || []));
            }
        }
        return Array.from(byFile.entries()).map(([filePath, diagnostics]) => ({ filePath, diagnostics }));
    }

    async syncWorkspace(workspaceRoots: string[], config: Record<string, any> = {}): Promise<ExtensionHostStateSnapshot> {
        this.workspaceRoots = workspaceRoots.filter(Boolean);
        await this.ensureStarted();
        await this.callWorker('syncWorkspace', { roots: this.workspaceRoots, config });
        await this.refreshCatalog();
        return this.getStateSnapshot();
    }

    async refreshCatalog(): Promise<void> {
        const list = discoverRunnableExtensions({
            workspaceRoots: this.workspaceRoots,
            globalExtensionsDir: this.options.globalExtensionsDir,
            stateFile: this.options.stateFile,
            extraExtensionDirs: this.options.extraExtensionDirs,
        });
        this.discovered.clear();
        for (const item of list) this.discovered.set(item.id, item);

        for (const ext of list) {
            const shouldEagerActivate =
                ext.activationEvents.length === 0 ||
                ext.activationEvents.some((ev) => ev === '*' || ev === 'onStartupFinished') ||
                ext.activationEvents.some((ev) => {
                    if (!ev.startsWith('onLanguage:')) return false;
                    return this.openLanguages.has(ev.slice('onLanguage:'.length));
                }) ||
                ext.activationEvents.some((ev) => {
                    if (!ev.startsWith('workspaceContains:')) return false;
                    const pat = ev.slice('workspaceContains:'.length);
                    return this.workspaceRoots.some((r) => fs.existsSync(path.join(r, pat)));
                });
            if (shouldEagerActivate) {
                await this.activateExtension(ext.id);
            }
        }
        this.emit('ext:hostChanged', this.getStateSnapshot());
    }

    /**
     * Refreshes discovered extensions and restarts the worker when an active extension was disabled/removed.
     */
    async reloadRuntime(extensionId?: string): Promise<ExtensionHostStateSnapshot> {
        if (extensionId) {
            this.activationErrors.delete(extensionId);
        }
        const wasActive = Boolean(extensionId && this.activeExtensions.has(extensionId));
        if (wasActive && this.transportMode === 'ipc' && this.worker) {
            this.resetWorkerConnection();
            this.registeredCommands.clear();
            this.statusBarItems.clear();
            this.webviews.clear();
            this.treeViews.clear();
            this.diagnosticCollections.clear();
            this.fileSystemSchemes.clear();
            return this.syncWorkspace(this.workspaceRoots);
        }
        await this.refreshCatalog();
        return this.getStateSnapshot();
    }

    async activateExtension(extensionId: string): Promise<boolean> {
        if (this.activeExtensions.has(extensionId)) return true;
        if (this.activationInFlight.has(extensionId)) return this.activationInFlight.get(extensionId)!;
        const desc = this.discovered.get(extensionId);
        if (!desc) return false;

        const prom = (async () => {
            await this.ensureStarted();
            const res = await this.callWorker('activateExtension', {
                extensionId: desc.id,
                extensionPath: desc.extensionPath,
                mainPath: desc.mainPath,
                packageJSON: desc.packageJSON,
            });
            if (res?.ok) {
                this.activeExtensions.add(desc.id);
                this.activationErrors.delete(desc.id);
                for (const cmd of res.commands || []) {
                    this.registeredCommands.set(cmd, desc.id);
                }
                this.emit('ext:hostChanged', this.getStateSnapshot());
                return true;
            }
            this.activationErrors.set(desc.id, String(res?.error || 'Activation failed'));
            return false;
        })().finally(() => {
            this.activationInFlight.delete(extensionId);
        });

        this.activationInFlight.set(extensionId, prom);
        return prom;
    }

    async executeCommand(commandId: string, args: any[] = []): Promise<{ ok: boolean; result?: any; error?: string }> {
        await this.ensureStarted();
        if (!this.registeredCommands.has(commandId)) {
            if (this.discovered.size === 0) await this.refreshCatalog();
            for (const ext of this.discovered.values()) {
                const declaredCmds = (ext.packageJSON?.contributes?.commands || []).map((c: any) => c.command);
                const hasEvent =
                    ext.activationEvents.includes(`onCommand:${commandId}`) ||
                    ext.activationEvents.includes('*') ||
                    declaredCmds.includes(commandId);
                if (hasEvent) {
                    await this.activateExtension(ext.id);
                }
            }
        }
        return this.callWorker('executeCommand', { commandId, args });
    }

    async syncDocument(params: {
        filePath: string;
        content: string;
        languageId: string;
        version?: number;
        isDirty?: boolean;
        isActive?: boolean;
        selection?: { startLine: number; startCol: number; endLine: number; endCol: number };
        eventType?: 'open' | 'change' | 'save' | 'close';
    }): Promise<void> {
        if (params.languageId) this.openLanguages.add(params.languageId);
        await this.ensureStarted();
        for (const ext of this.discovered.values()) {
            if (ext.activationEvents.includes(`onLanguage:${params.languageId}`)) {
                await this.activateExtension(ext.id);
            }
        }
        await this.callWorker('syncDocument', params);
    }

    async provideCompletion(params: { filePath: string; line: number; character: number; triggerCharacter?: string }): Promise<any[]> {
        if (!this.worker) return [];
        return this.callWorker('provideCompletion', params, 5_000);
    }

    async provideHover(params: { filePath: string; line: number; character: number }): Promise<{ contents: string[] } | null> {
        if (!this.worker) return null;
        return this.callWorker('provideHover', params, 5_000);
    }

    async provideCodeActions(params: {
        filePath: string;
        range: { startLine: number; startCol: number; endLine: number; endCol: number };
        onlyKind?: string;
    }): Promise<any[]> {
        if (!this.worker) return [];
        return this.callWorker('provideCodeActions', params, 5_000);
    }

    async provideDefinition(params: {
        filePath: string;
        line: number;
        character: number;
    }): Promise<Array<{ filePath: string; startLine: number; startCol: number; endLine: number; endCol: number }>> {
        if (!this.worker) return [];
        return this.callWorker('provideDefinition', params, 5_000);
    }

    async provideReferences(params: {
        filePath: string;
        line: number;
        character: number;
        includeDeclaration?: boolean;
    }): Promise<Array<{ filePath: string; startLine: number; startCol: number; endLine: number; endCol: number }>> {
        if (!this.worker) return [];
        return this.callWorker('provideReferences', params, 5_000);
    }

    async provideDocumentSymbols(params: { filePath: string }): Promise<any[]> {
        if (!this.worker) return [];
        return this.callWorker('provideDocumentSymbols', params, 5_000);
    }

    async provideRenameEdits(params: { filePath: string; line: number; character: number; newName: string }): Promise<any[]> {
        if (!this.worker) return [];
        return this.callWorker('provideRenameEdits', params, 5_000);
    }

    async provideSignatureHelp(params: { filePath: string; line: number; character: number; triggerCharacter?: string }): Promise<any | null> {
        if (!this.worker) return null;
        return this.callWorker('provideSignatureHelp', params, 5_000);
    }

    async provideSemanticTokens(params: {
        filePath: string;
        range?: { startLine: number; startCol: number; endLine: number; endCol: number };
    }): Promise<{ resultId?: string; legend: { tokenTypes: string[]; tokenModifiers: string[] }; data: number[] } | null> {
        if (!this.worker) return null;
        return this.callWorker('provideSemanticTokens', params, 5_000);
    }

    getLanguageContributions(): { languages: HostLanguageContribution[]; grammars: HostGrammarContribution[] } {
        const languages: HostLanguageContribution[] = [];
        const grammars: HostGrammarContribution[] = [];
        const seenExtRoots = new Set<string>();
        const savedState = loadPersistedExtensionsState(this.options.stateFile);

        const inspectRoot = (extRoot: string) => {
            const normRoot = path.resolve(extRoot);
            if (seenExtRoots.has(normRoot)) return;
            seenExtRoots.add(normRoot);
            const pkgPath = path.join(normRoot, 'package.json');
            if (!fs.existsSync(pkgPath)) return;
            try {
                const rawJson = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
                const manifest = validateExtensionManifest(rawJson);
                if (!manifest) return;
                const extId = `${manifest.publisher}.${manifest.name}`;
                if (savedState[extId]?.enabled === false) return;
                const contribs = rawJson?.contributes;
                if (!contribs || typeof contribs !== 'object') return;

                if (Array.isArray(contribs.languages)) {
                    for (const l of contribs.languages) {
                        if (!l || typeof l.id !== 'string') continue;
                        let configurationJson: Record<string, any> | null = null;
                        if (typeof l.configuration === 'string') {
                            const cfgAbs = path.resolve(normRoot, l.configuration);
                            if (cfgAbs.startsWith(normRoot) && fs.existsSync(cfgAbs)) {
                                try { configurationJson = JSON.parse(fs.readFileSync(cfgAbs, 'utf8')); } catch {}
                            }
                        }
                        languages.push({
                            id: l.id,
                            extensions: Array.isArray(l.extensions) ? l.extensions : undefined,
                            aliases: Array.isArray(l.aliases) ? l.aliases : undefined,
                            filenames: Array.isArray(l.filenames) ? l.filenames : undefined,
                            firstLine: typeof l.firstLine === 'string' ? l.firstLine : undefined,
                            configurationJson,
                        });
                    }
                }
                if (Array.isArray(contribs.grammars)) {
                    for (const g of contribs.grammars) {
                        if (!g || typeof g.scopeName !== 'string' || typeof g.path !== 'string') continue;
                        const gramAbs = path.resolve(normRoot, g.path);
                        if (!gramAbs.startsWith(normRoot) || !fs.existsSync(gramAbs)) continue;
                        if (!/\.(json|tmLanguage\.json|tmLanguage)$/i.test(gramAbs)) continue;
                        try {
                            const rawGram = fs.readFileSync(gramAbs, 'utf8');
                            if (!rawGram.trim().startsWith('{')) continue;
                            const grammarJson = JSON.parse(rawGram);
                            grammars.push({
                                extensionId: extId,
                                language: typeof g.language === 'string' ? g.language : undefined,
                                scopeName: g.scopeName,
                                grammarJson,
                            });
                        } catch {}
                    }
                }
            } catch {}
        };

        for (const desc of this.discovered.values()) inspectRoot(desc.extensionPath);
        const containerDirs = [
            this.options.globalExtensionsDir || path.join(os.homedir(), '.neural', 'extensions'),
            ...(this.workspaceRoots || []).flatMap((r) => [path.join(r, '.neural', 'extensions'), path.join(r, '.vscode', 'extensions')]),
            ...(this.options.extraExtensionDirs || []),
        ];
        for (const cDir of containerDirs) {
            if (!cDir || !fs.existsSync(cDir)) continue;
            if (fs.existsSync(path.join(cDir, 'package.json'))) {
                inspectRoot(cDir);
                continue;
            }
            try {
                for (const ent of fs.readdirSync(cDir, { withFileTypes: true })) {
                    if (!ent.isDirectory()) continue;
                    inspectRoot(path.join(cDir, ent.name, 'extension'));
                    inspectRoot(path.join(cDir, ent.name));
                }
            } catch {}
        }
        return { languages, grammars };
    }

    async statUri(uri: string): Promise<{ type: number; ctime: number; mtime: number; size: number }> {
        await this.ensureStarted();
        return this.callWorker('fsStat', { uri }, 5_000);
    }

    async readDirectoryUri(uri: string): Promise<Array<[string, number]>> {
        await this.ensureStarted();
        return this.callWorker('fsReadDirectory', { uri }, 5_000);
    }

    async readUri(uri: string): Promise<string> {
        await this.ensureStarted();
        const b64 = await this.callWorker('fsReadFile', { uri }, 5_000);
        return Buffer.from(String(b64 || ''), 'base64').toString('utf8');
    }

    async writeUri(uri: string, content: string, opts?: { create?: boolean; overwrite?: boolean }): Promise<{ ok: boolean }> {
        await this.ensureStarted();
        const contentBase64 = Buffer.from(String(content ?? ''), 'utf8').toString('base64');
        return this.callWorker('fsWriteFile', { uri, contentBase64, create: opts?.create ?? true, overwrite: opts?.overwrite ?? true }, 5_000);
    }

    async getTreeViewItems(viewId: string): Promise<Array<{ id: string; label: string; description?: string; tooltip?: string; collapsibleState?: number; command?: string }>> {
        if (!this.worker) return [];
        return this.callWorker('getTreeViewItems', { viewId }, 5_000);
    }

    async formatDocument(params: { filePath: string; tabSize?: number; insertSpaces?: boolean }): Promise<any[]> {
        if (!this.worker) return [];
        return this.callWorker('formatDocument', params, 8_000);
    }

    async fetchExtensionTasks(typeFilter?: string): Promise<Array<{ extensionId: string; type: string; name: string; source: string; commandLine: string }>> {
        if (!this.worker) return [];
        return this.callWorker('fetchExtensionTasks', { typeFilter }, 5_000);
    }

    async getScmControls(): Promise<Array<{ id: string; label: string; rootPath: string; extensionId: string; groups: Array<{ id: string; label: string; count: number }> }>> {
        if (!this.worker) return [];
        return this.callWorker('getScmControls', {}, 5_000);
    }

    async getExtensionTests(): Promise<Array<{ id: string; label: string; extensionId: string; items: Array<{ id: string; label: string; fsPath: string }>; profiles: string[]; lastRunResults: any[] }>> {
        if (!this.worker) return [];
        return this.callWorker('getExtensionTests', {}, 5_000);
    }

    async postWebviewMessage(panelId: string, message: any): Promise<void> {
        if (!this.worker) return;
        await this.callWorker('deliverWebviewMessage', { panelId, message });
    }

    async disposeWebview(panelId: string): Promise<void> {
        this.webviews.delete(panelId);
        if (this.worker) {
            await this.callWorker('disposeWebview', { panelId }).catch(() => undefined);
        }
        this.emit('ext:webviewDispose', { panelId });
    }

    getStateSnapshot(): ExtensionHostStateSnapshot {
        return {
            status: this.status,
            workerPid: this.worker?.pid ?? null,
            discoveredExtensions: Array.from(this.discovered.values()).map((d) => ({
                id: d.id,
                activationEvents: d.activationEvents,
                commands: Array.isArray(d.packageJSON?.contributes?.commands) ? d.packageJSON.contributes.commands : [],
                source: d.source,
            })),
            activeExtensions: Array.from(this.activeExtensions),
            registeredCommands: Array.from(this.registeredCommands.entries()).map(([command, extensionId]) => ({ command, extensionId })),
            statusBarItems: Array.from(this.statusBarItems.values()).filter((i) => i.visible),
            outputChannels: Array.from(this.outputChannels.values()),
            webviews: Array.from(this.webviews.values()),
            treeViews: Array.from(this.treeViews.values()),
            fileSystemSchemes: Array.from(this.fileSystemSchemes),
            transportMode: this.transportMode,
            remoteTarget: this.activeRemoteTarget
                ? {
                      kind: this.activeRemoteTarget.kind,
                      host: 'host' in this.activeRemoteTarget ? this.activeRemoteTarget.host : undefined,
                      containerId: 'containerId' in this.activeRemoteTarget ? this.activeRemoteTarget.containerId : undefined,
                      distro: 'distro' in this.activeRemoteTarget ? this.activeRemoteTarget.distro : undefined,
                      remoteWorkspace: this.activeRemoteTarget.remoteWorkspace,
                  }
                : null,
            activationErrors: Object.fromEntries(this.activationErrors.entries()),
        };
    }

    dispose(): void {
        this.disposed = true;
        for (const p of this.pendingCalls.values()) {
            clearTimeout(p.timer);
            p.reject(new Error('Extension host shutting down'));
        }
        this.pendingCalls.clear();
        for (const ui of this.pendingUiRequests.values()) {
            clearTimeout(ui.timer);
            ui.resolve(undefined);
        }
        this.pendingUiRequests.clear();
        if (this.worker) {
            try { this.worker.kill(); } catch {}
            this.worker = null;
        }
        this.status = 'stopped';
    }
}
