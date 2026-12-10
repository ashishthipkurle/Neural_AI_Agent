import * as path from 'path'
import * as fs from 'fs'
import * as os from 'os'
import { createOpencodeClient, type OpencodeClient, type SnapshotFileDiff } from '@opencode-ai/sdk/v2/client'
import { getContextEngine } from './protocolsAndContext.ipc'
import { getHooksManager } from './automationAndPlugins.ipc'
import { getSecurityManager } from '../security/securityRefs'
import {
    DesktopPromptBuilder,
    formatDesktopCostReportMarkdown,
    loadDesktopPromptCachingPolicy,
    redactSecrets,
    type VolatileTurnContext,
} from '../services/promptBuilder'
import {
    advanceShilpi2Tasks,
    buildCompactCarryoverPrompt,
    buildShilpi2GroundedSummary,
    classifyOverflowRetryability,
    classifyTerminalTabForCommand,
    compactDiagnosticsForPrompt,
    estimateApproxTokens,
    isContinuationInstruction,
    isOpencodeCompactionText,
    isOpencodeOverflowOrRateError,
    isRunProjectInstruction,
    isTightTpmProvider,
    mapOpencodeTodosToTasks,
    resolveProjectLaunchCommand,
    resolveShilpi2SessionKey,
    sanitizeOpencodeTodosForProgress,
    type Shilpi2RanCommandRecord,
    type ShilpiTaskStep,
} from './opencodeHelpers'
import {
    buildDomainAwareTasks,
    detectPostEditVerificationSequence,
    isCasualGreetingPrompt,
    planPreFlightTokenBudget,
    runVerificationShellCommand,
} from './tokenBudgetAndVerifier'
import {
    formatOpencodeRunError,
    isLocalServerConnectionFailure,
    isOpencodeFallbackWorthyError,
} from './opencodeErrorHelper'
import {
    type ActiveRunState,
    type OpencodeProviderSettings,
    type OpencodeRunPayload,
    activeRuns,
    desktopCacheCoordinator,
    desktopCacheObserver,
    ensureOpencodeServer,
    getCurrentSettings,
    getServerUrl,
    hydrateFullSettings,
    isServerRunning,
    listAvailableOpencodeModels,
    mergeProviderSettingsSafe,
    normalizeSlashes,
    pendingPermissions,
    readAgentLlmProviderMetadata,
    recentServerLogs,
    refreshOllamaModels,
    resolveModelRef,
    resolveOpencodeBinary,
    sessionByWorkspace,
    sessionUsageByKey,
    setCurrentSettings,
    stopOpencodeServer,
} from './OpencodeProcessManager'
import {
    type OpencodeFileChangeRecord,
    type OpencodeStreamBridgeHandle,
    startOpencodeStreamBridge,
} from './OpencodeStreamBridge'

export type OpencodeEmitEvent = (payload: Record<string, unknown>) => void

export function handleOpencodeSetConfig(partial: Partial<OpencodeProviderSettings> & { __explicitReplace?: boolean }) {
    const explicitReplace = Boolean(partial?.__explicitReplace)
    const merged = mergeProviderSettingsSafe(getCurrentSettings(), partial, explicitReplace)
    setCurrentSettings(hydrateFullSettings(merged))
    return { ok: true }
}

export function handleOpencodeGetStatus() {
    const binPath = resolveOpencodeBinary()
    return {
        binaryFound: Boolean(binPath),
        binaryPath: binPath,
        running: isServerRunning(),
        serverUrl: getServerUrl(),
    }
}

export async function handleOpencodeListModels(partial?: Partial<OpencodeProviderSettings>) {
    return listAvailableOpencodeModels(partial)
}

export async function handleOpencodeAbort(runId: string) {
    const run = activeRuns.get(runId)
    if (!run) return { ok: false }
    run.cancelled = true
    for (const [reqId, entry] of pendingPermissions.entries()) {
        if (entry.sessionID === run.sessionID) {
            entry.resolveDecision('denied')
            pendingPermissions.delete(reqId)
        }
    }
    try {
        const url = getServerUrl()
        if (run.sessionID && url) {
            const client = createOpencodeClient({ baseUrl: url, directory: run.directory })
            await client.session.abort({ sessionID: run.sessionID, directory: run.directory })
        }
    } catch {
        // ignore abort RPC failures
    }
    run.abortController.abort()
    return { ok: true }
}

export function handleOpencodePermissionDecision(
    approvalId: string,
    decision: 'approved' | 'denied' | 'auto_approve'
) {
    const entry = pendingPermissions.get(approvalId)
    if (!entry) return { ok: false }
    pendingPermissions.delete(approvalId)
    entry.resolveDecision(decision)
    return { ok: true }
}

export function handleOpencodeCacheMetrics(filter?: { sessionId?: string; taskId?: string; limit?: number }) {
    const { promptCachingRaw } = readAgentLlmProviderMetadata()
    const policy = loadDesktopPromptCachingPolicy(promptCachingRaw)
    const summary = desktopCacheObserver.getSummary()
    const session = filter?.sessionId ? desktopCacheObserver.getSessionMetrics(filter.sessionId) : null
    const task = filter?.taskId ? desktopCacheObserver.getTaskMetrics(filter.taskId) : null
    const recent = desktopCacheObserver.recentCalls(filter?.limit ?? 25, filter)
    return {
        ok: true,
        summary,
        session,
        task,
        recent,
        policy,
        markdown: formatDesktopCostReportMarkdown({ summary, session, task, recent, policy }),
    }
}

export function handleOpencodePrewarm(payload?: {
    workspaceRoot?: string | null
    modelName?: string
    provider?: string
    chatSessionId?: string
}) {
    const hydrated = hydrateFullSettings(getCurrentSettings())
    setCurrentSettings(hydrated)
    const modelRef = resolveModelRef(payload?.modelName, hydrated, payload?.provider)
    if (!modelRef) {
        return { ok: true, prewarmed: false, reason: 'no_model_resolved' }
    }
    const { promptCachingRaw } = readAgentLlmProviderMetadata()
    const pol = loadDesktopPromptCachingPolicy(promptCachingRaw)
    const wsKey = payload?.workspaceRoot?.trim() ? path.resolve(payload.workspaceRoot.trim()) : 'scratch'
    const sessionKey = resolveShilpi2SessionKey(wsKey, modelRef, payload?.chatSessionId)
    const decision = desktopCacheCoordinator.evaluateTypingPrewarm({
        sessionKey,
        providerId: modelRef.providerID,
        modelName: modelRef.modelID,
        policy: pol,
    })
    if (!decision.allowed) {
        return { ok: true, prewarmed: false, reason: decision.reason }
    }
    const extraOllama = modelRef.providerID === 'ollama' ? [modelRef.modelID] : []
    void ensureOpencodeServer(extraOllama, payload?.workspaceRoot || null, modelRef).catch(() => undefined)
    return { ok: true, prewarmed: true, reason: decision.reason }
}

function hydrateRunSettings(payload: OpencodeRunPayload): OpencodeProviderSettings {
    let settings = getCurrentSettings()
    if (payload.providerSettings) {
        settings = mergeProviderSettingsSafe(settings, payload.providerSettings, false)
    }
    if (payload.apiKey && payload.provider) {
        const p = payload.provider.toLowerCase()
        if (p === 'anthropic') settings.anthropicKey = payload.apiKey
        if (p === 'openai') settings.openaiKey = payload.apiKey
        if (p === 'google' || p === 'gemini') settings.geminiKey = payload.apiKey
        if (p === 'openrouter') settings.openrouterKey = payload.apiKey
        if (p === 'deepseek') settings.deepseekKey = payload.apiKey
        if (p === 'groq') settings.groqKey = payload.apiKey
        if (p === 'huggingface_api' || p === 'huggingface') settings.huggingfaceKey = payload.apiKey
    }
    const hydrated = hydrateFullSettings(settings)
    setCurrentSettings(hydrated)
    return hydrated
}

function prepareWorkspaceAndSnapshots(payload: OpencodeRunPayload, runId: string) {
    let scratchDir: string | null = null
    const scratchVirtualMap = new Map<string, string>()
    const workspaceRoot = payload.workspaceRoot?.trim() ? path.resolve(payload.workspaceRoot.trim()) : null
    let directory = workspaceRoot || ''

    if (!directory) {
        scratchDir = path.join(os.tmpdir(), `sutra-opencode-${runId}`)
        fs.mkdirSync(scratchDir, { recursive: true })
        directory = scratchDir
        for (const f of payload.openFiles || []) {
            const rawPath = normalizeSlashes(f.path || '')
            if (!rawPath) continue
            const rel = rawPath.replace(/^unsaved\//i, '').replace(/^\/+/, '')
            if (!rel || /^[a-zA-Z]:\//.test(rel)) continue
            const target = path.join(scratchDir, rel)
            fs.mkdirSync(path.dirname(target), { recursive: true })
            fs.writeFileSync(target, f.content ?? '', 'utf8')
            scratchVirtualMap.set(path.resolve(target), rawPath)
        }
    }

    const preTurnSnapshots = new Map<string, string | null>()
    for (const f of payload.openFiles || []) {
        if (!workspaceRoot || !f.path) continue
        const abs = path.isAbsolute(f.path) ? path.resolve(f.path) : path.resolve(workspaceRoot, f.path)
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
            try {
                preTurnSnapshots.set(abs, fs.readFileSync(abs, 'utf8'))
            } catch {
                // ignore
            }
        }
    }

    return { scratchDir, scratchVirtualMap, workspaceRoot, directory, preTurnSnapshots }
}

function buildVolatileAndStableContext(params: {
    payload: OpencodeRunPayload
    modelRef: ReturnType<typeof resolveModelRef>
    isNewOrRotatedSession: boolean
    carryoverSeed: string
    scratchDir: string | null
}): { volatileContext: VolatileTurnContext; stableContext: string; baseSystem: string } {
    const { payload, modelRef, isNewOrRotatedSession, carryoverSeed, scratchDir } = params
    const isTightTpm = isTightTpmProvider(modelRef?.providerID)
    const isCasualTurn =
        Boolean(payload.casualChat) &&
        !(payload.contextFiles && payload.contextFiles.length > 0) &&
        !(payload.diagnostics && payload.diagnostics.trim())
    const isContinuation = isContinuationInstruction(payload.instruction)
    const maxFileChars = isTightTpm ? 1_400 : 12_000
    const maxHistItems = isTightTpm ? 2 : 6
    const maxHistChars = isTightTpm ? 200 : 800
    const seenContextPaths = new Set<string>()
    const instructionHasProblems = /\[Active Editor \/ LSP Problems\]/i.test(payload.instruction || '')

    const volatileContext: VolatileTurnContext = {}
    if (carryoverSeed) {
        volatileContext.carryoverContext = carryoverSeed
    }
    if (payload.activeFile && !isCasualTurn) {
        volatileContext.activeFile = scratchDir
            ? payload.activeFile.replace(/^unsaved\//i, '')
            : payload.activeFile
    }
    if (!isCasualTurn && payload.diagnostics && payload.diagnostics.trim() && !instructionHasProblems) {
        const compactDiag = compactDiagnosticsForPrompt(
            payload.diagnostics,
            isTightTpm ? 10 : 24,
            isTightTpm ? 750 : 2_400
        )
        if (compactDiag) {
            volatileContext.diagnostics = compactDiag
        }
    }
    const formatFileHeader = (filePath: string, content: string): string => {
        const text = content || ''
        const lines = text ? text.split(/\r?\n/).length : 0
        return text.length <= maxFileChars
            ? `${filePath} (complete file, ${lines} lines)`
            : `${filePath} (first ${maxFileChars} of ${text.length} chars, ${lines} total lines)`
    }
    if (payload.contextFiles && payload.contextFiles.length > 0) {
        const cfLines: string[] = ['Referenced context files:']
        for (const cf of payload.contextFiles) {
            const normCf = normalizeSlashes(cf.path).toLowerCase()
            seenContextPaths.add(normCf)
            const raw = cf.content || ''
            cfLines.push(`--- ${formatFileHeader(cf.path, raw)} ---\n${raw.slice(0, maxFileChars)}`)
        }
        volatileContext.contextFilesBlock = cfLines.join('\n')
    }
    if (!isCasualTurn && payload.openFiles && payload.openFiles.length > 0) {
        const dirtyFiles = payload.openFiles.filter(
            (f) => f.isDirty && !seenContextPaths.has(normalizeSlashes(f.path).toLowerCase())
        )
        if (dirtyFiles.length > 0) {
            const dirtyLines: string[] = ['Unsaved editor buffer contents (prefer these over disk when editing):']
            for (const df of dirtyFiles) {
                const targetPath = scratchDir ? df.path.replace(/^unsaved\//i, '') : df.path
                seenContextPaths.add(normalizeSlashes(df.path).toLowerCase())
                const raw = df.content || ''
                dirtyLines.push(`--- ${formatFileHeader(targetPath, raw)} ---\n${raw.slice(0, maxFileChars)}`)
            }
            volatileContext.unsavedBuffersBlock = dirtyLines.join('\n')
        }
        if (payload.activeFile && !(isTightTpm && !isNewOrRotatedSession && isContinuation)) {
            const normActive = normalizeSlashes(payload.activeFile).toLowerCase()
            const activeOpen = payload.openFiles.find(
                (f) => normalizeSlashes(f.path).toLowerCase() === normActive
            )
            const alreadyAttached = seenContextPaths.has(normActive)
            if (activeOpen && !alreadyAttached && activeOpen.content) {
                const targetPath = scratchDir ? activeOpen.path.replace(/^unsaved\//i, '') : activeOpen.path
                volatileContext.activeFileBufferBlock = `Current contents of active file (${formatFileHeader(targetPath, activeOpen.content)}):\n${activeOpen.content.slice(0, maxFileChars)}`
            }
        }
    }
    if ((isNewOrRotatedSession || !isTightTpm) && payload.history && payload.history.length > 0) {
        const recent = payload.history.slice(-maxHistItems)
        const histLines: string[] = ['Recent conversation context:']
        for (const h of recent) {
            const snippet = (h.content || '').slice(0, maxHistChars)
            histLines.push(`${h.role.toUpperCase()}: ${snippet}`)
        }
        volatileContext.recentHistoryBlock = histLines.join('\n')
    }

    const splitCtx = getContextEngine().buildSplitPromptContext(payload.workspaceRoot, payload.activeFile)
    const stableContext = !isTightTpm && splitCtx.stableBlock
        ? redactSecrets(splitCtx.stableBlock)
        : ''
    if (!isCasualTurn) {
        if (isTightTpm && isNewOrRotatedSession && splitCtx.promptBlock) {
            const trimmedBlock = splitCtx.promptBlock.slice(0, 260).trim()
            if (trimmedBlock) {
                volatileContext.extra = { workspace_rules_and_knowledge: trimmedBlock }
            }
        } else if (!isTightTpm && splitCtx.volatileBlock) {
            volatileContext.globRulesBlock = splitCtx.volatileBlock
        }
    }

    const baseSystem = isTightTpm
        ? 'Sutra Code context below. Call todowrite only once with concise steps; never mark a step completed until its edits/checks have actually completed cleanly. Prefer ./node_modules/.bin/tsc or local scripts over slow remote npx lookups.'
        : 'You are Shilpi 2 integrated inside Sutra Code IDE with full bash/terminal and file tools. ' +
          'For multi-step tasks, call todowrite early with 2-5 short, specific, actionable steps tailored directly to the user request (never generic boilerplate) and update step statuses live ONLY after each step actually finishes. ' +
          'When running multiple workflows (install/setup, tests, dev servers), you may invoke parallel bash calls or prefix `# tab: name` so Shilpi opens separate terminal tabs automatically. ' +
          'When asked to run, start, launch, or test a project/file: check the entry file/config first, run and verify it via bash (do not make unrequested rewrites if it already runs, and stop any temporary background test process started inside bash before finishing so the port stays free). ' +
          'Follow coding standards strictly, use complete provided file contents directly instead of redundant reads, and verify syntax cleanly (avoid unescaped backticks ` or ${...} inside JS template literal <script> blocks). ' +
          'When solving bugs or making edits, always explain concisely in your final reply: (1) why the issue was happening, (2) how you fixed or implemented it, and (3) what checks passed.'

    return { volatileContext, stableContext, baseSystem }
}

async function runPostEditVerificationLoop(params: {
    runId: string
    workspaceRoot: string
    directory: string
    sessionKey: string
    sessionID: string
    client: OpencodeClient
    modelRef: ReturnType<typeof resolveModelRef>
    activeSystemPrompt: string
    isTightTpmEarly: boolean
    instruction: string
    runState: ActiveRunState
    touchedFiles: Set<string>
    ranCommands: Shilpi2RanCommandRecord[]
    changedFileRecords: OpencodeFileChangeRecord[]
    streamBridge: OpencodeStreamBridgeHandle
    bashApprovedInTurn: boolean
    lastEmittedContentByPath: Map<string, string>
    emitEvent: OpencodeEmitEvent
    onSessionChanged: (nextId: string) => void
}): Promise<string> {
    const {
        runId, workspaceRoot, directory, sessionKey, client, modelRef,
        activeSystemPrompt, isTightTpmEarly, instruction, runState, touchedFiles,
        ranCommands, changedFileRecords, streamBridge, bashApprovedInTurn,
        lastEmittedContentByPath, emitEvent, onSessionChanged,
    } = params
    let sessionID = params.sessionID

    const verifyQueue = detectPostEditVerificationSequence(
        workspaceRoot,
        changedFileRecords.map((f) => f.rel_path || f.name),
        ranCommands
    )
    const executeVerifyStep = async (
        candidate: { command: string; label: string },
        callId: string,
        stepLabel: string
    ) => {
        const verifyTabMeta = classifyTerminalTabForCommand(candidate.command)
        emitEvent({
            runId,
            type: 'tool_start',
            id: callId,
            tool: 'verify',
            label: stepLabel,
            target: candidate.label,
            detail: candidate.command,
        })
        const res = await runVerificationShellCommand(candidate.command, directory, 45000)
        ranCommands.push({ command: candidate.command, output: res.output, exitCode: res.exitCode })
        emitEvent({
            runId,
            type: 'terminal_cmd',
            command: candidate.command,
            cwd: workspaceRoot,
            output: res.output,
            exit_code: res.exitCode,
            ...verifyTabMeta,
        })
        emitEvent({
            runId,
            type: 'tool_done',
            id: callId,
            tool: 'verify',
            label: stepLabel,
            target: candidate.label,
            status: res.exitCode === 0 ? 'done' : 'error',
            detail: `exit=${res.exitCode}${res.output ? `\n${res.output.slice(0, 600)}` : ''}`,
        })
        return res
    }

    const verifiedNotes: string[] = []
    for (let qIdx = 0; qIdx < verifyQueue.length; qIdx++) {
        if (runState.cancelled) break
        const verifyCandidate = verifyQueue[qIdx]
        const secMgr = getSecurityManager()
        const policyEval = secMgr.evaluateTerminalCommand(verifyCandidate.command, workspaceRoot)
        const verifyPermitted =
            policyEval.decision === 'allow' ||
            (policyEval.decision !== 'deny' && (runState.sessionAllowAllBash || bashApprovedInTurn))
        if (!verifyPermitted) continue

        let vRes = await executeVerifyStep(
            verifyCandidate,
            `verify_${qIdx}_${runId}`,
            qIdx === 0 ? 'Verifying' : 'Verifying Tests'
        )

        if (vRes.exitCode !== 0 && !runState.cancelled && sessionID) {
            emitEvent({
                runId,
                type: 'status',
                phase: 'coding',
                text: `Fixing ${verifyCandidate.label} errors`,
            })
            try {
                const errExcerpt = vRes.output.slice(0, isTightTpmEarly ? 850 : 2400)
                let repairPromptText = `[Autonomous Verification Failure]\nCommand \`${verifyCandidate.command}\` failed with exit code ${vRes.exitCode}:\n\`\`\`\n${errExcerpt}\n\`\`\`\nFix the reported errors directly and cleanly.`
                let repairSessionId: string = sessionID
                const repairUsageMeta = sessionUsageByKey.get(sessionKey)
                const repairBudget = planPreFlightTokenBudget({
                    providerID: modelRef?.providerID,
                    systemPrompt: activeSystemPrompt,
                    userInstruction: repairPromptText,
                    sessionHasHistory: true,
                    prevSessionTokens: repairUsageMeta?.lastTokens || 2400,
                })
                if (repairBudget.tightTpm && repairBudget.action === 'rotate_compact') {
                    const compactState = buildCompactCarryoverPrompt({
                        instruction,
                        previousSummary: repairUsageMeta?.lastSummary,
                        touchedFiles: Array.from(touchedFiles).map((p) =>
                            normalizeSlashes(path.relative(workspaceRoot, p))
                        ),
                        ranCommands,
                        maxChars: 700,
                    })
                    try {
                        const freshRepair = await client.session.create({
                            directory,
                            title: `${path.basename(workspaceRoot)} Verify Repair`,
                        })
                        if (freshRepair.data?.id) {
                            repairSessionId = freshRepair.data.id
                            sessionID = repairSessionId
                            runState.sessionID = repairSessionId
                            sessionByWorkspace.set(sessionKey, repairSessionId)
                            sessionUsageByKey.delete(sessionKey)
                            onSessionChanged(repairSessionId)
                            if (compactState) {
                                repairPromptText = `${compactState}\n\n${repairPromptText}`
                            }
                        }
                    } catch {
                        // Keep existing session if rotation fails
                    }
                }

                await client.session.prompt(
                    {
                        sessionID: repairSessionId,
                        directory,
                        model: modelRef,
                        system: activeSystemPrompt,
                        parts: [{ type: 'text', text: repairPromptText }],
                    },
                    { signal: runState.abortController.signal }
                )
                for (const absPath of touchedFiles) {
                    const updatedPayload = streamBridge.buildFileChangePayload(absPath)
                    if (!updatedPayload) continue
                    const idx = changedFileRecords.findIndex(
                        (c) => c.file_path.toLowerCase() === updatedPayload.file_path.toLowerCase()
                    )
                    if (idx >= 0) changedFileRecords[idx] = updatedPayload
                    else changedFileRecords.push(updatedPayload)
                    if (lastEmittedContentByPath.get(absPath) !== updatedPayload.new_content) {
                        lastEmittedContentByPath.set(absPath, updatedPayload.new_content)
                        emitEvent({ runId, type: 'file_change', file: updatedPayload })
                    }
                }
                vRes = await executeVerifyStep(
                    verifyCandidate,
                    `verify_retry_${qIdx}_${runId}`,
                    'Re-verifying'
                )
            } catch {
                // Repair attempt failed safely; keep original error status
            }
        }

        if (vRes.exitCode === 0) {
            verifiedNotes.push(`Verified with \`${verifyCandidate.command}\` (exit 0).`)
        } else {
            verifiedNotes.push(
                `Verification \`${verifyCandidate.command}\` failed (exit ${vRes.exitCode}):\n\`\`\`\n${vRes.output.slice(0, 800)}\n\`\`\``
            )
            break
        }
    }
    return verifiedNotes.length > 0 ? `\n\n${verifiedNotes.join('\n')}` : ''
}

export async function handleOpencodeRun(payload: OpencodeRunPayload, emitEvent: OpencodeEmitEvent) {
    const { runId } = payload
    const settings = hydrateRunSettings(payload)

    await refreshOllamaModels(settings.ollamaUrl)
    const modelRef = resolveModelRef(payload.modelName, settings, payload.provider)
    const extraOllama = modelRef?.providerID === 'ollama' ? [modelRef.modelID] : []

    const {
        scratchDir,
        scratchVirtualMap,
        workspaceRoot,
        directory,
        preTurnSnapshots,
    } = prepareWorkspaceAndSnapshots(payload, runId)

    const runState: ActiveRunState = {
        runId,
        directory,
        cancelled: false,
        abortController: new AbortController(),
        sessionAllowAllBash: Boolean(payload.autoApproveCommands),
    }
    activeRuns.set(runId, runState)

    const wsKey = workspaceRoot || `scratch:${runId}`
    const sessionKey = resolveShilpi2SessionKey(wsKey, modelRef, payload.chatSessionId)
    let emittedInitialTasks = false
    let modelControlsTodos = false
    let modelTodoSteps: ShilpiTaskStep[] = []
    let lastEmittedTodosJson = ''
    let lastEmittedCompletedTodos = 0
    const ranCommands: Shilpi2RanCommandRecord[] = []
    const touchedFiles = new Set<string>()
    const restoreReviewDiskSnapshots = () => {
        if (!payload.askBeforeEditing || !workspaceRoot) return
        for (const [absPath, beforeContent] of preTurnSnapshots.entries()) {
            if (!touchedFiles.has(absPath)) continue
            try {
                if (beforeContent === null) {
                    if (fs.existsSync(absPath)) fs.unlinkSync(absPath)
                } else {
                    fs.mkdirSync(path.dirname(absPath), { recursive: true })
                    fs.writeFileSync(absPath, beforeContent, 'utf8')
                }
            } catch {
                // ignore rollback errors
            }
        }
    }
    let defaultTasks: ShilpiTaskStep[] = buildDomainAwareTasks(payload.instruction, payload.activeFile)

    const emitModelTodoUpdate = (rawTodos: unknown) => {
        const mappedTodosRaw = mapOpencodeTodosToTasks(rawTodos)
        if (mappedTodosRaw.length === 0) return
        // Prevent LLM from optimistically marking steps completed before any edit or command has finished
        const hasAnyRealWorkDone = touchedFiles.size > 0 || ranCommands.length > 0
        const mappedTodos: ShilpiTaskStep[] = sanitizeOpencodeTodosForProgress(mappedTodosRaw, hasAnyRealWorkDone)
        const serialized = JSON.stringify(mappedTodos)
        if (serialized === lastEmittedTodosJson) return
        lastEmittedTodosJson = serialized
        modelControlsTodos = true
        emittedInitialTasks = true
        modelTodoSteps = mappedTodos
        const completedTodos = mappedTodos.filter((td) => td.status === 'completed')
        const shouldAttachNote = completedTodos.length > lastEmittedCompletedTodos
        lastEmittedCompletedTodos = completedTodos.length
        emitEvent({
            runId,
            type: 'task_update',
            tasks: mappedTodos,
            ...(shouldAttachNote && completedTodos.length > 0
                ? { note: `Completed: ${completedTodos[completedTodos.length - 1].title}` }
                : {}),
        })
    }

    let streamAbortReason: string | null = null
    try {
        emitEvent({ runId, type: 'status', phase: 'initializing', text: 'Working' })
        const { client: makeClient } = await ensureOpencodeServer(extraOllama, payload.workspaceRoot, modelRef)
        let client = makeClient(directory)

        const isTightTpmEarly = isTightTpmProvider(modelRef?.providerID)
        if (payload.freshSession || !payload.history || payload.history.length === 0) {
            sessionByWorkspace.delete(sessionKey)
            sessionUsageByKey.delete(sessionKey)
        }
        let sessionID = sessionByWorkspace.get(sessionKey)
        let carryoverSeed = ''
        const prevUsageMeta = sessionUsageByKey.get(sessionKey)
        if (
            sessionID &&
            isTightTpmEarly &&
            prevUsageMeta &&
            prevUsageMeta.sessionID === sessionID &&
            (prevUsageMeta.lastTokens >= 4800 || prevUsageMeta.turns >= 3)
        ) {
            carryoverSeed = buildCompactCarryoverPrompt({
                instruction: payload.instruction,
                previousSummary: prevUsageMeta.lastSummary,
                touchedFiles: prevUsageMeta.lastFiles,
                history: payload.history,
                maxChars: 900,
            })
            sessionByWorkspace.delete(sessionKey)
            sessionUsageByKey.delete(sessionKey)
            sessionID = undefined
        }
        const isNewOrRotatedSession = !sessionID
        if (!sessionID) {
            let created: any
            try {
                created = await client.session.create({
                    directory,
                    title: workspaceRoot ? path.basename(workspaceRoot) : 'Sutra Code Scratch',
                })
            } catch (createErr) {
                if (!isLocalServerConnectionFailure(createErr)) throw createErr
                stopOpencodeServer()
                const restarted = await ensureOpencodeServer(extraOllama, payload.workspaceRoot, modelRef)
                client = restarted.client(directory)
                created = await client.session.create({
                    directory,
                    title: workspaceRoot ? path.basename(workspaceRoot) : 'Sutra Code Scratch',
                })
            }
            sessionID = created.data?.id
            if (!sessionID) {
                throw new Error('Shilpi 2 server did not return a valid session ID.')
            }
            sessionByWorkspace.set(sessionKey, sessionID)
        }
        runState.sessionID = sessionID

        const streamBridge = await startOpencodeStreamBridge({
            runId,
            sessionKey,
            getSessionID: () => sessionID,
            directory,
            workspaceRoot,
            client,
            runState,
            preTurnSnapshots,
            touchedFiles,
            scratchVirtualMap,
            ranCommands,
            getDefaultTasks: () => defaultTasks,
            setDefaultTasks: (tasks) => {
                defaultTasks = tasks
            },
            emitModelTodoUpdate,
            getModelControlsTodos: () => modelControlsTodos,
            getEmittedInitialTasks: () => emittedInitialTasks,
            setEmittedInitialTasks: (val) => {
                emittedInitialTasks = val
            },
            initialBashApprovedInTurn: Boolean(runState.sessionAllowAllBash),
            emitEvent,
        })

        const { volatileContext, stableContext, baseSystem } = buildVolatileAndStableContext({
            payload,
            modelRef,
            isNewOrRotatedSession,
            carryoverSeed,
            scratchDir,
        })

        let budgetedVolatile: VolatileTurnContext = { ...volatileContext }
        const preFlightPlan = planPreFlightTokenBudget({
            providerID: modelRef?.providerID,
            systemPrompt: `${baseSystem}\n${stableContext || ''}`,
            volatileContext: Object.fromEntries(
                Object.entries(volatileContext || {}).filter(([, v]) => typeof v === 'string')
            ) as Record<string, string>,
            userInstruction: payload.instruction,
            sessionHasHistory: !isNewOrRotatedSession,
            prevSessionTokens: prevUsageMeta?.lastTokens || 0,
        })
        if (preFlightPlan.tightTpm && preFlightPlan.action !== 'ok') {
            const nextV: Record<string, any> = {}
            for (const [k, v] of Object.entries(volatileContext || {})) {
                if (k === 'extra') {
                    nextV.extra = v
                } else if (k in preFlightPlan.trimmedVolatileContext) {
                    nextV[k] = preFlightPlan.trimmedVolatileContext[k]
                }
            }
            budgetedVolatile = nextV as VolatileTurnContext

            if (preFlightPlan.action === 'rotate_compact' && sessionID) {
                const proactiveCarryover = buildCompactCarryoverPrompt({
                    instruction: payload.instruction,
                    previousSummary: prevUsageMeta?.lastSummary,
                    touchedFiles: Array.from(touchedFiles).map((p) =>
                        workspaceRoot ? normalizeSlashes(path.relative(workspaceRoot, p)) : path.basename(p)
                    ),
                    ranCommands,
                    history: payload.history,
                    maxChars: 900,
                })
                sessionByWorkspace.delete(sessionKey)
                sessionUsageByKey.delete(sessionKey)
                try {
                    const rotated = await client.session.create({
                        directory,
                        title: workspaceRoot ? path.basename(workspaceRoot) : 'Sutra Code Scratch',
                    })
                    if (rotated.data?.id) {
                        sessionID = rotated.data.id
                        runState.sessionID = sessionID
                        sessionByWorkspace.set(sessionKey, sessionID)
                        budgetedVolatile = {
                            ...budgetedVolatile,
                            carryoverContext: proactiveCarryover,
                        }
                    }
                } catch {
                    // Continue on existing session if rotation fails
                }
            }
        }

        const promptBundle = DesktopPromptBuilder.build({
            baseSystem,
            stableContext,
            userInstruction: payload.instruction,
            volatileContext: budgetedVolatile,
        })
        const fullSystemPrompt = promptBundle.systemPrompt

        const parts: Array<any> = [{ type: 'text', text: promptBundle.userText }]
        if (payload.images && payload.images.length > 0) {
            for (const img of payload.images) {
                if (img.dataUrl) {
                    parts.push({
                        type: 'file',
                        mime: img.mimeType || 'image/png',
                        filename: img.name || 'image.png',
                        url: img.dataUrl,
                    })
                }
            }
        }

        emitEvent({
            runId,
            type: 'status',
            phase: 'thinking',
            text: 'Thinking',
        })

        const { promptCachingRaw } = readAgentLlmProviderMetadata()
        const activeCachePolicy = loadDesktopPromptCachingPolicy(promptCachingRaw)
        desktopCacheCoordinator.lockSessionModel(
            sessionKey,
            modelRef?.providerID || 'auto',
            modelRef?.modelID || 'auto'
        )
        const turnStartedAtMs = Date.now()
        desktopCacheCoordinator.recordTurnStart({
            sessionKey,
            providerId: modelRef?.providerID || 'ollama',
            modelName: modelRef?.modelID || '',
            prefixHash: promptBundle.hashes.prefixHash,
            prefixTokens: Math.ceil((fullSystemPrompt.length + promptBundle.toolsJson.length) / 4),
            policy: activeCachePolicy,
        })

        let promptRes: any = null
        let activeSystemPrompt = fullSystemPrompt
        let activeParts = parts
        const maxOverflowRetries = isTightTpmEarly ? 2 : 1
        let overflowRetries = 0
        let connectionRetried = false
        while (true) {
            const stBefore = streamBridge.getState()
            try {
                promptRes = await client.session.prompt(
                    {
                        sessionID,
                        directory,
                        model: modelRef,
                        parts: activeParts,
                        system: activeSystemPrompt,
                    },
                    { signal: runState.abortController.signal }
                )
            } catch (promptCallErr) {
                if (
                    !connectionRetried &&
                    !stBefore.hasProducedActionOrText &&
                    !runState.cancelled &&
                    isLocalServerConnectionFailure(promptCallErr)
                ) {
                    connectionRetried = true
                    stopOpencodeServer()
                    const restarted = await ensureOpencodeServer(extraOllama, payload.workspaceRoot, modelRef)
                    client = restarted.client(directory)
                    const recreated = await client.session.create({
                        directory,
                        title: workspaceRoot ? path.basename(workspaceRoot) : 'Sutra Code Scratch',
                    })
                    if (recreated.data?.id) {
                        sessionID = recreated.data.id
                        runState.sessionID = sessionID
                        sessionByWorkspace.set(sessionKey, sessionID)
                        continue
                    }
                }
                throw promptCallErr
            }

            const promptErrPre: any = promptRes?.error
            const infoErrPre: any = (promptRes?.data?.info as any)?.error
            if (!streamBridge.getState().sessionErrorMessage && (promptErrPre || infoErrPre)) {
                await new Promise((r) => setTimeout(r, 80))
            }

            const bridgeState = streamBridge.getState()
            streamAbortReason = bridgeState.loopAbortReason
            const attemptCompletedWithOutput = Boolean(
                !promptErrPre &&
                !infoErrPre &&
                ((promptRes?.data?.parts && promptRes.data.parts.length > 0) || bridgeState.hasProducedActionOrText)
            )
            const attemptErr =
                bridgeState.loopAbortReason ||
                (attemptCompletedWithOutput ? null : bridgeState.sessionErrorMessage) ||
                (promptErrPre ? (promptErrPre?.data?.message || promptErrPre?.message || promptErrPre?.name || 'Shilpi 2 prompt failed') : null) ||
                (infoErrPre ? (infoErrPre?.data?.message || infoErrPre?.message || infoErrPre?.name || 'Shilpi 2 model call failed') : null)

            const retryDecision =
                attemptErr && overflowRetries < maxOverflowRetries && !runState.cancelled && !bridgeState.loopAbortReason
                    ? classifyOverflowRetryability(String(attemptErr))
                    : { retryable: false, waitMs: 0 }
            if (!retryDecision.retryable) break

            overflowRetries += 1
            const retryCarryover = buildCompactCarryoverPrompt({
                instruction: payload.instruction,
                previousSummary: prevUsageMeta?.lastSummary,
                touchedFiles: Array.from(touchedFiles).map((p) =>
                    workspaceRoot ? normalizeSlashes(path.relative(workspaceRoot, p)) : path.basename(p)
                ),
                ranCommands,
                tasks: modelControlsTodos && modelTodoSteps.length > 0 ? modelTodoSteps : defaultTasks,
                history: payload.history,
                maxChars: isTightTpmEarly ? 650 : 950,
            })
            sessionByWorkspace.delete(sessionKey)
            sessionUsageByKey.delete(sessionKey)
            emitEvent({
                runId,
                type: 'status',
                phase: 'thinking',
                text: 'Compacting context & retrying',
            })
            if (retryDecision.waitMs > 0) {
                const sleepMs = Math.min(retryDecision.waitMs + 300, 8800)
                await new Promise<void>((resolve) => {
                    const timer = setTimeout(() => {
                        runState.abortController.signal.removeEventListener('abort', onAbort)
                        resolve()
                    }, sleepMs)
                    const onAbort = () => {
                        clearTimeout(timer)
                        resolve()
                    }
                    if (runState.abortController.signal.aborted) {
                        onAbort()
                    } else {
                        runState.abortController.signal.addEventListener('abort', onAbort, { once: true })
                    }
                })
            }
            if (runState.cancelled) break

            const rotated = await client.session.create({
                directory,
                title: workspaceRoot ? path.basename(workspaceRoot) : 'Sutra Code Scratch',
            })
            const rotatedId = rotated.data?.id
            if (!rotatedId) break
            sessionID = rotatedId
            runState.sessionID = rotatedId
            sessionByWorkspace.set(sessionKey, rotatedId)

            streamBridge.resetAttemptState()
            const retryBundle = DesktopPromptBuilder.build({
                baseSystem: isTightTpmEarly
                    ? 'Continue in compact mode from progress below; complete remaining edits and verification concisely.'
                    : baseSystem,
                stableContext: isTightTpmEarly ? '' : stableContext,
                userInstruction: payload.instruction,
                volatileContext: retryCarryover ? { carryoverContext: retryCarryover } : undefined,
            })
            activeSystemPrompt = retryBundle.systemPrompt
            activeParts = [
                { type: 'text', text: retryBundle.userText },
                ...parts.slice(1),
            ]
        }

        streamBridge.stop()
        runState.abortController.abort()
        await streamBridge.consumerPromise.catch(() => undefined)

        const finalBridgeState = streamBridge.getState()
        streamAbortReason = finalBridgeState.loopAbortReason

        if (runState.cancelled) {
            restoreReviewDiskSnapshots()
            emitEvent({ runId, type: 'aborted', text: 'Stopped by user.' })
            return { ok: false, aborted: true }
        }

        const infoErrorObj: any = (promptRes?.data?.info as any)?.error
        const promptErrObj: any = promptRes?.error
        const promptCompletedWithOutput = Boolean(
            !promptErrObj &&
            !infoErrorObj &&
            ((promptRes?.data?.parts && promptRes.data.parts.length > 0) || finalBridgeState.hasProducedActionOrText)
        )
        const resolvedError =
            finalBridgeState.loopAbortReason ||
            (promptCompletedWithOutput ? null : finalBridgeState.sessionErrorMessage) ||
            (promptErrObj ? (promptErrObj?.data?.message || promptErrObj?.message || promptErrObj?.name || 'Shilpi 2 prompt failed') : null) ||
            (infoErrorObj ? (infoErrorObj?.data?.message || infoErrorObj?.message || infoErrorObj?.name || 'Shilpi 2 model call failed') : null)

        if (resolvedError) {
            sessionByWorkspace.delete(sessionKey)
            sessionUsageByKey.delete(sessionKey)
            restoreReviewDiskSnapshots()
            const errStr = formatOpencodeRunError(resolvedError, {
                recentLogs: recentServerLogs,
                serverUrl: getServerUrl(),
                modelLabel: modelRef ? `${modelRef.providerID}/${modelRef.modelID}` : payload.modelName,
                sandboxNetworkOff: getSecurityManager().getPolicy().sandboxNetworkOff,
            })
            const shouldFallback = Boolean(
                payload.autoFallback &&
                (Boolean(finalBridgeState.loopAbortReason) ||
                    isOpencodeOverflowOrRateError(errStr) ||
                    isOpencodeFallbackWorthyError(errStr))
            )
            if (shouldFallback) {
                return { ok: false, fallbackToClassic: true, error: errStr }
            }
            if (modelControlsTodos && modelTodoSteps.length > 0) {
                const failedTodos = modelTodoSteps.map((td) =>
                    td.status === 'in_progress' ? { ...td, status: 'failed' as const } : td
                )
                emitEvent({ runId, type: 'task_update', tasks: failedTodos })
            } else if (emittedInitialTasks) {
                emitEvent({ runId, type: 'task_update', tasks: advanceShilpi2Tasks(defaultTasks, 'failed') })
            }
            const errCode = /more system memory|insufficient memory/i.test(errStr)
                ? 507
                : isOpencodeOverflowOrRateError(errStr)
                ? 429
                : 500
            const errTitle =
                errCode === 507
                    ? 'Insufficient system memory'
                    : errCode === 429
                    ? 'Provider Rate / Size Limit'
                    : 'Shilpi 2 Error'
            emitEvent({
                runId,
                type: 'error',
                code: errCode,
                title: errTitle,
                message: errStr,
            })
            await new Promise((r) => setTimeout(r, 25))
            return { ok: false, error: errStr }
        }

        const msgId = promptRes?.data?.info?.id || finalBridgeState.assistantMessageID
        let sessionDiffs: SnapshotFileDiff[] = []
        if (msgId) {
            try {
                const diffRes = await client.session.diff({ sessionID, directory, messageID: msgId })
                sessionDiffs = diffRes.data || []
            } catch {
                // ignore
            }
        }
        for (const d of sessionDiffs) {
            if (d.file) {
                const abs = path.isAbsolute(d.file) ? path.resolve(d.file) : path.resolve(directory, d.file)
                touchedFiles.add(abs)
            }
        }

        const changedFileRecords: OpencodeFileChangeRecord[] = []
        for (const absPath of touchedFiles) {
            const matchingDiff = sessionDiffs.find((sd) => {
                if (!sd.file) return false
                const sdAbs = path.isAbsolute(sd.file) ? path.resolve(sd.file) : path.resolve(directory, sd.file)
                return sdAbs.toLowerCase() === absPath.toLowerCase()
            })
            const filePayload = streamBridge.buildFileChangePayload(absPath, matchingDiff)
            if (!filePayload) continue

            const beforeContent = filePayload.original_content
            const existedBefore = !filePayload.is_new

            if (payload.askBeforeEditing && workspaceRoot) {
                try {
                    if (!existedBefore) {
                        if (fs.existsSync(absPath)) fs.unlinkSync(absPath)
                    } else {
                        fs.mkdirSync(path.dirname(absPath), { recursive: true })
                        fs.writeFileSync(absPath, beforeContent, 'utf8')
                    }
                } catch {
                    // ignore rollback errors
                }
            }

            if (finalBridgeState.lastEmittedContentByPath.get(absPath) !== filePayload.new_content) {
                finalBridgeState.lastEmittedContentByPath.set(absPath, filePayload.new_content)
                emitEvent({
                    runId,
                    type: 'file_change',
                    file: filePayload,
                })
            }
            changedFileRecords.push(filePayload)
        }

        let autoVerifySummaryNote = ''
        const canAutoVerify =
            !payload.askBeforeEditing &&
            Boolean(workspaceRoot) &&
            changedFileRecords.length > 0 &&
            !runState.cancelled &&
            !isRunProjectInstruction(payload.instruction) &&
            !isCasualGreetingPrompt(payload.instruction)

        if (canAutoVerify && workspaceRoot) {
            autoVerifySummaryNote = await runPostEditVerificationLoop({
                runId,
                workspaceRoot,
                directory,
                sessionKey,
                sessionID,
                client,
                modelRef,
                activeSystemPrompt,
                isTightTpmEarly,
                instruction: payload.instruction,
                runState,
                touchedFiles,
                ranCommands,
                changedFileRecords,
                streamBridge,
                bashApprovedInTurn: finalBridgeState.bashApprovedInTurn,
                lastEmittedContentByPath: finalBridgeState.lastEmittedContentByPath,
                emitEvent,
                onSessionChanged: (nextId) => {
                    sessionID = nextId
                },
            })
        }

        const returnedParts = promptRes?.data?.parts || []
        const finalTextChunks: string[] = []
        for (const p of returnedParts) {
            if (p.type === 'text' && p.text && !isOpencodeCompactionText(p.text)) {
                finalTextChunks.push(p.text)
            }
        }
        const rawResponseText =
            finalTextChunks.join('\n').trim() ||
            Array.from(finalBridgeState.textPartsById.values()).map((v) => v.text).join('\n').trim()
        const isRunIntent = isRunProjectInstruction(payload.instruction)
        const hasUnacceptedEdits = Boolean(payload.askBeforeEditing && changedFileRecords.length > 0)
        let launchedInTerminalCmd: string | null = null
        const candidateLaunchCmd = resolveProjectLaunchCommand({
            instruction: payload.instruction,
            directory,
            activeFile: payload.activeFile,
            ranCommands,
            hasUnacceptedEdits,
        })
        if (candidateLaunchCmd && workspaceRoot) {
            const secMgr = getSecurityManager()
            const policyEval = secMgr.evaluateTerminalCommand(candidateLaunchCmd, workspaceRoot)
            let launchPermitted = false
            if (policyEval.decision === 'allow' || (policyEval.decision !== 'deny' && (runState.sessionAllowAllBash || finalBridgeState.bashApprovedInTurn))) {
                launchPermitted = true
            } else if (policyEval.decision === 'ask' && !runState.cancelled) {
                const reqId = `launch_${runId}`
                const decision = await new Promise<'approved' | 'denied' | 'auto_approve'>((resolve) => {
                    pendingPermissions.set(reqId, {
                        requestID: reqId,
                        sessionID: sessionID || runId,
                        directory,
                        isV2: false,
                        resolveDecision: resolve,
                    })
                    emitEvent({
                        runId,
                        type: 'command_approval',
                        approval_id: reqId,
                        command: candidateLaunchCmd,
                        cwd: directory,
                        reason: 'Run project command in the integrated IDE terminal.',
                    })
                })
                if (decision === 'auto_approve') {
                    runState.sessionAllowAllBash = true
                    launchPermitted = true
                } else if (decision === 'approved') {
                    launchPermitted = true
                }
            }
            if (launchPermitted) {
                launchedInTerminalCmd = candidateLaunchCmd
                emitEvent({
                    runId,
                    type: 'terminal_cmd',
                    command: candidateLaunchCmd,
                    cwd: workspaceRoot,
                    execute_in_pty: true,
                    ...classifyTerminalTabForCommand(candidateLaunchCmd, { executeInPty: true }),
                })
            }
        }

        let responseText = buildShilpi2GroundedSummary(
            rawResponseText,
            changedFileRecords.map((f) => ({
                name: f.name,
                is_new: f.is_new,
                added: f.added,
                removed: f.removed,
            })),
            Boolean(payload.askBeforeEditing)
        )
        if (launchedInTerminalCmd) {
            responseText = `${responseText}\n\nStarted \`${launchedInTerminalCmd}\` in the integrated **Terminal** below.`
        } else if (isRunIntent && hasUnacceptedEdits) {
            responseText = `${responseText}\n\n> **Review mode:** Updated code is staged for review and not saved to disk yet. Click **Accept all** below to save your changes (or switch **Review** to **Auto** so edits apply and run automatically).`
        }
        if (autoVerifySummaryNote && !responseText.includes('Verified with `')) {
            responseText = `${responseText}${autoVerifySummaryNote}`
        }

        const finalTasksToEmit = modelControlsTodos && modelTodoSteps.length > 0
            ? modelTodoSteps.map((td) =>
                td.status === 'pending' || td.status === 'in_progress'
                    ? { ...td, status: 'completed' as const }
                    : td
            )
            : (!modelControlsTodos && (emittedInitialTasks || changedFileRecords.length > 0))
              ? advanceShilpi2Tasks(defaultTasks, 'completed')
              : null
        if (!modelControlsTodos && finalTasksToEmit) {
            defaultTasks = finalTasksToEmit
        }

        void getHooksManager().runEvent({
            event: 'OnStop',
            summary: responseText,
            workspaceRoot: workspaceRoot || directory,
            sessionId: sessionID || runId,
        })

        const msgInfo: any = promptRes?.data?.info || {}
        const rawTok: any = msgInfo.tokens
        const measuredTokens =
            rawTok && typeof rawTok === 'object'
                ? Math.max(
                      Number(rawTok.total || 0),
                      Number(rawTok.input || 0) + Number(rawTok.output || 0) + Number(rawTok.cache?.read || 0)
                  )
                : estimateApproxTokens(`${activeSystemPrompt}\n${payload.instruction}\n${rawResponseText}`)
        if (sessionID) {
            const prevMeta = sessionUsageByKey.get(sessionKey)
            sessionUsageByKey.set(sessionKey, {
                sessionID,
                lastTokens: measuredTokens,
                turns: (prevMeta && prevMeta.sessionID === sessionID ? prevMeta.turns : 0) + 1,
                lastFiles: changedFileRecords.map((f) => f.rel_path || f.name),
                lastSummary: rawResponseText.slice(0, 260),
            })
        }
        const cacheCallTelemetry = desktopCacheObserver.recordCall({
            sessionId: sessionKey,
            taskId: runId,
            providerId: modelRef?.providerID || 'ollama',
            modelName: modelRef?.modelID || 'auto',
            latencyMs: Date.now() - turnStartedAtMs,
            bundleHashes: promptBundle.hashes,
            rawUsage: rawTok && typeof rawTok === 'object' ? rawTok : undefined,
            fallbackInputTokens: measuredTokens,
            fallbackOutputTokens: Number(rawTok?.output || 0),
            nowMs: turnStartedAtMs,
            policy: activeCachePolicy,
        })
        const cacheSessionMetrics = desktopCacheObserver.getSessionMetrics(sessionKey)

        const finalPayload = {
            runId,
            type: 'final',
            summary: responseText,
            ...(finalTasksToEmit ? { tasks: finalTasksToEmit } : {}),
            files_changed: changedFileRecords,
            total_added: changedFileRecords.reduce((a, b) => a + b.added, 0),
            total_removed: changedFileRecords.reduce((a, b) => a + b.removed, 0),
            model_used: modelRef ? `shilpi2:${modelRef.providerID}/${modelRef.modelID}` : 'shilpi2:auto',
            ask_before_editing: Boolean(payload.askBeforeEditing),
            usage: msgInfo.tokens && typeof msgInfo.tokens === 'object' ? msgInfo.tokens : undefined,
            cost: typeof msgInfo.cost === 'number' ? msgInfo.cost : cacheCallTelemetry.costUsd,
            cache_metrics: {
                call: cacheCallTelemetry,
                session: cacheSessionMetrics,
            },
        }
        emitEvent(finalPayload)
        await new Promise((r) => setTimeout(r, 25))

        return { ok: true, finalEvent: finalPayload }
    } catch (err: any) {
        sessionByWorkspace.delete(sessionKey)
        sessionUsageByKey.delete(sessionKey)
        restoreReviewDiskSnapshots()
        if (runState.cancelled && !streamAbortReason) {
            emitEvent({ runId, type: 'aborted', text: 'Stopped by user.' })
            return { ok: false, aborted: true }
        }
        const rawMessage = streamAbortReason || formatOpencodeRunError(err, {
            recentLogs: recentServerLogs,
            serverUrl: getServerUrl(),
            modelLabel: modelRef ? `${modelRef.providerID}/${modelRef.modelID}` : payload.modelName,
            sandboxNetworkOff: getSecurityManager().getPolicy().sandboxNetworkOff,
        })
        const message = rawMessage
        if (payload.autoFallback && (streamAbortReason || isOpencodeOverflowOrRateError(message) || isOpencodeFallbackWorthyError(message))) {
            return { ok: false, fallbackToClassic: true, error: message }
        }
        if (modelControlsTodos && modelTodoSteps.length > 0) {
            const failedTodos = modelTodoSteps.map((td) =>
                td.status === 'in_progress' ? { ...td, status: 'failed' as const } : td
            )
            emitEvent({ runId, type: 'task_update', tasks: failedTodos })
        } else if (emittedInitialTasks) {
            emitEvent({ runId, type: 'task_update', tasks: advanceShilpi2Tasks(defaultTasks, 'failed') })
        }
        void getHooksManager().runEvent({
            event: 'OnError',
            tool: 'opencode_run',
            error: message,
            workspaceRoot: workspaceRoot || directory,
            sessionId: runId,
        })
        emitEvent({
            runId,
            type: 'error',
            code: isOpencodeOverflowOrRateError(message) ? 429 : 500,
            title: isOpencodeOverflowOrRateError(message) ? 'Provider Rate / Size Limit' : 'Shilpi 2 Error',
            message,
        })
        await new Promise((r) => setTimeout(r, 25))
        return { ok: false, error: message }
    } finally {
        activeRuns.delete(runId)
        if (scratchDir) {
            try {
                fs.rmSync(scratchDir, { recursive: true, force: true })
            } catch {
                // ignore temp cleanup errors
            }
        }
    }
}
