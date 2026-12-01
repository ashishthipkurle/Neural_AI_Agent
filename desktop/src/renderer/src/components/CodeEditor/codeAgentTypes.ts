export type AgentStatus = 'idle' | 'planning' | 'coding' | 'done' | 'error'
export type AgentEngineMode = 'auto' | 'opencode' | 'classic' | `acp:${string}`
export type AgentPlanningMode = 'fast' | 'plan'

export interface CustomProviderEntry {
    id: string
    name: string
    kind: 'local' | 'cloud'
    driver: string
    enabled: boolean
    baseUrl: string
    apiKey: string
    models: string[]
}

export interface ProviderSettingsConfig {
    ollamaUrl: string
    customServerUrl: string
    customServerKey: string
    customModels: string
    anthropicKey: string
    openaiKey: string
    geminiKey: string
    openrouterKey: string
    deepseekKey: string
    groqKey: string
    huggingfaceKey?: string
    huggingfaceModels?: string
    customProviders?: CustomProviderEntry[]
}

export const DEFAULT_PROVIDER_SETTINGS: ProviderSettingsConfig = {
    ollamaUrl: 'http://127.0.0.1:11434',
    customServerUrl: '',
    customServerKey: '',
    customModels: '',
    anthropicKey: '',
    openaiKey: '',
    geminiKey: '',
    openrouterKey: '',
    deepseekKey: '',
    groqKey: '',
    huggingfaceKey: '',
    huggingfaceModels: 'Qwen/Qwen2.5-Coder-32B-Instruct, meta-llama/Llama-3.3-70B-Instruct, deepseek-ai/DeepSeek-R1',
    customProviders: [],
}

export interface ModelOption {
    id: string
    name: string
    tag: 'cloud' | 'cloud free' | 'local'
    provider?: string
    installed?: boolean
    available?: boolean
    heavy?: boolean
    visionOnly?: boolean
    sizeGb?: number | null
    params?: string
    thinking?: boolean
    unavailableReason?: string
    vision?: boolean
    tools?: boolean
    capacity?: string
    retired?: boolean
    retiredDate?: string
    suggestedReplacement?: string
}

export const AVAILABLE_MODELS: ModelOption[] = [
    { id: 'auto', name: 'Auto (Smart Route)', tag: 'local', provider: 'auto', capacity: 'Best fit' },
    { id: 'qwen3-coder:480b-cloud', name: 'Qwen 3 Coder', tag: 'cloud', provider: 'ollama', params: '480B', tools: true, thinking: true, capacity: 'Cloud Coder' },
    { id: 'kimi-k2.5:cloud', name: 'Kimi K2.5', tag: 'cloud', provider: 'ollama', params: 'MoE', vision: true, tools: true, thinking: true, capacity: 'Multimodal Cloud' },
    { id: 'qwen3-vl:235b-instruct-cloud', name: 'Qwen 3 VL', tag: 'cloud', provider: 'ollama', params: '235B', vision: true, tools: true, thinking: true, capacity: 'Vision Coder' },
    { id: 'glm-5:cloud', name: 'GLM 5', tag: 'cloud', provider: 'ollama', tools: true, thinking: true, capacity: 'Reasoning Cloud' },
    { id: 'minimax-m2:cloud', name: 'MiniMax M2', tag: 'cloud', provider: 'ollama', params: '230B MoE', tools: true, thinking: true, capacity: 'Reasoning Cloud' },
    { id: 'gpt-oss:120b-cloud', name: 'GPT-OSS 120B', tag: 'cloud', provider: 'ollama', params: '120B', tools: true, thinking: true, capacity: 'Cloud' },
    { id: 'gpt-oss:20b-cloud', name: 'GPT-OSS 20B', tag: 'cloud', provider: 'ollama', params: '20B', tools: true, thinking: true, capacity: 'Fast Cloud' },
    { id: 'qwen2.5-coder:7b', name: 'Qwen 2.5 Coder', tag: 'local', provider: 'ollama', params: '7B', tools: true, capacity: 'Precision Coder' },
    { id: 'deepseek-coder:6.7b', name: 'DeepSeek Coder', tag: 'local', provider: 'ollama', params: '6.7B', capacity: 'Code Instruct' },
    { id: 'phi3:mini', name: 'Phi-3 Mini', tag: 'local', provider: 'ollama', params: '3.8B', capacity: 'Compact Fast' },
    { id: 'qwen2.5:1.5b', name: 'Qwen 2.5', tag: 'local', provider: 'ollama', params: '1.5B', capacity: 'Ultra-Light' },
    { id: 'claude-sonnet-4-20250514', name: 'Claude Sonnet 4', tag: 'cloud', provider: 'anthropic', vision: true, tools: true, thinking: true, capacity: 'Anthropic API' },
    { id: 'gpt-4o', name: 'GPT-4o', tag: 'cloud', provider: 'openai', vision: true, tools: true, capacity: 'OpenAI API' },
    { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', tag: 'cloud', provider: 'gemini', vision: true, tools: true, thinking: true, capacity: 'Google AI API' },
]

export interface ImageAttachment {
    id: string
    name: string
    mimeType: string
    dataBase64: string
    previewUrl: string
}

export interface ContextFileAttachment {
    id: string
    path: string
    name: string
    content: string
    language?: string
    source: 'workspace' | 'upload'
}

export interface PlanStep {
    id: number
    title: string
    description?: string
    status: 'pending' | 'in_progress' | 'completed' | 'failed'
    affectedFiles?: string[]
}

export interface ToolCallItem {
    id: string
    tool: string
    label: string
    target: string
    status: 'running' | 'done' | 'error'
    startedAt?: number
    durationMs?: number
    added?: number
    removed?: number
    detail?: string
}

export interface FileChangeRecord {
    filePath: string
    name: string
    relPath?: string
    isNew: boolean
    originalContent: string
    newContent: string
    diff: string
    added: number
    removed: number
    changedLines: number[]
    status?: 'pending' | 'accepted' | 'rejected'
}

export interface FileSnapshot {
    path: string
    content: string
    isNew?: boolean
}

export interface DiffSummary {
    added: number
    modified: number
    deleted: number
}

export interface TimelineEntry {
    id: string
    role: 'user' | 'assistant' | 'system' | 'step' | 'plan' | 'result' | 'error' | 'turn'
    timestamp: number
    startedAt?: number
    content?: string
    attachedImages?: ImageAttachment[]
    attachedFiles?: ContextFileAttachment[]
    steps?: PlanStep[]
    diff?: DiffSummary
    isWorking?: boolean
    currentActivity?: string
    thinkingMs?: number
    thoughtText?: string
    tools?: ToolCallItem[]
    summary?: string
    fileChanges?: FileChangeRecord[]
    totalAdded?: number
    totalRemoved?: number
    modelUsed?: string
    preTurnFiles?: FileSnapshot[]
    errorDetails?: {
        code: number
        title: string
        message: string
        suggestedModel?: string
        raw?: string
        requestId?: string
    }
    filesChanged?: string[]
    planArtifactId?: string
    artifactIds?: string[]
}

export interface PendingCommandApproval {
    approvalId: string
    command: string
    cwd?: string
    reason?: string
    isScratch?: boolean
}

export interface AgentChatSession {
    id: string
    title: string
    createdAt: number
    updatedAt: number
    timeline: TimelineEntry[]
    contextFiles?: string[]
    model?: string
}

/**
 * Filter chat sessions by title or message content (case-insensitive).
 */
export function filterChatSessions(sessions: AgentChatSession[], query: string): AgentChatSession[] {
    const trimmed = String(query || '').trim().toLowerCase()
    if (!trimmed) return sessions
    return sessions.filter((s) => {
        if ((s.title || '').toLowerCase().includes(trimmed)) return true
        return (s.timeline || []).some(
            (t) =>
                (t.content && t.content.toLowerCase().includes(trimmed)) ||
                (t.summary && t.summary.toLowerCase().includes(trimmed))
        )
    })
}

/**
 * Deep-clone an existing chat session (optionally up to a turn ID) into a fresh fork.
 */
export function forkChatSession(
    source: AgentChatSession,
    existingCount: number,
    options?: { upToEntryId?: string; nowMs?: number; newId?: string }
): AgentChatSession {
    const now = options?.nowMs ?? Date.now()
    const rawTimeline = Array.isArray(source.timeline) ? source.timeline : []
    let sliced = rawTimeline
    if (options?.upToEntryId) {
        const idx = rawTimeline.findIndex((t) => t.id === options.upToEntryId)
        if (idx >= 0) sliced = rawTimeline.slice(0, idx + 1)
    }
    const clonedTimeline: TimelineEntry[] = sliced.map((entry) => ({
        ...entry,
        isWorking: false,
        steps: entry.steps ? entry.steps.map((st) => ({ ...st })) : undefined,
        tools: entry.tools ? entry.tools.map((tl) => ({ ...tl })) : undefined,
        fileChanges: entry.fileChanges ? entry.fileChanges.map((fc) => ({ ...fc })) : undefined,
        preTurnFiles: entry.preTurnFiles ? entry.preTurnFiles.map((f) => ({ ...f })) : undefined,
    }))
    const baseTitle = (source.title || `Chat ${existingCount}`).replace(/\s*\(Fork(?:\s+\d+)?\)$/i, '').trim()
    return {
        id: options?.newId || `session-${now}-${Math.random().toString(36).slice(2, 7)}`,
        title: `${baseTitle} (Fork)`,
        createdAt: now,
        updatedAt: now,
        timeline: clonedTimeline,
        contextFiles: source.contextFiles ? [...source.contextFiles] : undefined,
        model: source.model,
    }
}

/**
 * Select the best fallback model suggestion when a coding run fails,
 * honoring explicit Google/provider upgrade hints (e.g. `models/gemini-3.8-flash`)
 * and temporary 503 overload retries onto sibling active models.
 */
export function pickFallbackSuggestion(
    models: ModelOption[],
    failedModelId: string,
    errMessage: string,
    backendSuggested?: string
): string | undefined {
    const failedLow = (failedModelId || '').trim().toLowerCase()
    const failedBare = failedLow.replace(/^(google|gemini|ollama|openai|anthropic|openrouter|deepseek|groq)[/:]/i, '')
    const failedMeta = models.find(
        (m) =>
            m.id.toLowerCase() === failedLow ||
            m.id.toLowerCase().replace(/^(google|gemini|ollama|openai|anthropic|openrouter|deepseek|groq)[/:]/i, '') === failedBare
    )
    const failedWasCloud =
        failedMeta?.tag === 'cloud' ||
        /^(google|gemini|anthropic|openai|openrouter|deepseek|groq)[/:]/i.test(failedLow) ||
        /^(gemini-|claude-|gpt-|o[134]-|gemma-)/i.test(failedBare)

    // Honor explicit provider upgrade recommendations like "update your code to use models/gemini-3.8-flash"
    const upgradeMatch =
        (errMessage || '').match(/(?:update your code to use|use)\s+models\/([a-z0-9][a-z0-9._:/-]{2,})/i) ||
        (errMessage || '').match(/\btry\s+([a-z0-9]+(?:[-/:.][a-z0-9._-]+)+)/i) ||
        (errMessage || '').match(/Did you mean:\s*([a-z0-9][a-z0-9._:/-]{2,})/i)
    if (upgradeMatch && upgradeMatch[1]) {
        const recRaw = upgradeMatch[1].replace(/[.,?;:]+$/, '').trim()
        const recBare = recRaw.replace(/^(models|google|gemini)[/:]/i, '').toLowerCase()
        if (recBare && recBare !== failedBare) {
            const catalogMatch = models.find(
                (m) =>
                    !m.retired &&
                    m.installed !== false &&
                    m.available !== false &&
                    (m.id.toLowerCase() === recBare || m.id.toLowerCase().endsWith(`/${recBare}`))
            )
            return catalogMatch ? catalogMatch.id : recRaw.replace(/^models\//i, '')
        }
    }

    const availMatch = (errMessage || '').match(/available\s*\(\s*([\d.]+)\s*GiB/i)
    const availGib = availMatch ? parseFloat(availMatch[1]) : null
    const fitsAvail = (modelId: string, m?: ModelOption): boolean => {
        if (m?.tag === 'cloud') return true
        if (availGib != null && availGib > 0) {
            if (typeof m?.sizeGb === 'number' && m.sizeGb > 0) {
                return m.sizeGb <= availGib * 0.95
            }
            if (availGib < 1.9 && /phi3/i.test(modelId)) return false
        }
        return !m?.heavy
    }

    const isTransientOverload = /high demand|temporarily unavailable|overloaded|503|rate limit|429/i.test(errMessage || '')

    const isSameFailedTarget = (id: string): boolean => {
        const low = id.trim().toLowerCase()
        const bare = low.replace(/^(google|gemini|ollama|openai|anthropic|openrouter|deepseek|groq)[/:]/i, '')
        if (low === failedLow || (failedBare && bare === failedBare)) return true
        // When key/auth failed for Gemini 2.5 legacy, allow Gemini 3.x replacements; only exclude identical family if auth itself failed
        if (/invalid|unauthorized|401|403/i.test(errMessage || '') && failedBare.startsWith('gemini-') && bare.startsWith('gemini-')) {
            return true
        }
        if (!isTransientOverload && /^gemini-2\./i.test(failedBare) && /^gemini-2\./i.test(bare)) {
            return true
        }
        return false
    }

    const cleanPool = models.filter(
        (m) =>
            m.id !== 'auto' &&
            m.installed !== false &&
            m.available !== false &&
            !m.retired &&
            !m.visionOnly &&
            !isSameFailedTarget(m.id)
    )

    if (backendSuggested && !isSameFailedTarget(backendSuggested)) {
        const matched = cleanPool.find((m) => m.id.toLowerCase() === backendSuggested.trim().toLowerCase())
        if (matched && fitsAvail(backendSuggested, matched)) return matched.id
    }

    const fitting = cleanPool.filter((m) => fitsAvail(m.id, m))
    const pool = fitting.length > 0 ? fitting : cleanPool
    const preferred = failedWasCloud
        ? pool.find((m) => m.tag === 'cloud' && /gemini-3\.8|gemini-3\.7|claude|gpt|deepseek/i.test(m.id)) ||
          pool.find((m) => m.tag === 'cloud' || /coder|qwen2\.5|claude|gpt|deepseek/i.test(m.id)) ||
          pool.find((m) => !/phi3/i.test(m.id)) ||
          pool[0]
        : pool.find((m) => /coder|qwen2\.5|cloud/i.test(m.id)) ||
          pool.find((m) => /phi3/i.test(m.id)) ||
          pool[0]
    return preferred?.id
}
