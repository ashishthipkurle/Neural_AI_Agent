import { IpcMain, BrowserWindow } from 'electron'
import { safeSendToWindow } from '../utils/safeIpcSend'
import {
    type CustomOpencodeProvider,
    type OpencodeProviderSettings,
    type OpencodeRunPayload,
    stopOpencodeServer,
} from './OpencodeProcessManager'
import {
    handleOpencodeAbort,
    handleOpencodeCacheMetrics,
    handleOpencodeGetStatus,
    handleOpencodeListModels,
    handleOpencodePermissionDecision,
    handleOpencodePrewarm,
    handleOpencodeRun,
    handleOpencodeSetConfig,
} from './OpencodeHandlers'

export type { CustomOpencodeProvider, OpencodeProviderSettings, OpencodeRunPayload }
export { stopOpencodeServer }

export function registerOpencodeHandlers(ipcMain: IpcMain, mainWindow: BrowserWindow | null): void {
    const emitEvent = (payload: Record<string, unknown>) => {
        safeSendToWindow(mainWindow, 'opencode:event', payload)
    }

    ipcMain.removeHandler('opencode:setConfig')
    ipcMain.handle('opencode:setConfig', async (_, partial: Partial<OpencodeProviderSettings> & { __explicitReplace?: boolean }) =>
        handleOpencodeSetConfig(partial)
    )

    ipcMain.removeHandler('opencode:getStatus')
    ipcMain.handle('opencode:getStatus', async () => handleOpencodeGetStatus())

    ipcMain.removeHandler('opencode:models')
    ipcMain.handle('opencode:models', async (_, partial?: Partial<OpencodeProviderSettings>) =>
        handleOpencodeListModels(partial)
    )

    ipcMain.removeHandler('opencode:abort')
    ipcMain.handle('opencode:abort', async (_, runId: string) => handleOpencodeAbort(runId))

    ipcMain.removeHandler('opencode:permissionDecision')
    ipcMain.handle('opencode:permissionDecision', async (_, approvalId: string, decision: 'approved' | 'denied' | 'auto_approve') =>
        handleOpencodePermissionDecision(approvalId, decision)
    )

    ipcMain.removeHandler('opencode:cacheMetrics')
    ipcMain.handle(
        'opencode:cacheMetrics',
        async (_, filter?: { sessionId?: string; taskId?: string; limit?: number }) =>
            handleOpencodeCacheMetrics(filter)
    )

    ipcMain.removeHandler('opencode:prewarm')
    ipcMain.handle(
        'opencode:prewarm',
        async (
            _,
            payload?: { workspaceRoot?: string | null; modelName?: string; provider?: string; chatSessionId?: string }
        ) => handleOpencodePrewarm(payload)
    )

    ipcMain.removeHandler('opencode:run')
    ipcMain.handle('opencode:run', async (_, payload: OpencodeRunPayload) =>
        handleOpencodeRun(payload, emitEvent)
    )
}
