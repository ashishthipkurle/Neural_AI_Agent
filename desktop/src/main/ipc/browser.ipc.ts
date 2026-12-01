import { app, BrowserWindow, webContents, type IpcMain } from 'electron';
import path from 'node:path';
import { BrowserController, type BrowserBackendMode } from '../browser/BrowserController';
import { BrowserMcpServer } from '../browser/BrowserMcpServer';
import { getArtifactManager } from './artifacts.ipc';
import { getMcpManager } from './protocolsAndContext.ipc';
import { getSecurityManager } from './security.ipc';

let browserControllerSingleton: BrowserController | null = null;
let browserMcpServerSingleton: BrowserMcpServer | null = null;

function broadcastBrowserEvent(mainWindow: BrowserWindow | null, ev: Record<string, any>): void {
    try {
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('browser:event', ev);
            return;
        }
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed()) {
                win.webContents.send('browser:event', ev);
            }
        }
    } catch {
        // ignore disposed windows
    }
}

export function getBrowserController(mainWindow: BrowserWindow | null = null): BrowserController {
    if (!browserControllerSingleton) {
        const mediaDir = path.join(app.getPath('userData'), 'shilpi-artifacts', 'media');
        browserControllerSingleton = new BrowserController({
            securityManager: getSecurityManager(),
            artifactManager: getArtifactManager(),
            mediaDir,
            resolveGuestWebContents: (id) => {
                const wc = webContents.fromId(id);
                if (!wc || wc.isDestroyed()) return null;
                return wc as any;
            },
            emitEvent: (ev) => broadcastBrowserEvent(mainWindow, ev),
        });
    }
    return browserControllerSingleton;
}

export function getBrowserMcpServer(mainWindow: BrowserWindow | null = null): BrowserMcpServer {
    if (!browserMcpServerSingleton) {
        browserMcpServerSingleton = new BrowserMcpServer(getBrowserController(mainWindow));
    }
    return browserMcpServerSingleton;
}

export async function stopBrowserServices(): Promise<void> {
    if (browserMcpServerSingleton) {
        await browserMcpServerSingleton.stop().catch(() => {});
        browserMcpServerSingleton = null;
    }
    if (browserControllerSingleton) {
        await browserControllerSingleton.dispose().catch(() => {});
        browserControllerSingleton = null;
    }
}

export function registerBrowserHandlers(ipcMain: IpcMain, mainWindow: BrowserWindow | null): void {
    const controller = getBrowserController(mainWindow);
    const mcpServer = getBrowserMcpServer(mainWindow);

    // Expose built-in local HTTP MCP Browser Server so OpenCode, ACP, and Python Coding Agent can all use browser_* tools
    void mcpServer
        .start()
        .then((info) => {
            try {
                getMcpManager().saveServer({
                    id: 'builtin-browser',
                    name: 'shilpi_browser',
                    scope: 'global',
                    transport: 'http',
                    url: info.url,
                    headers: mcpServer.getAuthHeaders(),
                });
            } catch (err) {
                console.warn('Could not sync builtin-browser MCP config:', err);
            }
        })
        .catch((err) => {
            console.warn('Browser MCP server failed to start:', err);
        });

    const channels = [
        'browser:getState',
        'browser:setOpen',
        'browser:setBackendMode',
        'browser:registerGuest',
        'browser:detachGuest',
        'browser:navigate',
        'browser:navControl',
        'browser:takeover',
        'browser:resumeAgent',
        'browser:stopAgent',
        'browser:clearStopLock',
        'browser:resolveUrlApproval',
        'browser:captureScreenshot',
        'browser:recordingStart',
        'browser:recordingStop',
        'browser:executeTool',
        'browser:getMcpInfo',
    ];
    for (const ch of channels) {
        ipcMain.removeHandler(ch);
    }

    ipcMain.handle('browser:getState', async () => controller.getState());
    ipcMain.handle('browser:setOpen', async (_e, isOpen: boolean) => controller.setOpen(Boolean(isOpen)));
    ipcMain.handle('browser:setBackendMode', async (_e, mode: BrowserBackendMode) =>
        controller.setBackendMode(mode)
    );
    ipcMain.handle('browser:registerGuest', async (_e, guestId: number) => {
        const wc = webContents.fromId(Number(guestId));
        if (wc && !wc.isDestroyed()) {
            try {
                wc.setWindowOpenHandler(({ url }) => {
                    if (url && /^https?:/i.test(url)) {
                        void wc.loadURL(url);
                    }
                    return { action: 'deny' };
                });
            } catch {
                // ignore if not supported
            }
        }
        return controller.attachEmbeddedGuest(Number(guestId));
    });
    ipcMain.handle('browser:detachGuest', async () => {
        controller.detachEmbeddedGuest();
        return controller.getState();
    });
    ipcMain.handle('browser:navigate', async (_e, url: string) => controller.userNavigate(url));
    ipcMain.handle(
        'browser:navControl',
        async (_e, action: 'back' | 'forward' | 'reload' | 'stop') => controller.userNavControl(action)
    );
    ipcMain.handle('browser:takeover', async () => controller.takeOverByUser());
    ipcMain.handle('browser:resumeAgent', async () => controller.resumeAgentControl());
    ipcMain.handle('browser:stopAgent', async () => controller.stopAgentControl());
    ipcMain.handle('browser:clearStopLock', async () => controller.clearStopLock());
    ipcMain.handle(
        'browser:resolveUrlApproval',
        async (_e, params: { approvalId: string; decision: 'allow_once' | 'allow_host' | 'deny' }) =>
            controller.resolveUrlApproval(params.approvalId, params.decision)
    );
    ipcMain.handle(
        'browser:captureScreenshot',
        async (_e, params?: { title?: string; sessionId?: string; workspaceRoot?: string | null }) =>
            controller.saveScreenshotArtifact(params || {})
    );
    ipcMain.handle(
        'browser:recordingStart',
        async (_e, params?: { sessionId?: string; workspaceRoot?: string | null }) =>
            controller.startRecording(params?.sessionId, params?.workspaceRoot)
    );
    ipcMain.handle('browser:recordingStop', async (_e, title?: string) =>
        controller.stopRecordingAndSave(title)
    );
    ipcMain.handle(
        'browser:executeTool',
        async (_e, params: { toolName: string; args?: Record<string, any> }) =>
            controller.executeAgentTool(params.toolName, params.args || {})
    );
    ipcMain.handle('browser:getMcpInfo', async () => ({
        running: mcpServer.isRunning(),
        url: mcpServer.isRunning() ? mcpServer.getUrl() : null,
    }));
}
