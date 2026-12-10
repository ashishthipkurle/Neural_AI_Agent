import React, { useId } from 'react'
import { Sparkles, Server } from 'lucide-react'
import type { ModelOption } from './codeAgentTypes'

export type LlmCompanyId =
    | 'auto'
    | 'openai'
    | 'anthropic'
    | 'google'
    | 'qwen'
    | 'deepseek'
    | 'meta'
    | 'mistral'
    | 'xai'
    | 'moonshot'
    | 'zhipu'
    | 'minimax'
    | 'microsoft'
    | 'nvidia'
    | 'cohere'
    | 'perplexity'
    | 'groq'
    | 'ollama'
    | 'openrouter'
    | 'huggingface'
    | 'local'

export interface LlmCompanyMeta {
    id: LlmCompanyId
    name: string
    tintClass: string
}

const COMPANY_CATALOG: Record<LlmCompanyId, LlmCompanyMeta> = {
    auto: { id: 'auto', name: 'Auto (Smart Route)', tintClass: 'text-[#5b46e8] dark:text-[#a792ff]' },
    openai: { id: 'openai', name: 'OpenAI', tintClass: 'text-[#10a37f] dark:text-[#34d399]' },
    anthropic: { id: 'anthropic', name: 'Anthropic', tintClass: 'text-[#d97757] dark:text-[#f09d7c]' },
    google: { id: 'google', name: 'Google Gemini', tintClass: 'text-[#4285f4]' },
    qwen: { id: 'qwen', name: 'Qwen (Alibaba)', tintClass: 'text-[#615ced] dark:text-[#8b87ff]' },
    deepseek: { id: 'deepseek', name: 'DeepSeek', tintClass: 'text-[#4d6bfe] dark:text-[#7892ff]' },
    meta: { id: 'meta', name: 'Meta (Llama)', tintClass: 'text-[#0668e1] dark:text-[#60a5fa]' },
    mistral: { id: 'mistral', name: 'Mistral AI', tintClass: 'text-[#fa520f] dark:text-[#fb923c]' },
    xai: { id: 'xai', name: 'xAI (Grok)', tintClass: 'text-[#18181b] dark:text-white' },
    moonshot: { id: 'moonshot', name: 'Moonshot (Kimi)', tintClass: 'text-[#6366f1] dark:text-[#818cf8]' },
    zhipu: { id: 'zhipu', name: 'Zhipu AI (GLM)', tintClass: 'text-[#3859ff] dark:text-[#6e87ff]' },
    minimax: { id: 'minimax', name: 'MiniMax', tintClass: 'text-[#e11d48] dark:text-[#fb7185]' },
    microsoft: { id: 'microsoft', name: 'Microsoft (Phi)', tintClass: 'text-[#00a4ef]' },
    nvidia: { id: 'nvidia', name: 'NVIDIA', tintClass: 'text-[#76b900]' },
    cohere: { id: 'cohere', name: 'Cohere', tintClass: 'text-[#39594d] dark:text-[#6ee7b7]' },
    perplexity: { id: 'perplexity', name: 'Perplexity', tintClass: 'text-[#20808d] dark:text-[#45b8c7]' },
    groq: { id: 'groq', name: 'Groq', tintClass: 'text-[#f55036]' },
    ollama: { id: 'ollama', name: 'Ollama', tintClass: 'text-[#1e293b] dark:text-slate-100' },
    openrouter: { id: 'openrouter', name: 'OpenRouter', tintClass: 'text-[#6467f2] dark:text-[#8b8eff]' },
    huggingface: { id: 'huggingface', name: 'Hugging Face', tintClass: 'text-[#eab308]' },
    local: { id: 'local', name: 'Local Server', tintClass: 'text-emerald-600 dark:text-emerald-400' },
}

function matchCompanyFromText(text: string): LlmCompanyId | null {
    const s = (text || '').trim().toLowerCase()
    if (!s) return null
    if (s === 'auto') return 'auto'
    if (/(?:^|[/:_-])(openai|chatgpt|gpt-?oss|gpt-?\d|o[134](?:-|:|$))|\bopenai\b/i.test(s)) return 'openai'
    if (/(?:^|[/:_-])(anthropic|claude)|\bclaude\b/i.test(s)) return 'anthropic'
    if (/(?:^|[/:_-])(google|gemini|gemma|nano-banana|palm)|\bgemini\b|\bgemma\b/i.test(s)) return 'google'
    if (/(?:^|[/:_-])(qwen|qwq|alibaba)|\bqwen\d*/i.test(s)) return 'qwen'
    if (/(?:^|[/:_-])deepseek|\bdeepseek\b/i.test(s)) return 'deepseek'
    if (/(?:^|[/:_-])(meta-llama|meta|llama|codellama)|\bllama/i.test(s)) return 'meta'
    if (/(?:^|[/:_-])(mistral|mixtral|codestral|devstral|pixtral|ministral)/i.test(s)) return 'mistral'
    if (/(?:^|[/:_-])(xai|x-ai|grok)|\bgrok\b/i.test(s)) return 'xai'
    if (/(?:^|[/:_-])(kimi|moonshot)|\bkimi\b/i.test(s)) return 'moonshot'
    if (/(?:^|[/:_-])(glm|chatglm|zhipu|z-ai)|\bglm\b/i.test(s)) return 'zhipu'
    if (/(?:^|[/:_-])minimax|\bminimax\b/i.test(s)) return 'minimax'
    if (/(?:^|[/:_-])(microsoft|phi\d|phi-|wizardlm)|\bphi-?\d/i.test(s)) return 'microsoft'
    if (/(?:^|[/:_-])(nvidia|nemotron)|\bnemotron\b/i.test(s)) return 'nvidia'
    if (/(?:^|[/:_-])(cohere|command-r)|\bcommand-r/i.test(s)) return 'cohere'
    if (/(?:^|[/:_-])(perplexity|sonar)|\bperplexity\b/i.test(s)) return 'perplexity'
    if (/(?:^|[/:_-])groq|\bgroq\b/i.test(s)) return 'groq'
    if (/(?:^|[/:_-])openrouter|\bopenrouter\b/i.test(s)) return 'openrouter'
    if (/(?:^|[/:_-])huggingface|\bhugging\s*face\b/i.test(s)) return 'huggingface'
    if (/(?:^|[/:_-])ollama|\bollama\b/i.test(s)) return 'ollama'
    return null
}

/**
 * Resolve the creator company (e.g. OpenAI, Anthropic, Google, Meta, DeepSeek, Qwen)
 * for a model entry, falling back to its hosting provider when the family is generic.
 */
export function resolveLlmCompany(model?: Partial<ModelOption> | string | null): LlmCompanyMeta {
    if (typeof model === 'string') {
        const fromStr = matchCompanyFromText(model) || 'ollama'
        return COMPANY_CATALOG[fromStr]
    }
    const id = model?.id || ''
    const name = model?.name || ''
    const provider = model?.provider || ''

    if (id.toLowerCase() === 'auto' || provider.toLowerCase() === 'auto') {
        return COMPANY_CATALOG.auto
    }

    const fromModelIdOrName = matchCompanyFromText(id) || matchCompanyFromText(name)
    if (fromModelIdOrName) {
        return COMPANY_CATALOG[fromModelIdOrName]
    }

    const fromProvider = matchCompanyFromText(provider)
    if (fromProvider) {
        return COMPANY_CATALOG[fromProvider]
    }

    if (/lm_studio|local_custom|llamacpp_local/i.test(provider)) {
        return COMPANY_CATALOG.local
    }

    return COMPANY_CATALOG.ollama
}

/**
 * Resolve the company/provider emblem for a grouped provider folder header.
 */
export function resolveProviderFolderCompany(folderKey: string, label?: string): LlmCompanyMeta {
    const cleanKey = (folderKey || '').replace(/^(cloud|local):/, '').toLowerCase()
    if (cleanKey === 'gemini' || cleanKey === 'google') return COMPANY_CATALOG.google
    if (cleanKey === 'openai') return COMPANY_CATALOG.openai
    if (cleanKey === 'anthropic') return COMPANY_CATALOG.anthropic
    if (cleanKey === 'deepseek') return COMPANY_CATALOG.deepseek
    if (cleanKey === 'groq') return COMPANY_CATALOG.groq
    if (cleanKey === 'openrouter') return COMPANY_CATALOG.openrouter
    if (cleanKey === 'ollama' || cleanKey === 'ollama_cloud') return COMPANY_CATALOG.ollama
    if (cleanKey === 'huggingface_api' || cleanKey === 'huggingface_local') return COMPANY_CATALOG.huggingface
    if (cleanKey === 'lm_studio' || cleanKey === 'local_custom' || cleanKey === 'llamacpp_local') return COMPANY_CATALOG.local

    const matched = matchCompanyFromText(cleanKey) || matchCompanyFromText(label || '')
    return matched ? COMPANY_CATALOG[matched] : COMPANY_CATALOG.local
}

function renderBrandSvg(companyId: LlmCompanyId, size: number, gradId: string): React.ReactNode {
    switch (companyId) {
        case 'auto':
            return <Sparkles size={size} className="text-[#5b46e8] dark:text-[#a792ff]" />

        case 'openai':
            return (
                <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M22.28 9.82a5.98 5.98 0 0 0-.52-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 4.98 4.18a5.98 5.98 0 0 0-4 2.9 6.05 6.05 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9A5.98 5.98 0 0 0 13.26 24a6.06 6.06 0 0 0 5.77-4.21 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.75-7.07zm-9.02 12.6a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.8.8 0 0 0 .39-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.49 4.5zm-9.66-4.13a4.47 4.47 0 0 1-.54-3.01l.14.08 4.79 2.76a.77.77 0 0 0 .78 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06L9.74 19.95a4.5 4.5 0 0 1-6.14-1.66zM2.34 7.9a4.49 4.49 0 0 1 2.37-1.97V11.6a.77.77 0 0 0 .39.68l5.81 3.35-2.02 1.17a.08.08 0 0 1-.07 0l-4.83-2.79A4.5 4.5 0 0 1 2.34 7.9zm16.6 3.86L13.1 8.36l2.02-1.16a.08.08 0 0 1 .07 0l4.83 2.79a4.49 4.49 0 0 1-.68 8.1v-5.67a.79.79 0 0 0-.4-.66zm2.01-3.02l-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.41 9.23V6.9a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.69zm-12.64 4.14l-2.02-1.16a.08.08 0 0 1-.04-.06V6.08a4.5 4.5 0 0 1 7.38-3.45l-.14.08-4.78 2.76a.8.8 0 0 0-.4.68v6.73zm1.1-2.37l2.6-1.5 2.6 1.5v3l-2.6 1.5-2.6-1.5v-3z" />
                </svg>
            )

        case 'anthropic':
            return (
                <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M13.83 3.5h2.6l6.07 17h-2.65l-1.26-3.75h-5.64l1.15 3.75h-2.68L13.83 3.5zm-.42 10.85h4.32l-2.16-6.5-2.16 6.5zM7.65 3.5h2.56l-5.7 17H1.9l5.75-17z" />
                </svg>
            )

        case 'google':
            return (
                <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <defs>
                        <linearGradient id={gradId} x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
                            <stop offset="0%" stopColor="#4285F4" />
                            <stop offset="55%" stopColor="#9B72CB" />
                            <stop offset="100%" stopColor="#D96570" />
                        </linearGradient>
                    </defs>
                    <path
                        d="M12 2C12.7 7.1 16.9 11.3 22 12C16.9 12.7 12.7 16.9 12 22C11.3 16.9 7.1 12.7 2 12C7.1 11.3 11.3 7.1 12 2Z"
                        fill={`url(#${gradId})`}
                    />
                </svg>
            )

        case 'meta':
            return (
                <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M6.5 6.5c2.2 0 4 2.5 5.5 5.5 1.5-3 3.3-5.5 5.5-5.5 2.5 0 4.5 2.4 4.5 5.8 0 3.2-1.8 5.2-4 5.2-2.2 0-3.9-2.2-6-6-2.1 3.8-3.8 6-6 6-2.2 0-4-2-4-5.2 0-3.4 2-5.8 4.5-5.8z" />
                </svg>
            )

        case 'deepseek':
            return (
                <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M19.8 7.5c-1.1-1.9-3.5-3-6.2-3-3.6 0-6.6 2.1-7.8 5.2C4.3 9.2 2.8 8 2 6.5c-.2 2.4.7 4.4 2.6 5.6-.3 1-.3 2.1 0 3.1 1 3.1 4.4 5 8.5 5 4.8 0 8.9-3.2 8.9-7.6 0-2-.8-3.7-2.2-5.1zm-5.4 6.1a1.3 1.3 0 1 1 0-2.6 1.3 1.3 0 0 1 0 2.6z" />
                </svg>
            )

        case 'qwen':
            return (
                <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M12 2l3.4 5.9 6.6 1-4.8 4.7 1.1 6.6-6.3-3.2L5.7 20.2l1.1-6.6L2 8.9l6.6-1L12 2zm0 5.1L9.9 10.6l-3.9.6 2.8 2.8-.7 3.9 3.9-2 3.9 2-.7-3.9 2.8-2.8-3.9-.6L12 7.1z" />
                </svg>
            )

        case 'mistral':
            return (
                <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <rect x="3" y="4" width="3.6" height="3.2" fill="#F7D046" />
                    <rect x="17.4" y="4" width="3.6" height="3.2" fill="#F7D046" />
                    <rect x="3" y="8" width="7.2" height="3.2" fill="#F2A73B" />
                    <rect x="13.8" y="8" width="7.2" height="3.2" fill="#F2A73B" />
                    <rect x="3" y="12" width="18" height="3.2" fill="#EE792F" />
                    <rect x="3" y="16" width="3.6" height="4" fill="#EB5829" />
                    <rect x="10.2" y="16" width="3.6" height="4" fill="#EB5829" />
                    <rect x="17.4" y="16" width="3.6" height="4" fill="#EB5829" />
                </svg>
            )

        case 'xai':
            return (
                <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M3.2 4h3.5l5.4 7.7L18.1 4h2.7l-7.4 9.5L21 20h-3.5l-5.7-8.1L5.5 20H2.8l7.7-9.9L3.2 4z" />
                </svg>
            )

        case 'moonshot':
            return (
                <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M13.5 3.1a9 9 0 1 0 7.4 13.7 7.2 7.2 0 0 1-7.4-13.7z" />
                    <circle cx="18.2" cy="6.2" r="1.8" />
                </svg>
            )

        case 'zhipu':
            return (
                <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M5 6h14L5 18h14" />
                </svg>
            )

        case 'minimax':
            return (
                <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
                    <path d="M4 15V9M8 18V6M12 16V8M16 18V6M20 15V9" />
                </svg>
            )

        case 'microsoft':
            return (
                <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <rect x="3" y="3" width="8.5" height="8.5" rx="1" fill="#F25022" />
                    <rect x="12.5" y="3" width="8.5" height="8.5" rx="1" fill="#7FBA00" />
                    <rect x="3" y="12.5" width="8.5" height="8.5" rx="1" fill="#00A4EF" />
                    <rect x="12.5" y="12.5" width="8.5" height="8.5" rx="1" fill="#FFB900" />
                </svg>
            )

        case 'nvidia':
            return (
                <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
                    <path d="M2 12c2.5-4.2 6.4-6.5 10.5-6.5 4.8 0 8.5 3.1 8.5 6.8 0 3.4-3.1 6-6.8 6-3.1 0-5.4-2.1-5.4-4.7 0-2.3 1.9-4 4.2-4 1.9 0 3.3 1.3 3.3 2.8" />
                </svg>
            )

        case 'cohere':
            return (
                <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <circle cx="8.5" cy="9" r="3.5" />
                    <rect x="12.5" y="5.5" width="7.5" height="7" rx="3.5" />
                    <rect x="4" y="14" width="11" height="5.5" rx="2.75" />
                </svg>
            )

        case 'perplexity':
            return (
                <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 3v18M5.5 7l13 10M18.5 7l-13 10M6 12h12" />
                </svg>
            )

        case 'groq':
            return (
                <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M17.5 8.5A6.5 6.5 0 1 0 18.5 13H12" />
                    <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
                </svg>
            )

        case 'ollama':
            return (
                <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M8 9V4.5a1.5 1.5 0 0 1 2.8-.7L12 6l1.2-2.2A1.5 1.5 0 0 1 16 4.5V9" />
                    <path d="M6.5 13.5a5.5 5.5 0 1 0 11 0v-1.2A4.3 4.3 0 0 0 13.2 8h-2.4a4.3 4.3 0 0 0-4.3 4.3v1.2z" />
                    <circle cx="9.8" cy="12.2" r="0.8" fill="currentColor" stroke="none" />
                    <circle cx="14.2" cy="12.2" r="0.8" fill="currentColor" stroke="none" />
                    <path d="M10.5 15.2c.9.7 2.1.7 3 0" />
                </svg>
            )

        case 'openrouter':
            return (
                <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="5" cy="12" r="2.2" fill="currentColor" stroke="none" />
                    <circle cx="18.5" cy="6.5" r="2.2" fill="currentColor" stroke="none" />
                    <circle cx="18.5" cy="17.5" r="2.2" fill="currentColor" stroke="none" />
                    <path d="M7.2 12h4.2l5.1-4.6M11.4 12l5.1 4.6" />
                </svg>
            )

        case 'huggingface':
            return (
                <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <circle cx="12" cy="12" r="9" fill="#FFD21E" />
                    <circle cx="9.2" cy="10.2" r="1.2" fill="#1E293B" />
                    <circle cx="14.8" cy="10.2" r="1.2" fill="#1E293B" />
                    <path d="M8.5 14.2c1 1.6 6 1.6 7 0" stroke="#1E293B" strokeWidth="1.7" strokeLinecap="round" />
                </svg>
            )

        case 'local':
        default:
            return <Server size={size} />
    }
}

export interface ModelCompanyIconProps {
    model?: Partial<ModelOption> | string | null
    providerKey?: string
    label?: string
    companyId?: LlmCompanyId
    size?: number
    withBadge?: boolean
    statusDot?: 'cloud' | 'local' | 'heavy'
    className?: string
}

export const ModelCompanyIcon: React.FC<ModelCompanyIconProps> = ({
    model,
    providerKey,
    label,
    companyId,
    size = 13,
    withBadge = false,
    statusDot,
    className = '',
}) => {
    const gradId = useId().replace(/:/g, '_')
    const meta = companyId
        ? COMPANY_CATALOG[companyId]
        : providerKey !== undefined
        ? resolveProviderFolderCompany(providerKey, label)
        : resolveLlmCompany(model)

    const svg = renderBrandSvg(meta.id, size, gradId)

    if (!withBadge) {
        return (
            <span
                className={`inline-flex items-center justify-center shrink-0 ${meta.tintClass} ${className}`}
                title={meta.name}
                data-company={meta.id}
            >
                {svg}
            </span>
        )
    }

    const dotCls =
        statusDot === 'cloud'
            ? 'bg-sky-500'
            : statusDot === 'heavy'
            ? 'bg-amber-500'
            : statusDot === 'local'
            ? 'bg-emerald-500'
            : ''

    return (
        <span
            className={`relative inline-flex items-center justify-center w-6 h-6 rounded-lg bg-black/[0.045] dark:bg-white/[0.075] border border-black/[0.07] dark:border-white/[0.1] shrink-0 ${meta.tintClass} ${className}`}
            title={meta.name}
            data-company={meta.id}
        >
            {svg}
            {dotCls && (
                <span
                    className={`absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full ring-2 ring-white dark:ring-[#181a24] ${dotCls}`}
                />
            )}
        </span>
    )
}
