/**
 * DapManager: Unified Debug Adapter Protocol engine supporting:
 * 1. Python via `python -m debugpy.adapter` (stdio Content-Length DAP)
 * 2. Node.js via `node --inspect-brk=0` + Chrome DevTools Protocol over `ws`
 * 3. `.vscode/launch.json` JSONC parsing & auto-detected launch configurations
 */
import { ChildProcess, spawn } from 'child_process';
import { BrowserWindow } from 'electron';
import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import WebSocket from 'ws';
import { resolveNodeExecutable, resolvePythonForModule } from '../utils/toolchain';
import { stripJsonCommentsAndTrailingCommas } from '../utils/jsonc';

export { stripJsonCommentsAndTrailingCommas };

// ─── Shared Debug Types ──────────────────────────────────────────────

export interface DebugLaunchConfig {
    id: string;
    name: string;
    type: 'python' | 'node' | 'auto';
    request: 'launch' | 'attach';
    program: string;
    module?: string;
    args?: string[];
    cwd?: string;
    env?: Record<string, string>;
    port?: number;
    stopOnEntry?: boolean;
    justMyCode?: boolean;
    source?: 'launch.json' | 'auto';
}

export interface DebugBreakpointSpec {
    filePath: string;
    lines: number[];
    conditions?: Record<number, string>;
}

export interface DebugStackFrame {
    id: number;
    name: string;
    filePath: string;
    line: number;
    column: number;
}

export interface DebugScope {
    name: string;
    variablesReference: number;
    expensive?: boolean;
}

export interface DebugVariable {
    name: string;
    value: string;
    type?: string;
    variablesReference: number;
}

export interface DebugEvalResult {
    result: string;
    type?: string;
    variablesReference: number;
}

export type DebugSessionState = 'idle' | 'starting' | 'running' | 'paused' | 'stopped';

// ─── JSONC & launch.json Parser ──────────────────────────────────────

function expandDebugVariables(
    value: string,
    workspaceFolder: string,
    activeFile?: string | null
): string {
    const fileDir = activeFile ? path.dirname(activeFile) : workspaceFolder;
    const fileBase = activeFile ? path.basename(activeFile) : '';
    const fileExt = activeFile ? path.extname(activeFile) : '';
    const fileBaseNoExt = fileBase && fileExt ? fileBase.slice(0, -fileExt.length) : fileBase;

    return value
        .replace(/\$\{workspaceFolder\}/g, workspaceFolder)
        .replace(/\$\{file\}/g, activeFile || '')
        .replace(/\$\{fileDirname\}/g, fileDir)
        .replace(/\$\{fileBasename\}/g, fileBase)
        .replace(/\$\{fileBasenameNoExtension\}/g, fileBaseNoExt);
}

export function parseLaunchJsonContent(
    rawJson: string,
    workspaceFolder: string,
    activeFile?: string | null
): DebugLaunchConfig[] {
    try {
        const cleaned = stripJsonCommentsAndTrailingCommas(rawJson);
        const parsed = JSON.parse(cleaned);
        const configs = Array.isArray(parsed?.configurations) ? parsed.configurations : [];
        const result: DebugLaunchConfig[] = [];

        configs.forEach((cfg: any, idx: number) => {
            if (!cfg || typeof cfg !== 'object') return;
            const rawType = String(cfg.type || '').toLowerCase();
            let normalizedType: 'python' | 'node' | 'auto' = 'auto';
            if (rawType.includes('python') || rawType === 'debugpy') normalizedType = 'python';
            else if (rawType.includes('node') || rawType === 'pwa-node') normalizedType = 'node';
            else return; // skip unsupported external adapter types cleanly or keep? Let's keep only python/node/auto

            const rawProgram = cfg.program ? String(cfg.program) : (activeFile || '');
            const expandedProgram = expandDebugVariables(rawProgram, workspaceFolder, activeFile);
            const resolvedProgram = path.isAbsolute(expandedProgram)
                ? expandedProgram
                : (expandedProgram ? path.resolve(workspaceFolder, expandedProgram) : '');

            const rawCwd = cfg.cwd ? expandDebugVariables(String(cfg.cwd), workspaceFolder, activeFile) : workspaceFolder;
            const resolvedCwd = path.isAbsolute(rawCwd) ? rawCwd : path.resolve(workspaceFolder, rawCwd);

            const args = Array.isArray(cfg.args)
                ? cfg.args.map((a: any) => expandDebugVariables(String(a), workspaceFolder, activeFile))
                : [];

            result.push({
                id: `launch-json:${workspaceFolder}:${idx}:${cfg.name || 'config'}`,
                name: String(cfg.name || `Launch Config ${idx + 1}`),
                type: normalizedType,
                request: cfg.request === 'attach' ? 'attach' : 'launch',
                program: cfg.module ? '' : resolvedProgram,
                module: cfg.module ? String(cfg.module) : undefined,
                args,
                cwd: resolvedCwd,
                env: cfg.env && typeof cfg.env === 'object' ? cfg.env : undefined,
                port: typeof cfg.port === 'number' ? cfg.port : undefined,
                stopOnEntry: Boolean(cfg.stopOnEntry),
                justMyCode: cfg.justMyCode !== false,
                source: 'launch.json',
            });
        });
        return result;
    } catch {
        return [];
    }
}

export function detectWorkspaceLaunchConfigs(
    roots: string[],
    activeFile?: string | null
): DebugLaunchConfig[] {
    const configs: DebugLaunchConfig[] = [];
    const primaryRoot = roots[0] || '';

    for (const root of roots) {
        if (!root) continue;
        const launchPath = path.join(root, '.vscode', 'launch.json');
        if (fs.existsSync(launchPath)) {
            try {
                const raw = fs.readFileSync(launchPath, 'utf-8');
                configs.push(...parseLaunchJsonContent(raw, root, activeFile));
            } catch {
                // ignore malformed launch.json
            }
        }
    }

    // Add contextual current-file presets if activeFile is Python or JS/TS
    if (activeFile) {
        const ext = path.extname(activeFile).toLowerCase();
        const cwd = roots.find(r => activeFile.toLowerCase().startsWith(r.toLowerCase())) || path.dirname(activeFile) || primaryRoot;
        if (ext === '.py' || ext === '.pyw') {
            configs.push({
                id: `auto:python:${activeFile}`,
                name: `Python: ${path.basename(activeFile)}`,
                type: 'python',
                request: 'launch',
                program: activeFile,
                cwd,
                justMyCode: true,
                source: 'auto',
            });
        } else if (['.js', '.mjs', '.cjs', '.ts', '.tsx'].includes(ext)) {
            configs.push({
                id: `auto:node:${activeFile}`,
                name: `Node.js: ${path.basename(activeFile)}`,
                type: 'node',
                request: 'launch',
                program: activeFile,
                cwd,
                source: 'auto',
            });
        }
    }

    // Add entry-point presets discovered in roots (if not already covered)
    for (const root of roots) {
        if (!root || !fs.existsSync(root)) continue;
        for (const pyEntry of ['main.py', 'app.py', 'run.py', 'manage.py', 'server.py']) {
            const p = path.join(root, pyEntry);
            if (fs.existsSync(p) && !configs.some(c => c.program.toLowerCase() === p.toLowerCase())) {
                configs.push({
                    id: `auto:py-entry:${p}`,
                    name: `Python: ${pyEntry} (${path.basename(root)})`,
                    type: 'python',
                    request: 'launch',
                    program: p,
                    cwd: root,
                    justMyCode: true,
                    source: 'auto',
                });
                break;
            }
        }
        const pkgPath = path.join(root, 'package.json');
        if (fs.existsSync(pkgPath)) {
            try {
                const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
                if (typeof pkg.main === 'string') {
                    const mainFile = path.resolve(root, pkg.main);
                    if (fs.existsSync(mainFile) && !configs.some(c => c.program.toLowerCase() === mainFile.toLowerCase())) {
                        configs.push({
                            id: `auto:node-main:${mainFile}`,
                            name: `Node.js: ${pkg.main} (${path.basename(root)})`,
                            type: 'node',
                            request: 'launch',
                            program: mainFile,
                            cwd: root,
                            source: 'auto',
                        });
                    }
                }
            } catch {
                // ignore
            }
        }
    }

    return configs;
}

// ─── Python debugpy DAP Session ──────────────────────────────────────

class PythonDapSession extends EventEmitter {
    private proc: ChildProcess | null = null;
    private buffer: Buffer = Buffer.alloc(0);
    private seq = 1;
    private pending = new Map<number, { resolve: (body: any) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>();
    private activeThreadId = 1;
    private initialBreakpoints: DebugBreakpointSpec[] = [];
    private config: DebugLaunchConfig;
    private initializedPromiseResolve: (() => void) | null = null;

    constructor(config: DebugLaunchConfig, breakpoints: DebugBreakpointSpec[]) {
        super();
        this.config = config;
        this.initialBreakpoints = breakpoints;
    }

    async start(): Promise<void> {
        const cwd = this.config.cwd || (this.config.program ? path.dirname(this.config.program) : process.cwd());
        const pyMod = resolvePythonForModule('debugpy', cwd);
        if (!pyMod || !pyMod.available) {
            throw new Error(
                `debugpy is not installed for Python (${pyMod?.pythonPath || 'python not found'}). Install with: pip install debugpy`
            );
        }

        this.proc = spawn(pyMod.pythonPath, ['-m', 'debugpy.adapter'], {
            stdio: ['pipe', 'pipe', 'pipe'],
            cwd,
            env: { ...process.env, ...(this.config.env || {}) },
            windowsHide: true,
        });

        this.proc.stdout!.on('data', (chunk: Buffer) => this.onData(chunk));
        this.proc.stderr!.on('data', (chunk: Buffer) => {
            const text = chunk.toString('utf-8').trim();
            if (text) this.emit('output', { category: 'stderr', output: text + '\n' });
        });
        this.proc.on('exit', (code) => {
            this.rejectAll(new Error(`debugpy exited (code ${code})`));
            this.emit('exited', { exitCode: code ?? 0 });
            this.emit('terminated');
        });
        this.proc.on('error', (err) => {
            this.emit('output', { category: 'stderr', output: `[debugpy error] ${err.message}\n` });
            this.emit('terminated');
        });

        await this.request('initialize', {
            clientID: 'sutra-ide',
            clientName: 'Sutra IDE',
            adapterID: 'python',
            locale: 'en-US',
            linesStartAt1: true,
            columnsStartAt1: true,
            pathFormat: 'path',
            supportsVariableType: true,
            supportsVariablePaging: false,
            supportsRunInTerminalRequest: false,
        }, 25000);

        const initializedReady = new Promise<void>((resolve) => {
            this.initializedPromiseResolve = resolve;
            setTimeout(resolve, 6000); // fail-safe timeout
        });

        // Fire launch (debugpy sends `initialized` event before `launch` response resolves)
        const launchArgs: Record<string, any> = {
            name: this.config.name,
            type: 'python',
            request: 'launch',
            args: this.config.args || [],
            cwd,
            env: this.config.env || {},
            python: [pyMod.pythonPath],
            console: 'internalConsole',
            stopOnEntry: Boolean(this.config.stopOnEntry),
            justMyCode: this.config.justMyCode !== false,
            redirectOutput: true,
        };
        if (this.config.module) {
            launchArgs.module = this.config.module;
        } else {
            launchArgs.program = this.config.program;
        }
        const launchPromise = this.request('launch', launchArgs, 25000);

        await initializedReady;

        // Apply all initial breakpoints per file
        for (const bp of this.initialBreakpoints) {
            if (bp.lines.length > 0) {
                await this.setBreakpoints(bp.filePath, bp.lines, bp.conditions).catch(() => {});
            }
        }

        await this.request('configurationDone', {});
        await launchPromise;
    }

    async setBreakpoints(filePath: string, lines: number[], conditions?: Record<number, string>): Promise<any> {
        return await this.request('setBreakpoints', {
            source: { path: filePath },
            breakpoints: lines.map((line) => ({
                line,
                ...(conditions?.[line] ? { condition: conditions[line] } : {}),
            })),
        });
    }

    async continue(): Promise<void> {
        await this.request('continue', { threadId: this.activeThreadId });
    }

    async pause(): Promise<void> {
        await this.request('pause', { threadId: this.activeThreadId });
    }

    async next(): Promise<void> {
        await this.request('next', { threadId: this.activeThreadId });
    }

    async stepIn(): Promise<void> {
        await this.request('stepIn', { threadId: this.activeThreadId });
    }

    async stepOut(): Promise<void> {
        await this.request('stepOut', { threadId: this.activeThreadId });
    }

    async stackTrace(threadId?: number): Promise<DebugStackFrame[]> {
        let tid = threadId ?? this.activeThreadId;
        try {
            const threadsBody = await this.request('threads', {});
            if (!threadId && threadsBody?.threads?.[0]?.id !== undefined) {
                tid = threadsBody.threads[0].id;
                this.activeThreadId = tid;
            }
        } catch {
            // keep activeThreadId
        }
        const body = await this.request('stackTrace', { threadId: tid, startFrame: 0, levels: 40 });
        return (body?.stackFrames || []).map((f: any) => ({
            id: f.id,
            name: f.name || '<anonymous>',
            filePath: f.source?.path || f.source?.name || '',
            line: f.line || 1,
            column: f.column || 1,
        }));
    }

    async scopes(frameId: number): Promise<DebugScope[]> {
        const body = await this.request('scopes', { frameId });
        return (body?.scopes || []).map((s: any) => ({
            name: s.name || 'Scope',
            variablesReference: s.variablesReference || 0,
            expensive: Boolean(s.expensive),
        }));
    }

    async variables(variablesReference: number): Promise<DebugVariable[]> {
        const body = await this.request('variables', { variablesReference });
        return (body?.variables || []).map((v: any) => ({
            name: v.name || '',
            value: v.value ?? '',
            type: v.type,
            variablesReference: v.variablesReference || 0,
        }));
    }

    async evaluate(expression: string, frameId?: number, context: 'watch' | 'repl' | 'hover' = 'repl'): Promise<DebugEvalResult> {
        const body = await this.request('evaluate', {
            expression,
            ...(frameId !== undefined ? { frameId } : {}),
            context,
        });
        return {
            result: body?.result ?? '',
            type: body?.type,
            variablesReference: body?.variablesReference || 0,
        };
    }

    async stop(): Promise<void> {
        const proc = this.proc;
        try {
            await this.request('disconnect', { terminateDebuggee: true }, 1500).catch(() => {});
        } catch {}
        if (proc) {
            try {
                if (process.platform === 'win32' && proc.pid) {
                    await new Promise<void>((resolve) => {
                        const killer = spawn('taskkill', ['/F', '/T', '/PID', String(proc.pid)], {
                            windowsHide: true,
                            stdio: 'ignore',
                        });
                        killer.once('close', () => resolve());
                        killer.once('error', () => resolve());
                        setTimeout(resolve, 1500);
                    });
                } else {
                    proc.kill();
                }
            } catch {}
        }
        this.proc = null;
        this.rejectAll(new Error('Debug session stopped'));
    }

    // ─── DAP Stdio Transport ─────────────────────────────────────────

    private request(command: string, args: any, timeoutMs = 15000): Promise<any> {
        return new Promise((resolve, reject) => {
            if (!this.proc?.stdin?.writable) {
                return reject(new Error('DAP adapter not connected'));
            }
            const seq = this.seq++;
            const timer = setTimeout(() => {
                this.pending.delete(seq);
                reject(new Error(`DAP request ${command} timed out`));
            }, timeoutMs);
            this.pending.set(seq, { resolve, reject, timer });
            this.send({ seq, type: 'request', command, arguments: args });
        });
    }

    private send(payload: any): void {
        if (!this.proc?.stdin?.writable) return;
        const json = JSON.stringify(payload);
        const msg = `Content-Length: ${Buffer.byteLength(json, 'utf-8')}\r\n\r\n${json}`;
        this.proc.stdin.write(msg, 'utf-8');
    }

    private onData(chunk: Buffer): void {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        while (true) {
            const idx = this.buffer.indexOf('\r\n\r\n');
            if (idx < 0) break;
            const header = this.buffer.subarray(0, idx).toString('utf-8');
            const m = header.match(/Content-Length:\s*(\d+)/i);
            if (!m) {
                this.buffer = this.buffer.subarray(idx + 4);
                continue;
            }
            const len = parseInt(m[1], 10);
            const start = idx + 4;
            if (this.buffer.length < start + len) break;
            const bodyStr = this.buffer.subarray(start, start + len).toString('utf-8');
            this.buffer = this.buffer.subarray(start + len);
            try {
                this.handleMessage(JSON.parse(bodyStr));
            } catch {
                // ignore malformed frames
            }
        }
    }

    private handleMessage(msg: any): void {
        if (msg.type === 'response') {
            const p = this.pending.get(msg.request_seq);
            if (!p) return;
            this.pending.delete(msg.request_seq);
            clearTimeout(p.timer);
            if (msg.success) p.resolve(msg.body);
            else p.reject(new Error(msg.message || `DAP error in ${msg.command}`));
            return;
        }

        if (msg.type === 'request') {
            // Reverse requests from adapter
            this.send({
                seq: this.seq++,
                type: 'response',
                request_seq: msg.seq,
                command: msg.command,
                success: true,
                body: {},
            });
            return;
        }

        if (msg.type === 'event') {
            if (msg.event === 'initialized') {
                this.initializedPromiseResolve?.();
                this.initializedPromiseResolve = null;
            } else if (msg.event === 'stopped') {
                if (msg.body?.threadId !== undefined) {
                    this.activeThreadId = msg.body.threadId;
                }
                this.emit('stopped', {
                    reason: msg.body?.reason || 'breakpoint',
                    threadId: this.activeThreadId,
                    text: msg.body?.text || '',
                });
            } else if (msg.event === 'continued') {
                this.emit('continued', { threadId: msg.body?.threadId ?? this.activeThreadId });
            } else if (msg.event === 'output') {
                this.emit('output', {
                    category: msg.body?.category || 'stdout',
                    output: msg.body?.output || '',
                });
            } else if (msg.event === 'terminated') {
                this.emit('terminated');
            } else if (msg.event === 'exited') {
                this.emit('exited', { exitCode: msg.body?.exitCode ?? 0 });
            }
        }
    }

    private rejectAll(err: Error): void {
        for (const [, p] of this.pending) {
            clearTimeout(p.timer);
            p.reject(err);
        }
        this.pending.clear();
    }
}

// ─── Node.js Inspector CDP-to-DAP Session ────────────────────────────

class NodeInspectorSession extends EventEmitter {
    private proc: ChildProcess | null = null;
    private ws: WebSocket | null = null;
    private nextCdpId = 1;
    private pendingCdp = new Map<number, { resolve: (res: any) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>();
    private config: DebugLaunchConfig;
    private initialBreakpoints: DebugBreakpointSpec[];

    private scriptsById = new Map<string, string>(); // scriptId -> filePath
    private activeBreakpointIds = new Map<string, string[]>(); // normPath -> cdp breakpointIds
    private currentCallFrames = new Map<number, any>(); // numeric frameId -> CDP CallFrame
    private objectRefs = new Map<number, string>(); // variablesReference -> CDP objectId
    private nextFrameId = 1;
    private nextVarRef = 100;
    private handledInitialBreak = false;

    constructor(config: DebugLaunchConfig, breakpoints: DebugBreakpointSpec[]) {
        super();
        this.config = config;
        this.initialBreakpoints = breakpoints;
    }

    async start(): Promise<void> {
        const nodeBin = resolveNodeExecutable();
        const cwd = this.config.cwd || (this.config.program ? path.dirname(this.config.program) : process.cwd());
        const ext = path.extname(this.config.program).toLowerCase();
        const nodeArgs = ['--inspect-brk=0'];
        if (['.ts', '.mts', '.cts'].includes(ext)) {
            // Node >= 22.6 strips TypeScript types natively; older versions fall back cleanly
            nodeArgs.push('--experimental-strip-types');
        }
        nodeArgs.push(this.config.program, ...(this.config.args || []));

        this.proc = spawn(nodeBin, nodeArgs, {
            stdio: ['pipe', 'pipe', 'pipe'],
            cwd,
            env: { ...process.env, ...(this.config.env || {}) },
            windowsHide: true,
        });

        const wsUrl = await new Promise<string>((resolve, reject) => {
            let resolved = false;
            const timeout = setTimeout(() => {
                if (!resolved) reject(new Error('Timed out waiting for Node.js debugger WebSocket URL'));
            }, 10000);

            this.proc!.stdout!.on('data', (chunk: Buffer) => {
                this.emit('output', { category: 'stdout', output: chunk.toString('utf-8') });
            });
            this.proc!.stderr!.on('data', (chunk: Buffer) => {
                const text = chunk.toString('utf-8');
                const m = text.match(/Debugger listening on (ws:\/\/[^\s]+)/);
                if (m && !resolved) {
                    resolved = true;
                    clearTimeout(timeout);
                    resolve(m[1]);
                } else if (!text.includes('For help, see: https://nodejs.org/en/docs/inspector') && !text.includes('Debugger attached.')) {
                    this.emit('output', { category: 'stderr', output: text });
                }
            });
            this.proc!.on('exit', (code) => {
                if (!resolved) {
                    clearTimeout(timeout);
                    reject(new Error(`Node exited early (code ${code})`));
                }
                this.emit('exited', { exitCode: code ?? 0 });
                this.emit('terminated');
            });
            this.proc!.on('error', (err) => {
                if (!resolved) {
                    clearTimeout(timeout);
                    reject(err);
                }
            });
        });

        try {
            await new Promise<void>((resolve, reject) => {
                const sock = new WebSocket(wsUrl);
                this.ws = sock;
                sock.on('open', () => resolve());
                sock.on('error', (err: Error) => reject(err));
                sock.on('message', (data: any) => this.onWsMessage(data.toString()));
                sock.on('close', () => this.emit('terminated'));
            });
        } catch (err) {
            try { this.ws?.close(); } catch {}
            this.ws = null;
            try { this.proc?.kill(); } catch {}
            this.proc = null;
            throw err;
        }

        await this.cdp('Runtime.enable', {});
        await this.cdp('Debugger.enable', {});
        await this.cdp('Debugger.setBreakpointsActive', { active: true });

        for (const bp of this.initialBreakpoints) {
            if (bp.lines.length > 0) {
                await this.setBreakpoints(bp.filePath, bp.lines, bp.conditions).catch(() => {});
            }
        }

        await this.cdp('Runtime.runIfWaitingForDebugger', {});
    }

    async setBreakpoints(filePath: string, lines: number[], conditions?: Record<number, string>): Promise<any> {
        const key = filePath.replace(/\\/g, '/').toLowerCase();
        const oldIds = this.activeBreakpointIds.get(key) || [];
        for (const bpId of oldIds) {
            await this.cdp('Debugger.removeBreakpoint', { breakpointId: bpId }).catch(() => {});
        }

        let canonicalPath = filePath;
        try { canonicalPath = fs.realpathSync.native(filePath); } catch {}

        // Build a URL regex that matches both the canonical long path and
        // the original short path (Windows 8.3), since Node's inspector may
        // report scripts using either form.
        const pathVariants = new Set<string>([
            canonicalPath.replace(/\\/g, '/'),
            filePath.replace(/\\/g, '/'),
        ]);

        // Build alternation regex for all path variants
        const escapedVariants = [...pathVariants].map(p =>
            p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
             .replace(/ /g, '(?: |%20)')
             .replace(/^[A-Za-z]:/, (m) => `[${m[0].toLowerCase()}${m[0].toUpperCase()}]:`)
        );

        const pathRegex = escapedVariants.length > 1
            ? `(?:${escapedVariants.join('|')})`
            : escapedVariants[0];
        const urlRegex = `file:///${pathRegex}`;

        const newIds: string[] = [];
        for (const line of lines) {
            try {
                const res = await this.cdp('Debugger.setBreakpointByUrl', {
                    lineNumber: Math.max(0, line - 1),
                    columnNumber: 0,
                    urlRegex,
                    ...(conditions?.[line] ? { condition: conditions[line] } : {}),
                });
                if (res?.breakpointId) newIds.push(res.breakpointId);
            } catch {
                // ignore individual breakpoint registration issues
            }
        }
        this.activeBreakpointIds.set(key, newIds);
        return { breakpoints: lines.map(l => ({ line: l, verified: true })) };
    }

    async continue(): Promise<void> {
        await this.cdp('Debugger.resume', {});
        this.emit('continued', { threadId: 1 });
    }

    async pause(): Promise<void> {
        await this.cdp('Debugger.pause', {});
    }

    async next(): Promise<void> {
        await this.cdp('Debugger.stepOver', {});
    }

    async stepIn(): Promise<void> {
        await this.cdp('Debugger.stepInto', {});
    }

    async stepOut(): Promise<void> {
        await this.cdp('Debugger.stepOut', {});
    }

    async stackTrace(): Promise<DebugStackFrame[]> {
        const frames: DebugStackFrame[] = [];
        for (const [id, cf] of this.currentCallFrames.entries()) {
            const scriptUrl = cf.location?.scriptId ? (this.scriptsById.get(cf.location.scriptId) || '') : '';
            frames.push({
                id,
                name: cf.functionName || '(anonymous)',
                filePath: this.cdpUrlToPath(scriptUrl || cf.url || ''),
                line: (cf.location?.lineNumber ?? 0) + 1,
                column: (cf.location?.columnNumber ?? 0) + 1,
            });
        }
        return frames;
    }

    async scopes(frameId: number): Promise<DebugScope[]> {
        const cf = this.currentCallFrames.get(frameId);
        if (!cf || !Array.isArray(cf.scopeChain)) return [];
        const out: DebugScope[] = [];
        for (const s of cf.scopeChain) {
            if (!s.object?.objectId) continue;
            const ref = this.nextVarRef++;
            this.objectRefs.set(ref, s.object.objectId);
            const label = s.type === 'local' ? 'Local' : s.type === 'closure' ? `Closure (${s.name || ''})` : s.type === 'global' ? 'Global' : String(s.type || 'Scope');
            out.push({
                name: label,
                variablesReference: ref,
                expensive: s.type === 'global',
            });
        }
        return out;
    }

    async variables(variablesReference: number): Promise<DebugVariable[]> {
        const objectId = this.objectRefs.get(variablesReference);
        if (!objectId) return [];
        const res = await this.cdp('Runtime.getProperties', {
            objectId,
            ownProperties: true,
            generatePreview: true,
        });
        const props = Array.isArray(res?.result) ? res.result : [];
        return props.slice(0, 100).map((p: any) => {
            const valObj = p.value;
            let childRef = 0;
            let display = 'undefined';
            if (valObj) {
                if (valObj.objectId && (valObj.type === 'object' || valObj.type === 'function')) {
                    childRef = this.nextVarRef++;
                    this.objectRefs.set(childRef, valObj.objectId);
                }
                if ('value' in valObj && valObj.type !== 'undefined') {
                    display = valObj.type === 'string' ? JSON.stringify(valObj.value) : String(valObj.value);
                } else if (valObj.description) {
                    display = valObj.description;
                } else {
                    display = valObj.type || 'undefined';
                }
            }
            return {
                name: p.name,
                value: display,
                type: valObj?.subtype || valObj?.type,
                variablesReference: childRef,
            };
        });
    }

    async evaluate(expression: string, frameId?: number): Promise<DebugEvalResult> {
        const cf = frameId !== undefined ? this.currentCallFrames.get(frameId) : undefined;
        let res: any;
        if (cf?.callFrameId) {
            res = await this.cdp('Debugger.evaluateOnCallFrame', {
                callFrameId: cf.callFrameId,
                expression,
                generatePreview: true,
            });
        } else {
            res = await this.cdp('Runtime.evaluate', {
                expression,
                generatePreview: true,
            });
        }
        const obj = res?.exceptionDetails?.exception || res?.result;
        let ref = 0;
        if (obj?.objectId && obj.type === 'object') {
            ref = this.nextVarRef++;
            this.objectRefs.set(ref, obj.objectId);
        }
        const valStr = res?.exceptionDetails
            ? `Error: ${obj?.description || res.exceptionDetails.text || 'Evaluation failed'}`
            : ('value' in (obj || {}) ? (obj.type === 'string' ? JSON.stringify(obj.value) : String(obj.value)) : (obj?.description || obj?.type || 'undefined'));
        return { result: valStr, type: obj?.type, variablesReference: ref };
    }

    async stop(): Promise<void> {
        try { this.ws?.close(); } catch {}
        this.ws = null;
        try { this.proc?.kill(); } catch {}
        this.proc = null;
        for (const [, p] of this.pendingCdp) {
            clearTimeout(p.timer);
            p.reject(new Error('Debug session stopped'));
        }
        this.pendingCdp.clear();
    }

    // ─── CDP Helpers ─────────────────────────────────────────────────

    private cdp(method: string, params: any, timeoutMs = 10000): Promise<any> {
        return new Promise((resolve, reject) => {
            if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
                return reject(new Error('Node Inspector WebSocket is not open'));
            }
            const id = this.nextCdpId++;
            const timer = setTimeout(() => {
                this.pendingCdp.delete(id);
                reject(new Error(`CDP ${method} timed out`));
            }, timeoutMs);
            this.pendingCdp.set(id, { resolve, reject, timer });
            this.ws.send(JSON.stringify({ id, method, params }));
        });
    }

    private onWsMessage(raw: string): void {
        let msg: any;
        try { msg = JSON.parse(raw); } catch { return; }

        if (msg.id !== undefined) {
            const p = this.pendingCdp.get(msg.id);
            if (!p) return;
            this.pendingCdp.delete(msg.id);
            clearTimeout(p.timer);
            if (msg.error) p.reject(new Error(msg.error.message || 'CDP error'));
            else p.resolve(msg.result);
            return;
        }

        if (msg.method === 'Debugger.scriptParsed') {
            if (msg.params?.scriptId && msg.params?.url) {
                this.scriptsById.set(msg.params.scriptId, msg.params.url);
            }
        } else if (msg.method === 'Debugger.paused') {
            // Skip initial --inspect-brk break unless user asked for stopOnEntry or hit an explicit line-1 breakpoint
            const hitBps: string[] = Array.isArray(msg.params?.hitBreakpoints) ? msg.params.hitBreakpoints : [];
            if (!this.handledInitialBreak) {
                this.handledInitialBreak = true;
                if (!this.config.stopOnEntry && hitBps.length === 0) {
                    this.cdp('Debugger.resume', {}).catch(() => {});
                    return;
                }
            }

            this.currentCallFrames.clear();
            this.objectRefs.clear();
            this.nextFrameId = 1;
            const callFrames = Array.isArray(msg.params?.callFrames) ? msg.params.callFrames : [];
            for (const cf of callFrames) {
                this.currentCallFrames.set(this.nextFrameId++, cf);
            }

            const topReason = msg.params?.reason === 'Break' ? 'entry' : (msg.params?.reason || 'breakpoint');
            this.emit('stopped', {
                reason: topReason,
                threadId: 1,
                text: '',
            });
        } else if (msg.method === 'Debugger.resumed') {
            this.currentCallFrames.clear();
            this.emit('continued', { threadId: 1 });
        } else if (msg.method === 'Runtime.consoleAPICalled') {
            const args = (msg.params?.args || []).map((a: any) => a.value ?? a.description ?? '').join(' ');
            const cat = msg.params?.type === 'error' ? 'stderr' : 'console';
            if (args) this.emit('output', { category: cat, output: args + '\n' });
        }
    }

    private cdpUrlToPath(url: string): string {
        if (url.startsWith('file:///')) {
            const decoded = decodeURIComponent(url.slice(8));
            if (/^[A-Za-z]:/.test(decoded)) return decoded.replace(/\//g, '\\');
            return '/' + decoded;
        }
        return url;
    }
}

// ─── Unified DapManager Singleton ────────────────────────────────────

type UnifiedSession = PythonDapSession | NodeInspectorSession;

export class DapManager extends EventEmitter {
    private session: UnifiedSession | null = null;
    private sessionId: string | null = null;
    private status: DebugSessionState = 'idle';
    private lastConfig: DebugLaunchConfig | null = null;
    private lastBreakpoints: DebugBreakpointSpec[] = [];
    private mainWindow: BrowserWindow | null = null;

    setMainWindow(win: BrowserWindow | null): void {
        this.mainWindow = win;
    }

    getState(): { sessionId: string | null; status: DebugSessionState; config: DebugLaunchConfig | null } {
        return { sessionId: this.sessionId, status: this.status, config: this.lastConfig };
    }

    private sendEvent(payload: any): void {
        this.emit('event', payload);
        if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
        try {
            this.mainWindow.webContents.send('debug:event', payload);
        } catch {}
    }

    async start(config: DebugLaunchConfig, breakpoints: DebugBreakpointSpec[]): Promise<{ ok: boolean; sessionId: string; error?: string }> {
        if (this.session) {
            await this.stop();
        }

        const resolvedType = this.resolveAdapterType(config);
        const sessionId = `dbg-${Date.now()}`;
        this.sessionId = sessionId;
        this.lastConfig = config;
        this.lastBreakpoints = breakpoints;
        this.status = 'starting';
        this.sendEvent({ sessionId, type: 'started', config });

        const sess: UnifiedSession = resolvedType === 'python'
            ? new PythonDapSession(config, breakpoints)
            : new NodeInspectorSession(config, breakpoints);
        this.session = sess;

        sess.on('output', (data) => {
            this.sendEvent({ sessionId, type: 'output', category: data.category, output: data.output });
        });

        sess.on('stopped', async (data) => {
            this.status = 'paused';
            let frames: DebugStackFrame[] = [];
            try {
                frames = await sess.stackTrace(data.threadId);
            } catch {}
            this.sendEvent({
                sessionId,
                type: 'stopped',
                reason: data.reason,
                threadId: data.threadId,
                frames,
            });
        });

        sess.on('continued', (data) => {
            this.status = 'running';
            this.sendEvent({ sessionId, type: 'continued', threadId: data.threadId });
        });

        sess.on('exited', (data) => {
            this.sendEvent({ sessionId, type: 'exited', exitCode: data.exitCode });
        });

        sess.on('terminated', () => {
            if (this.sessionId === sessionId) {
                this.status = 'stopped';
                this.session = null;
                this.sendEvent({ sessionId, type: 'terminated' });
            }
        });

        try {
            await sess.start();
            if (this.status === 'starting') {
                this.status = 'running';
            }
            return { ok: true, sessionId };
        } catch (err: any) {
            const message = err?.message || String(err);
            await sess.stop().catch(() => {});
            this.status = 'stopped';
            this.session = null;
            this.sendEvent({ sessionId, type: 'output', category: 'stderr', output: `[Debug Error] ${message}\n` });
            this.sendEvent({ sessionId, type: 'terminated' });
            return { ok: false, sessionId, error: message };
        }
    }

    async stop(): Promise<void> {
        if (!this.session) {
            this.status = 'idle';
            return;
        }
        const sess = this.session;
        const sid = this.sessionId;
        this.session = null;
        this.status = 'stopped';
        await sess.stop();
        if (sid) this.sendEvent({ sessionId: sid, type: 'terminated' });
    }

    async restart(breakpoints?: DebugBreakpointSpec[]): Promise<{ ok: boolean; error?: string }> {
        if (!this.lastConfig) return { ok: false, error: 'No previous debug configuration' };
        const res = await this.start(this.lastConfig, breakpoints || this.lastBreakpoints);
        return { ok: res.ok, error: res.error };
    }

    async setBreakpoints(filePath: string, lines: number[], conditions?: Record<number, string>): Promise<any> {
        // Update stored snapshot too
        const idx = this.lastBreakpoints.findIndex(b => b.filePath.toLowerCase() === filePath.toLowerCase());
        const entry = { filePath, lines, conditions };
        if (idx >= 0) this.lastBreakpoints[idx] = entry;
        else this.lastBreakpoints.push(entry);

        if (!this.session) return { ok: true };
        return await this.session.setBreakpoints(filePath, lines, conditions);
    }

    async continue(): Promise<void> { await this.session?.continue(); }
    async pause(): Promise<void> { await this.session?.pause(); }
    async next(): Promise<void> { await this.session?.next(); }
    async stepIn(): Promise<void> { await this.session?.stepIn(); }
    async stepOut(): Promise<void> { await this.session?.stepOut(); }
    async stackTrace(threadId?: number): Promise<DebugStackFrame[]> { return (await this.session?.stackTrace(threadId)) || []; }
    async scopes(frameId: number): Promise<DebugScope[]> { return (await this.session?.scopes(frameId)) || []; }
    async variables(variablesReference: number): Promise<DebugVariable[]> { return (await this.session?.variables(variablesReference)) || []; }
    async evaluate(expression: string, frameId?: number, context: 'watch' | 'repl' | 'hover' = 'repl'): Promise<DebugEvalResult> {
        if (!this.session) throw new Error('No active debug session');
        return await this.session.evaluate(expression, frameId, context);
    }

    private resolveAdapterType(config: DebugLaunchConfig): 'python' | 'node' {
        if (config.type === 'python' || config.type === 'node') return config.type;
        const ext = path.extname(config.program || '').toLowerCase();
        if (ext === '.py' || ext === '.pyw') return 'python';
        return 'node';
    }
}

export const dapManager = new DapManager();
