import net from 'node:net'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'

export interface RuntimePortsSnapshot {
    terminalWsPort: number
    backendHttpPort: number
    updatedAt: number
}

const runtimePorts: RuntimePortsSnapshot = {
    terminalWsPort: 8765,
    backendHttpPort: Number(process.env.SHILPI_BACKEND_PORT || 8000),
    updatedAt: Date.now(),
}

export function setRuntimePort(key: 'terminalWsPort' | 'backendHttpPort', port: number): void {
    if (Number.isFinite(port) && port > 0) {
        runtimePorts[key] = port
        runtimePorts.updatedAt = Date.now()
    }
}

export function getRuntimePortsSnapshot(): RuntimePortsSnapshot {
    return { ...runtimePorts }
}

function normalizeValidPort(raw: unknown): number | null {
    const num = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim())
    if (!Number.isInteger(num) || num < 1 || num > 65535) return null
    return num
}

export function getDefaultRuntimePortsFilePath(env: NodeJS.ProcessEnv = process.env): string {
    if (env?.SHILPI_RUNTIME_PORTS_FILE && env.SHILPI_RUNTIME_PORTS_FILE.trim()) {
        return env.SHILPI_RUNTIME_PORTS_FILE.trim()
    }
    const baseDir = env?.LOCALAPPDATA?.trim() || os.tmpdir()
    return path.join(baseDir, 'Shilpi', 'runtime-ports.json')
}

export function resolveBackendHttpPort(
    preferredPort?: number,
    env: NodeJS.ProcessEnv = process.env,
    runtimeFilePath?: string,
): number {
    const direct = normalizeValidPort(preferredPort)
    if (direct !== null) return direct

    const envPort = normalizeValidPort(env?.SHILPI_BACKEND_PORT)
    if (envPort !== null) return envPort

    const effectiveRuntimeFile = runtimeFilePath !== undefined ? runtimeFilePath : getDefaultRuntimePortsFilePath(env)
    if (effectiveRuntimeFile) {
        try {
            if (fs.existsSync(effectiveRuntimeFile)) {
                const parsed = JSON.parse(fs.readFileSync(effectiveRuntimeFile, 'utf-8'))
                const filePort = normalizeValidPort(parsed?.backendHttpPort ?? parsed?.port)
                if (filePort !== null) return filePort
            }
        } catch {
            // Ignore malformed runtime port cache
        }
    }

    return 8000
}

export function getBackendHttpBaseUrl(port?: number): string {
    const p = normalizeValidPort(port) ?? runtimePorts.backendHttpPort
    return `http://127.0.0.1:${p}`
}

export function getBackendWsUrl(wsPath = '/api/ws', port?: number): string {
    const p = normalizeValidPort(port) ?? runtimePorts.backendHttpPort
    const cleanPath = wsPath.startsWith('/') ? wsPath : `/${wsPath}`
    return `ws://127.0.0.1:${p}${cleanPath}`
}

export type HealthProbeRequestFn = (
    options: { hostname: string; port: number; path: string; method: string; timeout: number },
    cb: (res: { statusCode?: number; resume: () => void }) => void,
) => {
    on: (event: 'timeout' | 'error', handler: () => void) => any
    destroy: () => any
    end: () => any
}

export async function probeBackendHealth(
    port = runtimePorts.backendHttpPort,
    timeoutMs = 1200,
    requestFn?: HealthProbeRequestFn,
): Promise<{ ok: boolean; port: number; latencyMs: number; status?: number }> {
    const started = Date.now()
    const doRequest: HealthProbeRequestFn =
        requestFn || (http.request as unknown as HealthProbeRequestFn)
    return new Promise((resolve) => {
        const req = doRequest(
            { hostname: '127.0.0.1', port, path: '/api/health', method: 'GET', timeout: timeoutMs },
            (res) => {
                res.resume()
                const status = res.statusCode ?? 0
                resolve({
                    ok: status >= 200 && status < 500,
                    port,
                    latencyMs: Math.max(0, Date.now() - started),
                    status,
                })
            },
        )
        req.on('timeout', () => {
            req.destroy()
            resolve({ ok: false, port, latencyMs: Math.max(0, Date.now() - started) })
        })
        req.on('error', () => {
            resolve({ ok: false, port, latencyMs: Math.max(0, Date.now() - started) })
        })
        req.end()
    })
}

export async function discoverAndSetBackendPort(options?: {
    candidatePorts?: number[]
    runtimeFilePath?: string
    timeoutMs?: number
    probeFn?: (port: number, timeoutMs: number) => Promise<{ ok: boolean; port: number; latencyMs: number; status?: number }>
}): Promise<number> {
    const resolvedInitial = resolveBackendHttpPort(undefined, process.env, options?.runtimeFilePath)
    const candidates = Array.from(
        new Set(
            [resolvedInitial, ...(options?.candidatePorts || []), runtimePorts.backendHttpPort, 8000]
                .map((p) => normalizeValidPort(p))
                .filter((p): p is number => p !== null),
        ),
    )

    const probeImpl = options?.probeFn || ((port: number, timeoutMs: number) => probeBackendHealth(port, timeoutMs))
    for (const candidate of candidates) {
        const probe = await probeImpl(candidate, options?.timeoutMs ?? 900)
        if (probe.ok) {
            setRuntimePort('backendHttpPort', candidate)
            return candidate
        }
    }

    setRuntimePort('backendHttpPort', resolvedInitial)
    return resolvedInitial
}

function isPidAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false
    try {
        process.kill(pid, 0)
        return true
    } catch (err: any) {
        return err?.code === 'EPERM'
    }
}

export function readActiveBackendStartupInfo(
    env: NodeJS.ProcessEnv = process.env,
    runtimeFilePath?: string,
    maxAgeMs = 120_000,
): { port: number; pid: number; status?: string } | null {
    const target = runtimeFilePath !== undefined ? runtimeFilePath : getDefaultRuntimePortsFilePath(env)
    if (!target) return null
    try {
        if (!fs.existsSync(target)) return null
        const parsed = JSON.parse(fs.readFileSync(target, 'utf-8'))
        const port = normalizeValidPort(parsed?.backendHttpPort ?? parsed?.port)
        const pid = Number(parsed?.pid)
        const status = typeof parsed?.status === 'string' ? parsed.status : undefined
        if (!port || !Number.isInteger(pid) || pid <= 0 || pid === process.pid) return null
        if (status === 'stopped') return null
        const updatedMs = typeof parsed?.updatedAt === 'string' ? Date.parse(parsed.updatedAt) : Number(parsed?.updatedAt)
        if (Number.isFinite(updatedMs) && Date.now() - updatedMs > maxAgeMs) return null
        if (!isPidAlive(pid)) return null
        return { port, pid, status }
    } catch {
        return null
    }
}

/**
 * Probes `preferredPort` on `host`; if in use (EADDRINUSE/EACCES), binds port 0
 * to allocate an ephemeral free local port cleanly without crashing the daemon.
 */
export function findFreeLocalPort(preferredPort: number, host = '127.0.0.1'): Promise<number> {
    const probe = (portToTry: number): Promise<number> =>
        new Promise((resolve, reject) => {
            const srv = net.createServer()
            srv.unref()
            srv.once('error', (err) => {
                reject(err)
            })
            srv.listen(portToTry, host, () => {
                const addr = srv.address()
                const bound = typeof addr === 'object' && addr ? addr.port : portToTry
                srv.close(() => resolve(bound))
            })
        })

    return probe(preferredPort).catch(() => probe(0))
}

/**
 * Cross-platform best-effort child process tree termination (used on shutdown
 * and daemon cleanup to avoid lingering child processes holding files/ports).
 */
export function terminateProcessTreeBestEffort(pid: number): boolean {
    if (!Number.isFinite(pid) || pid <= 0) return false
    try {
        if (process.platform === 'win32') {
            execFileSync('taskkill', ['/F', '/T', '/PID', String(pid)], {
                stdio: 'ignore',
                windowsHide: true,
                timeout: 4000,
            })
            return true
        }
        try {
            process.kill(-pid, 'SIGTERM')
            return true
        } catch {
            process.kill(pid, 'SIGTERM')
            return true
        }
    } catch {
        return false
    }
}

let managedPythonChild: ChildProcess | null = null

export function findPythonBackendRepoRoot(searchStarts?: string[]): string | null {
    const resPath = typeof (process as any).resourcesPath === 'string' ? (process as any).resourcesPath : ''
    const starts = searchStarts || [
        process.env.SHILPI_REPO_ROOT || '',
        process.cwd(),
        __dirname,
        resPath ? path.join(resPath, 'backend') : '',
        resPath,
    ]
    for (const start of starts) {
        if (!start) continue
        let cur = path.resolve(start)
        for (let i = 0; i < 6; i++) {
            const nestedBackend = path.join(cur, 'backend')
            if (fs.existsSync(path.join(nestedBackend, 'agent', 'api_server.py'))) {
                return nestedBackend
            }
            if (fs.existsSync(path.join(cur, 'agent', 'api_server.py'))) {
                return cur
            }
            const parent = path.dirname(cur)
            if (parent === cur) break
            cur = parent
        }
    }
    return null
}

export function resolvePythonExecutable(env: NodeJS.ProcessEnv = process.env, repoRoot?: string | null): string {
    const fromEnv = env.SHILPI_PYTHON_BIN?.trim() || env.PYTHON?.trim()
    if (fromEnv && fs.existsSync(fromEnv)) return fromEnv
    if (repoRoot) {
        for (const base of [repoRoot, path.dirname(repoRoot)]) {
            const venvPy = process.platform === 'win32'
                ? path.join(base, '.venv', 'Scripts', 'python.exe')
                : path.join(base, '.venv', 'bin', 'python')
            if (fs.existsSync(venvPy)) return venvPy
        }
    }
    const resPath = typeof (process as any).resourcesPath === 'string' ? (process as any).resourcesPath : ''
    if (resPath) {
        const bundledPy = process.platform === 'win32'
            ? path.join(resPath, 'python', 'python.exe')
            : path.join(resPath, 'python', 'bin', 'python3')
        if (fs.existsSync(bundledPy)) return bundledPy
    }
    const anacondaDefault = 'D:\\CLASS\\Artificial Intelligence\\Anaconda\\python.exe'
    if (process.platform === 'win32' && fs.existsSync(anacondaDefault)) {
        return anacondaDefault
    }
    return process.platform === 'win32' ? 'python' : 'python3'
}

export function resolveBundledBackendExecutable(
    env: NodeJS.ProcessEnv = process.env,
    repoRoot?: string | null,
    resourcesPathArg?: string,
): string | null {
    const explicit = env.SHILPI_BACKEND_EXE?.trim()
    if (explicit && fs.existsSync(explicit)) return explicit

    const exeName = process.platform === 'win32' ? 'shilpi-backend.exe' : 'shilpi-backend'
    const resPath = resourcesPathArg ?? (typeof (process as any).resourcesPath === 'string' ? (process as any).resourcesPath : '')
    const candidates: string[] = []
    if (resPath) {
        candidates.push(
            path.join(resPath, 'backend', 'shilpi-backend', exeName),
            path.join(resPath, 'backend', exeName),
            path.join(resPath, exeName),
        )
    }
    if (repoRoot) {
        const rootBase = path.basename(repoRoot) === 'backend' ? path.dirname(repoRoot) : repoRoot
        candidates.push(
            path.join(rootBase, 'frontend', 'desktop', 'resources', 'backend', 'shilpi-backend', exeName),
            path.join(rootBase, 'frontend', 'desktop', 'resources', 'backend', exeName),
            path.join(rootBase, 'desktop', 'resources', 'backend', 'shilpi-backend', exeName),
            path.join(rootBase, 'desktop', 'resources', 'backend', exeName),
        )
    }
    candidates.push(
        path.join(process.cwd(), 'resources', 'backend', 'shilpi-backend', exeName),
        path.join(process.cwd(), 'frontend', 'desktop', 'resources', 'backend', 'shilpi-backend', exeName),
        path.join(process.cwd(), 'desktop', 'resources', 'backend', 'shilpi-backend', exeName),
    )

    for (const cand of candidates) {
        try {
            if (cand && fs.existsSync(cand) && fs.statSync(cand).isFile()) {
                return cand
            }
        } catch {
            // keep checking
        }
    }
    return null
}

export function resolveBackendLaunchCommand(options?: {
    env?: NodeJS.ProcessEnv
    repoRoot?: string | null
    resourcesPath?: string
    preferBundledBinary?: boolean
}): {
    command: string
    args: string[]
    cwd: string
    mode: 'bundled_binary' | 'python_module'
} | null {
    const env = options?.env ?? process.env
    const repoRoot = options?.repoRoot ?? findPythonBackendRepoRoot()
    const preferBundled =
        options?.preferBundledBinary !== undefined
            ? options.preferBundledBinary
            : !(Boolean(repoRoot) && Boolean((process as any).defaultApp) && env?.SHILPI_FORCE_BUNDLED_BACKEND !== '1')

    if (preferBundled) {
        const bundledExe = resolveBundledBackendExecutable(env, repoRoot, options?.resourcesPath)
        if (bundledExe) {
            const writableCwd = env.LOCALAPPDATA?.trim()
                ? path.join(env.LOCALAPPDATA.trim(), 'Shilpi', 'backend')
                : os.tmpdir()
            try { fs.mkdirSync(writableCwd, { recursive: true }) } catch {}
            return {
                command: bundledExe,
                args: [],
                cwd: repoRoot || writableCwd,
                mode: 'bundled_binary',
            }
        }
    }

    if (!repoRoot) return null
    const pyBin = resolvePythonExecutable(env, repoRoot)
    return {
        command: pyBin,
        args: ['-m', 'agent.api_server'],
        cwd: repoRoot,
        mode: 'python_module',
    }
}

export async function ensureManagedPythonBackend(options?: {
    repoRoot?: string | null
    timeoutMs?: number
    runtimeFilePath?: string
    spawnFn?: typeof spawn
    probeFn?: (port: number, timeoutMs: number) => Promise<{ ok: boolean; port: number; latencyMs: number; status?: number }>
}): Promise<{ started: boolean; alreadyRunning: boolean; port: number; pid: number | null; mode?: 'bundled_binary' | 'python_module' }> {
    const initialPort = await discoverAndSetBackendPort({ runtimeFilePath: options?.runtimeFilePath, probeFn: options?.probeFn })
    const alive = await (options?.probeFn ? options.probeFn(initialPort, 900) : probeBackendHealth(initialPort, 900))
    if (alive.ok) {
        return { started: false, alreadyRunning: true, port: alive.port, pid: null }
    }

    const activeStartup = readActiveBackendStartupInfo(process.env, options?.runtimeFilePath)
    if (activeStartup) {
        setRuntimePort('backendHttpPort', activeStartup.port)
        return { started: false, alreadyRunning: true, port: activeStartup.port, pid: activeStartup.pid }
    }

    const repoRoot = options?.repoRoot ?? findPythonBackendRepoRoot()
    const launchSpec = resolveBackendLaunchCommand({ env: process.env, repoRoot })
    if (!launchSpec) {
        return { started: false, alreadyRunning: false, port: initialPort, pid: null }
    }

    const freePort = await findFreeLocalPort(resolveBackendHttpPort())
    setRuntimePort('backendHttpPort', freePort)
    const spawnImpl = options?.spawnFn || spawn
    const child = spawnImpl(launchSpec.command, launchSpec.args, {
        cwd: launchSpec.cwd,
        env: {
            ...process.env,
            SHILPI_BACKEND_PORT: String(freePort),
            OLLAMA_VULKAN: process.env.OLLAMA_VULKAN || '1',
        },
        stdio: 'ignore',
        windowsHide: true,
        detached: false,
    })
    managedPythonChild = child
    child.unref?.()
    child.once('exit', () => {
        if (managedPythonChild === child) {
            managedPythonChild = null
        }
    })

    const waitMs = options?.timeoutMs ?? (launchSpec.mode === 'bundled_binary' ? 45_000 : 8_000)
    const deadline = Date.now() + waitMs
    while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 400))
        const foundPort = await discoverAndSetBackendPort({ candidatePorts: [freePort] })
        const check = await probeBackendHealth(foundPort, 700)
        if (check.ok) {
            setRuntimePort('backendHttpPort', check.port)
            return { started: true, alreadyRunning: false, port: check.port, pid: child.pid ?? null, mode: launchSpec.mode }
        }
    }
    return { started: true, alreadyRunning: false, port: freePort, pid: child.pid ?? null, mode: launchSpec.mode }
}

export function stopManagedPythonBackend(): boolean {
    const pid = managedPythonChild?.pid
    managedPythonChild = null
    if (!pid) return false
    return terminateProcessTreeBestEffort(pid)
}
