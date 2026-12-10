import { ChildProcess, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { computeUnifiedDiffAndStats } from '../utils/diffUtils'
import { StdioJsonRpcPeer } from './StdioJsonRpcPeer'

// ─── Types ───────────────────────────────────────────────────────────────────

export interface AcpAgentConfig {
    id: string
    name: string
    description?: string
    command: string
    args: string[]
    env?: Record<string, string>
    enabled: boolean
    createdAt: number
    updatedAt: number
}

export interface AcpTestResult {
    ok: boolean
    latencyMs: number
    protocolVersion?: number | string
    agentInfo?: { name?: string; title?: string; version?: string }
    agentCapabilities?: Record<string, any>
    error?: string
}

export interface AcpRunPayload {
    runId: string
    agentId: string
    instruction: string
    chatSessionKey?: string
    workspaceRoot?: string | null
    activeFile?: string | null
    openFiles?: Array<{ path: string; content: string; isDirty?: boolean }>
    contextFiles?: Array<{ name: string; path: string; content?: string }>
    mcpServers?: Array<{ name: string; command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string> }>
    askBeforeEditing?: boolean
    autoApproveCommands?: boolean
    securityHooks?: {
        isPathAllowed?: (targetPath: string, rootDir: string) => boolean
        evaluateCommand?: (cmd: string, rootDir: string) => { decision: 'allow' | 'ask' | 'deny'; reason: string }
        getSandboxEnv?: (env: Record<string, string | undefined>) => Record<string, string>
        scanOutput?: (text: string, source: string) => { detected: boolean; sanitizedText: string }
        appendAudit?: (entry: { actor: string; action: string; target: string; decision: string; detail?: string }) => void
    }
}

export interface AcpRunResult {
    ok: boolean
    aborted?: boolean
    error?: string
}

export const ACP_AGENT_PRESETS: Array<{
    name: string
    description: string
    command: string
    args: string[]
}> = [
    {
        name: 'Shilpi Daemon (ACP)',
        description: 'Run Shilpi backend over standard ACP stdio JSON-RPC',
        command: 'python',
        args: ['-m', 'agent.acp_server'],
    },
    {
        name: 'Gemini CLI (ACP)',
        description: 'Google Gemini CLI agent via --experimental-acp',
        command: 'gemini',
        args: ['--experimental-acp'],
    },
    {
        name: 'Goose (ACP)',
        description: 'Block Goose open-source coding agent via ACP stdio',
        command: 'goose',
        args: ['acp'],
    },
]

interface AcpSessionState {
    peer: StdioJsonRpcPeer
    agentId: string
    workspaceRoot: string
    acpSessionId: string
}

interface ManagedTerminal {
    proc: ChildProcess
    output: string
    exitCode: number | null
    exited: boolean
    waiters: Array<(res: { exitCode: number | null }) => void>
}

// ─── AcpManager ──────────────────────────────────────────────────────────────

function findShilpiAgentRoot(): string | null {
    const candidates = [
        process.cwd(),
        path.resolve(process.cwd(), '..'),
        path.resolve(__dirname, '../..'),
        path.resolve(__dirname, '../../..'),
        path.resolve(__dirname, '../../../..'),
        path.resolve(__dirname, '../../../../..'),
    ]
    for (const cand of candidates) {
        try {
            if (fs.existsSync(path.join(cand, 'agent', 'acp_server.py'))) {
                return cand
            }
        } catch {
            // ignore
        }
    }
    return null
}

function buildAcpAgentEnv(cfg: AcpAgentConfig): Record<string, string> {
    const env: Record<string, string> = { ...(cfg.env || {}) }
    if ((cfg.args || []).some((a) => a.includes('agent.acp_server'))) {
        const agentRoot = findShilpiAgentRoot()
        if (agentRoot) {
            const existing = env.PYTHONPATH || process.env.PYTHONPATH || ''
            env.PYTHONPATH = existing ? `${agentRoot}${path.delimiter}${existing}` : agentRoot
        }
    }
    return env
}

export class AcpManager {
    private readonly configPath: string
    private readonly sessions = new Map<string, AcpSessionState>()
    private readonly activeRuns = new Map<
        string,
        {
            sessionKey: string
            acpSessionId: string
            aborted: boolean
            peer: StdioJsonRpcPeer
        }
    >()
    private readonly pendingPermissions = new Map<
        string,
        {
            resolve: (decision: 'approved' | 'denied' | 'auto_approve') => void
        }
    >()
    private readonly autoApprovedKeys = new Set<string>()
    private readonly managedTerminals = new Map<string, ManagedTerminal>()

    constructor(baseDir: string) {
        fs.mkdirSync(baseDir, { recursive: true })
        this.configPath = path.join(baseDir, 'acp-agents.json')
    }

    private readAllAgents(): AcpAgentConfig[] {
        try {
            if (!fs.existsSync(this.configPath)) return []
            const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf-8'))
            return Array.isArray(parsed?.agents) ? parsed.agents : []
        } catch {
            return []
        }
    }

    private writeAllAgents(agents: AcpAgentConfig[]): void {
        fs.mkdirSync(path.dirname(this.configPath), { recursive: true })
        fs.writeFileSync(this.configPath, JSON.stringify({ agents }, null, 2), 'utf-8')
    }

    listAgents(): AcpAgentConfig[] {
        return this.readAllAgents()
    }

    saveAgent(input: {
        id?: string
        name: string
        description?: string
        command: string
        args?: string[]
        env?: Record<string, string>
        enabled?: boolean
    }): AcpAgentConfig {
        const all = this.readAllAgents()
        const now = Date.now()
        const existing = input.id ? all.find((a) => a.id === input.id) : undefined
        const entry: AcpAgentConfig = {
            id: input.id || `acp-${crypto.randomUUID().slice(0, 8)}`,
            name: input.name.trim() || 'ACP Agent',
            description: input.description?.trim() || undefined,
            command: input.command.trim(),
            args: (input.args || []).filter(Boolean),
            env: input.env || {},
            enabled: input.enabled ?? existing?.enabled ?? true,
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
        }
        const next = existing
            ? all.map((a) => (a.id === entry.id ? entry : a))
            : [...all, entry]
        this.writeAllAgents(next)
        this.disposeAgentSessions(entry.id)
        return entry
    }

    toggleAgent(id: string, enabled: boolean): AcpAgentConfig | null {
        const all = this.readAllAgents()
        let updated: AcpAgentConfig | null = null
        const next = all.map((a) => {
            if (a.id !== id) return a
            updated = { ...a, enabled: Boolean(enabled), updatedAt: Date.now() }
            return updated
        })
        if (!updated) return null
        this.writeAllAgents(next)
        if (!enabled) this.disposeAgentSessions(id)
        return updated
    }

    deleteAgent(id: string): void {
        this.disposeAgentSessions(id)
        this.writeAllAgents(this.readAllAgents().filter((a) => a.id !== id))
    }

    resolvePermission(approvalId: string, decision: 'approved' | 'denied' | 'auto_approve'): boolean {
        const pending = this.pendingPermissions.get(approvalId)
        if (!pending) return false
        this.pendingPermissions.delete(approvalId)
        pending.resolve(decision)
        return true
    }

    cancelRun(runId: string): boolean {
        const run = this.activeRuns.get(runId)
        if (!run) return false
        run.aborted = true
        run.peer.notify('session/cancel', { sessionId: run.acpSessionId })
        for (const [id, pending] of Array.from(this.pendingPermissions.entries())) {
            this.pendingPermissions.delete(id)
            pending.resolve('denied')
        }
        return true
    }

    disposeAgentSessions(agentId: string): void {
        for (const [key, sess] of Array.from(this.sessions.entries())) {
            if (sess.agentId === agentId) {
                sess.peer.dispose()
                this.sessions.delete(key)
            }
        }
    }

    stopAll(): void {
        for (const sess of this.sessions.values()) {
            sess.peer.dispose()
        }
        this.sessions.clear()
        for (const term of this.managedTerminals.values()) {
            if (!term.exited && !term.proc.killed) {
                try {
                    term.proc.kill()
                } catch {}
            }
        }
        this.managedTerminals.clear()
    }

    async testAgent(id: string, workspaceRoot?: string | null): Promise<AcpTestResult> {
        const cfg = this.readAllAgents().find((a) => a.id === id)
        if (!cfg) {
            return { ok: false, latencyMs: 0, error: 'ACP agent configuration not found' }
        }
        const t0 = Date.now()
        const peer = new StdioJsonRpcPeer({
            command: cfg.command,
            args: cfg.args,
            env: buildAcpAgentEnv(cfg),
            cwd: workspaceRoot || undefined,
            label: `ACP-Test(${cfg.name})`,
        })
        try {
            await peer.start()
            const initRes = await peer.request(
                'initialize',
                {
                    protocolVersion: 1,
                    clientCapabilities: {
                        fs: { readTextFile: true, writeTextFile: true },
                        terminal: true,
                    },
                    clientInfo: { name: 'Shilpi-IDE', version: '1.0.0' },
                },
                12000
            )
            return {
                ok: true,
                latencyMs: Math.max(1, Date.now() - t0),
                protocolVersion: initRes?.protocolVersion,
                agentInfo: initRes?.agentInfo,
                agentCapabilities: initRes?.agentCapabilities,
            }
        } catch (err: any) {
            return {
                ok: false,
                latencyMs: Math.max(1, Date.now() - t0),
                error: err?.message || String(err),
            }
        } finally {
            peer.dispose()
        }
    }

    async runPrompt(payload: AcpRunPayload, emitEvent: (ev: Record<string, any>) => void): Promise<AcpRunResult> {
        const cfg = this.readAllAgents().find((a) => a.id === payload.agentId)
        if (!cfg) {
            return { ok: false, error: `ACP agent "${payload.agentId}" not found` }
        }
        if (!cfg.enabled) {
            return { ok: false, error: `ACP agent "${cfg.name}" is disabled` }
        }

        const effectiveCwd =
            payload.workspaceRoot && fs.existsSync(payload.workspaceRoot)
                ? path.resolve(payload.workspaceRoot)
                : process.cwd()
        const sessionKey = `${cfg.id}::${payload.chatSessionKey || effectiveCwd.toLowerCase()}`

        // Track per-run file changes & streaming accumulators
        const preRunFiles = new Map<string, { content: string; isNew: boolean }>()
        const touchedFiles = new Map<string, string>()
        let streamedSummary = ''
        let totalToolsRun = 0
        const tRunStart = Date.now()

        const openFilesMap = new Map<string, string>()
        for (const f of payload.openFiles || []) {
            openFilesMap.set(path.resolve(effectiveCwd, f.path).toLowerCase(), f.content)
        }

        const resolveWorkspaceFilePath = (rawPath: string): string => {
            if (!rawPath) return effectiveCwd
            return path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(effectiveCwd, rawPath)
        }

        const handleBidirectionalRequest = async (method: string, params: any): Promise<any> => {
            if (method === 'fs/read_text_file') {
                const abs = resolveWorkspaceFilePath(String(params?.path || ''))
                if (payload.securityHooks?.isPathAllowed && !payload.securityHooks.isPathAllowed(abs, effectiveCwd)) {
                    payload.securityHooks.appendAudit?.({
                        actor: `acp:${cfg.name}`,
                        action: 'fs_read',
                        target: abs,
                        decision: 'deny',
                        detail: 'Outside trusted workspace scope',
                    })
                    throw new Error(`Security policy blocked reading outside workspace: ${abs}`)
                }
                const openBuf = openFilesMap.get(abs.toLowerCase())
                const rawText = openBuf !== undefined ? openBuf : fs.existsSync(abs) ? fs.readFileSync(abs, 'utf-8') : ''
                const sliced =
                    typeof params?.line === 'number' || typeof params?.limit === 'number'
                        ? (() => {
                              const lines = rawText.split('\n')
                              const start = Math.max(0, (params.line || 1) - 1)
                              return (typeof params.limit === 'number' ? lines.slice(start, start + params.limit) : lines.slice(start)).join('\n')
                          })()
                        : rawText
                const guarded = payload.securityHooks?.scanOutput
                    ? payload.securityHooks.scanOutput(sliced, `file:${abs}`).sanitizedText
                    : sliced
                return { content: guarded }
            }

            if (method === 'fs/write_text_file') {
                const abs = resolveWorkspaceFilePath(String(params?.path || ''))
                if (payload.securityHooks?.isPathAllowed && !payload.securityHooks.isPathAllowed(abs, effectiveCwd)) {
                    payload.securityHooks.appendAudit?.({
                        actor: `acp:${cfg.name}`,
                        action: 'fs_write',
                        target: abs,
                        decision: 'deny',
                        detail: 'Outside trusted workspace scope',
                    })
                    throw new Error(`Security policy blocked writing outside workspace: ${abs}`)
                }
                const nextContent = String(params?.content ?? '')
                const exists = fs.existsSync(abs)
                const origContent = preRunFiles.has(abs.toLowerCase())
                    ? preRunFiles.get(abs.toLowerCase())!.content
                    : openFilesMap.get(abs.toLowerCase()) ?? (exists ? fs.readFileSync(abs, 'utf-8') : '')
                if (!preRunFiles.has(abs.toLowerCase())) {
                    preRunFiles.set(abs.toLowerCase(), { content: origContent, isNew: !exists })
                }

                // Write to disk when Auto mode is active; always update openFiles cache & emit diff for IDE review
                if (!payload.askBeforeEditing) {
                    fs.mkdirSync(path.dirname(abs), { recursive: true })
                    fs.writeFileSync(abs, nextContent, 'utf-8')
                }
                openFilesMap.set(abs.toLowerCase(), nextContent)
                touchedFiles.set(abs, nextContent)

                const rel = path.relative(effectiveCwd, abs) || path.basename(abs)
                const computed = computeUnifiedDiffAndStats(rel, origContent, nextContent)
                emitEvent({
                    runId: payload.runId,
                    type: 'file_change',
                    file: {
                        file_path: abs,
                        name: path.basename(abs),
                        rel_path: rel.replace(/\\/g, '/'),
                        is_new: !exists,
                        original_content: origContent,
                        new_content: nextContent,
                        diff: computed.diff,
                        added: computed.added,
                        removed: computed.removed,
                        changed_lines: computed.changedLines,
                    },
                })
                return null
            }

            if (method === 'session/request_permission') {
                const toolTitle = String(params?.toolCall?.title || params?.toolCall?.kind || 'Execute action')
                const optionsList: Array<any> = Array.isArray(params?.options) ? params.options : []
                const allowOnceOpt = optionsList.find((o) => o.kind === 'allow_once') || optionsList[0]
                const allowAlwaysOpt = optionsList.find((o) => o.kind === 'allow_always') || allowOnceOpt
                const rejectOpt = optionsList.find((o) => o.kind === 'reject_once') || optionsList[optionsList.length - 1]

                const autoKey = `${cfg.id}:${effectiveCwd.toLowerCase()}`
                if (payload.autoApproveCommands || this.autoApprovedKeys.has(autoKey)) {
                    return {
                        outcome: allowOnceOpt
                            ? { outcome: 'selected', optionId: allowOnceOpt.optionId }
                            : { outcome: 'selected', optionId: 'allow_once' },
                    }
                }

                const approvalId = `acp-perm-${crypto.randomUUID().slice(0, 8)}`
                const decision = await new Promise<'approved' | 'denied' | 'auto_approve'>((resolve) => {
                    this.pendingPermissions.set(approvalId, { resolve })
                    emitEvent({
                        runId: payload.runId,
                        type: 'command_approval',
                        approval_id: approvalId,
                        command: toolTitle,
                        cwd: effectiveCwd,
                        reason: `${cfg.name} requests permission to proceed`,
                    })
                })

                if (decision === 'auto_approve') {
                    this.autoApprovedKeys.add(autoKey)
                    return { outcome: { outcome: 'selected', optionId: allowAlwaysOpt?.optionId || 'allow_always' } }
                }
                if (decision === 'approved') {
                    return { outcome: { outcome: 'selected', optionId: allowOnceOpt?.optionId || 'allow_once' } }
                }
                return rejectOpt
                    ? { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } }
                    : { outcome: 'cancelled' }
            }

            if (method === 'terminal/create') {
                const terminalId = `acp-term-${crypto.randomUUID().slice(0, 8)}`
                const cmd = String(params?.command || '')
                const args = Array.isArray(params?.args) ? params.args.map(String) : []
                const fullCmd = args.length > 0 ? `${cmd} ${args.join(' ')}` : cmd
                const evalRes = payload.securityHooks?.evaluateCommand?.(fullCmd, effectiveCwd)
                if (evalRes?.decision === 'deny') {
                    payload.securityHooks?.appendAudit?.({
                        actor: `acp:${cfg.name}`,
                        action: 'terminal_create',
                        target: fullCmd,
                        decision: 'deny',
                        detail: evalRes.reason,
                    })
                    throw new Error(`Blocked by security policy: ${evalRes.reason}`)
                }
                payload.securityHooks?.appendAudit?.({
                    actor: `acp:${cfg.name}`,
                    action: 'terminal_create',
                    target: fullCmd,
                    decision: 'allow',
                })
                const cwd = params?.cwd ? resolveWorkspaceFilePath(String(params.cwd)) : effectiveCwd
                const spawnEnv = payload.securityHooks?.getSandboxEnv
                    ? payload.securityHooks.getSandboxEnv(process.env)
                    : process.env
                const proc = spawn(cmd, args, {
                    cwd: fs.existsSync(cwd) ? cwd : effectiveCwd,
                    env: spawnEnv,
                    shell: args.length === 0,
                    windowsHide: true,
                    stdio: ['ignore', 'pipe', 'pipe'],
                })
                const rec: ManagedTerminal = { proc, output: '', exitCode: null, exited: false, waiters: [] }
                const appendOut = (chunk: Buffer | string) => {
                    rec.output = (rec.output + chunk.toString()).slice(-16000)
                }
                proc.stdout?.on('data', appendOut)
                proc.stderr?.on('data', appendOut)
                proc.on('exit', (code) => {
                    rec.exitCode = code
                    rec.exited = true
                    emitEvent({
                        runId: payload.runId,
                        type: 'terminal_cmd',
                        command: args.length > 0 ? `${cmd} ${args.join(' ')}` : cmd,
                        cwd,
                        output: rec.output.slice(-6000),
                        exit_code: code ?? 0,
                    })
                    for (const w of rec.waiters.splice(0)) w({ exitCode: code })
                })
                this.managedTerminals.set(terminalId, rec)
                return { terminalId }
            }

            if (method === 'terminal/output') {
                const rec = this.managedTerminals.get(String(params?.terminalId || ''))
                if (!rec) return { output: '', truncated: false }
                return {
                    output: rec.output,
                    truncated: false,
                    exitStatus: rec.exited ? { exitCode: rec.exitCode ?? 0 } : undefined,
                }
            }

            if (method === 'terminal/wait_for_exit') {
                const rec = this.managedTerminals.get(String(params?.terminalId || ''))
                if (!rec) return { exitCode: -1 }
                if (rec.exited) return { exitCode: rec.exitCode ?? 0 }
                const res = await new Promise<{ exitCode: number | null }>((resolve) => rec.waiters.push(resolve))
                return { exitCode: res.exitCode ?? 0 }
            }

            if (method === 'terminal/kill' || method === 'terminal/release') {
                const tid = String(params?.terminalId || '')
                const rec = this.managedTerminals.get(tid)
                if (rec) {
                    if (!rec.exited && !rec.proc.killed) {
                        try {
                            rec.proc.kill()
                        } catch {}
                    }
                    if (method === 'terminal/release') this.managedTerminals.delete(tid)
                }
                return null
            }

            return null
        }

        const handleNotification = (method: string, params: any) => {
            if (method !== 'session/update') return
            const upd = params?.update || params
            if (!upd || typeof upd !== 'object') return

            const kind = upd.sessionUpdate || upd.type
            if (kind === 'agent_thought_chunk') {
                const text = String(upd.content?.text || upd.text || '')
                if (text) emitEvent({ runId: payload.runId, type: 'thought', text })
            } else if (kind === 'agent_message_chunk') {
                const text = String(upd.content?.text || upd.text || '')
                if (text) {
                    streamedSummary += text
                    emitEvent({
                        runId: payload.runId,
                        type: 'status',
                        phase: 'editing',
                        text: `${cfg.name} responding...`,
                    })
                }
            } else if (kind === 'plan' && Array.isArray(upd.entries)) {
                emitEvent({
                    runId: payload.runId,
                    type: 'task_update',
                    tasks: upd.entries.map((ent: any, idx: number) => ({
                        id: idx + 1,
                        title: String(ent?.content || ent?.title || `Step ${idx + 1}`),
                        status:
                            ent?.status === 'completed'
                                ? 'completed'
                                : ent?.status === 'in_progress'
                                    ? 'in_progress'
                                    : 'pending',
                    })),
                })
            } else if (kind === 'tool_call') {
                totalToolsRun++
                emitEvent({
                    runId: payload.runId,
                    type: 'tool_start',
                    id: String(upd.toolCallId || `acp-tool-${totalToolsRun}`),
                    tool: String(upd.kind || 'tool'),
                    label: String(upd.title || upd.kind || 'Running tool'),
                    target: String(upd.locations?.[0]?.path || ''),
                })
            } else if (kind === 'tool_call_update') {
                const st = upd.status
                if (st === 'completed' || st === 'failed') {
                    emitEvent({
                        runId: payload.runId,
                        type: 'tool_done',
                        id: String(upd.toolCallId || `acp-tool-${totalToolsRun}`),
                        tool: String(upd.kind || 'tool'),
                        label: String(upd.title || upd.kind || 'Tool'),
                        target: String(upd.locations?.[0]?.path || ''),
                        status: st === 'failed' ? 'error' : 'done',
                        detail: typeof upd.content?.[0]?.content?.text === 'string'
                            ? upd.content[0].content.text.slice(0, 300)
                            : undefined,
                    })
                }
            }
        }

        // Reuse or start ACP session
        let session = this.sessions.get(sessionKey)
        if (!session || session.peer.closed) {
            const peer = new StdioJsonRpcPeer({
                command: cfg.command,
                args: cfg.args,
                env: buildAcpAgentEnv(cfg),
                cwd: effectiveCwd,
                label: `ACP(${cfg.name})`,
                onRequest: handleBidirectionalRequest,
                onNotification: handleNotification,
                onDisconnect: () => {
                    this.sessions.delete(sessionKey)
                },
            })
            await peer.start()

            emitEvent({
                runId: payload.runId,
                type: 'status',
                phase: 'planning',
                text: `Connecting to ACP agent ${cfg.name}...`,
            })

            await peer.request(
                'initialize',
                {
                    protocolVersion: 1,
                    clientCapabilities: {
                        fs: { readTextFile: true, writeTextFile: true },
                        terminal: true,
                    },
                    clientInfo: { name: 'Shilpi-IDE', version: '1.0.0' },
                },
                15000
            )

            const acpMcpServers = (payload.mcpServers || [])
                .filter((m) => m.command)
                .map((m) => ({
                    name: m.name,
                    command: m.command,
                    args: m.args || [],
                    env: Object.entries(m.env || {}).map(([name, value]) => ({ name, value })),
                }))

            const sessRes = await peer.request(
                'session/new',
                {
                    cwd: effectiveCwd,
                    mcpServers: acpMcpServers,
                },
                15000
            )
            const acpSessionId = String(sessRes?.sessionId || `acp-sess-${crypto.randomUUID().slice(0, 8)}`)
            session = { peer, agentId: cfg.id, workspaceRoot: effectiveCwd, acpSessionId }
            this.sessions.set(sessionKey, session)
        } else {
            // Re-bind live callbacks for this runId
            ;(session.peer as any).opts.onRequest = handleBidirectionalRequest
            ;(session.peer as any).opts.onNotification = handleNotification
        }

        const runRec = {
            sessionKey,
            acpSessionId: session.acpSessionId,
            aborted: false,
            peer: session.peer,
        }
        this.activeRuns.set(payload.runId, runRec)

        emitEvent({
            runId: payload.runId,
            type: 'status',
            phase: 'running',
            text: `${cfg.name} working via ACP...`,
        })

        try {
            const promptBlocks: Array<Record<string, any>> = [{ type: 'text', text: payload.instruction }]
            if (payload.contextFiles && payload.contextFiles.length > 0) {
                for (const cf of payload.contextFiles.slice(0, 8)) {
                    promptBlocks.push({
                        type: 'text',
                        text: `\n[Context File: ${cf.path}]\n\`\`\`\n${(cf.content || '').slice(0, 12000)}\n\`\`\``,
                    })
                }
            }

            const promptRes = await session.peer.request(
                'session/prompt',
                {
                    sessionId: session.acpSessionId,
                    prompt: promptBlocks,
                },
                300000
            )

            if (runRec.aborted || promptRes?.stopReason === 'cancelled') {
                emitEvent({ runId: payload.runId, type: 'aborted', text: 'Stopped by user.' })
                return { ok: false, aborted: true }
            }

            const finalSummary =
                streamedSummary.trim() ||
                (typeof promptRes?.text === 'string' && promptRes.text.trim()) ||
                `Completed via ${cfg.name}.`

            let totalAdded = 0
            let totalRemoved = 0
            const filesChangedList: any[] = []
            for (const [abs, newContent] of touchedFiles.entries()) {
                const prev = preRunFiles.get(abs.toLowerCase()) || { content: '', isNew: false }
                const rel = path.relative(effectiveCwd, abs) || path.basename(abs)
                const computed = computeUnifiedDiffAndStats(rel, prev.content, newContent)
                totalAdded += computed.added
                totalRemoved += computed.removed
                filesChangedList.push({
                    file_path: abs,
                    name: path.basename(abs),
                    rel_path: rel.replace(/\\/g, '/'),
                    is_new: prev.isNew,
                    original_content: prev.content,
                    new_content: newContent,
                    diff: computed.diff,
                    added: computed.added,
                    removed: computed.removed,
                    changed_lines: computed.changedLines,
                })
            }

            emitEvent({
                runId: payload.runId,
                type: 'final',
                summary: finalSummary,
                files_changed: filesChangedList,
                total_added: totalAdded,
                total_removed: totalRemoved,
                duration_ms: Math.max(1, Date.now() - tRunStart),
                model_used: cfg.name,
            })

            return { ok: true }
        } catch (err: any) {
            if (runRec.aborted) {
                emitEvent({ runId: payload.runId, type: 'aborted', text: 'Stopped by user.' })
                return { ok: false, aborted: true }
            }
            const msg = err?.message || String(err)
            emitEvent({
                runId: payload.runId,
                type: 'error',
                code: 500,
                title: `${cfg.name} (ACP) Error`,
                message: msg,
            })
            return { ok: false, error: msg }
        } finally {
            this.activeRuns.delete(payload.runId)
        }
    }
}
