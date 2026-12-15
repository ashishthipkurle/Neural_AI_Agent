import { IpcMain, dialog, shell, BrowserWindow, Notification, app } from 'electron'
import { exec } from 'child_process'
import { existsSync, mkdirSync, promises as fsPromises, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { promisify } from 'util'
import { safeSendToWindow } from '../utils/safeIpcSend'
import {
    AutoUpdateManager,
    evaluatePerfBudget,
    type DeepLinkAction,
    type UpdateChannel,
    type UpdateManifestEntry,
} from '../services/deepLinkAndUpdates'
import { getRuntimePortsSnapshot } from '../services/daemonLifecycle'

const execAsync = promisify(exec)
const MODULE_START_MS = Date.now()
let updateManagerSingleton: AutoUpdateManager | null = null

function getUpdateManager(): AutoUpdateManager {
    if (!updateManagerSingleton) {
        let ver = '1.0.0'
        try {
            ver = app.getVersion() || '1.0.0'
        } catch {}
        updateManagerSingleton = new AutoUpdateManager(undefined, ver)
    }
    return updateManagerSingleton
}

export interface SystemHandlerOptions {
    getStartupMs?: () => number
    consumeDeepLink?: () => DeepLinkAction | null
}

const BLOCKED_PATTERNS = [
    /rm\s+-rf\s+[\/\\]/i,
    /del\s+\/f\s+\/s\s+\/q/i,
    /format\s+[a-z]:/i
]

function isBlocked(command: string): boolean {
    return BLOCKED_PATTERNS.some(pattern => pattern.test(command))
}

export function registerSystemHandlers(
    ipcMain: IpcMain,
    mainWindow: BrowserWindow | null,
    options?: SystemHandlerOptions
): void {
    ipcMain.removeHandler('system:runCommand')
    ipcMain.handle('system:runCommand', async (_, command: string) => {
        if (!command || typeof command !== 'string') {
            return { approved: false, error: 'Invalid command' }
        }

        if (isBlocked(command)) {
            return { approved: false, error: 'Command blocked for safety' }
        }

        if (!mainWindow) return { approved: false, error: 'No window' }

        const result = await dialog.showMessageBox(mainWindow, {
            type: 'warning',
            title: 'Permission Required',
            message: 'AI Agent wants to run a command',
            detail: `Command: ${command}\n\nAllow this action?`,
            buttons: ['Deny', 'Allow'],
            defaultId: 0,
            cancelId: 0
        })

        if (result.response !== 1) return { approved: false }

        try {
            const { stdout, stderr } = await execAsync(command, { timeout: 30000 })
            return { approved: true, output: stdout, error: stderr || undefined }
        } catch (error: unknown) {
            const err = error as { message?: string }
            return { approved: true, error: err.message || 'Command failed' }
        }
    })

    ipcMain.removeHandler('system:openApp')
    ipcMain.handle('system:openApp', async (_, appName: string) => {
        if (!appName || typeof appName !== 'string') return { approved: false }
        if (!mainWindow) return { approved: false }

        const result = await dialog.showMessageBox(mainWindow, {
            type: 'question',
            title: 'Permission Required',
            message: 'AI Agent wants to open an application',
            detail: `Application: ${appName}\n\nAllow?`,
            buttons: ['Deny', 'Allow'],
            defaultId: 0
        })

        if (result.response !== 1) return { approved: false }

        try {
            await execAsync(`start "" "${appName}"`)
            return { approved: true }
        } catch {
            return { approved: false }
        }
    })

    ipcMain.removeHandler('system:openUrl')
    ipcMain.handle('system:openUrl', async (_, url: string) => {
        if (url && typeof url === 'string' && (url.startsWith('http://') || url.startsWith('https://'))) {
            await shell.openExternal(url)
        }
    })

    // Window controls for frameless window
    ipcMain.removeHandler('window:minimize')
    ipcMain.handle('window:minimize', () => {
        const win = BrowserWindow.getFocusedWindow() || mainWindow
        win?.minimize()
    })

    ipcMain.removeHandler('window:maximize')
    ipcMain.handle('window:maximize', () => {
        const win = BrowserWindow.getFocusedWindow() || mainWindow
        if (win) {
            win.isMaximized() ? win.unmaximize() : win.maximize()
        }
    })

    ipcMain.removeHandler('window:toggleFullScreen')
    ipcMain.handle('window:toggleFullScreen', () => {
        const win = BrowserWindow.getFocusedWindow() || mainWindow
        if (win) {
            win.setFullScreen(!win.isFullScreen())
        }
    })

    ipcMain.removeHandler('window:close')
    ipcMain.handle('window:close', () => {
        const win = BrowserWindow.getFocusedWindow() || mainWindow
        win?.close()
    })

    ipcMain.removeHandler('window:getState')
    ipcMain.handle('window:getState', () => {
        const win = BrowserWindow.getFocusedWindow() || mainWindow
        return {
            isMaximized: !!win?.isMaximized(),
            isFullScreen: !!win?.isFullScreen()
        }
    })

    // Pop-out secondary OS editor windows (VS Code-style detached multi-tab workbench window)
    const detachedPayloads = new Map<string, {
        windowId: string
        filePath: string
        title: string
        content: string
        language: string
        themeMode: 'light' | 'dark'
        isReadOnly?: boolean
        rootPath?: string | null
        tabs?: Array<{
            filePath: string
            title: string
            content: string
            language: string
            isReadOnly?: boolean
        }>
    }>()

    ipcMain.removeHandler('window:openDetachedEditor')
    ipcMain.handle('window:openDetachedEditor', (_, params: {
        filePath: string
        title?: string
        content?: string
        language?: string
        themeMode?: 'light' | 'dark'
        isReadOnly?: boolean
        rootPath?: string | null
        tabs?: Array<{
            filePath: string
            title?: string
            content?: string
            language?: string
            isReadOnly?: boolean
        }>
    }) => {
        if (!params?.filePath) return { ok: false, error: 'Missing filePath' }
        const windowId = `det-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
        const title = params.title || params.filePath.split(/[\\/]/).pop() || 'Editor'
        const normalizedTabs = Array.isArray(params.tabs) && params.tabs.length > 0
            ? params.tabs.map((t) => ({
                filePath: t.filePath,
                title: t.title || t.filePath.split(/[\\/]/).pop() || 'Editor',
                content: typeof t.content === 'string' ? t.content : '',
                language: t.language || 'plaintext',
                isReadOnly: Boolean(t.isReadOnly),
            }))
            : undefined
        detachedPayloads.set(windowId, {
            windowId,
            filePath: params.filePath,
            title,
            content: typeof params.content === 'string' ? params.content : '',
            language: params.language || 'plaintext',
            themeMode: params.themeMode === 'dark' ? 'dark' : 'light',
            isReadOnly: Boolean(params.isReadOnly),
            rootPath: params.rootPath ?? null,
            tabs: normalizedTabs,
        })

        const preloadPath = join(__dirname, '../preload/index.js')
        const child = new BrowserWindow({
            width: 1020,
            height: 740,
            minWidth: 480,
            minHeight: 360,
            frame: false,
            backgroundColor: params.themeMode === 'dark' ? '#11101a' : '#fafbfe',
            title: `${title} — Shilpi Code`,
            webPreferences: {
                preload: preloadPath,
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: false,
            },
        })

        child.on('closed', () => {
            detachedPayloads.delete(windowId)
        })

        const hash = `#detached=${encodeURIComponent(windowId)}`
        if (process.env.ELECTRON_RENDERER_URL) {
            void child.loadURL(`${process.env.ELECTRON_RENDERER_URL}/${hash}`)
        } else {
            void child.loadFile(join(__dirname, '../renderer/index.html'), { hash })
        }

        return { ok: true, windowId }
    })

    ipcMain.removeHandler('window:getDetachedPayload')
    ipcMain.handle('window:getDetachedPayload', (_, windowId: string) => {
        return detachedPayloads.get(String(windowId || '')) || null
    })

    ipcMain.removeHandler('window:notifyDetachedSaved')
    ipcMain.handle('window:notifyDetachedSaved', (_, params: { filePath: string; content: string }) => {
        if (!params?.filePath) return { ok: false }
        for (const win of BrowserWindow.getAllWindows()) {
            safeSendToWindow(win, 'window:detachedSaved', {
                filePath: params.filePath,
                content: params.content,
            })
        }
        return { ok: true }
    })

    // Phase N: OS Desktop Notifications, Deep Links, Performance Budget & Staged Auto-Updates
    ipcMain.removeHandler('system:notify')
    ipcMain.handle(
        'system:notify',
        (_, params: { title?: string; body?: string; focusOnClick?: boolean }) => {
            const title = String(params?.title || 'Shilpi IDE').slice(0, 120)
            const body = String(params?.body || '').slice(0, 320)
            try {
                if (Notification.isSupported()) {
                    const n = new Notification({ title, body, silent: false })
                    if (params?.focusOnClick !== false) {
                        n.on('click', () => {
                            if (mainWindow && !mainWindow.isDestroyed()) {
                                if (mainWindow.isMinimized()) mainWindow.restore()
                                mainWindow.show()
                                mainWindow.focus()
                            }
                        })
                    }
                    n.show()
                    return { shown: true }
                }
            } catch {
                // ignore headless notification errors
            }
            return { shown: false }
        }
    )

    ipcMain.removeHandler('system:getPerfMetrics')
    ipcMain.handle('system:getPerfMetrics', () => {
        const startupMs = options?.getStartupMs
            ? options.getStartupMs()
            : Math.max(1, Date.now() - MODULE_START_MS)
        return evaluatePerfBudget({ startupMs })
    })

    ipcMain.removeHandler('system:getUpdateStatus')
    ipcMain.handle('system:getUpdateStatus', () => {
        return getUpdateManager().getStatus()
    })

    ipcMain.removeHandler('system:setUpdateChannel')
    ipcMain.handle('system:setUpdateChannel', (_, channel: UpdateChannel) => {
        if (channel !== 'stable' && channel !== 'beta' && channel !== 'nightly') {
            return { ok: false, channel: getUpdateManager().getStatus().channel }
        }
        return getUpdateManager().setChannel(channel)
    })

    ipcMain.removeHandler('system:checkForUpdates')
    ipcMain.handle(
        'system:checkForUpdates',
        async (_, params?: { feedUrl?: string; entries?: UpdateManifestEntry[] }) => {
            return getUpdateManager().checkForUpdates(params)
        }
    )

    ipcMain.removeHandler('system:consumePendingDeepLink')
    ipcMain.handle('system:consumePendingDeepLink', () => {
        return options?.consumeDeepLink ? options.consumeDeepLink() : null
    })

    ipcMain.removeHandler('system:getRuntimePorts')
    ipcMain.handle('system:getRuntimePorts', () => {
        return getRuntimePortsSnapshot()
    })

    const workbenchStatePath = (): string => join(app.getPath('userData'), 'shilpi-workbench-state.json')
    type WorkbenchStateSnapshot = {
        projectPages?: unknown[]
        activeProjectPageId?: string
        chatsByKey?: Record<string, unknown>
        updatedAt?: number
    }
    let workbenchStateCache: WorkbenchStateSnapshot | null = null
    let workbenchSaveQueue: Promise<void> = Promise.resolve()

    const readWorkbenchStateAsync = async (): Promise<WorkbenchStateSnapshot> => {
        if (workbenchStateCache) return workbenchStateCache
        try {
            const p = workbenchStatePath()
            if (!existsSync(p)) {
                workbenchStateCache = {}
                return workbenchStateCache
            }
            const rawText = await fsPromises.readFile(p, 'utf8')
            const raw = JSON.parse(rawText)
            const resolved: WorkbenchStateSnapshot = raw && typeof raw === 'object' ? raw : {}
            workbenchStateCache = resolved
            return resolved
        } catch {
            const empty: WorkbenchStateSnapshot = {}
            workbenchStateCache = empty
            return empty
        }
    }

    const readWorkbenchState = (): WorkbenchStateSnapshot => {
        if (workbenchStateCache) return workbenchStateCache
        try {
            const p = workbenchStatePath()
            if (!existsSync(p)) {
                workbenchStateCache = {}
                return workbenchStateCache
            }
            const raw = JSON.parse(readFileSync(p, 'utf8'))
            const resolved: WorkbenchStateSnapshot = raw && typeof raw === 'object' ? raw : {}
            workbenchStateCache = resolved
            return resolved
        } catch {
            const empty: WorkbenchStateSnapshot = {}
            workbenchStateCache = empty
            return empty
        }
    }

    // Pre-warm cache off the sync IPC path right after handlers register
    void readWorkbenchStateAsync().catch(() => undefined)

    ipcMain.removeHandler('system:loadWorkbenchState')
    ipcMain.handle('system:loadWorkbenchState', async () => {
        return await readWorkbenchStateAsync()
    })

    ipcMain.removeHandler('system:saveWorkbenchState')
    ipcMain.handle(
        'system:saveWorkbenchState',
        async (
            _,
            patch: {
                projectPages?: unknown[]
                activeProjectPageId?: string
                chatsByKey?: Record<string, unknown>
            }
        ) => {
            try {
                const p = workbenchStatePath()
                const existing = readWorkbenchState()
                const mergedChats: Record<string, unknown> = {
                    ...(existing.chatsByKey && typeof existing.chatsByKey === 'object' ? existing.chatsByKey : {}),
                    ...(patch?.chatsByKey && typeof patch.chatsByKey === 'object' ? patch.chatsByKey : {}),
                }
                const next: WorkbenchStateSnapshot = {
                    projectPages:
                        Array.isArray(patch?.projectPages) && patch.projectPages.length > 0
                            ? patch.projectPages
                            : existing.projectPages,
                    activeProjectPageId:
                        typeof patch?.activeProjectPageId === 'string' && patch.activeProjectPageId
                            ? patch.activeProjectPageId
                            : existing.activeProjectPageId,
                    chatsByKey: mergedChats,
                    updatedAt: Date.now(),
                }
                workbenchStateCache = next
                const serialized = JSON.stringify(next)
                workbenchSaveQueue = workbenchSaveQueue
                    .catch(() => undefined)
                    .then(async () => {
                        await fsPromises.mkdir(app.getPath('userData'), { recursive: true })
                        const tmp = `${p}.tmp`
                        await fsPromises.writeFile(tmp, serialized, 'utf8')
                        await fsPromises.rename(tmp, p)
                    })
                await workbenchSaveQueue
                return { ok: true }
            } catch (err: any) {
                return { ok: false, error: err?.message || String(err) }
            }
        }
    )
}
