import { IpcMain } from 'electron'
import path from 'path'
import fs from 'fs'
import crypto from 'crypto'
import { detectProjectFeatures, DetectedProjectInfo } from '../services/projectDetector'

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

export function setActiveWorkspaceDiagnostics(root: string | null): void {
    if (!root) {
        currentActiveRoot = null
        currentWorkspaceId = null
        currentSandboxRoots = []
        currentAgentBoundRoot = null
        currentGitRoot = null
        return
    }
    currentActiveRoot = normalizeWorkspacePath(root)
    currentWorkspaceId = getWorkspaceId(currentActiveRoot)
    currentSandboxRoots = [currentActiveRoot]
    currentAgentBoundRoot = currentActiveRoot

    // Check git root
    try {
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

    console.log(`[workspace:${currentWorkspaceId}] Active workspace set to: ${currentActiveRoot} (Git: ${currentGitRoot || 'none'})`)
}

export function updateTerminalCwdDiagnostics(cwds: string[]): void {
    activeTerminalCwds = cwds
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

    // Notify workspace change from renderer
    ipcMain.handle('workspace:setActiveRoot', async (_, rootPath: string | null) => {
        setActiveWorkspaceDiagnostics(rootPath)
        return { success: true, workspaceId: currentWorkspaceId }
    })
}
