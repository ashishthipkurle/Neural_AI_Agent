import { app, BrowserWindow, dialog, IpcMain } from 'electron'
import path from 'path'
import fs from 'fs'
import crypto from 'crypto'
import { detectProjectFeatures, DetectedProjectInfo } from '../services/projectDetector'
import { parseJsonc } from '../utils/jsonc'
import { safeSendToWindow } from '../utils/safeIpcSend'
import {
    buildSshRemoteCommands,
    inspectRemoteEnvironment,
    parseSshTarget,
    RemoteProfilesStore,
    type RemoteWorkspaceProfile,
} from '../services/remoteWorkspace'
import type { RemoteHostTarget } from '../services/remoteHostRuntime'
import { getExtensionHostManager } from './extensions.ipc'
import { lspManager } from '../lsp/LspManager'

export interface BuildStampInfo {
    commit: string
    builtAt: string
}

export const BUILD_STAMP: BuildStampInfo = {
    commit: '557059e',
    builtAt: '2026-11-15T22:40:00Z'
}

export interface IpcErrorRecord {
    timestamp: number
    channel: string
    error: string
    workspaceId?: string
}

export interface WorkspaceDiagnosticState {
    activeRoot: string | null
    workspaceId: string | null
    indexStatus: {
        state: 'uninitialized' | 'indexing' | 'ready' | 'error'
        fileCount: number
        lastIndexedAt?: number
    }
    watcherStatus: {
        active: boolean
        watchedPath: string | null
    }
    sandboxRoots: string[]
    agentBoundRoot: string | null
    gitRoot: string | null
    terminalCwds: string[]
    lastIpcErrors: IpcErrorRecord[]
    buildStamp: BuildStampInfo
}

// In-memory diagnostics & error ring buffer (last 20 errors)
const MAX_IPC_ERRORS = 20
const ipcErrorLog: IpcErrorRecord[] = []

let currentActiveRoot: string | null = null
let currentWorkspaceId: string | null = null
let currentSandboxRoots: string[] = []
let currentAgentBoundRoot: string | null = null
let currentGitRoot: string | null = null
let activeTerminalCwds: string[] = []
const activeWorkspaceWatchers = new Map<string, fs.FSWatcher>()
let watcherEmitTimer: ReturnType<typeof setTimeout> | null = null
let lastWatchedFilename: string | null = null

export function shouldIgnoreWatchFilename(filename: string | Buffer | null | undefined): boolean {
    if (!filename) return false
    const norm = String(filename).replace(/\\/g, '/').replace(/^\/+/, '')
    if (!norm) return false
    const parts = norm.split('/')
    if (parts.some((p) => p === '.git' || p === '.dart_tool' || p === '__pycache__' || p === '.venv' || p === 'dist' || p === '.next')) {
        return true
    }
    // Let top-level `node_modules` creation/removal through while suppressing deep package churn
    const nmIdx = parts.indexOf('node_modules')
    if (nmIdx !== -1 && nmIdx < parts.length - 1) {
        return true
    }
    if (norm.endsWith('.tmp') || norm.endsWith('~')) {
        return true
    }
    return false
}

export function closeWorkspaceWatchers(): void {
    if (watcherEmitTimer) {
        clearTimeout(watcherEmitTimer)
        watcherEmitTimer = null
    }
    for (const watcher of activeWorkspaceWatchers.values()) {
        try {
            watcher.close()
        } catch {
            // ignore close errors
        }
    }
    activeWorkspaceWatchers.clear()
    lastWatchedFilename = null
}

function scheduleWorkspaceChangedBroadcast(filename?: string | null): void {
    if (filename) lastWatchedFilename = filename
    if (watcherEmitTimer) return
    watcherEmitTimer = setTimeout(() => {
        watcherEmitTimer = null
        const changedFile = lastWatchedFilename
        lastWatchedFilename = null
        try {
            const windows = typeof BrowserWindow?.getAllWindows === 'function' ? BrowserWindow.getAllWindows() : []
            for (const win of windows) {
                safeSendToWindow(win, 'workspace:filesChanged', {
                    roots: [...currentSandboxRoots],
                    filename: changedFile,
                })
            }
        } catch {
            // ignore broadcast errors when no windows exist
        }
    }, 220)
    if (typeof (watcherEmitTimer as any)?.unref === 'function') {
        ;(watcherEmitTimer as any).unref()
    }
}

function syncWorkspaceWatchers(roots: string[]): void {
    const desired = new Set(roots)
    for (const [watchedRoot, watcher] of Array.from(activeWorkspaceWatchers.entries())) {
        if (!desired.has(watchedRoot)) {
            try {
                watcher.close()
            } catch {
                // ignore
            }
            activeWorkspaceWatchers.delete(watchedRoot)
        }
    }
    for (const root of desired) {
        if (activeWorkspaceWatchers.has(root)) continue
        try {
            if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) continue
            const onWatchEvent = (_eventType: string, filename: string | Buffer | null) => {
                if (shouldIgnoreWatchFilename(filename)) return
                scheduleWorkspaceChangedBroadcast(filename ? String(filename) : null)
            }
            let watcher: fs.FSWatcher
            try {
                watcher = fs.watch(root, { recursive: true, persistent: false }, onWatchEvent)
            } catch {
                watcher = fs.watch(root, { persistent: false }, onWatchEvent)
            }
            watcher.on('error', () => {
                try {
                    watcher.close()
                } catch {}
                activeWorkspaceWatchers.delete(root)
            })
            if (typeof (watcher as any).unref === 'function') {
                ;(watcher as any).unref()
            }
            activeWorkspaceWatchers.set(root, watcher)
        } catch {
            // ignore roots that cannot be watched
        }
    }
}

export function recordIpcError(channel: string, error: string | Error, workspaceId?: string): void {
    const errorMsg = typeof error === 'string' ? error : error?.message || String(error)
    ipcErrorLog.push({
        timestamp: Date.now(),
        channel,
        error: errorMsg,
        workspaceId: workspaceId || currentWorkspaceId || undefined
    })
    if (ipcErrorLog.length > MAX_IPC_ERRORS) {
        ipcErrorLog.shift()
    }
    console.error(`[IPC Error][${channel}][ws:${workspaceId || currentWorkspaceId || 'none'}]:`, errorMsg)
}

/**
 * Normalizes a path canonicalizing drive letter casing and separator slashes on Windows
 */
export function normalizeWorkspacePath(inputPath: string): string {
    if (!inputPath || typeof inputPath !== 'string') return ''
    let resolved = path.resolve(inputPath)
    // On Windows, normalize drive letter to uppercase e.g. D:\...
    if (process.platform === 'win32' && /^[a-zA-Z]:/.test(resolved)) {
        resolved = resolved.charAt(0).toUpperCase() + resolved.slice(1)
    }
    return path.normalize(resolved)
}

/**
 * Generates a deterministic, stable workspaceId from normalized root path
 */
export function getWorkspaceId(rootPath: string): string {
    const normalized = normalizeWorkspacePath(rootPath).toLowerCase()
    return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 12)
}

export function setActiveWorkspaceDiagnostics(rootInput: string | string[] | null): void {
    const rawList = Array.isArray(rootInput) ? rootInput : (rootInput ? [rootInput] : [])
    const normalizedRoots = Array.from(
        new Set(rawList.filter((r) => typeof r === 'string' && r.trim().length > 0).map((r) => normalizeWorkspacePath(r)))
    )
    if (normalizedRoots.length === 0) {
        currentActiveRoot = null
        currentWorkspaceId = null
        currentSandboxRoots = []
        currentAgentBoundRoot = null
        currentGitRoot = null
        return
    }
    currentActiveRoot = normalizedRoots[0]
    currentWorkspaceId = getWorkspaceId(currentActiveRoot)
    currentSandboxRoots = normalizedRoots
    currentAgentBoundRoot = currentActiveRoot

    // Check git root
    try {
        currentGitRoot = null
        let checkDir = currentActiveRoot
        while (checkDir && checkDir !== path.parse(checkDir).root) {
            if (fs.existsSync(path.join(checkDir, '.git'))) {
                currentGitRoot = checkDir
                break
            }
            checkDir = path.dirname(checkDir)
        }
    } catch {
        currentGitRoot = null
    }

    console.log(`[workspace:${currentWorkspaceId}] Active workspace roots (${normalizedRoots.length}): ${normalizedRoots.join(', ')} (Git: ${currentGitRoot || 'none'})`)
}

export function updateTerminalCwdDiagnostics(cwds: string[]): void {
    activeTerminalCwds = cwds
}

export function parseCodeWorkspaceContent(rawJson: string, baseDir: string, checkExists = true): string[] {
    const parsed = parseJsonc<any>(rawJson)
    const folders = Array.isArray(parsed?.folders) ? parsed.folders : []
    return folders
        .map((f: any) => (typeof f === 'string' ? f : f?.path))
        .filter((p: any): p is string => typeof p === 'string' && p.trim().length > 0)
        .map((p: string) => normalizeWorkspacePath(path.isAbsolute(p) ? p : path.resolve(baseDir, p)))
        .filter((p: string) => !checkExists || fs.existsSync(p))
}

export function serializeCodeWorkspaceContent(roots: string[], workspaceFilePath: string): string {
    const wsDir = path.dirname(workspaceFilePath)
    const payload = {
        folders: (roots || []).map((r) => {
            const rel = path.relative(wsDir, r)
            return { path: rel && !rel.startsWith('..') ? rel.replace(/\\/g, '/') : r }
        }),
        settings: {},
    }
    return JSON.stringify(payload, null, 2)
}

export function registerWorkspaceIpc(ipcMain: IpcMain): void {
    try {
        app?.once?.('will-quit', () => {
            closeWorkspaceWatchers()
        })
    } catch {
        // ignore outside Electron app lifecycle
    }

    // Diagnostic state query
    ipcMain.handle('workspace:getDiagnostics', async (): Promise<WorkspaceDiagnosticState> => {
        return {
            activeRoot: currentActiveRoot,
            workspaceId: currentWorkspaceId,
            indexStatus: {
                state: currentActiveRoot ? 'ready' : 'uninitialized',
                fileCount: 0,
            },
            watcherStatus: {
                active: activeWorkspaceWatchers.size > 0,
                watchedPath: currentActiveRoot
            },
            sandboxRoots: currentSandboxRoots,
            agentBoundRoot: currentAgentBoundRoot,
            gitRoot: currentGitRoot,
            terminalCwds: activeTerminalCwds,
            lastIpcErrors: [...ipcErrorLog],
            buildStamp: BUILD_STAMP
        }
    })

    // Get Build Stamp directly
    ipcMain.handle('workspace:getBuildStamp', async (): Promise<BuildStampInfo> => {
        return BUILD_STAMP
    })

    // Detect project features (depth 3 manifests)
    ipcMain.handle('workspace:detectProject', async (_, rootPath: string): Promise<DetectedProjectInfo> => {
        return detectProjectFeatures(rootPath)
    })

    // Compare explorer loaded paths with disk
    ipcMain.handle('workspace:compareWithDisk', async (_, { rootPath, explorerPaths }: { rootPath: string; explorerPaths: string[] }) => {
        const normRoot = normalizeWorkspacePath(rootPath)
        const diskPaths: string[] = []

        function walk(dir: string, depth: number) {
            if (depth > 3) return
            try {
                const entries = fs.readdirSync(dir, { withFileTypes: true })
                for (const e of entries) {
                    if (e.name === '.git' || e.name === 'node_modules') continue
                    const full = path.join(dir, e.name)
                    const rel = path.relative(normRoot, full).split(path.sep).join('/')
                    diskPaths.push(rel)
                    if (e.isDirectory() && e.name !== 'build' && e.name !== '.dart_tool') {
                        walk(full, depth + 1)
                    }
                }
            } catch {}
        }

        walk(normRoot, 1)

        const normExplorer = explorerPaths.map(p => {
            const normP = normalizeWorkspacePath(p)
            return path.relative(normRoot, normP).split(path.sep).join('/')
        }).filter(Boolean)

        const missingOnDisk = normExplorer.filter(p => !diskPaths.includes(p))
        const discrepancies: string[] = []
        if (missingOnDisk.length > 0) {
            discrepancies.push(`Missing on disk: ${missingOnDisk.slice(0, 5).join(', ')}`)
        }

        return {
            identical: discrepancies.length === 0,
            diskCount: diskPaths.length,
            explorerCount: normExplorer.length,
            discrepancies
        }
    })

    // Notify workspace change from renderer (single or multi-root)
    ipcMain.handle('workspace:setActiveRoot', async (_, rootPath: string | string[] | null) => {
        setActiveWorkspaceDiagnostics(rootPath)
        syncWorkspaceWatchers(currentSandboxRoots)
        return { success: true, workspaceId: currentWorkspaceId }
    })

    // Open a .code-workspace file and resolve its folder paths
    ipcMain.handle('workspace:openWorkspaceFile', async (event) => {
        const win = BrowserWindow.fromWebContents(event.sender)
        if (!win) return null
        const picked = await dialog.showOpenDialog(win, {
            title: 'Open Workspace from File (.code-workspace)',
            filters: [{ name: 'VS Code Workspace', extensions: ['code-workspace', 'json'] }],
            properties: ['openFile'],
        })
        if (picked.canceled || !picked.filePaths[0]) return null
        const filePath = picked.filePaths[0]
        try {
            const raw = await fs.promises.readFile(filePath, 'utf-8')
            const baseDir = path.dirname(filePath)
            const resolvedRoots = parseCodeWorkspaceContent(raw, baseDir, true)
            return {
                filePath,
                name: path.basename(filePath, path.extname(filePath)),
                roots: resolvedRoots,
            }
        } catch (err: any) {
            return { error: err?.message || 'Failed to parse workspace file', roots: [] }
        }
    })

    // Save current multi-root workspace to a .code-workspace file
    ipcMain.handle('workspace:saveWorkspaceFile', async (event, { roots, name }: { roots: string[]; name?: string }) => {
        const win = BrowserWindow.fromWebContents(event.sender)
        if (!win) return { success: false }
        const defaultName = `${(name || 'workspace').replace(/[\\/:*?"<>|]/g, '_')}.code-workspace`
        const picked = await dialog.showSaveDialog(win, {
            title: 'Save Workspace As',
            defaultPath: roots[0] ? path.join(path.dirname(roots[0]), defaultName) : defaultName,
            filters: [{ name: 'VS Code Workspace', extensions: ['code-workspace'] }],
        })
        if (picked.canceled || !picked.filePath) return { success: false }
        const content = serializeCodeWorkspaceContent(roots || [], picked.filePath)
        await fs.promises.writeFile(picked.filePath, content, 'utf-8')
        return { success: true, filePath: picked.filePath }
    })

    // Inspect Dev Container, WSL, and SSH remote workspace context
    ipcMain.removeHandler('workspace:inspectRemoteEnvironment')
    ipcMain.handle(
        'workspace:inspectRemoteEnvironment',
        async (_, params?: { workspaceRoot?: string | null; sshTarget?: string }) => {
            return inspectRemoteEnvironment(params?.workspaceRoot ?? currentActiveRoot, params?.sshTarget)
        }
    )

    const getProfilesStore = () => {
        let baseDir = path.join(process.cwd(), '.shilpi')
        try {
            baseDir = path.join(app.getPath('userData'), 'remote')
        } catch {
            // fallback outside full Electron runtime
        }
        return new RemoteProfilesStore(baseDir)
    }

    ipcMain.removeHandler('workspace:listRemoteProfiles')
    ipcMain.handle('workspace:listRemoteProfiles', async () => {
        return getProfilesStore().list()
    })

    ipcMain.removeHandler('workspace:saveRemoteProfile')
    ipcMain.handle(
        'workspace:saveRemoteProfile',
        async (
            _,
            input: Omit<RemoteWorkspaceProfile, 'id' | 'createdAt'> & { id?: string; sshTarget?: string }
        ) => {
            let parsedFields: Partial<RemoteWorkspaceProfile> = {}
            if (input.kind === 'ssh' && input.sshTarget?.trim()) {
                const target = parseSshTarget(input.sshTarget)
                parsedFields = {
                    host: target.host,
                    user: target.user,
                    port: target.port,
                    remotePath: target.remotePath || input.remotePath || '~',
                }
            }
            const profile = getProfilesStore().save({ ...input, ...parsedFields })
            const commands =
                profile.kind === 'ssh' && profile.host
                    ? buildSshRemoteCommands({
                          host: profile.host,
                          user: profile.user,
                          port: profile.port,
                          remotePath: profile.remotePath,
                      })
                    : undefined
            return { ok: true, profile, commands }
        }
    )

    ipcMain.removeHandler('workspace:deleteRemoteProfile')
    ipcMain.handle('workspace:deleteRemoteProfile', async (_, id: string) => {
        return { ok: getProfilesStore().delete(id) }
    })

    ipcMain.removeHandler('workspace:connectRemoteHost')
    ipcMain.handle('workspace:connectRemoteHost', async (_, params: { workspaceRoot?: string; target: RemoteHostTarget }) => {
        const wsRoot = params?.workspaceRoot || currentActiveRoot || params?.target?.remoteWorkspace
        if (wsRoot) {
            lspManager.setRemoteTarget(wsRoot, params.target)
        }
        const hostState = await getExtensionHostManager().connectRemoteHost(params.target)
        return { ok: true, workspaceRoot: wsRoot || null, hostState }
    })

    ipcMain.removeHandler('workspace:disconnectRemoteHost')
    ipcMain.handle('workspace:disconnectRemoteHost', async (_, params?: { workspaceRoot?: string }) => {
        const wsRoot = params?.workspaceRoot || currentActiveRoot
        if (wsRoot) {
            lspManager.setRemoteTarget(wsRoot, null)
        }
        const hostState = await getExtensionHostManager().disconnectRemoteHost()
        return { ok: true, hostState }
    })
}
