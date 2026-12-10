import { IpcMain, BrowserWindow } from 'electron'
import { request } from 'http'
import { getRuntimePortsSnapshot } from '../services/daemonLifecycle'
import { safeSendToWindow } from '../utils/safeIpcSend'

let isGenerating = false

export function registerAgentHandlers(
    ipcMain: IpcMain,
    mainWindow: BrowserWindow | null,
    onCancelOverlay?: () => void
): void {
    ipcMain.removeHandler('agent:command')
    ipcMain.handle('agent:command', async (_, text: string) => {
        if (!text || typeof text !== 'string') throw new Error('Invalid command')

        const postData = JSON.stringify({
            message: text
        })

        const options = {
            hostname: '127.0.0.1',
            port: getRuntimePortsSnapshot().backendHttpPort,
            path: '/api/chat',
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(postData)
            }
        }

        const req = request(options, (res) => {
            let buffer = '';
            res.on('data', (chunk) => { buffer += chunk; });
            res.on('end', () => {
                try {
                    const data = JSON.parse(buffer);
                    console.log('Agent API Response:', data.status);
                    // Actual chat updates come via WebSocket sync
                } catch (e) {
                    console.error('Failed to parse API response');
                }
            });
        })

        req.on('error', (error: Error) => {
            console.error('Agent API error:', error)
            safeSendToWindow(mainWindow, 'agent:sync', {
                type: 'error',
                role: 'system',
                text: `Error: ${error.message}. Is the Python backend running?`
            });
        })

        req.write(postData)
        req.end()
    })

    ipcMain.removeAllListeners('agent:cancel')
    ipcMain.on('agent:cancel', () => {
        try {
            onCancelOverlay?.();
        } catch {}
        safeSendToWindow(mainWindow, 'agent:sync', {
            type: 'agent_cancelled',
            role: 'system',
            text: 'Stopped by user.',
        });
        const stopReq = request(
            {
                hostname: '127.0.0.1',
                port: getRuntimePortsSnapshot().backendHttpPort,
                path: '/api/stop',
                method: 'POST',
            },
            (res) => {
                res.resume();
            }
        );
        stopReq.on('error', (err) => {
            console.warn('Cancel stop request failed:', err?.message || err);
        });
        stopReq.end();
    })
}
