import { app, BrowserWindow, type IpcMain } from 'electron';
import path from 'node:path';
import { AgentScheduler } from '../automation/AgentScheduler';
import { HooksManager, type HookEventName } from '../hooks/HooksManager';
import {
    PluginsManager,
    verifyPluginBundle,
    type ShilpiPluginManifest,
} from '../plugins/PluginsManager';
import { getArtifactManager } from './artifacts.ipc';
import { getContextEngine, getMcpManager } from './protocolsAndContext.ipc';
import { getSecurityManager } from './security.ipc';

let hooksManagerSingleton: HooksManager | null = null;
let pluginsManagerSingleton: PluginsManager | null = null;
let schedulerSingleton: AgentScheduler | null = null;

function broadcastSchedulerEvent(mainWindow: BrowserWindow | null, ev: Record<string, any>): void {
    try {
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('scheduler:event', ev);
            return;
        }
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed()) {
                win.webContents.send('scheduler:event', ev);
            }
        }
    } catch {
        // ignore disposed window
    }
}

export function getHooksManager(): HooksManager {
    if (!hooksManagerSingleton) {
        hooksManagerSingleton = new HooksManager(path.join(app.getPath('userData'), 'shilpi-hooks'));
    }
    return hooksManagerSingleton;
}

export function getPluginsManager(): PluginsManager {
    if (!pluginsManagerSingleton) {
        pluginsManagerSingleton = new PluginsManager(
            path.join(app.getPath('userData'), 'shilpi-plugins'),
            getContextEngine(),
            getMcpManager(),
            getHooksManager()
        );
    }
    return pluginsManagerSingleton;
}

export function getAgentScheduler(mainWindow: BrowserWindow | null = null): AgentScheduler {
    if (!schedulerSingleton) {
        schedulerSingleton = new AgentScheduler({
            baseDir: path.join(app.getPath('userData'), 'shilpi-automation'),
            artifactManager: getArtifactManager(),
            securityManager: getSecurityManager(),
            emitEvent: (ev) => broadcastSchedulerEvent(mainWindow, ev),
        });
    }
    return schedulerSingleton;
}

export function stopAutomationServices(): void {
    schedulerSingleton?.stop();
    schedulerSingleton = null;
}

export function registerAutomationAndPluginHandlers(
    ipcMain: IpcMain,
    mainWindow: BrowserWindow | null
): void {
    const hooksMgr = getHooksManager();
    const pluginsMgr = getPluginsManager();
    const scheduler = getAgentScheduler(mainWindow);
    scheduler.start();

    const channels = [
        'hooks:list',
        'hooks:save',
        'hooks:toggle',
        'hooks:delete',
        'hooks:exportJson',
        'hooks:importJson',
        'hooks:history',
        'hooks:testPreTool',
        'plugins:catalog',
        'plugins:verify',
        'plugins:install',
        'plugins:toggle',
        'plugins:uninstall',
        'plugins:installMcpFromRegistry',
        'scheduler:list',
        'scheduler:save',
        'scheduler:toggle',
        'scheduler:delete',
        'scheduler:runNow',
    ];
    for (const ch of channels) {
        ipcMain.removeHandler(ch);
    }

    // ─── Lifecycle Hooks ─────────────────────────────────────────────
    ipcMain.handle('hooks:list', async (_e, workspaceRoot?: string | null) =>
        hooksMgr.listHooks(workspaceRoot)
    );
    ipcMain.handle(
        'hooks:save',
        async (
            _e,
            params: {
                id?: string;
                name: string;
                event: HookEventName;
                matcher?: string;
                command: string;
                scope?: 'global' | 'workspace';
                workspaceRoot?: string | null;
                enabled?: boolean;
                blockOnNonZero?: boolean;
            }
        ) => hooksMgr.saveHook(params)
    );
    ipcMain.handle(
        'hooks:toggle',
        async (_e, params: { id: string; enabled: boolean; workspaceRoot?: string | null }) =>
            hooksMgr.toggleHook(params.id, params.enabled, params.workspaceRoot)
    );
    ipcMain.handle(
        'hooks:delete',
        async (_e, params: { id: string; workspaceRoot?: string | null }) => ({
            ok: hooksMgr.deleteHook(params.id, params.workspaceRoot),
        })
    );
    ipcMain.handle(
        'hooks:exportJson',
        async (_e, params: { scope: 'global' | 'workspace'; workspaceRoot?: string | null }) =>
            hooksMgr.exportJson(params.scope, params.workspaceRoot)
    );
    ipcMain.handle(
        'hooks:importJson',
        async (
            _e,
            params: { rawJson: string; scope: 'global' | 'workspace'; workspaceRoot?: string | null }
        ) => hooksMgr.importJson(params.rawJson, params.scope, params.workspaceRoot)
    );
    ipcMain.handle('hooks:history', async (_e, limit?: number) => hooksMgr.getExecutionHistory(limit));
    ipcMain.handle(
        'hooks:testPreTool',
        async (_e, params: { tool: string; args?: Record<string, any>; workspaceRoot?: string | null }) =>
            hooksMgr.runPreToolUse({
                tool: params.tool,
                args: params.args || {},
                workspaceRoot: params.workspaceRoot,
            })
    );

    // ─── Plugins & MCP Registry ──────────────────────────────────────
    ipcMain.handle('plugins:catalog', async () => pluginsMgr.listCatalog());
    ipcMain.handle('plugins:verify', async (_e, manifest: ShilpiPluginManifest) =>
        verifyPluginBundle(manifest)
    );
    ipcMain.handle(
        'plugins:install',
        async (
            _e,
            params: {
                manifest: ShilpiPluginManifest;
                scope?: 'global' | 'workspace';
                workspaceRoot?: string | null;
                allowUnverified?: boolean;
            }
        ) => pluginsMgr.installPlugin(params)
    );
    ipcMain.handle(
        'plugins:toggle',
        async (_e, params: { id: string; enabled: boolean; workspaceRoot?: string | null }) =>
            pluginsMgr.togglePlugin(params.id, params.enabled, params.workspaceRoot)
    );
    ipcMain.handle(
        'plugins:uninstall',
        async (_e, params: { id: string; workspaceRoot?: string | null }) => ({
            ok: pluginsMgr.uninstallPlugin(params.id, params.workspaceRoot),
        })
    );
    ipcMain.handle(
        'plugins:installMcpFromRegistry',
        async (
            _e,
            params: {
                entryId: string;
                scope?: 'global' | 'workspace';
                workspaceRoot?: string | null;
                envOverrides?: Record<string, string>;
            }
        ) => pluginsMgr.installMcpRegistryEntry(params)
    );

    // ─── Recurring Scheduled Tasks ───────────────────────────────────
    ipcMain.handle('scheduler:list', async () => scheduler.listTasks());
    ipcMain.handle('scheduler:save', async (_e, params: any) => scheduler.saveTask(params));
    ipcMain.handle('scheduler:toggle', async (_e, params: { id: string; enabled: boolean }) =>
        scheduler.toggleTask(params.id, params.enabled)
    );
    ipcMain.handle('scheduler:delete', async (_e, id: string) => ({
        ok: scheduler.deleteTask(id),
    }));
    ipcMain.handle('scheduler:runNow', async (_e, id: string) => scheduler.runTaskNow(id));
}
