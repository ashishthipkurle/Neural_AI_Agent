import type { editor } from 'monaco-editor';

export const NEURAL_LIGHT_MONACO_THEME: editor.IStandaloneThemeData = {
    base: 'vs',
    inherit: true,
    rules: [
        { token: 'comment', foreground: '8a879c', fontStyle: 'italic' },
        { token: 'string', foreground: '0f9d74' },
        { token: 'keyword', foreground: '7c4dff', fontStyle: 'bold' },
        { token: 'tag', foreground: '0369a1' },
        { token: 'type', foreground: 'b4377a' },
        { token: 'class', foreground: 'b4377a' },
        { token: 'identifier', foreground: '16151f' },
        { token: 'number', foreground: 'd97706' },
        { token: 'attribute.name', foreground: 'b45309' },
        { token: 'attribute.value', foreground: '0f9d74' },
        { token: 'delimiter', foreground: '6d6b80' },
        { token: 'operator', foreground: '7c4dff' }
    ],
    colors: {
        'editor.background': '#ffffff',
        'editor.foreground': '#16151f',
        'editorCursor.foreground': '#7c5cff',
        'editor.lineHighlightBackground': '#7c5cff12',
        'editorLineNumber.foreground': '#b3b1c4',
        'editorLineNumber.activeForeground': '#7c5cff',
        'editor.selectionBackground': '#7c5cff26',
        'editor.inactiveSelectionBackground': '#7c5cff15',
        'editorIndentGuide.background': '#eceef6',
        'editorIndentGuide.activeBackground': '#7c5cff40',
        'editorGutter.background': '#ffffff',
        'editorGutter.modifiedBackground': '#d97706',
        'editorGutter.addedBackground': '#0f9d74',
        'editorGutter.deletedBackground': '#e5484d',
        'diffEditor.insertedTextBackground': '#0f9d741a',
        'diffEditor.removedTextBackground': '#e5484d1a',
        'scrollbar.shadow': '#16151f0d',
        'minimap.background': '#f7f8fc',
        'minimap.selectionHighlight': '#7c5cff44',
        'minimap.findMatchHighlight': '#d9770688',
        'minimap.errorHighlight': '#e5484d',
        'minimap.warningHighlight': '#d97706',
        'minimapSlider.background': '#7c5cff1f',
        'minimapSlider.hoverBackground': '#7c5cff36',
        'minimapSlider.activeBackground': '#7c5cff52',
        'minimapGutter.addedBackground': '#0f9d74',
        'minimapGutter.modifiedBackground': '#d97706',
        'minimapGutter.deletedBackground': '#e5484d'
    }
};

export const NEURAL_DARK_MONACO_THEME: editor.IStandaloneThemeData = {
    base: 'vs-dark',
    inherit: true,
    rules: [
        { token: 'comment', foreground: '6c6984', fontStyle: 'italic' },
        { token: 'string', foreground: '10b981' },
        { token: 'keyword', foreground: '8e72ff', fontStyle: 'bold' },
        { token: 'tag', foreground: '38bdf8' },
        { token: 'type', foreground: 'ec4899' },
        { token: 'class', foreground: 'ec4899' },
        { token: 'identifier', foreground: 'f3f2f8' },
        { token: 'number', foreground: 'f59e0b' },
        { token: 'attribute.name', foreground: 'fbbf24' },
        { token: 'attribute.value', foreground: '10b981' },
        { token: 'delimiter', foreground: '9a97b0' },
        { token: 'operator', foreground: '8e72ff' }
    ],
    colors: {
        'editor.background': '#11101a',
        'editor.foreground': '#f3f2f8',
        'editorCursor.foreground': '#8e72ff',
        'editor.lineHighlightBackground': '#8e72ff15',
        'editorLineNumber.foreground': '#54526d',
        'editorLineNumber.activeForeground': '#8e72ff',
        'editor.selectionBackground': '#8e72ff33',
        'editor.inactiveSelectionBackground': '#8e72ff1a',
        'editorIndentGuide.background': '#1f1d2e',
        'editorIndentGuide.activeBackground': '#8e72ff4d',
        'editorGutter.background': '#11101a',
        'editorGutter.modifiedBackground': '#f59e0b',
        'editorGutter.addedBackground': '#10b981',
        'editorGutter.deletedBackground': '#f43f5e',
        'diffEditor.insertedTextBackground': '#10b98126',
        'diffEditor.removedTextBackground': '#f43f5e26',
        'scrollbar.shadow': '#00000033',
        'minimap.background': '#141320',
        'minimap.selectionHighlight': '#8e72ff55',
        'minimap.findMatchHighlight': '#f59e0b88',
        'minimap.errorHighlight': '#f43f5e',
        'minimap.warningHighlight': '#f59e0b',
        'minimapSlider.background': '#ffffff1a',
        'minimapSlider.hoverBackground': '#ffffff2e',
        'minimapSlider.activeBackground': '#ffffff40',
        'minimapGutter.addedBackground': '#10b981',
        'minimapGutter.modifiedBackground': '#f59e0b',
        'minimapGutter.deletedBackground': '#f43f5e'
    }
};

export function registerMonacoThemes(monacoInstance: any) {
    if (!monacoInstance?.editor?.defineTheme) return;
    monacoInstance.editor.defineTheme('neural-light', NEURAL_LIGHT_MONACO_THEME);
    monacoInstance.editor.defineTheme('neural-dark', NEURAL_DARK_MONACO_THEME);
}

function normalizeMonacoHex(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const hex = raw.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(hex) || /^[0-9a-fA-F]{8}$/.test(hex)) {
        return hex;
    }
    if (/^[0-9a-fA-F]{3}$/.test(hex)) {
        return hex.split('').map((c) => c + c).join('');
    }
    return undefined;
}

export function sanitizeExtensionThemeId(extensionId: string, label: string): string {
    const slug = `${extensionId}-${label}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
    return `ext-${slug || 'custom'}`;
}

export function convertVsCodeThemeToMonaco(themeJson: any): editor.IStandaloneThemeData {
    const rawType = String(themeJson?.type || themeJson?.uiTheme || 'dark').toLowerCase();
    const isLight = rawType.includes('light') || rawType === 'vs';
    const base: 'vs' | 'vs-dark' = isLight ? 'vs' : 'vs-dark';

    const rules: editor.ITokenThemeRule[] = [];
    const tokenColors = Array.isArray(themeJson?.tokenColors) ? themeJson.tokenColors : [];
    for (const tc of tokenColors) {
        if (!tc || typeof tc !== 'object' || !tc.settings) continue;
        const fg = normalizeMonacoHex(tc.settings.foreground);
        const bg = normalizeMonacoHex(tc.settings.background);
        const fontStyle = typeof tc.settings.fontStyle === 'string' ? tc.settings.fontStyle : undefined;
        const scopes = Array.isArray(tc.scope)
            ? tc.scope
            : typeof tc.scope === 'string'
            ? tc.scope.split(',').map((s: string) => s.trim())
            : [''];
        for (const scope of scopes) {
            if (!scope && !fg && !bg && !fontStyle) continue;
            const rule: editor.ITokenThemeRule = { token: String(scope || '') };
            if (fg) rule.foreground = fg;
            if (bg) rule.background = bg;
            if (fontStyle) rule.fontStyle = fontStyle;
            rules.push(rule);
        }
    }

    const colors: Record<string, string> = {};
    if (themeJson?.colors && typeof themeJson.colors === 'object') {
        for (const [k, v] of Object.entries(themeJson.colors)) {
            if (typeof v === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(v.trim())) {
                colors[k] = v.trim();
            }
        }
    }

    return {
        base,
        inherit: true,
        rules,
        colors,
    };
}
