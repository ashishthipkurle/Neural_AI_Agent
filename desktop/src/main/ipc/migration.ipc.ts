import type { IpcMain } from 'electron';
import type { ContextScope } from '../context/ContextEngine';
import { MigrationImporter } from '../services/MigrationImporter';
import { getHooksManager } from './automationAndPlugins.ipc';
import { getContextEngine, getMcpManager } from './protocolsAndContext.ipc';
import { getSecurityManager } from './security.ipc';

let migrationImporterSingleton: MigrationImporter | null = null;

export function getMigrationImporter(): MigrationImporter {
    if (!migrationImporterSingleton) {
        migrationImporterSingleton = new MigrationImporter({
            contextEngine: getContextEngine(),
            mcpManager: getMcpManager(),
            hooksManager: getHooksManager(),
        });
    }
    return migrationImporterSingleton;
}

export function registerMigrationHandlers(ipcMain: IpcMain): void {
    const importer = getMigrationImporter();

    ipcMain.removeHandler('migration:scan');
    ipcMain.handle('migration:scan', async (_e, workspaceRoot?: string | null) => {
        return importer.scan(workspaceRoot);
    });

    ipcMain.removeHandler('migration:apply');
    ipcMain.handle(
        'migration:apply',
        async (
            _e,
            params: { workspaceRoot?: string | null; itemIds: string[]; scopeOverride?: ContextScope }
        ) => {
            const result = importer.applyMigration({
                workspaceRoot: params?.workspaceRoot,
                itemIds: Array.isArray(params?.itemIds) ? params.itemIds : [],
                scopeOverride: params?.scopeOverride,
            });
            getSecurityManager().appendAudit({
                actor: 'user',
                workspaceRoot: params?.workspaceRoot || undefined,
                action: 'migration_apply',
                target: `${result.appliedCount} items`,
                decision: result.errors.length === 0 ? 'allow' : 'partial',
                detail: result.appliedItems.map((i) => `${i.kind}:${i.name}`).join(', ').slice(0, 200),
            });
            return result;
        }
    );
}
