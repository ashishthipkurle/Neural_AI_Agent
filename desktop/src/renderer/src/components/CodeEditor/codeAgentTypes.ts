export type AgentStatus = 'idle' | 'planning' | 'coding' | 'done' | 'error'

export interface ModelOption {
    id: string
    name: string
    tag: 'cloud' | 'cloud free' | 'local'
    retired?: boolean
    retiredDate?: string
    suggestedReplacement?: string
}

export const AVAILABLE_MODELS: ModelOption[] = [
    { id: 'qwen2.5-coder:7b', name: 'Qwen 2.5 Coder 7B', tag: 'local' },
    { id: 'deepseek-coder-v2:16b', name: 'DeepSeek Coder V2 16B', tag: 'local' },
    { id: 'glm-5.3-flash:cloud', name: 'GLM 5.3 Flash Cloud', tag: 'cloud free' },
    { id: 'deepseek-v3:cloud', name: 'DeepSeek V3 Cloud', tag: 'cloud' },
    { id: 'qwen3-coder:480b', name: 'Qwen 3 Coder 480B', tag: 'cloud', retired: true, retiredDate: 'July 15, 2026', suggestedReplacement: 'glm-5.3-flash:cloud' }
]

export interface PlanStep {
    id: number
    title: string
    description?: string
    status: 'pending' | 'in_progress' | 'completed' | 'failed'
    affectedFiles?: string[]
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
    role: 'user' | 'assistant' | 'system' | 'step' | 'plan' | 'result' | 'error'
    timestamp: number
    content?: string
    steps?: PlanStep[]
    diff?: DiffSummary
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
