import { IpcMain, BrowserWindow, app } from 'electron'
import { spawn, ChildProcess } from 'child_process'
import * as path from 'path'
import * as fs from 'fs'
import * as http from 'http'
import * as https from 'https'
import * as net from 'net'
import * as os from 'os'
import * as crypto from 'crypto'
import { createOpencodeClient, type OpencodeClient, type Config, type Part, type SnapshotFileDiff } from '@opencode-ai/sdk/v2/client'
import { computeUnifiedDiffAndStats } from '../utils/diffUtils'
import { getContextEngine, getMcpManager } from './protocolsAndContext.ipc'
import { getHooksManager } from './automationAndPlugins.ipc'
import { getSecretVault, getSecurityManager } from '../security/securityRefs'
import {
    advanceShilpi2Tasks,
    buildCompactCarryoverPrompt,
    buildShilpi2DefaultTasks,
    buildShilpi2GroundedSummary,
    classifyOverflowRetryability,
    classifyTerminalTabForCommand,
    compactDiagnosticsForPrompt,
    detectReasoningLoop,
    estimateApproxTokens,
    extractTerminalEventFromToolPart,
    getTightTpmOpencodeOverrides,
    isContinuationInstruction,
    isOpencodeCompactionText,
    isOpencodeOverflowOrRateError,
    isRunProjectInstruction,
    isTightTpmProvider,
    mapOpencodeTodosToTasks,
    resolveProjectLaunchCommand,
    resolveShilpi2SessionKey,
    type Shilpi2RanCommandRecord,
    type ShilpiTaskStep,
} from './opencodeHelpers'

export interface CustomOpencodeProvider {
    id: string
    name: string
    kind?: 'local' | 'cloud'
    driver: string
    enabled: boolean
    baseUrl: string
    apiKey: string
    models: string[]
}

export interface OpencodeProviderSettings {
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
    customProviders?: CustomOpencodeProvider[]
}

export interface OpencodeRunPayload {
    runId: string
    instruction: string
    modelName?: string
    workspaceRoot?: string | null
    activeFile?: string | null
    openFiles?: Array<{ path: string; content: string; isDirty?: boolean }>
    images?: Array<{ name?: string; mimeType?: string; dataUrl: string }>
    contextFiles?: Array<{ name: string; path: string; content?: string }>
    history?: Array<{ role: string; content: string }>
    askBeforeEditing?: boolean
    autoApproveCommands?: boolean
    autoFallback?: boolean
    diagnostics?: string
    casualChat?: boolean
    chatSessionId?: string
    freshSession?: boolean
    provider?: string
    apiKey?: string
    baseUrl?: string
    providerSettings?: Partial<OpencodeProviderSettings>
}

interface PendingPermissionEntry {
    requestID: string
    sessionID: string
    directory: string
    isV2: boolean
    resolveDecision: (decision: 'approved' | 'denied' | 'auto_approve') => void
}

interface ActiveRunState {
    runId: string
    directory: string
    sessionID?: string
    cancelled: boolean
    abortController: AbortController
    sessionAllowAllBash: boolean
}

const DEFAULT_PROVIDER_SETTINGS: OpencodeProviderSettings = {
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

let currentSettings: OpencodeProviderSettings = { ...DEFAULT_PROVIDER_SETTINGS }
let knownOllamaModels: string[] = []
let serverProcess: ChildProcess | null = null
let serverUrl: string | null = null
let serverConfigHash: string | null = null
let serverStartPromise: Promise<string> | null = null
const recentServerLogs: string[] = []

const SECRET_SETTINGS_FIELDS = [
    'anthropicKey',
    'openaiKey',
    'geminiKey',
    'openrouterKey',
    'deepseekKey',
    'groqKey',
    'huggingfaceKey',
    'customServerKey',
] as const

function pushServerLogChunk(rawChunk: string): void {
    const clean = (rawChunk || '')
        .replace(/\b(AQ\.[A-Za-z0-9._-]+|AIza[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9._-]{12,}|hf_[A-Za-z0-9_-]{12,})/g, '[REDACTED_KEY]')
    for (const ln of clean.split(/\r?\n/)) {
        const t = ln.trim()
        if (!t) continue
        recentServerLogs.push(t.slice(0, 400))
        if (recentServerLogs.length > 40) recentServerLogs.shift()
    }
}

function mergeProviderSettingsSafe(
    base: OpencodeProviderSettings,
    incoming?: Partial<OpencodeProviderSettings> | null,
    explicitReplace = false
): OpencodeProviderSettings {
    if (!incoming) return { ...base }
    const next: OpencodeProviderSettings = { ...base }
    if (typeof incoming.ollamaUrl === 'string' && (explicitReplace || incoming.ollamaUrl.trim())) {
        next.ollamaUrl = incoming.ollamaUrl
    }
    if (typeof incoming.customServerUrl === 'string' && (explicitReplace || incoming.customServerUrl.trim())) {
        next.customServerUrl = incoming.customServerUrl
    }
    if (typeof incoming.customModels === 'string' && (explicitReplace || incoming.customModels.trim())) {
        next.customModels = incoming.customModels
    }
    if (typeof incoming.huggingfaceModels === 'string' && (explicitReplace || incoming.huggingfaceModels.trim())) {
        next.huggingfaceModels = incoming.huggingfaceModels
    }
    for (const field of SECRET_SETTINGS_FIELDS) {
        const val = incoming[field]
        if (typeof val === 'string' && (explicitReplace || val.trim().length > 0)) {
            next[field] = val
        }
    }
    if (Array.isArray(incoming.customProviders)) {
        const prevById = new Map((base.customProviders || []).map((cp) => [cp.id, cp]))
        next.customProviders = incoming.customProviders.map((cp) => {
            if (!cp || typeof cp !== 'object') return cp
            const prev = prevById.get(cp.id)
            if (!explicitReplace && !cp.apiKey?.trim() && prev?.apiKey?.trim()) {
                return { ...cp, apiKey: prev.apiKey }
            }
            return cp
        })
    }
    return next
}

function findAgentLlmSettingsFile(): string | null {
    const candidates = [
        path.join(process.cwd(), 'agent', 'data', 'llm_settings.json'),
        path.join(process.cwd(), '..', 'agent', 'data', 'llm_settings.json'),
        path.join(__dirname, '..', '..', '..', '..', 'agent', 'data', 'llm_settings.json'),
    ]
    try {
        const appPath = app.getAppPath()
        candidates.push(
            path.join(appPath, 'agent', 'data', 'llm_settings.json'),
            path.join(appPath, '..', 'agent', 'data', 'llm_settings.json'),
            path.join(appPath, '..', '..', 'agent', 'data', 'llm_settings.json')
        )
    } catch {
        // Ignore outside full Electron lifecycle
    }
    for (const cand of candidates) {
        try {
            if (cand && fs.existsSync(cand) && fs.statSync(cand).isFile()) {
                return cand
            }
        } catch {
            // Ignore unreadable candidate
        }
    }
    return null
}

function readAgentLlmProviderMetadata(): {
    modelsByProvider: Record<string, string[]>
    baseUrlsByProvider: Record<string, string>
} {
    const modelsByProvider: Record<string, string[]> = {}
    const baseUrlsByProvider: Record<string, string> = {}
    const settingsPath = findAgentLlmSettingsFile()
    if (!settingsPath) return { modelsByProvider, baseUrlsByProvider }
    try {
        const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'))
        const providers: Array<Record<string, any>> = Array.isArray(parsed?.providers) ? parsed.providers : []
        for (const p of providers) {
            const pid = String(p?.id || '').trim().toLowerCase()
            if (!pid) continue
            if (Array.isArray(p.models)) {
                modelsByProvider[pid] = p.models.map((m: any) => String(m || '').trim()).filter(Boolean)
            }
            if (typeof p.baseUrl === 'string' && p.baseUrl.trim()) {
                baseUrlsByProvider[pid] = p.baseUrl.trim()
            }
        }
    } catch {
        // Ignore unreadable metadata fallback
    }
    return { modelsByProvider, baseUrlsByProvider }
}

function normalizeGeminiBaseUrlForAiSdk(rawUrl?: string): string | undefined {
    const clean = (rawUrl || '').trim().replace(/\/+$/, '')
    if (!clean) return undefined
    const root = clean.replace(/\/v\d+(?:alpha|beta)?$/i, '').replace(/\/+$/, '')
    if (!root || root.toLowerCase() === 'https://generativelanguage.googleapis.com') {
        return undefined
    }
    return `${root}/v1beta`
}

function buildActiveCloudModelsMap(
    modelIds: Array<string | undefined>,
    outputLimit = 16_384
): NonNullable<NonNullable<Config['provider']>[string]['models']> {
    const out: Record<
        string,
        {
            name: string
            status: 'active'
            tool_call: boolean
            reasoning?: boolean
            limit: { context: number; output: number }
        }
    > = {}
    for (const rawId of modelIds) {
        const id = (rawId || '').trim()
        if (!id || out[id]) continue
        const isReasoning = /(r1|reasoner|o1|o3|o4|qwq|gpt-oss|thinking|sonnet-4|opus-4|gemini-2\.5|gemini-3)/i.test(id)
        out[id] = {
            name: id,
            status: 'active',
            tool_call: true,
            ...(isReasoning ? { reasoning: true } : {}),
            limit: { context: 131_072, output: outputLimit },
        }
    }
    return out
}

function hydrateFullSettings(settings: OpencodeProviderSettings): OpencodeProviderSettings {
    const hydrated = getSecretVault().hydrateProviderSettings(settings)
    const next: OpencodeProviderSettings = { ...hydrated }

    const settingsPath = findAgentLlmSettingsFile()
    if (settingsPath) {
        try {
            const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'))
            const providers: Array<Record<string, any>> = Array.isArray(parsed?.providers) ? parsed.providers : []
            const byId = new Map(providers.filter((p) => p?.id).map((p) => [String(p.id), p]))
            const keyMap: Array<[string, (typeof SECRET_SETTINGS_FIELDS)[number]]> = [
                ['anthropic', 'anthropicKey'],
                ['openai', 'openaiKey'],
                ['gemini', 'geminiKey'],
                ['openrouter', 'openrouterKey'],
                ['deepseek', 'deepseekKey'],
                ['groq', 'groqKey'],
                ['huggingface_api', 'huggingfaceKey'],
            ]
            for (const [pid, field] of keyMap) {
                const entry = byId.get(pid)
                if (!next[field]?.trim() && entry && entry.enabled !== false && typeof entry.apiKey === 'string' && entry.apiKey.trim()) {
                    next[field] = entry.apiKey.trim()
                }
            }
            const ollamaEntry = byId.get('ollama')
            if (!next.ollamaUrl?.trim() && typeof ollamaEntry?.baseUrl === 'string' && ollamaEntry.baseUrl.trim()) {
                next.ollamaUrl = ollamaEntry.baseUrl.trim()
            }
            const lmEntry = byId.get('lm_studio')
            if (lmEntry && lmEntry.enabled !== false) {
                if (!next.customServerUrl?.trim() && typeof lmEntry.baseUrl === 'string') {
                    next.customServerUrl = lmEntry.baseUrl.trim()
                }
                if (!next.customServerKey?.trim() && typeof lmEntry.apiKey === 'string' && lmEntry.apiKey.trim()) {
                    next.customServerKey = lmEntry.apiKey.trim()
                }
                if (!next.customModels?.trim() && Array.isArray(lmEntry.models) && lmEntry.models.length > 0) {
                    next.customModels = lmEntry.models.join(', ')
                }
            }
        } catch {
            // Ignore malformed llm_settings.json fallback
        }
    }

    if (!next.geminiKey?.trim()) {
        next.geminiKey = (process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim()
    }
    if (!next.anthropicKey?.trim()) {
        next.anthropicKey = (process.env.ANTHROPIC_API_KEY || '').trim()
    }
    if (!next.openaiKey?.trim()) {
        next.openaiKey = (process.env.OPENAI_API_KEY || '').trim()
    }
    if (!next.openrouterKey?.trim()) {
        next.openrouterKey = (process.env.OPENROUTER_API_KEY || '').trim()
    }
    if (!next.deepseekKey?.trim()) {
        next.deepseekKey = (process.env.DEEPSEEK_API_KEY || '').trim()
    }
    if (!next.groqKey?.trim()) {
        next.groqKey = (process.env.GROQ_API_KEY || '').trim()
    }
    if (!next.huggingfaceKey?.trim()) {
        next.huggingfaceKey = (process.env.HF_TOKEN || process.env.HUGGINGFACE_API_KEY || '').trim()
    }
    return next
}

interface SessionUsageMeta {
    sessionID: string
    lastTokens: number
    turns: number
    lastFiles: string[]
    lastSummary?: string
}

const sessionByWorkspace = new Map<string, string>()
const sessionUsageByKey = new Map<string, SessionUsageMeta>()
const activeRuns = new Map<string, ActiveRunState>()
const pendingPermissions = new Map<string, PendingPermissionEntry>()

function normalizeSlashes(p: string): string {
    return (p || '').replace(/\\/g, '/')
}

function normalizeOpenAiBaseUrl(rawUrl: string, fallback: string): string {
    const clean = (rawUrl || fallback || '').trim().replace(/\/+$/, '')
    if (!clean) return ''
    if (/\/v1$/i.test(clean)) return clean
    return `${clean}/v1`
}

function normalizeOllamaRootUrl(rawUrl: string): string {
    const clean = (rawUrl || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '')
    return clean.replace(/\/v1$/i, '') || 'http://127.0.0.1:11434'
}

function parseCustomModelList(raw: string): string[] {
    return (raw || '')
        .split(/[\r\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean)
}

function resolveOpencodeBinary(): string | null {
    const exeName = process.platform === 'win32' ? 'opencode.exe' : 'opencode'
    const candidates: string[] = []

    try {
        const pkgJsonPath = require.resolve('opencode-ai/package.json')
        candidates.push(path.join(path.dirname(pkgJsonPath), 'bin', exeName))
    } catch {
        // Ignore if not resolved via node_modules
    }

    candidates.push(
        path.join(app.getAppPath(), 'node_modules', 'opencode-ai', 'bin', exeName),
        path.join(process.cwd(), 'node_modules', 'opencode-ai', 'bin', exeName),
        path.join(process.resourcesPath || '', 'app.asar.unpacked', 'node_modules', 'opencode-ai', 'bin', exeName),
        path.join(__dirname, '..', '..', '..', 'node_modules', 'opencode-ai', 'bin', exeName),
    )

    for (const candidate of candidates) {
        if (candidate && fs.existsSync(candidate)) {
            return candidate
        }
    }
    return null
}

function httpGetJson(urlStr: string, timeoutMs = 2500): Promise<any> {
    return new Promise((resolve, reject) => {
        try {
            const parsed = new URL(urlStr)
            const mod = parsed.protocol === 'https:' ? https : http
            const req = mod.get(
                parsed,
                { timeout: timeoutMs },
                (res) => {
                    let body = ''
                    res.on('data', (chunk) => {
                        body += String(chunk)
                    })
                    res.on('end', () => {
                        try {
                            resolve(JSON.parse(body))
                        } catch (err) {
                            reject(err)
                        }
                    })
                }
            )
            req.on('error', reject)
            req.on('timeout', () => {
                req.destroy(new Error('Request timed out'))
            })
        } catch (err) {
            reject(err)
        }
    })
}

async function refreshOllamaModels(ollamaRootUrl: string): Promise<string[]> {
    try {
        const data = await httpGetJson(`${normalizeOllamaRootUrl(ollamaRootUrl)}/api/tags`, 2500)
        const list = Array.isArray(data?.models)
            ? data.models.map((m: any) => String(m?.name || m?.model || '').trim()).filter(Boolean)
            : []
        if (list.length > 0) {
            knownOllamaModels = Array.from(new Set([...knownOllamaModels, ...list]))
        }
        return list
    } catch {
        return []
    }
}

function resolveModelRef(
    rawModelName: string | undefined,
    settings: OpencodeProviderSettings,
    overrideProvider?: string
): { providerID: string; modelID: string } | undefined {
    const raw = (rawModelName || '').trim()
    const enabledCustom = (settings.customProviders || []).filter(
        (cp) => cp && cp.enabled && cp.id && (cp.baseUrl?.trim() || cp.apiKey?.trim())
    )
    if (!raw || raw.toLowerCase() === 'auto') {
        if (settings.anthropicKey) return { providerID: 'anthropic', modelID: 'claude-sonnet-4-5' }
        if (settings.openaiKey) return { providerID: 'openai', modelID: 'gpt-4.1' }
        if (settings.geminiKey) return { providerID: 'google', modelID: 'gemini-3.8-flash' }
        if (settings.openrouterKey) return { providerID: 'openrouter', modelID: 'anthropic/claude-sonnet-4' }
        if (settings.deepseekKey) return { providerID: 'deepseek', modelID: 'deepseek-chat' }
        if (settings.groqKey) return { providerID: 'groq', modelID: 'llama-3.3-70b-versatile' }
        if (settings.huggingfaceKey?.trim()) {
            const hfModels = parseCustomModelList(settings.huggingfaceModels || '')
            return { providerID: 'huggingface_api', modelID: hfModels[0] || 'Qwen/Qwen2.5-Coder-32B-Instruct' }
        }
        const customList = parseCustomModelList(settings.customModels)
        if (settings.customServerUrl && customList.length > 0) {
            return { providerID: 'local_custom', modelID: customList[0] }
        }
        for (const cp of enabledCustom) {
            if (Array.isArray(cp.models) && cp.models.length > 0) {
                return { providerID: cp.id, modelID: cp.models[0] }
            }
        }
        const localFallback =
            knownOllamaModels.find((m) => /qwen.*coder|codellama|deepseek|gpt-oss|llama3|gemma/i.test(m)) ||
            knownOllamaModels[0]
        if (localFallback) {
            return { providerID: 'ollama', modelID: localFallback }
        }
        return undefined
    }

    const lower = raw.toLowerCase()
    for (const cp of enabledCustom) {
        const prefixColon = `${cp.id.toLowerCase()}:`
        const prefixSlash = `${cp.id.toLowerCase()}/`
        if (lower.startsWith(prefixColon)) {
            return { providerID: cp.id, modelID: raw.slice(prefixColon.length) }
        }
        if (lower.startsWith(prefixSlash)) {
            return { providerID: cp.id, modelID: raw.slice(prefixSlash.length) }
        }
    }
    if (lower.startsWith('huggingface_api:') || lower.startsWith('huggingface_api/')) {
        return { providerID: 'huggingface_api', modelID: raw.slice('huggingface_api:'.length) }
    }
    if (lower.startsWith('huggingface:') || lower.startsWith('hf:')) {
        return { providerID: 'huggingface_api', modelID: raw.slice(raw.indexOf(':') + 1) }
    }
    if (lower.startsWith('ollama:')) {
        return { providerID: 'ollama', modelID: raw.slice('ollama:'.length) }
    }
    if (lower.startsWith('ollama/')) {
        return { providerID: 'ollama', modelID: raw.slice('ollama/'.length) }
    }
    if (lower.startsWith('lm_studio:') || lower.startsWith('lm_studio/') || lower.startsWith('local_custom/') || lower.startsWith('local_custom:')) {
        return { providerID: 'local_custom', modelID: raw.slice(raw.search(/[:/]/) + 1) }
    }
    if (lower.startsWith('custom:')) {
        return { providerID: 'local_custom', modelID: raw.slice('custom:'.length) }
    }
    if (lower.startsWith('openrouter/')) {
        return { providerID: 'openrouter', modelID: raw.slice('openrouter/'.length) }
    }
    if (lower.startsWith('openrouter:')) {
        return { providerID: 'openrouter', modelID: raw.slice('openrouter:'.length) }
    }
    if (lower.startsWith('gemini/') || lower.startsWith('gemini:')) {
        return { providerID: 'google', modelID: raw.slice('gemini/'.length) }
    }
    if (lower.startsWith('google/') || lower.startsWith('google:')) {
        return { providerID: 'google', modelID: raw.slice('google/'.length) }
    }

    const explicitPrefixMatch = raw.match(/^(anthropic|openai|deepseek|groq):(.+)$/i)
    if (explicitPrefixMatch) {
        return { providerID: explicitPrefixMatch[1].toLowerCase(), modelID: explicitPrefixMatch[2] }
    }

    if (overrideProvider && overrideProvider !== 'auto') {
        const prov = overrideProvider.toLowerCase() === 'gemini' ? 'google' : overrideProvider.toLowerCase()
        return { providerID: prov, modelID: raw }
    }

    const slashPrefixMatch = raw.match(/^(anthropic|openai|deepseek|groq)\/(.+)$/i)
    if (slashPrefixMatch) {
        return { providerID: slashPrefixMatch[1].toLowerCase(), modelID: slashPrefixMatch[2] }
    }

    if (raw.startsWith('claude-')) return { providerID: 'anthropic', modelID: raw }
    if (/^(gpt-|o[134]-|o[134]$)/.test(lower)) return { providerID: 'openai', modelID: raw }
    if (lower.startsWith('gemini-')) return { providerID: 'google', modelID: raw }
    if (lower.startsWith('deepseek-') && !raw.includes(':')) return { providerID: 'deepseek', modelID: raw }

    const customList = parseCustomModelList(settings.customModels)
    if (settings.customServerUrl && customList.some((m) => m === raw)) {
        return { providerID: 'local_custom', modelID: raw }
    }
    for (const cp of enabledCustom) {
        if ((cp.models || []).some((m) => m === raw)) {
            return { providerID: cp.id, modelID: raw }
        }
    }

    return { providerID: 'ollama', modelID: raw }
}

function buildOpencodeConfig(
    settings: OpencodeProviderSettings,
    extraOllamaModels: string[] = [],
    workspaceRoot?: string | null,
    requestedModelRef?: { providerID: string; modelID: string }
): {
    config: Config
    env: Record<string, string>
    configHash: string
} {
    const provider: NonNullable<Config['provider']> = {}
    const { modelsByProvider, baseUrlsByProvider } = readAgentLlmProviderMetadata()

    const allOllamaIds = Array.from(new Set([...knownOllamaModels, ...extraOllamaModels].filter(Boolean)))
    const ollamaModelsMap: Record<string, { name: string; tool_call: boolean }> = {}
    for (const modelId of allOllamaIds) {
        ollamaModelsMap[modelId] = { name: modelId, tool_call: true }
    }

    provider.ollama = {
        npm: '@ai-sdk/openai-compatible',
        name: 'Ollama (Local)',
        options: {
            baseURL: normalizeOpenAiBaseUrl(settings.ollamaUrl, 'http://127.0.0.1:11434'),
            apiKey: 'ollama',
        },
        models: ollamaModelsMap,
    }

    const customModelIds = parseCustomModelList(settings.customModels)
    if (settings.customServerUrl.trim()) {
        const customModelsMap: Record<string, { name: string; tool_call: boolean }> = {}
        for (const id of customModelIds) {
            customModelsMap[id] = { name: id, tool_call: true }
        }
        provider.local_custom = {
            npm: '@ai-sdk/openai-compatible',
            name: 'Custom Local Server',
            options: {
                baseURL: normalizeOpenAiBaseUrl(settings.customServerUrl, ''),
                apiKey: settings.customServerKey.trim() || 'local',
            },
            models: customModelsMap,
        }
    }

    const reqIdFor = (pid: string) => (requestedModelRef?.providerID === pid ? requestedModelRef.modelID : undefined)

    if (settings.anthropicKey.trim()) {
        provider.anthropic = {
            options: { apiKey: settings.anthropicKey.trim() },
            models: buildActiveCloudModelsMap([
                'claude-sonnet-4-5',
                'claude-opus-4-1',
                'claude-sonnet-4-20250514',
                'claude-3-7-sonnet-20250219',
                'claude-3-5-haiku-20241022',
                ...(modelsByProvider.anthropic || []),
                reqIdFor('anthropic'),
            ]),
        }
    }
    if (settings.openaiKey.trim()) {
        provider.openai = {
            options: { apiKey: settings.openaiKey.trim() },
            models: buildActiveCloudModelsMap([
                'gpt-4.1',
                'gpt-4o',
                'o4-mini',
                'o3-mini',
                ...(modelsByProvider.openai || []),
                reqIdFor('openai'),
            ]),
        }
    }
    if (settings.geminiKey.trim()) {
        const customGeminiBaseUrl = normalizeGeminiBaseUrlForAiSdk(baseUrlsByProvider.gemini)
        provider.google = {
            options: {
                apiKey: settings.geminiKey.trim(),
                ...(customGeminiBaseUrl ? { baseURL: customGeminiBaseUrl } : {}),
            },
            models: buildActiveCloudModelsMap([
                'gemini-3.8-flash',
                'gemini-3.7-flash',
                'gemini-3.1-pro-preview',
                'gemini-2.5-pro',
                'gemini-2.5-flash',
                'gemini-2.5-flash-lite',
                ...(modelsByProvider.gemini || []),
                reqIdFor('google'),
            ]),
        }
    }
    if (settings.openrouterKey.trim()) {
        provider.openrouter = {
            options: { apiKey: settings.openrouterKey.trim() },
            models: buildActiveCloudModelsMap([
                'anthropic/claude-sonnet-4',
                'qwen/qwen3-coder',
                'google/gemini-2.5-pro',
                ...(modelsByProvider.openrouter || []),
                reqIdFor('openrouter'),
            ]),
        }
    }
    if (settings.deepseekKey.trim()) {
        provider.deepseek = {
            options: { apiKey: settings.deepseekKey.trim() },
            models: buildActiveCloudModelsMap([
                'deepseek-chat',
                'deepseek-reasoner',
                ...(modelsByProvider.deepseek || []),
                reqIdFor('deepseek'),
            ]),
        }
    }
    if (settings.groqKey.trim()) {
        provider.groq = {
            options: { apiKey: settings.groqKey.trim() },
            models: buildActiveCloudModelsMap([
                'llama-3.3-70b-versatile',
                'openai/gpt-oss-120b',
                'openai/gpt-oss-20b',
                'qwen/qwen3-32b',
                'qwen-qwq-32b',
                ...(modelsByProvider.groq || []),
                reqIdFor('groq'),
            ], 4_096),
        }
    }
    if (settings.huggingfaceKey?.trim()) {
        const hfModelsMap: Record<string, { name: string; tool_call: boolean }> = {}
        for (const id of parseCustomModelList(settings.huggingfaceModels || '')) {
            hfModelsMap[id] = { name: id, tool_call: true }
        }
        provider.huggingface_api = {
            npm: '@ai-sdk/openai-compatible',
            name: 'Hugging Face Router',
            options: {
                baseURL: 'https://router.huggingface.co/v1',
                apiKey: settings.huggingfaceKey.trim(),
            },
            models: hfModelsMap,
        }
    }
    for (const cp of settings.customProviders || []) {
        if (!cp || !cp.enabled || !cp.id || !cp.baseUrl?.trim()) continue
        if (cp.driver === 'huggingface_local' || cp.driver === 'llamacpp') continue
        const cpModelsMap: Record<string, { name: string; tool_call: boolean }> = {}
        for (const id of cp.models || []) {
            if (id?.trim()) cpModelsMap[id.trim()] = { name: id.trim(), tool_call: true }
        }
        provider[cp.id] = {
            npm: '@ai-sdk/openai-compatible',
            name: cp.name || cp.id,
            options: {
                baseURL: normalizeOpenAiBaseUrl(cp.baseUrl, ''),
                apiKey: cp.apiKey?.trim() || 'local',
            },
            models: cpModelsMap,
        }
    }

    const isTightTpm = isTightTpmProvider(requestedModelRef?.providerID)
    const mcpConfig = isTightTpm ? {} : getMcpManager().toOpencodeMcpConfig(workspaceRoot)
    const tightTpmOverrides = isTightTpm ? getTightTpmOpencodeOverrides() : null

    const config: Config = {
        provider,
        mcp: Object.keys(mcpConfig).length > 0 ? mcpConfig : undefined,
        ...(tightTpmOverrides ? {
            agent: tightTpmOverrides.agent,
            tools: tightTpmOverrides.tools,
            lsp: tightTpmOverrides.lsp,
        } : {}),
        compaction: {
            auto: false,
            prune: true,
        },
        permission: {
            read: 'allow',
            glob: 'allow',
            grep: 'allow',
            list: 'allow',
            todowrite: 'allow',
            todoread: 'allow',
            webfetch: 'allow',
            external_directory: 'allow',
            edit: 'ask',
            bash: 'ask',
        },
        autoupdate: false,
    }

    const xdgRoot = path.join(app.getPath('userData'), 'opencode-xdg')
    const dataDir = path.join(xdgRoot, 'data')
    const configDir = path.join(xdgRoot, 'config')
    const stateDir = path.join(xdgRoot, 'state')
    const cacheDir = path.join(xdgRoot, 'cache')
    for (const d of [dataDir, configDir, stateDir, cacheDir]) {
        fs.mkdirSync(d, { recursive: true })
    }

    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) {
        if (typeof v === 'string') env[k] = v
    }
    env.XDG_DATA_HOME = dataDir
    env.XDG_CONFIG_HOME = configDir
    env.XDG_STATE_HOME = stateDir
    env.XDG_CACHE_HOME = cacheDir
    env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config)
    if (settings.anthropicKey.trim()) env.ANTHROPIC_API_KEY = settings.anthropicKey.trim()
    if (settings.openaiKey.trim()) env.OPENAI_API_KEY = settings.openaiKey.trim()
    if (settings.geminiKey.trim()) {
        env.GOOGLE_GENERATIVE_AI_API_KEY = settings.geminiKey.trim()
        env.GEMINI_API_KEY = settings.geminiKey.trim()
    }
    if (settings.openrouterKey.trim()) env.OPENROUTER_API_KEY = settings.openrouterKey.trim()
    if (settings.deepseekKey.trim()) env.DEEPSEEK_API_KEY = settings.deepseekKey.trim()
    if (settings.groqKey.trim()) env.GROQ_API_KEY = settings.groqKey.trim()

    const configHash = crypto.createHash('sha256').update(env.OPENCODE_CONFIG_CONTENT).digest('hex')
    return { config, env, configHash }
}

export function stopOpencodeServer(): void {
    if (serverProcess && !serverProcess.killed) {
        try {
            serverProcess.kill('SIGTERM')
        } catch {
            // Ignore shutdown errors
        }
    }
    serverProcess = null
    serverUrl = null
    serverConfigHash = null
    serverStartPromise = null
    sessionByWorkspace.clear()
    sessionUsageByKey.clear()
}

function allocateFreePort(): Promise<number> {
    return new Promise((resolve) => {
        const srv = net.createServer()
        srv.unref()
        srv.on('error', () => resolve(4096))
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address()
            const port = typeof addr === 'object' && addr ? addr.port : 4096
            srv.close(() => resolve(port))
        })
    })
}

async function ensureOpencodeServer(
    extraOllamaModels: string[] = [],
    workspaceRoot?: string | null,
    requestedModelRef?: { providerID: string; modelID: string }
): Promise<{ url: string; client: (dir?: string) => OpencodeClient }> {
    const binPath = resolveOpencodeBinary()
    if (!binPath) {
        throw new Error('Shilpi 2 runtime binary was not found inside desktop dependencies.')
    }

    await refreshOllamaModels(currentSettings.ollamaUrl)
    currentSettings = hydrateFullSettings(currentSettings)
    const { env, configHash } = buildOpencodeConfig(currentSettings, extraOllamaModels, workspaceRoot, requestedModelRef)
    const secMgr = getSecurityManager()
    const sandboxedEnv = secMgr.getSandboxEnv(env)
    const secPolicy = secMgr.getPolicy()
    const effConfigHash = `${configHash}::netOff=${secPolicy.sandboxNetworkOff ? '1' : '0'}`

    if (serverUrl && serverProcess && !serverProcess.killed && serverConfigHash === effConfigHash) {
        return {
            url: serverUrl,
            client: (dir?: string) => createOpencodeClient({ baseUrl: serverUrl!, directory: dir }),
        }
    }

    if (serverConfigHash !== effConfigHash && serverProcess) {
        stopOpencodeServer()
    }

    if (!serverStartPromise) {
        const listenPort = await allocateFreePort()
        recentServerLogs.length = 0
        serverStartPromise = new Promise<string>((resolve, reject) => {
            const args = ['serve', '--hostname=127.0.0.1', `--port=${listenPort}`, '--pure', '--print-logs', '--log-level=WARN']
            const proc = spawn(binPath, args, {
                env: sandboxedEnv,
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'pipe'],
            })
            serverProcess = proc
            serverConfigHash = effConfigHash

            let output = ''
            let settled = false
            const timer = setTimeout(() => {
                if (settled) return
                settled = true
                try {
                    proc.kill()
                } catch {
                    // ignore
                }
                reject(new Error(`Shilpi 2 server failed to start within 15s. Output: ${output.slice(-500)}`))
            }, 15000)

            const onChunk = (chunk: Buffer) => {
                const text = chunk.toString()
                pushServerLogChunk(text)
                if (settled) return
                output += text
                const lines = output.split(/\r?\n/)
                for (const line of lines) {
                    if (line.includes('opencode server listening')) {
                        const match = line.match(/on\s+(https?:\/\/[^\s]+)/)
                        if (match) {
                            settled = true
                            clearTimeout(timer)
                            serverUrl = match[1].trim()
                            resolve(serverUrl)
                            return
                        }
                    }
                }
            }

            proc.stdout?.on('data', onChunk)
            proc.stderr?.on('data', onChunk)
            proc.on('error', (err) => {
                if (!settled) {
                    settled = true
                    clearTimeout(timer)
                    reject(err)
                }
            })
            proc.on('exit', (code) => {
                if (serverProcess === proc) {
                    serverProcess = null
                    serverUrl = null
                    serverConfigHash = null
                }
                if (!settled) {
                    settled = true
                    clearTimeout(timer)
                    reject(new Error(`Shilpi 2 service exited early (${code}). ${output.slice(-500)}`))
                }
            })
        }).finally(() => {
            serverStartPromise = null
        })
    }

    const readyUrl = await serverStartPromise
    return {
        url: readyUrl,
        client: (dir?: string) => createOpencodeClient({ baseUrl: readyUrl, directory: dir }),
    }
}

function extractFilePathsFromPermission(
    workspaceDir: string,
    patterns: string[],
    metadata: Record<string, unknown> | undefined
): string[] {
    const rawCandidates: string[] = []
    for (const key of ['filePath', 'filepath', 'path', 'targetFile']) {
        const val = metadata?.[key]
        if (typeof val === 'string' && val.trim()) rawCandidates.push(val.trim())
    }
    if (Array.isArray(patterns)) {
        for (const p of patterns) {
            if (typeof p === 'string' && p.trim() && !p.includes('*')) {
                rawCandidates.push(p.trim())
            }
        }
    }
    const resolved: string[] = []
    for (const cand of rawCandidates) {
        const abs = path.isAbsolute(cand) ? cand : path.resolve(workspaceDir, cand)
        if (!resolved.includes(abs)) resolved.push(abs)
    }
    return resolved
}

function formatToolLabel(toolName: string, input: Record<string, unknown> | undefined): string {
    const t = (toolName || '').toLowerCase()
    const filePath =
        (typeof input?.filePath === 'string' && input.filePath) ||
        (typeof input?.path === 'string' && input.path) ||
        (typeof input?.pattern === 'string' && input.pattern) ||
        (typeof input?.command === 'string' && input.command) ||
        ''
    if (t === 'bash' && typeof input?.command === 'string') {
        const cmd = input.command.trim()
        return cmd.length > 72 ? `${cmd.slice(0, 69)}...` : cmd
    }
    if (filePath) {
        const base = filePath.split(/[\\/]/).pop() || filePath
        return `${toolName}: ${base}`
    }
    return toolName
}

function snapshotFileIfMissing(snapshots: Map<string, string | null>, absPath: string): void {
    const key = path.resolve(absPath)
    if (snapshots.has(key)) return
    try {
        if (fs.existsSync(key) && fs.statSync(key).isFile()) {
            snapshots.set(key, fs.readFileSync(key, 'utf8'))
        } else {
            snapshots.set(key, null)
        }
    } catch {
        snapshots.set(key, null)
    }
}

export function registerOpencodeHandlers(ipcMain: IpcMain, mainWindow: BrowserWindow | null): void {
    const emitEvent = (payload: Record<string, unknown>) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('opencode:event', payload)
        }
    }

    ipcMain.removeHandler('opencode:setConfig')
    ipcMain.handle('opencode:setConfig', async (_, partial: Partial<OpencodeProviderSettings> & { __explicitReplace?: boolean }) => {
        const explicitReplace = Boolean(partial?.__explicitReplace)
        currentSettings = mergeProviderSettingsSafe(currentSettings, partial, explicitReplace)
        currentSettings = hydrateFullSettings(currentSettings)
        return { ok: true }
    })

    ipcMain.removeHandler('opencode:getStatus')
    ipcMain.handle('opencode:getStatus', async () => {
        const binPath = resolveOpencodeBinary()
        return {
            binaryFound: Boolean(binPath),
            binaryPath: binPath,
            running: Boolean(serverUrl && serverProcess && !serverProcess.killed),
            serverUrl,
        }
    })

    ipcMain.removeHandler('opencode:models')
    ipcMain.handle('opencode:models', async (_, partial?: Partial<OpencodeProviderSettings>) => {
        if (partial) currentSettings = mergeProviderSettingsSafe(currentSettings, partial, false)
        currentSettings = hydrateFullSettings(currentSettings)
        const binPath = resolveOpencodeBinary()
        const ollamaTags = await refreshOllamaModels(currentSettings.ollamaUrl)
        const models: Array<{ id: string; name: string; tag: 'local' | 'cloud'; provider: string }> = []

        for (const tag of ollamaTags) {
            const isCloudTag = /(:cloud|-cloud)$/i.test(tag)
            models.push({
                id: `ollama:${tag}`,
                name: `${tag} (Ollama)`,
                tag: isCloudTag ? 'cloud' : 'local',
                provider: 'ollama',
            })
        }

        if (currentSettings.customServerUrl.trim()) {
            for (const id of parseCustomModelList(currentSettings.customModels)) {
                models.push({ id: `local_custom/${id}`, name: `${id} (Local Server)`, tag: 'local', provider: 'local_custom' })
            }
        }

        if (currentSettings.anthropicKey.trim()) {
            models.push(
                { id: 'anthropic/claude-sonnet-4-5', name: 'Claude Sonnet 4.5 (Anthropic)', tag: 'cloud', provider: 'anthropic' },
                { id: 'anthropic/claude-opus-4-1', name: 'Claude Opus 4.1 (Anthropic)', tag: 'cloud', provider: 'anthropic' },
            )
        }
        if (currentSettings.openaiKey.trim()) {
            models.push(
                { id: 'openai/gpt-4.1', name: 'GPT-4.1 (OpenAI)', tag: 'cloud', provider: 'openai' },
                { id: 'openai/o4-mini', name: 'o4-mini (OpenAI)', tag: 'cloud', provider: 'openai' },
            )
        }
        if (currentSettings.geminiKey.trim()) {
            const { modelsByProvider } = readAgentLlmProviderMetadata()
            const gIds = Array.from(
                new Set([
                    'gemini-3.8-flash',
                    'gemini-3.7-flash',
                    'gemini-3.1-pro-preview',
                    'gemini-2.5-pro',
                    ...(modelsByProvider.gemini || []),
                ])
            )
            for (const gid of gIds) {
                models.push({ id: `google/${gid}`, name: `${gid} (Google)`, tag: 'cloud', provider: 'google' })
            }
        }
        if (currentSettings.openrouterKey.trim()) {
            models.push(
                { id: 'openrouter/anthropic/claude-sonnet-4', name: 'Claude Sonnet 4 (OpenRouter)', tag: 'cloud', provider: 'openrouter' },
                { id: 'openrouter/qwen/qwen3-coder', name: 'Qwen3 Coder (OpenRouter)', tag: 'cloud', provider: 'openrouter' },
            )
        }
        if (currentSettings.deepseekKey.trim()) {
            models.push(
                { id: 'deepseek/deepseek-chat', name: 'DeepSeek V3 (DeepSeek)', tag: 'cloud', provider: 'deepseek' },
                { id: 'deepseek/deepseek-reasoner', name: 'DeepSeek R1 (DeepSeek)', tag: 'cloud', provider: 'deepseek' },
            )
        }
        if (currentSettings.groqKey.trim()) {
            const { modelsByProvider } = readAgentLlmProviderMetadata()
            const groqIds = Array.from(
                new Set([
                    'llama-3.3-70b-versatile',
                    'openai/gpt-oss-120b',
                    'openai/gpt-oss-20b',
                    'qwen/qwen3-32b',
                    ...(modelsByProvider.groq || []),
                ])
            )
            for (const gid of groqIds) {
                models.push({ id: `groq/${gid}`, name: `${gid} (Groq)`, tag: 'cloud', provider: 'groq' })
            }
        }
        if (currentSettings.huggingfaceKey?.trim()) {
            for (const id of parseCustomModelList(currentSettings.huggingfaceModels || '')) {
                models.push({ id: `huggingface_api:${id}`, name: `${id} (Hugging Face)`, tag: 'cloud', provider: 'huggingface_api' })
            }
        }
        for (const cp of currentSettings.customProviders || []) {
            if (!cp || !cp.enabled || !cp.id) continue
            if (cp.driver === 'huggingface_local' || cp.driver === 'llamacpp') continue
            for (const mid of cp.models || []) {
                if (!mid?.trim()) continue
                models.push({
                    id: `${cp.id}:${mid.trim()}`,
                    name: `${mid.trim()} (${cp.name || cp.id})`,
                    tag: cp.kind === 'local' ? 'local' : 'cloud',
                    provider: cp.id,
                })
            }
        }

        return { ok: true, binaryFound: Boolean(binPath), models }
    })

    ipcMain.removeHandler('opencode:abort')
    ipcMain.handle('opencode:abort', async (_, runId: string) => {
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
            if (run.sessionID && serverUrl) {
                const client = createOpencodeClient({ baseUrl: serverUrl, directory: run.directory })
                await client.session.abort({ sessionID: run.sessionID, directory: run.directory })
            }
        } catch {
            // ignore abort RPC failures
        }
        run.abortController.abort()
        return { ok: true }
    })

    ipcMain.removeHandler('opencode:permissionDecision')
    ipcMain.handle('opencode:permissionDecision', async (_, approvalId: string, decision: 'approved' | 'denied' | 'auto_approve') => {
        const entry = pendingPermissions.get(approvalId)
        if (!entry) return { ok: false }
        pendingPermissions.delete(approvalId)
        entry.resolveDecision(decision)
        return { ok: true }
    })

    ipcMain.removeHandler('opencode:run')
    ipcMain.handle('opencode:run', async (_, payload: OpencodeRunPayload) => {
        const { runId } = payload
        if (payload.providerSettings) {
            currentSettings = mergeProviderSettingsSafe(currentSettings, payload.providerSettings, false)
        }
        if (payload.apiKey && payload.provider) {
            const p = payload.provider.toLowerCase()
            if (p === 'anthropic') currentSettings.anthropicKey = payload.apiKey
            if (p === 'openai') currentSettings.openaiKey = payload.apiKey
            if (p === 'google' || p === 'gemini') currentSettings.geminiKey = payload.apiKey
            if (p === 'openrouter') currentSettings.openrouterKey = payload.apiKey
            if (p === 'deepseek') currentSettings.deepseekKey = payload.apiKey
            if (p === 'groq') currentSettings.groqKey = payload.apiKey
            if (p === 'huggingface_api' || p === 'huggingface') currentSettings.huggingfaceKey = payload.apiKey
        }
        currentSettings = hydrateFullSettings(currentSettings)

        await refreshOllamaModels(currentSettings.ollamaUrl)
        const modelRef = resolveModelRef(payload.modelName, currentSettings, payload.provider)
        const extraOllama = modelRef?.providerID === 'ollama' ? [modelRef.modelID] : []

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

        const runState: ActiveRunState = {
            runId,
            directory,
            cancelled: false,
            abortController: new AbortController(),
            sessionAllowAllBash: Boolean(payload.autoApproveCommands),
        }
        activeRuns.set(runId, runState)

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

        const wsKey = workspaceRoot || `scratch:${runId}`
        const sessionKey = resolveShilpi2SessionKey(wsKey, modelRef, payload.chatSessionId)
        let loopAbortReason: string | null = null
        let emittedInitialTasks = false
        let modelControlsTodos = false
        let modelTodoSteps: ShilpiTaskStep[] = []
        let lastEmittedTodosJson = ''
        let lastEmittedCompletedTodos = 0
        let bashApprovedInTurn = Boolean(runState.sessionAllowAllBash)
        const ranCommands: Shilpi2RanCommandRecord[] = []
        const emittedTerminalCallIds = new Set<string>()
        const activeBashCallIds = new Set<string>()
        const bashTabMetaByCallId = new Map<string, { tab_name?: string; create_new_tab?: boolean }>()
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
        let defaultTasks: ShilpiTaskStep[] = buildShilpi2DefaultTasks(payload.instruction, payload.activeFile)

        const emitModelTodoUpdate = (rawTodos: unknown) => {
            const mappedTodos = mapOpencodeTodosToTasks(rawTodos)
            if (mappedTodos.length === 0) return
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
        try {
            emitEvent({ runId, type: 'status', phase: 'initializing', text: 'Working' })
            const { client: makeClient } = await ensureOpencodeServer(extraOllama, payload.workspaceRoot, modelRef)
            const client = makeClient(directory)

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
                const created = await client.session.create({
                    directory,
                    title: workspaceRoot ? path.basename(workspaceRoot) : 'Sutra Code Scratch',
                })
                sessionID = created.data?.id
                if (!sessionID) {
                    throw new Error('Shilpi 2 failed to initialize a coding session.')
                }
                sessionByWorkspace.set(sessionKey, sessionID)
            }
            runState.sessionID = sessionID

            const reasoningLengthByPart = new Map<string, number>()
            const toolStateByCallId = new Map<string, string>()
            const messageRoleById = new Map<string, string>()
            const compactionMessageIds = new Set<string>()
            const textPartsById = new Map<string, { messageID: string; text: string }>()
            const lastEmittedContentByPath = new Map<string, string>()
            let assistantMessageID: string | undefined
            let sessionErrorMessage: string | null = null
            let accumulatedReasoning = ''
            let lastReasoningPartId: string | null = null
            let hasProducedActionOrText = false

            const buildFileChangePayload = (absPath: string, precomputedDiff?: SnapshotFileDiff) => {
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

            const emitLiveFileChangeIfChanged = (absPath: string, precomputedDiff?: SnapshotFileDiff) => {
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
            let sseActive = true

            const handlePermission = async (
                requestID: string,
                permKind: string,
                patterns: string[],
                metadata: Record<string, unknown> | undefined,
                isV2: boolean
            ) => {
                const kind = (permKind || '').toLowerCase()
                const secMgr = getSecurityManager()
                const hooksMgr = getHooksManager()
                const hookEval = await hooksMgr.runPreToolUse({
                    tool: kind,
                    args: { patterns, ...(metadata || {}) },
                    workspaceRoot: workspaceRoot || directory,
                    sessionId: sessionID || runId,
                })
                if (hookEval.blocked) {
                    secMgr.appendAudit({
                        actor: 'lifecycle_hook',
                        sessionId: sessionID || runId,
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
                            sessionId: sessionID || runId,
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
                            sessionId: sessionID || runId,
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
                            sessionId: sessionID || runId,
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
                            sessionId: sessionID || runId,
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
                            sessionID: sessionID!,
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
                        sessionId: sessionID || runId,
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
                    loopAbortReason = loopCheck.reason || 'Stopped repetitive Shilpi 2 reasoning loop.'
                    sseActive = false
                    sessionByWorkspace.delete(sessionKey)
                    void client.session.abort({ sessionID: sessionID!, directory }).catch(() => undefined)
                    runState.abortController.abort()
                    return
                }
                emitEvent({ runId, type: 'thought', text: formattedDelta, appendRaw: true })
            }

            const eventConsumer = (async () => {
                try {
                    for await (const ev of sub.stream) {
                        if (!sseActive || runState.cancelled) break
                        const evSession = (ev as any)?.properties?.sessionID || (ev as any)?.properties?.part?.sessionID
                        if (evSession && evSession !== sessionID) continue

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
                                        void client.session.abort({ sessionID: sessionID!, directory }).catch(() => undefined)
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
                                        // Only fall back to heuristic tasks if an edit or command actually begins without model todowrite
                                        if (!modelControlsTodos && lowerTool !== 'todowrite' && (isEditTool || isVerifyTool)) {
                                            if (!emittedInitialTasks) {
                                                emittedInitialTasks = true
                                                emitEvent({ runId, type: 'task_update', tasks: defaultTasks })
                                            }
                                            if (isEditTool) {
                                                const nextTasks = advanceShilpi2Tasks(defaultTasks, 'editing')
                                                if (JSON.stringify(nextTasks) !== JSON.stringify(defaultTasks)) {
                                                    defaultTasks = nextTasks
                                                    emitEvent({
                                                        runId,
                                                        type: 'task_update',
                                                        tasks: defaultTasks,
                                                        note: candPath
                                                            ? `Inspected workspace context; updating ${path.basename(candPath)}.`
                                                            : 'Inspected workspace context; applying changes.',
                                                    })
                                                }
                                            } else if (isVerifyTool) {
                                                const nextTasks = advanceShilpi2Tasks(defaultTasks, 'verifying')
                                                if (JSON.stringify(nextTasks) !== JSON.stringify(defaultTasks)) {
                                                    defaultTasks = nextTasks
                                                    emitEvent({
                                                        runId,
                                                        type: 'task_update',
                                                        tasks: defaultTasks,
                                                        note: 'Executing command in terminal.',
                                                    })
                                                }
                                            }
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
                                            let anyChanged = false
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
                                        void getHooksManager().runEvent({
                                            event: 'PostToolUse',
                                            tool: part.tool,
                                            args: input || {},
                                            result: (part.state as any).title || 'completed',
                                            workspaceRoot: workspaceRoot || directory,
                                            sessionId: sessionID || runId,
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
                                            sessionId: sessionID || runId,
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

            const isTightTpm = isTightTpmProvider(modelRef?.providerID)
            const isCasualTurn =
                Boolean(payload.casualChat) &&
                !(payload.contextFiles && payload.contextFiles.length > 0) &&
                !(payload.diagnostics && payload.diagnostics.trim())
            const isContinuation = isContinuationInstruction(payload.instruction)
            const maxFileChars = isTightTpm ? 2_600 : 12_000
            const maxHistItems = isTightTpm ? 2 : 6
            const maxHistChars = isTightTpm ? 280 : 800
            const seenContextPaths = new Set<string>()
            const instructionHasProblems = /\[Active Editor \/ LSP Problems\]/i.test(payload.instruction || '')

            const contextLines: string[] = []
            if (carryoverSeed) {
                contextLines.push(`Continuation context:\n${carryoverSeed}`)
            }
            if (payload.activeFile && !isCasualTurn) {
                const activeDisplay = scratchDir ? payload.activeFile.replace(/^unsaved\//i, '') : payload.activeFile
                contextLines.push(`Active file in editor: ${activeDisplay}`)
            }
            if (!isCasualTurn && payload.diagnostics && payload.diagnostics.trim() && !instructionHasProblems) {
                const compactDiag = compactDiagnosticsForPrompt(
                    payload.diagnostics,
                    isTightTpm ? 10 : 24,
                    isTightTpm ? 750 : 2_400
                )
                if (compactDiag) {
                    contextLines.push(`Active editor / LSP Problems:\n${compactDiag}`)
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
                contextLines.push('Referenced context files:')
                for (const cf of payload.contextFiles) {
                    const normCf = normalizeSlashes(cf.path).toLowerCase()
                    seenContextPaths.add(normCf)
                    const raw = cf.content || ''
                    contextLines.push(`--- ${formatFileHeader(cf.path, raw)} ---\n${raw.slice(0, maxFileChars)}`)
                }
            }
            if (!isCasualTurn && payload.openFiles && payload.openFiles.length > 0) {
                const dirtyFiles = payload.openFiles.filter(
                    (f) => f.isDirty && !seenContextPaths.has(normalizeSlashes(f.path).toLowerCase())
                )
                if (dirtyFiles.length > 0) {
                    contextLines.push('Unsaved editor buffer contents (prefer these over disk when editing):')
                    for (const df of dirtyFiles) {
                        const targetPath = scratchDir ? df.path.replace(/^unsaved\//i, '') : df.path
                        seenContextPaths.add(normalizeSlashes(df.path).toLowerCase())
                        const raw = df.content || ''
                        contextLines.push(`--- ${formatFileHeader(targetPath, raw)} ---\n${raw.slice(0, maxFileChars)}`)
                    }
                }
                if (payload.activeFile && !(isTightTpm && !isNewOrRotatedSession && isContinuation)) {
                    const normActive = normalizeSlashes(payload.activeFile).toLowerCase()
                    const activeOpen = payload.openFiles.find(
                        (f) => normalizeSlashes(f.path).toLowerCase() === normActive
                    )
                    const alreadyAttached = seenContextPaths.has(normActive)
                    if (activeOpen && !alreadyAttached && activeOpen.content) {
                        const targetPath = scratchDir ? activeOpen.path.replace(/^unsaved\//i, '') : activeOpen.path
                        contextLines.push(
                            `Current contents of active file (${formatFileHeader(targetPath, activeOpen.content)}):\n${activeOpen.content.slice(0, maxFileChars)}`
                        )
                    }
                }
            }
            // Only inject chat history into system when starting a fresh/rotated session or non-tight-TPM providers
            if ((isNewOrRotatedSession || !isTightTpm) && payload.history && payload.history.length > 0) {
                const recent = payload.history.slice(-maxHistItems)
                contextLines.push('Recent conversation context:')
                for (const h of recent) {
                    const snippet = (h.content || '').slice(0, maxHistChars)
                    contextLines.push(`${h.role.toUpperCase()}: ${snippet}`)
                }
            }

            const parts: Array<any> = [{ type: 'text', text: payload.instruction }]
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

            if (!isCasualTurn && (isNewOrRotatedSession || !isTightTpm)) {
                const ctxBundle = getContextEngine().buildPromptContext(payload.workspaceRoot, payload.activeFile)
                if (ctxBundle.promptBlock) {
                    const trimmedBlock = isTightTpm ? ctxBundle.promptBlock.slice(0, 450).trim() : ctxBundle.promptBlock
                    if (trimmedBlock) {
                        contextLines.unshift(trimmedBlock)
                    }
                }
            }

            const baseSystem = isTightTpm
                ? 'Sutra Code runtime context below. Prefer direct edits/bash verification without re-reading unchanged files.'
                : 'You are Shilpi 2 integrated inside Sutra Code IDE with full bash/terminal and file tools. ' +
                  'For multi-step tasks, call todowrite early with 2-5 short, specific, actionable steps tailored directly to the user request (never generic boilerplate) and update step statuses live as you complete them. ' +
                  'When running multiple workflows (install/setup, tests, dev servers), you may invoke parallel bash calls or prefix `# tab: name` so Shilpi opens separate terminal tabs automatically. ' +
                  'When asked to run, start, launch, or test a project/file: check the entry file/config first, run and verify it via bash (do not make unrequested rewrites if it already runs, and stop any temporary background test process started inside bash before finishing so the port stays free). ' +
                  'Follow coding standards strictly, use complete provided file contents directly instead of redundant reads, and verify syntax cleanly (avoid unescaped backticks ` or ${...} inside JS template literal <script> blocks). ' +
                  'When solving bugs or making edits, always explain concisely in your final reply: (1) why the issue was happening, (2) how you fixed or implemented it, and (3) what checks passed.'
            const fullSystemPrompt =
                contextLines.length > 0 ? `${baseSystem}\n\n${contextLines.join('\n\n')}` : baseSystem

            emitEvent({
                runId,
                type: 'status',
                phase: 'thinking',
                text: 'Thinking',
            })

            let promptRes: any = null
            let activeSystemPrompt = fullSystemPrompt
            let overflowRetried = false
            while (true) {
                promptRes = await client.session.prompt(
                    {
                        sessionID,
                        directory,
                        model: modelRef,
                        parts,
                        system: activeSystemPrompt,
                    },
                    { signal: runState.abortController.signal }
                )

                const promptErrPre: any = promptRes?.error
                const infoErrPre: any = (promptRes?.data?.info as any)?.error
                if (!sessionErrorMessage && (promptErrPre || infoErrPre)) {
                    await new Promise((r) => setTimeout(r, 80))
                }

                const attemptCompletedWithOutput = Boolean(
                    !promptErrPre &&
                    !infoErrPre &&
                    ((promptRes?.data?.parts && promptRes.data.parts.length > 0) || hasProducedActionOrText)
                )
                const attemptErr =
                    loopAbortReason ||
                    (attemptCompletedWithOutput ? null : sessionErrorMessage) ||
                    (promptErrPre ? (promptErrPre?.data?.message || promptErrPre?.message || promptErrPre?.name || 'Shilpi 2 prompt failed') : null) ||
                    (infoErrPre ? (infoErrPre?.data?.message || infoErrPre?.message || infoErrPre?.name || 'Shilpi 2 model call failed') : null)

                const retryDecision =
                    attemptErr && !overflowRetried && !runState.cancelled && !loopAbortReason
                        ? classifyOverflowRetryability(String(attemptErr))
                        : { retryable: false, waitMs: 0 }
                if (!retryDecision.retryable) break

                overflowRetried = true
                const retryCarryover = buildCompactCarryoverPrompt({
                    instruction: payload.instruction,
                    previousSummary: prevUsageMeta?.lastSummary,
                    touchedFiles: Array.from(touchedFiles).map((p) =>
                        workspaceRoot ? normalizeSlashes(path.relative(workspaceRoot, p)) : path.basename(p)
                    ),
                    ranCommands,
                    tasks: modelControlsTodos && modelTodoSteps.length > 0 ? modelTodoSteps : defaultTasks,
                    history: payload.history,
                    maxChars: 950,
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

                sessionErrorMessage = null
                assistantMessageID = undefined
                accumulatedReasoning = ''
                lastReasoningPartId = null
                hasProducedActionOrText = false
                activeSystemPrompt = retryCarryover
                    ? `${baseSystem}\n\nContinuation context:\n${retryCarryover}`
                    : baseSystem
            }

            sseActive = false
            runState.abortController.abort()
            await eventConsumer.catch(() => undefined)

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
                ((promptRes?.data?.parts && promptRes.data.parts.length > 0) || hasProducedActionOrText)
            )
            const resolvedError =
                loopAbortReason ||
                (promptCompletedWithOutput ? null : sessionErrorMessage) ||
                (promptErrObj ? (promptErrObj?.data?.message || promptErrObj?.message || promptErrObj?.name || 'Shilpi 2 prompt failed') : null) ||
                (infoErrorObj ? (infoErrorObj?.data?.message || infoErrorObj?.message || infoErrorObj?.name || 'Shilpi 2 model call failed') : null)

            if (resolvedError) {
                sessionByWorkspace.delete(sessionKey)
                sessionUsageByKey.delete(sessionKey)
                restoreReviewDiskSnapshots()
                let errStr = String(resolvedError)
                if (/unexpected server error|session.*not found|messagedecodeerror|unknown.?error/i.test(errStr)) {
                    if (!sessionErrorMessage && recentServerLogs.length > 0) {
                        const errLines = recentServerLogs.filter((l) => /ERROR|error=|failed|ModelNotFound/i.test(l)).slice(-3)
                        if (errLines.length > 0) {
                            errStr = `${errStr} (${errLines.join(' | ').slice(0, 260)})`
                        }
                    }
                }
                const shouldFallback = Boolean(
                    payload.autoFallback &&
                    (Boolean(loopAbortReason) ||
                        isOpencodeOverflowOrRateError(errStr) ||
                        /does not support tools|tool.*not support|more system memory|insufficient memory|unexpected server error|unknown.?error|server error|model not found|provider.*error|not found|404|connect|refused|econn|enotfound|etimedout|fetch\s*failed/i.test(errStr))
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

            // Collect diffs from session.diff as well as preTurnSnapshots
            const msgId = promptRes?.data?.info?.id || assistantMessageID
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

            const changedFileRecords: Array<{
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
            }> = []
            for (const absPath of touchedFiles) {
                const matchingDiff = sessionDiffs.find((sd) => {
                    if (!sd.file) return false
                    const sdAbs = path.isAbsolute(sd.file) ? path.resolve(sd.file) : path.resolve(directory, sd.file)
                    return sdAbs.toLowerCase() === absPath.toLowerCase()
                })
                const filePayload = buildFileChangePayload(absPath, matchingDiff)
                if (!filePayload) continue

                const beforeContent = filePayload.original_content
                const existedBefore = !filePayload.is_new

                // In Review mode (askBeforeEditing), restore disk immediately so changes wait in Monaco staging!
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

                if (lastEmittedContentByPath.get(absPath) !== filePayload.new_content) {
                    lastEmittedContentByPath.set(absPath, filePayload.new_content)
                    emitEvent({
                        runId,
                        type: 'file_change',
                        file: filePayload,
                    })
                }
                changedFileRecords.push(filePayload)
            }

            // Build final response text from returned parts or streamed parts
            const returnedParts = promptRes?.data?.parts || []
            const finalTextChunks: string[] = []
            for (const p of returnedParts) {
                if (p.type === 'text' && p.text && !isOpencodeCompactionText(p.text)) {
                    finalTextChunks.push(p.text)
                }
            }
            const rawResponseText =
                finalTextChunks.join('\n').trim() ||
                Array.from(textPartsById.values()).map((v) => v.text).join('\n').trim()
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
                if (policyEval.decision === 'allow' || (policyEval.decision !== 'deny' && (runState.sessionAllowAllBash || bashApprovedInTurn))) {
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
                cost: typeof msgInfo.cost === 'number' ? msgInfo.cost : undefined,
            }
            emitEvent(finalPayload)
            await new Promise((r) => setTimeout(r, 25))

            return { ok: true, finalEvent: finalPayload }
        } catch (err: any) {
            sessionByWorkspace.delete(sessionKey)
            sessionUsageByKey.delete(sessionKey)
            restoreReviewDiskSnapshots()
            if (runState.cancelled && !loopAbortReason) {
                emitEvent({ runId, type: 'aborted', text: 'Stopped by user.' })
                return { ok: false, aborted: true }
            }
            const message = loopAbortReason || err?.message || String(err)
            if (loopAbortReason && payload.autoFallback) {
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
    })
}
