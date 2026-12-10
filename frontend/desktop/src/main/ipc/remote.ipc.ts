import path from 'node:path';
import { app, type BrowserWindow, type IpcMain } from 'electron';
import { getSecurityManager } from './security.ipc';
import { safeSendToWindow } from '../utils/safeIpcSend';
import {
    RemoteControlServer,
    type PairedDeviceRecord,
    type RemotePendingApproval,
} from '../remote/RemoteControlServer';

let remoteServerInstance: RemoteControlServer | null = null;
let activeMainWindow: BrowserWindow | null = null;

interface PendingRemoteRun {
    emit: (ev: Record<string, any>) => void;
    resolve: (res: { ok: boolean; summary?: string; error?: string; aborted?: boolean }) => void;
    timer: ReturnType<typeof setTimeout>;
}

const pendingRemoteRuns = new Map<string, PendingRemoteRun>();

function broadcastRemoteEvent(mainWindow: BrowserWindow | null, ev: Record<string, any>): void {
    const win = mainWindow || activeMainWindow;
    safeSendToWindow(win, 'remote:event', ev);
}

export function getRemoteControlServer(mainWindow?: BrowserWindow | null): RemoteControlServer {
    if (mainWindow) activeMainWindow = mainWindow;
    if (!remoteServerInstance) {
        const baseDir = path.join(app.getPath('userData'), 'shilpi-remote');
        remoteServerInstance = new RemoteControlServer({
            baseDir,
            securityManager: getSecurityManager(),
            getStatusSnapshot: () => ({
                workspaceReady: Boolean(activeMainWindow && !activeMainWindow.isDestroyed()),
                activeRemoteRuns: pendingRemoteRuns.size,
            }),
            onStartRun: async ({ runId, instruction, workspaceRoot, engine, model, emit }) => {
                if (!activeMainWindow || activeMainWindow.isDestroyed()) {
                    return { ok: false, error: 'Desktop window unavailable for remote dispatch.' };
                }
                return await new Promise((resolve) => {
                    const timer = setTimeout(() => {
                        pendingRemoteRuns.delete(runId);
                        resolve({ ok: false, error: 'Remote run timed out waiting for desktop agent.' });
                    }, 30 * 60_000);
                    pendingRemoteRuns.set(runId, { emit, resolve, timer });
                    broadcastRemoteEvent(activeMainWindow, {
                        type: 'remote:trigger_run',
                        runId,
                        instruction,
                        workspaceRoot: workspaceRoot || null,
                        engine: engine || 'auto',
                        model: model || 'auto',
                    });
                });
            },
            onResolveApproval: async (approvalId, decision) => {
                broadcastRemoteEvent(activeMainWindow, {
                    type: 'remote:resolve_approval',
                    approvalId,
                    decision,
                });
                return Boolean(activeMainWindow && !activeMainWindow.isDestroyed());
            },
            onAbortRun: async (runId) => {
                broadcastRemoteEvent(activeMainWindow, {
                    type: 'remote:abort_run',
                    runId,
                });
                if (runId && pendingRemoteRuns.has(runId)) {
                    const entry = pendingRemoteRuns.get(runId)!;
                    clearTimeout(entry.timer);
                    pendingRemoteRuns.delete(runId);
                    entry.resolve({ ok: false, aborted: true });
                }
                return true;
            },
        });
    }
    return remoteServerInstance;
}

export async function stopRemoteServices(): Promise<void> {
    for (const [runId, entry] of pendingRemoteRuns.entries()) {
        clearTimeout(entry.timer);
        entry.resolve({ ok: false, aborted: true });
        pendingRemoteRuns.delete(runId);
    }
    if (remoteServerInstance) {
        await remoteServerInstance.stop();
        remoteServerInstance = null;
    }
    activeMainWindow = null;
}

export function registerRemoteHandlers(ipcMain: IpcMain, mainWindow: BrowserWindow | null): void {
    activeMainWindow = mainWindow;
    const server = getRemoteControlServer(mainWindow);

    const channels = [
        'remote:getStatus',
        'remote:start',
        'remote:stop',
        'remote:createPairingCode',
        'remote:listDevices',
        'remote:revokeDevice',
        'remote:revokeAll',
        'remote:pushEvent',
        'remote:completeRun',
        'remote:registerApproval',
        'remote:clearApproval',
    ];
    for (const ch of channels) {
        ipcMain.removeHandler(ch);
    }

    ipcMain.handle('remote:getStatus', async () => {
        const info = server.getConnectionInfo();
        const devices = server.listDevices();
        return {
            ...info,
            activeDeviceCount: devices.filter((d) => !d.revoked).length,
            devices,
        };
    });

    ipcMain.handle(
        'remote:start',
        async (_e, opts?: { host?: '127.0.0.1' | '0.0.0.0'; port?: number }) => {
            const info = await server.start({
                host: opts?.host === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1',
                port: typeof opts?.port === 'number' ? opts.port : 0,
            });
            return {
                ...info,
                activeDeviceCount: server.listDevices().filter((d) => !d.revoked).length,
                devices: server.listDevices(),
            };
        }
    );

    ipcMain.handle('remote:stop', async () => {
        await server.stop();
        return {
            ...server.getConnectionInfo(),
            activeDeviceCount: server.listDevices().filter((d) => !d.revoked).length,
            devices: server.listDevices(),
        };
    });

    ipcMain.handle('remote:createPairingCode', async (_e, opts?: { ttlMs?: number; host?: '127.0.0.1' | '0.0.0.0'; port?: number }) => {
        if (!server.isRunning()) {
            await server.start({
                host: opts?.host === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1',
                port: typeof opts?.port === 'number' ? opts.port : 0,
            });
        }
        const ticket = server.createPairingCode(opts?.ttlMs);
        return {
            ...ticket,
            connection: server.getConnectionInfo(),
        };
    });

    ipcMain.handle('remote:listDevices', async (): Promise<PairedDeviceRecord[]> => {
        return server.listDevices();
    });

    ipcMain.handle('remote:revokeDevice', async (_e, deviceId: string) => {
        return { ok: server.revokeDevice(String(deviceId || '')) };
    });

    ipcMain.handle('remote:revokeAll', async () => {
        return { count: server.revokeAllDevices() };
    });

    ipcMain.handle('remote:pushEvent', async (_e, params: { runId?: string; event: Record<string, any> }) => {
        if (params?.runId && pendingRemoteRuns.has(params.runId)) {
            pendingRemoteRuns.get(params.runId)!.emit(params.event || {});
        } else if (params?.event) {
            server.pushEvent(params.event);
        }
        return { ok: true };
    });

    ipcMain.handle(
        'remote:completeRun',
        async (_e, params: { runId: string; ok: boolean; summary?: string; error?: string; aborted?: boolean }) => {
            const entry = pendingRemoteRuns.get(params.runId);
            if (!entry) return { ok: false };
            clearTimeout(entry.timer);
            pendingRemoteRuns.delete(params.runId);
            entry.resolve({
                ok: Boolean(params.ok),
                summary: params.summary,
                error: params.error,
                aborted: Boolean(params.aborted),
            });
            return { ok: true };
        }
    );

    ipcMain.handle('remote:registerApproval', async (_e, approval: Omit<RemotePendingApproval, 'createdAt'> & { createdAt?: number }) => {
        if (!approval?.approvalId) return { ok: false };
        server.registerPendingApproval({
            approvalId: String(approval.approvalId),
            runId: approval.runId,
            command: String(approval.command || ''),
            cwd: approval.cwd,
            reason: approval.reason,
            createdAt: typeof approval.createdAt === 'number' ? approval.createdAt : Date.now(),
        });
        server.pushEvent({
            type: 'command_approval',
            approval_id: approval.approvalId,
            runId: approval.runId,
            command: approval.command,
            cwd: approval.cwd,
            reason: approval.reason,
        });
        return { ok: true };
    });

    ipcMain.handle('remote:clearApproval', async (_e, approvalId: string) => {
        if (!approvalId) return { ok: false };
        server.clearPendingApproval(String(approvalId));
        return { ok: true };
    });
}
