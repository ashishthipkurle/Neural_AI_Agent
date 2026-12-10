import { app, dialog, safeStorage, type IpcMain } from 'electron';
import path from 'node:path';
import { SecretVault } from '../security/SecretVault';
import {
    SecurityManager,
    type AuditExportFormat,
    type SecurityPolicyConfig,
} from '../security/SecurityManager';

let vaultSingleton: SecretVault | null = null;
let securitySingleton: SecurityManager | null = null;

function securityBaseDir(): string {
    return path.join(app.getPath('userData'), 'shilpi-security');
}

function artifactsBaseDir(): string {
    return path.join(app.getPath('userData'), 'shilpi-artifacts');
}

export function getSecretVault(): SecretVault {
    if (!vaultSingleton) {
        vaultSingleton = new SecretVault(securityBaseDir(), safeStorage);
    }
    return vaultSingleton;
}

export function getSecurityManager(): SecurityManager {
    if (!securitySingleton) {
        securitySingleton = new SecurityManager(securityBaseDir());
    }
    return securitySingleton;
}

export function registerSecurityHandlers(ipcMain: IpcMain): void {
    const vault = getSecretVault();
    const sec = getSecurityManager();

    try {
        if (sec.getPolicy().dataRetention?.autoPruneOnStartup) {
            sec.applyDataRetention({ artifactDir: artifactsBaseDir() });
        }
    } catch {
        // Never fail app startup during retention sweep
    }

    ipcMain.handle('security:getPolicy', async () => sec.getPolicy());
    ipcMain.handle('security:getManagedPolicy', async () => sec.getManagedPolicyStatus());
    ipcMain.handle('security:savePolicy', async (_, patch: Partial<SecurityPolicyConfig>) =>
        sec.savePolicy(patch)
    );
    ipcMain.handle(
        'security:evaluateSso',
        async (
            _,
            claim: { email?: string; issuer?: string; audience?: string; issuedAtMs?: number }
        ) => sec.evaluateSsoIdentity(claim)
    );
    ipcMain.handle('security:isWorkspaceTrusted', async (_, workspaceRoot?: string | null) =>
        sec.isWorkspaceTrusted(workspaceRoot)
    );
    ipcMain.handle(
        'security:setWorkspaceTrusted',
        async (_, params: { workspaceRoot: string; trusted: boolean }) =>
            sec.setWorkspaceTrusted(params.workspaceRoot, params.trusted)
    );
    ipcMain.handle(
        'security:evaluateCommand',
        async (_, params: { command: string; workspaceRoot?: string | null }) =>
            sec.evaluateTerminalCommand(params.command, params.workspaceRoot)
    );
    ipcMain.handle(
        'security:scanInjection',
        async (_, params: { text: string; source?: string; sessionId?: string }) =>
            sec.scanOutputForInjection(params.text, params.source || 'tool_output', params.sessionId)
    );
    ipcMain.handle('security:evaluateBrowserUrl', async (_, url: string) =>
        sec.evaluateBrowserUrl(url)
    );
    ipcMain.handle('security:allowBrowserHost', async (_, hostOrUrl: string) =>
        sec.allowBrowserHost(hostOrUrl)
    );
    ipcMain.handle('security:listAudit', async (_, limit?: number) => sec.listAuditEntries(limit));
    ipcMain.handle('security:verifyAudit', async () => sec.verifyAuditIntegrity());
    ipcMain.handle(
        'security:exportAudit',
        async (
            _,
            params?: { format?: AuditExportFormat; saveViaDialog?: boolean; targetPath?: string; limit?: number }
        ) => {
            const format: AuditExportFormat = params?.format || 'json';
            let targetPath = params?.targetPath;
            if (params?.saveViaDialog && !targetPath) {
                const res = await dialog.showSaveDialog({
                    title: 'Export Shilpi Security Audit Log',
                    defaultPath: `shilpi-audit-${new Date().toISOString().slice(0, 10)}.${format}`,
                    filters: [
                        { name: 'Audit Export', extensions: [format] },
                        { name: 'All Files', extensions: ['*'] },
                    ],
                });
                if (res.canceled || !res.filePath) {
                    return { canceled: true };
                }
                targetPath = res.filePath;
            }
            return {
                canceled: false,
                ...sec.exportAuditLog({
                    format,
                    targetPath,
                    limit: params?.limit,
                }),
            };
        }
    );
    ipcMain.handle(
        'security:applyRetention',
        async (_, params?: { dryRun?: boolean }) =>
            sec.applyDataRetention({
                artifactDir: artifactsBaseDir(),
                dryRun: Boolean(params?.dryRun),
            })
    );
    ipcMain.handle(
        'security:appendAudit',
        async (
            _,
            input: {
                actor: string;
                sessionId?: string;
                workspaceRoot?: string;
                action: string;
                target: string;
                decision: string;
                detail?: string;
            }
        ) => sec.appendAudit(input)
    );

    // OS Keyring Vault
    ipcMain.handle('security:vaultStatus', async () => ({
        keyringAvailable: vault.isOsKeyringAvailable(),
        secrets: vault.listSecretMeta(),
    }));
    ipcMain.handle('security:setSecret', async (_, params: { key: string; value: string }) =>
        vault.setSecret(params.key, params.value)
    );
    ipcMain.handle('security:getAllSecrets', async () => vault.getAllSecrets());
    ipcMain.handle('security:deleteSecret', async (_, key: string) => ({
        ok: vault.deleteSecret(key),
    }));
}
