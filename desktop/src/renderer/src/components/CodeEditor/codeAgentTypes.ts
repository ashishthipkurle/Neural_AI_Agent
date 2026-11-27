export type AgentStatus = 'idle' | 'planning' | 'coding' | 'done' | 'error'

export interface ModelOption {
    id: string
    name: string
    tag: 'cloud' | 'cloud free' | 'local'
    provider?: string
    installed?: boolean
    available?: boolean
    heavy?: boolean
    visionOnly?: boolean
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
    { id: 'qwen3-coder:480b-cloud', name: 'Qwen 3 Coder 480B Cloud', tag: 'cloud', provider: 'ollama', tools: true, capacity: '480B Cloud Coder' },
    { id: 'kimi-k2.5:cloud', name: 'Kimi K2.5 Cloud', tag: 'cloud', provider: 'ollama', vision: true, tools: true, capacity: 'Multimodal Cloud' },
    { id: 'qwen3-vl:235b-instruct-cloud', name: 'Qwen 3 VL 235B Cloud', tag: 'cloud', provider: 'ollama', vision: true, tools: true, capacity: '235B Vision' },
    { id: 'glm-5:cloud', name: 'GLM 5 Cloud', tag: 'cloud', provider: 'ollama', tools: true, capacity: 'Cloud' },
    { id: 'minimax-m2:cloud', name: 'MiniMax M2 Cloud', tag: 'cloud', provider: 'ollama', tools: true, capacity: '230B MoE Cloud' },
    { id: 'gpt-oss:120b-cloud', name: 'GPT-OSS 120B Cloud', tag: 'cloud', provider: 'ollama', tools: true, capacity: '120B Cloud' },
    { id: 'gpt-oss:20b-cloud', name: 'GPT-OSS 20B Cloud', tag: 'cloud', provider: 'ollama', tools: true, capacity: '20B Cloud' },
    { id: 'qwen2.5-coder:7b', name: 'Qwen 2.5 Coder 7B', tag: 'local', provider: 'ollama', tools: true, capacity: '7B Precision Coder' },
    { id: 'deepseek-coder:6.7b', name: 'DeepSeek Coder 6.7B', tag: 'local', provider: 'ollama', capacity: '7B Fast Local' },
    { id: 'phi3:mini', name: 'Phi-3 Mini 3.8B', tag: 'local', provider: 'ollama', capacity: '3.8B Compact' },
    { id: 'qwen2.5:1.5b', name: 'Qwen 2.5 1.5B', tag: 'local', provider: 'ollama', capacity: '1.5B Ultra-Light' },
    { id: 'claude-sonnet-4-20250514', name: 'Claude Sonnet 4', tag: 'cloud', provider: 'anthropic', vision: true, tools: true, capacity: 'Anthropic API' },
    { id: 'gpt-4o', name: 'GPT-4o', tag: 'cloud', provider: 'openai', vision: true, tools: true, capacity: 'OpenAI API' },
    { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', tag: 'cloud', provider: 'gemini', vision: true, tools: true, capacity: 'Google AI API' },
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
