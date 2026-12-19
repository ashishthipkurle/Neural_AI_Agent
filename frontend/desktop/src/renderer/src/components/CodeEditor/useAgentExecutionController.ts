import { useCallback } from 'react';
import type React from 'react';
import { api } from '../../lib/api';
import { API_BASE } from '../../lib/llmSettings';
import { backendUrl } from '../../lib/backendUrl';
import { getLanguageForFile } from '../../lib/languageMap';
import { computeRunTokenUsage } from '../../lib/tokenCostTracker';
import type { ManagedAgentRun } from './AgentManagerModal';
import { extractPlanBlock } from './artifactHelpers';
import {
    pickFallbackSuggestion,
    resolveClassicProviderOverrides,
    type AgentEngineMode,
    type AgentPlanningMode,
    type ContextFileAttachment,
    type FileChangeRecord,
    type ImageAttachment,
    type ModelOption,
    type ProviderSettingsConfig,
    type TimelineEntry,
    type ToolCallItem,
} from './codeAgentTypes';
import { getAllSlashCommands, loadSavedPrompts, parseMentionTokens, resolveComposerPrompt } from './mentionSlashTypes';
import type { OpenFile } from './sessionPersistence';
import type { ProblemItem } from './TerminalPanel';
import { applyTaskUpdateTransition, isCasualChatPrompt } from './turnProgressHelpers';
import { haltTurnProgress, isFileInProject, isSamePath, type FileNode } from './workspaceTreeHelpers';
import type { BrowserStateSnapshot, ContextSkillItem } from '../../types/electron';
import type { EditorStage } from './editor-core/types';

const getLanguage = getLanguageForFile;

export interface UseAgentExecutionControllerParams {
    rootPath: string | null;
    rootPathRef: React.MutableRefObject<string | null>;
    workspaceRoots: string[];
    openFiles: OpenFile[];
    setOpenFiles: React.Dispatch<React.SetStateAction<OpenFile[]>>;
    setActiveFile: React.Dispatch<React.SetStateAction<string | null>>;
    projectOpenFiles: OpenFile[];
    effectiveActiveFile: string | null;
    setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
    setTerminalOpen: React.Dispatch<React.SetStateAction<boolean>>;
    setDiffPreviewOpen: React.Dispatch<React.SetStateAction<boolean>>;
    setEditorStage: React.Dispatch<React.SetStateAction<EditorStage>>;
    pendingPatches: any[];
    pendingCommandApproval: any;
    setPendingCommandApproval: React.Dispatch<React.SetStateAction<any>>;
    autoApproveCommands: boolean;
    setAutoApproveCommands: React.Dispatch<React.SetStateAction<boolean>>;
    executeAgentPromptRef: React.MutableRefObject<((promptText: string, options?: any) => Promise<void>) | null>;
    showCacheCostReportRef: React.MutableRefObject<((label?: string) => Promise<void>) | null>;
    scheduleLiveWorkspaceRefreshRef: React.MutableRefObject<(delayMs?: number) => void>;
    abortControllerRef: React.MutableRefObject<AbortController | null>;
    agentEngineRef: React.MutableRefObject<AgentEngineMode>;
    providerSettingsRef: React.MutableRefObject<ProviderSettingsConfig>;
    activeEngineInRunRef: React.MutableRefObject<'opencode' | 'classic' | 'acp'>;
    activeOpencodeRunIdRef: React.MutableRefObject<string | null>;
    activeAcpRunIdRef: React.MutableRefObject<string | null>;
    contextSkills: ContextSkillItem[];
    planningModeRef: React.MutableRefObject<AgentPlanningMode>;
    setShowArtifactViewer: React.Dispatch<React.SetStateAction<boolean>>;
    setActiveArtifactId: React.Dispatch<React.SetStateAction<string | null>>;
    setManagedAgents: React.Dispatch<React.SetStateAction<ManagedAgentRun[]>>;
    setManagerBanner: React.Dispatch<React.SetStateAction<{ runId: string; text: string; needsApproval?: boolean } | null>>;
    workerCancelMapRef: React.MutableRefObject<Map<string, () => void>>;
    problems: ProblemItem[];
    workspaceFileList: string[];
    terminalLastOutput: string;
    editorSelectionText: string;
    editorSelectionRange: { start: number; end: number } | undefined;
    gitDiffFiles: string[];
    selectedLlmModel: string;
    selectedLlmModelRef: React.MutableRefObject<string>;
    discoveredModels: ModelOption[];
    refreshCodingModels: (settingsOverride?: ProviderSettingsConfig) => Promise<boolean | void>;
    activeRunIdRef: React.MutableRefObject<number>;
    activeSessionId: string;
    timeline: TimelineEntry[];
    setTimeline: React.Dispatch<React.SetStateAction<TimelineEntry[]>>;
    askBeforeEditing: boolean;
    preEditSnapshotsRef: React.MutableRefObject<Map<string, { content: string; isNew: boolean }>>;
    revertSnapshotsMap: (rollbackMap: Map<string, { path: string; content: string; isNew: boolean }>, currentOpenFiles: OpenFile[]) => Promise<OpenFile[]>;
    refreshGitStatus: (targetPath?: string) => Promise<void>;
    openFile: (node: FileNode) => Promise<void>;
    refreshFileTree: () => Promise<void>;
    applyFileChangeToEditor: (fc: any) => void;
    refreshArtifacts: () => Promise<void>;
    updateManagedAgent: (runId: string, updater: (run: ManagedAgentRun) => ManagedAgentRun) => void;
    browserState: BrowserStateSnapshot;
}

/**
 * Orchestrates agent turn execution (OpenCode/Shilpi 2, ACP, Classic), parallel worktree
 * subagents, live timeline streaming, command approvals, /cost-report, and message redo/rollback.
 */
export function useAgentExecutionController(params: UseAgentExecutionControllerParams) {
    const {
        rootPath,
        rootPathRef,
        workspaceRoots,
        openFiles,
        setOpenFiles,
        setActiveFile,
        projectOpenFiles,
        effectiveActiveFile,
        setIsLoading,
        setTerminalOpen,
        setDiffPreviewOpen,
        setEditorStage,
        pendingPatches,
        pendingCommandApproval,
        setPendingCommandApproval,
        autoApproveCommands,
        setAutoApproveCommands,
        executeAgentPromptRef,
        showCacheCostReportRef,
        scheduleLiveWorkspaceRefreshRef,
        abortControllerRef,
        agentEngineRef,
        providerSettingsRef,
        activeEngineInRunRef,
        activeOpencodeRunIdRef,
        activeAcpRunIdRef,
        contextSkills,
        planningModeRef,
        setShowArtifactViewer,
        setActiveArtifactId,
        setManagedAgents,
        setManagerBanner,
        workerCancelMapRef,
        problems,
        workspaceFileList,
        terminalLastOutput,
        editorSelectionText,
        editorSelectionRange,
        gitDiffFiles,
        selectedLlmModel,
        selectedLlmModelRef,
        discoveredModels,
        refreshCodingModels,
        activeRunIdRef,
        activeSessionId,
        timeline,
        setTimeline,
        askBeforeEditing,
        preEditSnapshotsRef,
        revertSnapshotsMap,
        refreshGitStatus,
        openFile,
        refreshFileTree,
        applyFileChangeToEditor,
        refreshArtifacts,
        updateManagedAgent,
        browserState,
    } = params;
    const handleSpawnParallelSubagent = useCallback(
        async (params: {
            instruction: string;
            branchName?: string;
            useWorktree: boolean;
            engine: AgentEngineMode;
            model: string;
            runIdOverride?: string;
            onWorkerEvent?: (ev: any) => void;
            onWorkerDone?: (res: { ok: boolean; summary?: string; error?: string; aborted?: boolean }) => void;
        }) => {
            const subId = params.runIdOverride || `sub-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            let workerSettled = false;
            const notifyWorkerDone = (res: { ok: boolean; summary?: string; error?: string; aborted?: boolean }) => {
                if (workerSettled) return;
                workerSettled = true;
                params.onWorkerDone?.(res);
            };
            let workerRoot = rootPath || '';
            let worktreePath: string | undefined;
            let worktreeBranch: string | undefined;
            let baseBranch: string | undefined;

            const gitApi = window.electronAPI?.git || api?.git;
            if (params.useWorktree && rootPath && gitApi?.worktreeCreate) {
                const desiredBranch =
                    params.branchName?.trim() ||
                    `shilpi/agent-${subId.slice(-5)}`;
                const wtRes = await gitApi.worktreeCreate({
                    rootPath,
                    branchName: desiredBranch,
                });
                if (wtRes?.success && wtRes.worktreePath) {
                    workerRoot = wtRes.worktreePath;
                    worktreePath = wtRes.worktreePath;
                    worktreeBranch = wtRes.branch || desiredBranch;
                    baseBranch = wtRes.baseBranch;
                }
            }

            const newRun: ManagedAgentRun = {
                id: subId,
                sessionId: activeSessionId || 'default',
                title: params.instruction.split(/\r?\n/)[0].slice(0, 64) || 'Parallel Subagent',
                instruction: params.instruction,
                workspaceRoot: workerRoot,
                worktreePath,
                worktreeBranch,
                baseBranch,
                engine: params.engine,
                model: params.model || 'auto',
                status: 'running',
                currentStep: worktreeBranch ? `Isolated in ${worktreeBranch}` : 'Starting worker...',
                toolsCount: 0,
                filesTouched: [],
                startedAt: Date.now(),
            };
            setManagedAgents((prev) => [newRun, ...prev]);

            const applyWorkerEvent = (ev: any) => {
                if (!ev || typeof ev !== 'object') return;
                params.onWorkerEvent?.(ev);
                if (ev.type === 'status') {
                    updateManagedAgent(subId, (r) => ({ ...r, currentStep: ev.text || r.currentStep }));
                } else if (ev.type === 'tool_start') {
                    updateManagedAgent(subId, (r) => ({
                        ...r,
                        toolsCount: r.toolsCount + 1,
                        currentStep: `${ev.label || ev.tool}: ${ev.target || ''}`,
                    }));
                } else if (ev.type === 'command_approval' && ev.approval_id) {
                    const remoteApi = (window.electronAPI || window.api)?.remote;
                    void remoteApi?.registerApproval({
                        approvalId: String(ev.approval_id),
                        runId: subId,
                        command: String(ev.command || ''),
                        cwd: ev.cwd,
                        reason: ev.reason,
                    });
                    updateManagedAgent(subId, (r) => ({
                        ...r,
                        status: 'needs_approval',
                        currentStep: `Waiting approval: ${ev.command || 'action'}`,
                        pendingApproval: {
                            approvalId: ev.approval_id,
                            command: ev.command || '',
                            cwd: ev.cwd,
                            reason: ev.reason,
                        },
                    }));
                    setManagerBanner({
                        runId: subId,
                        text: `Agent "${newRun.title}" needs permission for: ${ev.command || 'command'}`,
                        needsApproval: true,
                    });
                    void (window.electronAPI || window.api)?.system?.notify?.({
                        title: 'Shilpi Approval Needed',
                        body: `${newRun.title}: ${ev.command || 'command permission required'}`,
                    });
                } else if (ev.type === 'file_change' && ev.file) {
                    const f = ev.file;
                    const fc: FileChangeRecord = {
                        filePath: f.file_path,
                        name: f.name,
                        relPath: f.rel_path,
                        isNew: !!f.is_new,
                        originalContent: f.original_content || '',
                        newContent: f.new_content || '',
                        diff: f.diff || '',
                        added: f.added || 0,
                        removed: f.removed || 0,
                        changedLines: f.changed_lines || [],
                        status: 'pending',
                    };
                    updateManagedAgent(subId, (r) => {
                        const rest = r.filesTouched.filter((x) => !isSamePath(x.filePath, fc.filePath));
                        return { ...r, filesTouched: [...rest, fc] };
                    });
                } else if (ev.type === 'final') {
                    const workerUsage = computeRunTokenUsage({
                        modelId: String(ev.model_used || params.model || 'auto'),
                        promptText: params.instruction,
                        outputText: String(ev.summary || ''),
                        rawUsage: ev.usage,
                        explicitCostUsd: typeof ev.cost === 'number' ? ev.cost : undefined,
                    });
                    notifyWorkerDone({ ok: true, summary: ev.summary || 'Completed.' });
                    updateManagedAgent(subId, (r) => ({
                        ...r,
                        status: 'completed',
                        currentStep: 'Completed',
                        summary: ev.summary || r.summary || 'Completed.',
                        inputTokens: workerUsage.inputTokens,
                        outputTokens: workerUsage.outputTokens,
                        totalTokens: workerUsage.totalTokens,
                        estimatedCostUsd: workerUsage.estimatedCostUsd,
                        usageEstimated: workerUsage.estimated,
                        pendingApproval: null,
                        endedAt: Date.now(),
                    }));
                    setManagerBanner({
                        runId: subId,
                        text: `Parallel agent "${newRun.title}" finished.`,
                    });
                    if (typeof document !== 'undefined' && !document.hasFocus()) {
                        void (window.electronAPI || window.api)?.system?.notify?.({
                            title: 'Shilpi Agent Finished',
                            body: `"${newRun.title}" completed.`,
                        });
                    }
                } else if (ev.type === 'aborted') {
                    notifyWorkerDone({ ok: false, aborted: true });
                    updateManagedAgent(subId, (r) => ({
                        ...r,
                        status: 'stopped',
                        currentStep: 'Stopped by user.',
                        pendingApproval: null,
                        endedAt: Date.now(),
                    }));
                } else if (ev.type === 'error') {
                    notifyWorkerDone({ ok: false, error: ev.message || 'Worker failed' });
                    updateManagedAgent(subId, (r) => ({
                        ...r,
                        status: 'failed',
                        currentStep: ev.message || 'Worker failed',
                        summary: ev.message || 'Worker failed',
                        pendingApproval: null,
                        endedAt: Date.now(),
                    }));
                }
            };

            const cfgSettings = providerSettingsRef.current;
            const secApi = (window.electronAPI || window.api)?.security;
            const ctxApi = (window.electronAPI || window.api)?.context;
            const mcpApi = (window.electronAPI || window.api)?.mcp;

            void (async () => {
                try {
                    if (params.engine.startsWith('acp:')) {
                        const acpBridge = window.electronAPI?.acp || window.api?.acp;
                        if (!acpBridge?.run) throw new Error('ACP desktop bridge unavailable');
                        const agentId = params.engine.replace(/^acp:/, '');
                        const unsub = acpBridge.onEvent((ev: any) => {
                            if (ev?.runId === subId) applyWorkerEvent(ev);
                        });
                        workerCancelMapRef.current.set(subId, () => {
                            void acpBridge.cancel(subId);
                        });
                        try {
                            await acpBridge.run({
                                runId: subId,
                                agentId,
                                instruction: params.instruction,
                                workspaceRoot: workerRoot || null,
                            });
                        } finally {
                            unsub();
                            workerCancelMapRef.current.delete(subId);
                        }
                        return;
                    }

                    const ocBridge = window.electronAPI?.opencode || window.api?.opencode;
                    if (params.engine === 'opencode' && ocBridge?.run) {
                        const unsub = ocBridge.onEvent((ev: any) => {
                            if (ev?.runId === subId) applyWorkerEvent(ev);
                        });
                        workerCancelMapRef.current.set(subId, () => {
                            void ocBridge.abort?.(subId);
                        });
                        try {
                            await ocBridge.run({
                                runId: subId,
                                instruction: params.instruction,
                                modelName: params.model,
                                workspaceRoot: workerRoot || null,
                                providerSettings: cfgSettings,
                            });
                        } finally {
                            unsub();
                            workerCancelMapRef.current.delete(subId);
                        }
                        return;
                    }

                    // Classic HTTP streaming worker
                    const controller = new AbortController();
                    workerCancelMapRef.current.set(subId, () => controller.abort());
                    const classicOverrides = resolveClassicProviderOverrides(params.model, cfgSettings);
                    const [ctxBuilt, mcpList, pol, trusted] = await Promise.all([
                        ctxApi?.buildPrompt ? ctxApi.buildPrompt({ workspaceRoot: workerRoot || null }).catch(() => null) : Promise.resolve(null),
                        mcpApi?.listServers ? mcpApi.listServers(workerRoot || null).catch(() => []) : Promise.resolve([]),
                        secApi?.getPolicy ? secApi.getPolicy().catch(() => null) : Promise.resolve(null),
                        secApi?.isWorkspaceTrusted ? secApi.isWorkspaceTrusted(workerRoot || null).catch(() => true) : Promise.resolve(true),
                    ]);

                    const res = await fetch(backendUrl('/api/coding/run-stream'), {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        signal: controller.signal,
                        body: JSON.stringify({
                            instruction: params.instruction,
                            model_name: classicOverrides.model_name,
                            provider: classicOverrides.provider,
                            api_key: classicOverrides.api_key,
                            base_url: classicOverrides.base_url,
                            workspace_root: workerRoot || undefined,
                            ask_before_editing: false,
                            auto_approve_commands: false,
                            context_instructions: ctxBuilt?.promptBlock || undefined,
                            mcp_servers: Array.isArray(mcpList) ? mcpList.filter((s) => s.enabled) : [],
                            security_policy: pol ? { ...pol, workspaceTrusted: trusted } : undefined,
                        }),
                    });
                    if (!res.ok || !res.body) {
                        throw new Error(`HTTP ${res.status}`);
                    }
                    const reader = res.body.getReader();
                    const decoder = new TextDecoder();
                    let buf = '';
                    while (true) {
                        const { value, done } = await reader.read();
                        if (done) break;
                        buf += decoder.decode(value, { stream: true });
                        const lines = buf.split('\n');
                        buf = lines.pop() || '';
                        for (const ln of lines) {
                            if (!ln.trim()) continue;
                            try {
                                applyWorkerEvent(JSON.parse(ln));
                            } catch {}
                        }
                    }
                } catch (err: any) {
                    if (err?.name === 'AbortError') {
                        notifyWorkerDone({ ok: false, aborted: true });
                        updateManagedAgent(subId, (r) => ({ ...r, status: 'stopped', endedAt: Date.now() }));
                    } else {
                        notifyWorkerDone({ ok: false, error: err?.message || 'Worker failed' });
                        updateManagedAgent(subId, (r) => ({
                            ...r,
                            status: 'failed',
                            currentStep: err?.message || 'Worker failed',
                            endedAt: Date.now(),
                        }));
                    }
                } finally {
                    workerCancelMapRef.current.delete(subId);
                    notifyWorkerDone({ ok: true, summary: 'Completed.' });
                }
            })();
        },
        [rootPath, activeSessionId, updateManagedAgent]
    );

    const pickExecutionEngine = useCallback(
        (modelId: string, instruction?: string): 'opencode' | 'classic' | 'acp' => {
            const preferred = agentEngineRef.current;
            if (preferred.startsWith('acp:')) return 'acp';
            if (preferred === 'classic') return 'classic';
            const ocBridge = window.electronAPI?.opencode || window.api?.opencode;
            if (!ocBridge?.run) return 'classic';
            if (preferred === 'opencode') return 'opencode';

            // Direct "run the project" requests use Shilpi Classic's fast terminal/server runner in Hybrid mode
            if (
                instruction &&
                /^\s*(?:please\s+)?(?:run|execute|start|launch)(?:\s+(?:the|this|my|current))?\s*(?:project|app|server|script|code|program|file|it)?[.!?]*\s*$/i.test(
                    instruction
                )
            ) {
                return 'classic';
            }

            const low = (modelId || '').toLowerCase();
            if (
                low.startsWith('huggingface_local:') ||
                low.startsWith('huggingface_local/') ||
                low.startsWith('llamacpp:') ||
                low.startsWith('llamacpp_local:')
            ) {
                return 'classic';
            }
            const matchedModel = discoveredModels.find((m) => (m.id || '').toLowerCase() === low);
            if (matchedModel?.tools === false || /(deepseek-coder|llava)/.test(low)) {
                return 'classic';
            }
            // Compact local models (<=4B) route to Shilpi Hook (tuned for small-model recovery)
            if (/(^|[:/-])(phi3|1\.5b|3b|3\.8b|2b|0\.5b|mini|tiny)/.test(low)) {
                return 'classic';
            }

            const cfg = providerSettingsRef.current;
            const customPrefixes = (cfg.customProviders || []).filter((cp) => cp?.enabled && cp.id);
            const matchedCustom = customPrefixes.find(
                (cp) => low.startsWith(`${cp.id.toLowerCase()}:`) || low.startsWith(`${cp.id.toLowerCase()}/`)
            );
            if (matchedCustom) {
                if (matchedCustom.driver === 'huggingface_local' || matchedCustom.driver === 'llamacpp') {
                    return 'classic';
                }
                return 'opencode';
            }

            const isCloudOrCustom =
                low.startsWith('anthropic/') ||
                low.startsWith('anthropic:') ||
                low.startsWith('openai/') ||
                low.startsWith('openai:') ||
                low.startsWith('google/') ||
                low.startsWith('gemini') ||
                low.startsWith('openrouter/') ||
                low.startsWith('deepseek/') ||
                low.startsWith('groq/') ||
                low.startsWith('huggingface_api:') ||
                low.startsWith('huggingface_api/') ||
                low.startsWith('lm_studio:') ||
                low.startsWith('lm_studio/') ||
                low.startsWith('local_custom/') ||
                low.startsWith('custom:') ||
                low.startsWith('claude-') ||
                low.startsWith('gpt-') ||
                low.startsWith('o4-');
            if (isCloudOrCustom) return 'opencode';

            if (!rootPath) {
                return cfg.customServerUrl ? 'opencode' : 'classic';
            }
            if (low === 'auto') {
                const hasCloudOrCustom = Boolean(
                    cfg.anthropicKey ||
                        cfg.openaiKey ||
                        cfg.geminiKey ||
                        cfg.openrouterKey ||
                        cfg.deepseekKey ||
                        cfg.groqKey ||
                        cfg.huggingfaceKey ||
                        cfg.customServerUrl ||
                        customPrefixes.length > 0
                );
                if (hasCloudOrCustom) return 'opencode';
                const hasLargeLocal = discoveredModels.some(
                    (m) =>
                        m.id !== 'auto' &&
                        m.available !== false &&
                        !m.heavy &&
                        m.tools !== false &&
                        !/(phi3|1\.5b|3b|3\.8b|mini|tiny|deepseek-coder|llava)/i.test(m.id)
                );
                return hasLargeLocal ? 'opencode' : 'classic';
            }
            return 'opencode';
        },
        [rootPath, discoveredModels]
    );

    const handleShowCacheCostReport = async (promptLabel = '/cost-report') => {
        const now = Date.now();
        const sections: string[] = [];
        const ocBridge = window.electronAPI?.opencode || window.api?.opencode;
        try {
            if (ocBridge?.cacheMetrics) {
                const desk = await ocBridge.cacheMetrics({ limit: 20 });
                if (desk?.markdown) {
                    sections.push(desk.markdown);
                }
            }
        } catch {
            // ignore desktop metrics read error
        }
        try {
            const resp = await fetch(`${API_BASE}/api/llm/cache-report?limit=20`, {
                signal: AbortSignal.timeout(1200),
            });
            if (resp.ok) {
                const py = await resp.json();
                if (py?.markdown) {
                    sections.push(py.markdown);
                }
            }
        } catch {
            // python daemon may be offline when running Desktop-only
        }
        if (sections.length === 0) {
            sections.push(
                '### Prompt Caching Cost Report\n\nNo runtime cache calls have been recorded yet in this process. Run an agent turn or `python -m agent.core.llm.cost_report` to inspect historical metrics.'
            );
        }
        const userEntry: TimelineEntry = {
            id: `${now}-user`,
            role: 'user',
            timestamp: now,
            content: promptLabel,
        };
        const reportTurn: TimelineEntry = {
            id: `${now}-cost-report`,
            role: 'turn',
            timestamp: now + 1,
            startedAt: now,
            isWorking: false,
            workPhase: 'done',
            summary: sections.join('\n\n---\n\n'),
            modelUsed: 'shilpi:cache-cost-report',
            tools: [],
            steps: [],
            phaseSegments: [],
            fileChanges: [],
        };
        setTimeline((prev) => [...prev, userEntry, reportTurn]);
    };
    showCacheCostReportRef.current = handleShowCacheCostReport;

    const handleExecuteAgentPrompt = async (
        promptText: string,
        options?: {
            baseTimeline?: TimelineEntry[];
            openFilesOverride?: OpenFile[];
            images?: ImageAttachment[];
            contextFiles?: ContextFileAttachment[];
            modelOverride?: string;
            bypassPlanGate?: boolean;
        }
    ) => {
        if (!promptText.trim() && !(options?.images?.length) && !(options?.contextFiles?.length)) return;
        if (/^(?:\/cost-report|\/cost)(?:\s.*)?$/i.test(promptText.trim())) {
            await handleShowCacheCostReport(promptText.trim());
            return;
        }

        void (window.electronAPI || window.api)?.browser?.clearStopLock?.();
        const isPlanRun = planningModeRef.current === 'plan' && !options?.bypassPlanGate;
        const runId = ++activeRunIdRef.current;
        const baseTimeline = options?.baseTimeline ?? timeline;
        const now = Date.now();
        const userEntry: TimelineEntry = {
            id: `${now}-user`,
            role: 'user',
            timestamp: now,
            content: promptText,
            attachedImages: options?.images,
            attachedFiles: options?.contextFiles,
        };
        const turnId = `${now}-turn`;
        const initialTurn: TimelineEntry = {
            id: turnId,
            role: 'turn',
            timestamp: now,
            startedAt: now,
            isWorking: true,
            workPhase: 'working',
            currentActivity: 'Working',
            tools: [],
            steps: [],
            phaseSegments: [],
            archivedToolCount: 0,
            fileChanges: [],
            preTurnFiles: [],
        };

        setTimeline([...baseTimeline, userEntry, initialTurn]);
        setIsLoading(true);
        setEditorStage('planning');

        const turnPreFiles = new Map<string, { path: string; content: string; isNew: boolean }>();
        const recordTurnSnapshot = (fc: FileChangeRecord) => {
            const key = fc.filePath.replace(/\\/g, '/').toLowerCase();
            if (!turnPreFiles.has(key)) {
                turnPreFiles.set(key, {
                    path: fc.filePath,
                    content: fc.originalContent || '',
                    isNew: !!fc.isNew,
                });
            }
        };

        const updateTurn = (updater: (t: TimelineEntry) => TimelineEntry) => {
            if (activeRunIdRef.current !== runId) return;
            setTimeline((prev) => prev.map((item) => (item.id === turnId ? updater(item) : item)));
        };

        const historyForApi = baseTimeline
            .filter((t) => t.role === 'user' || t.role === 'turn' || t.role === 'assistant')
            .slice(-6)
            .map((t) => {
                let raw = (t.summary || t.content || '').trim();
                if (t.role !== 'user') {
                    raw = raw.split('**What changed & how:**')[0].trim();
                }
                return {
                    role: t.role === 'user' ? 'user' : 'assistant',
                    content: raw.slice(0, 1000),
                };
            })
            .filter((h) => {
                if (!h.content) return false;
                if (h.role === 'user') return true;
                const low = h.content.toLowerCase();
                return !(
                    low.includes('integrity hook rejected') ||
                    low.includes('execution and integrity') ||
                    low.includes('kept your existing code untouched') ||
                    low.includes("i'm sorry, but i can't assist") ||
                    low.includes('could not generate valid file edits') ||
                    low.includes('active file in editor:') ||
                    low.includes('recent conversation context:') ||
                    low.includes('user request:')
                );
            });

        const sourceFiles = options?.openFilesOverride ?? projectOpenFiles;
        const scopedFiles = sourceFiles.filter((f) => !f.isDiff && !f.isBinary);
        const chosenModel = options?.modelOverride || selectedLlmModelRef.current || selectedLlmModel;
        const cfgSettings = providerSettingsRef.current;
        const ocBridge = window.electronAPI?.opencode || window.api?.opencode;
        const initialEngine = pickExecutionEngine(chosenModel, promptText);

        let receivedFinal = false;
        let streamedTasks: any[] = [];
        let streamedToolsCount = 0;
        const streamedFilesMap = new Map<string, FileChangeRecord>();

        const persistTurnArtifacts = async (
            summaryText: string,
            effFiles: FileChangeRecord[],
            effTasks: any[],
            verificationNotes?: string[]
        ) => {
            const artApi = (window.electronAPI || window.api)?.artifacts;
            if (!artApi?.create) return;
            const sessId = activeSessionId || 'default';
            const createdIds: string[] = [];
            let createdPlanId: string | undefined;

            try {
                const { planText, hasExplicitBlock } = extractPlanBlock(summaryText);
                if (isPlanRun || hasExplicitBlock) {
                    const planTitle =
                        (promptText.trim().split(/\r?\n/)[0] || 'Implementation Plan').slice(0, 72) ||
                        'Implementation Plan';
                    const planArt = await artApi.create({
                        sessionId: sessId,
                        workspaceRoot: rootPath || null,
                        kind: 'plan',
                        title: `Plan: ${planTitle}`,
                        content: planText || summaryText || 'Implementation plan drafted.',
                        status: 'pending_review',
                        metadata: { originalPrompt: promptText },
                        turnId,
                    });
                    if (planArt?.id) {
                        createdPlanId = planArt.id;
                        createdIds.push(planArt.id);
                    }
                }

                if (effTasks.length > 0) {
                    const taskMd = effTasks
                        .map((st: any, idx: number) => {
                            const doneMark = st?.status === 'completed' ? 'x' : ' ';
                            return `- [${doneMark}] ${st?.title || `Step ${idx + 1}`}`;
                        })
                        .join('\n');
                    const taskArt = await artApi.create({
                        sessionId: sessId,
                        workspaceRoot: rootPath || null,
                        kind: 'task_list',
                        title: `Tasks (${effTasks.length})`,
                        content: `# Execution Tasks\n\n${taskMd}`,
                        metadata: { tasks: effTasks },
                        turnId,
                    });
                    if (taskArt?.id) createdIds.push(taskArt.id);
                }

                if (effFiles.length > 0) {
                    const diffArt = await artApi.create({
                        sessionId: sessId,
                        workspaceRoot: rootPath || null,
                        kind: 'diff',
                        title: `Diff (${effFiles.length} file${effFiles.length === 1 ? '' : 's'})`,
                        content: effFiles.map((f) => `# ${f.relPath || f.filePath}\n${f.diff}`).join('\n\n'),
                        diffFiles: effFiles.map((f) => ({
                            filePath: f.filePath,
                            relPath: f.relPath,
                            isNew: f.isNew,
                            added: f.added,
                            removed: f.removed,
                            diff: f.diff || '',
                        })),
                        turnId,
                    });
                    if (diffArt?.id) createdIds.push(diffArt.id);

                    const walkLines = [
                        `# Walkthrough`,
                        '',
                        summaryText,
                        '',
                        `## Files Changed (${effFiles.length})`,
                        ...effFiles.map((f) => `- \`${f.relPath || f.name}\` (+${f.added} / -${f.removed})`),
                    ];
                    if (verificationNotes && verificationNotes.length > 0) {
                        walkLines.push('', '## Verification', ...verificationNotes.map((v) => `- ${v}`));
                    }
                    const walkArt = await artApi.create({
                        sessionId: sessId,
                        workspaceRoot: rootPath || null,
                        kind: 'walkthrough',
                        title: `Walkthrough: ${effFiles[0]?.name || 'Changes'}`,
                        content: walkLines.join('\n'),
                        turnId,
                    });
                    if (walkArt?.id) createdIds.push(walkArt.id);
                } else if (!isPlanRun && (streamedToolsCount > 0 || summaryText.length >= 160)) {
                    const walkArt = await artApi.create({
                        sessionId: sessId,
                        workspaceRoot: rootPath || null,
                        kind: 'walkthrough',
                        title: `Walkthrough: ${(promptText.trim().split(/\r?\n/)[0] || 'Turn Summary').slice(0, 64)}`,
                        content: summaryText,
                        turnId,
                    });
                    if (walkArt?.id) createdIds.push(walkArt.id);
                }

                if (options?.images && options.images.length > 0) {
                    for (const img of options.images.slice(0, 3)) {
                        const mediaUrl =
                            img.previewUrl || `data:${img.mimeType || 'image/png'};base64,${img.dataBase64}`;
                        const imgArt = await artApi.create({
                            sessionId: sessId,
                            workspaceRoot: rootPath || null,
                            kind: 'screenshot',
                            title: img.name || 'Session Screenshot',
                            content: `Attached image context for prompt: ${promptText.slice(0, 240)}`,
                            mediaUrl,
                            turnId,
                        });
                        if (imgArt?.id) createdIds.push(imgArt.id);
                    }
                }

                if (createdIds.length > 0) {
                    setTimeline((prev) =>
                        prev.map((t) =>
                            t.id === turnId
                                ? {
                                    ...t,
                                    ...(createdPlanId ? { planArtifactId: createdPlanId } : {}),
                                    artifactIds: Array.from(new Set([...(t.artifactIds || []), ...createdIds])),
                                }
                                : t
                        )
                    );
                    await refreshArtifacts();
                    if (createdPlanId) {
                        setActiveArtifactId(createdPlanId);
                        setShowArtifactViewer(true);
                    }
                }
            } catch {
                // Non-fatal artifact persistence failure
            }
        };

        const processEvent = (ev: any) => {
            if (!ev || typeof ev !== 'object') return;
            if (ev.type === 'status') {
                setEditorStage(ev.phase === 'editing' ? 'generating_patch' : 'planning');
                const nextWorkPhase =
                    ev.phase === 'thinking'
                        ? ('thinking' as const)
                        : ev.phase === 'initializing'
                        ? ('working' as const)
                        : ('executing' as const);
                updateTurn((t) => ({
                    ...t,
                    workPhase: nextWorkPhase,
                    currentActivity:
                        ev.text ||
                        ev.message ||
                        (nextWorkPhase === 'thinking' ? 'Thinking' : t.currentActivity),
                    ...(ev.note ? { progressNote: String(ev.note) } : {}),
                }));
            } else if (ev.type === 'thought') {
                const thoughtChunk = String(ev.text || ev.content || '');
                if (
                    !thoughtChunk ||
                    /we need to produce a (?:new )?(?:combined )?summary based on conversation|previous request exceeded.*size limit due to large media|conversation only contains.*\[User\]:|prior summary:\s*objective:/i.test(
                        thoughtChunk
                    )
                ) {
                    return;
                }
                updateTurn((t) => ({
                    ...t,
                    workPhase: (!t.tools || t.tools.length === 0) && (!t.steps || t.steps.length === 0) ? 'thinking' : t.workPhase,
                    thoughtText: ev.appendRaw
                        ? `${t.thoughtText || ''}${thoughtChunk}`
                        : t.thoughtText
                        ? `${t.thoughtText}\n${thoughtChunk}`
                        : thoughtChunk,
                    thinkingMs: (t.thinkingMs || 0) + (ev.duration_ms || 0),
                }));
            } else if (ev.type === 'task_update' && Array.isArray(ev.tasks)) {
                streamedTasks = ev.tasks;
                updateTurn((t) => applyTaskUpdateTransition(t, ev.tasks, ev.note ? String(ev.note) : undefined));
            } else if (ev.type === 'tool_start') {
                streamedToolsCount += 1;
                const item: ToolCallItem = {
                    id: ev.id,
                    tool: ev.tool,
                    label: ev.label || ev.tool,
                    target: ev.target || '',
                    status: 'running',
                    startedAt: Date.now(),
                };
                updateTurn((t) => ({ ...t, tools: [...(t.tools || []), item] }));
            } else if (ev.type === 'tool_done') {
                const finishedAt = Date.now();
                updateTurn((t) => {
                    const existing = t.tools || [];
                    const found = existing.some((x) => x.id === ev.id);
                    const nextTools = found
                        ? existing.map((x) =>
                            x.id === ev.id
                                ? {
                                    ...x,
                                    status: ev.status || 'done',
                                    added: ev.added ?? x.added,
                                    removed: ev.removed ?? x.removed,
                                    detail: ev.detail ?? x.detail,
                                    durationMs: typeof ev.duration_ms === 'number'
                                        ? ev.duration_ms
                                        : x.startedAt
                                        ? Math.max(1, finishedAt - x.startedAt)
                                        : x.durationMs,
                                }
                                : x
                        )
                        : [...existing, {
                            id: ev.id,
                            tool: ev.tool,
                            label: ev.label || ev.tool,
                            target: ev.target || '',
                            status: ev.status || 'done',
                            durationMs: typeof ev.duration_ms === 'number' ? ev.duration_ms : undefined,
                            added: ev.added,
                            removed: ev.removed,
                            detail: ev.detail,
                        }];
                    return { ...t, tools: nextTools };
                });
                if (/^(edit|write|patch|create_dir|create_file|delete_file|bash|run_command|execute|terminal)/i.test(String(ev.tool || ''))) {
                    scheduleLiveWorkspaceRefreshRef.current(150);
                }
            } else if (ev.type === 'terminal_cmd') {
                setTerminalOpen(true);
                window.dispatchEvent(new CustomEvent('shilpi:terminal-run', { detail: ev }));
                scheduleLiveWorkspaceRefreshRef.current(150);
            } else if (ev.type === 'command_approval' && ev.approval_id) {
                setPendingCommandApproval({
                    approvalId: ev.approval_id,
                    command: ev.command || '',
                    cwd: ev.cwd,
                    reason: ev.reason,
                    isScratch: !!ev.is_scratch,
                });
                updateTurn((t) => ({
                    ...t,
                    currentActivity: 'Waiting for terminal permission...',
                }));
            } else if (ev.type === 'file_change' && ev.file) {
                const f = ev.file;
                const fc: FileChangeRecord = {
                    filePath: f.file_path,
                    name: f.name,
                    relPath: f.rel_path,
                    isNew: !!f.is_new,
                    originalContent: f.original_content || '',
                    newContent: f.new_content || '',
                    diff: f.diff || '',
                    added: f.added || 0,
                    removed: f.removed || 0,
                    changedLines: f.changed_lines || [],
                    status: 'pending',
                };
                recordTurnSnapshot(fc);
                streamedFilesMap.set(fc.filePath.replace(/\\/g, '/').toLowerCase(), fc);
                applyFileChangeToEditor(fc);
                updateTurn((t) => {
                    const existing = t.fileChanges || [];
                    const idx = existing.findIndex((x) => isSamePath(x.filePath, fc.filePath));
                    const nextFiles = idx >= 0 ? existing.map((x, i) => (i === idx ? fc : x)) : [...existing, fc];
                    return {
                        ...t,
                        fileChanges: nextFiles,
                        preTurnFiles: Array.from(turnPreFiles.values()),
                        totalAdded: nextFiles.reduce((a, b) => a + b.added, 0),
                        totalRemoved: nextFiles.reduce((a, b) => a + b.removed, 0),
                    };
                });
                scheduleLiveWorkspaceRefreshRef.current(180);
            } else if (ev.type === 'final') {
                receivedFinal = true;
                const finalFiles: FileChangeRecord[] = Array.isArray(ev.files_changed)
                    ? ev.files_changed.map((f: any) => ({
                        filePath: f.file_path,
                        name: f.name,
                        relPath: f.rel_path,
                        isNew: !!f.is_new,
                        originalContent: f.original_content || '',
                        newContent: f.new_content || '',
                        diff: f.diff || '',
                        added: f.added || 0,
                        removed: f.removed || 0,
                        changedLines: f.changed_lines || [],
                        status: 'pending' as const,
                    }))
                    : [];
                finalFiles.forEach((fc) => {
                    recordTurnSnapshot(fc);
                    applyFileChangeToEditor(fc);
                });
                const finalTokenUsage = computeRunTokenUsage({
                    modelId: String(ev.model_used || chosenModel || 'auto'),
                    promptText,
                    outputText: String(ev.summary || ''),
                    rawUsage: ev.usage,
                    explicitCostUsd: typeof ev.cost === 'number' ? ev.cost : undefined,
                });
                updateTurn((t) => ({
                    ...t,
                    isWorking: false,
                    workPhase: 'done',
                    currentActivity: undefined,
                    progressNote: undefined,
                    summary: ev.summary || t.summary || 'Completed.',
                    steps: Array.isArray(ev.tasks)
                        ? ev.tasks
                        : (t.steps || []).map((st) => (st.status === 'pending' || st.status === 'in_progress' ? { ...st, status: 'completed' as const } : st)),
                    fileChanges: finalFiles.length > 0 ? finalFiles : (t.fileChanges || []),
                    preTurnFiles: Array.from(turnPreFiles.values()),
                    totalAdded: ev.total_added ?? t.totalAdded ?? 0,
                    totalRemoved: ev.total_removed ?? t.totalRemoved ?? 0,
                    thinkingMs: ev.duration_ms ?? t.thinkingMs,
                    thoughtText: ev.thought_text || t.thoughtText,
                    modelUsed: ev.model_used || t.modelUsed,
                    tokenUsage: finalTokenUsage,
                }));
                if (typeof document !== 'undefined' && !document.hasFocus()) {
                    void (window.electronAPI || window.api)?.system?.notify?.({
                        title: 'Shilpi Completed Task',
                        body: String(ev.summary || 'Coding turn finished.').slice(0, 140),
                    });
                }
                if (activeRunIdRef.current === runId) setEditorStage('idle');
                const effFiles = finalFiles.length > 0 ? finalFiles : Array.from(streamedFilesMap.values());
                const effTasks = Array.isArray(ev.tasks) && ev.tasks.length > 0 ? ev.tasks : streamedTasks;
                void persistTurnArtifacts(
                    String(ev.summary || 'Completed.'),
                    effFiles,
                    effTasks,
                    Array.isArray(ev.verification_notes) ? ev.verification_notes : undefined
                );
            } else if (ev.type === 'aborted') {
                receivedFinal = true;
                if (activeRunIdRef.current !== runId) return;
                updateTurn((t) =>
                    haltTurnProgress(t, {
                        outcome: 'stopped',
                        summary: ev.text || t.summary || 'Stopped by user.',
                    })
                );
                setEditorStage('idle');
            } else if (ev.type === 'error') {
                receivedFinal = true;
                if (activeRunIdRef.current !== runId) return;
                const errMessage = ev.message || 'Model execution failed.';
                const suggestedModel = pickFallbackSuggestion(
                    discoveredModels,
                    chosenModel,
                    errMessage,
                    ev.suggested_model
                );
                updateTurn((t) => haltTurnProgress(t, { outcome: 'failed' }));
                setTimeline((prev) => [
                    ...prev,
                    {
                        id: `${Date.now()}-err`,
                        role: 'error',
                        timestamp: Date.now(),
                        errorDetails: {
                            code: ev.code || 500,
                            title: ev.title || 'Coding hook error',
                            message: errMessage,
                            suggestedModel,
                            raw: ev.message,
                        },
                    },
                ]);
                setEditorStage('error');
                void refreshCodingModels();
                scheduleLiveWorkspaceRefreshRef.current(80);
            } else if (ev.type === 'knowledge_learned' && ev.content) {
                const ctxApi = (window.electronAPI || window.api)?.context;
                if (ctxApi?.upsertKnowledge) {
                    void ctxApi.upsertKnowledge({
                        workspaceRoot: rootPath || null,
                        topic: String(ev.topic || 'Workspace Insight'),
                        category: String(ev.category || 'general'),
                        content: String(ev.content),
                        source: 'agent',
                        enabled: true,
                    });
                }
            }
        };

        try {
            // Phase B: Resolve /slash commands & @mentions before execution
            const mentionTokens = parseMentionTokens(promptText);
            const trimmedPrompt = promptText.trim();
            const needsDiff =
                mentionTokens.some((t) => t.kind === 'diff') ||
                trimmedPrompt.toLowerCase().startsWith('/commit');
            let resolvedDiff = '';
            if (needsDiff && rootPath && api?.git?.diff && gitDiffFiles.length > 0) {
                const diffs: string[] = [];
                for (const fp of gitDiffFiles.slice(0, 5)) {
                    try {
                        const d = await api.git.diff({ rootPath, filePath: fp, staged: false });
                        if (d?.diff) diffs.push(d.diff.slice(0, 4000));
                    } catch {}
                }
                resolvedDiff = diffs.join('\n\n');
            }

            const symbolDetailsByName: Record<string, string> = {};
            for (const tok of mentionTokens) {
                if (tok.kind !== 'symbol') continue;
                const esc = tok.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const defRe = new RegExp(`(?:function|class|interface|type|enum|def|const)\\s+${esc}\\b`);
                for (const sf of scopedFiles) {
                    const lines = (sf.content || '').split('\n');
                    const idx = lines.findIndex((ln) => defRe.test(ln));
                    if (idx >= 0) {
                        const slice = lines.slice(Math.max(0, idx - 2), Math.min(lines.length, idx + 14)).join('\n');
                        symbolDetailsByName[tok.value] = `${sf.path}:${idx + 1}\n\`\`\`\n${slice}\n\`\`\``;
                        break;
                    }
                }
            }

            const sevOrder: Record<string, number> = { error: 0, warning: 1, info: 2, hint: 3 };
            const baseProblems = [...problems].sort((a, b) => {
                const ra = sevOrder[String(a.severity || '').toLowerCase()] ?? 3;
                const rb = sevOrder[String(b.severity || '').toLowerCase()] ?? 3;
                if (ra !== rb) return ra - rb;
                const aAct = effectiveActiveFile && isSamePath(a.filePath, effectiveActiveFile) ? 0 : 1;
                const bAct = effectiveActiveFile && isSamePath(b.filePath, effectiveActiveFile) ? 0 : 1;
                return aAct - bAct || a.startLineNumber - b.startLineNumber;
            });
            const hasBlockingDiag = baseProblems.some((p) => {
                const s = String(p.severity || '').toLowerCase();
                return s === 'error' || s === 'warning';
            });
            const orderedProblems = hasBlockingDiag
                ? baseProblems.filter((p) => !/may be converted to an ES module/i.test(p.message || ''))
                : baseProblems;
            const formattedProblems = orderedProblems
                .slice(0, 20)
                .map((p) => `[${p.severity.toUpperCase()}] ${p.filePath}:${p.startLineNumber} - ${p.message}`)
                .join('\n');
            const isCasualPrompt =
                isCasualChatPrompt(promptText) &&
                mentionTokens.length === 0 &&
                !(options?.contextFiles && options.contextFiles.length > 0) &&
                !(options?.images && options.images.length > 0);
            const hasActiveProblem = Boolean(
                effectiveActiveFile && problems.some((p) => isSamePath(p.filePath, effectiveActiveFile))
            );
            const promptAsksAboutError = /\b(error|errors|fix|bug|solve|debug|issue|broken|syntax|lint|fail|failing|problem|problems|warning|warnings)\b/i.test(
                promptText
            );
            const autoDiagnostics =
                !isCasualPrompt && formattedProblems && (hasActiveProblem || promptAsksAboutError)
                    ? formattedProblems
                    : '';

            const activeOpenContent = scopedFiles.find((f) => isSamePath(f.path, effectiveActiveFile))?.content;
            const skillSlashCommands = (contextSkills || [])
                .filter((s) => s.enabled)
                .map((s) => ({
                    command: `/${s.name}`,
                    label: s.name,
                    description: `[Skill] ${s.description}`,
                    icon: 'BookOpen',
                    promptTemplate: `Follow the "${s.name}" skill instructions (${s.filePath}):\n\n${s.instructions}`,
                    category: 'general' as const,
                }));
            const resolvedComposer = resolveComposerPrompt(promptText, {
                selection: editorSelectionText || undefined,
                selectionFilePath: effectiveActiveFile || undefined,
                selectionLineRange: editorSelectionRange,
                activeFilePath: effectiveActiveFile || undefined,
                activeFileContent: activeOpenContent,
                problems: formattedProblems || undefined,
                diff: resolvedDiff || undefined,
                terminalOutput: terminalLastOutput || undefined,
                slashCommands: [...getAllSlashCommands(loadSavedPrompts()), ...skillSlashCommands],
                symbolDetailsByName,
            });
            const resolvedWithDiag =
                autoDiagnostics && !mentionTokens.some((t) => t.kind === 'problems')
                    ? `${resolvedComposer.resolvedPrompt || promptText}\n\n[Active Editor / LSP Problems]\n${autoDiagnostics}`
                    : resolvedComposer.resolvedPrompt || promptText;
            const baseResolvedInstruction = resolvedWithDiag;
            const finalInstruction = isPlanRun
                ? `[PLANNING MODE ACTIVE — READ & PLAN ONLY]\n` +
                  `Inspect relevant workspace files first, make ZERO edits to disk, and run NO mutating commands.\n` +
                  `Produce a clear implementation plan wrapped in <implementation_plan>...</implementation_plan> with headings:\n` +
                  `### Objective\n### Files to Modify\n### New Files\n### Step-by-Step Plan\n### Verification Plan\n### Risks & Rollback\n\n` +
                  `User Request:\n${baseResolvedInstruction}`
                : baseResolvedInstruction;

            const mergedContextFiles: ContextFileAttachment[] = [...(options?.contextFiles || [])];
            const resolveTargetAbsPath = (raw: string): string => {
                if (/^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith('/')) return raw;
                if (!rootPath) return raw;
                const sep = rootPath.includes('\\') ? '\\' : '/';
                return `${rootPath.replace(/[\\/]+$/, '')}${sep}${raw.replace(/[\\/]+/g, sep).replace(/^[\\/]+/, '')}`;
            };
            const attachPathToContext = async (rawPath: string) => {
                const abs = resolveTargetAbsPath(rawPath);
                if (mergedContextFiles.some((cf) => isSamePath(cf.path, abs))) return;
                const openMatch = scopedFiles.find((f) => isSamePath(f.path, abs) || f.name === rawPath);
                let content = openMatch?.content;
                if (content === undefined && window.electronAPI?.fs?.readFile) {
                    try {
                        content = await window.electronAPI.fs.readFile(abs);
                    } catch {
                        content = undefined;
                    }
                }
                if (typeof content === 'string') {
                    const name = abs.split(/[\\/]/).pop() || abs;
                    mergedContextFiles.push({
                        id: `mention-${abs}`,
                        path: openMatch?.path || abs,
                        name,
                        content,
                        language: getLanguage(name),
                        source: 'workspace',
                    });
                }
            };
            for (const mFile of resolvedComposer.mentionedFilePaths) {
                await attachPathToContext(mFile);
            }
            for (const mFolder of resolvedComposer.mentionedFolderPaths) {
                const folderAbs = resolveTargetAbsPath(mFolder).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
                const inFolder = workspaceFileList.filter((wf) =>
                    wf.replace(/\\/g, '/').toLowerCase().startsWith(folderAbs + '/')
                );
                for (const fp of inFolder.slice(0, 6)) {
                    await attachPathToContext(fp);
                }
            }

            let runWithClassic = initialEngine === 'classic';
            const acpBridge = window.electronAPI?.acp || window.api?.acp;

            if (initialEngine === 'acp') {
                if (!acpBridge?.run) {
                    processEvent({
                        type: 'error',
                        title: 'ACP Unavailable',
                        message: 'External ACP agents require the Shilpi Electron desktop runtime.',
                    });
                } else {
                    activeEngineInRunRef.current = 'acp';
                    const acpRunId = `acp-${runId}-${now}`;
                    activeAcpRunIdRef.current = acpRunId;
                    const agentId = agentEngineRef.current.replace(/^acp:/, '');
                    const unsubscribe = acpBridge.onEvent((ev: any) => {
                        if (ev?.runId === acpRunId && activeRunIdRef.current === runId) {
                            processEvent(ev);
                        }
                    });
                    let acpResult: { ok: boolean; aborted?: boolean; error?: string } | undefined;
                    try {
                        acpResult = await acpBridge.run({
                            runId: acpRunId,
                            agentId,
                            instruction: finalInstruction,
                            workspaceRoot: rootPath || null,
                            activeFile: effectiveActiveFile || null,
                            contextFiles: mergedContextFiles.map((cf) => ({
                                path: cf.path,
                                name: cf.name,
                                content: cf.content,
                            })),
                            history: historyForApi,
                        });
                    } finally {
                        unsubscribe();
                        if (activeAcpRunIdRef.current === acpRunId) {
                            activeAcpRunIdRef.current = null;
                        }
                    }

                    if (activeRunIdRef.current === runId && !receivedFinal && !acpResult?.aborted) {
                        if (acpResult && !acpResult.ok && acpResult.error) {
                            processEvent({ type: 'error', title: 'ACP Agent Error', message: acpResult.error });
                        } else {
                            updateTurn((t) => haltTurnProgress(t, { outcome: 'failed' }));
                        }
                    }
                }
            }

            if (initialEngine === 'opencode' && ocBridge?.run) {
                activeEngineInRunRef.current = 'opencode';
                const ocRunId = `oc-${runId}-${now}`;
                activeOpencodeRunIdRef.current = ocRunId;
                const unsubscribe = ocBridge.onEvent((ev: any) => {
                    if (ev?.runId === ocRunId && activeRunIdRef.current === runId) {
                        processEvent(ev);
                    }
                });
                let ocResult: {
                    ok: boolean;
                    aborted?: boolean;
                    fallbackToClassic?: boolean;
                    error?: string;
                    finalEvent?: any;
                } | undefined;
                const matchedChosenModel = discoveredModels.find((m) => m.id === chosenModel);
                try {
                    ocResult = await ocBridge.run({
                        runId: ocRunId,
                        instruction: finalInstruction,
                        modelName: chosenModel,
                        provider: matchedChosenModel?.provider,
                        diagnostics: isCasualPrompt ? undefined : autoDiagnostics || formattedProblems || undefined,
                        casualChat: isCasualPrompt,
                        chatSessionId: activeSessionId || undefined,
                        freshSession: historyForApi.length === 0,
                        workspaceRoot: rootPath || null,
                        activeFile: effectiveActiveFile || null,
                        openFiles: scopedFiles.map((f) => ({
                            path: f.path,
                            content: f.content,
                            isDirty: Boolean(f.modified),
                        })),
                        images: (options?.images || []).map((img) => ({
                            name: img.name,
                            mimeType: img.mimeType,
                            dataUrl: img.previewUrl || `data:${img.mimeType || 'image/png'};base64,${img.dataBase64}`,
                        })),
                        contextFiles: mergedContextFiles.map((cf) => ({
                            path: cf.path,
                            name: cf.name,
                            content: cf.content,
                        })),
                        history: historyForApi,
                        askBeforeEditing: isPlanRun ? true : askBeforeEditing,
                        autoApproveCommands,
                        autoFallback: agentEngineRef.current === 'auto',
                        providerSettings: cfgSettings,
                    });
                } finally {
                    unsubscribe();
                    if (activeOpencodeRunIdRef.current === ocRunId) {
                        activeOpencodeRunIdRef.current = null;
                    }
                }

                if (activeRunIdRef.current === runId && !receivedFinal && ocResult?.ok && ocResult.finalEvent) {
                    processEvent(ocResult.finalEvent);
                }

                if (
                    ocResult &&
                    !ocResult.ok &&
                    !ocResult.aborted &&
                    agentEngineRef.current === 'auto' &&
                    (ocResult.fallbackToClassic || !receivedFinal)
                ) {
                    updateTurn((t) => ({
                        ...t,
                        currentActivity: 'Shilpi 2 unavailable — switching to Shilpi Classic...',
                    }));
                    runWithClassic = true;
                } else if (activeRunIdRef.current === runId && !receivedFinal && !ocResult?.aborted) {
                    if (ocResult?.error) {
                        const eMsg = ocResult.error;
                        processEvent({
                            type: 'error',
                            code: /more system memory|insufficient memory/i.test(eMsg)
                                ? 507
                                : /429|rate limit|too large|tokens per minute|\btpm\b/i.test(eMsg)
                                ? 429
                                : 500,
                            title: 'Shilpi 2 Error',
                            message: eMsg,
                        });
                    } else {
                        updateTurn((t) => haltTurnProgress(t, { outcome: 'failed' }));
                        setEditorStage('idle');
                    }
                }
            }

            if (runWithClassic) {
                activeEngineInRunRef.current = 'classic';
                const controller = new AbortController();
                abortControllerRef.current = controller;
                const classicOverrides = resolveClassicProviderOverrides(chosenModel, cfgSettings);
                const ctxApi = (window.electronAPI || window.api)?.context;
                const mcpApi = (window.electronAPI || window.api)?.mcp;
                const secApi = (window.electronAPI || window.api)?.security;
                const hooksApi = (window.electronAPI || window.api)?.hooks;
                const [ctxBuilt, knowState, mcpList, secPol, wsTrusted, hooksList] = await Promise.all([
                    ctxApi?.buildPrompt
                        ? ctxApi.buildPrompt({ workspaceRoot: rootPath || null, activeFilePath: effectiveActiveFile || null }).catch(() => null)
                        : Promise.resolve(null),
                    ctxApi?.getKnowledge
                        ? ctxApi.getKnowledge(rootPath || null).catch(() => null)
                        : Promise.resolve(null),
                    mcpApi?.listServers
                        ? mcpApi.listServers(rootPath || null).catch(() => [])
                        : Promise.resolve([]),
                    secApi?.getPolicy ? secApi.getPolicy().catch(() => null) : Promise.resolve(null),
                    secApi?.isWorkspaceTrusted ? secApi.isWorkspaceTrusted(rootPath || null).catch(() => true) : Promise.resolve(true),
                    hooksApi?.list ? hooksApi.list(rootPath || null).catch(() => []) : Promise.resolve([]),
                ]);

                const response = await fetch(backendUrl('/api/coding/run-stream'), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    signal: controller.signal,
                    body: JSON.stringify({
                        instruction: finalInstruction,
                        model_name: classicOverrides.model_name,
                        provider: classicOverrides.provider,
                        api_key: classicOverrides.api_key,
                        base_url: classicOverrides.base_url,
                        workspace_root: rootPath || undefined,
                        active_file: effectiveActiveFile || undefined,
                        open_files: scopedFiles.map((f) => ({
                            path: f.path,
                            content: f.content,
                            language: f.language,
                        })),
                        images: (options?.images || []).map((img) => ({
                            name: img.name,
                            mime_type: img.mimeType,
                            data_base64: img.dataBase64,
                        })),
                        context_files: mergedContextFiles.map((cf) => ({
                            path: cf.path,
                            name: cf.name,
                            content: cf.content,
                            language: cf.language,
                        })),
                        history: historyForApi,
                        ask_before_editing: isPlanRun ? true : askBeforeEditing,
                        auto_approve_commands: autoApproveCommands,
                        context_instructions: ctxBuilt?.promptBlock || undefined,
                        mcp_servers: Array.isArray(mcpList) ? mcpList.filter((s) => s.enabled) : [],
                        auto_learn_knowledge: Boolean(knowState?.autoLearnEnabled),
                        security_policy: secPol ? { ...secPol, workspaceTrusted: wsTrusted } : undefined,
                        hooks: Array.isArray(hooksList) ? hooksList : [],
                    }),
                });

                if (!response.ok || !response.body) {
                    const errText = await response.text().catch(() => '');
                    throw new Error(errText || `Server responded with ${response.status}`);
                }

                const reader = response.body.getReader();
                const decoder = new TextDecoder();
                let buffer = '';

                while (true) {
                    if (activeRunIdRef.current !== runId) break;
                    const { value, done } = await reader.read();
                    if (done) break;
                    if (activeRunIdRef.current !== runId) break;
                    buffer += decoder.decode(value, { stream: true });
                    const lines = buffer.split('\n');
                    buffer = lines.pop() || '';
                    for (const rawLine of lines) {
                        const trimmed = rawLine.trim();
                        if (!trimmed) continue;
                        try {
                            processEvent(JSON.parse(trimmed));
                        } catch {
                            // ignore partial line
                        }
                    }
                }
                if (activeRunIdRef.current === runId && buffer.trim()) {
                    try {
                        processEvent(JSON.parse(buffer.trim()));
                    } catch {}
                }
                if (activeRunIdRef.current === runId && !receivedFinal) {
                    updateTurn((t) => haltTurnProgress(t, { outcome: 'failed' }));
                }
            }
        } catch (err: any) {
            if (activeRunIdRef.current !== runId) return;
            if (err.name === 'AbortError') {
                updateTurn((t) =>
                    haltTurnProgress(t, {
                        outcome: 'stopped',
                        summary: t.summary || 'Stopped by user.',
                    })
                );
                setEditorStage('idle');
                return;
            }

            const raw = err.message || '';
            let code = 500;
            let title = 'Model unavailable';
            let explicitHint: string | undefined;

            if (raw.includes('410') || raw.toLowerCase().includes('retired')) {
                code = 410;
                title = 'Model retired';
                const match = raw.match(/Try\s+([\w\.\-:]+)/i);
                if (match && match[1]) explicitHint = match[1];
            } else if (raw.toLowerCase().includes('more system memory') || raw.toLowerCase().includes('insufficient memory')) {
                code = 507;
                title = 'Insufficient system memory';
            } else if (raw.includes('404')) {
                code = 404;
                title = 'Model not installed';
            } else if (raw.toLowerCase().includes('fetch') || raw.toLowerCase().includes('connect')) {
                code = 503;
                title = 'Server unreachable';
            }
            const suggestedModel = pickFallbackSuggestion(discoveredModels, chosenModel, raw, explicitHint);

            updateTurn((t) => haltTurnProgress(t, { outcome: 'failed' }));
            setTimeline((prev) => [...prev, {
                id: `${Date.now()}-err`,
                role: 'error',
                timestamp: Date.now(),
                errorDetails: {
                    code,
                    title,
                    message: raw,
                    suggestedModel,
                    raw
                }
            }]);
            setEditorStage('error');
        } finally {
            if (activeRunIdRef.current === runId) {
                setIsLoading(false);
                setPendingCommandApproval(null);
                abortControllerRef.current = null;
                setEditorStage((prev) => (prev === 'error' ? prev : 'idle'));
                if (rootPathRef.current) {
                    refreshFileTree();
                    void refreshGitStatus();
                }
            }
        }
    };
    executeAgentPromptRef.current = handleExecuteAgentPrompt;

    const handleCommandDecision = async (approvalId: string, decision: 'allow' | 'always' | 'reject') => {
        setPendingCommandApproval(null);
        void (window.electronAPI || window.api)?.remote?.clearApproval(approvalId);
        if (decision === 'always') {
            setAutoApproveCommands(true);
        }
        try {
            if (activeEngineInRunRef.current === 'opencode') {
                const ocBridge = window.electronAPI?.opencode || window.api?.opencode;
                if (ocBridge?.permissionDecision) {
                    const mapped = decision === 'always' ? 'auto_approve' : decision === 'allow' ? 'approved' : 'denied';
                    await ocBridge.permissionDecision(approvalId, mapped);
                    return;
                }
            }
            if (activeEngineInRunRef.current === 'acp') {
                const acpBridge = window.electronAPI?.acp || window.api?.acp;
                if (acpBridge?.permissionDecision) {
                    const mapped = decision === 'always' ? 'auto_approve' : decision === 'allow' ? 'approved' : 'denied';
                    await acpBridge.permissionDecision({ approvalId, decision: mapped });
                    return;
                }
            }
            await fetch(backendUrl('/api/coding/command-decision'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ approval_id: approvalId, decision }),
            });
        } catch (err) {
            console.warn('[coding] Failed to deliver command decision:', err);
        }
    };

    const handleRedoFromMessage = async (userMessageId: string) => {
        const msgIdx = timeline.findIndex((t) => t.id === userMessageId && t.role === 'user');
        if (msgIdx < 0) return;
        const promptText = (timeline[msgIdx].content || '').trim();
        if (!promptText) return;

        // Cancel any running stream first before incrementing runId inside execute
        activeRunIdRef.current += 1;
        if (activeOpencodeRunIdRef.current) {
            const ocBridge = window.electronAPI?.opencode || window.api?.opencode;
            void ocBridge?.abort?.(activeOpencodeRunIdRef.current);
            activeOpencodeRunIdRef.current = null;
        }
        if (activeAcpRunIdRef.current) {
            const acpBridge = window.electronAPI?.acp || window.api?.acp;
            void acpBridge?.cancel?.(activeAcpRunIdRef.current);
            activeAcpRunIdRef.current = null;
        }
        abortControllerRef.current?.abort();
        abortControllerRef.current = null;

        // Roll back every file change made at or after this user message (newest -> oldest)
        const rollbackMap = new Map<string, { path: string; content: string; isNew: boolean }>();
        const affectedTurns = timeline.slice(msgIdx).filter((t) => t.role === 'turn');
        for (let i = affectedTurns.length - 1; i >= 0; i--) {
            const turn = affectedTurns[i];
            const snaps =
                turn.preTurnFiles && turn.preTurnFiles.length > 0
                    ? turn.preTurnFiles
                    : (turn.fileChanges || []).map((fc) => ({
                          path: fc.filePath,
                          content: fc.originalContent || '',
                          isNew: !!fc.isNew,
                      }));
            for (const snap of snaps) {
                const key = snap.path.replace(/\\/g, '/').toLowerCase();
                rollbackMap.set(key, {
                    path: snap.path,
                    content: snap.content || '',
                    isNew: !!snap.isNew,
                });
            }
        }

        // Also include any active pendingPatches not already covered (e.g. legacy/unpersisted patches)
        for (const p of pendingPatches) {
            const key = p.filePath.replace(/\\/g, '/').toLowerCase();
            if (!rollbackMap.has(key)) {
                const snap = preEditSnapshotsRef.current.get(p.filePath);
                rollbackMap.set(key, {
                    path: p.filePath,
                    content: snap ? snap.content : p.originalContent || '',
                    isNew: snap ? !!snap.isNew : !!p.isNewFile,
                });
            }
        }

        const updatedOpenFiles = await revertSnapshotsMap(rollbackMap, openFiles);

        const rolledBackProjectFiles = workspaceRoots.length > 0
            ? updatedOpenFiles.filter((f) => isFileInProject(f.path, workspaceRoots))
            : updatedOpenFiles;
        const truncatedTimeline = timeline.slice(0, msgIdx);
        const origUserMsg = timeline[msgIdx];

        await handleExecuteAgentPrompt(promptText, {
            baseTimeline: truncatedTimeline,
            openFilesOverride: rolledBackProjectFiles,
            images: origUserMsg.attachedImages,
            contextFiles: origUserMsg.attachedFiles,
        });
    };

    const handleOpenAgentFile = useCallback((filePathOrName: string) => {
        if (!filePathOrName) return;
        const targetNorm = filePathOrName.replace(/\\/g, '/').toLowerCase();
        const foundOpen = projectOpenFiles.find(
            (f) => isSamePath(f.path, filePathOrName) || f.name.toLowerCase() === targetNorm.split('/').pop()
        );
        if (foundOpen) {
            setActiveFile(foundOpen.path);
            return;
        }
        if (rootPath) {
            const abs = /^[a-zA-Z]:[\\/]/.test(filePathOrName) || filePathOrName.startsWith('/')
                ? filePathOrName
                : `${rootPath}\\${filePathOrName.replace(/\//g, '\\')}`;
            openFile({ name: abs.split(/[\\/]/).pop() || abs, path: abs, type: 'file' });
        }
    }, [projectOpenFiles, rootPath]);

    const handleReviewAgentChanges = useCallback((filePath?: string) => {
        if (filePath) {
            const patch = pendingPatches.find((p) => isSamePath(p.filePath, filePath));
            if (patch) {
                const diffTabPath = `diff://${patch.filePath}?agent=1`;
                const name = `Diff: ${patch.filePath.split(/[\\/]/).pop()}`;
                setOpenFiles((prev) => {
                    const existing = prev.find((f) => f.path === diffTabPath);
                    if (existing) {
                        return prev.map((f) =>
                            f.path === diffTabPath
                                ? { ...f, diffOriginal: patch.originalContent, diffModified: patch.patchedContent }
                                : f
                        );
                    }
                    return [
                        ...prev,
                        {
                            path: diffTabPath,
                            name,
                            content: patch.unifiedDiff,
                            language: getLanguage(patch.filePath),
                            modified: false,
                            isDiff: true,
                            diffOriginal: patch.originalContent,
                            diffModified: patch.patchedContent,
                        },
                    ];
                });
                setActiveFile(diffTabPath);
                return;
            }
        }
        setDiffPreviewOpen(true);
    }, [pendingPatches]);
    const handleStopAgent = () => {
        if (pendingCommandApproval) {
            void handleCommandDecision(pendingCommandApproval.approvalId, 'reject');
        }
        if (activeOpencodeRunIdRef.current) {
            const ocBridge = window.electronAPI?.opencode || window.api?.opencode;
            void ocBridge?.abort?.(activeOpencodeRunIdRef.current);
            activeOpencodeRunIdRef.current = null;
        }
        if (activeAcpRunIdRef.current) {
            const acpBridge = window.electronAPI?.acp || window.api?.acp;
            void acpBridge?.cancel?.(activeAcpRunIdRef.current);
            activeAcpRunIdRef.current = null;
        }
        const bApiStop = (window.electronAPI || window.api)?.browser;
        if (browserState.agentControlling || browserState.pendingUrlApproval) {
            void bApiStop?.stopAgent?.();
        }
        activeRunIdRef.current += 1;
        abortControllerRef.current?.abort();
        abortControllerRef.current = null;
        setPendingCommandApproval(null);
        setIsLoading(false);
        setEditorStage('idle');
        setTimeline((prev) =>
            prev.map((t) =>
                t.isWorking
                    ? haltTurnProgress(t, {
                          outcome: 'stopped',
                          summary: t.summary || 'Stopped by user.',
                      })
                    : t
            )
        );
    };

    return {
        handleSpawnParallelSubagent,
        pickExecutionEngine,
        handleShowCacheCostReport,
        handleExecuteAgentPrompt,
        handleCommandDecision,
        handleRedoFromMessage,
        handleOpenAgentFile,
        handleReviewAgentChanges,
        handleStopAgent,
    };
}
