import { app, BrowserWindow, IpcMain } from 'electron'
import path from 'node:path'
import { ContextEngine, type ContextScope, type RuleActivationMode } from '../context/ContextEngine'
import { McpManager, type McpScope, type McpTransport } from '../protocols/McpManager'
import { AcpManager, ACP_AGENT_PRESETS, type AcpRunPayload } from '../protocols/AcpManager'
import { renderVolatileTurnBlock } from '../services/promptBuilder'
import { getSecurityManager } from './security.ipc'
import { safeSendToWindow } from '../utils/safeIpcSend'

let contextEngineInstance: ContextEngine | null = null
let mcpManagerInstance: McpManager | null = null
let acpManagerInstance: AcpManager | null = null

function getStorageBaseDir(): string {
    return path.join(app.getPath('userData'), 'shilpi-context')
}

export function getContextEngine(): ContextEngine {
    if (!contextEngineInstance) {
        contextEngineInstance = new ContextEngine(getStorageBaseDir())
    }
    return contextEngineInstance
}

export function getMcpManager(): McpManager {
    if (!mcpManagerInstance) {
        mcpManagerInstance = new McpManager(getStorageBaseDir())
    }
    return mcpManagerInstance
}

export function getAcpManager(): AcpManager {
    if (!acpManagerInstance) {
        acpManagerInstance = new AcpManager(getStorageBaseDir())
    }
    return acpManagerInstance
}

export function stopAllProtocols(): void {
    mcpManagerInstance?.stopAll()
    acpManagerInstance?.stopAll()
}

export function registerProtocolsAndContextHandlers(
    ipcMain: IpcMain,
    mainWindow: BrowserWindow | null
): void {
    const contextEngine = getContextEngine()
    const mcpManager = getMcpManager()
    const acpManager = getAcpManager()

    const sendAcpEvent = (ev: Record<string, any>) => {
        try {
            if (safeSendToWindow(mainWindow, 'acp:event', ev)) {
                return
            }
            for (const win of BrowserWindow.getAllWindows()) {
                safeSendToWindow(win, 'acp:event', ev)
            }
        } catch {
            // ignore window closed
        }
    }

    // ─── Context: Rules ──────────────────────────────────────────────
    ipcMain.removeHandler('context:listRules')
    ipcMain.handle('context:listRules', async (_e, workspaceRoot?: string | null) => {
        return contextEngine.listRules(workspaceRoot)
    })

    ipcMain.removeHandler('context:saveRule')
    ipcMain.handle(
        'context:saveRule',
        async (
            _e,
            params: {
                filePath?: string
                scope: ContextScope
                workspaceRoot?: string | null
                name: string
                description?: string
                mode?: RuleActivationMode
                globs?: string[]
                content: string
            }
        ) => {
            return contextEngine.saveRule(params)
        }
    )

    ipcMain.removeHandler('context:toggleRule')
    ipcMain.handle('context:toggleRule', async (_e, params: { id: string; enabled: boolean }) => {
        contextEngine.toggleRule(params.id, params.enabled)
        return { ok: true }
    })

    ipcMain.removeHandler('context:deleteRule')
    ipcMain.handle('context:deleteRule', async (_e, filePath: string) => {
        contextEngine.deleteRule(filePath)
        return { ok: true }
    })

    // ─── Context: Skills ─────────────────────────────────────────────
    ipcMain.removeHandler('context:listSkills')
    ipcMain.handle('context:listSkills', async (_e, workspaceRoot?: string | null) => {
        return contextEngine.listSkills(workspaceRoot)
    })

    ipcMain.removeHandler('context:saveSkill')
    ipcMain.handle(
        'context:saveSkill',
        async (
            _e,
            params: {
                scope: ContextScope
                workspaceRoot?: string | null
                name: string
                description: string
                instructions: string
                dirPath?: string
            }
        ) => {
            return contextEngine.saveSkill(params)
        }
    )

    ipcMain.removeHandler('context:toggleSkill')
    ipcMain.handle('context:toggleSkill', async (_e, params: { id: string; enabled: boolean }) => {
        contextEngine.toggleSkill(params.id, params.enabled)
        return { ok: true }
    })

    ipcMain.removeHandler('context:deleteSkill')
    ipcMain.handle('context:deleteSkill', async (_e, dirPath: string) => {
        contextEngine.deleteSkill(dirPath)
        return { ok: true }
    })

    // ─── Context: Knowledge Store ────────────────────────────────────
    ipcMain.removeHandler('context:getKnowledge')
    ipcMain.handle('context:getKnowledge', async (_e, workspaceRoot?: string | null) => {
        return contextEngine.getKnowledgeState(workspaceRoot)
    })

    ipcMain.removeHandler('context:setAutoLearn')
    ipcMain.handle('context:setAutoLearn', async (_e, enabled: boolean) => {
        return { autoLearnEnabled: contextEngine.setAutoLearnEnabled(enabled) }
    })

    ipcMain.removeHandler('context:upsertKnowledge')
    ipcMain.handle(
        'context:upsertKnowledge',
        async (
            _e,
            params: {
                workspaceRoot?: string | null
                id?: string
                topic: string
                category?: string
                content: string
                source?: 'user' | 'agent'
                enabled?: boolean
            }
        ) => {
            return contextEngine.upsertKnowledge(params.workspaceRoot, params)
        }
    )

    ipcMain.removeHandler('context:deleteKnowledge')
    ipcMain.handle(
        'context:deleteKnowledge',
        async (_e, params: { workspaceRoot?: string | null; id: string }) => {
            return contextEngine.deleteKnowledge(params.workspaceRoot, params.id)
        }
    )

    ipcMain.removeHandler('context:clearKnowledge')
    ipcMain.handle('context:clearKnowledge', async (_e, workspaceRoot?: string | null) => {
        return contextEngine.clearKnowledge(workspaceRoot)
    })

    ipcMain.removeHandler('context:buildPrompt')
    ipcMain.handle(
        'context:buildPrompt',
        async (_e, params: { workspaceRoot?: string | null; activeFilePath?: string | null }) => {
            return contextEngine.buildPromptContext(params?.workspaceRoot, params?.activeFilePath)
        }
    )

    // ─── Protocols: MCP Client & Servers ─────────────────────────────
    ipcMain.removeHandler('mcp:listServers')
    ipcMain.handle('mcp:listServers', async (_e, workspaceRoot?: string | null) => {
        return mcpManager.listServers(workspaceRoot)
    })

    ipcMain.removeHandler('mcp:saveServer')
    ipcMain.handle(
        'mcp:saveServer',
        async (
            _e,
            params: {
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
            }
        ) => {
            return mcpManager.saveServer(params)
        }
    )

    ipcMain.removeHandler('mcp:toggleServer')
    ipcMain.handle('mcp:toggleServer', async (_e, params: { id: string; enabled: boolean }) => {
        return mcpManager.toggleServer(params.id, params.enabled)
    })

    ipcMain.removeHandler('mcp:deleteServer')
    ipcMain.handle('mcp:deleteServer', async (_e, id: string) => {
        mcpManager.deleteServer(id)
        return { ok: true }
    })

    ipcMain.removeHandler('mcp:connectServer')
    ipcMain.handle(
        'mcp:connectServer',
        async (_e, params: { id: string; workspaceRoot?: string | null }) => {
            return mcpManager.connectServer(params.id, params.workspaceRoot)
        }
    )

    ipcMain.removeHandler('mcp:disconnectServer')
    ipcMain.handle('mcp:disconnectServer', async (_e, id: string) => {
        mcpManager.disconnectServer(id)
        return { ok: true }
    })

    ipcMain.removeHandler('mcp:callTool')
    ipcMain.handle(
        'mcp:callTool',
        async (
            _e,
            params: {
                serverId: string
                toolName: string
                args?: Record<string, any>
                workspaceRoot?: string | null
            }
        ) => {
            return mcpManager.callTool(params.serverId, params.toolName, params.args || {}, params.workspaceRoot)
        }
    )

    // ─── Protocols: ACP External Agents ──────────────────────────────
    ipcMain.removeHandler('acp:listAgents')
    ipcMain.handle('acp:listAgents', async () => {
        return acpManager.listAgents()
    })

    ipcMain.removeHandler('acp:listPresets')
    ipcMain.handle('acp:listPresets', async () => {
        return ACP_AGENT_PRESETS
    })

    ipcMain.removeHandler('acp:saveAgent')
    ipcMain.handle(
        'acp:saveAgent',
        async (
            _e,
            params: {
                id?: string
                name: string
                description?: string
                command: string
                args?: string[]
                env?: Record<string, string>
                enabled?: boolean
            }
        ) => {
            return acpManager.saveAgent(params)
        }
    )

    ipcMain.removeHandler('acp:toggleAgent')
    ipcMain.handle('acp:toggleAgent', async (_e, params: { id: string; enabled: boolean }) => {
        return acpManager.toggleAgent(params.id, params.enabled)
    })

    ipcMain.removeHandler('acp:deleteAgent')
    ipcMain.handle('acp:deleteAgent', async (_e, id: string) => {
        acpManager.deleteAgent(id)
        return { ok: true }
    })

    ipcMain.removeHandler('acp:testAgent')
    ipcMain.handle(
        'acp:testAgent',
        async (_e, params: { id: string; workspaceRoot?: string | null }) => {
            return acpManager.testAgent(params.id, params.workspaceRoot)
        }
    )

    ipcMain.removeHandler('acp:run')
    ipcMain.handle('acp:run', async (_e, payload: AcpRunPayload) => {
        const ctxBundle = contextEngine.buildSplitPromptContext(payload.workspaceRoot, payload.activeFile)
        const enabledMcp = mcpManager.getEnabledServers(payload.workspaceRoot).map((m) => ({
            name: m.name,
            command: m.command,
            args: m.args,
            env: m.env,
            url: m.url,
            headers: m.headers,
        }))
        const volatileTail = ctxBundle.volatileBlock
            ? renderVolatileTurnBlock({
                  activeFile: payload.activeFile || undefined,
                  globRulesBlock: ctxBundle.volatileBlock,
              })
            : ''
        const baseTurn = ctxBundle.stableBlock
            ? `${ctxBundle.stableBlock}\n\n---\nUser Request:\n${payload.instruction}`
            : payload.instruction
        const enrichedInstruction = volatileTail ? `${baseTurn}\n\n${volatileTail}` : baseTurn
        const sec = getSecurityManager()
        return acpManager.runPrompt(
            {
                ...payload,
                instruction: enrichedInstruction,
                mcpServers: payload.mcpServers?.length ? payload.mcpServers : enabledMcp,
                securityHooks: {
                    isPathAllowed: (tp, rootDir) => sec.isPathAllowed(tp, payload.workspaceRoot || rootDir),
                    evaluateCommand: (cmd, rootDir) => sec.evaluateTerminalCommand(cmd, payload.workspaceRoot || rootDir),
                    getSandboxEnv: (e) => sec.getSandboxEnv(e),
                    scanOutput: (txt, src) => sec.scanOutputForInjection(txt, src, payload.runId),
                    appendAudit: (ent) =>
                        sec.appendAudit({
                            ...ent,
                            sessionId: payload.runId,
                            workspaceRoot: payload.workspaceRoot || undefined,
                        }),
                },
            },
            sendAcpEvent
        )
    })

    ipcMain.removeHandler('acp:cancel')
    ipcMain.handle('acp:cancel', async (_e, runId: string) => {
        return { ok: acpManager.cancelRun(runId) }
    })

    ipcMain.removeHandler('acp:permissionDecision')
    ipcMain.handle(
        'acp:permissionDecision',
        async (_e, params: { approvalId: string; decision: 'approved' | 'denied' | 'auto_approve' }) => {
            return { ok: acpManager.resolvePermission(params.approvalId, params.decision) }
        }
    )
}
