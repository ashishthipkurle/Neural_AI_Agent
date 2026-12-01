import { app, BrowserWindow, dialog, IpcMain } from 'electron'
import path from 'path'
import fs from 'fs'
import crypto from 'crypto'
import { detectProjectFeatures, DetectedProjectInfo } from '../services/projectDetector'
import { parseJsonc } from '../utils/jsonc'
import {
    buildSshRemoteCommands,
    inspectRemoteEnvironment,
    parseSshTarget,
    RemoteProfilesStore,
    type RemoteWorkspaceProfile,
} from '../services/remoteWorkspace'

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
                active: false,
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
}
