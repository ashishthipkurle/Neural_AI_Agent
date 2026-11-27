import { IpcMain, BrowserWindow } from 'electron'
import { PtyManager, detectAvailableShells } from '../pty/ptyManager'

export function registerTerminalHandlers(
    ipcMain: IpcMain,
    ptyManager: PtyManager,
    mainWindow: BrowserWindow | null
): void {
    ipcMain.removeHandler('terminal:availableShells')
    ipcMain.handle('terminal:availableShells', async () => {
        return detectAvailableShells()
    })

    ipcMain.removeHandler('terminal:create')
    ipcMain.handle('terminal:create', async (_, options: { id: string; shell: string; cwd?: string } | string) => {
        let shell = 'powershell'
        let id: string | undefined
        let cwd: string | undefined

        if (typeof options === 'string') {
            shell = options
        } else {
            shell = options.shell || 'powershell'
            id = options.id
            cwd = options.cwd
        }

        const sessionId = ptyManager.create(shell, id, cwd)

        ptyManager.onData(sessionId, (data: string) => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('terminal:data', sessionId, data)
            }
        })

        ptyManager.onExit(sessionId, (code: number) => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('terminal:exit', sessionId, code)
            }
        })

        return sessionId
    })

    ipcMain.removeAllListeners('terminal:input')
    ipcMain.on('terminal:input', (_, data: { id: string; data: string } | string, legacyData?: string) => {
        let id: string
        let inputData: string

        if (typeof data === 'string' && typeof legacyData === 'string') {
            id = data
            inputData = legacyData
        } else if (typeof data === 'object') {
            id = data.id
            inputData = data.data
        } else {
            return
        }

        ptyManager.write(id, inputData)
    })

    ipcMain.removeAllListeners('terminal:write')
    ipcMain.on('terminal:write', (_, id: string, data: string) => {
        if (typeof id === 'string' && typeof data === 'string') {
            ptyManager.write(id, data)
        }
    })

    ipcMain.removeAllListeners('terminal:resize')
    ipcMain.on('terminal:resize', (_, id: string, cols: number, rows: number) => {
        if (typeof id === 'string' && cols > 0 && rows > 0) {
            ptyManager.resize(id, cols, rows)
        }
    })

    ipcMain.removeAllListeners('terminal:dispose')
    ipcMain.on('terminal:dispose', (_, id: string) => {
        if (typeof id === 'string') {
            ptyManager.dispose(id)
        }
    })

    ipcMain.removeHandler('terminal:kill')
    ipcMain.handle('terminal:kill', async (_, id: string) => {
        if (typeof id === 'string') {
            ptyManager.dispose(id)
            return { success: true }
        }
        return { success: false }
    })

    ipcMain.removeHandler('terminal:list')
    ipcMain.handle('terminal:list', async () => {
        return ptyManager.listIds()
    })
}
