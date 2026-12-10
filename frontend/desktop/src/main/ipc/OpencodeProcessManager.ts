import { spawn, ChildProcess } from 'child_process'
import * as path from 'path'
import * as fs from 'fs'
import * as http from 'http'
import * as https from 'https'
import * as net from 'net'
import * as os from 'os'
import * as crypto from 'crypto'
import { createOpencodeClient, type OpencodeClient, type Config } from '@opencode-ai/sdk/v2/client'
import { getMcpManager } from './protocolsAndContext.ipc'
import { getSecretVault, getSecurityManager } from '../security/securityRefs'
import {
    DesktopCacheObserver,
    DesktopSessionCacheCoordinator,
    loadDesktopPromptCachingPolicy,
    resolveOpencodeProviderCacheOptions,
    sortObjectKeysDeep,
} from '../services/promptBuilder'
import {
    getTightTpmOpencodeOverrides,
    isTightTpmProvider,
} from './opencodeHelpers'
import { resolveKnownSlashProviderAlias } from './opencodeErrorHelper'

function getElectronApp(): { getAppPath?: () => string; getPath?: (name: string) => string } | null {
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const electronMod = require('electron')
        return electronMod?.app || null
    } catch {
        return null
    }
}

export const desktopCacheCoordinator = new DesktopSessionCacheCoordinator()
export const desktopCacheObserver = new DesktopCacheObserver(500, (lvl, msg) =>
    lvl === 'warn' ? console.warn(msg) : console.info(msg)
)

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
    promptCaching?: Record<string, any>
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

export interface PendingPermissionEntry {
    requestID: string
    sessionID: string
    directory: string
    isV2: boolean
    resolveDecision: (decision: 'approved' | 'denied' | 'auto_approve') => void
}

export interface ActiveRunState {
    runId: string
    directory: string
    sessionID?: string
    cancelled: boolean
    abortController: AbortController
    sessionAllowAllBash: boolean
}

export interface SessionUsageMeta {
    sessionID: string
    lastTokens: number
    turns: number
    lastFiles: string[]
    lastSummary?: string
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

export const sessionByWorkspace = new Map<string, string>()
export const sessionUsageByKey = new Map<string, SessionUsageMeta>()
export const activeRuns = new Map<string, ActiveRunState>()
export const pendingPermissions = new Map<string, PendingPermissionEntry>()

let currentSettings: OpencodeProviderSettings = { ...DEFAULT_PROVIDER_SETTINGS }
let knownOllamaModels: string[] = []
let serverProcess: ChildProcess | null = null
let serverUrl: string | null = null
let serverConfigHash: string | null = null
let serverStartPromise: Promise<string> | null = null
export const recentServerLogs: string[] = []

export function getCurrentSettings(): OpencodeProviderSettings {
    return currentSettings
}

export function setCurrentSettings(next: OpencodeProviderSettings): void {
    currentSettings = next
}

export function getServerUrl(): string | null {
    return serverUrl
}

export function isServerRunning(): boolean {
    return Boolean(serverUrl && serverProcess && !serverProcess.killed)
}

export function normalizeSlashes(p: string): string {
    return (p || '').replace(/\\/g, '/')
}

export function normalizeOpenAiBaseUrl(rawUrl: string, fallback: string): string {
    const clean = (rawUrl || fallback || '').trim().replace(/\/+$/, '')
    if (!clean) return ''
    if (/\/v1$/i.test(clean)) return clean
    return `${clean}/v1`
}

export function normalizeOllamaRootUrl(rawUrl: string): string {
    const clean = (rawUrl || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '')
    return clean.replace(/\/v1$/i, '') || 'http://127.0.0.1:11434'
}

export function parseCustomModelList(raw: string): string[] {
    return (raw || '')
        .split(/[\r\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean)
}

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

export function mergeProviderSettingsSafe(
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
    if (incoming.promptCaching && typeof incoming.promptCaching === 'object') {
        next.promptCaching = explicitReplace
            ? { ...incoming.promptCaching }
            : { ...(base.promptCaching || {}), ...incoming.promptCaching }
    }
    return next
}

export function findAgentLlmSettingsFile(): string | null {
    const candidates = [
        path.join(process.cwd(), 'agent', 'data', 'llm_settings.json'),
        path.join(process.cwd(), '..', 'agent', 'data', 'llm_settings.json'),
        path.join(__dirname, '..', '..', '..', '..', 'agent', 'data', 'llm_settings.json'),
    ]
    try {
        const electronApp = getElectronApp()
        const appPath = electronApp?.getAppPath?.()
        if (appPath) {
            candidates.push(
                path.join(appPath, 'agent', 'data', 'llm_settings.json'),
                path.join(appPath, '..', 'agent', 'data', 'llm_settings.json'),
                path.join(appPath, '..', '..', 'agent', 'data', 'llm_settings.json')
            )
        }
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

export function readAgentLlmProviderMetadata(): {
    modelsByProvider: Record<string, string[]>
    baseUrlsByProvider: Record<string, string>
    promptCachingRaw?: Record<string, any>
} {
    const modelsByProvider: Record<string, string[]> = {}
    const baseUrlsByProvider: Record<string, string> = {}
    let promptCachingRaw: Record<string, any> | undefined
    const settingsPath = findAgentLlmSettingsFile()
    if (!settingsPath) return { modelsByProvider, baseUrlsByProvider, promptCachingRaw }
    try {
        const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'))
        if (parsed && typeof parsed.prompt_caching === 'object' && parsed.prompt_caching !== null) {
            promptCachingRaw = parsed.prompt_caching
        }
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
    if (currentSettings.promptCaching && typeof currentSettings.promptCaching === 'object') {
        promptCachingRaw = { ...(promptCachingRaw || {}), ...currentSettings.promptCaching }
    }
    return { modelsByProvider, baseUrlsByProvider, promptCachingRaw }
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

export function hydrateFullSettings(settings: OpencodeProviderSettings): OpencodeProviderSettings {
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

export function resolveOpencodeBinary(): string | null {
    const exeName = process.platform === 'win32' ? 'opencode.exe' : 'opencode'
    const candidates: string[] = []

    try {
        const pkgJsonPath = require.resolve('opencode-ai/package.json')
        candidates.push(path.join(path.dirname(pkgJsonPath), 'bin', exeName))
    } catch {
        // Ignore if not resolved via node_modules
    }

    const appPath = getElectronApp()?.getAppPath?.()
    if (appPath) {
        candidates.push(path.join(appPath, 'node_modules', 'opencode-ai', 'bin', exeName))
    }

    candidates.push(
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

export async function refreshOllamaModels(ollamaRootUrl: string): Promise<string[]> {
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

export function resolveModelRef(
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

    const knownSlashAlias = resolveKnownSlashProviderAlias(raw, overrideProvider, settings)
    if (knownSlashAlias) {
        return knownSlashAlias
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

export function buildOpencodeConfig(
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
    const { modelsByProvider, baseUrlsByProvider, promptCachingRaw } = readAgentLlmProviderMetadata()
    const cachingPolicy = loadDesktopPromptCachingPolicy(promptCachingRaw)
    const cacheOpts = (pid: string, mid = ''): Record<string, any> =>
        resolveOpencodeProviderCacheOptions(pid, mid, cachingPolicy).opencodeProviderOptionsPatch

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
            options: {
                apiKey: settings.anthropicKey.trim(),
                ...cacheOpts('anthropic', reqIdFor('anthropic') || 'claude-sonnet-4-5'),
            },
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
            options: {
                apiKey: settings.openaiKey.trim(),
                ...cacheOpts('openai', reqIdFor('openai') || 'gpt-4.1'),
            },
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
            options: {
                apiKey: settings.openrouterKey.trim(),
                ...cacheOpts('openrouter', reqIdFor('openrouter') || 'anthropic/claude-sonnet-4'),
            },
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
    let mcpConfig: Record<string, any> = {}
    if (!isTightTpm) {
        try {
            mcpConfig = getMcpManager().toOpencodeMcpConfig(workspaceRoot)
        } catch {
            mcpConfig = {}
        }
    }
    const tightTpmOverrides = isTightTpm ? getTightTpmOpencodeOverrides() : null

    const rawConfig: Config = {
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
    const config: Config = sortObjectKeysDeep(rawConfig)

    const userDataRoot = getElectronApp()?.getPath?.('userData') || os.tmpdir()
    const xdgRoot = path.join(userDataRoot, 'opencode-xdg')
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

export async function isLocalServerReachable(urlStr: string, timeoutMs = 900): Promise<boolean> {
    return new Promise((resolve) => {
        try {
            const parsed = new URL(urlStr)
            const mod = parsed.protocol === 'https:' ? https : http
            const req = mod.get(
                { hostname: parsed.hostname, port: parsed.port, path: '/session', timeout: timeoutMs },
                (res) => {
                    res.resume()
                    resolve((res.statusCode || 500) < 500)
                }
            )
            req.on('error', () => resolve(false))
            req.on('timeout', () => {
                req.destroy()
                resolve(false)
            })
        } catch {
            resolve(false)
        }
    })
}

export async function ensureOpencodeServer(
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

    const processAlive = Boolean(
        serverUrl &&
        serverProcess &&
        !serverProcess.killed &&
        serverProcess.exitCode === null &&
        serverProcess.signalCode === null
    )
    if (processAlive && serverConfigHash === effConfigHash && (await isLocalServerReachable(serverUrl!))) {
        return {
            url: serverUrl!,
            client: (dir?: string) => createOpencodeClient({ baseUrl: serverUrl!, directory: dir }),
        }
    }

    if (serverProcess || serverUrl) {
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

export async function listAvailableOpencodeModels(
    partial?: Partial<OpencodeProviderSettings>
): Promise<{
    ok: boolean
    binaryFound: boolean
    models: Array<{ id: string; name: string; tag: 'local' | 'cloud'; provider: string }>
}> {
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
}

export function extractFilePathsFromPermission(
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

export function formatToolLabel(toolName: string, input: Record<string, unknown> | undefined): string {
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

export function snapshotFileIfMissing(snapshots: Map<string, string | null>, absPath: string): void {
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
