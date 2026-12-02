import * as pty from 'node-pty'
import os from 'os'
import fs from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'

export interface AvailableShell {
    id: string
    name: string
    path: string
}

export function detectAvailableShells(): AvailableShell[] {
    const isWin = os.platform() === 'win32'
    const shells: AvailableShell[] = []

    if (isWin) {
        shells.push({ id: 'powershell', name: 'PowerShell', path: 'powershell.exe' })
        shells.push({ id: 'cmd', name: 'Command Prompt', path: 'cmd.exe' })

        const gitBashPaths = [
            'C:\\Program Files\\Git\\bin\\bash.exe',
            'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
            path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Git', 'bin', 'bash.exe')
        ]
        for (const p of gitBashPaths) {
            if (fs.existsSync(p)) {
                shells.push({ id: 'git-bash', name: 'Git Bash', path: p })
                break
            }
        }

        const wslPath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wsl.exe')
        if (fs.existsSync(wslPath)) {
            shells.push({ id: 'wsl', name: 'WSL (Linux)', path: wslPath })
        }
    } else {
        const defaultShell = process.env.SHELL || '/bin/bash'
        shells.push({ id: 'default', name: path.basename(defaultShell), path: defaultShell })
        if (fs.existsSync('/bin/zsh')) shells.push({ id: 'zsh', name: 'Zsh', path: '/bin/zsh' })
        if (fs.existsSync('/bin/bash')) shells.push({ id: 'bash', name: 'Bash', path: '/bin/bash' })
    }

    return shells
}

interface TerminalSession {
    id: string
    pty: pty.IPty
    shell: string
    pendingChunks: string[]
}

export class PtyManager {
    private sessions: Map<string, TerminalSession> = new Map()
    private dataListeners: Map<string, (data: string) => void> = new Map()
    private exitListeners: Map<string, (code: number) => void> = new Map()

    create(shell: string = 'powershell', id?: string, cwd?: string): string {
        const sessionId = id || randomUUID()
        // If rebuilding/reusing same ID, dispose cleanly first
        if (this.sessions.has(sessionId)) {
            this.dispose(sessionId)
        }
        const projectsFallback = 'D:\\All Projects'
        const workingDir =
            (cwd && fs.existsSync(cwd))
                ? cwd
                : fs.existsSync(projectsFallback)
                ? projectsFallback
                : os.homedir()
        const isWin = os.platform() === 'win32'

        let shellPath = 'powershell.exe'
        let shellArgs: string[] = []

        if (isWin) {
            if (shell === 'cmd') {
                shellPath = 'cmd.exe'
                shellArgs = ['/K']
            } else if (shell === 'git-bash' || shell === 'bash') {
                const gitBashPaths = [
                    'C:\\Program Files\\Git\\bin\\bash.exe',
                    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
                    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Git', 'bin', 'bash.exe')
                ]
                const found = gitBashPaths.find(p => fs.existsSync(p))
                shellPath = found || 'bash.exe'
                shellArgs = ['--login', '-i']
            } else if (shell === 'wsl') {
                shellPath = 'wsl.exe'
                shellArgs = []
            } else {
                shellPath = 'powershell.exe'
                shellArgs = ['-NoLogo', '-NoExit', '-ExecutionPolicy', 'Bypass']
            }
        } else {
            shellPath = shell === 'zsh' && fs.existsSync('/bin/zsh')
                ? '/bin/zsh'
                : (process.env.SHELL || '/bin/bash')
            shellArgs = ['-l']
        }

        const ptyProcess = pty.spawn(shellPath, shellArgs, {
            name: 'xterm-256color',
            cols: 80,
            rows: 24,
            cwd: workingDir,
            env: {
                ...process.env,
                TERM: 'xterm-256color',
                TERM_PROGRAM: 'Shilpi',
                SHILPI_SHELL_INTEGRATION: '1',
                PYTHONUNBUFFERED: '1',
                PYTHONIOENCODING: 'utf-8',
                FORCE_COLOR: '1',
                WERKZEUG_RUN_MAIN: 'true'
            },
            useConpty: false
        })

        const session: TerminalSession = { id: sessionId, pty: ptyProcess, shell, pendingChunks: [] }
        this.sessions.set(sessionId, session)

        ptyProcess.onData((data) => {
            const listener = this.dataListeners.get(sessionId)
            if (listener) {
                listener(data)
            } else if (session.pendingChunks.length < 200) {
                session.pendingChunks.push(data)
            }
        })

        ptyProcess.onExit(({ exitCode }) => {
            const listener = this.exitListeners.get(sessionId)
            if (listener) listener(exitCode)
            this.sessions.delete(sessionId)
        })

        return sessionId
    }

    write(id: string, data: string): void {
        this.sessions.get(id)?.pty.write(data)
    }

    resize(id: string, cols: number, rows: number): void {
        this.sessions.get(id)?.pty.resize(cols, rows)
    }

    dispose(id: string): void {
        const session = this.sessions.get(id)
        if (session) {
            try {
                session.pty.kill()
            } catch (e) {
                console.error('Error killing PTY:', e)
            }
            this.sessions.delete(id)
            this.dataListeners.delete(id)
            this.exitListeners.delete(id)
        }
    }

    disposeAll(): void {
        for (const [id] of this.sessions) {
            this.dispose(id)
        }
    }

    listIds(): string[] {
        return Array.from(this.sessions.keys())
    }

    onData(id: string, callback: (data: string) => void): void {
        this.dataListeners.set(id, callback)
        const session = this.sessions.get(id)
        if (session && session.pendingChunks.length > 0) {
            const buffered = session.pendingChunks.splice(0, session.pendingChunks.length)
            for (const chunk of buffered) {
                callback(chunk)
            }
        }
    }

    onExit(id: string, callback: (code: number) => void): void {
        this.exitListeners.set(id, callback)
    }
}
