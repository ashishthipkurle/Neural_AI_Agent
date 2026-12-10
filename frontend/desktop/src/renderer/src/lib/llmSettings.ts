import type { ProviderSettingsConfig, CustomProviderEntry } from '../components/CodeEditor/codeAgentTypes';

export type LlmKind = 'local' | 'cloud';

export type LlmDriver =
    | 'ollama'
    | 'huggingface_api'
    | 'huggingface_local'
    | 'openai_compatible'
    | 'llamacpp'
    | 'openai'
    | 'anthropic'
    | 'gemini'
    | 'openrouter'
    | 'deepseek'
    | 'groq';

export type LlmRoleKey =
    | 'general'
    | 'coding'
    | 'vision'
    | 'cybersecurity'
    | 'trading'
    | 'fast';

export interface LlmProviderEntry {
    id: string;
    name: string;
    kind: LlmKind;
    driver: LlmDriver;
    enabled: boolean;
    baseUrl: string;
    apiKey: string;
    models: string[];
    isBuiltin?: boolean;
    description?: string;
}

export interface LlmRoleTarget {
    providerId: string;
    model: string;
}

export interface PromptCachingSettings {
    enabled: boolean;
    ttl_policy: '5m' | '1h' | 'auto';
    disabled_providers: string[];
    anthropic_automatic_caching: boolean;
    anthropic_pin_prefix_breakpoint: boolean;
    ollama_keep_alive: string;
    openai_prompt_cache_mode: 'auto' | 'implicit' | 'explicit';
    enable_prewarm: boolean;
    enable_keep_alive: boolean;
    prewarm_on_typing: boolean;
    compaction_token_threshold: number;
    tool_result_max_chars: number;
    low_hit_rate_threshold: number;
    max_keep_alive_cost_fraction: number;
}

export interface UnifiedLlmSettings {
    version: number;
    providers: LlmProviderEntry[];
    roles: Record<LlmRoleKey, LlmRoleTarget>;
    prompt_caching?: PromptCachingSettings;
}

export function createDefaultPromptCachingSettings(): PromptCachingSettings {
    return {
        enabled: true,
        ttl_policy: '5m',
        disabled_providers: [],
        anthropic_automatic_caching: true,
        anthropic_pin_prefix_breakpoint: true,
        ollama_keep_alive: '5m',
        openai_prompt_cache_mode: 'auto',
        enable_prewarm: false,
        enable_keep_alive: false,
        prewarm_on_typing: true,
        compaction_token_threshold: 24000,
        tool_result_max_chars: 3500,
        low_hit_rate_threshold: 0.5,
        max_keep_alive_cost_fraction: 0.5,
    };
}

export interface ConnectionTestResult {
    ok: boolean;
    message: string;
    latency_ms: number;
    models: string[];
}

import { getBackendBaseUrl, getBackendHttpPort } from './backendUrl';

export const API_BASE = 'http://127.0.0.1:8000';
export function getApiBase(): string {
    return getBackendBaseUrl();
}
export const LLM_SETTINGS_UPDATED_EVENT = 'llm:settings-updated';

export function createDefaultUnifiedLlmSettings(): UnifiedLlmSettings {
    return {
        version: 2,
        providers: [
            {
                id: 'ollama',
                name: 'Ollama (Local & Cloud)',
                kind: 'local',
                driver: 'ollama',
                enabled: true,
                baseUrl: 'http://127.0.0.1:11434',
                apiKey: '',
                models: ['qwen2.5:1.5b', 'phi3:mini', 'deepseek-coder:6.7b', 'llava:latest'],
                isBuiltin: true,
                description: 'Auto-discovers installed local Ollama models and signed-in :cloud tags.',
            },
            {
                id: 'huggingface_api',
                name: 'Hugging Face Inference API',
                kind: 'cloud',
                driver: 'huggingface_api',
                enabled: false,
                baseUrl: 'https://router.huggingface.co/v1',
                apiKey: '',
                models: [
                    'Qwen/Qwen2.5-Coder-32B-Instruct',
                    'meta-llama/Llama-3.3-70B-Instruct',
                    'deepseek-ai/DeepSeek-R1',
                    'Qwen/Qwen2.5-VL-7B-Instruct',
                ],
                isBuiltin: true,
                description: 'Cloud inference via Hugging Face Router (OpenAI-compatible /v1 API) with your HF token.',
            },
            {
                id: 'huggingface_local',
                name: 'Hugging Face Local (Transformers)',
                kind: 'local',
                driver: 'huggingface_local',
                enabled: false,
                baseUrl: 'auto',
                apiKey: '',
                models: ['Qwen/Qwen2.5-1.5B-Instruct'],
                isBuiltin: true,
                description: 'Run local Hugging Face Hub models or local directories directly with PyTorch Transformers.',
            },
            {
                id: 'lm_studio',
                name: 'LM Studio / Local /v1 Server',
                kind: 'local',
                driver: 'openai_compatible',
                enabled: false,
                baseUrl: 'http://127.0.0.1:1234/v1',
                apiKey: 'local',
                models: [],
                isBuiltin: true,
                description: 'LM Studio, llama.cpp server, vLLM, SGLang, Jan, or any local /v1 server.',
            },
            {
                id: 'llamacpp_local',
                name: 'Local GGUF File (llama.cpp)',
                kind: 'local',
                driver: 'llamacpp',
                enabled: false,
                baseUrl: '',
                apiKey: '',
                models: [],
                isBuiltin: true,
                description: 'Direct local .gguf file execution via llama-cpp-python (enter full path to .gguf).',
            },
            {
                id: 'openai',
                name: 'OpenAI',
                kind: 'cloud',
                driver: 'openai',
                enabled: false,
                baseUrl: 'https://api.openai.com/v1',
                apiKey: '',
                models: ['gpt-4o', 'gpt-4.1', 'o4-mini', 'o3-mini'],
                isBuiltin: true,
                description: 'OpenAI GPT-4o / GPT-4.1 / o-series API or compatible proxy.',
            },
            {
                id: 'anthropic',
                name: 'Anthropic Claude',
                kind: 'cloud',
                driver: 'anthropic',
                enabled: false,
                baseUrl: 'https://api.anthropic.com',
                apiKey: '',
                models: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-20250219', 'claude-3-5-haiku-20241022'],
                isBuiltin: true,
                description: 'Anthropic Claude Messages API.',
            },
            {
                id: 'gemini',
                name: 'Google Gemini',
                kind: 'cloud',
                driver: 'gemini',
                enabled: false,
                baseUrl: 'https://generativelanguage.googleapis.com',
                apiKey: '',
                models: ['gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.1-pro-preview', 'gemini-2.5-pro'],
                isBuiltin: true,
                description: 'Google Gemini AI Studio API.',
            },
            {
                id: 'openrouter',
                name: 'OpenRouter',
                kind: 'cloud',
                driver: 'openrouter',
                enabled: false,
                baseUrl: 'https://openrouter.ai/api/v1',
                apiKey: '',
                models: ['anthropic/claude-sonnet-4', 'qwen/qwen3-coder', 'google/gemini-2.5-pro'],
                isBuiltin: true,
                description: 'Unified gateway to 300+ models through OpenRouter.',
            },
            {
                id: 'deepseek',
                name: 'DeepSeek',
                kind: 'cloud',
                driver: 'deepseek',
                enabled: false,
                baseUrl: 'https://api.deepseek.com/v1',
                apiKey: '',
                models: ['deepseek-chat', 'deepseek-reasoner'],
                isBuiltin: true,
                description: 'DeepSeek V3 / R1 official API.',
            },
            {
                id: 'groq',
                name: 'Groq',
                kind: 'cloud',
                driver: 'groq',
                enabled: false,
                baseUrl: 'https://api.groq.com/openai/v1',
                apiKey: '',
                models: ['llama-3.3-70b-versatile', 'qwen-qwq-32b'],
                isBuiltin: true,
                description: 'Ultra-fast Groq LPU inference API.',
            },
        ],
        roles: {
            general: { providerId: 'ollama', model: 'qwen2.5:1.5b' },
            coding: { providerId: 'auto', model: 'auto' },
            vision: { providerId: 'ollama', model: 'llava:latest' },
            cybersecurity: { providerId: 'inherit', model: '' },
            trading: { providerId: 'inherit', model: '' },
            fast: { providerId: 'inherit', model: '' },
        },
        prompt_caching: createDefaultPromptCachingSettings(),
    };
}

export function parseModelListText(raw: string): string[] {
    return (raw || '')
        .split(/[\r\n,]+/)
        .map((s) => s.trim())
        .filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);
}

export function toOpencodeProviderSettings(unified: UnifiedLlmSettings): ProviderSettingsConfig {
    const byId = new Map(unified.providers.map((p) => [p.id, p]));
    const ollama = byId.get('ollama');
    const lmStudio = byId.get('lm_studio');
    const hfApi = byId.get('huggingface_api');

    const customProviders: CustomProviderEntry[] = unified.providers
        .filter((p) => !p.isBuiltin && p.enabled)
        .map((p) => ({
            id: p.id,
            name: p.name,
            kind: p.kind,
            driver: p.driver,
            enabled: p.enabled,
            baseUrl: p.baseUrl,
            apiKey: p.apiKey,
            models: p.models,
        }));

    return {
        ollamaUrl: ollama?.enabled !== false ? ollama?.baseUrl || 'http://127.0.0.1:11434' : '',
        customServerUrl: lmStudio?.enabled ? lmStudio.baseUrl || '' : '',
        customServerKey: lmStudio?.apiKey || 'local',
        customModels: lmStudio?.enabled ? (lmStudio.models || []).join(', ') : '',
        anthropicKey: byId.get('anthropic')?.enabled ? byId.get('anthropic')?.apiKey || '' : '',
        openaiKey: byId.get('openai')?.enabled ? byId.get('openai')?.apiKey || '' : '',
        geminiKey: byId.get('gemini')?.enabled ? byId.get('gemini')?.apiKey || '' : '',
        openrouterKey: byId.get('openrouter')?.enabled ? byId.get('openrouter')?.apiKey || '' : '',
        deepseekKey: byId.get('deepseek')?.enabled ? byId.get('deepseek')?.apiKey || '' : '',
        groqKey: byId.get('groq')?.enabled ? byId.get('groq')?.apiKey || '' : '',
        huggingfaceKey: hfApi?.enabled ? hfApi.apiKey || '' : '',
        huggingfaceModels: (hfApi?.models || []).join(', '),
        customProviders,
        promptCaching: unified.prompt_caching ? { ...unified.prompt_caching } : undefined,
    };
}

export function mergeProviderSettingsIntoUnified(
    base: UnifiedLlmSettings,
    cfg: ProviderSettingsConfig
): UnifiedLlmSettings {
    const byId = new Map(base.providers.map((p) => [p.id, { ...p }]));
    const setField = (id: string, patch: Partial<LlmProviderEntry>) => {
        const cur = byId.get(id);
        if (cur) byId.set(id, { ...cur, ...patch });
    };

    if (cfg.ollamaUrl) setField('ollama', { baseUrl: cfg.ollamaUrl, enabled: true });
    setField('lm_studio', {
        baseUrl: cfg.customServerUrl || byId.get('lm_studio')?.baseUrl || 'http://127.0.0.1:1234/v1',
        apiKey: cfg.customServerKey || 'local',
        models: parseModelListText(cfg.customModels),
        enabled: Boolean(cfg.customServerUrl?.trim()),
    });
    setField('anthropic', { apiKey: cfg.anthropicKey || '', enabled: Boolean(cfg.anthropicKey?.trim()) });
    setField('openai', { apiKey: cfg.openaiKey || '', enabled: Boolean(cfg.openaiKey?.trim()) });
    setField('gemini', { apiKey: cfg.geminiKey || '', enabled: Boolean(cfg.geminiKey?.trim()) });
    setField('openrouter', { apiKey: cfg.openrouterKey || '', enabled: Boolean(cfg.openrouterKey?.trim()) });
    setField('deepseek', { apiKey: cfg.deepseekKey || '', enabled: Boolean(cfg.deepseekKey?.trim()) });
    setField('groq', { apiKey: cfg.groqKey || '', enabled: Boolean(cfg.groqKey?.trim()) });
    setField('huggingface_api', {
        apiKey: cfg.huggingfaceKey || '',
        models: cfg.huggingfaceModels ? parseModelListText(cfg.huggingfaceModels) : byId.get('huggingface_api')?.models || [],
        enabled: Boolean(cfg.huggingfaceKey?.trim()),
    });

    const mergedList = Array.from(byId.values());
    for (const cp of cfg.customProviders || []) {
        if (!cp?.id || byId.has(cp.id)) continue;
        mergedList.push({
            id: cp.id,
            name: cp.name || cp.id,
            kind: cp.kind === 'local' ? 'local' : 'cloud',
            driver: (cp.driver as LlmDriver) || 'openai_compatible',
            enabled: Boolean(cp.enabled),
            baseUrl: cp.baseUrl || '',
            apiKey: cp.apiKey || '',
            models: Array.isArray(cp.models) ? cp.models : [],
            isBuiltin: false,
        });
    }

    return {
        ...base,
        providers: mergedList,
        prompt_caching:
            cfg.promptCaching && typeof cfg.promptCaching === 'object'
                ? { ...(base.prompt_caching || createDefaultPromptCachingSettings()), ...cfg.promptCaching }
                : base.prompt_caching,
    };
}

export async function flushProviderSettingsToBridges(
    unified: UnifiedLlmSettings,
    ocCfg?: ProviderSettingsConfig,
    explicitReplace = false
): Promise<ProviderSettingsConfig> {
    const cfg = ocCfg || toOpencodeProviderSettings(unified);
    const secBridge = (window as any)?.electronAPI?.security || (window as any)?.api?.security;

    if (secBridge?.setSecret) {
        const secretPairs: Array<[string, string | undefined]> = [
            ['provider:anthropic', cfg.anthropicKey],
            ['provider:openai', cfg.openaiKey],
            ['provider:gemini', cfg.geminiKey],
            ['provider:openrouter', cfg.openrouterKey],
            ['provider:deepseek', cfg.deepseekKey],
            ['provider:groq', cfg.groqKey],
            ['provider:huggingface_api', cfg.huggingfaceKey],
            ['provider:customServer', cfg.customServerKey],
        ];
        const tasks: Array<Promise<unknown>> = [];
        for (const [k, v] of secretPairs) {
            if (typeof v === 'string') {
                tasks.push(Promise.resolve(secBridge.setSecret({ key: k, value: v })).catch(() => undefined));
            }
        }
        for (const cp of cfg.customProviders || []) {
            if (cp?.id && typeof cp.apiKey === 'string') {
                tasks.push(Promise.resolve(secBridge.setSecret({ key: `provider:${cp.id}`, value: cp.apiKey })).catch(() => undefined));
            }
        }
        await Promise.all(tasks);
    }

    const ocBridge = (window as any)?.electronAPI?.opencode || (window as any)?.api?.opencode;
    if (ocBridge?.setConfig) {
        await Promise.resolve(
            ocBridge.setConfig(explicitReplace ? { ...cfg, __explicitReplace: true } : cfg)
        ).catch(() => undefined);
    }
    return cfg;
}

export function syncProviderSettingsToFrontend(
    unified: UnifiedLlmSettings,
    explicitReplace = false
): ProviderSettingsConfig {
    const ocCfg = toOpencodeProviderSettings(unified);
    const secBridge = (window as any)?.electronAPI?.security || (window as any)?.api?.security;

    void flushProviderSettingsToBridges(unified, ocCfg, explicitReplace);

    const sanitizedForStorage: ProviderSettingsConfig = secBridge?.setSecret
        ? {
              ...ocCfg,
              anthropicKey: '',
              openaiKey: '',
              geminiKey: '',
              openrouterKey: '',
              deepseekKey: '',
              groqKey: '',
              huggingfaceKey: '',
              customServerKey: '',
              customProviders: (ocCfg.customProviders || []).map((cp) => ({ ...cp, apiKey: '' })),
          }
        : ocCfg;

    try {
        localStorage.setItem('codeAgent_provider_settings', JSON.stringify(sanitizedForStorage));
    } catch {
        // ignore storage quota failure
    }
    window.dispatchEvent(
        new CustomEvent(LLM_SETTINGS_UPDATED_EVENT, {
            detail: { unified, opencode: ocCfg },
        })
    );
    return ocCfg;
}

export async function fetchUnifiedLlmSettings(): Promise<UnifiedLlmSettings> {
    const fallback = createDefaultUnifiedLlmSettings();
    const secBridge = (window as any)?.electronAPI?.security || (window as any)?.api?.security;
    const applyVaultSecrets = async (cfg: UnifiedLlmSettings): Promise<UnifiedLlmSettings> => {
        if (!secBridge?.getAllSecrets) return cfg;
        try {
            const vaultMap = await secBridge.getAllSecrets();
            if (!vaultMap || typeof vaultMap !== 'object') return cfg;
            return {
                ...cfg,
                providers: cfg.providers.map((p) => {
                    const secVal = vaultMap[`provider:${p.id}`];
                    if (!p.apiKey && typeof secVal === 'string' && secVal.trim()) {
                        return { ...p, apiKey: secVal.trim(), enabled: true };
                    }
                    return p;
                }),
            };
        } catch {
            return cfg;
        }
    };

    try {
        const res = await fetch(`${getApiBase()}/api/settings/llm`, { signal: AbortSignal.timeout(3500) });
        if (res.ok) {
            const data = await res.json();
            if (data?.settings && Array.isArray(data.settings.providers)) {
                return applyVaultSecrets({
                    ...fallback,
                    ...data.settings,
                    roles: { ...fallback.roles, ...(data.settings.roles || {}) },
                    prompt_caching: {
                        ...createDefaultPromptCachingSettings(),
                        ...(data.settings.prompt_caching || {}),
                    },
                });
            }
        }
    } catch {
        // Offline / initializing fallback using localStorage mirror if present
    }
    try {
        const raw = localStorage.getItem('codeAgent_provider_settings');
        if (raw) {
            return applyVaultSecrets(mergeProviderSettingsIntoUnified(fallback, JSON.parse(raw)));
        }
    } catch {
        // ignore
    }
    return applyVaultSecrets(fallback);
}

export async function saveUnifiedLlmSettings(
    settings: UnifiedLlmSettings
): Promise<{ ok: boolean; settings: UnifiedLlmSettings; error?: string }> {
    const ocCfg = syncProviderSettingsToFrontend(settings, true);
    await flushProviderSettingsToBridges(settings, ocCfg, true);
    try {
        const res = await fetch(`${getApiBase()}/api/settings/llm`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(settings),
        });
        const data = await res.json().catch(() => null);
        if (res.ok && data?.ok && data?.settings) {
            const finalOc = syncProviderSettingsToFrontend(data.settings, true);
            await flushProviderSettingsToBridges(data.settings, finalOc, true);
            return { ok: true, settings: data.settings };
        }
        return {
            ok: false,
            settings,
            error: data?.detail || `Server returned ${res.status}`,
        };
    } catch (err: any) {
        return {
            ok: false,
            settings: mergeProviderSettingsIntoUnified(settings, ocCfg),
            error: err?.message || 'Backend API server is offline (saved locally for Shilpi 2).',
        };
    }
}

export async function testLlmProviderConnection(provider: LlmProviderEntry): Promise<ConnectionTestResult> {
    try {
        const res = await fetch(`${getApiBase()}/api/settings/llm/test`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(provider),
        });
        const data = await res.json().catch(() => null);
        if (data && typeof data.ok === 'boolean') {
            return data as ConnectionTestResult;
        }
        return { ok: false, message: `Unexpected server response (${res.status})`, latency_ms: 0, models: [] };
    } catch (err: any) {
        return { ok: false, message: err?.message || `Cannot reach backend server on port ${getBackendHttpPort()}.`, latency_ms: 0, models: [] };
    }
}

export async function pullOllamaModelTag(
    model: string,
    baseUrl?: string
): Promise<{ ok: boolean; message: string }> {
    try {
        const res = await fetch(`${getApiBase()}/api/settings/llm/pull`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, baseUrl }),
        });
        const data = await res.json().catch(() => null);
        return {
            ok: Boolean(data?.ok),
            message: String(data?.message || data?.detail || `HTTP ${res.status}`),
        };
    } catch (err: any) {
        return { ok: false, message: err?.message || 'Pull failed' };
    }
}
