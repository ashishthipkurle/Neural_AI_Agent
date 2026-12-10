import crypto from 'node:crypto'

/**
 * Prompt Caching Config Table & Canonical Deterministic DesktopPromptBuilder — Phase 1.
 *
 * Rules:
 * 1. Provider prices, minimum cacheable sizes, TTLs, model support, and cache invalidators
 *    live in `PROVIDER_CACHE_SPECS` with an explicit verification date (`VERIFIED_ON`).
 * 2. Prompt assembly & caching configuration live in ONE service/adapter layer here —
 *    UI panels, IPC handlers, and agent loops do not duplicate provider-specific logic.
 * 6. Secrets never enter the cached prefix (`tools`, `system`, `stableContext`), and raw
 *    prompt contents are never logged (hashes only).
 */

export const VERIFIED_ON = '2026-12-03'

export interface DesktopModelPricingSpec {
    modelPattern: RegExp
    inputPer1M: number
    outputPer1M: number
    cacheReadPer1M?: number
    cacheReadMultiplier?: number
    cacheWrite5mMultiplier: number
    cacheWrite1hMultiplier: number
    storagePer1MPerHour: number
    minCacheTokens: number
    supports5mTtl: boolean
    supports1hTtl: boolean
    supportsCaching: boolean
    notes?: string
}

export interface DesktopProviderCacheSpec {
    providerId: string
    verifiedOn: string
    sourceUrl: string
    cachingMode: 'explicit_or_automatic' | 'implicit_prefix' | 'explicit_and_implicit' | 'passthrough' | 'none'
    defaultTtl: string
    supportedTtls: readonly string[]
    maxBreakpoints: number
    lookbackBlocks: number
    blockStepTokens: number
    cacheInvalidators: readonly string[]
    supportsPrewarmZeroTokens: boolean
    supportsUsageCacheTelemetry: boolean
    diagnosticsTooling: string
    models: readonly DesktopModelPricingSpec[]
    defaultModelSpec: DesktopModelPricingSpec
}

// Official documentation tables — verified on 2026-12-03.
export const PROVIDER_CACHE_SPECS: Record<string, DesktopProviderCacheSpec> = {
    anthropic: {
        providerId: 'anthropic',
        verifiedOn: VERIFIED_ON,
        sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-caching',
        cachingMode: 'explicit_or_automatic',
        defaultTtl: '5m',
        supportedTtls: ['5m', '1h'],
        maxBreakpoints: 4,
        lookbackBlocks: 20,
        blockStepTokens: 1,
        cacheInvalidators: [
            'tools',
            'system',
            'model',
            'thinking_enabled',
            'thinking_budget_tokens',
            'output_config.effort',
            'tool_choice',
            'speed_mode',
            'beta_headers',
        ],
        supportsPrewarmZeroTokens: true,
        supportsUsageCacheTelemetry: true,
        diagnosticsTooling:
            'Claude Console Prompt Cache Diagnostics (https://platform.claude.com/usage/cache) + response.usage.cache_creation',
        models: [
            {
                modelPattern: /claude-(?:sonnet|opus|haiku)-5-5|claude-(?:opus|fable|mythos)-5/i,
                inputPer1M: 3.0,
                outputPer1M: 15.0,
                cacheReadMultiplier: 0.05,
                cacheWrite5mMultiplier: 1.25,
                cacheWrite1hMultiplier: 2.0,
                storagePer1MPerHour: 0,
                minCacheTokens: 512,
                supports5mTtl: true,
                supports1hTtl: true,
                supportsCaching: true,
            },
            {
                modelPattern: /claude-sonnet-4(?:[.-]|$)|claude-3-7-sonnet|claude-3-5-sonnet/i,
                inputPer1M: 3.0,
                outputPer1M: 15.0,
                cacheReadPer1M: 0.3,
                cacheReadMultiplier: 0.1,
                cacheWrite5mMultiplier: 1.25,
                cacheWrite1hMultiplier: 2.0,
                storagePer1MPerHour: 0,
                minCacheTokens: 1024,
                supports5mTtl: true,
                supports1hTtl: true,
                supportsCaching: true,
            },
            {
                modelPattern: /claude-opus-4-7/i,
                inputPer1M: 5.0,
                outputPer1M: 25.0,
                cacheReadPer1M: 0.5,
                cacheReadMultiplier: 0.1,
                cacheWrite5mMultiplier: 1.25,
                cacheWrite1hMultiplier: 2.0,
                storagePer1MPerHour: 0,
                minCacheTokens: 2048,
                supports5mTtl: true,
                supports1hTtl: true,
                supportsCaching: true,
            },
            {
                modelPattern: /claude-opus-4/i,
                inputPer1M: 5.0,
                outputPer1M: 25.0,
                cacheReadPer1M: 0.5,
                cacheReadMultiplier: 0.1,
                cacheWrite5mMultiplier: 1.25,
                cacheWrite1hMultiplier: 2.0,
                storagePer1MPerHour: 0,
                minCacheTokens: 1024,
                supports5mTtl: true,
                supports1hTtl: true,
                supportsCaching: true,
            },
            {
                modelPattern: /claude-haiku-4-5/i,
                inputPer1M: 1.0,
                outputPer1M: 5.0,
                cacheReadPer1M: 0.1,
                cacheReadMultiplier: 0.1,
                cacheWrite5mMultiplier: 1.25,
                cacheWrite1hMultiplier: 2.0,
                storagePer1MPerHour: 0,
                minCacheTokens: 4096,
                supports5mTtl: true,
                supports1hTtl: true,
                supportsCaching: true,
            },
        ],
        defaultModelSpec: {
            modelPattern: /.*/,
            inputPer1M: 3.0,
            outputPer1M: 15.0,
            cacheReadMultiplier: 0.1,
            cacheWrite5mMultiplier: 1.25,
            cacheWrite1hMultiplier: 2.0,
            storagePer1MPerHour: 0,
            minCacheTokens: 1024,
            supports5mTtl: true,
            supports1hTtl: true,
            supportsCaching: true,
        },
    },
    gemini: {
        providerId: 'gemini',
        verifiedOn: VERIFIED_ON,
        sourceUrl: 'https://ai.google.dev/gemini-api/docs/pricing',
        cachingMode: 'explicit_and_implicit',
        defaultTtl: 'implicit',
        supportedTtls: ['implicit', 'custom_explicit'],
        maxBreakpoints: 1,
        lookbackBlocks: 1,
        blockStepTokens: 1,
        cacheInvalidators: ['tools', 'system_instruction', 'model', 'cached_content_handle'],
        supportsPrewarmZeroTokens: false,
        supportsUsageCacheTelemetry: true,
        diagnosticsTooling: 'Google AI Studio / Cloud Billing usageMetadata.cachedContentTokenCount',
        models: [
            {
                modelPattern: /gemini-3\.8-flash/i,
                inputPer1M: 0.75,
                outputPer1M: 3.75,
                cacheReadPer1M: 0.075,
                cacheReadMultiplier: 0.1,
                cacheWrite5mMultiplier: 1.0,
                cacheWrite1hMultiplier: 1.0,
                storagePer1MPerHour: 0.5,
                minCacheTokens: 4096,
                supports5mTtl: true,
                supports1hTtl: true,
                supportsCaching: true,
                notes: 'Storage intro rate $0.50/1M/hr valid through 2026-12-31.',
            },
            {
                modelPattern: /gemini-3\.1-pro|gemini-3-pro/i,
                inputPer1M: 2.0,
                outputPer1M: 12.0,
                cacheReadPer1M: 0.2,
                cacheReadMultiplier: 0.1,
                cacheWrite5mMultiplier: 1.0,
                cacheWrite1hMultiplier: 1.0,
                storagePer1MPerHour: 0.5,
                minCacheTokens: 4096,
                supports5mTtl: true,
                supports1hTtl: true,
                supportsCaching: true,
            },
            {
                modelPattern: /gemini-4/i,
                inputPer1M: 1.25,
                outputPer1M: 10.0,
                cacheReadMultiplier: 0.05,
                cacheWrite5mMultiplier: 1.0,
                cacheWrite1hMultiplier: 1.0,
                storagePer1MPerHour: 0.0,
                minCacheTokens: 4096,
                supports5mTtl: true,
                supports1hTtl: false,
                supportsCaching: true,
            },
        ],
        defaultModelSpec: {
            modelPattern: /.*/,
            inputPer1M: 0.75,
            outputPer1M: 3.75,
            cacheReadMultiplier: 0.1,
            cacheWrite5mMultiplier: 1.0,
            cacheWrite1hMultiplier: 1.0,
            storagePer1MPerHour: 0.5,
            minCacheTokens: 4096,
            supports5mTtl: true,
            supports1hTtl: true,
            supportsCaching: true,
        },
    },
    openai: {
        providerId: 'openai',
        verifiedOn: VERIFIED_ON,
        sourceUrl: 'https://platform.openai.com/docs/guides/prompt-caching',
        cachingMode: 'implicit_prefix',
        defaultTtl: '5-10m_inactivity',
        supportedTtls: ['5-10m_inactivity', '24h'],
        maxBreakpoints: 0,
        lookbackBlocks: 1,
        blockStepTokens: 128,
        cacheInvalidators: ['tools', 'developer_system', 'messages_prefix', 'model', 'prompt_cache_key'],
        supportsPrewarmZeroTokens: false,
        supportsUsageCacheTelemetry: true,
        diagnosticsTooling: 'OpenAI Usage Dashboard (https://platform.openai.com/usage) + usage.prompt_tokens_details.cached_tokens',
        models: [
            {
                modelPattern: /gpt-4\.1-mini/i,
                inputPer1M: 0.4,
                outputPer1M: 1.6,
                cacheReadPer1M: 0.1,
                cacheReadMultiplier: 0.25,
                cacheWrite5mMultiplier: 1.0,
                cacheWrite1hMultiplier: 1.0,
                storagePer1MPerHour: 0,
                minCacheTokens: 1024,
                supports5mTtl: true,
                supports1hTtl: false,
                supportsCaching: true,
            },
            {
                modelPattern: /gpt-4\.1/i,
                inputPer1M: 2.0,
                outputPer1M: 8.0,
                cacheReadPer1M: 0.5,
                cacheReadMultiplier: 0.25,
                cacheWrite5mMultiplier: 1.0,
                cacheWrite1hMultiplier: 1.0,
                storagePer1MPerHour: 0,
                minCacheTokens: 1024,
                supports5mTtl: true,
                supports1hTtl: false,
                supportsCaching: true,
            },
            {
                modelPattern: /gpt-4o-mini/i,
                inputPer1M: 0.15,
                outputPer1M: 0.6,
                cacheReadPer1M: 0.075,
                cacheReadMultiplier: 0.5,
                cacheWrite5mMultiplier: 1.0,
                cacheWrite1hMultiplier: 1.0,
                storagePer1MPerHour: 0,
                minCacheTokens: 1024,
                supports5mTtl: true,
                supports1hTtl: false,
                supportsCaching: true,
            },
        ],
        defaultModelSpec: {
            modelPattern: /.*/,
            inputPer1M: 2.0,
            outputPer1M: 8.0,
            cacheReadMultiplier: 0.5,
            cacheWrite5mMultiplier: 1.0,
            cacheWrite1hMultiplier: 1.0,
            storagePer1MPerHour: 0,
            minCacheTokens: 1024,
            supports5mTtl: true,
            supports1hTtl: false,
            supportsCaching: true,
        },
    },
    groq: {
        providerId: 'groq',
        verifiedOn: VERIFIED_ON,
        sourceUrl: 'https://console.groq.com/docs/prompt-caching',
        cachingMode: 'implicit_prefix',
        defaultTtl: '2h',
        supportedTtls: ['2h'],
        maxBreakpoints: 0,
        lookbackBlocks: 1,
        blockStepTokens: 1,
        cacheInvalidators: ['tools', 'system', 'messages_prefix', 'model'],
        supportsPrewarmZeroTokens: false,
        supportsUsageCacheTelemetry: true,
        diagnosticsTooling: 'Groq Console Usage + usage.prompt_tokens_details.cached_tokens',
        models: [
            {
                modelPattern: /openai\/gpt-oss-120b|gpt-oss-120b/i,
                inputPer1M: 0.15,
                outputPer1M: 0.6,
                cacheReadPer1M: 0.075,
                cacheReadMultiplier: 0.5,
                cacheWrite5mMultiplier: 1.0,
                cacheWrite1hMultiplier: 1.0,
                storagePer1MPerHour: 0,
                minCacheTokens: 1024,
                supports5mTtl: true,
                supports1hTtl: false,
                supportsCaching: true,
            },
            {
                modelPattern: /openai\/gpt-oss-20b|gpt-oss-20b|gpt-oss-safeguard-20b/i,
                inputPer1M: 0.075,
                outputPer1M: 0.3,
                cacheReadPer1M: 0.0375,
                cacheReadMultiplier: 0.5,
                cacheWrite5mMultiplier: 1.0,
                cacheWrite1hMultiplier: 1.0,
                storagePer1MPerHour: 0,
                minCacheTokens: 1024,
                supports5mTtl: true,
                supports1hTtl: false,
                supportsCaching: true,
            },
        ],
        defaultModelSpec: {
            modelPattern: /.*/,
            inputPer1M: 0.15,
            outputPer1M: 0.6,
            cacheWrite5mMultiplier: 1.0,
            cacheWrite1hMultiplier: 1.0,
            storagePer1MPerHour: 0,
            minCacheTokens: 0,
            supports5mTtl: false,
            supports1hTtl: false,
            supportsCaching: false,
        },
    },
    deepseek: {
        providerId: 'deepseek',
        verifiedOn: VERIFIED_ON,
        sourceUrl: 'https://api-docs.deepseek.com/guides/kv_cache',
        cachingMode: 'implicit_prefix',
        defaultTtl: 'disk_managed',
        supportedTtls: ['disk_managed'],
        maxBreakpoints: 0,
        lookbackBlocks: 1,
        blockStepTokens: 64,
        cacheInvalidators: ['tools', 'system', 'messages_prefix', 'model'],
        supportsPrewarmZeroTokens: false,
        supportsUsageCacheTelemetry: true,
        diagnosticsTooling: 'DeepSeek API Usage usage.{prompt_cache_hit_tokens,prompt_cache_miss_tokens}',
        models: [
            {
                modelPattern: /deepseek-reasoner|deepseek-r1/i,
                inputPer1M: 0.55,
                outputPer1M: 2.19,
                cacheReadPer1M: 0.14,
                cacheReadMultiplier: 0.25,
                cacheWrite5mMultiplier: 1.0,
                cacheWrite1hMultiplier: 1.0,
                storagePer1MPerHour: 0,
                minCacheTokens: 64,
                supports5mTtl: true,
                supports1hTtl: false,
                supportsCaching: true,
            },
        ],
        defaultModelSpec: {
            modelPattern: /.*/,
            inputPer1M: 0.27,
            outputPer1M: 1.1,
            cacheReadPer1M: 0.07,
            cacheReadMultiplier: 0.25,
            cacheWrite5mMultiplier: 1.0,
            cacheWrite1hMultiplier: 1.0,
            storagePer1MPerHour: 0,
            minCacheTokens: 64,
            supports5mTtl: true,
            supports1hTtl: false,
            supportsCaching: true,
        },
    },
    openrouter: {
        providerId: 'openrouter',
        verifiedOn: VERIFIED_ON,
        sourceUrl: 'https://openrouter.ai/docs/features/prompt-caching',
        cachingMode: 'passthrough',
        defaultTtl: '5m',
        supportedTtls: ['5m', '1h'],
        maxBreakpoints: 4,
        lookbackBlocks: 20,
        blockStepTokens: 1,
        cacheInvalidators: ['tools', 'system', 'messages_prefix', 'model', 'provider_route'],
        supportsPrewarmZeroTokens: false,
        supportsUsageCacheTelemetry: true,
        diagnosticsTooling: 'OpenRouter Activity Logs (https://openrouter.ai/activity) + usage.{cached_tokens,cache_discount}',
        models: [],
        defaultModelSpec: {
            modelPattern: /.*/,
            inputPer1M: 3.0,
            outputPer1M: 15.0,
            cacheReadMultiplier: 0.1,
            cacheWrite5mMultiplier: 1.25,
            cacheWrite1hMultiplier: 2.0,
            storagePer1MPerHour: 0,
            minCacheTokens: 1024,
            supports5mTtl: true,
            supports1hTtl: true,
            supportsCaching: true,
        },
    },
    ollama: {
        providerId: 'ollama',
        verifiedOn: VERIFIED_ON,
        sourceUrl: 'https://docs.ollama.com/api',
        cachingMode: 'implicit_prefix',
        defaultTtl: '5m',
        supportedTtls: ['5m', '60m', '-1'],
        maxBreakpoints: 0,
        lookbackBlocks: 1,
        blockStepTokens: 1,
        cacheInvalidators: ['tools', 'system', 'messages_prefix', 'model', 'num_ctx', 'keep_alive_evict'],
        supportsPrewarmZeroTokens: false,
        supportsUsageCacheTelemetry: false,
        diagnosticsTooling: 'Ollama /api/chat {prompt_eval_count,prompt_eval_duration,load_duration} + ollama ps',
        models: [],
        defaultModelSpec: {
            modelPattern: /.*/,
            inputPer1M: 0,
            outputPer1M: 0,
            cacheReadPer1M: 0,
            cacheReadMultiplier: 1.0,
            cacheWrite5mMultiplier: 1.0,
            cacheWrite1hMultiplier: 1.0,
            storagePer1MPerHour: 0,
            minCacheTokens: 0,
            supports5mTtl: true,
            supports1hTtl: true,
            supportsCaching: true,
        },
    },
}

export function normalizeProviderKey(providerId?: string | null): string {
    const low = (providerId || '').trim().toLowerCase()
    if (low === 'google' || low === 'google_genai') return 'gemini'
    if (low === 'claude' || low === 'anthropic_api') return 'anthropic'
    return low || 'ollama'
}

export function getProviderCacheSpec(providerId?: string | null): DesktopProviderCacheSpec {
    return PROVIDER_CACHE_SPECS[normalizeProviderKey(providerId)] || PROVIDER_CACHE_SPECS.ollama
}

export function lookupModelCacheSpec(providerId?: string | null, modelName?: string | null): DesktopModelPricingSpec {
    const spec = getProviderCacheSpec(providerId)
    const low = (modelName || '').trim().toLowerCase()
    if (low) {
        for (const row of spec.models) {
            if (row.modelPattern.test(low)) return row
        }
    }
    return spec.defaultModelSpec
}

// ─── Rule 6 Security Helpers ─────────────────────────────────────────────────

const SECRET_PATTERNS: readonly RegExp[] = [
    /\bsk-[A-Za-z0-9_-]{16,}\b/,
    /\bAIza[A-Za-z0-9_-]{20,}\b/,
    /\bgsk_[A-Za-z0-9]{20,}\b/,
    /\bhf_[A-Za-z0-9]{16,}\b/,
    /\bAQ\.[A-Za-z0-9._-]{20,}\b/,
    /\bBearer\s+[A-Za-z0-9._-]{20,}\b/i,
    /-----BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE\s+KEY-----/,
]

export function hasSecretMaterial(text?: string | null): boolean {
    if (!text) return false
    return SECRET_PATTERNS.some((pat) => pat.test(text))
}

export function redactSecrets(text?: string | null): string {
    let out = text || ''
    for (const pat of SECRET_PATTERNS) {
        out = out.replace(new RegExp(pat.source, pat.flags.includes('g') ? pat.flags : `${pat.flags}g`), '[REDACTED_SECRET]')
    }
    return out
}

// ─── Deterministic Object / Tool Serialization ───────────────────────────────

const VOLATILE_METADATA_KEYS = new Set([
    'call_id',
    'tool_call_id',
    'uuid',
    'timestamp',
    'created_at',
    'updated_at',
    'ephemeral_id',
    'request_id',
    'nonce',
])

const VOLATILE_PREFIX_LINT_PATTERNS: readonly [string, RegExp][] = [
    ['iso_date_or_slash_date', /\b20\d{2}[-/]\d{2}[-/]\d{2}\b/],
    ['wall_clock_time', /\b(?:0?\d|1\d|2[0-3]):[0-5]\d(?:\s?(?:AM|PM))?\b/i],
    ['uuid', /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i],
    ['unix_epoch_ts', /\b1[7-9]\d{8}(?:\d{3})?\b/],
    ['volatile_random_or_nonce', /\b(?:nonce|request_id|trace_id|rand_seed)\s*[:=]\s*[A-Za-z0-9_-]{6,}/i],
]

export function detectVolatileInPrefix(text?: string | null): string[] {
    const sample = text || ''
    const hits: string[] = []
    for (const [label, pat] of VOLATILE_PREFIX_LINT_PATTERNS) {
        if (pat.test(sample)) hits.push(label)
    }
    return hits
}

export function sortObjectKeysDeep<T>(value: T, options?: { stripVolatileMeta?: boolean; insideProperties?: boolean }): T {
    if (value === null || value === undefined || typeof value !== 'object') {
        return value
    }
    if (Array.isArray(value)) {
        return value.map((item) => sortObjectKeysDeep(item, options)) as unknown as T
    }
    const stripVolatileMeta = Boolean(options?.stripVolatileMeta)
    const insideProperties = Boolean(options?.insideProperties)
    const obj = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(obj).sort()) {
        if (stripVolatileMeta) {
            if (VOLATILE_METADATA_KEYS.has(key)) continue
            if (key === 'id' && !insideProperties) continue
        }
        const raw = obj[key]
        if (raw === undefined) continue
        const nextInsideProps = insideProperties || key === 'properties'
        out[key] = sortObjectKeysDeep(raw, { stripVolatileMeta, insideProperties: nextInsideProps })
    }
    return out as T
}

export function canonicalJsonStringify(value: unknown): string {
    return JSON.stringify(sortObjectKeysDeep(value))
}

export function serializeToolsDeterministically(tools?: readonly any[]): string {
    if (!tools || tools.length === 0) return '[]'
    const normalized = tools.map((t) => {
        const fn = t && typeof t === 'object' && t.function && typeof t.function === 'object' ? t.function : null
        const name = String(fn?.name || t?.name || '').trim()
        const description = String(fn?.description || t?.description || '').replace(/\s+/g, ' ').trim()
        const params = sortObjectKeysDeep(fn?.parameters || t?.parameters || t?.input_schema || { type: 'object', properties: {} }, {
            stripVolatileMeta: true,
            insideProperties: false,
        })
        if (params && typeof params === 'object' && Array.isArray((params as any).required)) {
            ;(params as any).required = [...(params as any).required].map(String).sort()
        }
        return { name, description, parameters: params }
    })
    normalized.sort((a, b) => a.name.localeCompare(b.name) || canonicalJsonStringify(a).localeCompare(canonicalJsonStringify(b)))
    return JSON.stringify(normalized)
}

export function sha256Hex(text?: string | null): string {
    return crypto.createHash('sha256').update(text || '', 'utf8').digest('hex')
}

// ─── Volatile Turn Context & PromptBuilder ───────────────────────────────────

export interface VolatileTurnContext {
    currentTime?: string
    cwd?: string
    gitStatus?: string
    activeFile?: string
    diagnostics?: string
    contextFilesBlock?: string
    unsavedBuffersBlock?: string
    activeFileBufferBlock?: string
    globRulesBlock?: string
    knowledgeBlock?: string
    carryoverContext?: string
    recentHistoryBlock?: string
    extra?: Record<string, string>
}

export function renderVolatileTurnBlock(volatile?: VolatileTurnContext | null): string {
    if (!volatile) return ''
    const sections: string[] = []
    if (volatile.currentTime) sections.push(`current_time: ${volatile.currentTime}`)
    if (volatile.cwd) sections.push(`cwd: ${volatile.cwd}`)
    if (volatile.gitStatus) sections.push(`git_status:\n${volatile.gitStatus.trim()}`)
    if (volatile.activeFile) sections.push(`active_file: ${volatile.activeFile}`)
    if (volatile.globRulesBlock?.trim()) sections.push(volatile.globRulesBlock.trim())
    if (volatile.knowledgeBlock?.trim()) sections.push(volatile.knowledgeBlock.trim())
    if (volatile.diagnostics?.trim()) sections.push(`Active editor / LSP Problems:\n${volatile.diagnostics.trim()}`)
    if (volatile.contextFilesBlock?.trim()) sections.push(volatile.contextFilesBlock.trim())
    if (volatile.unsavedBuffersBlock?.trim()) sections.push(volatile.unsavedBuffersBlock.trim())
    if (volatile.activeFileBufferBlock?.trim()) sections.push(volatile.activeFileBufferBlock.trim())
    if (volatile.carryoverContext?.trim()) sections.push(`Continuation context:\n${volatile.carryoverContext.trim()}`)
    if (volatile.recentHistoryBlock?.trim()) sections.push(volatile.recentHistoryBlock.trim())
    if (volatile.extra) {
        for (const k of Object.keys(volatile.extra).sort()) {
            const v = volatile.extra[k]
            if (v && v.trim()) sections.push(`${k}:\n${v.trim()}`)
        }
    }
    if (sections.length === 0) return ''
    return `<turn_context>\n${sections.join('\n\n')}\n</turn_context>`
}

export interface DesktopPromptBundle {
    systemPrompt: string
    userText: string
    toolsJson: string
    history: Array<{ role: string; content: string }>
    hashes: {
        toolsHash: string
        systemHash: string
        stableContextHash: string
        historyPrefixHash: string
        historyItemHashes: string[]
        prefixHash: string
        turnHash: string
    }
}

export class FrozenSessionSpec {
    readonly providerId: string
    readonly model: string
    readonly systemHash: string
    readonly toolsHash: string
    readonly reasoningEffort?: string
    readonly thinkingEnabled?: boolean
    readonly thinkingBudgetTokens?: number

    constructor(params: {
        providerId: string
        model: string
        systemPrompt: string
        toolsJson?: string
        reasoningEffort?: string
        thinkingEnabled?: boolean
        thinkingBudgetTokens?: number
    }) {
        this.providerId = params.providerId
        this.model = params.model
        this.systemHash = sha256Hex(params.systemPrompt)
        this.toolsHash = sha256Hex(params.toolsJson || '[]')
        this.reasoningEffort = params.reasoningEffort
        this.thinkingEnabled = params.thinkingEnabled
        this.thinkingBudgetTokens = params.thinkingBudgetTokens
    }

    checkTransition(next: {
        model?: string
        systemPrompt?: string
        toolsJson?: string
        reasoningEffort?: string
        thinkingEnabled?: boolean
        thinkingBudgetTokens?: number
    }): string[] {
        const spec = getProviderCacheSpec(this.providerId)
        const invalidators: string[] = []
        if (next.model !== undefined && next.model !== this.model) invalidators.push('model')
        if (next.systemPrompt !== undefined && sha256Hex(next.systemPrompt) !== this.systemHash) invalidators.push('system')
        if (next.toolsJson !== undefined && sha256Hex(next.toolsJson) !== this.toolsHash) invalidators.push('tools')
        if (spec.cacheInvalidators.includes('output_config.effort') && next.reasoningEffort !== this.reasoningEffort) {
            invalidators.push('output_config.effort')
        }
        if (spec.cacheInvalidators.includes('thinking_enabled') && next.thinkingEnabled !== this.thinkingEnabled) {
            invalidators.push('thinking_enabled')
        }
        if (spec.cacheInvalidators.includes('thinking_budget_tokens') && next.thinkingBudgetTokens !== this.thinkingBudgetTokens) {
            invalidators.push('thinking_budget_tokens')
        }
        return invalidators
    }
}

export class AppendOnlyHistory {
    private readonly items: Array<{ role: string; content: string }> = []

    constructor(initial?: ReadonlyArray<{ role: string; content: string }>) {
        if (initial) {
            for (const entry of initial) {
                this.append(entry.role, entry.content)
            }
        }
    }

    append(role: string, content: string): Readonly<{ role: string; content: string }> {
        const item = Object.freeze({ role: String(role || 'user'), content: String(content || '') })
        this.items.push(item)
        return item
    }

    snapshot(): Array<{ role: string; content: string }> {
        return this.items.map((m) => ({ ...m }))
    }

    get length(): number {
        return this.items.length
    }
}

export class DesktopPromptBuilder {
    static build(params: {
        baseSystem: string
        stableContext?: string | null
        tools?: readonly any[]
        history?: ReadonlyArray<{ role: string; content: string }>
        userInstruction: string
        volatileContext?: VolatileTurnContext | null
        midSessionUpdates?: readonly string[]
        allowSecretScan?: boolean
    }): DesktopPromptBundle {
        const toolsJson = serializeToolsDeterministically(params.tools)
        const base = (params.baseSystem || '').trim()
        const stable = (params.stableContext || '').trim()
        const systemPrompt = [base, stable].filter(Boolean).join('\n\n')

        if (params.allowSecretScan !== false) {
            if (hasSecretMaterial(systemPrompt) || hasSecretMaterial(toolsJson)) {
                throw new Error('Rule 6 violation: secret material detected inside cached prefix segments.')
            }
        }

        const safeVolatileBlock = redactSecrets(renderVolatileTurnBlock(params.volatileContext))
        const turnParts: string[] = []
        if (params.userInstruction?.trim()) {
            turnParts.push(params.userInstruction.trim())
        }
        if (safeVolatileBlock) {
            turnParts.push(safeVolatileBlock)
        }
        const userText = turnParts.join('\n\n')

        const appendOnly = new AppendOnlyHistory(params.history)
        if (params.midSessionUpdates) {
            for (const update of params.midSessionUpdates) {
                if (update?.trim()) {
                    appendOnly.append('user', `[MID-SESSION INSTRUCTION UPDATE]\n${update.trim()}`)
                }
            }
        }

        const toolsHash = sha256Hex(toolsJson)
        const baseSystemHash = sha256Hex(base)
        const stableContextHash = sha256Hex(stable)
        const systemHash = sha256Hex(systemPrompt)
        const snapHist = appendOnly.snapshot()
        const historyItemHashes = snapHist.map((m) => sha256Hex(`${m.role}:${m.content}`))
        const historyPrefixHash = sha256Hex(JSON.stringify(snapHist))
        const prefixHash = sha256Hex(`${toolsHash}:${systemHash}`)
        const turnHash = sha256Hex(userText)

        return {
            systemPrompt,
            userText,
            toolsJson,
            history: snapHist,
            hashes: {
                toolsHash,
                systemHash: baseSystemHash,
                stableContextHash,
                historyPrefixHash,
                historyItemHashes,
                prefixHash,
                turnHash,
            },
        }
    }
}

// ─── Phase 2: Provider CacheStrategy & Feature Flags (Adapter Layer Only) ───

export interface DesktopPromptCachingPolicy {
    enabled: boolean
    ttlPolicy: '5m' | '1h' | 'auto'
    disabledProviders: string[]
    anthropicAutomaticCaching: boolean
    anthropicPinPrefixBreakpoint: boolean
    ollamaKeepAlive: string
    openaiPromptCacheMode: 'auto' | 'implicit' | 'explicit'
    minTokensFloorOverride?: number
    lowHitRateThreshold?: number
}

export function loadDesktopPromptCachingPolicy(
    overrides?: Partial<DesktopPromptCachingPolicy> | Record<string, any> | null,
    env: Record<string, string | undefined> = process.env
): DesktopPromptCachingPolicy {
    const raw = overrides && typeof overrides === 'object' ? (overrides as Record<string, any>) : {}
    const parseBool = (val: unknown, fallback: boolean): boolean => {
        if (typeof val === 'boolean') return val
        if (typeof val === 'string') {
            const low = val.trim().toLowerCase()
            if (low === '1' || low === 'true' || low === 'yes' || low === 'on') return true
            if (low === '0' || low === 'false' || low === 'no' || low === 'off') return false
        }
        return fallback
    }
    const envEnabled = env.SHILPI_PROMPT_CACHING_ENABLED
    const enabled = envEnabled !== undefined ? parseBool(envEnabled, true) : parseBool(raw.enabled, true)

    const rawTtl = String(env.SHILPI_PROMPT_CACHING_TTL || raw.ttlPolicy || raw.ttl_policy || '5m')
        .trim()
        .toLowerCase()
    const ttlPolicy: '5m' | '1h' | 'auto' = rawTtl === '1h' || rawTtl === 'auto' ? rawTtl : '5m'

    const fromCfg = Array.isArray(raw.disabledProviders)
        ? raw.disabledProviders
        : Array.isArray(raw.disabled_providers)
          ? raw.disabled_providers
          : []
    const fromEnv = (env.SHILPI_PROMPT_CACHING_DISABLED_PROVIDERS || '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    const disabledSet = new Set<string>([
        ...fromCfg.map((x: unknown) => String(x || '').trim().toLowerCase()).filter(Boolean),
        ...fromEnv,
    ])

    return {
        enabled,
        ttlPolicy,
        disabledProviders: Array.from(disabledSet),
        anthropicAutomaticCaching: parseBool(
            raw.anthropicAutomaticCaching ?? raw.anthropic_automatic_caching,
            true
        ),
        anthropicPinPrefixBreakpoint: parseBool(
            raw.anthropicPinPrefixBreakpoint ?? raw.anthropic_pin_prefix_breakpoint,
            true
        ),
        ollamaKeepAlive: String(
            env.SHILPI_OLLAMA_KEEP_ALIVE || raw.ollamaKeepAlive || raw.ollama_keep_alive || (ttlPolicy === '1h' ? '60m' : '5m')
        ),
        openaiPromptCacheMode: 'auto',
        minTokensFloorOverride:
            typeof raw.minTokensFloorOverride === 'number'
                ? raw.minTokensFloorOverride
                : typeof raw.min_tokens_floor_override === 'number'
                  ? raw.min_tokens_floor_override
                  : undefined,
        lowHitRateThreshold:
            typeof raw.lowHitRateThreshold === 'number'
                ? Math.max(0, Math.min(1, raw.lowHitRateThreshold))
                : typeof raw.low_hit_rate_threshold === 'number'
                  ? Math.max(0, Math.min(1, raw.low_hit_rate_threshold))
                  : 0.5,
    }
}

export function isCachingEnabledForProvider(policy: DesktopPromptCachingPolicy, providerId: string): boolean {
    if (!policy.enabled) return false
    const norm = normalizeProviderKey(providerId)
    const raw = (providerId || '').trim().toLowerCase()
    return !policy.disabledProviders.some((p) => p === norm || p === raw || normalizeProviderKey(p) === norm)
}

export function resolveEffectiveTtl(
    spec: DesktopProviderCacheSpec,
    policy: DesktopPromptCachingPolicy,
    options?: { longIdleExpected?: boolean; sharedMultiSession?: boolean }
): string {
    let candidate = policy.ttlPolicy === 'auto'
        ? options?.longIdleExpected || options?.sharedMultiSession
            ? '1h'
            : '5m'
        : policy.ttlPolicy
    if (spec.supportedTtls.includes(candidate)) return candidate
    if (spec.supportedTtls.includes(spec.defaultTtl)) return spec.defaultTtl
    return spec.supportedTtls[0] || '5m'
}

export function calculateTtlBreakEven(providerId: string, modelName = ''): {
    write5mMultiplier: number
    write1hMultiplier: number
    readMultiplier: number
    readsToBreakEven5mVsUncached: number
    readsToBreakEven1hVsUncached: number
    idleWindows1hBeats5m: number
} {
    const mspec = lookupModelCacheSpec(providerId, modelName)
    const readMult =
        mspec.cacheReadPer1M !== undefined && mspec.inputPer1M > 0
            ? mspec.cacheReadPer1M / mspec.inputPer1M
            : mspec.cacheReadMultiplier ?? 1.0
    const savingsPerHit = Math.max(0, 1 - readMult)
    const w5 = mspec.cacheWrite5mMultiplier
    const w1h = mspec.cacheWrite1hMultiplier
    const reads5 = savingsPerHit > 0 ? (w5 - 1) / savingsPerHit : Number.POSITIVE_INFINITY
    const reads1h = savingsPerHit > 0 ? (w1h - 1) / savingsPerHit : Number.POSITIVE_INFINITY
    const windows = (w1h - readMult) / Math.max(1e-9, w5 - readMult)
    return {
        write5mMultiplier: w5,
        write1hMultiplier: w1h,
        readMultiplier: Number(readMult.toFixed(4)),
        readsToBreakEven5mVsUncached: Number(reads5.toFixed(3)),
        readsToBreakEven1hVsUncached: Number(reads1h.toFixed(3)),
        idleWindows1hBeats5m: Number(windows.toFixed(3)),
    }
}

export interface DesktopCachedRequestPlan {
    applied: boolean
    providerId: string
    modelName: string
    strategyName: string
    effectiveTtl: string
    breakpointsPlaced: number
    estimatedPrefixTokens: number
    belowMinCacheTokens: boolean
    topLevelCacheControl?: { type: 'ephemeral'; ttl?: '1h' }
    openAiCacheKey?: string
    ollamaKeepAlive?: string
    opencodeProviderOptionsPatch: Record<string, unknown>
    diagnostics: string[]
}

export interface DesktopAnthropicBlock {
    role: 'system' | 'user' | 'assistant' | 'tool'
    text: string
    cache_control?: { type: 'ephemeral'; ttl?: '1h' }
}

export function sanitizeDesktopAnthropicBreakpoints(params: {
    blocks: DesktopAnthropicBlock[]
    topLevelCacheControl?: { type: 'ephemeral'; ttl?: '1h' }
    maxBreakpoints?: number
}): {
    blocks: DesktopAnthropicBlock[]
    topLevelCacheControl?: { type: 'ephemeral'; ttl?: '1h' }
    totalBreakpoints: number
    notes: string[]
} {
    const maxBps = params.maxBreakpoints ?? 4
    const notes: string[] = []
    const blocks: DesktopAnthropicBlock[] = params.blocks.map((b) => ({
        ...b,
        ...(b.cache_control ? { cache_control: { ...b.cache_control } } : {}),
    }))
    let topCc = params.topLevelCacheControl ? { ...params.topLevelCacheControl } : undefined

    // 1. Strip empty block breakpoints
    for (const blk of blocks) {
        if (blk.cache_control && !blk.text.trim()) {
            delete blk.cache_control
            notes.push('stripped_empty_block_breakpoint')
        }
    }

    // 2. Collect breakpoints in wire order (system blocks first, then conversation)
    const wireOrder = [
        ...blocks.map((b, i) => ({ b, i })).filter((x) => x.b.role === 'system' && x.b.cache_control),
        ...blocks.map((b, i) => ({ b, i })).filter((x) => x.b.role !== 'system' && x.b.cache_control),
    ]
    const autoSlots = topCc ? 1 : 0
    const maxExplicit = Math.max(0, maxBps - autoSlots)
    if (wireOrder.length > maxExplicit) {
        notes.push(`pruned_breakpoints:${wireOrder.length}->${maxExplicit}`)
        const keep = new Set<number>()
        if (maxExplicit >= 1) keep.add(0)
        if (maxExplicit >= 2) keep.add(wireOrder.length - 1)
        for (let k = wireOrder.length - 2; k > 0 && keep.size < maxExplicit; k--) {
            keep.add(k)
        }
        wireOrder.forEach((item, idx) => {
            if (!keep.has(idx)) {
                delete blocks[item.i].cache_control
            }
        })
    }

    // 3. Enforce monotonic TTL ordering: 1h before 5m (rank 3600 >= 300)
    const active = [
        ...blocks.filter((b) => b.role === 'system' && b.cache_control),
        ...blocks.filter((b) => b.role !== 'system' && b.cache_control),
    ]
    let minRank: number | null = null
    let repaired = false
    for (const blk of active) {
        const rank = blk.cache_control?.ttl === '1h' ? 3600 : 300
        if (minRank !== null && rank > minRank) {
            blk.cache_control = { type: 'ephemeral' }
            repaired = true
        } else {
            minRank = minRank === null ? rank : Math.min(minRank, rank)
        }
    }
    if (topCc && minRank !== null) {
        const autoRank = topCc.ttl === '1h' ? 3600 : 300
        if (autoRank > minRank) {
            topCc = { type: 'ephemeral' }
            repaired = true
        }
    }
    if (repaired) notes.push('normalized_mixed_ttl_monotonic_order')

    return {
        blocks,
        topLevelCacheControl: topCc,
        totalBreakpoints: active.length + (topCc ? 1 : 0),
        notes,
    }
}

export interface DesktopCacheStrategy {
    readonly strategyName: string
    plan(params: {
        providerId: string
        modelName: string
        prefixChars?: number
        sessionId?: string
        longIdleExpected?: boolean
        sharedPrefix?: boolean
        historyBlockCount?: number
        policy: DesktopPromptCachingPolicy
    }): DesktopCachedRequestPlan
}

export function getDesktopCacheStrategy(
    providerId: string,
    modelName = '',
    policy: DesktopPromptCachingPolicy = loadDesktopPromptCachingPolicy()
): DesktopCacheStrategy {
    if (!isCachingEnabledForProvider(policy, providerId)) {
        return {
            strategyName: 'disabled',
            plan(p) {
                return {
                    applied: false,
                    providerId: p.providerId,
                    modelName: p.modelName,
                    strategyName: 'disabled',
                    effectiveTtl: 'none',
                    breakpointsPlaced: 0,
                    estimatedPrefixTokens: Math.ceil((p.prefixChars || 0) / 4),
                    belowMinCacheTokens: false,
                    opencodeProviderOptionsPatch: { setCacheKey: false },
                    diagnostics: ['caching_disabled_by_policy'],
                }
            },
        }
    }

    const norm = normalizeProviderKey(providerId)
    const spec = getProviderCacheSpec(norm)
    const mspec = lookupModelCacheSpec(norm, modelName)

    return {
        strategyName: norm,
        plan(p) {
            const estTokens = Math.max(0, Math.ceil((p.prefixChars || 0) / 4))
            const minFloor = p.policy.minTokensFloorOverride ?? mspec.minCacheTokens
            const belowFloor = Boolean(mspec.supportsCaching && minFloor > 0 && estTokens > 0 && estTokens < minFloor)
            const diagnostics: string[] = []
            if (belowFloor) {
                diagnostics.push(`below_min_cache_tokens:${estTokens}<${minFloor}`)
            }
            const ttl = resolveEffectiveTtl(spec, p.policy, {
                longIdleExpected: p.longIdleExpected,
                sharedMultiSession: p.sharedPrefix,
            })

            if (norm === 'anthropic' || (norm === 'openrouter' && /claude|anthropic/i.test(modelName))) {
                const topCc: { type: 'ephemeral'; ttl?: '1h' } | undefined =
                    norm === 'anthropic' && p.policy.anthropicAutomaticCaching
                        ? ttl === '1h'
                            ? { type: 'ephemeral', ttl: '1h' }
                            : { type: 'ephemeral' }
                        : undefined
                const pinCount = p.policy.anthropicPinPrefixBreakpoint ? 1 : 0
                const lookback = spec.lookbackBlocks || 20
                const histBlocks = Math.max(0, p.historyBlockCount || 0)
                const bridgeCount = histBlocks > lookback ? Math.min(2, Math.floor(histBlocks / Math.max(4, lookback - 2))) : 0
                const totalBps = Math.min(spec.maxBreakpoints || 4, pinCount + bridgeCount + (topCc ? 1 : 0))
                diagnostics.push(`anthropic_ttl=${ttl}`)
                return {
                    applied: true,
                    providerId: p.providerId,
                    modelName: p.modelName,
                    strategyName: norm,
                    effectiveTtl: ttl,
                    breakpointsPlaced: totalBps,
                    estimatedPrefixTokens: estTokens,
                    belowMinCacheTokens: belowFloor,
                    ...(topCc ? { topLevelCacheControl: topCc } : {}),
                    opencodeProviderOptionsPatch: { setCacheKey: true },
                    diagnostics,
                }
            }

            if (norm === 'openai') {
                const key = `shilpi:${sha256Hex(p.sessionId || p.modelName || 'default').slice(0, 24)}`
                diagnostics.push('openai_set_cache_key')
                return {
                    applied: true,
                    providerId: p.providerId,
                    modelName: p.modelName,
                    strategyName: norm,
                    effectiveTtl: ttl,
                    breakpointsPlaced: 0,
                    estimatedPrefixTokens: estTokens,
                    belowMinCacheTokens: belowFloor,
                    openAiCacheKey: key,
                    opencodeProviderOptionsPatch: { setCacheKey: true },
                    diagnostics,
                }
            }

            if (norm === 'ollama') {
                const ka = p.policy.ollamaKeepAlive || '5m'
                diagnostics.push(`ollama_keep_alive=${ka}`)
                return {
                    applied: true,
                    providerId: p.providerId,
                    modelName: p.modelName,
                    strategyName: norm,
                    effectiveTtl: ka,
                    breakpointsPlaced: 0,
                    estimatedPrefixTokens: estTokens,
                    belowMinCacheTokens: false,
                    ollamaKeepAlive: ka,
                    opencodeProviderOptionsPatch: {},
                    diagnostics,
                }
            }

            diagnostics.push(`implicit_prefix:${norm}`)
            return {
                applied: true,
                providerId: p.providerId,
                modelName: p.modelName,
                strategyName: norm,
                effectiveTtl: ttl,
                breakpointsPlaced: 0,
                estimatedPrefixTokens: estTokens,
                belowMinCacheTokens: belowFloor,
                opencodeProviderOptionsPatch: norm === 'openrouter' ? { setCacheKey: true } : {},
                diagnostics,
            }
        },
    }
}

export function resolveOpencodeProviderCacheOptions(
    providerId: string,
    modelName = '',
    policy: DesktopPromptCachingPolicy = loadDesktopPromptCachingPolicy()
): DesktopCachedRequestPlan {
    return getDesktopCacheStrategy(providerId, modelName, policy).plan({
        providerId,
        modelName,
        policy,
    })
}

// ─── Phase 3: Tool Output Summary, Cost-Guarded Keep-Alive & Session Lock ───

export function summarizeToolOutputBeforeHistory(
    toolName: string,
    rawOutput: string,
    options?: { maxChars?: number; isError?: boolean }
): string {
    const clean = redactSecrets((rawOutput || '').replace(/\r\n/g, '\n').trim())
    if (!clean) return '(empty output)'
    const limit = Math.max(300, Math.floor(options?.maxChars ?? 3500))
    if (clean.length <= limit) return clean

    const lines = clean.split('\n')
    const isErr = Boolean(options?.isError)
    const signals: string[] = []
    if (isErr || /^(bash|run_command|shell|run_tests)$/i.test(toolName)) {
        const re = /(error|exception|traceback|failed|assert|exit=\d+|\d+\s+passed|\d+\s+failed|TS\d{4}|syntax)/i
        for (const ln of lines) {
            if (re.test(ln) && !signals.includes(ln.trim())) {
                signals.push(ln.trim().slice(0, 220))
                if (signals.length >= 8) break
            }
        }
    }

    const head = clean.slice(0, Math.floor(limit * 0.52)).trimEnd()
    const tail = clean.slice(-Math.floor(limit * 0.28)).trimStart()
    const sections: string[] = [
        `[Summarized \`${toolName}\` output: ${clean.length} chars / ${lines.length} lines trimmed to <= ${limit} chars before history]`,
    ]
    if (signals.length > 0) {
        sections.push(`Key signals:\n- ${signals.join('\n- ')}`)
    }
    sections.push(`Head:\n${head}`)
    if (tail && !head.includes(tail)) {
        sections.push(`Tail:\n${tail}`)
    }
    const merged = sections.join('\n\n')
    return merged.length > limit ? `${merged.slice(0, Math.max(120, limit - 30)).trimEnd()}\n...[trimmed to budget]` : merged
}

export function ttlToSecondsDesktop(ttl: string): number {
    const clean = (ttl || '5m').trim().toLowerCase()
    if (clean === '1h' || clean === '60m' || clean === 'custom_explicit' || clean === 'disk_managed') return 3600
    if (clean === '2h') return 7200
    if (clean === '24h' || clean === '-1') return 86400
    return 300
}

export interface KeepAliveCostDecision {
    allowed: boolean
    reason: string
    estimatedPingCostUsd: number
    singleMissSurchargeUsd: number
    cumulativeIdleCostUsd: number
}

export function evaluateKeepAliveCostGuardDesktop(params: {
    providerId: string
    modelName: string
    prefixTokens: number
    idleSeconds: number
    pingsUsed: number
    cumulativeIdleCostUsd: number
    ttlSeconds: number
    policy: DesktopPromptCachingPolicy
    isTypingPrewarm?: boolean
}): KeepAliveCostDecision {
    if (!isCachingEnabledForProvider(params.policy, params.providerId)) {
        return {
            allowed: false,
            reason: 'caching_disabled_for_provider',
            estimatedPingCostUsd: 0,
            singleMissSurchargeUsd: 0,
            cumulativeIdleCostUsd: params.cumulativeIdleCostUsd,
        }
    }
    const spec = getProviderCacheSpec(params.providerId)
    const mspec = lookupModelCacheSpec(params.providerId, params.modelName)
    if (!mspec.supportsCaching) {
        return {
            allowed: false,
            reason: 'model_does_not_support_caching',
            estimatedPingCostUsd: 0,
            singleMissSurchargeUsd: 0,
            cumulativeIdleCostUsd: params.cumulativeIdleCostUsd,
        }
    }
    const minFloor = params.policy.minTokensFloorOverride ?? mspec.minCacheTokens
    if (minFloor > 0 && params.prefixTokens < minFloor) {
        return {
            allowed: false,
            reason: `below_min_cache_tokens:${params.prefixTokens}<${minFloor}`,
            estimatedPingCostUsd: 0,
            singleMissSurchargeUsd: 0,
            cumulativeIdleCostUsd: params.cumulativeIdleCostUsd,
        }
    }
    if (params.pingsUsed >= 2 && !params.isTypingPrewarm) {
        return {
            allowed: false,
            reason: 'max_keep_alive_pings_reached',
            estimatedPingCostUsd: 0,
            singleMissSurchargeUsd: 0,
            cumulativeIdleCostUsd: params.cumulativeIdleCostUsd,
        }
    }

    const readPricePer1M =
        mspec.cacheReadPer1M !== undefined
            ? mspec.cacheReadPer1M
            : mspec.inputPer1M * (mspec.cacheReadMultiplier ?? 1.0)
    const pingOut = spec.supportsPrewarmZeroTokens ? 0 : 1
    const pingCost =
        (params.prefixTokens / 1_000_000) * readPricePer1M + (pingOut / 1_000_000) * mspec.outputPer1M
    const writeMult = params.ttlSeconds >= 3600 ? mspec.cacheWrite1hMultiplier : mspec.cacheWrite5mMultiplier
    const writePricePer1M = mspec.inputPer1M * writeMult
    const missSurcharge = Math.max(0, (params.prefixTokens / 1_000_000) * (writePricePer1M - readPricePer1M))

    if (mspec.inputPer1M === 0 && spec.providerId === 'ollama') {
        if (params.isTypingPrewarm || params.idleSeconds >= params.ttlSeconds * 0.72) {
            return {
                allowed: true,
                reason: 'ollama_free_kv_keep_alive',
                estimatedPingCostUsd: 0,
                singleMissSurchargeUsd: 0,
                cumulativeIdleCostUsd: params.cumulativeIdleCostUsd,
            }
        }
        return {
            allowed: false,
            reason: 'cooldown_not_reached',
            estimatedPingCostUsd: 0,
            singleMissSurchargeUsd: 0,
            cumulativeIdleCostUsd: params.cumulativeIdleCostUsd,
        }
    }

    if (missSurcharge <= 0) {
        return {
            allowed: false,
            reason: 'no_cache_savings_delta',
            estimatedPingCostUsd: pingCost,
            singleMissSurchargeUsd: missSurcharge,
            cumulativeIdleCostUsd: params.cumulativeIdleCostUsd,
        }
    }

    if (params.isTypingPrewarm) {
        if (params.pingsUsed >= 1 && params.idleSeconds < params.ttlSeconds * 0.5) {
            return {
                allowed: false,
                reason: 'typing_prewarm_cooldown_active',
                estimatedPingCostUsd: Number(pingCost.toFixed(8)),
                singleMissSurchargeUsd: Number(missSurcharge.toFixed(8)),
                cumulativeIdleCostUsd: params.cumulativeIdleCostUsd,
            }
        }
        return {
            allowed: true,
            reason: 'typing_prewarm_allowed',
            estimatedPingCostUsd: Number(pingCost.toFixed(8)),
            singleMissSurchargeUsd: Number(missSurcharge.toFixed(8)),
            cumulativeIdleCostUsd: params.cumulativeIdleCostUsd,
        }
    }

    if (params.cumulativeIdleCostUsd + pingCost > missSurcharge * 0.5) {
        return {
            allowed: false,
            reason: 'cost_guard_budget_exceeded',
            estimatedPingCostUsd: Number(pingCost.toFixed(8)),
            singleMissSurchargeUsd: Number(missSurcharge.toFixed(8)),
            cumulativeIdleCostUsd: params.cumulativeIdleCostUsd,
        }
    }
    if (params.idleSeconds >= params.ttlSeconds) {
        return {
            allowed: false,
            reason: 'ttl_already_expired',
            estimatedPingCostUsd: Number(pingCost.toFixed(8)),
            singleMissSurchargeUsd: Number(missSurcharge.toFixed(8)),
            cumulativeIdleCostUsd: params.cumulativeIdleCostUsd,
        }
    }
    if (params.idleSeconds < params.ttlSeconds * 0.72) {
        return {
            allowed: false,
            reason: 'cooldown_not_reached',
            estimatedPingCostUsd: Number(pingCost.toFixed(8)),
            singleMissSurchargeUsd: Number(missSurcharge.toFixed(8)),
            cumulativeIdleCostUsd: params.cumulativeIdleCostUsd,
        }
    }
    return {
        allowed: true,
        reason: 'keep_alive_allowed',
        estimatedPingCostUsd: Number(pingCost.toFixed(8)),
        singleMissSurchargeUsd: Number(missSurcharge.toFixed(8)),
        cumulativeIdleCostUsd: params.cumulativeIdleCostUsd,
    }
}

interface SessionClockEntry {
    providerId: string
    modelName: string
    prefixHash: string
    prefixTokens: number
    ttlSeconds: number
    lastRequestStartedAtMs: number
    pingsUsed: number
    cumulativeIdleCostUsd: number
}

export class DesktopSessionCacheCoordinator {
    private readonly clocks = new Map<string, SessionClockEntry>()
    private readonly lockedModels = new Map<string, string>()

    constructor(private readonly nowMs: () => number = () => Date.now()) {}

    lockSessionModel(sessionKey: string, providerId: string, modelName: string): void {
        const next = `${providerId}/${modelName}`
        const existing = this.lockedModels.get(sessionKey)
        if (existing && existing !== next) {
            throw new Error(
                `Mid-session model switch blocked for ${sessionKey} (${existing} -> ${next}); create a new session/subagent.`
            )
        }
        this.lockedModels.set(sessionKey, next)
    }

    recordTurnStart(params: {
        sessionKey: string
        providerId: string
        modelName: string
        prefixHash: string
        prefixTokens: number
        policy?: DesktopPromptCachingPolicy
    }): void {
        const pol = params.policy || loadDesktopPromptCachingPolicy()
        const spec = getProviderCacheSpec(params.providerId)
        const ttl = resolveEffectiveTtl(spec, pol)
        this.clocks.set(params.sessionKey, {
            providerId: params.providerId,
            modelName: params.modelName,
            prefixHash: params.prefixHash,
            prefixTokens: params.prefixTokens,
            ttlSeconds: ttlToSecondsDesktop(ttl),
            lastRequestStartedAtMs: this.nowMs(),
            pingsUsed: 0,
            cumulativeIdleCostUsd: 0,
        })
    }

    evaluateTypingPrewarm(params: {
        sessionKey: string
        providerId: string
        modelName: string
        prefixTokens?: number
        policy?: DesktopPromptCachingPolicy
    }): KeepAliveCostDecision {
        const pol = params.policy || loadDesktopPromptCachingPolicy()
        const prev = this.clocks.get(params.sessionKey)
        const idleSec = prev ? Math.max(0, (this.nowMs() - prev.lastRequestStartedAtMs) / 1000) : 0
        const ttlSec = prev?.ttlSeconds ?? ttlToSecondsDesktop(resolveEffectiveTtl(getProviderCacheSpec(params.providerId), pol))
        const decision = evaluateKeepAliveCostGuardDesktop({
            providerId: params.providerId,
            modelName: params.modelName,
            prefixTokens: params.prefixTokens ?? prev?.prefixTokens ?? 1500,
            idleSeconds: idleSec,
            pingsUsed: prev?.pingsUsed ?? 0,
            cumulativeIdleCostUsd: prev?.cumulativeIdleCostUsd ?? 0,
            ttlSeconds: ttlSec,
            policy: pol,
            isTypingPrewarm: true,
        })
        if (decision.allowed) {
            const nextPings = (prev?.pingsUsed ?? 0) + 1
            this.clocks.set(params.sessionKey, {
                providerId: params.providerId,
                modelName: params.modelName,
                prefixHash: prev?.prefixHash ?? '',
                prefixTokens: params.prefixTokens ?? prev?.prefixTokens ?? 1500,
                ttlSeconds: ttlSec,
                lastRequestStartedAtMs: this.nowMs(),
                pingsUsed: nextPings,
                cumulativeIdleCostUsd: Number(((prev?.cumulativeIdleCostUsd ?? 0) + decision.estimatedPingCostUsd).toFixed(8)),
            })
        }
        return decision
    }
}

// ─── Phase 4: Desktop Cache Observability & Segment-Hash Miss Diagnosis ─────

export interface DesktopExtractedUsage {
    inputTokens: number
    uncachedInputTokens: number
    cacheWriteTokens: number
    cacheWrite5mTokens: number
    cacheWrite1hTokens: number
    cacheReadTokens: number
    outputTokens: number
    usageSource: string
    providerDiagnosticsRaw: Record<string, unknown>
}

export function extractDesktopProviderUsage(
    providerId: string,
    rawUsage?: Record<string, any> | null,
    options?: { ttl?: string; fallbackInputTokens?: number; fallbackOutputTokens?: number }
): DesktopExtractedUsage {
    const u = rawUsage && typeof rawUsage === 'object' ? rawUsage : null
    const ttl = options?.ttl || '5m'
    const fallbackIn = Math.max(0, Math.round(options?.fallbackInputTokens || 0))
    const fallbackOut = Math.max(0, Math.round(options?.fallbackOutputTokens || 0))
    if (!u) {
        return {
            inputTokens: fallbackIn,
            uncachedInputTokens: fallbackIn,
            cacheWriteTokens: 0,
            cacheWrite5mTokens: 0,
            cacheWrite1hTokens: 0,
            cacheReadTokens: 0,
            outputTokens: fallbackOut,
            usageSource: 'estimated',
            providerDiagnosticsRaw: {},
        }
    }

    const toInt = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0)
    const ptd = (u.prompt_tokens_details || u.input_tokens_details || {}) as Record<string, any>
    const cc = (u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : {}) as Record<string, any>
    const openCache = (u.cache && typeof u.cache === 'object' ? u.cache : {}) as Record<string, any>

    const c5m = toInt(cc.ephemeral_5m_input_tokens)
    const c1h = toInt(cc.ephemeral_1h_input_tokens)
    let cacheWrite = toInt(openCache.write ?? u.cache_creation_input_tokens ?? u.cache_write_tokens)
    if (cacheWrite === 0 && c5m + c1h > 0) cacheWrite = c5m + c1h

    const cacheRead = toInt(
        openCache.read ??
            u.cache_read_input_tokens ??
            u.cachedContentTokenCount ??
            u.prompt_cache_hit_tokens ??
            ptd.cached_tokens
    )

    const diagRaw: Record<string, unknown> = {}
    for (const k of [
        'cache',
        'cache_creation',
        'cache_creation_input_tokens',
        'cache_read_input_tokens',
        'prompt_tokens_details',
        'cachedContentTokenCount',
        'prompt_cache_hit_tokens',
        'prompt_cache_miss_tokens',
        'cache_discount',
        'prompt_eval_count',
        'prompt_eval_duration',
    ]) {
        if (u[k] !== undefined) diagRaw[k] = u[k]
    }

    const norm = normalizeProviderKey(providerId)
    const isAnthropicOrOpenCodeSplit =
        typeof openCache.read === 'number' ||
        typeof u.cache_read_input_tokens === 'number' ||
        typeof u.cache_creation_input_tokens === 'number' ||
        (norm === 'anthropic' && typeof u.input_tokens === 'number' && typeof u.prompt_tokens !== 'number')

    let totalIn = 0
    let outTok = toInt(u.output ?? u.output_tokens ?? u.completion_tokens ?? u.candidatesTokenCount)
    let source = 'estimated'
    if (isAnthropicOrOpenCodeSplit) {
        const uncachedPart = toInt(u.input ?? u.input_tokens)
        totalIn = uncachedPart + cacheWrite + cacheRead
        source = typeof openCache.read === 'number' ? 'opencode_usage' : 'anthropic_usage'
    } else if (typeof u.promptTokenCount === 'number' || typeof u.cachedContentTokenCount === 'number') {
        totalIn = Math.max(toInt(u.promptTokenCount), cacheRead)
        source = 'gemini_usage'
    } else if (typeof u.prompt_tokens === 'number' || typeof u.input === 'number' || typeof u.input_tokens === 'number' || typeof u.prompt_cache_hit_tokens === 'number') {
        totalIn = Math.max(toInt(u.prompt_tokens ?? u.input ?? u.input_tokens), cacheRead + cacheWrite)
        source = typeof u.prompt_cache_hit_tokens === 'number' ? 'deepseek_usage' : 'openai_usage'
    } else if (typeof u.prompt_eval_count === 'number' || typeof u.eval_count === 'number') {
        totalIn = toInt(u.prompt_eval_count) || fallbackIn
        outTok = toInt(u.eval_count) || fallbackOut
        source = 'ollama_usage'
    } else {
        totalIn = fallbackIn
        outTok = fallbackOut
    }

    if (totalIn === 0 && fallbackIn > 0) totalIn = fallbackIn
    if (outTok === 0 && fallbackOut > 0) outTok = fallbackOut

    const write5m = c5m > 0 || c1h > 0 ? c5m : ttl === '1h' ? 0 : cacheWrite
    const write1h = c5m > 0 || c1h > 0 ? c1h : ttl === '1h' ? cacheWrite : 0

    return {
        inputTokens: totalIn,
        uncachedInputTokens: Math.max(0, totalIn - cacheWrite - cacheRead),
        cacheWriteTokens: cacheWrite,
        cacheWrite5mTokens: write5m,
        cacheWrite1hTokens: write1h,
        cacheReadTokens: cacheRead,
        outputTokens: outTok,
        usageSource: source,
        providerDiagnosticsRaw: diagRaw,
    }
}

export function computeDesktopCostBreakdown(params: {
    providerId: string
    modelName: string
    inputTokens: number
    cacheWriteTokens: number
    cacheWrite5mTokens?: number
    cacheWrite1hTokens?: number
    cacheReadTokens: number
    outputTokens: number
    ttl?: string
}): { cachedCostUsd: number; uncachedCostUsd: number; cacheSavingsUsd: number } {
    const mspec = lookupModelCacheSpec(params.providerId, params.modelName)
    const c5m = params.cacheWrite5mTokens ?? (params.ttl === '1h' ? 0 : params.cacheWriteTokens)
    const c1h = params.cacheWrite1hTokens ?? (params.ttl === '1h' ? params.cacheWriteTokens : 0)
    const totalCreation = Math.max(params.cacheWriteTokens, c5m + c1h)
    const uncachedPortion = Math.max(0, params.inputTokens - params.cacheReadTokens - totalCreation)

    const readPricePer1M =
        mspec.cacheReadPer1M !== undefined
            ? mspec.cacheReadPer1M
            : mspec.inputPer1M * (mspec.cacheReadMultiplier ?? 1.0)
    const cachedCost =
        (uncachedPortion / 1_000_000) * mspec.inputPer1M +
        (c5m / 1_000_000) * (mspec.inputPer1M * mspec.cacheWrite5mMultiplier) +
        (c1h / 1_000_000) * (mspec.inputPer1M * mspec.cacheWrite1hMultiplier) +
        (Math.max(0, params.cacheReadTokens) / 1_000_000) * readPricePer1M +
        (Math.max(0, params.outputTokens) / 1_000_000) * mspec.outputPer1M

    const uncachedCost =
        (Math.max(0, params.inputTokens) / 1_000_000) * mspec.inputPer1M +
        (Math.max(0, params.outputTokens) / 1_000_000) * mspec.outputPer1M

    return {
        cachedCostUsd: Number(cachedCost.toFixed(8)),
        uncachedCostUsd: Number(uncachedCost.toFixed(8)),
        cacheSavingsUsd: Number((uncachedCost - cachedCost).toFixed(8)),
    }
}

export interface DesktopMissDiagnosis {
    missed: boolean
    reason: string
    divergedSegments: string[]
    details: Record<string, unknown>
    providerDiagnosticsTooling: string
}

export interface DesktopCallTelemetry {
    callId: string
    timestampUtc: string
    sessionId: string
    taskId: string
    turnIndex: number
    providerId: string
    modelName: string
    ttl: string
    inputTokens: number
    cacheWriteTokens: number
    cacheReadTokens: number
    outputTokens: number
    latencyMs: number
    cacheHitRate: number
    costUsd: number
    uncachedCostUsd: number
    cacheSavingsUsd: number
    lowHitRateFlag: boolean
    segmentHashes: {
        toolsHash: string
        systemHash: string
        stableContextHash: string
        historyPrefixHash: string
    }
    missDiagnosis: DesktopMissDiagnosis
    usageSource: string
}

export interface DesktopAggregateCacheMetrics {
    scope: 'session' | 'task' | 'global'
    scopeId: string
    calls: number
    turnCount: number
    totalInputTokens: number
    totalCacheWriteTokens: number
    totalCacheReadTokens: number
    totalOutputTokens: number
    totalLatencyMs: number
    cacheHitRate: number
    costUsd: number
    uncachedCostUsd: number
    cacheSavingsUsd: number
    savingsPct: number
    lowHitRateFlagged: boolean
    lowHitRateCalls: number
    missCount: number
    divergedSegmentCounts: Record<string, number>
}

interface StoredSnapshot {
    rec: DesktopCallTelemetry
    hashes: {
        toolsHash: string
        systemHash: string
        stableContextHash: string
        historyPrefixHash: string
        historyItemHashes: string[]
        turnHash: string
    }
    startedAtMs: number
}

export class DesktopCacheObserver {
    private readonly records: DesktopCallTelemetry[] = []
    private readonly lastBySession = new Map<string, StoredSnapshot>()

    constructor(
        private readonly maxRecords = 500,
        private readonly loggerFn: (level: 'info' | 'warn', line: string) => void = () => undefined
    ) {}

    recordCall(params: {
        sessionId: string
        taskId?: string
        providerId: string
        modelName: string
        ttl?: string
        latencyMs: number
        bundleHashes: {
            toolsHash: string
            systemHash: string
            stableContextHash?: string
            historyPrefixHash?: string
            historyItemHashes?: string[]
            turnHash?: string
        }
        rawUsage?: Record<string, any> | null
        fallbackInputTokens?: number
        fallbackOutputTokens?: number
        belowMinCacheTokens?: boolean
        nowMs?: number
        ttlSeconds?: number
        policy?: DesktopPromptCachingPolicy
    }): DesktopCallTelemetry {
        const pol = params.policy || loadDesktopPromptCachingPolicy()
        const spec = getProviderCacheSpec(params.providerId)
        const ttl = params.ttl || resolveEffectiveTtl(spec, pol)
        const usage = extractDesktopProviderUsage(params.providerId, params.rawUsage, {
            ttl,
            fallbackInputTokens: params.fallbackInputTokens,
            fallbackOutputTokens: params.fallbackOutputTokens,
        })

        const curHashes = {
            toolsHash: params.bundleHashes.toolsHash,
            systemHash: params.bundleHashes.systemHash,
            stableContextHash: params.bundleHashes.stableContextHash ?? sha256Hex(''),
            historyPrefixHash: params.bundleHashes.historyPrefixHash ?? sha256Hex('[]'),
            historyItemHashes: [...(params.bundleHashes.historyItemHashes || [])],
            turnHash: params.bundleHashes.turnHash || '',
        }

        const sid = (params.sessionId || 'default').trim()
        const tid = (params.taskId || sid).trim()
        const prev = this.lastBySession.get(sid)
        const turnIndex = prev ? prev.rec.turnIndex + 1 : 1
        const hitRate = usage.inputTokens > 0 ? Number((usage.cacheReadTokens / usage.inputTokens).toFixed(4)) : 0

        const diverged: string[] = []
        const details: Record<string, unknown> = {}
        if (prev && turnIndex >= 2) {
            if (curHashes.toolsHash !== prev.hashes.toolsHash) {
                diverged.push('tools')
                details.tools = { prev: prev.hashes.toolsHash.slice(0, 16), cur: curHashes.toolsHash.slice(0, 16) }
            }
            if (curHashes.systemHash !== prev.hashes.systemHash) {
                diverged.push('system')
                details.system = { prev: prev.hashes.systemHash.slice(0, 16), cur: curHashes.systemHash.slice(0, 16) }
            }
            if (curHashes.stableContextHash !== prev.hashes.stableContextHash) {
                diverged.push('stable_context')
                details.stableContext = {
                    prev: prev.hashes.stableContextHash.slice(0, 16),
                    cur: curHashes.stableContextHash.slice(0, 16),
                }
            }
            const pLen = prev.hashes.historyItemHashes.length
            const cLen = curHashes.historyItemHashes.length
            if (cLen < pLen) {
                diverged.push('history_prefix')
                details.historyPrefix = { cause: 'compacted_or_truncated', prevLen: pLen, curLen: cLen }
            } else {
                for (let i = 0; i < pLen; i++) {
                    if (curHashes.historyItemHashes[i] !== prev.hashes.historyItemHashes[i]) {
                        diverged.push('history_prefix')
                        details.historyPrefix = { cause: 'earlier_message_modified', firstMismatchIndex: i }
                        break
                    }
                }
            }
            if (
                normalizeProviderKey(prev.rec.providerId) !== normalizeProviderKey(params.providerId) ||
                (prev.rec.modelName && params.modelName && prev.rec.modelName !== params.modelName)
            ) {
                diverged.push('model')
                details.model = { prev: prev.rec.modelName, cur: params.modelName }
            }
            const ttlSec = params.ttlSeconds ?? ttlToSecondsDesktop(ttl)
            if (typeof params.nowMs === 'number' && prev.startedAtMs > 0 && ttlSec > 0) {
                const elapsedSec = (params.nowMs - prev.startedAtMs) / 1000
                if (elapsedSec >= ttlSec) {
                    diverged.push('ttl_expired')
                    details.ttlExpired = { elapsedSec: Number(elapsedSec.toFixed(1)), ttlSec }
                }
            }
            if (params.belowMinCacheTokens && (!spec.supportsUsageCacheTelemetry || usage.cacheReadTokens === 0)) {
                diverged.push('below_min_cache_tokens')
                details.minCacheTokens = lookupModelCacheSpec(params.providerId, params.modelName).minCacheTokens
            }
        }

        if (Object.keys(usage.providerDiagnosticsRaw).length > 0) {
            details.providerUsageDiagnostics = usage.providerDiagnosticsRaw
        }

        const lowThresh = pol.lowHitRateThreshold ?? 0.5
        const isMiss =
            turnIndex >= 2 &&
            (spec.supportsUsageCacheTelemetry ? usage.cacheReadTokens === 0 || diverged.length > 0 : diverged.length > 0)

        if (isMiss && diverged.length === 0) {
            diverged.push('provider_eviction_or_settings')
            details.hint = `All segment hashes matched; inspect ${spec.diagnosticsTooling}`
        }

        const missPrefix = usage.cacheReadTokens > 0 ? 'partial_cache_miss' : 'prefix_diverged'
        const missDiagnosis: DesktopMissDiagnosis =
            turnIndex <= 1
                ? {
                      missed: false,
                      reason: 'initial_turn_cache_populate',
                      divergedSegments: [],
                      details,
                      providerDiagnosticsTooling: spec.diagnosticsTooling,
                  }
                : !isMiss
                  ? {
                        missed: false,
                        reason: 'cache_hit',
                        divergedSegments: [],
                        details,
                        providerDiagnosticsTooling: spec.diagnosticsTooling,
                    }
                  : {
                        missed: true,
                        reason: `${missPrefix}:${diverged.join(',')}`,
                        divergedSegments: diverged,
                        details,
                        providerDiagnosticsTooling: spec.diagnosticsTooling,
                    }

        const costs = computeDesktopCostBreakdown({
            providerId: params.providerId,
            modelName: params.modelName,
            inputTokens: usage.inputTokens,
            cacheWriteTokens: usage.cacheWriteTokens,
            cacheWrite5mTokens: usage.cacheWrite5mTokens,
            cacheWrite1hTokens: usage.cacheWrite1hTokens,
            cacheReadTokens: usage.cacheReadTokens,
            outputTokens: usage.outputTokens,
            ttl,
        })

        const lowHitRateFlag = Boolean(
            turnIndex >= 2 && ((spec.supportsUsageCacheTelemetry && hitRate < lowThresh) || missDiagnosis.missed)
        )

        const rec: DesktopCallTelemetry = {
            callId: crypto.randomUUID().slice(0, 12),
            timestampUtc: new Date().toISOString(),
            sessionId: sid,
            taskId: tid,
            turnIndex,
            providerId: params.providerId,
            modelName: params.modelName,
            ttl,
            inputTokens: usage.inputTokens,
            cacheWriteTokens: usage.cacheWriteTokens,
            cacheReadTokens: usage.cacheReadTokens,
            outputTokens: usage.outputTokens,
            latencyMs: Number(Math.max(0, params.latencyMs).toFixed(2)),
            cacheHitRate: hitRate,
            costUsd: costs.cachedCostUsd,
            uncachedCostUsd: costs.uncachedCostUsd,
            cacheSavingsUsd: costs.cacheSavingsUsd,
            lowHitRateFlag,
            segmentHashes: {
                toolsHash: curHashes.toolsHash.slice(0, 24),
                systemHash: curHashes.systemHash.slice(0, 24),
                stableContextHash: curHashes.stableContextHash.slice(0, 24),
                historyPrefixHash: curHashes.historyPrefixHash.slice(0, 24),
            },
            missDiagnosis,
            usageSource: usage.usageSource,
        }

        this.records.push(rec)
        if (this.records.length > this.maxRecords) {
            this.records.splice(0, this.records.length - this.maxRecords)
        }
        this.lastBySession.set(sid, {
            rec,
            hashes: curHashes,
            startedAtMs: typeof params.nowMs === 'number' ? params.nowMs : Date.now(),
        })

        this.loggerFn(
            lowHitRateFlag ? 'warn' : 'info',
            `PromptCacheCall session=${sid} task=${tid} turn=${turnIndex} model=${params.modelName} ttl=${ttl} ` +
                `in=${rec.inputTokens} cw=${rec.cacheWriteTokens} cr=${rec.cacheReadTokens} out=${rec.outputTokens} ` +
                `hit=${hitRate.toFixed(3)} lat=${rec.latencyMs}ms cost=$${rec.costUsd} uncached=$${rec.uncachedCostUsd} ` +
                `miss=${missDiagnosis.missed} diverged=${missDiagnosis.divergedSegments.join(',') || 'none'}`
        )
        return rec
    }

    private aggregate(scope: 'session' | 'task' | 'global', scopeId: string, rows: DesktopCallTelemetry[]): DesktopAggregateCacheMetrics {
        const totalIn = rows.reduce((a, b) => a + b.inputTokens, 0)
        const totalCw = rows.reduce((a, b) => a + b.cacheWriteTokens, 0)
        const totalCr = rows.reduce((a, b) => a + b.cacheReadTokens, 0)
        const totalOut = rows.reduce((a, b) => a + b.outputTokens, 0)
        const totalLat = Number(rows.reduce((a, b) => a + b.latencyMs, 0).toFixed(2))
        const cost = Number(rows.reduce((a, b) => a + b.costUsd, 0).toFixed(8))
        const uncached = Number(rows.reduce((a, b) => a + b.uncachedCostUsd, 0).toFixed(8))
        const savings = Number((uncached - cost).toFixed(8))
        const savingsPct = uncached > 0 ? Number(((savings / uncached) * 100).toFixed(2)) : 0
        const hitRate = totalIn > 0 ? Number((totalCr / totalIn).toFixed(4)) : 0
        const lowCalls = rows.filter((r) => r.lowHitRateFlag).length
        const missCount = rows.filter((r) => r.missDiagnosis.missed).length
        const divCounts: Record<string, number> = {}
        for (const r of rows) {
            for (const s of r.missDiagnosis.divergedSegments) {
                divCounts[s] = (divCounts[s] || 0) + 1
            }
        }
        return {
            scope,
            scopeId,
            calls: rows.length,
            turnCount: rows.reduce((m, r) => Math.max(m, r.turnIndex), 0),
            totalInputTokens: totalIn,
            totalCacheWriteTokens: totalCw,
            totalCacheReadTokens: totalCr,
            totalOutputTokens: totalOut,
            totalLatencyMs: totalLat,
            cacheHitRate: hitRate,
            costUsd: cost,
            uncachedCostUsd: uncached,
            cacheSavingsUsd: savings,
            savingsPct,
            lowHitRateFlagged: lowCalls > 0,
            lowHitRateCalls: lowCalls,
            missCount,
            divergedSegmentCounts: divCounts,
        }
    }

    getSessionMetrics(sessionId: string): DesktopAggregateCacheMetrics {
        const sid = (sessionId || 'default').trim()
        return this.aggregate('session', sid, this.records.filter((r) => r.sessionId === sid))
    }

    getTaskMetrics(taskId: string): DesktopAggregateCacheMetrics {
        const tid = (taskId || '').trim()
        return this.aggregate('task', tid, this.records.filter((r) => r.taskId === tid))
    }

    getSummary(): DesktopAggregateCacheMetrics {
        return this.aggregate('global', 'all', this.records)
    }

    recentCalls(limit = 50, filter?: { sessionId?: string; taskId?: string }): DesktopCallTelemetry[] {
        let rows = this.records
        if (filter?.sessionId) rows = rows.filter((r) => r.sessionId === filter.sessionId)
        if (filter?.taskId) rows = rows.filter((r) => r.taskId === filter.taskId)
        return rows.slice(-Math.max(1, limit))
    }

    reset(): void {
        this.records.length = 0
        this.lastBySession.clear()
    }
}

export function formatDesktopCostReportMarkdown(params: {
    summary: DesktopAggregateCacheMetrics
    session?: DesktopAggregateCacheMetrics | null
    task?: DesktopAggregateCacheMetrics | null
    recent?: DesktopCallTelemetry[]
    policy?: DesktopPromptCachingPolicy
}): string {
    const active = params.session || params.task || params.summary
    const hitPct = (active.cacheHitRate * 100).toFixed(2)
    const lines: string[] = ['### Desktop Shilpi 2 Cache Cost Report', '']
    if (params.policy) {
        lines.push(
            `- **Policy:** \`enabled=${params.policy.enabled}\`, \`ttl=${params.policy.ttlPolicy}\`, ` +
                `\`ollama_keep_alive=${params.policy.ollamaKeepAlive}\`, \`low_hit_threshold=${params.policy.lowHitRateThreshold ?? 0.5}\``
        )
    }
    lines.push(
        `- **Calls (${active.scope}):** \`${active.calls}\` | Input: \`${active.totalInputTokens.toLocaleString()}\` tok | ` +
            `Cache Write: \`${active.totalCacheWriteTokens.toLocaleString()}\` tok | ` +
            `Cache Read: \`${active.totalCacheReadTokens.toLocaleString()}\` tok | Hit Rate: \`${hitPct}%\``
    )
    lines.push(
        `- **Cost vs Uncached Baseline:** Cached \`$${active.costUsd.toFixed(6)}\` vs Uncached \`$${active.uncachedCostUsd.toFixed(6)}\` ` +
            `(Saved \`$${active.cacheSavingsUsd.toFixed(6)}\` / \`${active.savingsPct.toFixed(2)}%\`)`
    )
    const recentMisses = (params.recent || []).filter((r) => r.missDiagnosis.missed || r.lowHitRateFlag)
    if (recentMisses.length > 0) {
        lines.push('')
        lines.push('#### Recent Misses / Low-Hit Turns')
        for (const r of recentMisses.slice(-8)) {
            const segs = r.missDiagnosis.divergedSegments.join(', ') || 'none'
            lines.push(
                `- \`${r.providerId}/${r.modelName}\` turn=${r.turnIndex} hit=\`${(r.cacheHitRate * 100).toFixed(1)}%\` ` +
                    `reason=\`${r.missDiagnosis.reason}\` diverged=\`[${segs}]\``
            )
        }
    }
    return lines.join('\n')
}

