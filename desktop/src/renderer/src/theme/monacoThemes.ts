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
        'diffEditor.removedTextBackground': '#e5484d1a'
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
        'diffEditor.removedTextBackground': '#f43f5e26'
    }
};

export function registerMonacoThemes(monacoInstance: any) {
    if (!monacoInstance?.editor?.defineTheme) return;
    monacoInstance.editor.defineTheme('neural-light', NEURAL_LIGHT_MONACO_THEME);
    monacoInstance.editor.defineTheme('neural-dark', NEURAL_DARK_MONACO_THEME);
}
