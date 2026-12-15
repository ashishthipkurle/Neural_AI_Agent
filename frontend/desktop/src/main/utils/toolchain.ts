import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

export interface ResolvedPythonModule {
    pythonPath: string;
    available: boolean;
}

const moduleCache = new Map<string, ResolvedPythonModule>();
const executableCache = new Map<string, string | null>();

function getEnvPathCandidates(names: string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const add = (p: string) => {
        const norm = process.platform === 'win32' ? p.toLowerCase() : p;
        try {
            if (!seen.has(norm) && fs.existsSync(p) && fs.statSync(p).isFile()) {
                seen.add(norm);
                out.push(p);
            }
        } catch {
            // ignore inaccessible path entries
        }
    };

    const rawPath = process.env.PATH || process.env.Path || '';
    const pathDirs = rawPath
        .split(path.delimiter)
        .map((d) => d.trim().replace(/^"|"$/g, ''))
        .filter(Boolean);

    const winExts =
        process.platform === 'win32'
            ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM')
                  .split(';')
                  .map((e) => e.trim())
                  .filter(Boolean)
            : [];

    for (const name of names) {
        const hasExt = path.extname(name).length > 0;
        for (const dir of pathDirs) {
            add(path.join(dir, name));
            if (process.platform === 'win32' && !hasExt) {
                for (const ext of winExts) {
                    add(path.join(dir, `${name}${ext.toLowerCase()}`));
                }
            }
        }
    }

    if (out.length === 0 && process.platform !== 'win32') {
        for (const name of names) {
            try {
                const res = spawnSync('which', [name], { encoding: 'utf-8', windowsHide: true, timeout: 1500 });
                if (res.status === 0 && res.stdout) {
                    for (const line of res.stdout.split(/\r?\n/)) {
                        const trimmed = line.trim();
                        if (trimmed) add(trimmed);
                    }
                }
            } catch {
                // ignore
            }
        }
    }
    return out;
}

export function getPythonCandidates(workspaceRoot?: string | null): string[] {
    const candidates: string[] = [];
    const seen = new Set<string>();
    const pushIfExists = (p: string | null | undefined) => {
        if (!p) return;
        const resolved = path.resolve(p);
        const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
        if (!seen.has(key) && fs.existsSync(resolved)) {
            seen.add(key);
            candidates.push(resolved);
        }
    };

    if (process.env.SUTRA_PYTHON_PATH) {
        pushIfExists(process.env.SUTRA_PYTHON_PATH);
    }

    // 1. Workspace local virtualenvs first
    if (workspaceRoot) {
        for (const venvDir of ['.venv', 'venv', '.env', 'env']) {
            if (process.platform === 'win32') {
                pushIfExists(path.join(workspaceRoot, venvDir, 'Scripts', 'python.exe'));
            } else {
                pushIfExists(path.join(workspaceRoot, venvDir, 'bin', 'python'));
                pushIfExists(path.join(workspaceRoot, venvDir, 'bin', 'python3'));
            }
        }
    }

    // 2. PATH Python executables
    const pathBins = getEnvPathCandidates(
        process.platform === 'win32' ? ['python.exe', 'python3.exe'] : ['python3', 'python']
    );
    for (const p of pathBins) {
        pushIfExists(p);
    }

    // 3. Common Conda / Windows / Unix install roots
    const home = os.homedir();
    if (process.platform === 'win32') {
        const commonWinRoots = [
            process.env.CONDA_PREFIX,
            path.join(home, 'anaconda3'),
            path.join(home, 'miniconda3'),
            'D:\\CLASS\\Artificial Intelligence\\Anaconda',
            'C:\\ProgramData\\Anaconda3',
            'C:\\Anaconda3',
        ];
        for (const root of commonWinRoots) {
            if (root) pushIfExists(path.join(root, 'python.exe'));
        }
        const pyRoot = path.join(home, 'AppData', 'Local', 'Programs', 'Python');
        if (fs.existsSync(pyRoot)) {
            try {
                for (const entry of fs.readdirSync(pyRoot).sort().reverse()) {
                    pushIfExists(path.join(pyRoot, entry, 'python.exe'));
                }
            } catch {
                // ignore
            }
        }
    } else {
        for (const root of ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3']) {
            pushIfExists(root);
        }
    }

    return candidates;
}

export function resolvePythonForModule(moduleName: string, workspaceRoot?: string | null): ResolvedPythonModule | null {
    const cacheKey = `${workspaceRoot || ''}::${moduleName}`;
    if (moduleCache.has(cacheKey)) {
        return moduleCache.get(cacheKey)!;
    }

    const candidates = getPythonCandidates(workspaceRoot);
    for (const py of candidates) {
        try {
            const res = spawnSync(py, ['-c', `import ${moduleName}`], {
                encoding: 'utf-8',
                windowsHide: true,
                timeout: 4000,
            });
            if (res.status === 0) {
                const resolved: ResolvedPythonModule = { pythonPath: py, available: true };
                moduleCache.set(cacheKey, resolved);
                return resolved;
            }
        } catch {
            // try next candidate
        }
    }

    if (candidates.length > 0) {
        const fallback: ResolvedPythonModule = { pythonPath: candidates[0], available: false };
        moduleCache.set(cacheKey, fallback);
        return fallback;
    }
    return null;
}

export function resolveBestPython(workspaceRoot?: string | null): string | null {
    const candidates = getPythonCandidates(workspaceRoot);
    return candidates[0] || null;
}

export function resolveExecutable(names: string[], extraPaths: string[] = []): string | null {
    const key = [...names, ...extraPaths].join('|');
    if (executableCache.has(key)) {
        return executableCache.get(key)!;
    }

    const onPath = getEnvPathCandidates(names);
    if (onPath.length > 0) {
        executableCache.set(key, onPath[0]);
        return onPath[0];
    }

    for (const p of extraPaths) {
        if (p && fs.existsSync(p)) {
            executableCache.set(key, p);
            return p;
        }
    }

    executableCache.set(key, null);
    return null;
}

export function resolveTsServerPath(): string | null {
    const resPath = (process as any).resourcesPath as string | undefined;
    const rawCandidates = [
        resPath ? path.join(resPath, 'tsserver', 'tsserver.js') : '',
        resPath ? path.join(resPath, 'app.asar.unpacked', 'node_modules', 'typescript', 'lib', 'tsserver.js') : '',
        path.resolve(__dirname, '../../node_modules/typescript/lib/tsserver.js'),
        path.resolve(__dirname, '../../../node_modules/typescript/lib/tsserver.js'),
        path.resolve(process.cwd(), 'node_modules/typescript/lib/tsserver.js'),
        path.resolve(process.cwd(), 'desktop/node_modules/typescript/lib/tsserver.js'),
    ].filter(Boolean);
    const candidates: string[] = [];
    for (const c of rawCandidates) {
        if (/app\.asar[\\/]/i.test(c)) {
            candidates.push(c.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1'));
        }
        candidates.push(c);
    }
    for (const c of candidates) {
        if (fs.existsSync(c)) return c;
    }
    try {
        return require.resolve('typescript/lib/tsserver.js');
    } catch {
        return null;
    }
}

export function resolveNodeExecutable(): string {
    if (process.env.SUTRA_NODE_PATH && fs.existsSync(process.env.SUTRA_NODE_PATH)) {
        return process.env.SUTRA_NODE_PATH;
    }
    const found = resolveExecutable(
        process.platform === 'win32' ? ['node.exe', 'node'] : ['node'],
        ['C:\\Program Files\\nodejs\\node.exe', '/usr/local/bin/node', '/usr/bin/node']
    );
    return found || process.execPath;
}

export function isElectronNodeFallback(binPath: string): boolean {
    if (!binPath) return false;
    const base = path.basename(binPath).toLowerCase();
    if (base.includes('electron')) return true;
    if (process.versions?.electron && process.execPath) {
        try {
            return path.resolve(binPath).toLowerCase() === path.resolve(process.execPath).toLowerCase();
        } catch {
            return false;
        }
    }
    return false;
}

export function withNodeRuntimeEnv(
    binPath: string,
    baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...baseEnv };
    if (isElectronNodeFallback(binPath)) {
        env.ELECTRON_RUN_AS_NODE = '1';
    }
    return env;
}

export function clearToolchainCache(): void {
    moduleCache.clear();
    executableCache.clear();
}

export function quickExecCheck(bin: string, args: string[]): boolean {
    try {
        execFileSync(bin, args, { windowsHide: true, timeout: 3000, stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}
