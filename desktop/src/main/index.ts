import { app, shell, BrowserWindow, ipcMain, Menu, dialog, globalShortcut, session, screen } from 'electron'
import { join } from 'path'

// Allow Web Audio and autoplay without user gesture requirements
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
// Prevent Windows Chromium window occlusion & background throttling freezes on minimize/restore
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,IntensiveWakeUpThrottling')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-background-timer-throttling')
// import { electronApp, optimizer, is } from '@electron-toolkit/utils'

import { PtyManager } from './pty/ptyManager'
import { TerminalWebSocketServer } from './terminal/terminalServer'
import { registerTerminalHandlers } from './ipc/terminal.ipc'
import { registerFileSystemHandlers } from './ipc/filesystem.ipc'
import { registerGitHandlers } from './ipc/git.ipc'
import { registerTasksHandlers } from './ipc/tasks.ipc'
import { registerAgentHandlers } from './ipc/agent.ipc'
import { registerSystemHandlers } from './ipc/system.ipc'
import { registerExtensionsHandlers } from './ipc/extensions.ipc'
import { registerWorkspaceIpc } from './ipc/workspace.ipc'
import { registerLspHandlers, stopAllLspServers } from './ipc/lsp.ipc'
import { registerDebugHandlers, stopDebugSession } from './ipc/debug.ipc'
import { registerTestingHandlers, stopAllTestRuns } from './ipc/testing.ipc'
import { registerOpencodeHandlers, stopOpencodeServer } from './ipc/opencode.ipc'
import { registerProtocolsAndContextHandlers, stopAllProtocols } from './ipc/protocolsAndContext.ipc'
import { registerArtifactHandlers } from './ipc/artifacts.ipc'
import { registerSecurityHandlers } from './ipc/security.ipc'
import { registerBrowserHandlers, stopBrowserServices } from './ipc/browser.ipc'
import { registerAutomationAndPluginHandlers, stopAutomationServices } from './ipc/automationAndPlugins.ipc'
import { registerRemoteHandlers, stopRemoteServices } from './ipc/remote.ipc'
import { registerMigrationHandlers } from './ipc/migration.ipc'
import { parseShilpiDeepLink, type DeepLinkAction } from './services/deepLinkAndUpdates'

const PROCESS_START_MS = Date.now()
console.log('DEBUG: Main process starting...')

// Prevent webview ERR_ABORTED from crashing the entire app
process.on('unhandledRejection', (reason: any) => {
    // ERR_ABORTED (-3) happens when webview pages redirect or block embedding - not fatal
    if (reason?.message?.includes('ERR_ABORTED') || reason?.message?.includes('GUEST_VIEW_MANAGER_CALL')) {
        console.warn('Webview load error (non-fatal):', reason?.message?.substring(0, 100));
        return;
    }
    console.error('Unhandled rejection:', reason);
});

process.on('uncaughtException', (error: Error) => {
    if (error.message?.includes('ERR_ABORTED') || error.message?.includes('GUEST_VIEW_MANAGER_CALL')) {
        console.warn('Webview exception (non-fatal):', error.message.substring(0, 100));
        return;
    }
    console.error('Uncaught exception:', error);
});


let mainWindow: BrowserWindow | null = null
let overlayWindow: BrowserWindow | null = null
let overlayHideTimer: NodeJS.Timeout | null = null
let overlayKeepTopTimer: NodeJS.Timeout | null = null
let wsReconnectTimer: NodeJS.Timeout | null = null
let windowReadyMs = 0
let pendingDeepLink: DeepLinkAction | null = null
let isQuitting = false
let multitaskOverlayActive = false
let overlayInteractiveHover = false
let overlayMotionReduced = false
const ptyManager = new PtyManager()
const terminalServer = new TerminalWebSocketServer(8765)

function sendOverlayLayoutVars(): void {
    if (!overlayWindow || overlayWindow.isDestroyed()) return
    const display = screen.getPrimaryDisplay()
    const b = display.bounds
    const w = display.workArea
    const bottomTaskbar = Math.max(0, (b.y + b.height) - (w.y + w.height))
    const vars = {
        '--ov-cx': `${w.x - b.x + w.width / 2}px`,
        '--ov-bottom': `${Math.max(bottomTaskbar + 24, 64)}px`,
        '--ov-top': `${w.y - b.y + 24}px`,
    }
    overlayWindow.webContents.send('agent:sync', { type: 'overlay_layout', vars })
}

function ensureOverlayOnTop(updateBounds = false): void {
    if (!overlayWindow || overlayWindow.isDestroyed()) return
    if (updateBounds) {
        const bounds = screen.getPrimaryDisplay().bounds
        overlayWindow.setBounds(bounds)
        sendOverlayLayoutVars()
    }
    overlayWindow.setAlwaysOnTop(true, 'screen-saver')
    if (!overlayInteractiveHover) {
        overlayWindow.setIgnoreMouseEvents(true, { forward: true })
    }
    if (!overlayWindow.isVisible()) {
        overlayWindow.showInactive()
    }
    overlayWindow.moveTop()
}

function createOverlayWindow(): void {
    const primaryBounds = screen.getPrimaryDisplay().bounds;
    overlayWindow = new BrowserWindow({
        x: primaryBounds.x,
        y: primaryBounds.y,
        width: primaryBounds.width,
        height: primaryBounds.height,
        transparent: true,
        frame: false,
        thickFrame: false,
        alwaysOnTop: false,
        skipTaskbar: true,
        resizable: false,
        movable: false,
        focusable: false,
        hasShadow: false,
        backgroundColor: '#00000000',
        show: false, // Start hidden
        webPreferences: {
            preload: join(__dirname, '../preload/index.js'),
            sandbox: false,
            contextIsolation: true,
            nodeIntegration: false,
            backgroundThrottling: false,
            zoomFactor: 1.0,
        }
    });
    overlayWindow.setBounds(primaryBounds);

    overlayWindow.setIgnoreMouseEvents(true, { forward: true });
    overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    overlayWindow.webContents.on('did-finish-load', () => {
        if (overlayWindow && !overlayWindow.isDestroyed()) {
            overlayWindow.webContents.setZoomFactor(1);
            overlayWindow.webContents.send('agent:sync', {
                type: 'overlay_motion',
                reduced: overlayMotionReduced,
            });
        }
    });

    if (process.env['ELECTRON_RENDERER_URL']) {
        overlayWindow.loadURL(`${process.env['ELECTRON_RENDERER_URL']}#/overlay`);
    } else {
        overlayWindow.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'overlay' });
    }
}

function createWindow(): void {
    // Create the browser window.
    mainWindow = new BrowserWindow({
        width: 1600,
        height: 1000,
        minWidth: 1200,
        minHeight: 800,
        show: false,
        frame: false,
        titleBarStyle: 'hidden',
        backgroundColor: '#f5f6fb',
        autoHideMenuBar: true,
        webPreferences: {
            preload: join(__dirname, '../preload/index.js'),
            sandbox: false,
            contextIsolation: true,
            nodeIntegration: false,
            backgroundThrottling: false,
            webviewTag: true // Added to allow embedding external trading sites
        }
    })

    mainWindow.once('ready-to-show', () => {
        if (!windowReadyMs) {
            windowReadyMs = Math.max(1, Date.now() - PROCESS_START_MS)
        }
        mainWindow?.show()
    })

    const refreshCompositorOnResume = (): void => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            try {
                mainWindow.webContents.invalidate()
            } catch {}
        }
    }

    const broadcastWindowState = (): void => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('window:state', {
                isMaximized: mainWindow.isMaximized(),
                isFullScreen: mainWindow.isFullScreen()
            })
        }
    }
    mainWindow.on('maximize', broadcastWindowState)
    mainWindow.on('unmaximize', broadcastWindowState)
    mainWindow.on('enter-full-screen', broadcastWindowState)
    mainWindow.on('leave-full-screen', broadcastWindowState)
    mainWindow.on('restore', refreshCompositorOnResume)
    mainWindow.on('focus', refreshCompositorOnResume)
    mainWindow.on('show', refreshCompositorOnResume)
    mainWindow.on('blur', () => {
        if (multitaskOverlayActive) {
            ensureOverlayOnTop()
        }
    })

    mainWindow.webContents.setWindowOpenHandler((details) => {
        shell.openExternal(details.url)
        return { action: 'deny' }
    })

    // Provide right-click Copy / Paste / Select All context menu cleanly in chat & inputs
    mainWindow.webContents.on('context-menu', (_event, params) => {
        const template: Electron.MenuItemConstructorOptions[] = []
        if (params.selectionText && params.selectionText.trim().length > 0) {
            template.push({ label: 'Copy', role: 'copy' })
        }
        if (params.isEditable) {
            template.push(
                { label: 'Cut', role: 'cut', enabled: params.editFlags.canCut },
                { label: 'Paste', role: 'paste', enabled: params.editFlags.canPaste },
            )
        }
        template.push({ label: 'Select All', role: 'selectAll' })
        if (template.length > 0) {
            Menu.buildFromTemplate(template).popup({ window: mainWindow ?? undefined })
        }
    })

    // Basic env check for dev
    if (process.env['ELECTRON_RENDERER_URL']) {
        mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
        mainWindow.webContents.openDevTools()
    } else {
        mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
    }
    // Handle webview errors gracefully
    mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
        console.warn(`Main window load error: ${errorCode} ${errorDescription} ${validatedURL}`);
    });

    // Handle errors from embedded webviews (guest webContents)
    app.on('web-contents-created', (_event, contents) => {
        if (contents.getType() === 'webview') {
            contents.on('did-fail-load', (_evt, errorCode, errorDescription, validatedURL) => {
                console.warn(`Webview load error (${errorCode}): ${errorDescription} - ${validatedURL}`);
            });
            contents.on('crashed', () => {
                console.warn('Webview process crashed, but app continues.');
            });
        }
    });
}

function createMenuTemplate(): Electron.MenuItemConstructorOptions[] {
    return [
        {
            label: 'File',
            submenu: [
                { label: 'New File', accelerator: 'CmdOrCtrl+N', click: () => mainWindow?.webContents.send('menu:newFile') },
                {
                    label: 'Open Folder...', accelerator: 'CmdOrCtrl+O', click: async () => {
                        console.log('DEBUG: Menu > Open Folder clicked');
                        const win = BrowserWindow.getFocusedWindow() || mainWindow;
                        if (!win) {
                            console.error('ERROR: No window found for Open Folder dialog');
                            return;
                        }

                        try {
                            const result = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
                            if (!result.canceled && result.filePaths.length > 0) {
                                console.log('DEBUG: Sending menu:openFolder', result.filePaths[0]);
                                win.webContents.send('menu:openFolder', result.filePaths[0]);
                            }
                        } catch (err) {
                            console.error('ERROR in Open Folder:', err);
                        }
                    }
                },
                { type: 'separator' },
                { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => mainWindow?.webContents.send('menu:save') },
                { type: 'separator' },
                { label: 'Exit', accelerator: 'Alt+F4', click: () => app.quit() }
            ]
        },
        {
            label: 'View',
            submenu: [
                { label: 'Toggle Code Editor', accelerator: 'CmdOrCtrl+Shift+E', click: () => mainWindow?.webContents.send('menu:toggleCodeEditor') },
                { label: 'Toggle Terminal', accelerator: 'CmdOrCtrl+`', click: () => mainWindow?.webContents.send('menu:toggleTerminal') },
                { label: 'Reload', accelerator: 'CmdOrCtrl+R', role: 'reload' },
                { label: 'DevTools', accelerator: 'F12', role: 'toggleDevTools' }
            ]
        }
    ]
}

let isInitialized = false

function handleDeepLinkUrl(rawUrl: string): void {
    const parsed = parseShilpiDeepLink(rawUrl)
    if (!parsed.valid) return
    pendingDeepLink = parsed
    if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.show()
        mainWindow.focus()
        mainWindow.webContents.send('system:deepLink', parsed)
    }
}

try {
    if (process.defaultApp && process.argv.length >= 2) {
        app.setAsDefaultProtocolClient('shilpi', process.execPath, [process.argv[1]])
    } else {
        app.setAsDefaultProtocolClient('shilpi')
    }
} catch {
    // non-fatal protocol registration failure in restricted environments
}

const initialDeepLinkArg = process.argv.find((a) => typeof a === 'string' && a.toLowerCase().startsWith('shilpi://'))
if (initialDeepLinkArg) {
    pendingDeepLink = parseShilpiDeepLink(initialDeepLinkArg)
}

app.on('open-url', (event, url) => {
    event.preventDefault()
    handleDeepLinkUrl(url)
})

app.whenReady().then(() => {
    if (isInitialized) return
    isInitialized = true

    // electronApp.setAppUserModelId('com.neural-ai-agent') // removed

    app.on('browser-window-created', (_, window) => {
        // optimizer.watchWindowShortcuts(window) // removed
    })

    // const menu = Menu.buildFromTemplate(createMenuTemplate())
    Menu.setApplicationMenu(null)

    // Start WebSocket terminal server
    terminalServer.start()

    // Allow media / microphone permissions for speech and audio analysis
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
        callback(permission === 'media')
    })
    session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
        return permission === 'media'
    })

    createWindow()
    createOverlayWindow()

    ipcMain.removeAllListeners('overlay:setIgnoreMouse')
    ipcMain.on('overlay:setIgnoreMouse', (_evt, ignore: boolean) => {
        overlayInteractiveHover = !ignore
        if (overlayWindow && !overlayWindow.isDestroyed()) {
            if (ignore) {
                overlayWindow.setIgnoreMouseEvents(true, { forward: true })
            } else {
                overlayWindow.setIgnoreMouseEvents(false)
            }
        }
    })

    ipcMain.removeAllListeners('overlay:setMotion')
    ipcMain.on('overlay:setMotion', (_evt, motion: string | boolean) => {
        overlayMotionReduced = motion === 'reduced' || motion === true
        if (overlayWindow && !overlayWindow.isDestroyed()) {
            overlayWindow.webContents.send('agent:sync', {
                type: 'overlay_motion',
                reduced: overlayMotionReduced,
            })
        }
    })

    globalShortcut.register('Alt+Space', () => {
        if (overlayWindow) {
            if (overlayWindow.isVisible()) {
                overlayWindow.hide()
            } else {
                // optional: send event to wake agent
                overlayWindow.show()
                overlayWindow.focus()
            }
        }
    })

    // NEW: Python Sync WebSocket Bridge
    function connectToPythonSync() {
        const WebSocket = require('ws');
        // Force 127.0.0.1 to avoid IPv6 localhost issues (::1)
        const ws = new WebSocket('ws://127.0.0.1:8000/api/ws');

        ws.on('open', () => {
            console.log('✅ Connected to Python Sync WebSocket');
        });

        ws.on('message', (data: Buffer) => {
            try {
                const event = JSON.parse(data.toString());

                // Show/hide screen-wide Apple Intelligence border + floating task HUD on multitasking events
                if (event.type === 'multitask_start' || event.type === 'multitask_update') {
                    multitaskOverlayActive = true;
                    if (overlayHideTimer) {
                        clearTimeout(overlayHideTimer);
                        overlayHideTimer = null;
                    }
                    ensureOverlayOnTop(true);
                    if (!overlayKeepTopTimer) {
                        overlayKeepTopTimer = setInterval(() => {
                            if (multitaskOverlayActive) {
                                ensureOverlayOnTop(false);
                            }
                        }, 350);
                    }
                } else if (event.type === 'multitask_end') {
                    if (overlayHideTimer) clearTimeout(overlayHideTimer);
                    overlayHideTimer = setTimeout(() => {
                        multitaskOverlayActive = false;
                        overlayInteractiveHover = false;
                        if (overlayKeepTopTimer) {
                            clearInterval(overlayKeepTopTimer);
                            overlayKeepTopTimer = null;
                        }
                            if (overlayWindow && !overlayWindow.isDestroyed()) {
                                overlayWindow.setAlwaysOnTop(false);
                                overlayWindow.setIgnoreMouseEvents(true, { forward: true });
                                overlayWindow.hide();
                            }
                            overlayHideTimer = null;
                        }, 3500);
                }

                for (const win of BrowserWindow.getAllWindows()) {
                    if (!win.isDestroyed()) {
                        win.webContents.send('agent:sync', event);
                    }
                }
            } catch (e) {
                console.error('Failed to parse sync event:', e);
            }
        });

        ws.on('close', () => {
            ws.removeAllListeners();
            if (isQuitting) return;
            if (wsReconnectTimer) clearTimeout(wsReconnectTimer);
            wsReconnectTimer = setTimeout(connectToPythonSync, 5000);
        });

        ws.on('error', (err: Error) => {
            console.error('Python Sync WebSocket error:', err.message);
        });
    }

    // Attempt connection
    connectToPythonSync();

    // PTY handlers for VS Code / Antigravity-style terminal are registered cleanly below
    registerTerminalHandlers(ipcMain, ptyManager, mainWindow)
    registerFileSystemHandlers(ipcMain)
    registerGitHandlers(ipcMain)
    registerTasksHandlers(ipcMain)
    registerAgentHandlers(ipcMain, mainWindow)
    registerSystemHandlers(ipcMain, mainWindow, {
        getStartupMs: () => windowReadyMs || Math.max(1, Date.now() - PROCESS_START_MS),
        consumeDeepLink: () => {
            const current = pendingDeepLink
            pendingDeepLink = null
            return current
        },
    })
    registerExtensionsHandlers(ipcMain)
    registerWorkspaceIpc(ipcMain)
    registerLspHandlers(ipcMain, mainWindow)
    registerDebugHandlers(ipcMain, mainWindow)
    registerTestingHandlers(ipcMain, mainWindow)
    registerOpencodeHandlers(ipcMain, mainWindow)
    registerProtocolsAndContextHandlers(ipcMain, mainWindow)
    registerArtifactHandlers(ipcMain)
    registerSecurityHandlers(ipcMain)
    registerBrowserHandlers(ipcMain, mainWindow)
    registerAutomationAndPluginHandlers(ipcMain, mainWindow)
    registerRemoteHandlers(ipcMain, mainWindow)
    registerMigrationHandlers(ipcMain)

    app.on('activate', function () {
        if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })

    app.on('before-quit', () => {
        isQuitting = true
        if (wsReconnectTimer) clearTimeout(wsReconnectTimer)
        if (overlayKeepTopTimer) clearInterval(overlayKeepTopTimer)
        if (overlayHideTimer) clearTimeout(overlayHideTimer)
        globalShortcut.unregisterAll()
        ptyManager.disposeAll()
        terminalServer.stop()
        stopOpencodeServer()
        stopAllLspServers()
        stopDebugSession()
        stopAllTestRuns()
        stopAllProtocols()
        void stopBrowserServices()
        stopAutomationServices()
        void stopRemoteServices()
    })
})

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit()
    }
})
