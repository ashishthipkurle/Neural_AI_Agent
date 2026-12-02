export type SupportedLocale = 'en' | 'hi' | 'es' | 'ja' | 'de' | 'fr';

export const LOCALE_LABELS: Record<SupportedLocale, string> = {
    en: 'English (en)',
    hi: 'हिन्दी (hi)',
    es: 'Español (es)',
    ja: '日本語 (ja)',
    de: 'Deutsch (de)',
    fr: 'Français (fr)',
};

export interface AccessibilityPrefs {
    reducedMotion: boolean;
    highContrastFocus: boolean;
    screenReaderMode: boolean;
}

export const DEFAULT_ACCESSIBILITY_PREFS: AccessibilityPrefs = {
    reducedMotion: false,
    highContrastFocus: false,
    screenReaderMode: false,
};

export type KeybindingCommandId =
    | 'file:quickOpen'
    | 'workbench:commandPalette'
    | 'agent:inlineEdit'
    | 'file:save'
    | 'file:closeTab'
    | 'workbench:toggleSidebar'
    | 'workbench:toggleTerminal'
    | 'search:findInFiles'
    | 'git:focusSourceControl'
    | 'testing:focusPanel'
    | 'editor:toggleWordWrap'
    | 'agent:nextEdit'
    | 'agent:prevEdit'
    | 'workbench:openSettings';

export interface KeybindingDefinition {
    commandId: KeybindingCommandId;
    title: string;
    category: string;
    defaultShortcut: string;
}

export const DEFAULT_KEYBINDINGS: KeybindingDefinition[] = [
    { commandId: 'file:quickOpen', title: 'Quick Open File', category: 'File', defaultShortcut: 'Ctrl+P' },
    { commandId: 'workbench:commandPalette', title: 'Show All Commands', category: 'Workbench', defaultShortcut: 'Ctrl+Shift+P' },
    { commandId: 'agent:inlineEdit', title: 'Inline Edit Selection', category: 'Agent', defaultShortcut: 'Ctrl+K' },
    { commandId: 'file:save', title: 'Save Active File', category: 'File', defaultShortcut: 'Ctrl+S' },
    { commandId: 'file:closeTab', title: 'Close Active Editor Tab', category: 'File', defaultShortcut: 'Ctrl+W' },
    { commandId: 'workbench:toggleSidebar', title: 'Toggle Primary Sidebar', category: 'View', defaultShortcut: 'Ctrl+B' },
    { commandId: 'workbench:toggleTerminal', title: 'Toggle Integrated Terminal', category: 'Terminal', defaultShortcut: 'Ctrl+`' },
    { commandId: 'search:findInFiles', title: 'Find in Files', category: 'Search', defaultShortcut: 'Ctrl+Shift+F' },
    { commandId: 'git:focusSourceControl', title: 'Focus Source Control', category: 'Git', defaultShortcut: 'Ctrl+Shift+G' },
    { commandId: 'testing:focusPanel', title: 'Focus Test Explorer', category: 'Testing', defaultShortcut: 'Ctrl+Shift+T' },
    { commandId: 'editor:toggleWordWrap', title: 'Toggle Word Wrap', category: 'Editor', defaultShortcut: 'Alt+Z' },
    { commandId: 'agent:nextEdit', title: 'Jump to Next-Edit Suggestion', category: 'Agent', defaultShortcut: 'Alt+N' },
    { commandId: 'agent:prevEdit', title: 'Jump to Previous Next-Edit Suggestion', category: 'Agent', defaultShortcut: 'Alt+P' },
    { commandId: 'workbench:openSettings', title: 'Open Preferences / Settings', category: 'Workbench', defaultShortcut: 'Ctrl+,' },
];

export type LocaleStringKey =
    | 'settings'
    | 'profiles'
    | 'keybindings'
    | 'accessibility'
    | 'localization'
    | 'explorer'
    | 'search'
    | 'sourceControl'
    | 'extensions'
    | 'testing'
    | 'terminal'
    | 'problems'
    | 'output'
    | 'runTasks'
    | 'saveFile';

const LOCALE_STRINGS: Record<SupportedLocale, Record<LocaleStringKey, string>> = {
    en: {
        settings: 'Settings',
        profiles: 'Profiles',
        keybindings: 'Keyboard Shortcuts',
        accessibility: 'Accessibility',
        localization: 'Display Language',
        explorer: 'Explorer',
        search: 'Search',
        sourceControl: 'Source Control',
        extensions: 'Extensions',
        testing: 'Testing',
        terminal: 'Terminal',
        problems: 'Problems',
        output: 'Output',
        runTasks: 'Run Task',
        saveFile: 'Save',
    },
    hi: {
        settings: 'सेटिंग्स',
        profiles: 'प्रोफ़ाइल',
        keybindings: 'कीबोर्ड शॉर्टकट',
        accessibility: 'सुगम्यता (Accessibility)',
        localization: 'प्रदर्शन भाषा',
        explorer: 'फ़ाइल एक्सप्लोरर',
        search: 'खोजें',
        sourceControl: 'सोर्स कंट्रोल',
        extensions: 'एक्सटेंशन',
        testing: 'टेस्टिंग',
        terminal: 'टर्मिनल',
        problems: 'समस्याएँ',
        output: 'आउटपुट',
        runTasks: 'कार्य चलाएँ',
        saveFile: 'सहेजें',
    },
    es: {
        settings: 'Configuración',
        profiles: 'Perfiles',
        keybindings: 'Atajos de teclado',
        accessibility: 'Accesibilidad',
        localization: 'Idioma',
        explorer: 'Explorador',
        search: 'Buscar',
        sourceControl: 'Control de código',
        extensions: 'Extensiones',
        testing: 'Pruebas',
        terminal: 'Terminal',
        problems: 'Problemas',
        output: 'Salida',
        runTasks: 'Ejecutar tarea',
        saveFile: 'Guardar',
    },
    ja: {
        settings: '設定',
        profiles: 'プロファイル',
        keybindings: 'キーボード ショートカット',
        accessibility: 'アクセシビリティ',
        localization: '表示言語',
        explorer: 'エクスプローラー',
        search: '検索',
        sourceControl: 'ソース管理',
        extensions: '拡張機能',
        testing: 'テスト',
        terminal: 'ターミナル',
        problems: '問題',
        output: '出力',
        runTasks: 'タスクを実行',
        saveFile: '保存',
    },
    de: {
        settings: 'Einstellungen',
        profiles: 'Profile',
        keybindings: 'Tastenkombinationen',
        accessibility: 'Barrierefreiheit',
        localization: 'Anzeigesprache',
        explorer: 'Explorer',
        search: 'Suche',
        sourceControl: 'Quellcodeverwaltung',
        extensions: 'Erweiterungen',
        testing: 'Tests',
        terminal: 'Terminal',
        problems: 'Probleme',
        output: 'Ausgabe',
        runTasks: 'Aufgabe ausführen',
        saveFile: 'Speichern',
    },
    fr: {
        settings: 'Paramètres',
        profiles: 'Profils',
        keybindings: 'Raccourcis clavier',
        accessibility: 'Accessibilité',
        localization: 'Langue d’affichage',
        explorer: 'Explorateur',
        search: 'Rechercher',
        sourceControl: 'Contrôle de code',
        extensions: 'Extensions',
        testing: 'Tests',
        terminal: 'Terminal',
        problems: 'Problèmes',
        output: 'Sortie',
        runTasks: 'Exécuter une tâche',
        saveFile: 'Enregistrer',
    },
};

export function tLocale(locale: SupportedLocale | string | undefined, key: LocaleStringKey): string {
    const norm = (locale && locale in LOCALE_STRINGS ? locale : 'en') as SupportedLocale;
    return LOCALE_STRINGS[norm][key] || LOCALE_STRINGS.en[key];
}

export function normalizeShortcutCombo(raw: string): string {
    const cleaned = String(raw || '').trim();
    if (!cleaned) return '';
    const rawParts = cleaned
        .split('+')
        .map((p) => p.trim())
        .filter(Boolean);
    let hasCtrl = false;
    let hasAlt = false;
    let hasShift = false;
    let keyToken = '';

    for (const part of rawParts) {
        const low = part.toLowerCase();
        if (low === 'ctrl' || low === 'control' || low === 'cmd' || low === 'meta' || low === 'mod' || low === 'ctrlcmd') {
            hasCtrl = true;
        } else if (low === 'alt' || low === 'option') {
            hasAlt = true;
        } else if (low === 'shift') {
            hasShift = true;
        } else {
            keyToken = low === 'backquote' || low === '`' ? '`' : low === 'comma' || low === ',' ? ',' : part.length === 1 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1);
        }
    }

    if (!keyToken) return '';
    const out: string[] = [];
    if (hasCtrl) out.push('Ctrl');
    if (hasAlt) out.push('Alt');
    if (hasShift) out.push('Shift');
    out.push(keyToken);
    return out.join('+');
}

export function eventToShortcutCombo(
    e: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'key'>
): string {
    const keyRaw = String(e.key || '');
    const lowKey = keyRaw.toLowerCase();
    if (!keyRaw || lowKey === 'control' || lowKey === 'shift' || lowKey === 'alt' || lowKey === 'meta') {
        return '';
    }
    const parts: string[] = [];
    if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    const keyLabel = keyRaw === '`' ? '`' : keyRaw === ',' ? ',' : keyRaw.length === 1 ? keyRaw.toUpperCase() : keyRaw;
    parts.push(keyLabel);
    return parts.join('+');
}

export function matchesShortcut(
    e: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'key'>,
    combo: string
): boolean {
    const normalizedTarget = normalizeShortcutCombo(combo);
    if (!normalizedTarget) return false;
    return eventToShortcutCombo(e) === normalizedTarget;
}

const VSCODE_COMMAND_MAP: Record<string, KeybindingCommandId> = {
    'workbench.action.quickopen': 'file:quickOpen',
    'workbench.action.showcommands': 'workbench:commandPalette',
    'workbench.action.files.save': 'file:save',
    'workbench.action.closeactiveeditor': 'file:closeTab',
    'workbench.action.togglesidebarvisibility': 'workbench:toggleSidebar',
    'workbench.action.terminal.toggleterminal': 'workbench:toggleTerminal',
    'workbench.action.findinfiles': 'search:findInFiles',
    'workbench.view.scm': 'git:focusSourceControl',
    'workbench.view.testing': 'testing:focusPanel',
    'editor.action.togglewordwrap': 'editor:toggleWordWrap',
    'inlinechat.start': 'agent:inlineEdit',
    'workbench.action.opensettings': 'workbench:openSettings',
};

export function mapVsCodeKeybindingsToShilpi(
    entries: Array<{ key?: string; command?: string; when?: string }>
): Partial<Record<KeybindingCommandId, string>> {
    const mapped: Partial<Record<KeybindingCommandId, string>> = {};
    for (const entry of entries || []) {
        const rawCmd = String(entry?.command || '').trim();
        if (!rawCmd || rawCmd.startsWith('-')) continue;
        const shilpiCmd = VSCODE_COMMAND_MAP[rawCmd.toLowerCase()];
        if (!shilpiCmd) continue;
        const normalized = normalizeShortcutCombo(String(entry?.key || ''));
        if (normalized) {
            mapped[shilpiCmd] = normalized;
        }
    }
    return mapped;
}

export function getEffectiveShortcut(
    commandId: KeybindingCommandId,
    overrides?: Partial<Record<KeybindingCommandId, string>>
): string {
    const custom = overrides?.[commandId];
    if (custom) return normalizeShortcutCombo(custom) || custom;
    const def = DEFAULT_KEYBINDINGS.find((k) => k.commandId === commandId);
    return def?.defaultShortcut || '';
}

export interface IdeProfileSettings {
    themeMode: 'light' | 'dark';
    fontSize: number;
    tabSize: number;
    minimap: boolean;
    wordWrap: 'on' | 'off';
    locale: SupportedLocale;
    accessibility: AccessibilityPrefs;
    keybindings: Partial<Record<KeybindingCommandId, string>>;
}

export interface IdeProfile {
    id: string;
    name: string;
    description?: string;
    builtIn?: boolean;
    updatedAt: number;
    settings: IdeProfileSettings;
}

export interface ProfilesStoreState {
    activeProfileId: string;
    profiles: IdeProfile[];
}

export interface StorageLike {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

const PROFILES_STORAGE_KEY = 'shilpi_ide_profiles_v1';
export const WORKBENCH_PREFS_EVENT = 'shilpi-workbench-prefs-changed';

export function createSeedProfiles(now = Date.now()): IdeProfile[] {
    return [
        {
            id: 'default',
            name: 'Default',
            description: 'Standard Shilpi IDE & Agent workbench',
            builtIn: true,
            updatedAt: now,
            settings: {
                themeMode: 'light',
                fontSize: 13.5,
                tabSize: 2,
                minimap: true,
                wordWrap: 'off',
                locale: 'en',
                accessibility: { ...DEFAULT_ACCESSIBILITY_PREFS },
                keybindings: {},
            },
        },
        {
            id: 'focus',
            name: 'Minimal Focus',
            description: 'Clean reading setup without minimap clutter and reduced motion',
            builtIn: true,
            updatedAt: now,
            settings: {
                themeMode: 'light',
                fontSize: 14,
                tabSize: 2,
                minimap: false,
                wordWrap: 'on',
                locale: 'en',
                accessibility: {
                    reducedMotion: true,
                    highContrastFocus: false,
                    screenReaderMode: false,
                },
                keybindings: {},
            },
        },
        {
            id: 'pair-review',
            name: 'AI Pair & Accessible',
            description: 'High-contrast focus rings and screen-reader status announcements',
            builtIn: true,
            updatedAt: now,
            settings: {
                themeMode: 'dark',
                fontSize: 14,
                tabSize: 4,
                minimap: true,
                wordWrap: 'on',
                locale: 'en',
                accessibility: {
                    reducedMotion: false,
                    highContrastFocus: true,
                    screenReaderMode: true,
                },
                keybindings: {},
            },
        },
    ];
}

function getDefaultStorage(): StorageLike | null {
    try {
        if (typeof localStorage !== 'undefined') return localStorage;
    } catch {
        // ignore sandboxed storage failure
    }
    return null;
}

export function loadProfilesState(storage: StorageLike | null = getDefaultStorage()): ProfilesStoreState {
    const seeds = createSeedProfiles();
    if (!storage) {
        return { activeProfileId: 'default', profiles: seeds };
    }
    try {
        const raw = storage.getItem(PROFILES_STORAGE_KEY);
        if (!raw) {
            return { activeProfileId: 'default', profiles: seeds };
        }
        const parsed = JSON.parse(raw) as Partial<ProfilesStoreState>;
        const list = Array.isArray(parsed.profiles) && parsed.profiles.length > 0 ? parsed.profiles : seeds;
        const activeId =
            parsed.activeProfileId && list.some((p) => p.id === parsed.activeProfileId)
                ? parsed.activeProfileId
                : list[0].id;
        return { activeProfileId: activeId, profiles: list };
    } catch {
        return { activeProfileId: 'default', profiles: seeds };
    }
}

export function saveProfilesState(
    state: ProfilesStoreState,
    storage: StorageLike | null = getDefaultStorage()
): void {
    if (storage) {
        try {
            storage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(state));
        } catch {
            // ignore quota issues
        }
    }
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent(WORKBENCH_PREFS_EVENT, { detail: state }));
    }
}

export function getActiveProfile(state: ProfilesStoreState): IdeProfile {
    return state.profiles.find((p) => p.id === state.activeProfileId) || state.profiles[0] || createSeedProfiles()[0];
}

export function switchActiveProfile(state: ProfilesStoreState, profileId: string): ProfilesStoreState {
    if (!state.profiles.some((p) => p.id === profileId)) return state;
    return { ...state, activeProfileId: profileId };
}

export function upsertCustomProfile(
    state: ProfilesStoreState,
    profile: Omit<IdeProfile, 'id' | 'updatedAt'> & { id?: string }
): ProfilesStoreState {
    const id =
        profile.id ||
        `profile-${profile.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || Date.now()}`;
    const entry: IdeProfile = {
        ...profile,
        id,
        updatedAt: Date.now(),
    };
    const exists = state.profiles.some((p) => p.id === id);
    const profiles = exists
        ? state.profiles.map((p) => (p.id === id ? entry : p))
        : [...state.profiles, entry];
    return {
        activeProfileId: id,
        profiles,
    };
}

export function deleteCustomProfile(state: ProfilesStoreState, profileId: string): ProfilesStoreState {
    const target = state.profiles.find((p) => p.id === profileId);
    if (!target || target.builtIn || state.profiles.length <= 1) return state;
    const profiles = state.profiles.filter((p) => p.id !== profileId);
    const activeProfileId = state.activeProfileId === profileId ? profiles[0].id : state.activeProfileId;
    return { activeProfileId, profiles };
}

export function exportProfileBundle(profile: IdeProfile): string {
    return JSON.stringify({ schema: 'shilpi.profile.v1', profile }, null, 2);
}

export function importProfileBundle(rawJson: string): IdeProfile {
    const parsed = JSON.parse(rawJson);
    const candidate = parsed?.profile && typeof parsed.profile === 'object' ? parsed.profile : parsed;
    if (!candidate || typeof candidate.name !== 'string' || !candidate.settings) {
        throw new Error('Invalid Shilpi profile JSON bundle.');
    }
    return {
        id: `imported-${Date.now()}`,
        name: String(candidate.name).trim(),
        description: candidate.description ? String(candidate.description) : 'Imported profile',
        builtIn: false,
        updatedAt: Date.now(),
        settings: {
            themeMode: candidate.settings.themeMode === 'dark' ? 'dark' : 'light',
            fontSize: typeof candidate.settings.fontSize === 'number' ? candidate.settings.fontSize : 13.5,
            tabSize: typeof candidate.settings.tabSize === 'number' ? candidate.settings.tabSize : 2,
            minimap: Boolean(candidate.settings.minimap),
            wordWrap: candidate.settings.wordWrap === 'on' ? 'on' : 'off',
            locale: (candidate.settings.locale in LOCALE_STRINGS ? candidate.settings.locale : 'en') as SupportedLocale,
            accessibility: {
                reducedMotion: Boolean(candidate.settings.accessibility?.reducedMotion),
                highContrastFocus: Boolean(candidate.settings.accessibility?.highContrastFocus),
                screenReaderMode: Boolean(candidate.settings.accessibility?.screenReaderMode),
            },
            keybindings:
                candidate.settings.keybindings && typeof candidate.settings.keybindings === 'object'
                    ? { ...candidate.settings.keybindings }
                    : {},
        },
    };
}

export function applyAccessibilityToDocument(prefs: AccessibilityPrefs, locale: SupportedLocale): void {
    if (typeof document === 'undefined' || !document.documentElement) return;
    const root = document.documentElement;
    root.lang = locale || 'en';
    root.dataset.reducedMotion = prefs.reducedMotion ? 'true' : 'false';
    root.dataset.highContrastFocus = prefs.highContrastFocus ? 'true' : 'false';
    root.dataset.screenReader = prefs.screenReaderMode ? 'true' : 'false';
}

export function announceAccessibilityMessage(message: string, enabled = true): void {
    if (!enabled || !message || typeof document === 'undefined') return;
    let region = document.getElementById('shilpi-a11y-announcer');
    if (!region) {
        region = document.createElement('div');
        region.id = 'shilpi-a11y-announcer';
        region.setAttribute('aria-live', 'polite');
        region.setAttribute('aria-atomic', 'true');
        region.style.position = 'fixed';
        region.style.width = '1px';
        region.style.height = '1px';
        region.style.overflow = 'hidden';
        region.style.clip = 'rect(0 0 0 0)';
        region.style.whiteSpace = 'nowrap';
        document.body?.appendChild(region);
    }
    region.textContent = message;
}
