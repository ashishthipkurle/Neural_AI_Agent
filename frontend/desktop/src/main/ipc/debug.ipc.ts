/**
 * IPC handlers for real Run & Debug (DAP) operations.
 */
import { BrowserWindow, IpcMain } from 'electron';
import {
    dapManager,
    DebugBreakpointSpec,
    DebugLaunchConfig,
    detectWorkspaceLaunchConfigs,
} from '../dap/DapManager';

export function registerDebugHandlers(ipcMain: IpcMain, mainWindow: BrowserWindow | null): void {
    dapManager.setMainWindow(mainWindow);

    ipcMain.handle('debug:detectConfigs', (_event, params: { roots: string[]; activeFile?: string | null }) => {
        return detectWorkspaceLaunchConfigs(params.roots || [], params.activeFile);
    });

    ipcMain.handle('debug:getState', () => {
        return dapManager.getState();
    });

    ipcMain.handle('debug:start', async (_event, params: { config: DebugLaunchConfig; breakpoints: DebugBreakpointSpec[] }) => {
        return await dapManager.start(params.config, params.breakpoints || []);
    });

    ipcMain.handle('debug:stop', async () => {
        await dapManager.stop();
        return { ok: true };
    });

    ipcMain.handle('debug:restart', async (_event, breakpoints?: DebugBreakpointSpec[]) => {
        return await dapManager.restart(breakpoints);
    });

    ipcMain.handle('debug:setBreakpoints', async (_event, params: { filePath: string; lines: number[]; conditions?: Record<number, string> }) => {
        return await dapManager.setBreakpoints(params.filePath, params.lines || [], params.conditions);
    });

    ipcMain.handle('debug:continue', async () => {
        await dapManager.continue();
        return { ok: true };
    });

    ipcMain.handle('debug:pause', async () => {
        await dapManager.pause();
        return { ok: true };
    });

    ipcMain.handle('debug:next', async () => {
        await dapManager.next();
        return { ok: true };
    });

    ipcMain.handle('debug:stepIn', async () => {
        await dapManager.stepIn();
        return { ok: true };
    });

    ipcMain.handle('debug:stepOut', async () => {
        await dapManager.stepOut();
        return { ok: true };
    });

    ipcMain.handle('debug:stackTrace', async (_event, threadId?: number) => {
        return await dapManager.stackTrace(threadId);
    });

    ipcMain.handle('debug:scopes', async (_event, frameId: number) => {
        return await dapManager.scopes(frameId);
    });

    ipcMain.handle('debug:variables', async (_event, variablesReference: number) => {
        return await dapManager.variables(variablesReference);
    });

    ipcMain.handle('debug:evaluate', async (_event, params: { expression: string; frameId?: number; context?: 'watch' | 'repl' | 'hover' }) => {
        return await dapManager.evaluate(params.expression, params.frameId, params.context);
    });
}

export function stopDebugSession(): void {
    void dapManager.stop();
}
