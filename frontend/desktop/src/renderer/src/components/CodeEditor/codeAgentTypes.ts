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
    promptCaching?: Record<string, any>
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

export interface TimelinePhaseSegment {
    id: string
    summary: string
    note?: string
    tools: ToolCallItem[]
    completed: boolean
    startedAt: number
    endedAt?: number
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
    workPhase?: 'working' | 'thinking' | 'executing' | 'done' | 'error'
    currentActivity?: string
    progressNote?: string
    phaseSegments?: TimelinePhaseSegment[]
    archivedToolCount?: number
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
    tokenUsage?: {
        inputTokens: number
        outputTokens: number
        totalTokens: number
        estimatedCostUsd: number
        estimated: boolean
    }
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

export interface ModelFolderGroup {
    key: string
    label: string
    isCloud: boolean
    models: ModelOption[]
}

const PROVIDER_FOLDER_METADATA: Record<string, { canonical: string; label: string; order: number }> = {
    gemini: { canonical: 'gemini', label: 'Gemini', order: 1 },
    google: { canonical: 'gemini', label: 'Gemini', order: 1 },
    openai: { canonical: 'openai', label: 'OpenAI', order: 2 },
    anthropic: { canonical: 'anthropic', label: 'Anthropic', order: 3 },
    ollama_cloud: { canonical: 'ollama_cloud', label: 'Ollama Cloud', order: 4 },
    deepseek: { canonical: 'deepseek', label: 'DeepSeek', order: 5 },
    groq: { canonical: 'groq', label: 'Groq', order: 6 },
    openrouter: { canonical: 'openrouter', label: 'OpenRouter', order: 7 },
    huggingface_api: { canonical: 'huggingface_api', label: 'Hugging Face', order: 8 },
    ollama: { canonical: 'ollama', label: 'Ollama (Local)', order: 10 },
    lm_studio: { canonical: 'lm_studio', label: 'LM Studio', order: 11 },
    local_custom: { canonical: 'local_custom', label: 'Local Server', order: 12 },
    huggingface_local: { canonical: 'huggingface_local', label: 'Hugging Face Local', order: 13 },
    llamacpp_local: { canonical: 'llamacpp_local', label: 'Local GGUF', order: 14 },
}

/**
 * Resolve which provider folder a model belongs to in the model picker dropdown
 * (e.g., all Gemini/Google AI models into `Gemini`, Ollama cloud tags into `Ollama Cloud`).
 */
export function resolveModelProviderFolder(m: ModelOption): {
    key: string
    label: string
    isCloud: boolean
    order: number
} {
    const isCloud = m.tag === 'cloud' || m.tag === 'cloud free'
    const rawProvider = (m.provider || '').trim().toLowerCase()
    const lowId = (m.id || '').trim().toLowerCase()

    if (rawProvider === 'ollama' || (!rawProvider && /(:cloud|-cloud)$/i.test(lowId))) {
        if (isCloud || /(:cloud|-cloud)$/i.test(lowId)) {
            const meta = PROVIDER_FOLDER_METADATA.ollama_cloud
            return { key: `cloud:${meta.canonical}`, label: meta.label, isCloud: true, order: meta.order }
        }
        const meta = PROVIDER_FOLDER_METADATA.ollama
        return { key: `local:${meta.canonical}`, label: meta.label, isCloud: false, order: meta.order }
    }

    if (rawProvider && PROVIDER_FOLDER_METADATA[rawProvider]) {
        const meta = PROVIDER_FOLDER_METADATA[rawProvider]
        const resolvedIsCloud = meta.canonical === 'gemini' ? true : isCloud
        return {
            key: `${resolvedIsCloud ? 'cloud' : 'local'}:${meta.canonical}`,
            label: meta.label,
            isCloud: resolvedIsCloud,
            order: meta.order,
        }
    }

    if (rawProvider.startsWith('custom_')) {
        const cap = (m.capacity || '').trim()
        const label =
            cap && !/^(cloud|cloud api|local|local server|offline pc)$/i.test(cap)
                ? cap
                : rawProvider
                      .replace(/^custom_/, '')
                      .replace(/[_-]+/g, ' ')
                      .replace(/\b\w/g, (c) => c.toUpperCase()) || 'Custom Provider'
        return {
            key: `${isCloud ? 'cloud' : 'local'}:${rawProvider}`,
            label,
            isCloud,
            order: 50,
        }
    }

    if (!rawProvider) {
        if (/^(google\/|gemini[\/:-]|gemma-|nano-banana)/i.test(lowId)) {
            const meta = PROVIDER_FOLDER_METADATA.gemini
            return { key: `cloud:${meta.canonical}`, label: meta.label, isCloud: true, order: meta.order }
        }
        if (/^(openai\/|gpt-|o[134](?:-|$))/i.test(lowId)) {
            const meta = PROVIDER_FOLDER_METADATA.openai
            return { key: `cloud:${meta.canonical}`, label: meta.label, isCloud: true, order: meta.order }
        }
        if (/^(anthropic\/|claude-)/i.test(lowId)) {
            const meta = PROVIDER_FOLDER_METADATA.anthropic
            return { key: `cloud:${meta.canonical}`, label: meta.label, isCloud: true, order: meta.order }
        }
        if (/^deepseek\//i.test(lowId)) {
            const meta = PROVIDER_FOLDER_METADATA.deepseek
            return { key: `cloud:${meta.canonical}`, label: meta.label, isCloud: true, order: meta.order }
        }
        if (/^groq\//i.test(lowId)) {
            const meta = PROVIDER_FOLDER_METADATA.groq
            return { key: `cloud:${meta.canonical}`, label: meta.label, isCloud: true, order: meta.order }
        }
        if (/^(lm_studio|local_custom)[/:]/i.test(lowId)) {
            const meta = PROVIDER_FOLDER_METADATA.local_custom
            return { key: `local:${meta.canonical}`, label: meta.label, isCloud: false, order: meta.order }
        }
    }

    return {
        key: `${isCloud ? 'cloud' : 'local'}:${rawProvider || 'other'}`,
        label: isCloud ? (rawProvider ? rawProvider.toUpperCase() : 'Other Cloud') : 'Local Models',
        isCloud,
        order: 99,
    }
}

/**
 * Group models into ordered provider folders (preserving model order within each folder).
 */
export function groupModelsByProvider(models: ModelOption[]): ModelFolderGroup[] {
    const map = new Map<string, ModelFolderGroup & { order: number }>()
    for (const m of models) {
        const info = resolveModelProviderFolder(m)
        let bucket = map.get(info.key)
        if (!bucket) {
            bucket = { key: info.key, label: info.label, isCloud: info.isCloud, order: info.order, models: [] }
            map.set(info.key, bucket)
        }
        bucket.models.push(m)
    }
    return Array.from(map.values())
        .sort((a, b) => (a.order !== b.order ? a.order - b.order : a.label.localeCompare(b.label)))
        .map(({ key, label, isCloud, models: grouped }) => ({ key, label, isCloud, models: grouped }))
}

/**
 * Format dropdown row subtitle specs without duplicating capability badges
 * (`Thinking`, `Vision`, `Tools`, or `Low RAM`) that already appear as pills below the title.
 */
export function formatModelRowBracketSpecs(opts: {
    param?: string
    isCloud: boolean
    sizeGb?: number | null
    rawId: string
    capacity?: string
    hasCapabilityPills: boolean
}): string {
    const specs: string[] = []
    if (opts.param) specs.push(opts.param)
    if (!opts.isCloud && typeof opts.sizeGb === 'number' && opts.sizeGb > 0) {
        specs.push(`${opts.sizeGb.toFixed(1)}GB`)
    }
    if (specs.length === 0 && !opts.hasCapabilityPills) {
        const text = `${opts.rawId} ${opts.capacity || ''}`
        if (/mini|1\.5b|compact|light/i.test(text)) specs.push('Fast')
        else if (/coder|code/i.test(opts.rawId)) specs.push('Code')
    }
    return specs.join(' · ')
}

export function resolveClassicProviderOverrides(modelId: string, cfg: ProviderSettingsConfig) {
    const raw = (modelId || '').trim();
    const low = raw.toLowerCase();

    for (const cp of cfg.customProviders || []) {
        if (!cp?.enabled || !cp.id) continue;
        const idLow = cp.id.toLowerCase();
        if (low.startsWith(`${idLow}:`) || low.startsWith(`${idLow}/`)) {
            return {
                model_name: raw.slice(cp.id.length + 1),
                provider: cp.id,
                api_key: cp.apiKey || undefined,
                base_url: cp.baseUrl || undefined,
            };
        }
    }
    if (low.startsWith('huggingface_api:') || low.startsWith('huggingface_api/')) {
        return {
            model_name: raw.slice('huggingface_api:'.length),
            provider: 'huggingface_api',
            api_key: cfg.huggingfaceKey || undefined,
        };
    }
    if (low.startsWith('huggingface_local:') || low.startsWith('huggingface_local/')) {
        return {
            model_name: raw.slice('huggingface_local:'.length),
            provider: 'huggingface_local',
        };
    }
    if (low.startsWith('llamacpp_local:') || low.startsWith('llamacpp:')) {
        return {
            model_name: raw.slice(raw.indexOf(':') + 1),
            provider: 'llamacpp_local',
        };
    }
    if (low.startsWith('lm_studio:') || low.startsWith('lm_studio/')) {
        return {
            model_name: raw.slice('lm_studio:'.length),
            provider: 'lm_studio',
            api_key: cfg.customServerKey || 'local',
            base_url: cfg.customServerUrl || undefined,
        };
    }
    if (low.startsWith('anthropic/') || low.startsWith('anthropic:') || raw.startsWith('claude-')) {
        return {
            model_name: raw.replace(/^anthropic[/:]/i, ''),
            provider: 'anthropic',
            api_key: cfg.anthropicKey || undefined,
        };
    }
    if (low.startsWith('openai/') || low.startsWith('openai:') || /^(gpt-|o[134]-|o[134]$)/.test(low)) {
        return {
            model_name: raw.replace(/^openai[/:]/i, ''),
            provider: 'openai',
            api_key: cfg.openaiKey || undefined,
        };
    }
    if (low.startsWith('google/') || low.startsWith('google:') || low.startsWith('gemini/') || low.startsWith('gemini:') || low.startsWith('gemini-')) {
        return {
            model_name: raw.replace(/^(google|gemini)[/:]/i, ''),
            provider: 'gemini',
            api_key: cfg.geminiKey || undefined,
        };
    }
    if (low.startsWith('openrouter/') || low.startsWith('openrouter:')) {
        return {
            model_name: raw.replace(/^openrouter[/:]/i, ''),
            provider: 'openrouter',
            api_key: cfg.openrouterKey || undefined,
        };
    }
    if (low.startsWith('deepseek/') || low.startsWith('deepseek:') || (low.startsWith('deepseek-') && !raw.includes(':'))) {
        return {
            model_name: raw.replace(/^deepseek[/:]/i, ''),
            provider: 'deepseek',
            api_key: cfg.deepseekKey || undefined,
        };
    }
    if (low.startsWith('groq/') || low.startsWith('groq:')) {
        return {
            model_name: raw.replace(/^groq[/:]/i, ''),
            provider: 'groq',
            api_key: cfg.groqKey || undefined,
        };
    }
    if (low.startsWith('local_custom/') || low.startsWith('local_custom:') || low.startsWith('custom:')) {
        return {
            model_name: raw.replace(/^(local_custom|custom)[/:]/i, ''),
            provider: 'openai_compatible',
            api_key: cfg.customServerKey || 'local',
            base_url: cfg.customServerUrl || undefined,
        };
    }
    if (low.startsWith('ollama:') || low.startsWith('ollama/')) {
        return {
            model_name: raw.replace(/^ollama[/:]/i, ''),
            provider: 'ollama',
            base_url: cfg.ollamaUrl || undefined,
        };
    }
    return {
        model_name: raw,
        base_url: cfg.ollamaUrl || undefined,
    };
}
