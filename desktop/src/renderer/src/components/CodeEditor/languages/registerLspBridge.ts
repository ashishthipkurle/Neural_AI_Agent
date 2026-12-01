/**
 * registerLspBridge.ts
 *
 * Registers Monaco language providers (completion, hover, definition, signature help,
 * document symbols, code actions) that delegate to the real LSP servers via IPC.
 *
 * Also listens for `lsp:diagnostics` push events and updates Monaco markers.
 */
import type * as MonacoType from 'monaco-editor';

const LSP_MARKER_OWNER = 'sutra-lsp';

// Language IDs that have LSP support
const LSP_LANGUAGES = [
    'typescript', 'typescriptreact', 'javascript', 'javascriptreact',
    'python',
    'rust',
    'go',
    'c', 'cpp', 'cuda', 'objective-c', 'objective-cpp',
];

// Map Monaco language IDs to standard LSP language IDs
function normalizeLanguageId(monacoLangId: string): string {
    const map: Record<string, string> = {
        'typescriptreact': 'typescriptreact',
        'javascriptreact': 'javascriptreact',
    };
    return map[monacoLangId] || monacoLangId;
}

function normalizeFsPath(p: string): string {
    return (p || '').replace(/\\/g, '/').toLowerCase();
}

function filePathFromUri(uri: MonacoType.Uri): string {
    // Handle Monaco URIs whether created via Uri.file(...) or Uri.parse('D:\\foo\\bar.ts')
    if (uri.scheme && /^[a-zA-Z]$/.test(uri.scheme)) {
        const cleaned = (uri.path || '').replace(/^\/+/, '');
        return `${uri.scheme.toUpperCase()}:${pathJoinSlash(cleaned)}`.replace(/\//g, '\\');
    }
    const raw = uri.toString(true);
    if (raw.startsWith('file:///')) {
        const decoded = decodeURIComponent(raw.slice(8));
        if (/^[A-Za-z]:/.test(decoded)) {
            return decoded.replace(/\//g, '\\');
        }
        return '/' + decoded;
    }
    return uri.fsPath || raw;
}

function pathJoinSlash(p: string): string {
    return p.startsWith('/') ? p : `/${p}`;
}

function findMatchingMonacoModel(monaco: typeof MonacoType, targetPath: string): MonacoType.editor.ITextModel | null {
    const direct = monaco.editor.getModel(monaco.Uri.file(targetPath));
    if (direct) return direct;
    const parsed = monaco.editor.getModel(monaco.Uri.parse(targetPath));
    if (parsed) return parsed;
    const normTarget = normalizeFsPath(targetPath);
    for (const model of monaco.editor.getModels()) {
        if (normalizeFsPath(filePathFromUri(model.uri)) === normTarget) {
            return model;
        }
    }
    return null;
}

let registered = false;
let diagnosticsCleanup: (() => void) | null = null;
let openerDisposable: MonacoType.IDisposable | null = null;
let bridgeOptionsRef: LspBridgeOptions = { getWorkspaceRoot: () => null };

// Track document versions per file for LSP sync
const documentVersions = new Map<string, number>();

function getNextVersion(filePath: string): number {
    const v = (documentVersions.get(filePath) || 0) + 1;
    documentVersions.set(filePath, v);
    return v;
}

export interface LspBridgeOptions {
    /** Current workspace root path (optionally resolved per file for multi-root workspaces) */
    getWorkspaceRoot: (filePath?: string) => string | null;
    /** Callback when definition jumps to a file (may be cross-file) */
    onGoToFile?: (filePath: string, line: number, character: number) => void;
}

export function registerLspBridge(monaco: typeof MonacoType, options: LspBridgeOptions): void {
    bridgeOptionsRef = options;
    if (registered) return;
    registered = true;

    const lsp = (window as any).electronAPI?.lsp || (window as any).api?.lsp;
    if (!lsp) {
        console.warn('[LSP Bridge] No LSP API available');
        return;
    }

    // Handle Ctrl+Click / F12 Go-To-Definition jumps across files cleanly
    if (typeof (monaco.editor as any).registerEditorOpener === 'function') {
        openerDisposable = (monaco.editor as any).registerEditorOpener({
            openCodeEditor: async (_source: any, resource: MonacoType.Uri, selectionOrPosition?: any) => {
                const targetPath = filePathFromUri(resource);
                const line = selectionOrPosition?.startLineNumber || selectionOrPosition?.lineNumber || 1;
                const col = selectionOrPosition?.startColumn || selectionOrPosition?.column || 1;
                if (bridgeOptionsRef.onGoToFile) {
                    bridgeOptionsRef.onGoToFile(targetPath, line, col);
                    return true;
                }
                return false;
            },
        });
    }

    // ─── Completion Provider ─────────────────────────────────────────
    for (const lang of LSP_LANGUAGES) {
        monaco.languages.registerCompletionItemProvider(lang, {
            triggerCharacters: ['.', ':', '<', '"', "'", '/', '@', '#', '(', ','],
            provideCompletionItems: async (model, position) => {
                const filePath = filePathFromUri(model.uri);
                const root = bridgeOptionsRef.getWorkspaceRoot(filePath);
                if (!root) return { suggestions: [] };
                try {
                    const items = await lsp.completion({
                        rootPath: root,
                        filePath,
                        line: position.lineNumber - 1,
                        character: position.column - 1,
                    });
                    if (!items || items.length === 0) return { suggestions: [] };

                    const word = model.getWordUntilPosition(position);
                    const range = {
                        startLineNumber: position.lineNumber,
                        startColumn: word.startColumn,
                        endLineNumber: position.lineNumber,
                        endColumn: word.endColumn,
                    };

                    return {
                        suggestions: items.map((item: any) => ({
                            label: item.label || '',
                            kind: mapCompletionKind(monaco, item.kind),
                            detail: item.detail || '',
                            documentation: typeof item.documentation === 'string'
                                ? item.documentation
                                : item.documentation?.value || '',
                            insertText: item.insertText || item.label || '',
                            insertTextRules: item.insertTextFormat === 2
                                ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
                                : undefined,
                            sortText: item.sortText || item.label,
                            range,
                        })),
                    };
                } catch (err) {
                    console.warn('[LSP] completion error:', err);
                    return { suggestions: [] };
                }
            },
        });

        // ─── Hover Provider ──────────────────────────────────────────────
        monaco.languages.registerHoverProvider(lang, {
            provideHover: async (model, position) => {
                const filePath = filePathFromUri(model.uri);
                const root = bridgeOptionsRef.getWorkspaceRoot(filePath);
                if (!root) return null;
                try {
                    const result = await lsp.hover({
                        rootPath: root,
                        filePath,
                        line: position.lineNumber - 1,
                        character: position.column - 1,
                    });
                    if (!result) return null;

                    const contents: MonacoType.IMarkdownString[] = [];
                    if (typeof result.contents === 'string') {
                        contents.push({ value: result.contents });
                    } else if (result.contents?.value) {
                        contents.push({ value: result.contents.value });
                    } else if (Array.isArray(result.contents)) {
                        for (const c of result.contents) {
                            contents.push({ value: typeof c === 'string' ? c : c.value || '' });
                        }
                    }

                    return {
                        contents,
                        range: result.range ? {
                            startLineNumber: result.range.start.line + 1,
                            startColumn: result.range.start.character + 1,
                            endLineNumber: result.range.end.line + 1,
                            endColumn: result.range.end.character + 1,
                        } : undefined,
                    };
                } catch {
                    return null;
                }
            },
        });

        // ─── Definition Provider ─────────────────────────────────────────
        monaco.languages.registerDefinitionProvider(lang, {
            provideDefinition: async (model, position) => {
                const filePath = filePathFromUri(model.uri);
                const root = bridgeOptionsRef.getWorkspaceRoot(filePath);
                if (!root) return null;
                try {
                    const result = await lsp.definition({
                        rootPath: root,
                        filePath,
                        line: position.lineNumber - 1,
                        character: position.column - 1,
                    });
                    if (!result) return null;

                    const locations = Array.isArray(result) ? result : [result];
                    return locations.map((loc: any) => {
                        const targetPath = fileUriToPath(loc.uri);
                        const existingModel = findMatchingMonacoModel(monaco, targetPath);
                        const targetUri = existingModel ? existingModel.uri : monaco.Uri.file(targetPath);

                        return {
                            uri: targetUri,
                            range: {
                                startLineNumber: (loc.range?.start?.line || 0) + 1,
                                startColumn: (loc.range?.start?.character || 0) + 1,
                                endLineNumber: (loc.range?.end?.line || 0) + 1,
                                endColumn: (loc.range?.end?.character || 0) + 1,
                            },
                        };
                    });
                } catch {
                    return null;
                }
            },
        });

        // ─── Signature Help Provider ─────────────────────────────────────
        monaco.languages.registerSignatureHelpProvider(lang, {
            signatureHelpTriggerCharacters: ['(', ','],
            signatureHelpRetriggerCharacters: [','],
            provideSignatureHelp: async (model, position) => {
                const filePath = filePathFromUri(model.uri);
                const root = bridgeOptionsRef.getWorkspaceRoot(filePath);
                if (!root) return null;
                try {
                    const result = await lsp.signatureHelp({
                        rootPath: root,
                        filePath,
                        line: position.lineNumber - 1,
                        character: position.column - 1,
                    });
                    if (!result || !result.signatures || result.signatures.length === 0) return null;

                    return {
                        value: {
                            signatures: result.signatures.map((sig: any) => ({
                                label: sig.label || '',
                                documentation: typeof sig.documentation === 'string'
                                    ? sig.documentation
                                    : sig.documentation?.value || '',
                                parameters: (sig.parameters || []).map((p: any) => ({
                                    label: typeof p.label === 'string' ? p.label : (p.label || ''),
                                    documentation: typeof p.documentation === 'string'
                                        ? p.documentation
                                        : p.documentation?.value || '',
                                })),
                            })),
                            activeSignature: result.activeSignature || 0,
                            activeParameter: result.activeParameter || 0,
                        },
                        dispose: () => {},
                    };
                } catch {
                    return null;
                }
            },
        });

        // ─── Document Symbol Provider ────────────────────────────────────
        monaco.languages.registerDocumentSymbolProvider(lang, {
            provideDocumentSymbols: async (model) => {
                const filePath = filePathFromUri(model.uri);
                const root = bridgeOptionsRef.getWorkspaceRoot(filePath);
                if (!root) return [];
                try {
                    const symbols = await lsp.documentSymbol({
                        rootPath: root,
                        filePath,
                    });
                    if (!symbols || symbols.length === 0) return [];
                    return flattenSymbols(monaco, symbols);
                } catch {
                    return [];
                }
            },
        });

        // ─── Code Action Provider ────────────────────────────────────────
        monaco.languages.registerCodeActionProvider(lang, {
            provideCodeActions: async (model, range, context) => {
                const filePath = filePathFromUri(model.uri);
                const root = bridgeOptionsRef.getWorkspaceRoot(filePath);
                if (!root) return { actions: [], dispose: () => {} };

                // Convert Monaco markers to LSP diagnostics
                const diagnostics = (context.markers || []).map((m: any) => ({
                    range: {
                        start: { line: m.startLineNumber - 1, character: m.startColumn - 1 },
                        end: { line: m.endLineNumber - 1, character: m.endColumn - 1 },
                    },
                    severity: m.severity === 8 ? 1 : m.severity === 4 ? 2 : 3,
                    code: typeof m.code === 'object' ? m.code.value : m.code,
                    source: m.source || '',
                    message: m.message || '',
                }));

                try {
                    const actions = await lsp.codeAction({
                        rootPath: root,
                        filePath,
                        range: {
                            start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
                            end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
                        },
                        diagnostics,
                    });
                    if (!actions || actions.length === 0) return { actions: [], dispose: () => {} };

                    return {
                        actions: actions.map((a: any) => {
                            const edits: MonacoType.languages.IWorkspaceTextEdit[] = [];
                            if (a.edit?.changes) {
                                for (const [uri, changes] of Object.entries(a.edit.changes as Record<string, any[]>)) {
                                    const targetPath = fileUriToPath(uri);
                                    for (const change of changes) {
                                        edits.push({
                                            resource: monaco.Uri.file(targetPath),
                                            textEdit: {
                                                range: {
                                                    startLineNumber: (change.range?.start?.line || 0) + 1,
                                                    startColumn: (change.range?.start?.character || 0) + 1,
                                                    endLineNumber: (change.range?.end?.line || 0) + 1,
                                                    endColumn: (change.range?.end?.character || 0) + 1,
                                                },
                                                text: change.newText || '',
                                            },
                                            versionId: undefined,
                                        });
                                    }
                                }
                            }
                            return {
                                title: a.title || 'Fix',
                                kind: a.kind || 'quickfix',
                                isPreferred: a.isPreferred,
                                edit: edits.length > 0 ? { edits } : undefined,
                            } as MonacoType.languages.CodeAction;
                        }),
                        dispose: () => {},
                    };
                } catch {
                    return { actions: [], dispose: () => {} };
                }
            },
        });
    }

    // ─── Diagnostics listener ────────────────────────────────────────
    if (lsp.onDiagnostics) {
        diagnosticsCleanup = lsp.onDiagnostics((data: { uri: string; diagnostics: any[]; source: string }) => {
            const filePath = fileUriToPath(data.uri);
            const model = findMatchingMonacoModel(monaco, filePath);
            if (!model) return;

            const markers: MonacoType.editor.IMarkerData[] = (data.diagnostics || []).map((d: any) => ({
                severity: mapDiagnosticSeverity(monaco, d.severity),
                startLineNumber: (d.range?.start?.line || 0) + 1,
                startColumn: (d.range?.start?.character || 0) + 1,
                endLineNumber: (d.range?.end?.line || 0) + 1,
                endColumn: (d.range?.end?.character || 0) + 1,
                message: d.message || '',
                source: d.source || data.source || 'lsp',
                code: d.code !== undefined ? String(d.code) : undefined,
            }));

            monaco.editor.setModelMarkers(model, LSP_MARKER_OWNER, markers);
        });
    }
}

/**
 * Notify LSP that a document was opened / changed / closed.
 * Call from CodeEditorView when files open/change/close.
 */
export function lspDidOpen(filePath: string, languageId: string, text: string, rootPath: string | null): void {
    if (!rootPath) return;
    const lsp = (window as any).electronAPI?.lsp || (window as any).api?.lsp;
    if (!lsp) return;
    const version = getNextVersion(filePath);
    lsp.didOpen({ rootPath, filePath, languageId, version, text }).catch(() => {});
}

export function lspDidChange(filePath: string, text: string, rootPath: string | null): void {
    if (!rootPath) return;
    const lsp = (window as any).electronAPI?.lsp || (window as any).api?.lsp;
    if (!lsp) return;
    const version = getNextVersion(filePath);
    lsp.didChange({ rootPath, filePath, version, text }).catch(() => {});
}

export function lspDidClose(filePath: string, rootPath: string | null): void {
    if (!rootPath) return;
    const lsp = (window as any).electronAPI?.lsp || (window as any).api?.lsp;
    if (!lsp) return;
    documentVersions.delete(filePath);
    lsp.didClose({ rootPath, filePath }).catch(() => {});
}

// ─── Helpers ─────────────────────────────────────────────────────────

function fileUriToPath(uri: string): string {
    if (uri.startsWith('file:///')) {
        let decoded = decodeURIComponent(uri.slice(8));
        if (/^[A-Za-z]:/.test(decoded)) {
            return decoded.replace(/\//g, '\\');
        }
        return '/' + decoded;
    }
    return uri;
}

function mapCompletionKind(monaco: typeof MonacoType, kind?: number): MonacoType.languages.CompletionItemKind {
    if (!kind) return monaco.languages.CompletionItemKind.Text;
    // LSP CompletionItemKind → Monaco CompletionItemKind (similar numbering)
    const map: Record<number, MonacoType.languages.CompletionItemKind> = {
        1: monaco.languages.CompletionItemKind.Text,
        2: monaco.languages.CompletionItemKind.Method,
        3: monaco.languages.CompletionItemKind.Function,
        4: monaco.languages.CompletionItemKind.Constructor,
        5: monaco.languages.CompletionItemKind.Field,
        6: monaco.languages.CompletionItemKind.Variable,
        7: monaco.languages.CompletionItemKind.Class,
        8: monaco.languages.CompletionItemKind.Interface,
        9: monaco.languages.CompletionItemKind.Module,
        10: monaco.languages.CompletionItemKind.Property,
        11: monaco.languages.CompletionItemKind.Unit,
        12: monaco.languages.CompletionItemKind.Value,
        13: monaco.languages.CompletionItemKind.Enum,
        14: monaco.languages.CompletionItemKind.Keyword,
        15: monaco.languages.CompletionItemKind.Snippet,
        16: monaco.languages.CompletionItemKind.Color,
        17: monaco.languages.CompletionItemKind.File,
        18: monaco.languages.CompletionItemKind.Reference,
        19: monaco.languages.CompletionItemKind.Folder,
        20: monaco.languages.CompletionItemKind.EnumMember,
        21: monaco.languages.CompletionItemKind.Constant,
        22: monaco.languages.CompletionItemKind.Struct,
        23: monaco.languages.CompletionItemKind.Event,
        24: monaco.languages.CompletionItemKind.Operator,
        25: monaco.languages.CompletionItemKind.TypeParameter,
    };
    return map[kind] || monaco.languages.CompletionItemKind.Text;
}

function mapDiagnosticSeverity(monaco: typeof MonacoType, severity?: number): MonacoType.MarkerSeverity {
    switch (severity) {
        case 1: return monaco.MarkerSeverity.Error;
        case 2: return monaco.MarkerSeverity.Warning;
        case 3: return monaco.MarkerSeverity.Info;
        case 4: return monaco.MarkerSeverity.Hint;
        default: return monaco.MarkerSeverity.Warning;
    }
}

function flattenSymbols(
    monaco: typeof MonacoType,
    symbols: any[],
    containerName = ''
): MonacoType.languages.DocumentSymbol[] {
    const result: MonacoType.languages.DocumentSymbol[] = [];
    for (const sym of symbols) {
        const kind = mapSymbolKind(monaco, sym.kind);
        const entry: MonacoType.languages.DocumentSymbol = {
            name: sym.name || '',
            detail: sym.detail || '',
            kind,
            range: {
                startLineNumber: (sym.range?.start?.line || 0) + 1,
                startColumn: (sym.range?.start?.character || 0) + 1,
                endLineNumber: (sym.range?.end?.line || 0) + 1,
                endColumn: (sym.range?.end?.character || 0) + 1,
            },
            selectionRange: {
                startLineNumber: (sym.selectionRange?.start?.line || sym.range?.start?.line || 0) + 1,
                startColumn: (sym.selectionRange?.start?.character || sym.range?.start?.character || 0) + 1,
                endLineNumber: (sym.selectionRange?.end?.line || sym.range?.end?.line || 0) + 1,
                endColumn: (sym.selectionRange?.end?.character || sym.range?.end?.character || 0) + 1,
            },
            containerName,
            tags: [],
            children: sym.children ? flattenSymbols(monaco, sym.children, sym.name) : [],
        };
        result.push(entry);
    }
    return result;
}

function mapSymbolKind(monaco: typeof MonacoType, kind: number): MonacoType.languages.SymbolKind {
    // LSP SymbolKind and Monaco SymbolKind have the same numbering
    return (kind || 13) as MonacoType.languages.SymbolKind;
}

export function disposeLspBridge(): void {
    if (diagnosticsCleanup) {
        diagnosticsCleanup();
        diagnosticsCleanup = null;
    }
    if (openerDisposable) {
        openerDisposable.dispose();
        openerDisposable = null;
    }
    registered = false;
}
