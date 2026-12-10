import { ChildProcess, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

interface PendingRpc {
    resolve: (val: any) => void
    reject: (err: Error) => void
    timer: NodeJS.Timeout
}

export interface StdioJsonRpcOptions {
    command: string
    args?: string[]
    env?: Record<string, string>
    cwd?: string
    onNotification?: (method: string, params: any) => void
    onRequest?: (method: string, params: any) => Promise<any>
    onDisconnect?: (err?: string) => void
    label?: string
}

/**
 * Shared bidirectional JSON-RPC 2.0 over stdio peer for MCP and ACP child processes.
 * Supports newline-delimited JSON-RPC as well as Content-Length framed messages.
 */
export class StdioJsonRpcPeer {
    private proc: ChildProcess | null = null
    private nextId = 1
    private pending = new Map<number | string, PendingRpc>()
    private buffer = ''
    private stderrTail: string[] = []
    public closed = false

    constructor(private readonly opts: StdioJsonRpcOptions) {}

    async start(): Promise<void> {
        const mergedEnv: Record<string, string> = {}
        for (const [k, v] of Object.entries(process.env)) {
            if (typeof v === 'string') mergedEnv[k] = v
        }
        if (this.opts.env) {
            for (const [k, v] of Object.entries(this.opts.env)) {
                if (typeof v === 'string') mergedEnv[k] = v
            }
        }

        const isWin = process.platform === 'win32'
        this.proc = spawn(this.opts.command, this.opts.args || [], {
            cwd: this.opts.cwd && fs.existsSync(this.opts.cwd) ? this.opts.cwd : undefined,
            env: mergedEnv,
            stdio: ['pipe', 'pipe', 'pipe'],
            shell: isWin && !path.isAbsolute(this.opts.command),
            windowsHide: true,
        })

        this.proc.stdout?.setEncoding('utf-8')
        this.proc.stdout?.on('data', (chunk: string) => this.handleStdoutChunk(chunk))

        this.proc.stderr?.setEncoding('utf-8')
        this.proc.stderr?.on('data', (chunk: string) => {
            const lines = chunk.split(/\r?\n/).filter(Boolean)
            this.stderrTail.push(...lines)
            if (this.stderrTail.length > 25) {
                this.stderrTail = this.stderrTail.slice(-25)
            }
        })

        this.proc.on('error', (err) => {
            this.closed = true
            this.rejectAll(err)
            this.opts.onDisconnect?.(err.message)
        })

        this.proc.on('exit', (code, signal) => {
            this.closed = true
            const detail =
                this.stderrTail.slice(-3).join(' | ') ||
                `${this.opts.label || 'RPC'} exited (code=${code ?? 'null'}, signal=${signal ?? 'none'})`
            this.rejectAll(new Error(detail))
            this.opts.onDisconnect?.(code === 0 ? undefined : detail)
        })
    }

    private handleStdoutChunk(chunk: string): void {
        this.buffer += chunk
        while (true) {
            if (/^Content-Length:\s*\d+/i.test(this.buffer)) {
                const headerEnd = this.buffer.indexOf('\r\n\r\n')
                if (headerEnd < 0) break
                const header = this.buffer.slice(0, headerEnd)
                const lenMatch = header.match(/Content-Length:\s*(\d+)/i)
                const len = lenMatch ? Number(lenMatch[1]) : 0
                const totalNeeded = headerEnd + 4 + len
                if (Buffer.byteLength(this.buffer, 'utf-8') < totalNeeded) break
                const body = this.buffer.slice(headerEnd + 4, headerEnd + 4 + len)
                this.buffer = this.buffer.slice(headerEnd + 4 + len)
                this.dispatchRawMessage(body)
                continue
            }

            const nlIdx = this.buffer.indexOf('\n')
            if (nlIdx < 0) break
            const line = this.buffer.slice(0, nlIdx).trim()
            this.buffer = this.buffer.slice(nlIdx + 1)
            if (!line) continue
            this.dispatchRawMessage(line)
        }
    }

    private dispatchRawMessage(raw: string): void {
        let msg: any
        try {
            msg = JSON.parse(raw)
        } catch {
            return
        }
        if (!msg || typeof msg !== 'object') return

        const hasId = msg.id !== undefined && msg.id !== null

        // Response to an outgoing request
        if (hasId && !msg.method && (msg.result !== undefined || msg.error !== undefined)) {
            const pending = this.pending.get(msg.id)
            if (!pending) return
            clearTimeout(pending.timer)
            this.pending.delete(msg.id)
            if (msg.error) {
                pending.reject(new Error(msg.error.message || JSON.stringify(msg.error)))
            } else {
                pending.resolve(msg.result)
            }
            return
        }

        // Incoming bidirectional request from child process
        if (hasId && typeof msg.method === 'string') {
            if (!this.opts.onRequest) {
                this.sendRaw({
                    jsonrpc: '2.0',
                    id: msg.id,
                    error: { code: -32601, message: `Method not implemented: ${msg.method}` },
                })
                return
            }
            Promise.resolve(this.opts.onRequest(msg.method, msg.params ?? {}))
                .then((result) => {
                    this.sendRaw({ jsonrpc: '2.0', id: msg.id, result: result ?? null })
                })
                .catch((err: any) => {
                    this.sendRaw({
                        jsonrpc: '2.0',
                        id: msg.id,
                        error: { code: -32000, message: err?.message || String(err) },
                    })
                })
            return
        }

        // Incoming notification
        if (typeof msg.method === 'string') {
            this.opts.onNotification?.(msg.method, msg.params ?? {})
        }
    }

    private sendRaw(obj: Record<string, any>): void {
        if (!this.proc?.stdin || this.closed) return
        try {
            this.proc.stdin.write(JSON.stringify(obj) + '\n', 'utf-8')
        } catch {
            // ignore broken pipe on shutdown
        }
    }

    private rejectAll(err: Error): void {
        for (const [, pending] of this.pending) {
            clearTimeout(pending.timer)
            pending.reject(err)
        }
        this.pending.clear()
    }

    request(method: string, params?: Record<string, any>, timeoutMs = 15000): Promise<any> {
        if (!this.proc?.stdin || this.closed) {
            return Promise.reject(new Error(`${this.opts.label || 'RPC'} process is not running`))
        }
        const id = this.nextId++
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id)
                reject(new Error(`${this.opts.label || 'RPC'} request "${method}" timed out after ${timeoutMs}ms`))
            }, timeoutMs)
            this.pending.set(id, { resolve, reject, timer })
            try {
                this.proc!.stdin!.write(
                    JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? {} }) + '\n',
                    'utf-8'
                )
            } catch (err: any) {
                clearTimeout(timer)
                this.pending.delete(id)
                reject(err instanceof Error ? err : new Error(String(err)))
            }
        })
    }

    notify(method: string, params?: Record<string, any>): void {
        this.sendRaw({ jsonrpc: '2.0', method, params: params ?? {} })
    }

    dispose(): void {
        this.closed = true
        this.rejectAll(new Error(`${this.opts.label || 'RPC'} disconnected`))
        if (this.proc && !this.proc.killed) {
            try {
                this.proc.kill()
            } catch {
                // ignore kill error
            }
        }
        this.proc = null
    }
}
