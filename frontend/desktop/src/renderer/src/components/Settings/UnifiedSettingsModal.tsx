import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
    X,
    Sliders,
    Cpu,
    Cloud,
    HardDrive,
    Plus,
    Trash2,
    Check,
    Eye,
    EyeOff,
    RefreshCw,
    Download,
    Zap,
    AlertCircle,
    CheckCircle2,
    Moon,
    Sun,
    ShieldCheck,
    Sparkles,
    Plug,
    BookOpen,
    Shield,
    Blocks,
    Clock,
    Wifi,
    FolderSync,
    ExternalLink,
    RotateCcw,
    ChevronDown,
    ChevronRight,
    Mic,
    Upload,
    Copy,
} from 'lucide-react';
import { ProtocolsTab, ContextTab } from './ProtocolsContextTabs';
import { SecurityTab } from './SecurityTab';
import { ModelCompanyIcon } from '../CodeEditor/ModelCompanyIcon';
import { PluginsRegistryTab } from './PluginsRegistryTab';
import { AutomationTab } from './AutomationTab';
import { RemoteControlTab } from './RemoteControlTab';
import { MigrateTab } from './MigrateTab';
import { backendUrl } from '../../lib/backendUrl';
import {
    type AccessibilityPrefs,
    DEFAULT_KEYBINDINGS,
    type KeybindingCommandId,
    LOCALE_LABELS,
    type ProfilesStoreState,
    type SupportedLocale,
    WORKBENCH_PREFS_EVENT,
    applyAccessibilityToDocument,
    deleteCustomProfile,
    eventToShortcutCombo,
    exportProfileBundle,
    getActiveProfile,
    getEffectiveShortcut,
    importProfileBundle,
    loadProfilesState,
    mapVsCodeKeybindingsToShilpi,
    normalizeShortcutCombo,
    saveProfilesState,
    switchActiveProfile,
    upsertCustomProfile,
} from '../../lib/workbenchPrefs';
import type { ThemeMode } from '../../theme/tokens';
import type { AgentEngineMode, ModelOption } from '../CodeEditor/codeAgentTypes';
import {
    API_BASE,
    type ConnectionTestResult,
    type LlmDriver,
    type LlmProviderEntry,
    type LlmRoleKey,
    type PromptCachingSettings,
    type UnifiedLlmSettings,
    createDefaultPromptCachingSettings,
    createDefaultUnifiedLlmSettings,
    fetchUnifiedLlmSettings,
    parseModelListText,
    pullOllamaModelTag,
    saveUnifiedLlmSettings,
    testLlmProviderConnection,
} from '../../lib/llmSettings';

export type SettingsTabId = 'routing' | 'local' | 'cloud' | 'custom' | 'workspace' | 'protocols' | 'context' | 'plugins' | 'automation' | 'remote' | 'migrate' | 'security';

export interface WorkspaceEditorSettingsProps {
    themeMode: ThemeMode;
    onSelectTheme: (mode: ThemeMode) => void;
    fontSize: number;
    onChangeFontSize: (size: number) => void;
    tabSize: number;
    onChangeTabSize: (size: number) => void;
    minimap: boolean;
    onToggleMinimap: () => void;
    askBeforeEditing: boolean;
    onToggleAskBeforeEditing: () => void;
    agentEngine?: AgentEngineMode;
    onChangeAgentEngine?: (engine: AgentEngineMode) => void;
}

interface UnifiedSettingsModalProps {
    open: boolean;
    onClose: () => void;
    initialTab?: SettingsTabId;
    darkMode?: boolean;
    workspaceRoot?: string | null;
    workspaceProps?: WorkspaceEditorSettingsProps;
    onSaved?: (settings: UnifiedLlmSettings) => void;
    onProtocolsOrContextChanged?: () => void;
}

const ROLE_DESCRIPTIONS: Array<{
    key: LlmRoleKey;
    title: string;
    subtitle: string;
    allowAuto?: boolean;
    allowInherit?: boolean;
}> = [
    {
        key: 'general',
        title: 'Indra — General, Voice, Vani, Vayu & Setu',
        subtitle: 'Primary assistant brain used across Home chat/voice, Content Creator, Workflows & Computer Control.',
    },
    {
        key: 'coding',
        title: 'Shilpi — Coding Agent & Inline Copilot',
        subtitle: 'Powers code editing, refactoring, debugging, and autocomplete.',
        allowAuto: true,
    },
    {
        key: 'vision',
        title: 'Vision — Charts, Screen & Camera Analysis',
        subtitle: 'Used for chart screenshots, live camera frames, and screen inspection.',
    },
    {
        key: 'cybersecurity',
        title: 'Vajra (Phantom) — Cybersecurity Operations',
        subtitle: 'Optional dedicated model for security queries, or inherit General.',
        allowInherit: true,
    },
    {
        key: 'trading',
        title: 'Kubera — Trading Copilot & Pre-Trade Review',
        subtitle: 'Optional dedicated model for market analysis, or inherit General.',
        allowInherit: true,
    },
    {
        key: 'fast',
        title: 'Fast Utility — Chat Titles & Quick Summaries',
        subtitle: 'Lightweight model for instant session naming and background helpers.',
        allowInherit: true,
    },
];

const CUSTOM_PROVIDER_TEMPLATES: Array<{
    label: string;
    name: string;
    kind: 'local' | 'cloud';
    driver: LlmDriver;
    baseUrl: string;
    models: string[];
}> = [
    {
        label: 'Together AI',
        name: 'Together AI',
        kind: 'cloud',
        driver: 'openai_compatible',
        baseUrl: 'https://api.together.xyz/v1',
        models: ['Qwen/Qwen2.5-Coder-32B-Instruct', 'meta-llama/Llama-3.3-70B-Instruct-Turbo'],
    },
    {
        label: 'Mistral AI',
        name: 'Mistral AI',
        kind: 'cloud',
        driver: 'openai_compatible',
        baseUrl: 'https://api.mistral.ai/v1',
        models: ['codestral-latest', 'mistral-large-latest'],
    },
    {
        label: 'xAI Grok',
        name: 'xAI Grok',
        kind: 'cloud',
        driver: 'openai_compatible',
        baseUrl: 'https://api.x.ai/v1',
        models: ['grok-3-mini', 'grok-3'],
    },
    {
        label: 'Local vLLM / SGLang',
        name: 'Local vLLM Server',
        kind: 'local',
        driver: 'openai_compatible',
        baseUrl: 'http://127.0.0.1:8001/v1',
        models: [],
    },
    {
        label: 'Custom Ollama Host',
        name: 'Remote Ollama GPU',
        kind: 'local',
        driver: 'ollama',
        baseUrl: 'http://192.168.1.50:11434',
        models: [],
    },
];

const LOCAL_SERVER_PRESETS = [
    { label: 'LM Studio', url: 'http://127.0.0.1:1234/v1' },
    { label: 'llama.cpp server', url: 'http://127.0.0.1:8080/v1' },
    { label: 'vLLM', url: 'http://127.0.0.1:8001/v1' },
    { label: 'SGLang', url: 'http://127.0.0.1:30000/v1' },
    { label: 'Jan', url: 'http://127.0.0.1:1337/v1' },
];

const HF_SUGGESTED_MODELS = [
    'Qwen/Qwen2.5-Coder-32B-Instruct',
    'meta-llama/Llama-3.3-70B-Instruct',
    'deepseek-ai/DeepSeek-R1',
    'Qwen/Qwen2.5-VL-7B-Instruct',
];

const BUILTIN_CLOUD_UX_META: Record<
    string,
    { defaultUrl: string; keyPortalUrl: string; keyPortalLabel: string; hint: string }
> = {
    openai: {
        defaultUrl: 'https://api.openai.com/v1',
        keyPortalUrl: 'https://platform.openai.com/api-keys',
        keyPortalLabel: 'Get OpenAI Key',
        hint: 'Official endpoint & starter models are pre-filled — paste your API key and click Test & Fetch.',
    },
    anthropic: {
        defaultUrl: 'https://api.anthropic.com',
        keyPortalUrl: 'https://console.anthropic.com/settings/keys',
        keyPortalLabel: 'Get Anthropic Key',
        hint: 'Official endpoint & starter models are pre-filled — paste your API key and click Test & Fetch.',
    },
    gemini: {
        defaultUrl: 'https://generativelanguage.googleapis.com',
        keyPortalUrl: 'https://aistudio.google.com/api-keys',
        keyPortalLabel: 'Get Gemini Key',
        hint: 'Google AI Studio only gives your API key — Sutra already fills the endpoint and starter models.',
    },
    openrouter: {
        defaultUrl: 'https://openrouter.ai/api/v1',
        keyPortalUrl: 'https://openrouter.ai/keys',
        keyPortalLabel: 'Get OpenRouter Key',
        hint: 'Endpoint & starter models are pre-filled — paste your API key and click Test & Fetch.',
    },
    deepseek: {
        defaultUrl: 'https://api.deepseek.com/v1',
        keyPortalUrl: 'https://platform.deepseek.com/api_keys',
        keyPortalLabel: 'Get DeepSeek Key',
        hint: 'Endpoint & starter models are pre-filled — paste your API key and click Test & Fetch.',
    },
    groq: {
        defaultUrl: 'https://api.groq.com/openai/v1',
        keyPortalUrl: 'https://console.groq.com/keys',
        keyPortalLabel: 'Get Groq Key',
        hint: 'Endpoint & starter models are pre-filled — paste your API key and click Test & Fetch.',
    },
    huggingface_api: {
        defaultUrl: 'https://router.huggingface.co/v1',
        keyPortalUrl: 'https://huggingface.co/settings/tokens',
        keyPortalLabel: 'Get HF Token',
        hint: 'Endpoint & starter models are pre-filled — paste your Hugging Face token and click Test & Fetch.',
    },
};

export const UnifiedSettingsModal: React.FC<UnifiedSettingsModalProps> = ({
    open,
    onClose,
    initialTab = 'routing',
    darkMode = false,
    workspaceRoot,
    workspaceProps,
    onSaved,
    onProtocolsOrContextChanged,
}) => {
    const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);
    const [settings, setSettings] = useState<UnifiedLlmSettings>(() => createDefaultUnifiedLlmSettings());
    const [discoveredModels, setDiscoveredModels] = useState<ModelOption[]>([]);
    const [loadingInit, setLoadingInit] = useState(false);
    const [saving, setSaving] = useState(false);
    const [saveStatus, setSaveStatus] = useState<{ ok: boolean; msg: string } | null>(null);
    const [showSecrets, setShowSecrets] = useState(false);
    const [testResults, setTestResults] = useState<Record<string, ConnectionTestResult & { testing?: boolean }>>({});
    const [expandedProxyUrlIds, setExpandedProxyUrlIds] = useState<Record<string, boolean>>({});
    const [pullTag, setPullTag] = useState('');
    const [pullStatus, setPullStatus] = useState<{ loading: boolean; msg: string; ok?: boolean } | null>(null);

    // Custom provider draft state
    const [draftName, setDraftName] = useState('');
    const [draftKind, setDraftKind] = useState<'local' | 'cloud'>('cloud');
    const [draftDriver, setDraftDriver] = useState<LlmDriver>('openai_compatible');
    const [draftUrl, setDraftUrl] = useState('');
    const [draftKey, setDraftKey] = useState('');
    const [draftModelsText, setDraftModelsText] = useState('');
    const [draftError, setDraftError] = useState('');
    const [profilesState, setProfilesState] = useState<ProfilesStoreState>(() => loadProfilesState());
    const [newProfileName, setNewProfileName] = useState('');
    const [profileJsonNotice, setProfileJsonNotice] = useState<string | null>(null);
    const [showImportProfileBox, setShowImportProfileBox] = useState(false);
    const [importProfileJson, setImportProfileJson] = useState('');
    const [capturingCmdId, setCapturingCmdId] = useState<KeybindingCommandId | null>(null);
    const [cacheCostReportPreview, setCacheCostReportPreview] = useState<string | null>(null);
    const [loadingCacheReport, setLoadingCacheReport] = useState(false);
    const [voiceLang, setVoiceLang] = useState<string>(() => {
        try { return window.localStorage.getItem('sutra_voice_language') || 'auto'; } catch { return 'auto'; }
    });
    const [whisperModel, setWhisperModel] = useState<string>(() => {
        try { return window.localStorage.getItem('sutra_voice_stt_model') || 'base'; } catch { return 'base'; }
    });
    const [whisperTask, setWhisperTask] = useState<'transcribe' | 'translate'>(() => {
        try {
            return window.localStorage.getItem('sutra_voice_stt_task') === 'translate' ? 'translate' : 'transcribe';
        } catch {
            return 'transcribe';
        }
    });
    const [whisperRuntime, setWhisperRuntime] = useState<{
        loadedModel: string;
        device: string;
        available: boolean;
        switching: boolean;
        error: string | null;
    }>({ loadedModel: '', device: 'cpu', available: false, switching: false, error: null });
    const [sttAudioResult, setSttAudioResult] = useState<{
        loading: boolean;
        text: string;
        language?: string;
        duration?: number;
        error?: string;
        copied?: boolean;
    } | null>(null);

    const activeProfile = useMemo(() => getActiveProfile(profilesState), [profilesState]);

    useEffect(() => {
        const handleSync = () => {
            setProfilesState(loadProfilesState());
        };
        window.addEventListener(WORKBENCH_PREFS_EVENT, handleSync);
        return () => window.removeEventListener(WORKBENCH_PREFS_EVENT, handleSync);
    }, []);

    const updateActiveProfileSettings = (
        updater: (prev: typeof activeProfile.settings) => typeof activeProfile.settings
    ) => {
        const updatedSettings = updater(activeProfile.settings);
        const nextState: ProfilesStoreState = {
            ...profilesState,
            profiles: profilesState.profiles.map((p) =>
                p.id === activeProfile.id ? { ...p, updatedAt: Date.now(), settings: updatedSettings } : p
            ),
        };
        setProfilesState(nextState);
        saveProfilesState(nextState);
        applyAccessibilityToDocument(updatedSettings.accessibility, updatedSettings.locale);
    };

    useEffect(() => {
        if (!open) return;
        setActiveTab(initialTab);
        setSaveStatus(null);
        setTestResults({});
        setPullStatus(null);
        let cancelled = false;

        const loadAll = async () => {
            setLoadingInit(true);
            try {
                const [loaded, modelsRes, voiceRes] = await Promise.all([
                    fetchUnifiedLlmSettings(),
                    fetch(`${API_BASE}/api/coding/models`, { signal: AbortSignal.timeout(3000) })
                        .then((r) => (r.ok ? r.json() : null))
                        .catch(() => null),
                    fetch(backendUrl('/api/voice/status'), { signal: AbortSignal.timeout(2500) })
                        .then((r) => (r.ok ? r.json() : null))
                        .catch(() => null),
                ]);
                if (cancelled) return;
                setSettings(loaded);
                if (modelsRes && Array.isArray(modelsRes.models)) {
                    setDiscoveredModels(modelsRes.models);
                }
                if (voiceRes) {
                    if (voiceRes.language) {
                        setVoiceLang(String(voiceRes.language));
                        try { window.localStorage.setItem('sutra_voice_language', String(voiceRes.language)); } catch {}
                    }
                    if (voiceRes.stt_model) {
                        setWhisperModel(String(voiceRes.stt_model));
                        try { window.localStorage.setItem('sutra_voice_stt_model', String(voiceRes.stt_model)); } catch {}
                    }
                    if (voiceRes.stt_task === 'translate' || voiceRes.stt_task === 'transcribe') {
                        setWhisperTask(voiceRes.stt_task);
                        try { window.localStorage.setItem('sutra_voice_stt_task', voiceRes.stt_task); } catch {}
                    }
                    setWhisperRuntime({
                        loadedModel: String(voiceRes.stt_model || ''),
                        device: String(voiceRes.stt_device || 'cpu'),
                        available: Boolean(voiceRes.stt_available),
                        switching: false,
                        error: null,
                    });
                }
            } finally {
                if (!cancelled) setLoadingInit(false);
            }
        };
        void loadAll();
        return () => {
            cancelled = true;
        };
    }, [open, initialTab]);

    useEffect(() => {
        if (!open) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [open, onClose]);

    const updateVoiceConfigRemote = async (patch: { language?: string; stt_model?: string; stt_task?: 'transcribe' | 'translate' }) => {
        if (patch.language !== undefined) {
            setVoiceLang(patch.language);
            try { window.localStorage.setItem('sutra_voice_language', patch.language); } catch {}
        }
        if (patch.stt_model !== undefined) {
            setWhisperModel(patch.stt_model);
            try { window.localStorage.setItem('sutra_voice_stt_model', patch.stt_model); } catch {}
            setWhisperRuntime((prev) => ({ ...prev, switching: true, error: null }));
        }
        if (patch.stt_task !== undefined) {
            setWhisperTask(patch.stt_task);
            try { window.localStorage.setItem('sutra_voice_stt_task', patch.stt_task); } catch {}
        }
        try {
            const res = await fetch(backendUrl('/api/voice/config'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(patch),
            });
            const data = await res.json().catch(() => ({}));
            if (patch.stt_model !== undefined) {
                setWhisperRuntime({
                    loadedModel: String(data?.stt_model || patch.stt_model),
                    device: String(data?.stt_device || 'cpu'),
                    available: res.ok && data?.model_switched !== false,
                    switching: false,
                    error: data?.model_error ? String(data.model_error) : (!res.ok ? String(data?.detail || 'Backend offline') : null),
                });
            }
        } catch (err: any) {
            if (patch.stt_model !== undefined) {
                setWhisperRuntime((prev) => ({
                    ...prev,
                    switching: false,
                    error: String(err?.message || 'Backend offline (saved for next start)'),
                }));
            }
        }
    };

    const handleTranscribeAudioFile = (file: File) => {
        setSttAudioResult({ loading: true, text: '' });
        const reader = new FileReader();
        reader.onload = async (ev) => {
            try {
                const dataUrl = String(ev.target?.result || '');
                const res = await fetch(backendUrl('/api/voice/transcribe'), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        audio_base64: dataUrl,
                        filename: file.name,
                        language: voiceLang,
                        task: whisperTask,
                    }),
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                    setSttAudioResult({ loading: false, text: '', error: String(data?.detail || 'Transcription failed') });
                    return;
                }
                setSttAudioResult({
                    loading: false,
                    text: String(data?.text || ''),
                    language: data?.language ? String(data.language) : undefined,
                    duration: typeof data?.duration === 'number' ? data.duration : undefined,
                });
            } catch (err: any) {
                setSttAudioResult({ loading: false, text: '', error: String(err?.message || 'Backend unreachable') });
            }
        };
        reader.readAsDataURL(file);
    };

    const updateProvider = (id: string, patch: Partial<LlmProviderEntry>) => {
        setSettings((prev) => ({
            ...prev,
            providers: prev.providers.map((p) => (p.id === id ? { ...p, ...patch } : p)),
        }));
    };

    const removeCustomProvider = (id: string) => {
        setSettings((prev) => ({
            ...prev,
            providers: prev.providers.filter((p) => p.id !== id || p.isBuiltin),
        }));
    };

    const updateRole = (roleKey: LlmRoleKey, providerId: string, model: string) => {
        setSettings((prev) => ({
            ...prev,
            roles: {
                ...prev.roles,
                [roleKey]: { providerId, model },
            },
        }));
    };

    const effectivePromptCaching = useMemo<PromptCachingSettings>(
        () => ({
            ...createDefaultPromptCachingSettings(),
            ...(settings.prompt_caching || {}),
        }),
        [settings.prompt_caching]
    );

    const updatePromptCaching = (patch: Partial<PromptCachingSettings>) => {
        setSettings((prev) => ({
            ...prev,
            prompt_caching: {
                ...createDefaultPromptCachingSettings(),
                ...(prev.prompt_caching || {}),
                ...patch,
            },
        }));
    };

    const handlePreviewCostReport = async () => {
        setLoadingCacheReport(true);
        const sections: string[] = [];
        try {
            const oc = (window as any)?.electronAPI?.opencode || (window as any)?.api?.opencode;
            if (oc?.cacheMetrics) {
                const desk = await oc.cacheMetrics({ limit: 15 });
                if (desk?.markdown) sections.push(desk.markdown);
            }
        } catch {
            // ignore
        }
        try {
            const resp = await fetch(`${API_BASE}/api/llm/cache-report?limit=15`, {
                signal: AbortSignal.timeout(3500),
            });
            if (resp.ok) {
                const py = await resp.json();
                if (py?.markdown) sections.push(py.markdown);
            }
        } catch {
            // ignore when backend offline
        }
        setCacheCostReportPreview(
            sections.length > 0
                ? sections.join('\n\n')
                : 'No runtime cache telemetry recorded yet in this process.'
        );
        setLoadingCacheReport(false);
    };

    const handleTestProvider = async (provider: LlmProviderEntry) => {
        setTestResults((prev) => ({
            ...prev,
            [provider.id]: { ok: false, message: 'Testing...', latency_ms: 0, models: [], testing: true },
        }));
        const res = await testLlmProviderConnection(provider);
        setTestResults((prev) => ({ ...prev, [provider.id]: { ...res, testing: false } }));

        if (res.ok && res.models && res.models.length > 0) {
            setSettings((prev) => ({
                ...prev,
                providers: prev.providers.map((p) => {
                    if (p.id !== provider.id) return p;
                    const merged = Array.from(new Set([...(p.models || []), ...res.models]));
                    return { ...p, enabled: true, models: merged };
                }),
            }));
        }
    };

    const handlePullOllama = async () => {
        const tag = pullTag.trim();
        if (!tag) return;
        const ollamaProv = settings.providers.find((p) => p.id === 'ollama');
        setPullStatus({ loading: true, msg: `Pulling ${tag} from Ollama registry (this may take a few minutes)...` });
        const res = await pullOllamaModelTag(tag, ollamaProv?.baseUrl);
        setPullStatus({ loading: false, ok: res.ok, msg: res.message });
        if (res.ok && ollamaProv) {
            await handleTestProvider(ollamaProv);
            setPullTag('');
        }
    };

    const handleAddCustomProvider = (e: React.FormEvent) => {
        e.preventDefault();
        setDraftError('');
        const name = draftName.trim();
        if (!name) {
            setDraftError('Provider name is required.');
            return;
        }
        const slugBase = name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '') || 'custom';
        const existingIds = new Set(settings.providers.map((p) => p.id));
        let pid = `custom_${slugBase}`;
        let idx = 2;
        while (existingIds.has(pid)) {
            pid = `custom_${slugBase}_${idx++}`;
        }
        const models = parseModelListText(draftModelsText);
        const newEntry: LlmProviderEntry = {
            id: pid,
            name,
            kind: draftKind,
            driver: draftDriver,
            enabled: true,
            baseUrl: draftUrl.trim(),
            apiKey: draftKey.trim(),
            models,
            isBuiltin: false,
            description: `User-added ${draftKind} provider (${draftDriver})`,
        };
        setSettings((prev) => ({
            ...prev,
            providers: [...prev.providers, newEntry],
        }));
        setDraftName('');
        setDraftUrl('');
        setDraftKey('');
        setDraftModelsText('');
    };

    const handleSave = async (closeAfter = false) => {
        setSaving(true);
        setSaveStatus(null);
        const res = await saveUnifiedLlmSettings(settings);
        setSaving(false);
        setSettings(res.settings);
        onSaved?.(res.settings);
        if (res.ok) {
            setSaveStatus({ ok: true, msg: 'Saved & applied live to all agents (no restart needed).' });
            if (closeAfter) onClose();
        } else {
            setSaveStatus({ ok: false, msg: res.error || 'Could not reach backend; saved locally.' });
        }
    };

    // Build unified model options per provider for Role Routing dropdowns
    const availableModelsByProvider = useMemo(() => {
        const map = new Map<string, string[]>();
        for (const p of settings.providers) {
            const list = [...(p.models || [])];
            for (const dm of discoveredModels) {
                if ((dm.provider || 'ollama') === p.id) {
                    const bare = dm.id.startsWith(`${p.id}:`) ? dm.id.slice(p.id.length + 1) : dm.id;
                    if (bare && !list.includes(bare)) list.push(bare);
                }
            }
            map.set(p.id, list);
        }
        return map;
    }, [settings.providers, discoveredModels]);

    const localProviders = settings.providers.filter((p) => p.kind === 'local');
    const cloudProviders = settings.providers.filter((p) => p.kind === 'cloud');
    const customProviders = settings.providers.filter((p) => !p.isBuiltin);

    if (!open) return null;

    const effectiveDark = workspaceProps
        ? workspaceProps.themeMode === 'dark'
        : darkMode || (typeof document !== 'undefined' && document.documentElement.classList.contains('dark'));

    const tabs: Array<{ id: SettingsTabId; label: string; icon: React.ReactNode }> = [
        { id: 'routing', label: 'Agent Routing', icon: <Sparkles size={13} /> },
        { id: 'local', label: 'Local LLMs', icon: <HardDrive size={13} /> },
        { id: 'cloud', label: 'Cloud & HF APIs', icon: <Cloud size={13} /> },
        { id: 'custom', label: `Custom (${customProviders.length})`, icon: <Plus size={13} /> },
        { id: 'protocols', label: 'Protocols', icon: <Plug size={13} /> },
        { id: 'context', label: 'Context & Memory', icon: <BookOpen size={13} /> },
        { id: 'plugins', label: 'Plugins & Hooks', icon: <Blocks size={13} /> },
        { id: 'automation', label: 'Schedules', icon: <Clock size={13} /> },
        { id: 'remote', label: 'Remote & CLI', icon: <Wifi size={13} /> },
        { id: 'migrate', label: 'Migrate & Parity', icon: <FolderSync size={13} /> },
        { id: 'security', label: 'Security', icon: <Shield size={13} /> },
        { id: 'workspace', label: workspaceProps ? 'Editor & Profiles' : 'Profiles & Keys', icon: <Sliders size={13} /> },
    ];

    const inputCls =
        'w-full px-2.5 py-1.5 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.10)] bg-white dark:bg-[#1a1829] text-[#16151f] dark:text-[#f3f2f8] font-mono text-[11.5px] focus:outline-none focus:border-[#7c5cff]';

    const renderProviderCard = (p: LlmProviderEntry) => {
        const testState = testResults[p.id];
        const isOllama = p.driver === 'ollama';
        const isHfApi = p.driver === 'huggingface_api';
        const isHfLocal = p.driver === 'huggingface_local';
        const isGguf = p.driver === 'llamacpp';
        const cloudMeta = p.kind === 'cloud' && p.isBuiltin ? BUILTIN_CLOUD_UX_META[p.id] : undefined;
        const normalizedUrl = (p.baseUrl || '').trim().replace(/\/+$/, '');
        const hasCustomCloudUrl = Boolean(
            cloudMeta && normalizedUrl && normalizedUrl.toLowerCase() !== cloudMeta.defaultUrl.toLowerCase()
        );
        const showUrl = !cloudMeta || Boolean(expandedProxyUrlIds[p.id]) || hasCustomCloudUrl;
        const hasGeminiVersionSuffix = p.driver === 'gemini' && /\/v1(?:beta)?$/i.test(normalizedUrl);
        const urlLabel = isGguf
            ? 'Local .gguf File Path'
            : isHfLocal
              ? 'Device (auto / cuda / cpu)'
              : isOllama || p.driver === 'openai_compatible'
                ? 'Base URL'
                : 'Base URL / Proxy Endpoint';
        const showKey = !isOllama && !isGguf;

        return (
            <div
                key={p.id}
                className={`rounded-2xl border p-4 transition-all ${
                    p.enabled
                        ? 'border-[#7c5cff]/40 bg-white dark:bg-[#191826] shadow-xs'
                        : 'border-[rgba(22,21,40,0.09)] dark:border-[rgba(255,255,255,0.08)] bg-black/[0.015] dark:bg-white/[0.02] opacity-85'
                }`}
            >
                <div className="flex items-start justify-between gap-3 mb-3">
                    <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                            <ModelCompanyIcon providerKey={p.id} label={p.name} size={13} withBadge />
                            <span className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8]">{p.name}</span>
                            <span
                                className={`text-[10px] font-mono px-1.5 py-0.5 rounded-md ${
                                    p.kind === 'local'
                                        ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                        : 'bg-indigo-500/12 text-indigo-700 dark:text-indigo-300'
                                }`}
                            >
                                {p.kind === 'local' ? 'LOCAL' : 'CLOUD API'} · {p.driver}
                            </span>
                            {!p.isBuiltin && (
                                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300">
                                    CUSTOM
                                </span>
                            )}
                        </div>
                        {p.description && (
                            <p className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0] mt-0.5">{p.description}</p>
                        )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                        <button
                            type="button"
                            onClick={() => void handleTestProvider(p)}
                            disabled={Boolean(testState?.testing)}
                            className="px-2.5 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] hover:border-[#7c5cff] hover:text-[#5838d6] dark:hover:text-[#a78bfa] flex items-center gap-1 transition-colors disabled:opacity-50"
                        >
                            {testState?.testing ? (
                                <RefreshCw size={11} className="animate-spin" />
                            ) : (
                                <Zap size={11} className="text-[#7c5cff]" />
                            )}
                            <span>{isHfLocal || isGguf ? 'Test' : 'Test & Fetch'}</span>
                        </button>

                        {!p.isBuiltin && (
                            <button
                                type="button"
                                onClick={() => removeCustomProvider(p.id)}
                                title="Delete custom provider"
                                className="p-1.5 rounded-lg text-[#6d6b80] hover:text-rose-600 hover:bg-rose-500/10 transition-colors"
                            >
                                <Trash2 size={13} />
                            </button>
                        )}

                        <button
                            type="button"
                            onClick={() => updateProvider(p.id, { enabled: !p.enabled })}
                            title={p.enabled ? 'Disable provider' : 'Enable provider'}
                            className={`w-9 h-5 rounded-full transition-colors relative ${
                                p.enabled ? 'bg-[#7c5cff]' : 'bg-[rgba(22,21,40,0.2)] dark:bg-[rgba(255,255,255,0.2)]'
                            }`}
                        >
                            <div
                                className={`w-3.5 h-3.5 rounded-full bg-white transition-transform absolute top-[3px] ${
                                    p.enabled ? 'left-5' : 'left-1'
                                }`}
                            />
                        </button>
                    </div>
                </div>

                {/* LM Studio / Local /v1 Server Preset Pills */}
                {p.id === 'lm_studio' && (
                    <div className="flex items-center gap-1.5 flex-wrap mb-2.5">
                        <span className="text-[10px] text-[#6d6b80] dark:text-[#9a97b0]">Quick fill:</span>
                        {LOCAL_SERVER_PRESETS.map((pre) => (
                            <button
                                key={pre.label}
                                type="button"
                                onClick={() => updateProvider(p.id, { baseUrl: pre.url, enabled: true })}
                                className="px-2 py-0.5 rounded-md bg-black/[0.04] dark:bg-white/[0.06] hover:bg-[#7c5cff]/15 text-[10.5px] font-mono text-[#16151f] dark:text-slate-200 transition-colors"
                            >
                                {pre.label}
                            </button>
                        ))}
                    </div>
                )}

                {cloudMeta && (
                    <div className="mb-2.5 flex items-center justify-between gap-2 flex-wrap rounded-xl bg-black/[0.025] dark:bg-white/[0.03] px-2.5 py-1.5 text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                        <span>{cloudMeta.hint}</span>
                        <div className="flex items-center gap-2 shrink-0">
                            <a
                                href={cloudMeta.keyPortalUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 font-medium text-[#5838d6] dark:text-[#a78bfa] hover:underline"
                            >
                                <span>{cloudMeta.keyPortalLabel}</span>
                                <ExternalLink size={10} />
                            </a>
                            <button
                                type="button"
                                onClick={() =>
                                    setExpandedProxyUrlIds((prev) => ({
                                        ...prev,
                                        [p.id]: !showUrl,
                                    }))
                                }
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[10.5px] text-[#16151f] dark:text-[#f3f2f8] hover:border-[#7c5cff]"
                            >
                                {showUrl ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
                                <span>{showUrl ? 'Hide proxy URL' : 'Custom proxy URL'}</span>
                            </button>
                            {hasCustomCloudUrl && (
                                <button
                                    type="button"
                                    onClick={() => updateProvider(p.id, { baseUrl: cloudMeta.defaultUrl })}
                                    title={`Reset to ${cloudMeta.defaultUrl}`}
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10.5px] hover:bg-amber-500/25"
                                >
                                    <RotateCcw size={10} />
                                    <span>Reset URL</span>
                                </button>
                            )}
                        </div>
                    </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                    {showUrl && (
                        <label className="block">
                            <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                {urlLabel}
                            </span>
                            <input
                                type="text"
                                value={p.baseUrl}
                                onChange={(e) => updateProvider(p.id, { baseUrl: e.target.value })}
                                placeholder={
                                    isGguf
                                        ? 'D:\\models\\qwen2.5-coder-7b.Q4_K_M.gguf'
                                        : isHfLocal
                                          ? 'auto'
                                          : cloudMeta
                                            ? cloudMeta.defaultUrl
                                            : 'http://127.0.0.1:11434'
                                }
                                className={inputCls}
                            />
                            {hasGeminiVersionSuffix && (
                                <div className="mt-1 flex items-center justify-between gap-2 text-[10.5px] text-amber-700 dark:text-amber-300">
                                    <span>Sutra adds /v1beta automatically — omit trailing /v1beta here.</span>
                                    {cloudMeta && (
                                        <button
                                            type="button"
                                            onClick={() => updateProvider(p.id, { baseUrl: cloudMeta.defaultUrl })}
                                            className="underline font-medium shrink-0"
                                        >
                                            Use official URL
                                        </button>
                                    )}
                                </div>
                            )}
                        </label>
                    )}

                    {showKey && (
                        <label className={`block ${!showUrl ? 'sm:col-span-2' : ''}`}>
                            <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                {isHfApi
                                    ? 'Hugging Face Token (hf_...)'
                                    : isHfLocal
                                      ? 'HF Token (optional, for gated models)'
                                      : p.kind === 'local'
                                        ? 'Server Token (optional)'
                                        : 'API Key'}
                            </span>
                            <input
                                type={showSecrets ? 'text' : 'password'}
                                value={p.apiKey}
                                onChange={(e) => {
                                    const val = e.target.value;
                                    updateProvider(p.id, {
                                        apiKey: val,
                                        enabled: val.trim() ? true : p.enabled,
                                    });
                                }}
                                placeholder={
                                    isHfApi
                                        ? 'hf_...'
                                        : p.driver === 'gemini'
                                          ? 'AQ... or AIza...'
                                          : p.kind === 'local'
                                            ? 'local'
                                            : 'sk-...'
                                }
                                className={inputCls}
                            />
                        </label>
                    )}

                    {!isOllama && (
                        <label className={`block ${(showUrl && showKey) || (!showUrl && showKey) ? 'sm:col-span-2' : ''}`}>
                            <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                {isHfLocal
                                    ? 'Hugging Face Repo IDs or Local Folders (comma-separated)'
                                    : 'Models (comma-separated — auto-filled by Test & Fetch when supported)'}
                            </span>
                            <input
                                type="text"
                                value={(p.models || []).join(', ')}
                                onChange={(e) => updateProvider(p.id, { models: parseModelListText(e.target.value) })}
                                placeholder={
                                    isHfApi || isHfLocal
                                        ? 'Qwen/Qwen2.5-Coder-32B-Instruct, meta-llama/Llama-3.3-70B-Instruct'
                                        : 'model-id-1, model-id-2'
                                }
                                className={inputCls}
                            />
                        </label>
                    )}
                </div>

                {/* Hugging Face quick preset model chips */}
                {isHfApi && (
                    <div className="flex items-center gap-1.5 flex-wrap mt-2">
                        <span className="text-[10px] text-[#6d6b80] dark:text-[#9a97b0]">Popular HF:</span>
                        {HF_SUGGESTED_MODELS.map((mId) => (
                            <button
                                key={mId}
                                type="button"
                                onClick={() => {
                                    const next = Array.from(new Set([...(p.models || []), mId]));
                                    updateProvider(p.id, { models: next });
                                }}
                                className="px-2 py-0.5 rounded-md bg-black/[0.04] dark:bg-white/[0.06] hover:bg-[#7c5cff]/15 text-[10px] font-mono text-[#16151f] dark:text-slate-200 transition-colors"
                            >
                                + {mId.split('/').pop()}
                            </button>
                        ))}
                    </div>
                )}

                {/* Ollama Pull Model helper */}
                {isOllama && (
                    <div className="mt-3 pt-3 border-t border-[rgba(22,21,40,0.06)] dark:border-white/[0.06] space-y-2">
                        <div className="flex items-center gap-2">
                            <input
                                type="text"
                                value={pullTag}
                                onChange={(e) => setPullTag(e.target.value)}
                                placeholder="Pull new Ollama model (e.g. qwen2.5-coder:3b, llama3.2:3b, llava:latest)"
                                className={inputCls}
                            />
                            <button
                                type="button"
                                onClick={() => void handlePullOllama()}
                                disabled={!pullTag.trim() || Boolean(pullStatus?.loading)}
                                className="px-3 py-1.5 rounded-lg bg-[#5838d6] hover:bg-[#492bb8] text-white text-[11px] font-medium flex items-center gap-1.5 shrink-0 disabled:opacity-40 transition-colors"
                            >
                                {pullStatus?.loading ? (
                                    <RefreshCw size={12} className="animate-spin" />
                                ) : (
                                    <Download size={12} />
                                )}
                                <span>Pull</span>
                            </button>
                        </div>
                        {pullStatus && (
                            <div
                                className={`text-[11px] font-mono px-2.5 py-1.5 rounded-lg ${
                                    pullStatus.loading
                                        ? 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300'
                                        : pullStatus.ok
                                          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                          : 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                                }`}
                            >
                                {pullStatus.msg}
                            </div>
                        )}
                    </div>
                )}

                {testState && !testState.testing && (
                    <div
                        className={`mt-2.5 text-[11px] px-2.5 py-1.5 rounded-lg flex items-center gap-1.5 ${
                            testState.ok
                                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                : 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                        }`}
                    >
                        {testState.ok ? <CheckCircle2 size={13} className="shrink-0" /> : <AlertCircle size={13} className="shrink-0" />}
                        <span className="flex-1">{testState.message}</span>
                        {testState.latency_ms > 0 && (
                            <span className="font-mono text-[10px] opacity-75">{testState.latency_ms}ms</span>
                        )}
                    </div>
                )}
            </div>
        );
    };

    const modal = (
        <div className={effectiveDark ? 'dark' : ''}>
            <div
                className="fixed inset-0 z-[99999] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200 select-none"
                onClick={(e) => {
                    if (e.target === e.currentTarget) onClose();
                }}
            >
                <div
                    className="w-full max-w-[780px] rounded-[20px] bg-white/95 dark:bg-[#13121e]/95 backdrop-blur-[24px] border border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.10)] shadow-[0_28px_80px_-15px_rgba(0,0,0,0.4)] overflow-hidden flex flex-col animate-in zoom-in-95 duration-200 select-text"
                    onClick={(e) => e.stopPropagation()}
                >
                    {/* Header */}
                    <div className="px-6 py-4 border-b border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] flex items-center justify-between gap-4">
                        <div className="flex items-center gap-3">
                            <div className="w-8 h-8 rounded-xl bg-[#7c5cff]/12 text-[#5838d6] dark:text-[#a78bfa] flex items-center justify-center">
                                <Sliders size={17} />
                            </div>
                            <div>
                                <h2 className="text-sm font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                                    LLM Providers, APIs &amp; Settings
                                </h2>
                                <p className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                                    Connect local runtimes (Ollama, Hugging Face, LM Studio, llama.cpp) or cloud APIs for every Sutra agent
                                </p>
                            </div>
                        </div>

                        <div className="flex items-center gap-2">
                            {(activeTab === 'local' || activeTab === 'cloud' || activeTab === 'custom') && (
                                <button
                                    type="button"
                                    onClick={() => setShowSecrets((v) => !v)}
                                    className="px-2.5 py-1 rounded-lg border border-[rgba(22,21,40,0.1)] dark:border-white/10 text-[11px] text-[#5838d6] dark:text-[#a78bfa] flex items-center gap-1 hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                                >
                                    {showSecrets ? <EyeOff size={12} /> : <Eye size={12} />}
                                    <span>{showSecrets ? 'Hide keys' : 'Show keys'}</span>
                                </button>
                            )}
                            <button
                                onClick={onClose}
                                className="w-8 h-8 rounded-lg flex items-center justify-center text-[#6d6b80] hover:text-[#16151f] dark:text-[#9a97b0] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
                            >
                                <X size={16} />
                            </button>
                        </div>
                    </div>

                    {/* Navigation Tabs */}
                    <div className="px-6 pt-2.5 pb-0 border-b border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] flex items-center gap-1.5 overflow-x-auto bg-black/[0.015] dark:bg-white/[0.02]">
                        {tabs.map((tab) => {
                            const isSelected = activeTab === tab.id;
                            return (
                                <button
                                    key={tab.id}
                                    type="button"
                                    onClick={() => setActiveTab(tab.id)}
                                    className={`px-3.5 py-2 text-xs font-medium rounded-t-xl border-b-2 flex items-center gap-1.5 whitespace-nowrap transition-all ${
                                        isSelected
                                            ? 'border-[#7c5cff] text-[#5838d6] dark:text-[#a78bfa] bg-white dark:bg-[#191826]'
                                            : 'border-transparent text-[#6d6b80] dark:text-[#9a97b0] hover:text-[#16151f] dark:hover:text-white'
                                    }`}
                                >
                                    {tab.icon}
                                    <span>{tab.label}</span>
                                </button>
                            );
                        })}
                    </div>

                    {/* Tab Body */}
                    <div className="p-6 space-y-5 max-h-[65vh] overflow-y-auto custom-scrollbar">
                        {loadingInit && (
                            <div className="text-xs text-[#6d6b80] flex items-center gap-2">
                                <RefreshCw size={13} className="animate-spin text-[#7c5cff]" />
                                <span>Loading saved provider configuration...</span>
                            </div>
                        )}

                        {/* TAB 1: AGENT ROUTING */}
                        {activeTab === 'routing' && (
                            <div className="space-y-4">
                                <div className="flex items-center justify-between gap-2">
                                    <p className="text-xs text-[#6d6b80] dark:text-[#9a97b0]">
                                        Choose which configured local runtime or cloud API each Sutra agent uses. Leave secondary agents on <b>Inherit General</b> to switch everything from one place.
                                    </p>
                                    <button
                                        type="button"
                                        onClick={async () => {
                                            const r = await fetch(`${API_BASE}/api/coding/models`).then((x) => (x.ok ? x.json() : null)).catch(() => null);
                                            if (r && Array.isArray(r.models)) setDiscoveredModels(r.models);
                                        }}
                                        className="px-2.5 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px] font-medium text-[#16151f] dark:text-slate-200 hover:border-[#7c5cff] flex items-center gap-1 shrink-0"
                                    >
                                        <RefreshCw size={11} />
                                        <span>Refresh Models</span>
                                    </button>
                                </div>

                                <div className="space-y-3">
                                    {ROLE_DESCRIPTIONS.map((roleInfo) => {
                                        const cur = settings.roles[roleInfo.key] || { providerId: 'ollama', model: '' };
                                        const isInherit = cur.providerId === 'inherit';
                                        const isAuto = cur.providerId === 'auto' || cur.model.toLowerCase() === 'auto';
                                        const providerList = settings.providers.filter((p) => p.enabled || p.id === cur.providerId);
                                        const modelSuggestions = availableModelsByProvider.get(cur.providerId) || [];

                                        return (
                                            <div
                                                key={roleInfo.key}
                                                className="rounded-xl border border-[rgba(22,21,40,0.09)] dark:border-[rgba(255,255,255,0.08)] bg-black/[0.015] dark:bg-white/[0.02] p-3.5 space-y-2.5"
                                            >
                                                <div>
                                                    <div className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                                                        {roleInfo.title}
                                                    </div>
                                                    <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                                                        {roleInfo.subtitle}
                                                    </div>
                                                </div>

                                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                                    <label className="block">
                                                        <span className="text-[10.5px] font-medium text-[#6d6b80] dark:text-[#9a97b0] block mb-1">
                                                            Provider
                                                        </span>
                                                        <div className="flex items-center gap-1.5">
                                                            {!isInherit && (
                                                                <ModelCompanyIcon
                                                                    providerKey={isAuto ? 'auto' : cur.providerId}
                                                                    companyId={isAuto ? 'auto' : undefined}
                                                                    size={12}
                                                                    withBadge
                                                                />
                                                            )}
                                                            <select
                                                                value={cur.providerId}
                                                                onChange={(e) => {
                                                                    const nextPid = e.target.value;
                                                                    if (nextPid === 'inherit') {
                                                                        updateRole(roleInfo.key, 'inherit', '');
                                                                    } else if (nextPid === 'auto') {
                                                                        updateRole(roleInfo.key, 'auto', 'auto');
                                                                    } else {
                                                                        const candidates = availableModelsByProvider.get(nextPid) || [];
                                                                        updateRole(roleInfo.key, nextPid, candidates[0] || '');
                                                                    }
                                                                }}
                                                                className={inputCls}
                                                            >
                                                                {roleInfo.allowInherit && (
                                                                    <option value="inherit">Inherit General (Indra)</option>
                                                                )}
                                                                {roleInfo.allowAuto && (
                                                                    <option value="auto">Auto (Pick Best Available)</option>
                                                                )}
                                                                {providerList.map((p) => (
                                                                    <option key={p.id} value={p.id}>
                                                                        {p.name} ({p.kind === 'local' ? 'Local' : 'Cloud'})
                                                                    </option>
                                                                ))}
                                                            </select>
                                                        </div>
                                                    </label>

                                                    <label className="block">
                                                        <span className="text-[10.5px] font-medium text-[#6d6b80] dark:text-[#9a97b0] block mb-1">
                                                            Model ID
                                                        </span>
                                                        {isInherit ? (
                                                            <div className="px-2.5 py-1.5 rounded-lg border border-dashed border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px] text-[#6d6b80] dark:text-[#9a97b0] font-mono">
                                                                Using General: {settings.roles.general?.providerId} / {settings.roles.general?.model || 'default'}
                                                            </div>
                                                        ) : isAuto ? (
                                                            <div className="px-2.5 py-1.5 rounded-lg border border-dashed border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px] text-[#6d6b80] dark:text-[#9a97b0] font-mono">
                                                                Auto-routes to best ready model
                                                            </div>
                                                        ) : (
                                                            <div className="flex flex-col gap-1">
                                                                {modelSuggestions.length > 0 && (
                                                                    <div className="flex items-center gap-1.5">
                                                                        <ModelCompanyIcon
                                                                            model={cur.model ? { id: cur.model, provider: cur.providerId } : { id: '', provider: cur.providerId }}
                                                                            size={12}
                                                                            withBadge
                                                                        />
                                                                        <select
                                                                            value={modelSuggestions.includes(cur.model) ? cur.model : '__custom__'}
                                                                            onChange={(e) => {
                                                                                if (e.target.value !== '__custom__') {
                                                                                    updateRole(roleInfo.key, cur.providerId, e.target.value);
                                                                                }
                                                                            }}
                                                                            className={inputCls}
                                                                        >
                                                                            {modelSuggestions.map((m) => (
                                                                                <option key={m} value={m}>
                                                                                    {m}
                                                                                </option>
                                                                            ))}
                                                                            <option value="__custom__">Custom model ID...</option>
                                                                        </select>
                                                                    </div>
                                                                )}
                                                                <input
                                                                    type="text"
                                                                    value={cur.model}
                                                                    onChange={(e) => updateRole(roleInfo.key, cur.providerId, e.target.value)}
                                                                    placeholder="Enter exact model ID (e.g. qwen2.5:1.5b, gpt-4o)"
                                                                    className={inputCls}
                                                                />
                                                            </div>
                                                        )}
                                                    </label>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>

                                {workspaceProps?.onChangeAgentEngine && (
                                    <div className="border-t border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] pt-4">
                                        <label className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8] uppercase tracking-wider flex items-center gap-1.5 mb-2">
                                            <Cpu size={13} className="text-[#7c5cff]" />
                                            <span>Shilpi Coding Engine Mode</span>
                                        </label>
                                        <div className="grid grid-cols-3 gap-2">
                                            {([
                                                { id: 'auto', title: 'Hybrid (Auto)', desc: 'Best engine per model' },
                                                { id: 'opencode', title: 'Shilpi 2', desc: 'Next-gen LSP engine' },
                                                { id: 'classic', title: 'Shilpi Classic', desc: 'Built-in local harness' },
                                            ] as Array<{ id: AgentEngineMode; title: string; desc: string }>).map((opt) => (
                                                <button
                                                    key={opt.id}
                                                    type="button"
                                                    onClick={() => workspaceProps.onChangeAgentEngine?.(opt.id)}
                                                    className={`p-2.5 rounded-xl border text-left transition-all ${
                                                        (workspaceProps.agentEngine || 'auto') === opt.id
                                                            ? 'border-[#7c5cff] bg-[#7c5cff]/[0.08] shadow-sm'
                                                            : 'border-[rgba(22,21,40,0.10)] dark:border-[rgba(255,255,255,0.08)] hover:bg-black/[0.02] dark:hover:bg-white/[0.02]'
                                                    }`}
                                                >
                                                    <div className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8]">{opt.title}</div>
                                                    <div className="text-[10px] text-[#6d6b80] dark:text-[#9a97b0] mt-0.5">{opt.desc}</div>
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                )}

                                {/* Prompt Caching & Cost Policy */}
                                <div className="border-t border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] pt-4 space-y-3">
                                    <div className="flex items-center justify-between gap-2 flex-wrap">
                                        <div>
                                            <div className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8] uppercase tracking-wider flex items-center gap-1.5">
                                                <Zap size={13} className="text-[#7c5cff]" />
                                                <span>Prompt Caching &amp; Cost Policy</span>
                                            </div>
                                            <p className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0] mt-0.5">
                                                Controls deterministic prefix caching, TTL policy, compaction &amp; tool thresholds, and idle keep-alive.
                                            </p>
                                        </div>

                                        <div className="flex items-center gap-2">
                                            <button
                                                type="button"
                                                onClick={() => void handlePreviewCostReport()}
                                                disabled={loadingCacheReport}
                                                className="px-2.5 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px] font-medium text-[#5838d6] dark:text-[#a78bfa] hover:border-[#7c5cff] flex items-center gap-1"
                                            >
                                                <Zap size={11} />
                                                <span>{loadingCacheReport ? 'Loading...' : 'Cost Report'}</span>
                                            </button>

                                            <button
                                                type="button"
                                                onClick={() =>
                                                    updatePromptCaching({ enabled: !effectivePromptCaching.enabled })
                                                }
                                                title={effectivePromptCaching.enabled ? 'Disable Prompt Caching' : 'Enable Prompt Caching'}
                                                className={`w-9 h-5 rounded-full transition-colors relative ${
                                                    effectivePromptCaching.enabled
                                                        ? 'bg-[#7c5cff]'
                                                        : 'bg-[rgba(22,21,40,0.2)] dark:bg-[rgba(255,255,255,0.2)]'
                                                }`}
                                            >
                                                <div
                                                    className={`w-3.5 h-3.5 rounded-full bg-white transition-transform absolute top-[3px] ${
                                                        effectivePromptCaching.enabled ? 'left-5' : 'left-1'
                                                    }`}
                                                />
                                            </button>
                                        </div>
                                    </div>

                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                                        <label className="block">
                                            <span className="text-[10.5px] font-medium text-[#6d6b80] dark:text-[#9a97b0] block mb-1">
                                                TTL Policy
                                            </span>
                                            <select
                                                value={effectivePromptCaching.ttl_policy}
                                                onChange={(e) =>
                                                    updatePromptCaching({
                                                        ttl_policy: e.target.value as PromptCachingSettings['ttl_policy'],
                                                    })
                                                }
                                                className={inputCls}
                                            >
                                                <option value="5m">5m (Default — fast interactive)</option>
                                                <option value="1h">1h (Long-idle / shared prefix)</option>
                                                <option value="auto">Auto (5m or 1h on idle/shared)</option>
                                            </select>
                                        </label>

                                        <label className="block">
                                            <span className="text-[10.5px] font-medium text-[#6d6b80] dark:text-[#9a97b0] block mb-1">
                                                Ollama KV Keep-Alive
                                            </span>
                                            <select
                                                value={effectivePromptCaching.ollama_keep_alive}
                                                onChange={(e) =>
                                                    updatePromptCaching({ ollama_keep_alive: e.target.value })
                                                }
                                                className={inputCls}
                                            >
                                                <option value="5m">5m (Default)</option>
                                                <option value="60m">60m (1 hour resident)</option>
                                                <option value="-1">-1 (Keep pinned in VRAM)</option>
                                            </select>
                                        </label>

                                        <label className="block">
                                            <span className="text-[10.5px] font-medium text-[#6d6b80] dark:text-[#9a97b0] block mb-1">
                                                Low Hit-Rate Alert (&lt;)
                                            </span>
                                            <input
                                                type="number"
                                                min={0}
                                                max={1}
                                                step={0.05}
                                                value={effectivePromptCaching.low_hit_rate_threshold}
                                                onChange={(e) =>
                                                    updatePromptCaching({
                                                        low_hit_rate_threshold: Math.max(
                                                            0,
                                                            Math.min(1, Number(e.target.value) || 0)
                                                        ),
                                                    })
                                                }
                                                className={inputCls}
                                            />
                                        </label>

                                        <label className="block">
                                            <span className="text-[10.5px] font-medium text-[#6d6b80] dark:text-[#9a97b0] block mb-1">
                                                Compaction Threshold (tok)
                                            </span>
                                            <input
                                                type="number"
                                                min={2000}
                                                max={500000}
                                                step={1000}
                                                value={effectivePromptCaching.compaction_token_threshold}
                                                onChange={(e) =>
                                                    updatePromptCaching({
                                                        compaction_token_threshold: Math.max(
                                                            2000,
                                                            Number(e.target.value) || 24000
                                                        ),
                                                    })
                                                }
                                                className={inputCls}
                                            />
                                        </label>

                                        <label className="block">
                                            <span className="text-[10.5px] font-medium text-[#6d6b80] dark:text-[#9a97b0] block mb-1">
                                                Tool Summary Cap (chars)
                                            </span>
                                            <input
                                                type="number"
                                                min={400}
                                                max={50000}
                                                step={500}
                                                value={effectivePromptCaching.tool_result_max_chars}
                                                onChange={(e) =>
                                                    updatePromptCaching({
                                                        tool_result_max_chars: Math.max(
                                                            400,
                                                            Number(e.target.value) || 3500
                                                        ),
                                                    })
                                                }
                                                className={inputCls}
                                            />
                                        </label>

                                        <label className="block">
                                            <span className="text-[10.5px] font-medium text-[#6d6b80] dark:text-[#9a97b0] block mb-1">
                                                Keep-Alive Cost Cap
                                            </span>
                                            <input
                                                type="number"
                                                min={0.05}
                                                max={1}
                                                step={0.05}
                                                value={effectivePromptCaching.max_keep_alive_cost_fraction}
                                                onChange={(e) =>
                                                    updatePromptCaching({
                                                        max_keep_alive_cost_fraction: Math.max(
                                                            0.05,
                                                            Math.min(1, Number(e.target.value) || 0.5)
                                                        ),
                                                    })
                                                }
                                                className={inputCls}
                                            />
                                        </label>
                                    </div>

                                    <div className="flex flex-wrap gap-3 pt-1 text-[11px] text-[#16151f] dark:text-[#f3f2f8]">
                                        {(
                                            [
                                                ['enable_prewarm', 'Session start pre-warm'],
                                                ['enable_keep_alive', 'Idle keep-alive pings (cost-guarded)'],
                                                ['prewarm_on_typing', 'Pre-warm while typing'],
                                                ['anthropic_automatic_caching', 'Anthropic automatic caching'],
                                                ['anthropic_pin_prefix_breakpoint', 'Pin prefix breakpoint'],
                                            ] as Array<[keyof PromptCachingSettings, string]>
                                        ).map(([key, label]) => (
                                            <label key={String(key)} className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                                                <input
                                                    type="checkbox"
                                                    checked={Boolean(effectivePromptCaching[key])}
                                                    onChange={(e) => updatePromptCaching({ [key]: e.target.checked })}
                                                    className="accent-[#7c5cff]"
                                                />
                                                <span>{label}</span>
                                            </label>
                                        ))}
                                    </div>

                                    <div className="flex items-center gap-1.5 flex-wrap pt-1">
                                        <span className="text-[10.5px] text-[#6d6b80] dark:text-[#9a97b0] mr-1">
                                            Provider kill switches (click to mute):
                                        </span>
                                        {(['anthropic', 'openai', 'gemini', 'openrouter', 'deepseek', 'groq', 'ollama'] as const).map(
                                            (pid) => {
                                                const isDisabled = effectivePromptCaching.disabled_providers.includes(pid);
                                                return (
                                                    <button
                                                        key={pid}
                                                        type="button"
                                                        onClick={() => {
                                                            const next = isDisabled
                                                                ? effectivePromptCaching.disabled_providers.filter((x) => x !== pid)
                                                                : [...effectivePromptCaching.disabled_providers, pid];
                                                            updatePromptCaching({ disabled_providers: next });
                                                        }}
                                                        className={`px-2 py-0.5 rounded-md font-mono text-[10px] border transition-colors ${
                                                            isDisabled
                                                                ? 'border-rose-500/40 bg-rose-500/12 text-rose-700 dark:text-rose-300'
                                                                : 'border-[rgba(22,21,40,0.12)] dark:border-white/10 bg-black/[0.02] dark:bg-white/[0.03] text-[#6d6b80] dark:text-[#9a97b0] hover:border-[#7c5cff]'
                                                        }`}
                                                    >
                                                        {isDisabled ? `✕ ${pid}` : pid}
                                                    </button>
                                                );
                                            }
                                        )}
                                    </div>

                                    {cacheCostReportPreview && (
                                        <pre className="p-3 rounded-xl border border-[rgba(22,21,40,0.10)] dark:border-white/10 bg-black/[0.03] dark:bg-black/30 text-[10.5px] font-mono text-[#16151f] dark:text-slate-200 whitespace-pre-wrap max-h-48 overflow-y-auto">
                                            {cacheCostReportPreview}
                                        </pre>
                                    )}
                                </div>
                            </div>
                        )}

                        {/* TAB 2: LOCAL LLMS */}
                        {activeTab === 'local' && (
                            <div className="space-y-4">
                                <p className="text-xs text-[#6d6b80] dark:text-[#9a97b0]">
                                    Run models 100% locally via Ollama, Hugging Face Transformers, LM Studio, llama.cpp / vLLM servers, or direct `.gguf` files.
                                </p>
                                {localProviders.map(renderProviderCard)}
                            </div>
                        )}

                        {/* TAB 3: CLOUD APIS & HUGGING FACE */}
                        {activeTab === 'cloud' && (
                            <div className="space-y-4">
                                <p className="text-xs text-[#6d6b80] dark:text-[#9a97b0]">
                                    Connect Hugging Face Inference API or cloud APIs (OpenAI, Anthropic, Gemini, OpenRouter, DeepSeek, Groq). Keys are stored locally in <code className="font-mono text-[10.5px]">agent/data/llm_settings.json</code>.
                                </p>
                                {cloudProviders.map(renderProviderCard)}
                            </div>
                        )}

                        {/* TAB 4: ADD CUSTOM PROVIDER */}
                        {activeTab === 'custom' && (
                            <div className="space-y-5">
                                <form
                                    onSubmit={handleAddCustomProvider}
                                    className="rounded-2xl border border-[#7c5cff]/35 bg-[#7c5cff]/[0.03] dark:bg-[#7c5cff]/[0.06] p-4 space-y-3"
                                >
                                    <div className="flex items-center justify-between flex-wrap gap-2">
                                        <span className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                                            Add Your Own Provider or Custom Endpoint
                                        </span>
                                        <div className="flex items-center gap-1.5 flex-wrap">
                                            {CUSTOM_PROVIDER_TEMPLATES.map((tpl) => (
                                                <button
                                                    key={tpl.label}
                                                    type="button"
                                                    onClick={() => {
                                                        setDraftName(tpl.name);
                                                        setDraftKind(tpl.kind);
                                                        setDraftDriver(tpl.driver);
                                                        setDraftUrl(tpl.baseUrl);
                                                        setDraftModelsText(tpl.models.join(', '));
                                                    }}
                                                    className="px-2 py-0.5 rounded-md bg-white dark:bg-white/10 border border-[rgba(22,21,40,0.1)] dark:border-white/10 text-[10.5px] text-[#5838d6] dark:text-[#a78bfa] hover:border-[#7c5cff]"
                                                >
                                                    {tpl.label}
                                                </button>
                                            ))}
                                        </div>
                                    </div>

                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                                        <label className="block">
                                            <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                                Provider Name
                                            </span>
                                            <input
                                                type="text"
                                                value={draftName}
                                                onChange={(e) => setDraftName(e.target.value)}
                                                placeholder="e.g. Together AI / My GPU Box"
                                                className={inputCls}
                                            />
                                        </label>

                                        <label className="block">
                                            <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                                Deployment Mode
                                            </span>
                                            <select
                                                value={draftKind}
                                                onChange={(e) => setDraftKind(e.target.value as 'local' | 'cloud')}
                                                className={inputCls}
                                            >
                                                <option value="cloud">Cloud API</option>
                                                <option value="local">Local Server / Runtime</option>
                                            </select>
                                        </label>

                                        <label className="block">
                                            <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                                Protocol Driver
                                            </span>
                                            <select
                                                value={draftDriver}
                                                onChange={(e) => setDraftDriver(e.target.value as LlmDriver)}
                                                className={inputCls}
                                            >
                                                <option value="openai_compatible">OpenAI-Compatible (/v1)</option>
                                                <option value="ollama">Ollama API</option>
                                                <option value="huggingface_api">Hugging Face Inference API</option>
                                                <option value="huggingface_local">Hugging Face Local (Transformers)</option>
                                                <option value="anthropic">Anthropic-Compatible</option>
                                                <option value="gemini">Google Gemini</option>
                                                <option value="llamacpp">Local GGUF File (llama.cpp)</option>
                                            </select>
                                        </label>
                                    </div>

                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                                        <label className="block">
                                            <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                                Base URL (or Path / Device)
                                            </span>
                                            <input
                                                type="text"
                                                value={draftUrl}
                                                onChange={(e) => setDraftUrl(e.target.value)}
                                                placeholder="https://api.together.xyz/v1 or http://127.0.0.1:8080/v1"
                                                className={inputCls}
                                            />
                                        </label>

                                        <label className="block">
                                            <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                                API Key / Token (optional for local)
                                            </span>
                                            <input
                                                type={showSecrets ? 'text' : 'password'}
                                                value={draftKey}
                                                onChange={(e) => setDraftKey(e.target.value)}
                                                placeholder="sk-... / hf_... / local"
                                                className={inputCls}
                                            />
                                        </label>
                                    </div>

                                    <label className="block text-xs">
                                        <span className="text-[11px] font-medium text-[#16151f] dark:text-[#f3f2f8] block mb-1">
                                            Model IDs (comma-separated)
                                        </span>
                                        <input
                                            type="text"
                                            value={draftModelsText}
                                            onChange={(e) => setDraftModelsText(e.target.value)}
                                            placeholder="meta-llama/Llama-3.3-70B-Instruct-Turbo, Qwen/Qwen2.5-Coder-32B-Instruct"
                                            className={inputCls}
                                        />
                                    </label>

                                    {draftError && (
                                        <div className="text-[11px] text-rose-600 dark:text-rose-400">{draftError}</div>
                                    )}

                                    <div className="flex justify-end">
                                        <button
                                            type="submit"
                                            className="px-3.5 py-1.5 rounded-xl bg-[#5838d6] hover:bg-[#492bb8] text-white text-xs font-medium flex items-center gap-1.5 transition-colors"
                                        >
                                            <Plus size={13} />
                                            <span>Add Provider</span>
                                        </button>
                                    </div>
                                </form>

                                {customProviders.length > 0 ? (
                                    <div className="space-y-3">{customProviders.map(renderProviderCard)}</div>
                                ) : (
                                    <div className="text-xs text-center text-[#6d6b80] dark:text-[#9a97b0] py-6 border border-dashed border-[rgba(22,21,40,0.12)] dark:border-white/10 rounded-xl">
                                        No custom providers added yet. Use the form above or pick a template to add any LLM service or local server.
                                    </div>
                                )}
                            </div>
                        )}

                        {/* TAB 5: WORKSPACE, EDITOR, PROFILES, KEYBINDINGS, LOCALE & ACCESSIBILITY */}
                        {activeTab === 'workspace' && (
                            <div className="space-y-6">
                                {workspaceProps && (
                                    <>
                                        <div>
                                            <label className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8] uppercase tracking-wider block mb-3">
                                                Appearance Theme
                                            </label>
                                            <div className="grid grid-cols-2 gap-3">
                                        <button
                                            type="button"
                                            onClick={() => workspaceProps.onSelectTheme('light')}
                                            className={`p-3.5 rounded-xl border text-left flex flex-col justify-between transition-all ${
                                                workspaceProps.themeMode === 'light'
                                                    ? 'border-[#7c5cff] bg-[#7c5cff]/[0.06] shadow-sm'
                                                    : 'border-[rgba(22,21,40,0.10)] dark:border-[rgba(255,255,255,0.08)]'
                                            }`}
                                        >
                                            <div className="flex items-center justify-between mb-2">
                                                <div className="flex items-center gap-2">
                                                    <Sun size={16} className="text-[#d97706]" />
                                                    <span className="text-xs font-medium text-[#16151f] dark:text-[#f3f2f8]">Neural Light</span>
                                                </div>
                                                {workspaceProps.themeMode === 'light' && <Check size={14} className="text-[#5838d6]" />}
                                            </div>
                                            <div className="h-6 w-full rounded bg-[#f5f6fb] border border-[rgba(22,21,40,0.08)] flex items-center px-2 text-[10px] text-[#6d6b80] font-mono">
                                                Pearl · Calm · Glass
                                            </div>
                                        </button>

                                        <button
                                            type="button"
                                            onClick={() => workspaceProps.onSelectTheme('dark')}
                                            className={`p-3.5 rounded-xl border text-left flex flex-col justify-between transition-all ${
                                                workspaceProps.themeMode === 'dark'
                                                    ? 'border-[#7c5cff] bg-[#7c5cff]/[0.10] shadow-sm'
                                                    : 'border-[rgba(22,21,40,0.10)] dark:border-[rgba(255,255,255,0.08)]'
                                            }`}
                                        >
                                            <div className="flex items-center justify-between mb-2">
                                                <div className="flex items-center gap-2">
                                                    <Moon size={16} className="text-[#7c5cff]" />
                                                    <span className="text-xs font-medium text-[#16151f] dark:text-[#f3f2f8]">Neural Dark</span>
                                                </div>
                                                {workspaceProps.themeMode === 'dark' && <Check size={14} className="text-[#7c5cff]" />}
                                            </div>
                                            <div className="h-6 w-full rounded bg-[#0c0b14] border border-[rgba(255,255,255,0.10)] flex items-center px-2 text-[10px] text-[#9a97b0] font-mono">
                                                Obsidian · Midnight · Glow
                                            </div>
                                        </button>
                                    </div>
                                </div>

                                <div className="border-t border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] pt-5 space-y-4 text-xs">
                                    <div className="flex items-center justify-between">
                                        <div>
                                            <div className="font-medium text-[#16151f] dark:text-[#f3f2f8]">Font Size</div>
                                            <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">Code editor font size</div>
                                        </div>
                                        <select
                                            value={workspaceProps.fontSize}
                                            onChange={(e) => workspaceProps.onChangeFontSize(Number(e.target.value))}
                                            className="px-2.5 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.10)] bg-white dark:bg-[#1a1829] text-[#16151f] dark:text-[#f3f2f8] font-mono text-xs"
                                        >
                                            <option value={12}>12 px</option>
                                            <option value={13}>13 px (Default)</option>
                                            <option value={14}>14 px</option>
                                            <option value={16}>16 px</option>
                                        </select>
                                    </div>

                                    <div className="flex items-center justify-between">
                                        <div>
                                            <div className="font-medium text-[#16151f] dark:text-[#f3f2f8]">Tab Indentation</div>
                                            <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">Spaces per indentation level</div>
                                        </div>
                                        <div className="flex items-center gap-1.5">
                                            {[2, 4].map((size) => (
                                                <button
                                                    key={size}
                                                    type="button"
                                                    onClick={() => workspaceProps.onChangeTabSize(size)}
                                                    className={`px-3 py-1 rounded-lg border text-xs font-mono ${
                                                        workspaceProps.tabSize === size
                                                            ? 'border-[#7c5cff] bg-[#7c5cff]/10 text-[#5838d6] dark:text-[#a78bfa] font-semibold'
                                                            : 'border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.10)] text-[#6d6b80]'
                                                    }`}
                                                >
                                                    {size} spaces
                                                </button>
                                            ))}
                                        </div>
                                    </div>

                                    <div className="flex items-center justify-between">
                                        <div>
                                            <div className="font-medium text-[#16151f] dark:text-[#f3f2f8]">Code Minimap</div>
                                            <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">Show minimap thumbnail on the right</div>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={workspaceProps.onToggleMinimap}
                                            className={`w-9 h-5 rounded-full transition-colors relative ${
                                                workspaceProps.minimap ? 'bg-[#7c5cff]' : 'bg-[rgba(22,21,40,0.2)] dark:bg-[rgba(255,255,255,0.2)]'
                                            }`}
                                        >
                                            <div
                                                className={`w-3.5 h-3.5 rounded-full bg-white transition-transform absolute top-[3px] ${
                                                    workspaceProps.minimap ? 'left-5' : 'left-1'
                                                }`}
                                            />
                                        </button>
                                    </div>

                                    <div className="flex items-center justify-between">
                                        <div>
                                            <div className="font-medium text-[#16151f] dark:text-[#f3f2f8] flex items-center gap-1.5">
                                                <ShieldCheck size={14} className="text-[#0f9d74]" />
                                                <span>Ask Before Editing</span>
                                            </div>
                                            <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                                                Stage file edits for review before saving to disk
                                            </div>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={workspaceProps.onToggleAskBeforeEditing}
                                            className={`w-9 h-5 rounded-full transition-colors relative ${
                                                workspaceProps.askBeforeEditing ? 'bg-[#7c5cff]' : 'bg-[rgba(22,21,40,0.2)] dark:bg-[rgba(255,255,255,0.2)]'
                                            }`}
                                        >
                                            <div
                                                className={`w-3.5 h-3.5 rounded-full bg-white transition-transform absolute top-[3px] ${
                                                    workspaceProps.askBeforeEditing ? 'left-5' : 'left-1'
                                                }`}
                                            />
                                        </button>
                                    </div>
                                        </div>
                                    </>
                                )}

                                {/* Profiles Manager */}
                                <div className="rounded-xl border border-[rgba(22,21,40,0.10)] dark:border-[rgba(255,255,255,0.08)] bg-[#f7f7fc] dark:bg-[#1a1829] p-4 space-y-3">
                                    <div className="flex items-center justify-between gap-2 flex-wrap">
                                        <div>
                                            <div className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8] uppercase tracking-wider">
                                                IDE &amp; Workspace Profiles
                                            </div>
                                            <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                                                Switch, create, export, or import editor/keybinding/accessibility profiles.
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-1.5">
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const json = exportProfileBundle(activeProfile);
                                                    navigator.clipboard?.writeText(json).catch(() => {});
                                                    setProfileJsonNotice(`Copied "${activeProfile.name}" profile JSON to clipboard.`);
                                                    setTimeout(() => setProfileJsonNotice(null), 3000);
                                                }}
                                                className="px-2.5 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px] bg-white dark:bg-[#141320] hover:border-[#7c5cff]"
                                            >
                                                Export JSON
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setShowImportProfileBox((p) => !p)}
                                                className="px-2.5 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px] bg-white dark:bg-[#141320] hover:border-[#7c5cff]"
                                            >
                                                Import JSON
                                            </button>
                                        </div>
                                    </div>

                                    {profileJsonNotice && (
                                        <div className="text-[11px] text-[#5838d6] dark:text-[#a78bfa]">{profileJsonNotice}</div>
                                    )}

                                    <div className="flex items-center gap-2 flex-wrap">
                                        <select
                                            value={activeProfile.id}
                                            onChange={(e) => {
                                                const next = switchActiveProfile(profilesState, e.target.value);
                                                setProfilesState(next);
                                                saveProfilesState(next);
                                                const prof = getActiveProfile(next);
                                                applyAccessibilityToDocument(prof.settings.accessibility, prof.settings.locale);
                                                if (workspaceProps) {
                                                    workspaceProps.onSelectTheme(prof.settings.themeMode);
                                                    workspaceProps.onChangeFontSize(prof.settings.fontSize);
                                                    workspaceProps.onChangeTabSize(prof.settings.tabSize);
                                                    if (prof.settings.minimap !== workspaceProps.minimap) {
                                                        workspaceProps.onToggleMinimap();
                                                    }
                                                }
                                            }}
                                            className="flex-1 min-w-[180px] px-2.5 py-1.5 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 bg-white dark:bg-[#141320] text-xs"
                                        >
                                            {profilesState.profiles.map((prof) => (
                                                <option key={prof.id} value={prof.id}>
                                                    {prof.name} {prof.builtIn ? '(Built-in)' : '(Custom)'}
                                                </option>
                                            ))}
                                        </select>
                                        {!activeProfile.builtIn && (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const next = deleteCustomProfile(profilesState, activeProfile.id);
                                                    setProfilesState(next);
                                                    saveProfilesState(next);
                                                }}
                                                className="px-2.5 py-1.5 rounded-lg border border-rose-500/30 text-rose-600 dark:text-rose-400 text-[11px] hover:bg-rose-500/10"
                                            >
                                                Delete Profile
                                            </button>
                                        )}
                                    </div>

                                    <div className="flex items-center gap-2">
                                        <input
                                            type="text"
                                            value={newProfileName}
                                            onChange={(e) => setNewProfileName(e.target.value)}
                                            placeholder="New custom profile name (e.g. Fast Debug)..."
                                            className={inputCls}
                                        />
                                        <button
                                            type="button"
                                            disabled={!newProfileName.trim()}
                                            onClick={() => {
                                                const next = upsertCustomProfile(profilesState, {
                                                    name: newProfileName.trim(),
                                                    description: 'Saved from Settings',
                                                    builtIn: false,
                                                    settings: {
                                                        ...activeProfile.settings,
                                                        ...(workspaceProps
                                                            ? {
                                                                  themeMode: workspaceProps.themeMode,
                                                                  fontSize: workspaceProps.fontSize,
                                                                  tabSize: workspaceProps.tabSize,
                                                                  minimap: workspaceProps.minimap,
                                                              }
                                                            : {}),
                                                    },
                                                });
                                                setProfilesState(next);
                                                saveProfilesState(next);
                                                setNewProfileName('');
                                            }}
                                            className="px-3 py-1.5 rounded-lg bg-[#7c5cff] hover:bg-[#6a48f0] disabled:opacity-40 text-white text-[11px] font-medium shrink-0"
                                        >
                                            Save As New
                                        </button>
                                    </div>

                                    {showImportProfileBox && (
                                        <div className="space-y-2 pt-2 border-t border-black/10 dark:border-white/10">
                                            <textarea
                                                value={importProfileJson}
                                                onChange={(e) => setImportProfileJson(e.target.value)}
                                                rows={3}
                                                placeholder='Paste exported "shilpi.profile.v1" JSON here...'
                                                className={inputCls}
                                            />
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    try {
                                                        const imported = importProfileBundle(importProfileJson);
                                                        const next = upsertCustomProfile(profilesState, imported);
                                                        setProfilesState(next);
                                                        saveProfilesState(next);
                                                        applyAccessibilityToDocument(imported.settings.accessibility, imported.settings.locale);
                                                        setShowImportProfileBox(false);
                                                        setImportProfileJson('');
                                                        setProfileJsonNotice(`Imported profile "${imported.name}".`);
                                                    } catch (err: any) {
                                                        setProfileJsonNotice(err?.message || 'Failed to parse profile JSON.');
                                                    }
                                                }}
                                                className="px-3 py-1 rounded-lg bg-[#5838d6] text-white text-[11px] font-medium"
                                            >
                                                Apply Imported Profile
                                            </button>
                                        </div>
                                    )}
                                </div>

                                {/* Localization & Accessibility */}
                                <div className="rounded-xl border border-[rgba(22,21,40,0.10)] dark:border-[rgba(255,255,255,0.08)] bg-[#f7f7fc] dark:bg-[#1a1829] p-4 space-y-3">
                                    <div className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8] uppercase tracking-wider">
                                        Display Language (Localization) &amp; Accessibility
                                    </div>
                                    <div className="flex items-center justify-between gap-3">
                                        <div>
                                            <div className="text-xs font-medium text-[#16151f] dark:text-[#f3f2f8]">UI Display Locale</div>
                                            <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">Applies localized labels &amp; document language attribute</div>
                                        </div>
                                        <select
                                            value={activeProfile.settings.locale}
                                            onChange={(e) => {
                                                const loc = e.target.value as SupportedLocale;
                                                updateActiveProfileSettings((prev) => ({ ...prev, locale: loc }));
                                            }}
                                            className="px-2.5 py-1.5 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 bg-white dark:bg-[#141320] text-xs"
                                        >
                                            {(Object.keys(LOCALE_LABELS) as SupportedLocale[]).map((loc) => (
                                                <option key={loc} value={loc}>
                                                    {LOCALE_LABELS[loc]}
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    <div className="flex items-center justify-between gap-3 pt-1">
                                        <div>
                                            <div className="text-xs font-medium text-[#16151f] dark:text-[#f3f2f8]">Voice Recognition &amp; Reply Language</div>
                                            <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">Controls Whisper STT &amp; Indra spoken/chat reply language (Auto matches spoken language)</div>
                                        </div>
                                        <select
                                            value={voiceLang}
                                            onChange={(e) => {
                                                void updateVoiceConfigRemote({ language: e.target.value || 'auto' });
                                            }}
                                            className="px-2.5 py-1.5 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 bg-white dark:bg-[#141320] text-xs"
                                        >
                                            <option value="auto">Auto-detect (Multilingual)</option>
                                            <option value="en-GB">English (British)</option>
                                            <option value="hi-IN">Hindi (हिन्दी)</option>
                                            <option value="mr-IN">Marathi (मराठी)</option>
                                            <option value="es-ES">Spanish (Español)</option>
                                            <option value="fr-FR">French (Français)</option>
                                            <option value="de-DE">German (Deutsch)</option>
                                            <option value="ja-JP">Japanese (日本語)</option>
                                        </select>
                                    </div>

                                    <div className="flex items-center justify-between gap-3 pt-1">
                                        <div>
                                            <div className="flex items-center gap-1.5 text-xs font-medium text-[#16151f] dark:text-[#f3f2f8]">
                                                <Mic size={12} className="text-[#5b46e8]" />
                                                <span>Whisper STT Model (Local)</span>
                                                {whisperRuntime.available && whisperRuntime.loadedModel && (
                                                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 text-[10px] font-mono">
                                                        {whisperRuntime.loadedModel} · {whisperRuntime.device}
                                                    </span>
                                                )}
                                            </div>
                                            <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                                                Larger models improve accents &amp; noisy rooms; first switch downloads weights if not cached
                                            </div>
                                            {whisperRuntime.switching && (
                                                <div className="text-[10.5px] text-[#5b46e8] mt-0.5">Loading Whisper model...</div>
                                            )}
                                            {whisperRuntime.error && (
                                                <div className="text-[10.5px] text-amber-600 dark:text-amber-400 mt-0.5">{whisperRuntime.error}</div>
                                            )}
                                        </div>
                                        <select
                                            value={whisperModel}
                                            disabled={whisperRuntime.switching}
                                            onChange={(e) => {
                                                void updateVoiceConfigRemote({ stt_model: e.target.value || 'base' });
                                            }}
                                            className="px-2.5 py-1.5 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 bg-white dark:bg-[#141320] text-xs disabled:opacity-60"
                                        >
                                            <option value="tiny">Tiny (39M · Fastest)</option>
                                            <option value="base">Base (74M · Balanced)</option>
                                            <option value="small">Small (244M · Recommended CPU)</option>
                                            <option value="medium">Medium (769M · High Accuracy)</option>
                                            <option value="turbo">Turbo (798M · Large-v3-Turbo)</option>
                                            <option value="large-v3">Large-v3 (1.55B · Max Accuracy)</option>
                                        </select>
                                    </div>

                                    <div className="flex items-center justify-between gap-3 pt-1">
                                        <div>
                                            <div className="text-xs font-medium text-[#16151f] dark:text-[#f3f2f8]">Whisper Output Mode</div>
                                            <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">Transcribe in original spoken language or translate any language directly to English</div>
                                        </div>
                                        <select
                                            value={whisperTask}
                                            onChange={(e) => {
                                                const nextTask = e.target.value === 'translate' ? 'translate' : 'transcribe';
                                                void updateVoiceConfigRemote({ stt_task: nextTask });
                                            }}
                                            className="px-2.5 py-1.5 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 bg-white dark:bg-[#141320] text-xs"
                                        >
                                            <option value="transcribe">Transcribe (Keep Language)</option>
                                            <option value="translate">Translate Speech → English</option>
                                        </select>
                                    </div>

                                    <div className="pt-1 flex flex-col gap-2">
                                        <div className="flex items-center justify-between gap-3">
                                            <div>
                                                <div className="text-xs font-medium text-[#16151f] dark:text-[#f3f2f8]">Transcribe Audio File</div>
                                                <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">Run offline Whisper transcription/translation on `.wav`, `.mp3`, `.m4a`, `.ogg`, or `.webm`</div>
                                            </div>
                                            <label className="cursor-pointer inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 bg-white dark:bg-[#141320] hover:border-[#5b46e8]/50 text-xs font-medium">
                                                <Upload size={12} />
                                                <span>{sttAudioResult?.loading ? 'Processing...' : 'Choose Audio'}</span>
                                                <input
                                                    type="file"
                                                    accept="audio/*,.wav,.mp3,.m4a,.ogg,.flac,.webm"
                                                    className="hidden"
                                                    disabled={Boolean(sttAudioResult?.loading)}
                                                    onChange={(e) => {
                                                        const file = e.target.files?.[0];
                                                        e.target.value = '';
                                                        if (file) handleTranscribeAudioFile(file);
                                                    }}
                                                />
                                            </label>
                                        </div>
                                        {sttAudioResult && !sttAudioResult.loading && (
                                            <div className="rounded-lg border border-[rgba(22,21,40,0.10)] dark:border-white/10 bg-black/[0.02] dark:bg-white/[0.03] p-2.5 text-[11.5px]">
                                                {sttAudioResult.error ? (
                                                    <span className="text-rose-600 dark:text-rose-400">{sttAudioResult.error}</span>
                                                ) : (
                                                    <div className="flex flex-col gap-1.5">
                                                        <div className="flex items-center justify-between text-[10px] text-[#6d6b80] dark:text-[#9a97b0]">
                                                            <span>
                                                                Detected: {sttAudioResult.language || 'auto'}
                                                                {sttAudioResult.duration ? ` · ${sttAudioResult.duration}s` : ''}
                                                            </span>
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    void navigator.clipboard?.writeText(sttAudioResult.text);
                                                                    setSttAudioResult((prev) => (prev ? { ...prev, copied: true } : prev));
                                                                }}
                                                                className="inline-flex items-center gap-1 hover:text-[#5b46e8]"
                                                            >
                                                                {sttAudioResult.copied ? <Check size={10} /> : <Copy size={10} />}
                                                                <span>{sttAudioResult.copied ? 'Copied' : 'Copy'}</span>
                                                            </button>
                                                        </div>
                                                        <div className="text-[#16151f] dark:text-[#f3f2f8] whitespace-pre-wrap select-text">
                                                            {sttAudioResult.text || '(No speech detected)'}
                                                        </div>
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                    </div>

                                    {(
                                        [
                                            {
                                                key: 'reducedMotion',
                                                title: 'Reduced Motion',
                                                desc: 'Minimize UI animations and transitions for vestibular comfort',
                                            },
                                            {
                                                key: 'highContrastFocus',
                                                title: 'High-Contrast Focus Ring',
                                                desc: 'Render prominent 2px focus outlines during keyboard navigation',
                                            },
                                            {
                                                key: 'screenReaderMode',
                                                title: 'Screen Reader Announcements',
                                                desc: 'Emit ARIA-live announcements on saves, task runs, and checkpoints',
                                            },
                                        ] as Array<{ key: keyof AccessibilityPrefs; title: string; desc: string }>
                                    ).map((opt) => {
                                        const enabled = activeProfile.settings.accessibility[opt.key];
                                        return (
                                            <div key={opt.key} className="flex items-center justify-between gap-3 pt-1">
                                                <div>
                                                    <div className="text-xs font-medium text-[#16151f] dark:text-[#f3f2f8]">{opt.title}</div>
                                                    <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">{opt.desc}</div>
                                                </div>
                                                <button
                                                    type="button"
                                                    onClick={() =>
                                                        updateActiveProfileSettings((prev) => ({
                                                            ...prev,
                                                            accessibility: {
                                                                ...prev.accessibility,
                                                                [opt.key]: !enabled,
                                                            },
                                                        }))
                                                    }
                                                    className={`w-9 h-5 rounded-full transition-colors relative shrink-0 ${
                                                        enabled ? 'bg-[#7c5cff]' : 'bg-[rgba(22,21,40,0.2)] dark:bg-[rgba(255,255,255,0.2)]'
                                                    }`}
                                                >
                                                    <div
                                                        className={`w-3.5 h-3.5 rounded-full bg-white transition-transform absolute top-[3px] ${
                                                            enabled ? 'left-5' : 'left-1'
                                                        }`}
                                                    />
                                                </button>
                                            </div>
                                        );
                                    })}
                                </div>

                                {/* Keybindings Editor */}
                                <div className="rounded-xl border border-[rgba(22,21,40,0.10)] dark:border-[rgba(255,255,255,0.08)] bg-[#f7f7fc] dark:bg-[#1a1829] p-4 space-y-3">
                                    <div className="flex items-center justify-between gap-2">
                                        <div>
                                            <div className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8] uppercase tracking-wider">
                                                Keyboard Shortcuts (Keybindings)
                                            </div>
                                            <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                                                Click a shortcut field and press a new combo (or reset to default). Imports from VS Code &amp; Antigravity automatically.
                                            </div>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => updateActiveProfileSettings((prev) => ({ ...prev, keybindings: {} }))}
                                            className="px-2.5 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-[11px] bg-white dark:bg-[#141320] hover:border-[#7c5cff]"
                                        >
                                            Reset All
                                        </button>
                                    </div>
                                    <div className="space-y-1.5 max-h-[240px] overflow-y-auto pr-1">
                                        {DEFAULT_KEYBINDINGS.map((kb) => {
                                            const currentCombo = getEffectiveShortcut(kb.commandId, activeProfile.settings.keybindings);
                                            const isCustomized = Boolean(activeProfile.settings.keybindings[kb.commandId]);
                                            const isCapturing = capturingCmdId === kb.commandId;
                                            return (
                                                <div
                                                    key={kb.commandId}
                                                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#141320] border border-[rgba(22,21,40,0.08)] dark:border-white/10 text-[11px]"
                                                >
                                                    <div className="min-w-0">
                                                        <span className="font-medium text-[#16151f] dark:text-[#f3f2f8]">{kb.title}</span>
                                                        <span className="ml-2 text-[10px] font-mono text-[#7c7994]">{kb.category} · {kb.commandId}</span>
                                                    </div>
                                                    <div className="flex items-center gap-1.5 shrink-0">
                                                        <input
                                                            type="text"
                                                            readOnly
                                                            value={isCapturing ? 'Press keys…' : currentCombo}
                                                            onFocus={() => setCapturingCmdId(kb.commandId)}
                                                            onBlur={() => setCapturingCmdId(null)}
                                                            onKeyDown={(e) => {
                                                                e.preventDefault();
                                                                e.stopPropagation();
                                                                if (e.key === 'Escape') {
                                                                    setCapturingCmdId(null);
                                                                    return;
                                                                }
                                                                const combo = eventToShortcutCombo(e);
                                                                if (!combo) return;
                                                                const norm = normalizeShortcutCombo(combo);
                                                                if (!norm) return;
                                                                updateActiveProfileSettings((prev) => ({
                                                                    ...prev,
                                                                    keybindings: { ...prev.keybindings, [kb.commandId]: norm },
                                                                }));
                                                                setCapturingCmdId(null);
                                                            }}
                                                            title="Focus and press new key combination"
                                                            className={`w-28 text-center font-mono text-[11px] px-2 py-0.5 rounded border outline-none cursor-pointer ${
                                                                isCapturing
                                                                    ? 'border-[#7c5cff] bg-[#7c5cff]/10 text-[#5838d6] dark:text-[#a78bfa]'
                                                                    : isCustomized
                                                                        ? 'border-[#7c5cff]/40 bg-[#7c5cff]/5 text-[#5838d6] dark:text-[#a78bfa]'
                                                                        : 'border-black/10 dark:border-white/15 bg-[#f7f7fc] dark:bg-[#1a1829]'
                                                            }`}
                                                        />
                                                        {isCustomized && (
                                                            <button
                                                                type="button"
                                                                title={`Reset to ${kb.defaultShortcut}`}
                                                                onClick={() => {
                                                                    updateActiveProfileSettings((prev) => {
                                                                        const nextKb = { ...prev.keybindings };
                                                                        delete nextKb[kb.commandId];
                                                                        return { ...prev, keybindings: nextKb };
                                                                    });
                                                                }}
                                                                className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 text-[#6d6b80]"
                                                            >
                                                                <RotateCcw size={11} />
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            </div>
                        )}

                        {activeTab === 'protocols' && (
                            <ProtocolsTab
                                workspaceRoot={workspaceRoot}
                                inputCls={inputCls}
                                onChanged={onProtocolsOrContextChanged}
                            />
                        )}

                        {activeTab === 'context' && (
                            <ContextTab
                                workspaceRoot={workspaceRoot}
                                inputCls={inputCls}
                                onChanged={onProtocolsOrContextChanged}
                            />
                        )}

                        {activeTab === 'plugins' && (
                            <PluginsRegistryTab
                                workspaceRoot={workspaceRoot}
                                inputCls={inputCls}
                                onChanged={onProtocolsOrContextChanged}
                            />
                        )}

                        {activeTab === 'automation' && (
                            <AutomationTab
                                workspaceRoot={workspaceRoot}
                                inputCls={inputCls}
                            />
                        )}

                        {activeTab === 'remote' && (
                            <RemoteControlTab
                                workspaceRoot={workspaceRoot}
                                inputCls={inputCls}
                            />
                        )}

                        {activeTab === 'migrate' && (
                            <MigrateTab
                                workspaceRoot={workspaceRoot}
                                inputCls={inputCls}
                                onApplyEditorPrefs={(prefs) => {
                                    if (workspaceProps) {
                                        if (typeof prefs.fontSize === 'number') {
                                            workspaceProps.onChangeFontSize(prefs.fontSize);
                                        }
                                        if (typeof prefs.tabSize === 'number') {
                                            workspaceProps.onChangeTabSize(prefs.tabSize);
                                        }
                                        if (typeof prefs.minimap === 'boolean' && prefs.minimap !== workspaceProps.minimap) {
                                            workspaceProps.onToggleMinimap();
                                        }
                                    }
                                    if (Array.isArray(prefs.keybindings) && prefs.keybindings.length > 0) {
                                        const mappedKb = mapVsCodeKeybindingsToShilpi(prefs.keybindings);
                                        if (Object.keys(mappedKb).length > 0) {
                                            updateActiveProfileSettings((prev) => ({
                                                ...prev,
                                                keybindings: { ...prev.keybindings, ...mappedKb },
                                            }));
                                        }
                                    }
                                    onProtocolsOrContextChanged?.();
                                }}
                            />
                        )}

                        {activeTab === 'security' && (
                            <SecurityTab
                                workspaceRoot={workspaceRoot}
                                inputCls={inputCls}
                            />
                        )}
                    </div>

                    {/* Footer */}
                    <div className="px-6 py-3.5 border-t border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] bg-black/[0.02] dark:bg-white/[0.02] flex items-center justify-between gap-3 flex-wrap">
                        <div className="text-[11px] min-h-[16px]">
                            {saveStatus && (
                                <span
                                    className={`flex items-center gap-1.5 ${
                                        saveStatus.ok
                                            ? 'text-emerald-700 dark:text-emerald-300'
                                            : 'text-amber-700 dark:text-amber-300'
                                    }`}
                                >
                                    {saveStatus.ok ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />}
                                    <span>{saveStatus.msg}</span>
                                </span>
                            )}
                        </div>

                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={onClose}
                                className="px-3.5 py-1.5 rounded-xl border border-[rgba(22,21,40,0.12)] dark:border-white/10 text-xs font-medium text-[#16151f] dark:text-[#f3f2f8] hover:bg-black/[0.04] dark:hover:bg-white/[0.05] transition-colors"
                            >
                                Close
                            </button>
                            <button
                                type="button"
                                onClick={() => void handleSave(false)}
                                disabled={saving}
                                className="px-3.5 py-1.5 rounded-xl border border-[#7c5cff] text-[#5838d6] dark:text-[#a78bfa] hover:bg-[#7c5cff]/10 text-xs font-medium transition-colors disabled:opacity-50"
                            >
                                {saving ? 'Applying...' : 'Apply'}
                            </button>
                            <button
                                type="button"
                                onClick={() => void handleSave(true)}
                                disabled={saving}
                                className="px-4 py-1.5 rounded-xl bg-[#5838d6] hover:bg-[#492bb8] text-white text-xs font-medium shadow-sm transition-colors disabled:opacity-50"
                            >
                                {saving ? 'Saving...' : 'Save & Close'}
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );

    if (typeof document === 'undefined') return modal;
    return createPortal(modal, document.body);
};
