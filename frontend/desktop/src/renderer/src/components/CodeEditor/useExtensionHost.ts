import { useCallback, useEffect, useRef, useState } from 'react';
import type * as MonacoType from 'monaco-editor';
import { api } from '../../lib/api';
import {
    convertLanguageConfigToMonaco,
    convertTextMateGrammarToMonarch,
} from './languages/textmateToMonarch';

const EXT_MARKER_OWNER = 'shilpi-exthost';

export interface ExtensionStatusBarItem {
    id: string;
    extensionId: string;
    alignment: number;
    priority: number;
    text: string;
    tooltip: string;
    command: string;
    color: string;
    visible: boolean;
}

export interface ExtensionOutputChannel {
    channelId: string;
    name: string;
    extensionId: string;
    text: string;
}

export interface ExtensionWebviewPanel {
    panelId: string;
    extensionId: string;
    viewType: string;
    title: string;
    html: string;
    active: boolean;
}

export interface ExtensionTreeViewMeta {
    viewId: string;
    extensionId: string;
    title: string;
}

export interface ExtensionToastNotification {
    id: string;
    requestId?: string;
    level: 'info' | 'warn' | 'error';
    message: string;
    actions: string[];
    extensionId?: string;
}

export interface ExtensionUiPromptRequest {
    requestId: string;
    kind: 'inputBox' | 'quickPick';
    extensionId: string;
    options?: Record<string, any>;
    items?: any[];
}

export interface TextEditPayload {
    range: { start: { line: number; character: number }; end: { line: number; character: number } };
    newText: string;
}

export function applyTextEditsToString(source: string, edits: TextEditPayload[]): string {
    if (!edits || edits.length === 0) return source;
    const lines = source.split('\n');
    const offsetAt = (line: number, character: number): number => {
        const clampedLine = Math.max(0, Math.min(lines.length - 1, line));
        let off = 0;
        for (let i = 0; i < clampedLine; i++) off += lines[i].length + 1;
        return off + Math.max(0, Math.min(lines[clampedLine]?.length ?? 0, character));
    };
    const sorted = [...edits].sort((a, b) => {
        if (b.range.start.line !== a.range.start.line) return b.range.start.line - a.range.start.line;
        return b.range.start.character - a.range.start.character;
    });
    let next = source;
    for (const ed of sorted) {
        const startOff = offsetAt(ed.range.start.line, ed.range.start.character);
        const endOff = offsetAt(ed.range.end.line, ed.range.end.character);
        next = next.slice(0, startOff) + (ed.newText ?? '') + next.slice(endOff);
    }
    return next;
}

const PROVIDER_LANGUAGES = [
    'typescript',
    'typescriptreact',
    'javascript',
    'javascriptreact',
    'python',
    'json',
    'css',
    'html',
    'markdown',
    'rust',
    'go',
];

let providersRegistered = false;
const registeredGrammarLanguages = new Set<string>();
const STANDARD_SEMANTIC_LEGEND: MonacoType.languages.SemanticTokensLegend = {
    tokenTypes: [
        'namespace', 'type', 'class', 'enum', 'interface', 'struct', 'typeParameter',
        'parameter', 'variable', 'property', 'enumMember', 'event', 'function', 'method',
        'macro', 'keyword', 'modifier', 'comment', 'string', 'number', 'regexp', 'operator', 'decorator',
    ],
    tokenModifiers: [
        'declaration', 'definition', 'readonly', 'static', 'deprecated', 'abstract',
        'async', 'modification', 'documentation', 'defaultLibrary',
    ],
};

function remapSemanticTokenData(
    rawData: number[],
    srcLegend: { tokenTypes?: string[]; tokenModifiers?: string[] } | undefined,
    targetLegend: MonacoType.languages.SemanticTokensLegend
): Uint32Array {
    if (!Array.isArray(rawData) || rawData.length === 0) return new Uint32Array(0);
    const out = new Uint32Array(rawData.length);
    const srcTypes = Array.isArray(srcLegend?.tokenTypes) ? srcLegend!.tokenTypes : [];
    const srcMods = Array.isArray(srcLegend?.tokenModifiers) ? srcLegend!.tokenModifiers : [];
    for (let i = 0; i + 4 < rawData.length; i += 5) {
        out[i] = rawData[i];
        out[i + 1] = rawData[i + 1];
        out[i + 2] = rawData[i + 2];
        const srcTypeName = srcTypes[rawData[i + 3]];
        const mappedType = srcTypeName ? targetLegend.tokenTypes.indexOf(srcTypeName) : -1;
        out[i + 3] = mappedType >= 0 ? mappedType : Math.min(rawData[i + 3], targetLegend.tokenTypes.length - 1);
        let mappedModMask = 0;
        const rawMask = rawData[i + 4] || 0;
        if (srcMods.length > 0 && rawMask > 0) {
            for (let bit = 0; bit < srcMods.length; bit++) {
                if ((rawMask & (1 << bit)) !== 0) {
                    const targetBit = targetLegend.tokenModifiers.indexOf(srcMods[bit]);
                    if (targetBit >= 0) mappedModMask |= (1 << targetBit);
                }
            }
        }
        out[i + 4] = mappedModMask || rawMask;
    }
    return out;
}

export function useExtensionHost(params: {
    workspaceRoots: string[];
    activeFile: string | null;
    openFiles: Array<{ path: string; content: string; language?: string; modified?: boolean; isDiff?: boolean; isBinary?: boolean }>;
    monacoApiRef: React.MutableRefObject<typeof MonacoType>;
    onUpdateFileContent: (filePath: string, nextContent: string) => void;
    onOpenGitGraph?: () => void;
    onFormatFallback?: () => void;
}) {
    const [statusBarItems, setStatusBarItems] = useState<ExtensionStatusBarItem[]>([]);
    const [outputChannels, setOutputChannels] = useState<ExtensionOutputChannel[]>([]);
    const [activeOutputChannelId, setActiveOutputChannelId] = useState<string | null>(null);
    const [webviews, setWebviews] = useState<ExtensionWebviewPanel[]>([]);
    const [activeWebviewId, setActiveWebviewId] = useState<string | null>(null);
    const [treeViews, setTreeViews] = useState<ExtensionTreeViewMeta[]>([]);
    const [notifications, setNotifications] = useState<ExtensionToastNotification[]>([]);
    const [pendingUiPrompt, setPendingUiPrompt] = useState<ExtensionUiPromptRequest | null>(null);
    const [registeredCommands, setRegisteredCommands] = useState<Array<{ command: string; extensionId: string }>>([]);
    const extDecorationsByFileRef = useRef<Map<string, string[]>>(new Map());

    const onUpdateFileRef = useRef(params.onUpdateFileContent);
    onUpdateFileRef.current = params.onUpdateFileContent;
    const openFilesRef = useRef(params.openFiles);
    openFilesRef.current = params.openFiles;

    const resolveUiPrompt = useCallback(async (requestId: string, value: any) => {
        setPendingUiPrompt((prev) => (prev?.requestId === requestId ? null : prev));
        setNotifications((prev) => prev.filter((n) => n.requestId !== requestId));
        await api?.extensions?.resolveUiRequest?.({ requestId, value });
    }, []);

    // Sync workspace into Extension Host
    useEffect(() => {
        if (!api?.extensions?.syncWorkspace) return;
        void api.extensions
            .syncWorkspace({ workspaceRoots: params.workspaceRoots })
            .then((snap: any) => {
                if (!snap) return;
                if (Array.isArray(snap.statusBarItems)) setStatusBarItems(snap.statusBarItems);
                if (Array.isArray(snap.outputChannels)) setOutputChannels(snap.outputChannels);
                if (Array.isArray(snap.webviews)) setWebviews(snap.webviews);
                if (Array.isArray(snap.treeViews)) setTreeViews(snap.treeViews);
                if (Array.isArray(snap.registeredCommands)) setRegisteredCommands(snap.registeredCommands);
            })
            .catch(() => undefined);
    }, [params.workspaceRoots]);

    // Sync active document into Extension Host
    useEffect(() => {
        if (!api?.extensions?.syncDocument || !params.activeFile) return;
        const cur = params.openFiles.find((f) => f.path === params.activeFile);
        if (!cur || cur.isDiff || cur.isBinary) return;
        void api.extensions
            .syncDocument({
                filePath: cur.path,
                content: cur.content,
                languageId: cur.language || 'plaintext',
                isDirty: Boolean(cur.modified),
                isActive: true,
                eventType: 'change',
            })
            .catch(() => undefined);
    }, [params.activeFile, params.openFiles]);

    // Subscribe to live Extension Host events
    useEffect(() => {
        if (!api?.extensions?.onEvent) return;
        return api.extensions.onEvent(({ type, payload }) => {
            if (type === 'ext:hostChanged' && payload) {
                if (Array.isArray(payload.statusBarItems)) setStatusBarItems(payload.statusBarItems);
                if (Array.isArray(payload.registeredCommands)) setRegisteredCommands(payload.registeredCommands);
                if (Array.isArray(payload.webviews)) setWebviews(payload.webviews);
                if (Array.isArray(payload.treeViews)) setTreeViews(payload.treeViews);
            } else if (type === 'ext:treeViewsChanged' && Array.isArray(payload?.treeViews)) {
                setTreeViews(payload.treeViews);
            } else if (type === 'ext:treeViewRegistered' && payload?.viewId) {
                setTreeViews((prev) => {
                    const filtered = prev.filter((tv) => tv.viewId !== payload.viewId);
                    return [...filtered, { viewId: payload.viewId, extensionId: payload.extensionId || '', title: payload.title || payload.viewId }];
                });
            } else if (type === 'ext:treeViewUpdated' && payload?.viewId) {
                window.dispatchEvent(new CustomEvent('shilpi:ext-treeview-updated', { detail: payload }));
            } else if (type === 'ext:statusBarUpdate' && payload?.id) {
                setStatusBarItems((prev) => {
                    const filtered = prev.filter((i) => i.id !== payload.id);
                    return payload.visible ? [...filtered, payload] : filtered;
                });
            } else if (type === 'ext:statusBarDispose' && payload?.id) {
                setStatusBarItems((prev) => prev.filter((i) => i.id !== payload.id));
            } else if (type === 'ext:outputAppend' && payload?.channelId) {
                setOutputChannels((prev) => {
                    const existing = prev.find((c) => c.channelId === payload.channelId);
                    const nextText = ((existing?.text || '') + String(payload.text || '')).slice(-50_000);
                    const updated: ExtensionOutputChannel = {
                        channelId: payload.channelId,
                        name: payload.name || payload.channelId,
                        extensionId: payload.extensionId || '',
                        text: nextText,
                    };
                    return existing ? prev.map((c) => (c.channelId === payload.channelId ? updated : c)) : [...prev, updated];
                });
            } else if (type === 'ext:outputShow' && payload?.channelId) {
                setActiveOutputChannelId(payload.channelId);
            } else if (type === 'ext:outputClear' && payload?.channelId) {
                setOutputChannels((prev) =>
                    prev.map((c) => (c.channelId === payload.channelId ? { ...c, text: '' } : c))
                );
            } else if (type === 'ext:webviewPanel' && payload?.panelId) {
                setWebviews((prev) => {
                    const rest = prev.filter((w) => w.panelId !== payload.panelId);
                    return [...rest, payload];
                });
                setActiveWebviewId(payload.panelId);
            } else if (type === 'ext:webviewDispose' && payload?.panelId) {
                setWebviews((prev) => prev.filter((w) => w.panelId !== payload.panelId));
                setActiveWebviewId((cur) => (cur === payload.panelId ? null : cur));
            } else if (type === 'ext:webviewPostMessage' && payload?.panelId) {
                window.dispatchEvent(new CustomEvent('shilpi:ext-webview-msg', { detail: payload }));
            } else if (type === 'ext:uiRequest' && payload?.requestId) {
                if (payload.kind === 'inputBox' || payload.kind === 'quickPick') {
                    setPendingUiPrompt(payload);
                } else if (payload.kind === 'message') {
                    const toastId = payload.requestId;
                    setNotifications((prev) => [
                        ...prev.slice(-4),
                        {
                            id: toastId,
                            requestId: payload.requestId,
                            level: payload.level || 'info',
                            message: String(payload.message || ''),
                            actions: Array.isArray(payload.actions) ? payload.actions : [],
                            extensionId: payload.extensionId,
                        },
                    ]);
                    if (!payload.actions || payload.actions.length === 0) {
                        setTimeout(() => {
                            setNotifications((prev) => prev.filter((n) => n.id !== toastId));
                        }, 4500);
                    }
                }
            } else if (type === 'ext:applyEdits' && payload?.filePath && Array.isArray(payload?.edits)) {
                const target = openFilesRef.current.find(
                    (f) => f.path.replace(/\\/g, '/').toLowerCase() === String(payload.filePath).replace(/\\/g, '/').toLowerCase()
                );
                if (target) {
                    const updated = applyTextEditsToString(target.content, payload.edits);
                    if (updated !== target.content) {
                        onUpdateFileRef.current(target.path, updated);
                    }
                }
            } else if (type === 'ext:diagnosticsMerged' && Array.isArray(payload)) {
                const m = params.monacoApiRef.current;
                if (!m?.editor) return;
                for (const entry of payload) {
                    const normPath = String(entry.filePath || '').replace(/\\/g, '/').toLowerCase();
                    const model = m.editor.getModels().find((mdl) => mdl.uri.fsPath.replace(/\\/g, '/').toLowerCase() === normPath);
                    if (!model) continue;
                    const markers = (entry.diagnostics || []).map((d: any) => ({
                        startLineNumber: d.startLineNumber || 1,
                        startColumn: d.startColumn || 1,
                        endLineNumber: d.endLineNumber || 1,
                        endColumn: d.endColumn || 2,
                        message: String(d.message || ''),
                        severity:
                            d.severity === 0
                                ? m.MarkerSeverity.Error
                                : d.severity === 1
                                  ? m.MarkerSeverity.Warning
                                  : d.severity === 2
                                    ? m.MarkerSeverity.Info
                                    : m.MarkerSeverity.Hint,
                        source: d.source || 'extension',
                    }));
                    m.editor.setModelMarkers(model, EXT_MARKER_OWNER, markers);
                }
            } else if (type === 'ext:editorDecorations' && payload?.filePath) {
                const m = params.monacoApiRef.current;
                if (!m?.editor) return;
                const normPath = String(payload.filePath || '').replace(/\\/g, '/').toLowerCase();
                const matchingEditor = m.editor.getEditors?.().find(
                    (ed) => ed.getModel()?.uri?.fsPath?.replace(/\\/g, '/').toLowerCase() === normPath
                );
                if (!matchingEditor) return;
                const decKey = `${normPath}::${String(payload.decorationKey || 'default')}`;
                const prevIds = extDecorationsByFileRef.current.get(decKey) || [];
                const nextDecs = (Array.isArray(payload.ranges) ? payload.ranges : []).map((r: any) => ({
                    range: new m.Range(
                        (r.startLine ?? 0) + 1,
                        (r.startCol ?? 0) + 1,
                        (r.endLine ?? r.startLine ?? 0) + 1,
                        Math.max(2, (r.endCol ?? r.startCol ?? 0) + 1)
                    ),
                    options: {
                        inlineClassName: 'shilpi-ext-decoration',
                        hoverMessage: r.hoverMessage ? { value: String(r.hoverMessage) } : undefined,
                        overviewRuler: payload.options?.overviewRulerColor
                            ? { color: String(payload.options.overviewRulerColor), position: m.editor.OverviewRulerLane.Right }
                            : undefined,
                    },
                }));
                const appliedIds = matchingEditor.deltaDecorations(prevIds, nextDecs);
                extDecorationsByFileRef.current.set(decKey, appliedIds);
            }
        });
    }, [params.monacoApiRef]);

    const registerSemanticAndTextMateContributions = useCallback(async (m: typeof MonacoType) => {
        try {
            const contribs = await api?.extensions?.languageContributions?.();
            if (!contribs) return;
            const existingIds = new Set((m.languages.getLanguages?.() || []).map((l: any) => l.id));
            const langs = Array.isArray(contribs.languages) ? contribs.languages : [];
            const grams = Array.isArray(contribs.grammars) ? contribs.grammars : [];
            const newlyRegisteredIds: string[] = [];

            for (const lang of langs) {
                if (!lang?.id) continue;
                if (!existingIds.has(lang.id)) {
                    m.languages.register({
                        id: lang.id,
                        extensions: lang.extensions,
                        aliases: lang.aliases,
                        filenames: lang.filenames,
                        firstLine: lang.firstLine,
                    });
                    existingIds.add(lang.id);
                    newlyRegisteredIds.push(lang.id);
                }
                if (lang.configurationJson) {
                    m.languages.setLanguageConfiguration(lang.id, convertLanguageConfigToMonaco(lang.configurationJson));
                }
            }
            for (const g of grams) {
                if (!g?.language || !g?.grammarJson) continue;
                if (registeredGrammarLanguages.has(g.language)) continue;
                registeredGrammarLanguages.add(g.language);
                if (!existingIds.has(g.language)) {
                    m.languages.register({ id: g.language });
                    existingIds.add(g.language);
                    newlyRegisteredIds.push(g.language);
                }
                m.languages.setMonarchTokensProvider(g.language, convertTextMateGrammarToMonarch(g.grammarJson));
            }
            for (const newLangId of newlyRegisteredIds) {
                if (api?.extensions?.provideSemanticTokens) {
                    m.languages.registerDocumentSemanticTokensProvider(newLangId, {
                        getLegend: () => STANDARD_SEMANTIC_LEGEND,
                        provideDocumentSemanticTokens: async (model) => {
                            try {
                                const res = await api.extensions?.provideSemanticTokens?.({ filePath: model.uri.fsPath });
                                if (!res?.data?.length) return null;
                                return {
                                    resultId: res.resultId,
                                    data: remapSemanticTokenData(res.data, res.legend, STANDARD_SEMANTIC_LEGEND),
                                };
                            } catch {
                                return null;
                            }
                        },
                        releaseDocumentSemanticTokens: () => {},
                    });
                }
            }
        } catch {
            // ignore non-critical language contribution load failure
        }
    }, []);

    const registerExtensionProviders = useCallback((m: typeof MonacoType) => {
        void registerSemanticAndTextMateContributions(m);
        if (providersRegistered || !api?.extensions?.provideCompletion) return;
        providersRegistered = true;

        for (const lang of PROVIDER_LANGUAGES) {
            m.languages.registerCompletionItemProvider(lang, {
                triggerCharacters: ['.', ':', '/', '"', "'"],
                provideCompletionItems: async (model, position, ctx) => {
                    try {
                        const res = await api.extensions?.provideCompletion?.({
                            filePath: model.uri.fsPath,
                            line: position.lineNumber - 1,
                            character: position.column - 1,
                            triggerCharacter: ctx.triggerCharacter,
                        });
                        if (!Array.isArray(res) || res.length === 0) return { suggestions: [] };
                        return {
                            suggestions: res.map((it: any) => ({
                                label: String(it.label || ''),
                                kind: m.languages.CompletionItemKind.Text,
                                detail: it.detail || '',
                                documentation: it.documentation || '',
                                insertText: String(it.insertText || it.label || ''),
                                range: undefined as any,
                            })),
                        };
                    } catch {
                        return { suggestions: [] };
                    }
                },
            });
            m.languages.registerHoverProvider(lang, {
                provideHover: async (model, position) => {
                    try {
                        const res = await api.extensions?.provideHover?.({
                            filePath: model.uri.fsPath,
                            line: position.lineNumber - 1,
                            character: position.column - 1,
                        });
                        if (!res?.contents?.length) return null;
                        return {
                            contents: res.contents.map((c: string) => ({ value: c })),
                        };
                    } catch {
                        return null;
                    }
                },
            });
            if (api?.extensions?.provideCodeActions) {
                m.languages.registerCodeActionProvider(lang, {
                    provideCodeActions: async (model, range, context) => {
                        try {
                            const actions = await api.extensions?.provideCodeActions?.({
                                filePath: model.uri.fsPath,
                                range: {
                                    startLine: range.startLineNumber - 1,
                                    startCol: range.startColumn - 1,
                                    endLine: range.endLineNumber - 1,
                                    endCol: range.endColumn - 1,
                                },
                                onlyKind: context?.only,
                            });
                            if (!Array.isArray(actions) || actions.length === 0) {
                                return { actions: [], dispose: () => {} };
                            }
                            return {
                                actions: actions.map((a: any) => ({
                                    title: String(a.title || 'Extension Action'),
                                    kind: a.kind || 'quickfix',
                                    isPreferred: Boolean(a.isPreferred),
                                    edit: Array.isArray(a.edits)
                                        ? {
                                              edits: a.edits.map((ed: any) => ({
                                                  resource: m.Uri.file(String(ed.filePath || model.uri.fsPath)),
                                                  textEdit: {
                                                      range: new m.Range(
                                                          (ed.range?.start?.line ?? 0) + 1,
                                                          (ed.range?.start?.character ?? 0) + 1,
                                                          (ed.range?.end?.line ?? 0) + 1,
                                                          (ed.range?.end?.character ?? 0) + 1
                                                      ),
                                                      text: String(ed.newText ?? ''),
                                                  },
                                                  versionId: undefined,
                                              })),
                                          }
                                        : undefined,
                                    command: a.command
                                        ? {
                                              id: String(a.command.command || a.command),
                                              title: String(a.command.title || a.title || ''),
                                              arguments: a.command.arguments || [],
                                          }
                                        : undefined,
                                })),
                                dispose: () => {},
                            };
                        } catch {
                            return { actions: [], dispose: () => {} };
                        }
                    },
                });
            }
            if (api?.extensions?.provideDefinition) {
                m.languages.registerDefinitionProvider(lang, {
                    provideDefinition: async (model, position) => {
                        try {
                            const defs = await api.extensions?.provideDefinition?.({
                                filePath: model.uri.fsPath,
                                line: position.lineNumber - 1,
                                character: position.column - 1,
                            });
                            if (!Array.isArray(defs) || defs.length === 0) return [];
                            return defs.map((d) => ({
                                uri: m.Uri.file(d.filePath),
                                range: new m.Range(
                                    d.startLine + 1,
                                    d.startCol + 1,
                                    d.endLine + 1,
                                    d.endCol + 1
                                ),
                            }));
                        } catch {
                            return [];
                        }
                    },
                });
            }
            if (api?.extensions?.provideReferences) {
                m.languages.registerReferenceProvider(lang, {
                    provideReferences: async (model, position, ctx) => {
                        try {
                            const refs = await api.extensions?.provideReferences?.({
                                filePath: model.uri.fsPath,
                                line: position.lineNumber - 1,
                                character: position.column - 1,
                                includeDeclaration: Boolean(ctx?.includeDeclaration),
                            });
                            if (!Array.isArray(refs) || refs.length === 0) return [];
                            return refs.map((d) => ({
                                uri: m.Uri.file(d.filePath),
                                range: new m.Range(
                                    d.startLine + 1,
                                    d.startCol + 1,
                                    d.endLine + 1,
                                    d.endCol + 1
                                ),
                            }));
                        } catch {
                            return [];
                        }
                    },
                });
            }
            if (api?.extensions?.provideDocumentSymbols) {
                m.languages.registerDocumentSymbolProvider(lang, {
                    provideDocumentSymbols: async (model) => {
                        try {
                            const syms = await api.extensions?.provideDocumentSymbols?.({
                                filePath: model.uri.fsPath,
                            });
                            if (!Array.isArray(syms) || syms.length === 0) return [];
                            const toMonacoSym = (s: any): any => ({
                                name: String(s.name || ''),
                                detail: String(s.detail || ''),
                                kind: typeof s.kind === 'number' ? s.kind : m.languages.SymbolKind.Variable,
                                tags: [],
                                range: new m.Range(
                                    (s.range?.startLine ?? 0) + 1,
                                    (s.range?.startCol ?? 0) + 1,
                                    (s.range?.endLine ?? 0) + 1,
                                    Math.max(2, (s.range?.endCol ?? 0) + 1)
                                ),
                                selectionRange: new m.Range(
                                    (s.selectionRange?.startLine ?? s.range?.startLine ?? 0) + 1,
                                    (s.selectionRange?.startCol ?? s.range?.startCol ?? 0) + 1,
                                    (s.selectionRange?.endLine ?? s.range?.endLine ?? 0) + 1,
                                    Math.max(2, (s.selectionRange?.endCol ?? s.range?.endCol ?? 0) + 1)
                                ),
                                children: Array.isArray(s.children) ? s.children.map(toMonacoSym) : [],
                            });
                            return syms.map(toMonacoSym);
                        } catch {
                            return [];
                        }
                    },
                });
            }
            if (api?.extensions?.provideRenameEdits) {
                m.languages.registerRenameProvider(lang, {
                    provideRenameEdits: async (model, position, newName) => {
                        try {
                            const edits = await api.extensions?.provideRenameEdits?.({
                                filePath: model.uri.fsPath,
                                line: position.lineNumber - 1,
                                character: position.column - 1,
                                newName,
                            });
                            if (!Array.isArray(edits) || edits.length === 0) return { edits: [] };
                            return {
                                edits: edits.map((ed) => ({
                                    resource: m.Uri.file(ed.filePath || model.uri.fsPath),
                                    versionId: undefined,
                                    textEdit: {
                                        range: new m.Range(
                                            (ed.range?.start?.line ?? 0) + 1,
                                            (ed.range?.start?.character ?? 0) + 1,
                                            (ed.range?.end?.line ?? 0) + 1,
                                            (ed.range?.end?.character ?? 0) + 1
                                        ),
                                        text: String(ed.newText ?? ''),
                                    },
                                })),
                            };
                        } catch {
                            return { edits: [] };
                        }
                    },
                });
            }
            if (api?.extensions?.provideSignatureHelp) {
                m.languages.registerSignatureHelpProvider(lang, {
                    signatureHelpTriggerCharacters: ['(', ','],
                    provideSignatureHelp: async (model, position, _token, ctx) => {
                        try {
                            const help = await api.extensions?.provideSignatureHelp?.({
                                filePath: model.uri.fsPath,
                                line: position.lineNumber - 1,
                                character: position.column - 1,
                                triggerCharacter: ctx?.triggerCharacter,
                            });
                            if (!help || !Array.isArray(help.signatures) || help.signatures.length === 0) return null;
                            return {
                                value: {
                                    activeSignature: Number(help.activeSignature || 0),
                                    activeParameter: Number(help.activeParameter || 0),
                                    signatures: help.signatures,
                                },
                                dispose: () => {},
                            };
                        } catch {
                            return null;
                        }
                    },
                });
            }
            if (api?.extensions?.provideSemanticTokens) {
                m.languages.registerDocumentSemanticTokensProvider(lang, {
                    getLegend: () => STANDARD_SEMANTIC_LEGEND,
                    provideDocumentSemanticTokens: async (model) => {
                        try {
                            const res = await api.extensions?.provideSemanticTokens?.({
                                filePath: model.uri.fsPath,
                            });
                            if (!res?.data?.length) return null;
                            return {
                                resultId: res.resultId,
                                data: remapSemanticTokenData(res.data, res.legend, STANDARD_SEMANTIC_LEGEND),
                            };
                        } catch {
                            return null;
                        }
                    },
                    releaseDocumentSemanticTokens: () => {},
                });
            }
        }
    }, []);

    const executeExtensionCommand = useCallback(async (commandId: string, args: any[] = []) => {
        if (api?.extensions?.executeCommand) {
            const res = await api.extensions.executeCommand({ commandId, args });
            if (res?.ok) return true;
        }
        if (commandId.toLowerCase().includes('format')) {
            params.onFormatFallback?.();
            return true;
        }
        if (commandId.toLowerCase().includes('graph')) {
            params.onOpenGitGraph?.();
            return true;
        }
        return false;
    }, [params]);

    const formatDocumentWithExtensions = useCallback(
        async (filePath: string, content: string, tabSize: number): Promise<string | null> => {
            if (!api?.extensions?.formatDocument) return null;
            try {
                const edits = await api.extensions.formatDocument({ filePath, tabSize, insertSpaces: true });
                if (Array.isArray(edits) && edits.length > 0) {
                    return applyTextEditsToString(content, edits);
                }
            } catch {
                // fall back to built-in formatter
            }
            return null;
        },
        []
    );

    const dismissNotification = useCallback(
        (id: string, action?: string) => {
            const target = notifications.find((n) => n.id === id);
            setNotifications((prev) => prev.filter((n) => n.id !== id));
            if (target?.requestId) {
                void api?.extensions?.resolveUiRequest?.({ requestId: target.requestId, value: action ?? null });
            }
        },
        [notifications]
    );

    const closeWebview = useCallback((panelId: string) => {
        setWebviews((prev) => prev.filter((w) => w.panelId !== panelId));
        setActiveWebviewId((cur) => (cur === panelId ? null : cur));
        void api?.extensions?.disposeWebview?.(panelId);
    }, []);

    return {
        statusBarItems,
        outputChannels,
        activeOutputChannelId,
        setActiveOutputChannelId,
        webviews,
        activeWebviewId,
        setActiveWebviewId,
        closeWebview,
        treeViews,
        notifications,
        dismissNotification,
        pendingUiPrompt,
        resolveUiPrompt,
        registeredCommands,
        registerExtensionProviders,
        executeExtensionCommand,
        formatDocumentWithExtensions,
    };
}
