import * as path from 'path'
import * as fs from 'fs'
import type { OpencodeClient, Part, SnapshotFileDiff } from '@opencode-ai/sdk/v2/client'
import { computeUnifiedDiffAndStats } from '../utils/diffUtils'
import { getHooksManager } from './automationAndPlugins.ipc'
import { getSecurityManager } from '../security/securityRefs'
import {
    advanceShilpi2Tasks,
    classifyTerminalTabForCommand,
    detectReasoningLoop,
    extractTerminalEventFromToolPart,
    isOpencodeCompactionText,
    type Shilpi2RanCommandRecord,
    type ShilpiTaskStep,
} from './opencodeHelpers'
import {
    type ActiveRunState,
    extractFilePathsFromPermission,
    formatToolLabel,
    normalizeSlashes,
    pendingPermissions,
    sessionByWorkspace,
    snapshotFileIfMissing,
} from './OpencodeProcessManager'

export interface OpencodeFileChangeRecord {
    file_path: string
    name: string
    rel_path: string
    is_new: boolean
    original_content: string
    new_content: string
    diff: string
    added: number
    removed: number
    changed_lines: number[]
}

export interface OpencodeStreamBridgeContext {
    runId: string
    sessionKey: string
    getSessionID: () => string | undefined
    directory: string
    workspaceRoot: string | null
    client: OpencodeClient
    runState: ActiveRunState
    preTurnSnapshots: Map<string, string | null>
    touchedFiles: Set<string>
    scratchVirtualMap: Map<string, string>
    ranCommands: Shilpi2RanCommandRecord[]
    getDefaultTasks: () => ShilpiTaskStep[]
    setDefaultTasks: (tasks: ShilpiTaskStep[]) => void
    emitModelTodoUpdate: (rawTodos: unknown) => void
    getModelControlsTodos: () => boolean
    getEmittedInitialTasks: () => boolean
    setEmittedInitialTasks: (val: boolean) => void
    initialBashApprovedInTurn: boolean
    emitEvent: (payload: Record<string, unknown>) => void
}

export interface OpencodeStreamBridgeHandle {
    consumerPromise: Promise<void>
    stop: () => void
    resetAttemptState: () => void
    getState: () => {
        sessionErrorMessage: string | null
        loopAbortReason: string | null
        assistantMessageID: string | undefined
        hasProducedActionOrText: boolean
        bashApprovedInTurn: boolean
        textPartsById: Map<string, { messageID: string; text: string }>
        lastEmittedContentByPath: Map<string, string>
    }
    buildFileChangePayload: (absPath: string, precomputedDiff?: SnapshotFileDiff) => OpencodeFileChangeRecord | null
    emitLiveFileChangeIfChanged: (absPath: string, precomputedDiff?: SnapshotFileDiff) => OpencodeFileChangeRecord | null
}

/**
 * Subscribe to the Shilpi 2 / OpenCode SSE event stream for a single run, translating
 * permissions, reasoning deltas, tool status updates, terminal outputs, and live file diffs
 * into structured IPC events for the IDE renderer.
 */
export async function startOpencodeStreamBridge(
    ctx: OpencodeStreamBridgeContext
): Promise<OpencodeStreamBridgeHandle> {
    const {
        runId,
        sessionKey,
        getSessionID,
        directory,
        workspaceRoot,
        client,
        runState,
        preTurnSnapshots,
        touchedFiles,
        scratchVirtualMap,
        ranCommands,
        getDefaultTasks,
        setDefaultTasks,
        emitModelTodoUpdate,
        getModelControlsTodos,
        getEmittedInitialTasks,
        setEmittedInitialTasks,
        emitEvent,
    } = ctx

    const reasoningLengthByPart = new Map<string, number>()
    const toolStateByCallId = new Map<string, string>()
    const messageRoleById = new Map<string, string>()
    const compactionMessageIds = new Set<string>()
    const textPartsById = new Map<string, { messageID: string; text: string }>()
    const lastEmittedContentByPath = new Map<string, string>()
    const emittedTerminalCallIds = new Set<string>()
    const activeBashCallIds = new Set<string>()
    const bashTabMetaByCallId = new Map<string, { tab_name?: string; create_new_tab?: boolean }>()

    let assistantMessageID: string | undefined
    let sessionErrorMessage: string | null = null
    let loopAbortReason: string | null = null
    let accumulatedReasoning = ''
    let lastReasoningPartId: string | null = null
    let hasProducedActionOrText = false
    let bashApprovedInTurn = ctx.initialBashApprovedInTurn
    let sseActive = true

    const buildFileChangePayload = (absPath: string, precomputedDiff?: SnapshotFileDiff): OpencodeFileChangeRecord | null => {
        const beforeContent = preTurnSnapshots.has(absPath) ? preTurnSnapshots.get(absPath) ?? '' : ''
        const existedBefore = preTurnSnapshots.has(absPath) ? preTurnSnapshots.get(absPath) !== null : true
        const existsNow = fs.existsSync(absPath) && fs.statSync(absPath).isFile()
        const afterContent = existsNow ? fs.readFileSync(absPath, 'utf8') : ''

        if (existedBefore && existsNow && beforeContent === afterContent) return null

        const virtualOrAbsPath = scratchVirtualMap.get(absPath) || absPath
        const isNew = !existedBefore
        const relPath = workspaceRoot
            ? normalizeSlashes(path.relative(workspaceRoot, absPath))
            : normalizeSlashes(virtualOrAbsPath)
        const computed = computeUnifiedDiffAndStats(virtualOrAbsPath, beforeContent, afterContent)
        return {
            file_path: virtualOrAbsPath,
            name: path.basename(virtualOrAbsPath),
            rel_path: relPath,
            is_new: isNew,
            original_content: beforeContent,
            new_content: afterContent,
            diff: precomputedDiff?.patch || computed.diff,
            added: precomputedDiff?.additions ?? computed.added,
            removed: precomputedDiff?.deletions ?? computed.removed,
            changed_lines: computed.changedLines,
        }
    }

    const emitLiveFileChangeIfChanged = (absPath: string, precomputedDiff?: SnapshotFileDiff): OpencodeFileChangeRecord | null => {
        const payloadObj = buildFileChangePayload(absPath, precomputedDiff)
        if (!payloadObj) return null
        if (lastEmittedContentByPath.get(absPath) !== payloadObj.new_content) {
            lastEmittedContentByPath.set(absPath, payloadObj.new_content)
            emitEvent({
                runId,
                type: 'file_change',
                file: payloadObj,
            })
        }
        return payloadObj
    }

    const sub = await client.event.subscribe({ directory }, { signal: runState.abortController.signal })

    const handlePermission = async (
        requestID: string,
        permKind: string,
        patterns: string[],
        metadata: Record<string, unknown> | undefined,
        isV2: boolean
    ) => {
        const currentSessionID = getSessionID()
        const kind = (permKind || '').toLowerCase()
        const secMgr = getSecurityManager()
        const hooksMgr = getHooksManager()
        const hookEval = await hooksMgr.runPreToolUse({
            tool: kind,
            args: { patterns, ...(metadata || {}) },
            workspaceRoot: workspaceRoot || directory,
            sessionId: currentSessionID || runId,
        })
        if (hookEval.blocked) {
            secMgr.appendAudit({
                actor: 'lifecycle_hook',
                sessionId: currentSessionID || runId,
                workspaceRoot: workspaceRoot || directory,
                action: `PreToolUse:${kind}`,
                target: patterns.join(' ') || kind,
                decision: 'block',
                detail: hookEval.reason,
            })
            await client.permission.reply({ requestID, directory, reply: 'reject' }).catch(() => undefined)
            return
        }
        if (kind === 'edit' || kind === 'write' || kind === 'patch' || kind === 'multiedit') {
            const targets = extractFilePathsFromPermission(directory, patterns, metadata)
            const disallowed = targets.find((t) => !secMgr.isPathAllowed(t, workspaceRoot || directory))
            if (disallowed) {
                secMgr.appendAudit({
                    actor: 'opencode',
                    sessionId: currentSessionID || runId,
                    workspaceRoot: workspaceRoot || directory,
                    action: 'file_write_blocked',
                    target: disallowed,
                    decision: 'deny',
                    detail: 'Blocked outside trusted workspace root',
                })
                await client.permission.reply({ requestID, directory, reply: 'reject' }).catch(() => undefined)
                return
            }
            for (const t of targets) {
                snapshotFileIfMissing(preTurnSnapshots, t)
                touchedFiles.add(path.resolve(t))
                secMgr.appendAudit({
                    actor: 'opencode',
                    sessionId: currentSessionID || runId,
                    workspaceRoot: workspaceRoot || directory,
                    action: `file_${kind}`,
                    target: t,
                    decision: 'allow',
                })
            }
            await client.permission.reply({ requestID, directory, reply: 'once' }).catch(() => undefined)
            return
        }

        if (kind === 'bash' || kind === 'shell' || kind === 'exec') {
            const cmd =
                (typeof metadata?.command === 'string' && metadata.command) ||
                patterns.join(' && ') ||
                'Shell command'
            const policyEval = secMgr.evaluateTerminalCommand(cmd, workspaceRoot || directory)
            if (policyEval.decision === 'deny') {
                secMgr.appendAudit({
                    actor: 'opencode',
                    sessionId: currentSessionID || runId,
                    workspaceRoot: workspaceRoot || directory,
                    action: 'terminal_command',
                    target: cmd,
                    decision: 'deny',
                    detail: policyEval.reason,
                })
                await client.permission.reply({ requestID, directory, reply: 'reject' }).catch(() => undefined)
                return
            }
            if (runState.sessionAllowAllBash || policyEval.decision === 'allow') {
                secMgr.appendAudit({
                    actor: 'opencode',
                    sessionId: currentSessionID || runId,
                    workspaceRoot: workspaceRoot || directory,
                    action: 'terminal_command',
                    target: cmd,
                    decision: 'allow',
                    detail: policyEval.reason,
                })
                bashApprovedInTurn = true
                await client.permission.reply({ requestID, directory, reply: 'always' }).catch(() => undefined)
                return
            }
            const decision = await new Promise<'approved' | 'denied' | 'auto_approve'>((resolve) => {
                pendingPermissions.set(requestID, {
                    requestID,
                    sessionID: currentSessionID!,
                    directory,
                    isV2,
                    resolveDecision: resolve,
                })
                emitEvent({
                    runId,
                    type: 'command_approval',
                    approval_id: requestID,
                    command: cmd,
                    cwd: directory,
                })
            })
            secMgr.appendAudit({
                actor: 'opencode',
                sessionId: currentSessionID || runId,
                workspaceRoot: workspaceRoot || directory,
                action: 'terminal_command',
                target: cmd,
                decision,
            })
            if (decision === 'auto_approve') {
                runState.sessionAllowAllBash = true
                bashApprovedInTurn = true
                await client.permission.reply({ requestID, directory, reply: 'always' }).catch(() => undefined)
            } else if (decision === 'approved') {
                bashApprovedInTurn = true
                await client.permission.reply({ requestID, directory, reply: 'once' }).catch(() => undefined)
            } else {
                await client.permission.reply({ requestID, directory, reply: 'reject' }).catch(() => undefined)
            }
            return
        }

        await client.permission.reply({ requestID, directory, reply: 'once' }).catch(() => undefined)
    }

    const handleReasoningDelta = (delta: string, partId?: string) => {
        if (!delta) return
        const needsBreak = Boolean(partId && lastReasoningPartId && partId !== lastReasoningPartId && accumulatedReasoning.length > 0 && !/\n$/.test(accumulatedReasoning))
        if (partId) lastReasoningPartId = partId
        const formattedDelta = needsBreak ? `\n\n${delta}` : delta
        accumulatedReasoning += formattedDelta
        const loopCheck = detectReasoningLoop(accumulatedReasoning, hasProducedActionOrText)
        if (loopCheck.looped) {
            const currentSessionID = getSessionID()
            loopAbortReason = loopCheck.reason || 'Stopped repetitive Shilpi 2 reasoning loop.'
            sseActive = false
            sessionByWorkspace.delete(sessionKey)
            if (currentSessionID) {
                void client.session.abort({ sessionID: currentSessionID, directory }).catch(() => undefined)
            }
            runState.abortController.abort()
            return
        }
        emitEvent({ runId, type: 'thought', text: formattedDelta, appendRaw: true })
    }

    const consumerPromise = (async () => {
        try {
            for await (const ev of sub.stream) {
                if (!sseActive || runState.cancelled) break
                const currentSessionID = getSessionID()
                const evSession = (ev as any)?.properties?.sessionID || (ev as any)?.properties?.part?.sessionID
                if (evSession && evSession !== currentSessionID) continue

                if (ev.type === 'session.compacted' || String(ev.type || '').includes('compaction')) {
                    sessionByWorkspace.delete(sessionKey)
                    continue
                }

                if (ev.type === 'message.updated') {
                    const info: any = ev.properties?.info
                    if (info?.id && info?.role) {
                        messageRoleById.set(info.id, info.role)
                        if (info.summary === true || info.agent === 'compaction' || info.mode === 'compaction') {
                            compactionMessageIds.add(info.id)
                            sessionByWorkspace.delete(sessionKey)
                            continue
                        }
                        if (info.role === 'user') {
                            for (const [pid, pval] of textPartsById.entries()) {
                                if (pval.messageID === info.id) textPartsById.delete(pid)
                            }
                        } else if (info.role === 'assistant') {
                            assistantMessageID = info.id
                            if (info.error) {
                                const eMsg =
                                    info.error?.data?.message ||
                                    info.error?.message ||
                                    info.error?.name
                                if (eMsg) sessionErrorMessage = String(eMsg)
                            } else if (info.time?.completed) {
                                sessionErrorMessage = null
                            }
                        }
                    }
                } else if (ev.type === 'message.part.delta') {
                    const props = ev.properties
                    if (compactionMessageIds.has(props.messageID)) continue
                    const msgRole = messageRoleById.get(props.messageID)
                    if (msgRole === 'user') continue
                    if (props.field === 'reasoning' && props.delta) {
                        const prev = reasoningLengthByPart.get(props.partID) || 0
                        reasoningLengthByPart.set(props.partID, prev + props.delta.length)
                        handleReasoningDelta(props.delta, props.partID)
                    }
                } else if (ev.type === 'message.part.updated') {
                    const part: Part = ev.properties.part
                    if (part.type === 'compaction') {
                        compactionMessageIds.add(part.messageID)
                        sessionByWorkspace.delete(sessionKey)
                        continue
                    }
                    if (compactionMessageIds.has(part.messageID)) continue
                    const msgRole = messageRoleById.get(part.messageID)
                    if (msgRole === 'user') continue

                    if (part.type === 'reasoning') {
                        assistantMessageID = part.messageID
                        const fullText = part.text || ''
                        const seen = reasoningLengthByPart.get(part.id) || 0
                        if (fullText.length > seen) {
                            const delta = fullText.slice(seen)
                            reasoningLengthByPart.set(part.id, fullText.length)
                            handleReasoningDelta(delta, part.id)
                        }
                    } else if (part.type === 'text') {
                        if (msgRole !== 'assistant') continue
                        assistantMessageID = part.messageID
                        if (part.text) {
                            if (isOpencodeCompactionText(part.text)) {
                                compactionMessageIds.add(part.messageID)
                                sessionByWorkspace.delete(sessionKey)
                                loopAbortReason = 'Stopped internal compaction summary response.'
                                sseActive = false
                                if (currentSessionID) {
                                    void client.session.abort({ sessionID: currentSessionID, directory }).catch(() => undefined)
                                }
                                runState.abortController.abort()
                                continue
                            }
                            hasProducedActionOrText = true
                            textPartsById.set(part.id, { messageID: part.messageID, text: part.text })
                            emitEvent({ runId, type: 'status', phase: 'editing', text: 'Writing response...' })
                        }
                    } else if (part.type === 'tool') {
                        assistantMessageID = part.messageID
                        hasProducedActionOrText = true
                        const callId = part.callID
                        const status = part.state.status
                        const prevStatus = toolStateByCallId.get(callId)
                        const input = (part.state as any).input as Record<string, unknown> | undefined
                        const lowerTool = (part.tool || '').toLowerCase()
                        const candPath =
                            (typeof input?.filePath === 'string' && input.filePath) ||
                            (typeof input?.path === 'string' && input.path) ||
                            ''

                        if (status !== prevStatus) {
                            toolStateByCallId.set(callId, status)
                            if (status === 'pending' || status === 'running') {
                                const isEditTool = ['edit', 'write', 'apply_patch', 'multiedit', 'patch'].includes(lowerTool)
                                const isVerifyTool = ['bash', 'shell', 'exec', 'terminal'].includes(lowerTool)
                                if (isEditTool && candPath) {
                                    const abs = path.isAbsolute(candPath) ? candPath : path.resolve(directory, candPath)
                                    snapshotFileIfMissing(preTurnSnapshots, abs)
                                    touchedFiles.add(path.resolve(abs))
                                }
                                if (!getModelControlsTodos() && lowerTool !== 'todowrite' && !getEmittedInitialTasks() && (isEditTool || isVerifyTool)) {
                                    setEmittedInitialTasks(true)
                                    emitEvent({ runId, type: 'task_update', tasks: getDefaultTasks() })
                                }
                                emitEvent({
                                    runId,
                                    type: 'status',
                                    phase: isEditTool ? 'editing' : 'reading',
                                    text: formatToolLabel(part.tool, input),
                                })
                                emitEvent({
                                    runId,
                                    type: 'tool_start',
                                    id: callId,
                                    tool: part.tool,
                                    label: formatToolLabel(part.tool, input),
                                    target: candPath,
                                })
                                if (['bash', 'shell', 'exec', 'terminal'].includes(lowerTool)) {
                                    activeBashCallIds.add(callId)
                                    const rawCmd =
                                        (typeof input?.command === 'string' && input.command) ||
                                        (typeof input?.cmd === 'string' && input.cmd) ||
                                        ''
                                    const explicitTab =
                                        (typeof input?.tab_name === 'string' && input.tab_name) ||
                                        (typeof input?.tabName === 'string' && input.tabName) ||
                                        undefined
                                    bashTabMetaByCallId.set(
                                        callId,
                                        classifyTerminalTabForCommand(rawCmd, {
                                            explicitTabName: explicitTab,
                                            createNewTab: Boolean(input?.new_tab ?? input?.create_new_tab),
                                            isConcurrent: activeBashCallIds.size > 1,
                                            concurrentIndex: activeBashCallIds.size,
                                        })
                                    )
                                }
                                if (lowerTool === 'todowrite') {
                                    emitModelTodoUpdate(input?.todos ?? (part.state as any).metadata?.todos)
                                }
                            } else if (status === 'completed') {
                                if (lowerTool === 'todowrite') {
                                    emitModelTodoUpdate(input?.todos ?? (part.state as any).metadata?.todos)
                                }
                                activeBashCallIds.delete(callId)
                                const termEv = extractTerminalEventFromToolPart(
                                    part.tool,
                                    status,
                                    input,
                                    part.state as any,
                                    directory
                                )
                                if (termEv && !emittedTerminalCallIds.has(callId)) {
                                    emittedTerminalCallIds.add(callId)
                                    bashApprovedInTurn = true
                                    ranCommands.push({
                                        command: termEv.command,
                                        output: termEv.output,
                                        exitCode: termEv.exit_code,
                                    })
                                    const tabMeta =
                                        bashTabMetaByCallId.get(callId) ||
                                        classifyTerminalTabForCommand(termEv.command, {
                                            explicitTabName:
                                                (typeof input?.tab_name === 'string' && input.tab_name) ||
                                                (typeof input?.tabName === 'string' && input.tabName) ||
                                                undefined,
                                            createNewTab: Boolean(input?.new_tab ?? input?.create_new_tab),
                                        })
                                    emitEvent({
                                        runId,
                                        type: 'terminal_cmd',
                                        command: termEv.command,
                                        cwd: termEv.cwd,
                                        output: termEv.output,
                                        exit_code: termEv.exit_code,
                                        ...tabMeta,
                                    })
                                }
                                const isEditTool = ['edit', 'write', 'apply_patch', 'multiedit', 'patch'].includes(lowerTool)
                                let liveAdded: number | undefined
                                let liveRemoved: number | undefined
                                let anyChanged = false
                                if (isEditTool) {
                                    const candidates = new Set<string>()
                                    if (candPath) {
                                        const abs = path.resolve(path.isAbsolute(candPath) ? candPath : path.resolve(directory, candPath))
                                        touchedFiles.add(abs)
                                        candidates.add(abs)
                                    }
                                    for (const tf of touchedFiles) candidates.add(tf)
                                    let aggAdd = 0
                                    let aggRem = 0
                                    for (const abs of candidates) {
                                        const livePayload = emitLiveFileChangeIfChanged(abs)
                                        if (livePayload) {
                                            aggAdd += livePayload.added
                                            aggRem += livePayload.removed
                                            anyChanged = true
                                        }
                                    }
                                    if (anyChanged) {
                                        liveAdded = aggAdd
                                        liveRemoved = aggRem
                                    }
                                }
                                const isVerifyTool = ['bash', 'shell', 'exec', 'terminal'].includes(lowerTool)
                                if (!getModelControlsTodos() && lowerTool !== 'todowrite' && (isEditTool || isVerifyTool)) {
                                    const cur = getDefaultTasks()
                                    if (isEditTool && anyChanged) {
                                        const nextTasks = advanceShilpi2Tasks(cur, 'editing')
                                        if (JSON.stringify(nextTasks) !== JSON.stringify(cur)) {
                                            setDefaultTasks(nextTasks)
                                            emitEvent({
                                                runId,
                                                type: 'task_update',
                                                tasks: nextTasks,
                                                note: candPath
                                                    ? `Updated ${path.basename(candPath)}.`
                                                    : 'Applied file edits.',
                                            })
                                        }
                                    } else if (isVerifyTool && termEv && termEv.exit_code === 0) {
                                        const nextTasks = advanceShilpi2Tasks(cur, 'verifying')
                                        if (JSON.stringify(nextTasks) !== JSON.stringify(cur)) {
                                            setDefaultTasks(nextTasks)
                                            emitEvent({
                                                runId,
                                                type: 'task_update',
                                                tasks: nextTasks,
                                                note: 'Verified command execution.',
                                            })
                                        }
                                    }
                                }
                                void getHooksManager().runEvent({
                                    event: 'PostToolUse',
                                    tool: part.tool,
                                    args: input || {},
                                    result: (part.state as any).title || 'completed',
                                    workspaceRoot: workspaceRoot || directory,
                                    sessionId: currentSessionID || runId,
                                })
                                emitEvent({
                                    runId,
                                    type: 'tool_done',
                                    id: callId,
                                    tool: part.tool,
                                    label: formatToolLabel(part.tool, input),
                                    target: candPath,
                                    status: 'done',
                                    detail: termEv
                                        ? `exit=${termEv.exit_code}${termEv.output ? `\n${termEv.output.slice(0, 600)}` : ''}`
                                        : ((part.state as any).title || formatToolLabel(part.tool, input)),
                                    ...(typeof liveAdded === 'number' ? { added: liveAdded } : {}),
                                    ...(typeof liveRemoved === 'number' ? { removed: liveRemoved } : {}),
                                })
                            } else if (status === 'error') {
                                activeBashCallIds.delete(callId)
                                const termEv = extractTerminalEventFromToolPart(
                                    part.tool,
                                    status,
                                    input,
                                    part.state as any,
                                    directory
                                )
                                if (termEv && !emittedTerminalCallIds.has(callId)) {
                                    emittedTerminalCallIds.add(callId)
                                    bashApprovedInTurn = true
                                    ranCommands.push({
                                        command: termEv.command,
                                        output: termEv.output,
                                        exitCode: termEv.exit_code,
                                    })
                                    const tabMeta =
                                        bashTabMetaByCallId.get(callId) ||
                                        classifyTerminalTabForCommand(termEv.command, {
                                            explicitTabName:
                                                (typeof input?.tab_name === 'string' && input.tab_name) ||
                                                (typeof input?.tabName === 'string' && input.tabName) ||
                                                undefined,
                                            createNewTab: Boolean(input?.new_tab ?? input?.create_new_tab),
                                        })
                                    emitEvent({
                                        runId,
                                        type: 'terminal_cmd',
                                        command: termEv.command,
                                        cwd: termEv.cwd,
                                        output: termEv.output,
                                        exit_code: termEv.exit_code,
                                        ...tabMeta,
                                    })
                                }
                                void getHooksManager().runEvent({
                                    event: 'OnError',
                                    tool: part.tool,
                                    args: input || {},
                                    error: String((part.state as any).error || 'Tool failed'),
                                    workspaceRoot: workspaceRoot || directory,
                                    sessionId: currentSessionID || runId,
                                })
                                emitEvent({
                                    runId,
                                    type: 'tool_done',
                                    id: callId,
                                    tool: part.tool,
                                    label: formatToolLabel(part.tool, input),
                                    target: candPath,
                                    status: 'error',
                                    detail: (part.state as any).error || 'Tool execution failed',
                                })
                            }
                        }
                    }
                } else if (ev.type === 'todo.updated') {
                    emitModelTodoUpdate((ev as any).properties?.todos)
                } else if (ev.type === 'permission.asked') {
                    const props = ev.properties
                    void handlePermission(props.id, props.permission, props.patterns, props.metadata, false)
                } else if (ev.type === 'permission.v2.asked') {
                    const props = ev.properties
                    void handlePermission(props.id, props.action, props.resources, props.metadata, true)
                } else if (ev.type === 'question.asked') {
                    void client.question.reject({ requestID: ev.properties.id, directory }).catch(() => undefined)
                } else if (ev.type === 'session.diff') {
                    for (const d of ev.properties.diff || []) {
                        if (d.file) {
                            const abs = path.resolve(path.isAbsolute(d.file) ? d.file : path.resolve(directory, d.file))
                            touchedFiles.add(abs)
                            emitLiveFileChangeIfChanged(abs, d)
                        }
                    }
                } else if (ev.type === 'session.error') {
                    const errObj: any = ev.properties.error
                    const errMsg =
                        errObj?.data?.message ||
                        errObj?.message ||
                        errObj?.name ||
                        'Shilpi 2 model call failed.'
                    sessionErrorMessage = String(errMsg)
                }
            }
        } catch {
            // Stream ended or aborted
        }
    })()

    return {
        consumerPromise,
        stop: () => {
            sseActive = false
        },
        resetAttemptState: () => {
            sessionErrorMessage = null
            assistantMessageID = undefined
            accumulatedReasoning = ''
            lastReasoningPartId = null
            hasProducedActionOrText = false
        },
        getState: () => ({
            sessionErrorMessage,
            loopAbortReason,
            assistantMessageID,
            hasProducedActionOrText,
            bashApprovedInTurn,
            textPartsById,
            lastEmittedContentByPath,
        }),
        buildFileChangePayload,
        emitLiveFileChangeIfChanged,
    }
}
