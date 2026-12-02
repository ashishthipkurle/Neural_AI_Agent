import { IpcMain, dialog, shell, BrowserWindow, Notification, app } from 'electron'
import { exec } from 'child_process'
import { promisify } from 'util'
import {
    AutoUpdateManager,
    evaluatePerfBudget,
    type DeepLinkAction,
    type UpdateChannel,
    type UpdateManifestEntry,
} from '../services/deepLinkAndUpdates'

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
}
