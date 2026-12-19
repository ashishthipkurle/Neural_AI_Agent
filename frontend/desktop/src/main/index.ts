import { app, shell, BrowserWindow, ipcMain, Menu, dialog, globalShortcut, session, screen, protocol } from 'electron'
import { extname, join, resolve } from 'path'
import { existsSync, readFileSync, statSync } from 'fs'
import { safeSendToWindow } from './utils/safeIpcSend'

if (process.env.SHILPI_SMOKE_USER_DATA) {
    app.setPath('userData', process.env.SHILPI_SMOKE_USER_DATA)
} else if (process.env.SUTRA_USER_DATA_DIR) {
    app.setPath('userData', process.env.SUTRA_USER_DATA_DIR)
} else if (app.isPackaged) {
    // Isolate packaged Sutra userData from the neural-ai-agent dev profile
    app.setPath('userData', join(app.getPath('appData'), 'Sutra'))
}

ipcMain.on('system:isPackagedSync', (event) => {
    event.returnValue = app.isPackaged
})

// Allow Web Audio and autoplay without user gesture requirements
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
// Prevent Windows native window occlusion freeze on minimize/restore without blocking normal background timer throttling
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
// import { electronApp, optimizer, is } from '@electron-toolkit/utils'

import { PtyManager } from './pty/ptyManager'
import { TerminalWebSocketServer } from './terminal/terminalServer'
import { registerTerminalHandlers } from './ipc/terminal.ipc'
import { registerFileSystemHandlers } from './ipc/filesystem.ipc'
import { registerGitHandlers } from './ipc/git.ipc'
import { registerTasksHandlers } from './ipc/tasks.ipc'
import { registerAgentHandlers } from './ipc/agent.ipc'
import { registerSystemHandlers } from './ipc/system.ipc'
import { registerExtensionsHandlers, stopExtensionHost } from './ipc/extensions.ipc'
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
import {
    discoverAndSetBackendPort,
    ensureManagedPythonBackend,
    getBackendWsUrl,
    getRuntimePortsSnapshot,
    stopManagedPythonBackend,
} from './services/daemonLifecycle'

const PROCESS_START_MS = Date.now()
console.log('DEBUG: Main process starting...')

const SMOKE_MAIN_EXIT = process.env.SHILPI_SMOKE_MAIN_EXIT === '1'

// Prevent webview ERR_ABORTED from crashing the entire app
process.on('unhandledRejection', (reason: any) => {
    // ERR_ABORTED (-3) happens when webview pages redirect or block embedding - not fatal
    if (reason?.message?.includes('ERR_ABORTED') || reason?.message?.includes('GUEST_VIEW_MANAGER_CALL')) {
        console.warn('Webview load error (non-fatal):', reason?.message?.substring(0, 100));
        return;
    }
    console.error('Unhandled rejection:', reason);
    if (SMOKE_MAIN_EXIT) process.exit(1);
});

process.on('uncaughtException', (error: Error) => {
    if (error.message?.includes('ERR_ABORTED') || error.message?.includes('GUEST_VIEW_MANAGER_CALL')) {
        console.warn('Webview exception (non-fatal):', error.message.substring(0, 100));
        return;
    }
    console.error('Uncaught exception:', error);
    if (SMOKE_MAIN_EXIT) process.exit(1);
});


let mainWindow: BrowserWindow | null = null
let overlayWindow: BrowserWindow | null = null
let overlayCardWindow: BrowserWindow | null = null
let overlayHideTimer: NodeJS.Timeout | null = null
let overlayKeepTopTimer: NodeJS.Timeout | null = null
let wsReconnectTimer: NodeJS.Timeout | null = null
let windowReadyMs = 0
let pendingDeepLink: DeepLinkAction | null = null
let isQuitting = false
let multitaskOverlayActive = false
let voiceOverlayActive = false
let computerOverlayActive = false
let cameraOverlayActive = false
let recorderOverlayActive = false
let manualCardOverlayActive = false
let computerOverlayClickThrough = true

function anyOverlayActive(): boolean {
    return (
        multitaskOverlayActive ||
        voiceOverlayActive ||
        computerOverlayActive ||
        cameraOverlayActive ||
        recorderOverlayActive ||
        manualCardOverlayActive
    )
}
let overlayMotionReduced = false
let overlayCancelSuppressUntil = 0
let currentVoiceTaskId = ''
let suppressedVoiceTaskId = ''
let overlayCardEdge: 'top' | 'bottom' = 'bottom'
let overlayCardContentW = 680
let overlayCardContentH = 104

function positionOverlayCardWindow(): void {
    if (!overlayCardWindow || overlayCardWindow.isDestroyed()) return
    try {
        const w = screen.getPrimaryDisplay().workArea
        const winW = Math.min(Math.max(400, Math.ceil(overlayCardContentW + 44)), Math.max(400, w.width - 24))
        const winH = Math.min(Math.max(120, Math.ceil(overlayCardContentH + 44)), Math.max(140, Math.floor(w.height * 0.72)))
        const x = Math.round(w.x + (w.width - winW) / 2)
        const y = overlayCardEdge === 'top' ? Math.round(w.y + 12) : Math.round(w.y + w.height - winH - 12)
        const cur = overlayCardWindow.getBounds()
        if (Math.abs(cur.x - x) > 1 || Math.abs(cur.y - y) > 1 || Math.abs(cur.width - winW) > 1 || Math.abs(cur.height - winH) > 1) {
            overlayCardWindow.setBounds({ x, y, width: winW, height: winH })
        }
    } catch {}
}

function startOverlayTimers(): void {
    if (!overlayKeepTopTimer) {
        overlayKeepTopTimer = setInterval(() => {
            if (anyOverlayActive()) {
                if (overlayWindow && !overlayWindow.isDestroyed() && !overlayWindow.isVisible()) {
                    ensureOverlayOnTop(false)
                }
                if (overlayCardWindow && !overlayCardWindow.isDestroyed() && !overlayCardWindow.isVisible()) {
                    ensureOverlayOnTop(false)
                }
            }
        }, 450)
    }
}

function postBackendVoiceEndpoint(path: string, payload: Record<string, unknown> = {}): void {
    try {
        const { request } = require('http')
        const body = JSON.stringify(payload)
        const req = request(
            {
                hostname: '127.0.0.1',
                port: getRuntimePortsSnapshot().backendHttpPort,
                path,
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(body),
                },
            },
            (res: any) => res.resume()
        )
        req.on('error', () => {})
        req.write(body)
        req.end()
    } catch {}
}

function dismissOverlayImmediately(): void {
    multitaskOverlayActive = false
    voiceOverlayActive = false
    computerOverlayActive = false
    cameraOverlayActive = false
    recorderOverlayActive = false
    manualCardOverlayActive = false
    computerOverlayClickThrough = true
    suppressedVoiceTaskId = currentVoiceTaskId
    overlayCancelSuppressUntil = Date.now() + 1800
    if (overlayHideTimer) {
        clearTimeout(overlayHideTimer)
        overlayHideTimer = null
    }
    if (overlayKeepTopTimer) {
        clearInterval(overlayKeepTopTimer)
        overlayKeepTopTimer = null
    }
    if (overlayCardWindow && !overlayCardWindow.isDestroyed()) {
        overlayCardWindow.setAlwaysOnTop(false)
        overlayCardWindow.hide()
    }
    if (overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.setAlwaysOnTop(false)
        overlayWindow.setIgnoreMouseEvents(true)
        overlayWindow.hide()
    }
}

function scheduleOverlayHideIfIdle(delayMs: number): void {
    if (anyOverlayActive()) return
    if (overlayHideTimer) clearTimeout(overlayHideTimer)
    overlayHideTimer = setTimeout(() => {
        if (anyOverlayActive()) {
            overlayHideTimer = null
            return
        }
        if (overlayKeepTopTimer) {
            clearInterval(overlayKeepTopTimer)
            overlayKeepTopTimer = null
        }
        if (overlayCardWindow && !overlayCardWindow.isDestroyed()) {
            overlayCardWindow.setAlwaysOnTop(false)
            overlayCardWindow.hide()
        }
        if (overlayWindow && !overlayWindow.isDestroyed()) {
            overlayWindow.setAlwaysOnTop(false)
            overlayWindow.setIgnoreMouseEvents(true)
            overlayWindow.hide()
        }
        overlayHideTimer = null
    }, delayMs)
}
const ptyManager = new PtyManager()
const terminalServer = new TerminalWebSocketServer(8765)

function getVirtualOverlayBounds(): Electron.Rectangle {
    const displays = screen.getAllDisplays()
    if (!displays || displays.length === 0) {
        return screen.getPrimaryDisplay().bounds
    }
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const d of displays) {
        const b = d.bounds
        minX = Math.min(minX, b.x)
        minY = Math.min(minY, b.y)
        maxX = Math.max(maxX, b.x + b.width)
        maxY = Math.max(maxY, b.y + b.height)
    }
    return {
        x: Number.isFinite(minX) ? minX : 0,
        y: Number.isFinite(minY) ? minY : 0,
        width: Math.max(1, Number.isFinite(maxX - minX) ? maxX - minX : 1920),
        height: Math.max(1, Number.isFinite(maxY - minY) ? maxY - minY : 1080),
    }
}

function physicalPointToOverlayLocal(
    physX: number,
    physY: number,
    vb: Electron.Rectangle
): { x: number; y: number; scale: number } {
    const primary = screen.getPrimaryDisplay()
    let scale = primary.scaleFactor || 1
    let dipX = physX / scale
    let dipY = physY / scale
    if (process.platform === 'win32' && typeof screen.screenToDipPoint === 'function') {
        try {
            const dip = screen.screenToDipPoint({ x: Math.round(physX), y: Math.round(physY) })
            dipX = dip.x
            dipY = dip.y
            const owner = screen.getDisplayNearestPoint(dip)
            if (owner && owner.scaleFactor) {
                scale = owner.scaleFactor
            }
        } catch {
            // Fallback to primary scale conversion above
        }
    }
    return {
        x: Math.round((dipX - vb.x) * 10) / 10,
        y: Math.round((dipY - vb.y) * 10) / 10,
        scale,
    }
}

function transformComputerOverlayEvent(event: Record<string, any>): Record<string, any> {
    const vb = getVirtualOverlayBounds()
    const mapped: Record<string, any> = {
        ...event,
        coord_space: 'dip_local',
        overlay_bounds: vb,
    }
    if (event.cursor && typeof event.cursor === 'object') {
        const cur = { ...event.cursor }
        let curScale = 1
        if (typeof cur.x === 'number' && typeof cur.y === 'number') {
            const pt = physicalPointToOverlayLocal(cur.x, cur.y, vb)
            cur.x = pt.x
            cur.y = pt.y
            curScale = pt.scale
        }
        if (typeof cur.target_x === 'number' && typeof cur.target_y === 'number') {
            const tpt = physicalPointToOverlayLocal(cur.target_x, cur.target_y, vb)
            cur.target_x = tpt.x
            cur.target_y = tpt.y
        }
        cur._scale = curScale
        mapped.cursor = cur
    }
    if (Array.isArray(event.annotations)) {
        mapped.annotations = event.annotations.map((ann: Record<string, any>) => {
            const next = { ...ann }
            let annScale = screen.getPrimaryDisplay().scaleFactor || 1
            if (typeof next.x1 === 'number' && typeof next.y1 === 'number') {
                const p1 = physicalPointToOverlayLocal(next.x1, next.y1, vb)
                next.x1 = p1.x
                next.y1 = p1.y
                annScale = p1.scale
            }
            if (typeof next.x2 === 'number' && typeof next.y2 === 'number') {
                const p2 = physicalPointToOverlayLocal(next.x2, next.y2, vb)
                next.x2 = p2.x
                next.y2 = p2.y
            }
            if (Array.isArray(next.points)) {
                next.points = next.points.map((pt: any) => {
                    if (Array.isArray(pt) && pt.length >= 2) {
                        const mappedPt = physicalPointToOverlayLocal(Number(pt[0]), Number(pt[1]), vb)
                        return [mappedPt.x, mappedPt.y]
                    }
                    return pt
                })
            }
            if (typeof next.radius === 'number') {
                next.radius = Math.round((next.radius / annScale) * 10) / 10
            }
            return next
        })
    }
    return mapped
}

function sendOverlayLayoutVars(): void {
    if (!overlayWindow || overlayWindow.isDestroyed()) return
    const display = screen.getPrimaryDisplay()
    const vb = getVirtualOverlayBounds()
    const w = display.workArea
    const bottomTaskbar = Math.max(0, (vb.y + vb.height) - (w.y + w.height))
    const vars = {
        '--ov-cx': `${w.x - vb.x + w.width / 2}px`,
        '--ov-bottom': `${Math.max(bottomTaskbar + 24, 64)}px`,
        '--ov-top': `${w.y - vb.y + 24}px`,
    }
    safeSendToWindow(overlayWindow, 'agent:sync', {
        type: 'overlay_layout',
        vars,
        origin: { x: vb.x, y: vb.y },
        virtualBounds: vb,
    })
}

function ensureOverlayOnTop(updateBounds = false): void {
    if ((!overlayWindow || overlayWindow.isDestroyed()) && (!overlayCardWindow || overlayCardWindow.isDestroyed())) {
        createOverlayWindow()
    }
    if (overlayWindow && !overlayWindow.isDestroyed()) {
        const wasVisible = overlayWindow.isVisible()
        if (updateBounds) {
            const bounds = getVirtualOverlayBounds()
            const cur = overlayWindow.getBounds()
            if (cur.x !== bounds.x || cur.y !== bounds.y || cur.width !== bounds.width || cur.height !== bounds.height) {
                overlayWindow.setBounds(bounds)
            }
            sendOverlayLayoutVars()
        }
        overlayWindow.setIgnoreMouseEvents(computerOverlayActive ? computerOverlayClickThrough : true)
        overlayWindow.setAlwaysOnTop(true, 'screen-saver')
        if (!wasVisible) {
            overlayWindow.showInactive()
            overlayWindow.moveTop()
        }
    }
    if (anyOverlayActive() && overlayCardWindow && !overlayCardWindow.isDestroyed()) {
        const cardWasVisible = overlayCardWindow.isVisible()
        if (updateBounds || !cardWasVisible) {
            positionOverlayCardWindow()
        }
        overlayCardWindow.setIgnoreMouseEvents(false)
        overlayCardWindow.setAlwaysOnTop(true, 'screen-saver')
        if (!cardWasVisible) {
            overlayCardWindow.showInactive()
            overlayCardWindow.moveTop()
        }
    }
    startOverlayTimers()
}

function createOverlayWindow(): void {
    const virtualBounds = getVirtualOverlayBounds();
    overlayWindow = new BrowserWindow({
        title: 'Sutra Overlay',
        x: virtualBounds.x,
        y: virtualBounds.y,
        width: virtualBounds.width,
        height: virtualBounds.height,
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
    overlayWindow.setBounds(virtualBounds);

    // Border window stays permanently click-through; interactive controls live in overlayCardWindow
    overlayWindow.setIgnoreMouseEvents(true);
    overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    overlayWindow.webContents.on('did-finish-load', () => {
        if (overlayWindow && !overlayWindow.isDestroyed()) {
            overlayWindow.webContents.setZoomFactor(1);
            safeSendToWindow(overlayWindow, 'agent:sync', {
                type: 'overlay_motion',
                reduced: overlayMotionReduced,
            });
        }
    });
    overlayWindow.webContents.on('render-process-gone', (_event, details) => {
        console.error(`[Main] overlayWindow render-process-gone: reason=${details.reason} exitCode=${details.exitCode}`);
        try {
            if (overlayWindow && !overlayWindow.isDestroyed()) {
                overlayWindow.destroy();
            }
        } catch {
            // ignore
        }
        overlayWindow = null;
        if (!isQuitting) {
            setTimeout(() => {
                if (!isQuitting && (!overlayWindow || overlayWindow.isDestroyed())) {
                    createOverlayWindow();
                    ensureOverlayOnTop(true);
                }
            }, 150);
        }
    });

    if (process.env['ELECTRON_RENDERER_URL']) {
        overlayWindow.loadURL(`${process.env['ELECTRON_RENDERER_URL']}#/overlay?layer=border`);
    } else {
        overlayWindow.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'overlay?layer=border' });
    }

    // Separate native interactive window strictly wrapping the bottom/top frosted card
    const w = screen.getPrimaryDisplay().workArea;
    const initW = Math.min(724, Math.max(400, w.width - 24));
    const initH = 148;
    overlayCardWindow = new BrowserWindow({
        title: 'Sutra Overlay',
        x: Math.round(w.x + (w.width - initW) / 2),
        y: Math.round(w.y + w.height - initH - 12),
        width: initW,
        height: initH,
        transparent: true,
        frame: false,
        thickFrame: false,
        alwaysOnTop: false,
        skipTaskbar: true,
        resizable: false,
        movable: false,
        focusable: true,
        hasShadow: false,
        backgroundColor: '#00000000',
        show: false,
        webPreferences: {
            preload: join(__dirname, '../preload/index.js'),
            sandbox: false,
            contextIsolation: true,
            nodeIntegration: false,
            backgroundThrottling: false,
            zoomFactor: 1.0,
        }
    });
    overlayCardWindow.setIgnoreMouseEvents(false);
    overlayCardWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    overlayCardWindow.webContents.on('did-finish-load', () => {
        if (overlayCardWindow && !overlayCardWindow.isDestroyed()) {
            overlayCardWindow.webContents.setZoomFactor(1);
            safeSendToWindow(overlayCardWindow, 'agent:sync', {
                type: 'overlay_motion',
                reduced: overlayMotionReduced,
            });
        }
    });
    overlayCardWindow.webContents.on('render-process-gone', (_event, details) => {
        console.error(`[Main] overlayCardWindow render-process-gone: reason=${details.reason} exitCode=${details.exitCode}`);
        try {
            if (overlayCardWindow && !overlayCardWindow.isDestroyed()) {
                overlayCardWindow.destroy();
            }
        } catch {
            // ignore
        }
        overlayCardWindow = null;
        if (!isQuitting) {
            setTimeout(() => {
                if (!isQuitting && (!overlayCardWindow || overlayCardWindow.isDestroyed())) {
                    createOverlayWindow();
                    ensureOverlayOnTop(true);
                }
            }, 150);
        }
    });

    if (process.env['ELECTRON_RENDERER_URL']) {
        overlayCardWindow.loadURL(`${process.env['ELECTRON_RENDERER_URL']}#/overlay?layer=card`);
    } else {
        overlayCardWindow.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'overlay?layer=card' });
    }
}

function createWindow(): void {
    const windowIconPath = [
        join(__dirname, '../../resources/icon.png'),
        join(__dirname, '../../build/icon.png'),
        join(process.resourcesPath || '', 'icon.png')
    ].find((candidate) => existsSync(candidate))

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
        ...(windowIconPath ? { icon: windowIconPath } : {}),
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
        if (!SMOKE_MAIN_EXIT) {
            mainWindow?.show()
        }
    })
    if (!SMOKE_MAIN_EXIT) {
        const showFallbackTimer = setTimeout(() => {
            if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
                mainWindow.show()
            }
        }, 2500)
        showFallbackTimer.unref?.()
    }

    const refreshCompositorOnResume = (): void => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            try {
                mainWindow.webContents.invalidate()
            } catch {}
        }
    }

    const broadcastWindowState = (): void => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            safeSendToWindow(mainWindow, 'window:state', {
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
        if (anyOverlayActive()) {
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

    // Load dev URL with resilient retry + production bundle fallback, deferring optional DevTools
    const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
    const prodHtmlPath = join(__dirname, '../renderer/index.html');
    let devLoadRetries = 0;
    let fallbackAttempted = false;
    let lastLoadFailed = false;
    let renderCrashCount = 0;
    let loadRetryTimer: ReturnType<typeof setTimeout> | null = null;

    const loadFallbackHtml = (reason: string): void => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        const safeReason = reason.replace(/[<>&"]/g, (ch) => (
            ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '&' ? '&amp;' : '&quot;'
        ));
        const target = (rendererUrl || (existsSync(prodHtmlPath) ? `file://${prodHtmlPath.replace(/\\/g, '/')}` : '')).replace(/'/g, '');
        const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;background:#f5f6fb;color:#16151f;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><div style="max-width:520px;padding:28px;border:1px solid #d9dce8;border-radius:14px;background:#fff;box-shadow:0 12px 30px rgba(15,23,42,.08)"><h2 style="margin:0 0 8px;font-size:18px">Sutra UI could not load</h2><p style="margin:0 0 16px;font-size:13px;color:#555770">${safeReason}</p><button onclick="location.href='${target}'" style="padding:8px 14px;border-radius:8px;border:0;background:#4f46e5;color:#fff;font-weight:600;cursor:pointer">Retry</button></div></body></html>`;
        void mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => undefined);
    };

    const loadMainRenderer = (): void => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        lastLoadFailed = false;
        if (rendererUrl) {
            void mainWindow.loadURL(rendererUrl).catch((err) => {
                console.warn('Main window initial loadURL rejected:', err?.message || err);
            });
        } else {
            void mainWindow.loadFile(prodHtmlPath).catch((err) => {
                console.warn('Main window initial loadFile rejected:', err?.message || err);
            });
        }
    };

    mainWindow.on('closed', () => {
        if (loadRetryTimer) {
            clearTimeout(loadRetryTimer);
            loadRetryTimer = null;
        }
    });

    mainWindow.webContents.on('did-start-loading', () => {
        lastLoadFailed = false;
    });

    mainWindow.webContents.on('did-finish-load', () => {
        if (!mainWindow || mainWindow.isDestroyed() || lastLoadFailed) return;
        const loadedUrl = mainWindow.webContents.getURL();
        if (loadedUrl && !loadedUrl.startsWith('chrome-error://') && !loadedUrl.startsWith('data:text/html')) {
            devLoadRetries = 0;
            fallbackAttempted = false;
        }
    });

    if (rendererUrl && process.env['SHILPI_OPEN_DEVTOOLS'] === '1') {
        mainWindow.webContents.once('did-finish-load', () => {
            if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed() || lastLoadFailed) return;
            try {
                mainWindow.webContents.openDevTools({ mode: 'detach' });
            } catch (err) {
                console.warn('Failed to open DevTools after load:', err);
            }
        });
    }

    mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        console.warn(`Main window load error: ${errorCode} ${errorDescription} ${validatedURL}`);
        if (!isMainFrame || errorCode === -3) return;
        lastLoadFailed = true;
        if (!mainWindow || mainWindow.isDestroyed()) return;

        if (rendererUrl && !fallbackAttempted && devLoadRetries < 3) {
            devLoadRetries += 1;
            const delayMs = 600 * devLoadRetries;
            if (loadRetryTimer) clearTimeout(loadRetryTimer);
            loadRetryTimer = setTimeout(() => {
                loadRetryTimer = null;
                if (mainWindow && !mainWindow.isDestroyed()) {
                    lastLoadFailed = false;
                    void mainWindow.loadURL(rendererUrl).catch(() => undefined);
                }
            }, delayMs);
            return;
        }

        if (!fallbackAttempted && existsSync(prodHtmlPath)) {
            fallbackAttempted = true;
            lastLoadFailed = false;
            void mainWindow.loadFile(prodHtmlPath).catch((err) => {
                console.warn('Main window fallback loadFile failed:', err?.message || err);
                loadFallbackHtml(`${errorDescription || 'Load failed'} (${errorCode})`);
            });
        } else if (!validatedURL.startsWith('data:text/html')) {
            loadFallbackHtml(`${errorDescription || 'Load failed'} (${errorCode})`);
        }
    });

    mainWindow.webContents.on('render-process-gone', (_event, details) => {
        console.error(`[Main] mainWindow render-process-gone: reason=${details.reason} exitCode=${details.exitCode}`);
        if (details.reason === 'clean-exit' || renderCrashCount >= 2) return;
        renderCrashCount += 1;
        setTimeout(() => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                loadMainRenderer();
            }
        }, 400);
    });

    mainWindow.webContents.on('unresponsive', () => {
        console.warn('[Main] mainWindow renderer became unresponsive');
    });

    loadMainRenderer();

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
                { label: 'New File', accelerator: 'CmdOrCtrl+N', click: () => safeSendToWindow(mainWindow, 'menu:newFile') },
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
                                safeSendToWindow(win, 'menu:openFolder', result.filePaths[0]);
                            }
                        } catch (err) {
                            console.error('ERROR in Open Folder:', err);
                        }
                    }
                },
                { type: 'separator' },
                { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => safeSendToWindow(mainWindow, 'menu:save') },
                { type: 'separator' },
                { label: 'Exit', accelerator: 'Alt+F4', click: () => app.quit() }
            ]
        },
        {
            label: 'View',
            submenu: [
                { label: 'Toggle Code Editor', accelerator: 'CmdOrCtrl+Shift+E', click: () => safeSendToWindow(mainWindow, 'menu:toggleCodeEditor') },
                { label: 'Toggle Terminal', accelerator: 'CmdOrCtrl+`', click: () => safeSendToWindow(mainWindow, 'menu:toggleTerminal') },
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
        safeSendToWindow(mainWindow, 'system:deepLink', parsed)
    }
}

try {
    protocol.registerSchemesAsPrivileged([
        {
            scheme: 'shilpi-ext',
            privileges: {
                standard: true,
                secure: true,
                supportFetchAPI: true,
                corsEnabled: true,
            },
        },
    ])
} catch {
    // non-fatal if already registered in multi-import test harness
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

const allowMultiInstance = process.env.SHILPI_ALLOW_MULTI_INSTANCE === '1'
const gotSingleInstanceLock = allowMultiInstance ? true : app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
    app.quit()
} else {
    app.on('second-instance', (_event, argv) => {
        const deepArg = argv.find((a) => typeof a === 'string' && a.toLowerCase().startsWith('shilpi://'))
        if (deepArg) {
            handleDeepLinkUrl(deepArg)
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
            if (mainWindow.isMinimized()) mainWindow.restore()
            mainWindow.show()
            mainWindow.focus()
        } else if (app.isReady()) {
            createWindow()

    const handleDisplayChange = (): void => {
        if (!overlayWindow || overlayWindow.isDestroyed()) return
        const active = anyOverlayActive() || overlayWindow.isVisible()
        if (active) {
            ensureOverlayOnTop(true)
        } else {
            overlayWindow.setBounds(getVirtualOverlayBounds())
            sendOverlayLayoutVars()
        }
        if (overlayCardWindow && !overlayCardWindow.isDestroyed() && (anyOverlayActive() || overlayCardWindow.isVisible())) {
            positionOverlayCardWindow()
        }
    }
    screen.on('display-added', handleDisplayChange)
    screen.on('display-removed', handleDisplayChange)
    screen.on('display-metrics-changed', handleDisplayChange)
        }
    })
}

app.whenReady().then(() => {
    if (!gotSingleInstanceLock || isInitialized) return
    isInitialized = true
    try {

    try {
        protocol.handle('shilpi-ext', (request) => {
            try {
                const parsed = new URL(request.url)
                const rawPath = parsed.searchParams.get('path') || ''
                if (!rawPath) {
                    return new Response('Missing path', { status: 400 })
                }
                const absPath = resolve(rawPath)
                const norm = absPath.replace(/\\/g, '/').toLowerCase()
                const isExtAsset =
                    norm.includes('/.neural/extensions/') ||
                    norm.includes('/.vscode/extensions/') ||
                    norm.includes('/extensions/')
                if (!isExtAsset || !existsSync(absPath) || statSync(absPath).isDirectory()) {
                    return new Response('Not found', { status: 404 })
                }
                const buf = readFileSync(absPath)
                const ext = extname(absPath).toLowerCase()
                const mimeMap: Record<string, string> = {
                    '.js': 'application/javascript; charset=utf-8',
                    '.mjs': 'application/javascript; charset=utf-8',
                    '.cjs': 'application/javascript; charset=utf-8',
                    '.css': 'text/css; charset=utf-8',
                    '.html': 'text/html; charset=utf-8',
                    '.json': 'application/json; charset=utf-8',
                    '.svg': 'image/svg+xml',
                    '.png': 'image/png',
                    '.jpg': 'image/jpeg',
                    '.jpeg': 'image/jpeg',
                    '.woff': 'font/woff',
                    '.woff2': 'font/woff2',
                    '.wasm': 'application/wasm',
                }
                return new Response(buf, {
                    status: 200,
                    headers: {
                        'Content-Type': mimeMap[ext] || 'application/octet-stream',
                        'Access-Control-Allow-Origin': '*',
                    },
                })
            } catch {
                return new Response('Bad request', { status: 400 })
            }
        })
    } catch {
        // ignore if protocol already registered
    }

    // electronApp.setAppUserModelId('com.neural-ai-agent') // removed

    app.on('browser-window-created', (_, window) => {
        // optimizer.watchWindowShortcuts(window) // removed
    })

    // const menu = Menu.buildFromTemplate(createMenuTemplate())
    Menu.setApplicationMenu(null)

    // Start WebSocket terminal server with dynamic free-port negotiation
    void terminalServer.start()
    const broadcastRuntimePorts = () => {
        safeSendToWindow(mainWindow, 'system:runtimePortsChanged', getRuntimePortsSnapshot())
    }
    if (!SMOKE_MAIN_EXIT && process.env.SHILPI_NO_AUTO_BACKEND !== '1') {
        void ensureManagedPythonBackend()
            .then(() => {
                broadcastRuntimePorts()
            })
            .catch(() => undefined)
    } else {
        void discoverAndSetBackendPort()
            .then(() => {
                broadcastRuntimePorts()
            })
            .catch(() => undefined)
    }

    // Non-locking build watcher in unpackaged mode so IDE can offer instant reload on rebuild
    if (!app.isPackaged) {
        const rendererEntry = join(__dirname, '../renderer/index.html')
        let lastMtimeMs = 0
        try {
            const { statSync } = require('fs')
            lastMtimeMs = statSync(rendererEntry).mtimeMs || 0
        } catch {}
        const watchTimer = setInterval(() => {
            try {
                const { statSync } = require('fs')
                const curMtime = statSync(rendererEntry).mtimeMs || 0
                if (lastMtimeMs > 0 && curMtime > lastMtimeMs) {
                    lastMtimeMs = curMtime
                    if (mainWindow && !mainWindow.isDestroyed()) {
                        safeSendToWindow(mainWindow, 'system:buildUpdated', { mtimeMs: curMtime })
                    }
                } else if (lastMtimeMs === 0 && curMtime > 0) {
                    lastMtimeMs = curMtime
                }
            } catch {}
        }, 6000)
        watchTimer.unref?.()
    }

    // Allow media / microphone permissions for speech and audio analysis
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
        callback(permission === 'media')
    })
    session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
        return permission === 'media'
    })

    createWindow()

    const handleDisplayChange = (): void => {
        if (!overlayWindow || overlayWindow.isDestroyed()) return
        const active = anyOverlayActive() || overlayWindow.isVisible()
        if (active) {
            ensureOverlayOnTop(true)
        } else {
            overlayWindow.setBounds(getVirtualOverlayBounds())
            sendOverlayLayoutVars()
        }
        if (overlayCardWindow && !overlayCardWindow.isDestroyed() && (anyOverlayActive() || overlayCardWindow.isVisible())) {
            positionOverlayCardWindow()
        }
    }
    screen.on('display-added', handleDisplayChange)
    screen.on('display-removed', handleDisplayChange)
    screen.on('display-metrics-changed', handleDisplayChange)

    ipcMain.removeAllListeners('overlay:setIgnoreMouse')
    ipcMain.on('overlay:setIgnoreMouse', (_evt, ignore?: boolean) => {
        if (overlayWindow && !overlayWindow.isDestroyed()) {
            overlayWindow.setIgnoreMouseEvents(ignore !== false)
        }
    })

    ipcMain.removeAllListeners('overlay:setCardRect')
    ipcMain.on('overlay:setCardRect', () => {
        // Card hit-testing is handled natively by overlayCardWindow
    })

    ipcMain.removeAllListeners('overlay:setCardSize')
    ipcMain.on('overlay:setCardSize', (_evt, metrics: { width?: number; height?: number; edge?: 'top' | 'bottom' }) => {
        if (!metrics) return
        if (typeof metrics.width === 'number' && metrics.width > 0) {
            overlayCardContentW = metrics.width
        }
        if (typeof metrics.height === 'number' && metrics.height > 0) {
            overlayCardContentH = metrics.height
        }
        if (metrics.edge === 'top' || metrics.edge === 'bottom') {
            overlayCardEdge = metrics.edge
        }
        if (overlayCardWindow && !overlayCardWindow.isDestroyed() && (anyOverlayActive() || overlayCardWindow.isVisible())) {
            positionOverlayCardWindow()
        }
    })

    ipcMain.removeAllListeners('overlay:setCardOpen')
    ipcMain.on('overlay:setCardOpen', (_evt, open?: boolean) => {
        const wantOpen = open !== undefined ? Boolean(open) : !manualCardOverlayActive
        manualCardOverlayActive = wantOpen
        overlayCancelSuppressUntil = 0
        if (overlayCardWindow && !overlayCardWindow.isDestroyed()) {
            safeSendToWindow(overlayCardWindow, 'agent:sync', {
                type: 'overlay_card_manual',
                open: wantOpen,
            })
        }
        if (wantOpen) {
            if (overlayHideTimer) {
                clearTimeout(overlayHideTimer)
                overlayHideTimer = null
            }
            ensureOverlayOnTop(true)
        } else {
            scheduleOverlayHideIfIdle(120)
        }
    })

    ipcMain.removeAllListeners('overlay:setMotion')
    ipcMain.on('overlay:setMotion', (_evt, motion: string | boolean) => {
        overlayMotionReduced = motion === 'reduced' || motion === true
        for (const w of [overlayWindow, overlayCardWindow]) {
            if (w && !w.isDestroyed()) {
                safeSendToWindow(w, 'agent:sync', {
                    type: 'overlay_motion',
                    reduced: overlayMotionReduced,
                })
            }
        }
    })

    globalShortcut.register('Alt+Space', () => {
        overlayCancelSuppressUntil = 0
        if (overlayHideTimer) {
            clearTimeout(overlayHideTimer)
            overlayHideTimer = null
        }
        postBackendVoiceEndpoint('/api/voice/wake', { toggle: true })
    })

    // NEW: Python Sync WebSocket Bridge
    let lastWsErrorLogMs = 0
    function connectToPythonSync() {
        const WebSocket = require('ws');
        // Force 127.0.0.1 to avoid IPv6 localhost issues (::1)
        const ws = new WebSocket(getBackendWsUrl('/api/ws'));

        ws.on('open', () => {
            lastWsErrorLogMs = 0;
            console.log('✅ Connected to Python Sync WebSocket');
            safeSendToWindow(mainWindow, 'system:runtimePortsChanged', getRuntimePortsSnapshot());
        });

        ws.on('message', (data: Buffer) => {
            try {
                let event = JSON.parse(data.toString());

                // Show/hide screen-wide Apple Intelligence border + floating HUD across voice turns AND multitasking
                if (event.type === 'multitask_start' || event.type === 'multitask_update') {
                    if (event.type === 'multitask_update' && Date.now() < overlayCancelSuppressUntil) {
                        return;
                    }
                    if (event.type === 'multitask_start') {
                        overlayCancelSuppressUntil = 0;
                    }
                    const wasVisible = overlayWindow && !overlayWindow.isDestroyed() && overlayWindow.isVisible();
                    multitaskOverlayActive = true;
                    if (overlayHideTimer) {
                        clearTimeout(overlayHideTimer);
                        overlayHideTimer = null;
                    }
                    ensureOverlayOnTop(!wasVisible);
                } else if (event.type === 'multitask_end') {
                    multitaskOverlayActive = false;
                    if (event?.metadata?.outcome === 'stopped') {
                        voiceOverlayActive = false;
                        overlayCancelSuppressUntil = Math.max(overlayCancelSuppressUntil, Date.now() + 1200);
                        scheduleOverlayHideIfIdle(120);
                    } else {
                        scheduleOverlayHideIfIdle(3500);
                    }
                } else if (event.type === 'wake') {
                    suppressedVoiceTaskId = '';
                    overlayCancelSuppressUntil = 0;
                } else if (event.type === 'voice_state') {
                    const st = String(event.state || 'IDLE').toUpperCase();
                    const evtTaskId = typeof event.task_id === 'string' ? event.task_id : '';
                    if (evtTaskId) {
                        currentVoiceTaskId = evtTaskId;
                    }
                    const isFreshWakeTurn = Boolean(evtTaskId && evtTaskId !== suppressedVoiceTaskId);
                    if (st === 'IDLE') {
                        voiceOverlayActive = false;
                        scheduleOverlayHideIfIdle(event?.step === 'Stopped' ? 120 : 650);
                    } else if (st === 'LISTENING' || st === 'THINKING' || st === 'ACTING' || st === 'SPEAKING') {
                        if (isFreshWakeTurn) {
                            suppressedVoiceTaskId = '';
                            overlayCancelSuppressUntil = 0;
                        } else if (Date.now() < overlayCancelSuppressUntil) {
                            return;
                        }
                        const wasVisible = overlayWindow && !overlayWindow.isDestroyed() && overlayWindow.isVisible();
                        voiceOverlayActive = true;
                        if (overlayHideTimer) {
                            clearTimeout(overlayHideTimer);
                            overlayHideTimer = null;
                        }
                        ensureOverlayOnTop(!wasVisible);
                    }
                } else if (event.type === 'computer_overlay_sync') {
                    computerOverlayClickThrough = event.click_through !== false;
                    const hasAnns = Array.isArray(event.annotations) && event.annotations.length > 0;
                    const isActiveStatus = typeof event.status === 'string' && event.status !== 'stopped';
                    const shouldShow = event.visible !== false && (hasAnns || isActiveStatus);
                    if (shouldShow) {
                        const wasVisible = overlayWindow && !overlayWindow.isDestroyed() && overlayWindow.isVisible();
                        computerOverlayActive = true;
                        if (overlayHideTimer) {
                            clearTimeout(overlayHideTimer);
                            overlayHideTimer = null;
                        }
                        ensureOverlayOnTop(!wasVisible);
                    } else {
                        computerOverlayActive = false;
                        computerOverlayClickThrough = true;
                        scheduleOverlayHideIfIdle(120);
                    }
                } else if (event.type === 'computer_use_state') {
                    if (typeof event.session_state === 'string') {
                        computerOverlayActive = event.session_state !== 'stopped';
                    }
                    if (event.live_camera && typeof event.live_camera.active === 'boolean') {
                        cameraOverlayActive = event.live_camera.active;
                    }
                    if (event.recorder && typeof event.recorder.recording === 'boolean') {
                        recorderOverlayActive = event.recorder.recording;
                    }
                    if (anyOverlayActive()) {
                        const wasVisible = overlayCardWindow && !overlayCardWindow.isDestroyed() && overlayCardWindow.isVisible();
                        if (overlayHideTimer) {
                            clearTimeout(overlayHideTimer);
                            overlayHideTimer = null;
                        }
                        ensureOverlayOnTop(!wasVisible);
                    } else {
                        scheduleOverlayHideIfIdle(120);
                    }
                } else if (event.type === 'camera_overlay_sync') {
                    cameraOverlayActive = Boolean(event.active);
                    if (cameraOverlayActive) {
                        const wasVisible = overlayCardWindow && !overlayCardWindow.isDestroyed() && overlayCardWindow.isVisible();
                        if (overlayHideTimer) {
                            clearTimeout(overlayHideTimer);
                            overlayHideTimer = null;
                        }
                        ensureOverlayOnTop(!wasVisible);
                    } else {
                        scheduleOverlayHideIfIdle(120);
                    }
                } else if (event.type === 'automation_recorder_state') {
                    recorderOverlayActive = Boolean(event.recording);
                    if (recorderOverlayActive) {
                        const wasVisible = overlayCardWindow && !overlayCardWindow.isDestroyed() && overlayCardWindow.isVisible();
                        if (overlayHideTimer) {
                            clearTimeout(overlayHideTimer);
                            overlayHideTimer = null;
                        }
                        ensureOverlayOnTop(!wasVisible);
                    } else {
                        scheduleOverlayHideIfIdle(550);
                    }
                }

                if (event.type === 'computer_overlay_sync') {
                    event = transformComputerOverlayEvent(event)
                }

                for (const win of BrowserWindow.getAllWindows()) {
                    safeSendToWindow(win, 'agent:sync', event);
                }
            } catch (e) {
                console.error('Failed to parse sync event:', e);
            }
        });

        ws.on('close', () => {
            ws.removeAllListeners();
            if (isQuitting) return;
            if (wsReconnectTimer) clearTimeout(wsReconnectTimer);
            wsReconnectTimer = setTimeout(() => {
                void discoverAndSetBackendPort()
                    .catch(() => undefined)
                    .finally(() => {
                        if (!isQuitting) connectToPythonSync();
                    });
            }, 5000);
        });

        ws.on('error', (err: Error) => {
            const now = Date.now();
            if (now - lastWsErrorLogMs > 30_000) {
                lastWsErrorLogMs = now;
                console.warn('Python Sync WebSocket waiting for backend:', err.message);
            }
        });
    }

    // Attempt connection
    connectToPythonSync();

    // PTY handlers for VS Code / Antigravity-style terminal are registered cleanly below
    registerTerminalHandlers(ipcMain, ptyManager, mainWindow)
    registerFileSystemHandlers(ipcMain)
    registerGitHandlers(ipcMain)
    registerTasksHandlers(ipcMain)
    registerAgentHandlers(ipcMain, mainWindow, dismissOverlayImmediately)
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
        stopExtensionHost()
        stopManagedPythonBackend()
    })

    if (SMOKE_MAIN_EXIT && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.once('did-finish-load', () => {
            console.log('MAIN_BOOT_SMOKE_OK')
            setTimeout(() => app.quit(), 150)
        })
    }
    } catch (startupErr) {
        console.error('Fatal main startup error:', startupErr)
        if (!mainWindow || mainWindow.isDestroyed()) {
            app.quit()
        }
    }
})

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit()
    }
})
