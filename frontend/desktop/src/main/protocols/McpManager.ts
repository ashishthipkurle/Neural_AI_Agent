import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { StdioJsonRpcPeer } from './StdioJsonRpcPeer'

// ─── Types ───────────────────────────────────────────────────────────────────

export type McpTransport = 'stdio' | 'http'
export type McpScope = 'global' | 'workspace'

export interface McpServerConfig {
    id: string
    name: string
    scope: McpScope
    workspaceRoot?: string | null
    transport: McpTransport
    command?: string
    args?: string[]
    env?: Record<string, string>
    url?: string
    headers?: Record<string, string>
    enabled: boolean
    createdAt: number
    updatedAt: number
}

export interface McpToolInfo {
    name: string
    description?: string
    inputSchema?: Record<string, any>
}

export interface McpResourceInfo {
    uri: string
    name?: string
    description?: string
    mimeType?: string
}

export interface McpServerStatus {
    serverId: string
    status: 'disconnected' | 'connecting' | 'connected' | 'error'
    serverInfo?: { name?: string; version?: string }
    protocolVersion?: string
    tools: McpToolInfo[]
    resources: McpResourceInfo[]
    latencyMs?: number
    error?: string
}

export type McpServerWithStatus = McpServerConfig & {
    runtime: McpServerStatus
}

// ─── HTTP MCP Transport ──────────────────────────────────────────────────────

class HttpMcpConnection {
    private nextId = 1
    private sessionId: string | null = null

    constructor(
        private readonly url: string,
        private readonly headers?: Record<string, string>
    ) {}

    async request(method: string, params?: Record<string, any>, timeoutMs = 15000): Promise<any> {
        const id = this.nextId++
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), timeoutMs)
        try {
            const hdrs: Record<string, string> = {
                'Content-Type': 'application/json',
                Accept: 'application/json, text/event-stream',
                ...(this.headers || {}),
            }
            if (this.sessionId) hdrs['Mcp-Session-Id'] = this.sessionId

            const res = await fetch(this.url, {
                method: 'POST',
                headers: hdrs,
                body: JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? {} }),
                signal: ctrl.signal,
            })
            const sid = res.headers.get('mcp-session-id')
            if (sid) this.sessionId = sid
            if (!res.ok) {
                const txt = await res.text().catch(() => '')
                throw new Error(txt || `HTTP ${res.status}`)
            }
            const ctype = res.headers.get('content-type') || ''
            const rawText = await res.text()
            if (ctype.includes('text/event-stream')) {
                const parsed = parseSseJsonRpcResponse(rawText, id)
                if (!parsed) throw new Error(`No matching JSON-RPC result in SSE stream for "${method}"`)
                if (parsed.error) throw new Error(parsed.error.message || JSON.stringify(parsed.error))
                return parsed.result
            }
            const parsed = JSON.parse(rawText)
            if (parsed.error) throw new Error(parsed.error.message || JSON.stringify(parsed.error))
            return parsed.result
        } finally {
            clearTimeout(timer)
        }
    }

    async notify(method: string, params?: Record<string, any>): Promise<void> {
        try {
            const hdrs: Record<string, string> = {
                'Content-Type': 'application/json',
                ...(this.headers || {}),
            }
            if (this.sessionId) hdrs['Mcp-Session-Id'] = this.sessionId
            await fetch(this.url, {
                method: 'POST',
                headers: hdrs,
                body: JSON.stringify({ jsonrpc: '2.0', method, params: params ?? {} }),
            })
        } catch {
            // Best effort
        }
    }
}

export function parseSseJsonRpcResponse(sseText: string, expectedId?: number | string): any | null {
    const blocks = sseText.split(/\r?\n\r?\n/)
    let fallbackMsg: any = null
    for (const block of blocks) {
        const dataLines = block
            .split(/\r?\n/)
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trim())
        if (dataLines.length === 0) continue
        try {
            const msg = JSON.parse(dataLines.join('\n'))
            if (expectedId !== undefined && msg?.id === expectedId) return msg
            if (msg?.result !== undefined || msg?.error !== undefined) fallbackMsg = msg
        } catch {
            // ignore invalid block
        }
    }
    return fallbackMsg
}

// ─── McpManager ──────────────────────────────────────────────────────────────

export class McpManager {
    private readonly configPath: string
    private readonly stdioConns = new Map<string, StdioJsonRpcPeer>()
    private readonly httpConns = new Map<string, HttpMcpConnection>()
    private readonly statuses = new Map<string, McpServerStatus>()

    constructor(baseDir: string) {
        fs.mkdirSync(baseDir, { recursive: true })
        this.configPath = path.join(baseDir, 'mcp-servers.json')
    }

    private readAllServers(): McpServerConfig[] {
        try {
            if (!fs.existsSync(this.configPath)) return []
            const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf-8'))
            return Array.isArray(parsed?.servers) ? parsed.servers : []
        } catch {
            return []
        }
    }

    private writeAllServers(servers: McpServerConfig[]): void {
        fs.mkdirSync(path.dirname(this.configPath), { recursive: true })
        fs.writeFileSync(this.configPath, JSON.stringify({ servers }, null, 2), 'utf-8')
    }

    private matchesWorkspace(srv: McpServerConfig, workspaceRoot?: string | null): boolean {
        if (srv.scope === 'global') return true
        if (!workspaceRoot || !srv.workspaceRoot) return false
        return (
            path.resolve(srv.workspaceRoot).toLowerCase() ===
            path.resolve(workspaceRoot).toLowerCase()
        )
    }

    listServers(workspaceRoot?: string | null): McpServerWithStatus[] {
        const all = this.readAllServers()
        const visible = workspaceRoot === undefined
            ? all
            : all.filter((s) => this.matchesWorkspace(s, workspaceRoot))

        return visible.map((s) => ({
            ...s,
            runtime: this.statuses.get(s.id) || {
                serverId: s.id,
                status: 'disconnected',
                tools: [],
                resources: [],
            },
        }))
    }

    saveServer(input: {
        id?: string
        name: string
        scope: McpScope
        workspaceRoot?: string | null
        transport: McpTransport
        command?: string
        args?: string[]
        env?: Record<string, string>
        url?: string
        headers?: Record<string, string>
        enabled?: boolean
    }): McpServerConfig {
        const all = this.readAllServers()
        const now = Date.now()
        const existing = input.id ? all.find((s) => s.id === input.id) : undefined
        const entry: McpServerConfig = {
            id: input.id || `mcp-${crypto.randomUUID().slice(0, 8)}`,
            name: input.name.trim() || 'MCP Server',
            scope: input.scope || 'global',
            workspaceRoot: input.scope === 'workspace' ? input.workspaceRoot || null : null,
            transport: input.transport,
            command: input.transport === 'stdio' ? (input.command || '').trim() : undefined,
            args: input.transport === 'stdio' ? (input.args || []).filter(Boolean) : undefined,
            env: input.transport === 'stdio' ? input.env || {} : undefined,
            url: input.transport === 'http' ? (input.url || '').trim() : undefined,
            headers: input.transport === 'http' ? input.headers || {} : undefined,
            enabled: input.enabled ?? existing?.enabled ?? true,
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
        }

        const next = existing
            ? all.map((s) => (s.id === entry.id ? entry : s))
            : [...all, entry]
        this.writeAllServers(next)

        // Reset runtime connection if config changed
        this.disconnectServer(entry.id)
        return entry
    }

    toggleServer(id: string, enabled: boolean): McpServerConfig | null {
        const all = this.readAllServers()
        let updated: McpServerConfig | null = null
        const next = all.map((s) => {
            if (s.id !== id) return s
            updated = { ...s, enabled: Boolean(enabled), updatedAt: Date.now() }
            return updated
        })
        if (!updated) return null
        this.writeAllServers(next)
        if (!enabled) this.disconnectServer(id)
        return updated
    }

    deleteServer(id: string): void {
        this.disconnectServer(id)
        this.statuses.delete(id)
        const all = this.readAllServers().filter((s) => s.id !== id)
        this.writeAllServers(all)
    }

    async connectServer(id: string, workspaceRoot?: string | null): Promise<McpServerStatus> {
        const srv = this.readAllServers().find((s) => s.id === id)
        if (!srv) {
            return {
                serverId: id,
                status: 'error',
                tools: [],
                resources: [],
                error: 'MCP server configuration not found',
            }
        }

        this.disconnectServer(id)
        this.statuses.set(id, { serverId: id, status: 'connecting', tools: [], resources: [] })

        const t0 = Date.now()
        try {
            let initRes: any
            let toolsRes: any
            let resourcesRes: any = { resources: [] }

            if (srv.transport === 'stdio') {
                if (!srv.command) throw new Error('Missing stdio command')
                const conn = new StdioJsonRpcPeer({
                    command: srv.command,
                    args: srv.args || [],
                    env: srv.env,
                    cwd: srv.workspaceRoot || workspaceRoot || undefined,
                    label: `MCP(${srv.name})`,
                    onDisconnect: (errMsg) => {
                        this.stdioConns.delete(id)
                        if (errMsg) {
                            this.statuses.set(id, {
                                serverId: id,
                                status: 'error',
                                tools: [],
                                resources: [],
                                error: errMsg,
                            })
                        } else {
                            this.statuses.set(id, {
                                serverId: id,
                                status: 'disconnected',
                                tools: [],
                                resources: [],
                            })
                        }
                    },
                })
                this.stdioConns.set(id, conn)
                await conn.start()

                initRes = await conn.request('initialize', {
                    protocolVersion: '2024-11-05',
                    capabilities: { tools: {}, resources: {} },
                    clientInfo: { name: 'Shilpi-IDE', version: '1.0.0' },
                })
                conn.notify('notifications/initialized', {})
                toolsRes = await conn.request('tools/list', {}).catch(() => ({ tools: [] }))
                resourcesRes = await conn.request('resources/list', {}).catch(() => ({ resources: [] }))
            } else {
                if (!srv.url) throw new Error('Missing HTTP MCP URL')
                const conn = new HttpMcpConnection(srv.url, srv.headers)
                this.httpConns.set(id, conn)
                initRes = await conn.request('initialize', {
                    protocolVersion: '2024-11-05',
                    capabilities: { tools: {}, resources: {} },
                    clientInfo: { name: 'Shilpi-IDE', version: '1.0.0' },
                })
                await conn.notify('notifications/initialized', {})
                toolsRes = await conn.request('tools/list', {}).catch(() => ({ tools: [] }))
                resourcesRes = await conn.request('resources/list', {}).catch(() => ({ resources: [] }))
            }

            const status: McpServerStatus = {
                serverId: id,
                status: 'connected',
                protocolVersion: initRes?.protocolVersion,
                serverInfo: initRes?.serverInfo,
                tools: Array.isArray(toolsRes?.tools)
                    ? toolsRes.tools.map((t: any) => ({
                          name: String(t.name),
                          description: t.description ? String(t.description) : undefined,
                          inputSchema: t.inputSchema,
                      }))
                    : [],
                resources: Array.isArray(resourcesRes?.resources)
                    ? resourcesRes.resources.map((r: any) => ({
                          uri: String(r.uri),
                          name: r.name ? String(r.name) : undefined,
                          description: r.description ? String(r.description) : undefined,
                          mimeType: r.mimeType ? String(r.mimeType) : undefined,
                      }))
                    : [],
                latencyMs: Math.max(1, Date.now() - t0),
            }
            this.statuses.set(id, status)
            return status
        } catch (err: any) {
            this.disconnectServer(id)
            const errStatus: McpServerStatus = {
                serverId: id,
                status: 'error',
                tools: [],
                resources: [],
                latencyMs: Math.max(1, Date.now() - t0),
                error: err?.message || String(err),
            }
            this.statuses.set(id, errStatus)
            return errStatus
        }
    }

    async callTool(
        serverId: string,
        toolName: string,
        args: Record<string, any> = {},
        workspaceRoot?: string | null
    ): Promise<any> {
        let conn: StdioJsonRpcPeer | HttpMcpConnection | undefined =
            this.stdioConns.get(serverId) || this.httpConns.get(serverId)
        if (!conn) {
            const status = await this.connectServer(serverId, workspaceRoot)
            if (status.status !== 'connected') {
                throw new Error(status.error || `Could not connect MCP server ${serverId}`)
            }
            conn = this.stdioConns.get(serverId) || this.httpConns.get(serverId)
        }
        if (!conn) throw new Error(`MCP server ${serverId} unavailable`)
        return conn.request('tools/call', { name: toolName, arguments: args }, 30000)
    }

    disconnectServer(id: string): void {
        const stdio = this.stdioConns.get(id)
        if (stdio) {
            stdio.dispose()
            this.stdioConns.delete(id)
        }
        this.httpConns.delete(id)
        if (this.statuses.has(id)) {
            this.statuses.set(id, {
                serverId: id,
                status: 'disconnected',
                tools: [],
                resources: [],
            })
        }
    }

    stopAll(): void {
        for (const id of Array.from(this.stdioConns.keys())) {
            this.disconnectServer(id)
        }
        this.httpConns.clear()
    }

    getEnabledServers(workspaceRoot?: string | null): McpServerConfig[] {
        return this.readAllServers().filter(
            (s) => s.enabled && this.matchesWorkspace(s, workspaceRoot)
        )
    }

    /** Convert enabled MCP servers into OpenCode SDK `config.mcp` format */
    toOpencodeMcpConfig(workspaceRoot?: string | null): Record<string, any> {
        const out: Record<string, any> = {}
        for (const srv of this.getEnabledServers(workspaceRoot)) {
            const key = srv.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '_') || srv.id
            if (srv.transport === 'stdio' && srv.command) {
                out[key] = {
                    type: 'local',
                    command: [srv.command, ...(srv.args || [])],
                    environment: srv.env && Object.keys(srv.env).length > 0 ? srv.env : undefined,
                }
            } else if (srv.transport === 'http' && srv.url) {
                out[key] = {
                    type: 'remote',
                    url: srv.url,
                    enabled: true,
                    headers: srv.headers && Object.keys(srv.headers).length > 0 ? srv.headers : undefined,
                }
            }
        }
        return out
    }
}
