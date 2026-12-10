'use strict';

/**
 * Shilpi Out-of-Process VS Code Extension Host Worker.
 * Runs in an isolated Node/ELECTRON_RUN_AS_NODE child process with IPC JSON-RPC,
 * shimming `require('vscode')` so real VS Code extensions execute safely outside
 * the Electron Main and Chromium Renderer processes.
 */

const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { URL, pathToFileURL, fileURLToPath } = require('node:url');

const isStdioTransport = process.argv.includes('--stdio') || typeof process.send !== 'function';
if (isStdioTransport) {
    // Keep stdout dedicated exclusively to NDJSON RPC frames in remote/stdio transport mode
    console.log = (...args) => process.stderr.write(args.map(String).join(' ') + '\n');
    console.info = (...args) => process.stderr.write(args.map(String).join(' ') + '\n');
}

function sendRpc(msg) {
    if (!process.argv.includes('--stdio') && typeof process.send === 'function') {
        try {
            process.send(msg);
            return;
        } catch {
            // Fall through if IPC channel closed during shutdown
        }
    }
    try {
        process.stdout.write(JSON.stringify(msg) + '\n');
    } catch {
        // Ignore broken pipe on exit
    }
}

let nextReqId = 1;
const pendingHostCalls = new Map();

function callHost(method, params) {
    const id = nextReqId++;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            pendingHostCalls.delete(id);
            reject(new Error(`Extension Host RPC timeout calling ${method}`));
        }, 30_000);
        pendingHostCalls.set(id, { resolve, reject, timer });
        sendRpc({ kind: 'rpc_request', id, method, params });
    });
}

function notifyHost(event, payload) {
    sendRpc({ kind: 'rpc_event', event, payload });
}

// ─── VS Code API Types ───────────────────────────────────────────────────────

class Disposable {
    constructor(callOnDispose) {
        this._callOnDispose = typeof callOnDispose === 'function' ? callOnDispose : null;
        this._isDisposed = false;
    }
    static from(...disposables) {
        return new Disposable(() => {
            for (const d of disposables.flat()) {
                if (d && typeof d.dispose === 'function') {
                    try { d.dispose(); } catch {}
                }
            }
        });
    }
    dispose() {
        if (this._isDisposed) return;
        this._isDisposed = true;
        if (this._callOnDispose) {
            try { this._callOnDispose(); } catch {}
        }
    }
}

class EventEmitter {
    constructor() {
        this._listeners = new Set();
        this.event = (listener, thisArgs, disposables) => {
            const bound = thisArgs ? listener.bind(thisArgs) : listener;
            this._listeners.add(bound);
            const disp = new Disposable(() => this._listeners.delete(bound));
            if (Array.isArray(disposables)) disposables.push(disp);
            return disp;
        };
    }
    fire(data) {
        for (const fn of Array.from(this._listeners)) {
            try { fn(data); } catch (err) { console.error('[extHost] Event listener error:', err); }
        }
    }
    dispose() {
        this._listeners.clear();
    }
}

class CancellationTokenSource {
    constructor() {
        this._emitter = new EventEmitter();
        this.token = {
            isCancellationRequested: false,
            onCancellationRequested: this._emitter.event,
        };
    }
    cancel() {
        if (!this.token.isCancellationRequested) {
            this.token.isCancellationRequested = true;
            this._emitter.fire();
        }
    }
    dispose() {
        this._emitter.dispose();
    }
}

class Uri {
    constructor(scheme, authority, pathVal, query, fragment) {
        this.scheme = scheme || 'file';
        this.authority = authority || '';
        this.path = pathVal || '';
        this.query = query || '';
        this.fragment = fragment || '';
    }
    get fsPath() {
        if (this.scheme !== 'file') return this.path;
        let p = this.path;
        if (/^\/[a-zA-Z]:/.test(p)) p = p.slice(1);
        return process.platform === 'win32' ? p.replace(/\//g, '\\') : p;
    }
    with(change) {
        return new Uri(
            change.scheme ?? this.scheme,
            change.authority ?? this.authority,
            change.path ?? this.path,
            change.query ?? this.query,
            change.fragment ?? this.fragment
        );
    }
    toString() {
        const auth = this.authority ? `//${this.authority}` : (this.scheme === 'file' ? '//' : '');
        const q = this.query ? `?${this.query}` : '';
        const f = this.fragment ? `#${this.fragment}` : '';
        return `${this.scheme}:${auth}${this.path}${q}${f}`;
    }
    toJSON() {
        return { $mid: 1, scheme: this.scheme, authority: this.authority, path: this.path, query: this.query, fragment: this.fragment, fsPath: this.fsPath };
    }
    static file(fsPath) {
        const resolved = path.resolve(String(fsPath || ''));
        const u = pathToFileURL(resolved);
        return new Uri('file', u.hostname || '', decodeURIComponent(u.pathname || ''), '', '');
    }
    static parse(value) {
        const str = String(value || '');
        if (/^[a-zA-Z]:[\\/]/.test(str)) return Uri.file(str);
        try {
            const u = new URL(str);
            return new Uri(u.protocol.replace(/:$/, ''), u.hostname || '', decodeURIComponent(u.pathname || ''), u.search.replace(/^\?/, ''), u.hash.replace(/^#/, ''));
        } catch {
            return Uri.file(str);
        }
    }
    static joinPath(base, ...segments) {
        const cleanParts = segments.map((s) => String(s || '').replace(/^\/+|\/+$/g, '')).filter(Boolean);
        const joined = path.posix.join(base.path || '/', ...cleanParts);
        return base.with({ path: joined });
    }
    static from(components) {
        return new Uri(components.scheme, components.authority, components.path, components.query, components.fragment);
    }
}

class Position {
    constructor(line, character) {
        this.line = Math.max(0, Number(line) || 0);
        this.character = Math.max(0, Number(character) || 0);
    }
    compareTo(other) {
        if (this.line !== other.line) return this.line < other.line ? -1 : 1;
        return this.character < other.character ? -1 : this.character > other.character ? 1 : 0;
    }
    isEqual(other) { return Boolean(other && this.line === other.line && this.character === other.character); }
    isBefore(other) { return this.compareTo(other) < 0; }
    isAfter(other) { return this.compareTo(other) > 0; }
    translate(lineDelta = 0, characterDelta = 0) {
        return new Position(this.line + lineDelta, this.character + characterDelta);
    }
    with(line, character) {
        return new Position(line ?? this.line, character ?? this.character);
    }
}

class Range {
    constructor(startOrLine, startCharOrEnd, endLine, endChar) {
        if (typeof startOrLine === 'number') {
            this.start = new Position(startOrLine, startCharOrEnd);
            this.end = new Position(endLine, endChar);
        } else {
            this.start = startOrLine instanceof Position ? startOrLine : new Position(startOrLine.line, startOrLine.character);
            this.end = startCharOrEnd instanceof Position ? startCharOrEnd : new Position(startCharOrEnd.line, startCharOrEnd.character);
        }
    }
    get isEmpty() { return this.start.isEqual(this.end); }
    get isSingleLine() { return this.start.line === this.end.line; }
    contains(posOrRange) {
        if (posOrRange instanceof Range) {
            return !posOrRange.start.isBefore(this.start) && !posOrRange.end.isAfter(this.end);
        }
        return !posOrRange.isBefore(this.start) && !posOrRange.isAfter(this.end);
    }
    with(start, end) { return new Range(start ?? this.start, end ?? this.end); }
}

class Selection extends Range {
    constructor(anchorOrLine, activeOrChar, endLine, endChar) {
        super(anchorOrLine, activeOrChar, endLine, endChar);
        this.anchor = this.start;
        this.active = this.end;
        this.isReversed = this.anchor.isAfter(this.active);
    }
}

class Location {
    constructor(uri, rangeOrPosition) {
        this.uri = uri;
        this.range = rangeOrPosition instanceof Position ? new Range(rangeOrPosition, rangeOrPosition) : rangeOrPosition;
    }
}

class TextEdit {
    constructor(range, newText) {
        this.range = range;
        this.newText = String(newText ?? '');
    }
    static replace(range, newText) { return new TextEdit(range, newText); }
    static insert(position, newText) { return new TextEdit(new Range(position, position), newText); }
    static delete(range) { return new TextEdit(range, ''); }
}

class WorkspaceEdit {
    constructor() {
        this._edits = new Map();
    }
    _bucket(uri) {
        const k = uri instanceof Uri ? uri.fsPath : String(uri);
        if (!this._edits.has(k)) this._edits.set(k, []);
        return this._edits.get(k);
    }
    replace(uri, range, newText) { this._bucket(uri).push(TextEdit.replace(range, newText)); }
    insert(uri, position, newText) { this._bucket(uri).push(TextEdit.insert(position, newText)); }
    delete(uri, range) { this._bucket(uri).push(TextEdit.delete(range)); }
    set(uri, edits) { this._edits.set(uri instanceof Uri ? uri.fsPath : String(uri), [...edits]); }
    get(uri) { return this._edits.get(uri instanceof Uri ? uri.fsPath : String(uri)) || []; }
    entries() { return Array.from(this._edits.entries()).map(([k, v]) => [Uri.file(k), v]); }
    get size() { return this._edits.size; }
}

const DiagnosticSeverity = { Error: 0, Warning: 1, Information: 2, Hint: 3 };
const StatusBarAlignment = { Left: 1, Right: 2 };
const ViewColumn = { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 };
const ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 };
const ProgressLocation = { SourceControl: 1, Window: 10, Notification: 15 };
const EndOfLine = { LF: 1, CRLF: 2 };
const ExtensionMode = { Production: 1, Development: 2, Test: 3 };
const FileType = { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 };
const TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 };
const CompletionItemKind = {
    Text: 0, Method: 1, Function: 2, Constructor: 3, Field: 4, Variable: 5, Class: 6,
    Interface: 7, Module: 8, Property: 9, Unit: 10, Value: 11, Enum: 12, Keyword: 13,
    Snippet: 14, Color: 15, File: 16, Reference: 17, Folder: 18, EnumMember: 19, Constant: 20,
    Struct: 21, Event: 22, Operator: 23, TypeParameter: 24,
};
const SymbolKind = {
    File: 0, Module: 1, Namespace: 2, Package: 3, Class: 4, Method: 5, Property: 6, Field: 7,
    Constructor: 8, Enum: 9, Interface: 10, Function: 11, Variable: 12, Constant: 13, String: 14,
    Number: 15, Boolean: 16, Array: 17, Object: 18, Key: 19, Null: 20, EnumMember: 21, Struct: 22,
    Event: 23, Operator: 24, TypeParameter: 25,
};
class CodeActionKind {
    constructor(value) {
        this.value = String(value ?? '');
    }
    append(parts) {
        const suffix = String(parts ?? '');
        if (!suffix) return this;
        return new CodeActionKind(this.value ? `${this.value}.${suffix}` : suffix);
    }
    intersects(other) {
        return Boolean(other && (this.contains(other) || other.contains(this)));
    }
    contains(other) {
        if (!other) return false;
        const otherVal = typeof other === 'string' ? other : String(other.value ?? '');
        return otherVal === this.value || otherVal.startsWith(`${this.value}.`);
    }
    toString() {
        return this.value;
    }
}
CodeActionKind.Empty = new CodeActionKind('');
CodeActionKind.QuickFix = new CodeActionKind('quickfix');
CodeActionKind.Refactor = new CodeActionKind('refactor');
CodeActionKind.RefactorExtract = new CodeActionKind('refactor.extract');
CodeActionKind.RefactorInline = new CodeActionKind('refactor.inline');
CodeActionKind.RefactorRewrite = new CodeActionKind('refactor.rewrite');
CodeActionKind.Source = new CodeActionKind('source');
CodeActionKind.SourceOrganizeImports = new CodeActionKind('source.organizeImports');
CodeActionKind.SourceFixAll = new CodeActionKind('source.fixAll');
const LanguageStatusSeverity = { Information: 0, Warning: 1, Error: 2 };
const LogLevel = { Off: 0, Trace: 1, Debug: 2, Info: 3, Warning: 4, Error: 5 };
const TaskScope = { Global: 1, Workspace: 2 };
const TaskRevealKind = { Always: 1, Silent: 2, Never: 3 };
const TaskGroup = { Clean: { id: 'clean', isDefault: false }, Build: { id: 'build', isDefault: false }, Rebuild: { id: 'rebuild', isDefault: false }, Test: { id: 'test', isDefault: false } };

class ShellExecution {
    constructor(commandLineOrCommand, argsOrOptions, maybeOptions) {
        if (typeof commandLineOrCommand === 'string' && !Array.isArray(argsOrOptions)) {
            this.commandLine = commandLineOrCommand;
            this.options = argsOrOptions;
        } else {
            this.command = commandLineOrCommand;
            this.args = Array.isArray(argsOrOptions) ? argsOrOptions : [];
            this.options = maybeOptions;
        }
    }
}

class ProcessExecution {
    constructor(processPath, argsOrOptions, maybeOptions) {
        this.process = processPath;
        this.args = Array.isArray(argsOrOptions) ? argsOrOptions : [];
        this.options = Array.isArray(argsOrOptions) ? maybeOptions : argsOrOptions;
    }
}

class Task {
    constructor(definition, scope, name, source, execution, problemMatchers) {
        this.definition = definition || { type: 'shell' };
        this.scope = scope ?? TaskScope.Workspace;
        this.name = String(name || 'Extension Task');
        this.source = String(source || 'Extension');
        this.execution = execution;
        this.problemMatchers = problemMatchers ? (Array.isArray(problemMatchers) ? problemMatchers : [problemMatchers]) : [];
        this.isBackground = false;
        this.presentationOptions = { reveal: TaskRevealKind.Always };
    }
}

const DiagnosticTag = { Unnecessary: 1, Deprecated: 2 };
const CodeActionTriggerKind = { Invoke: 1, Automatic: 2 };
const CompletionTriggerKind = { Invoke: 0, TriggerCharacter: 1, TriggerForIncompleteCompletions: 2 };
const FileChangeType = { Changed: 1, Created: 2, Deleted: 3 };

class FileSystemError extends Error {
    constructor(messageOrUri, code = 'Unknown') {
        const msg = messageOrUri instanceof Uri ? `${code}: ${messageOrUri.toString()}` : String(messageOrUri || code);
        super(msg);
        this.name = 'FileSystemError';
        this.code = code;
    }
    static FileNotFound(messageOrUri) { return new FileSystemError(messageOrUri, 'FileNotFound'); }
    static FileExists(messageOrUri) { return new FileSystemError(messageOrUri, 'FileExists'); }
    static FileNotADirectory(messageOrUri) { return new FileSystemError(messageOrUri, 'FileNotADirectory'); }
    static FileIsADirectory(messageOrUri) { return new FileSystemError(messageOrUri, 'FileIsADirectory'); }
    static NoPermissions(messageOrUri) { return new FileSystemError(messageOrUri, 'NoPermissions'); }
    static Unavailable(messageOrUri) { return new FileSystemError(messageOrUri, 'Unavailable'); }
}

class SemanticTokensLegend {
    constructor(tokenTypes = [], tokenModifiers = []) {
        this.tokenTypes = Array.isArray(tokenTypes) ? tokenTypes.map(String) : [];
        this.tokenModifiers = Array.isArray(tokenModifiers) ? tokenModifiers.map(String) : [];
    }
}

class SemanticTokens {
    constructor(data, resultId) {
        this.data = data instanceof Uint32Array ? data : new Uint32Array(Array.isArray(data) ? data : []);
        this.resultId = resultId;
    }
}

class SemanticTokensBuilder {
    constructor(legend) {
        this._legend = legend || null;
        this._entries = [];
    }
    push(lineOrRange, charOrTokenType, lengthOrModifiers, tokenTypeArg, tokenModifiersArg) {
        let line = 0, char = 0, length = 0, tokenType, tokenModifiers;
        if (typeof lineOrRange === 'number') {
            line = lineOrRange;
            char = Number(charOrTokenType || 0);
            length = Number(lengthOrModifiers || 0);
            tokenType = tokenTypeArg;
            tokenModifiers = tokenModifiersArg;
        } else if (lineOrRange && lineOrRange.start) {
            line = Number(lineOrRange.start.line || 0);
            char = Number(lineOrRange.start.character || 0);
            const endLine = Number(lineOrRange.end?.line ?? line);
            const endChar = Number(lineOrRange.end?.character ?? char);
            length = endLine === line ? Math.max(0, endChar - char) : Math.max(1, endChar);
            tokenType = charOrTokenType;
            tokenModifiers = lengthOrModifiers;
        }
        let typeIdx = typeof tokenType === 'number' ? tokenType : 0;
        if (typeof tokenType === 'string' && this._legend) {
            const idx = this._legend.tokenTypes.indexOf(tokenType);
            typeIdx = idx >= 0 ? idx : 0;
        }
        let modMask = 0;
        if (typeof tokenModifiers === 'number') {
            modMask = tokenModifiers;
        } else if (Array.isArray(tokenModifiers) && this._legend) {
            for (const m of tokenModifiers) {
                const bit = this._legend.tokenModifiers.indexOf(String(m));
                if (bit >= 0) modMask |= (1 << bit);
            }
        }
        this._entries.push({ line, char, length, typeIdx, modMask });
    }
    build(resultId) {
        const sorted = [...this._entries].sort((a, b) => (a.line !== b.line ? a.line - b.line : a.char - b.char));
        const out = new Uint32Array(sorted.length * 5);
        let prevLine = 0;
        let prevChar = 0;
        for (let i = 0; i < sorted.length; i++) {
            const e = sorted[i];
            const dLine = e.line - prevLine;
            const dChar = dLine === 0 ? e.char - prevChar : e.char;
            out[i * 5 + 0] = dLine;
            out[i * 5 + 1] = dChar;
            out[i * 5 + 2] = e.length;
            out[i * 5 + 3] = e.typeIdx;
            out[i * 5 + 4] = e.modMask;
            prevLine = e.line;
            prevChar = e.char;
        }
        return new SemanticTokens(out, resultId);
    }
}
const OverviewRulerLane = { Left: 1, Center: 2, Right: 4, Full: 7 };
const DecorationRangeBehavior = { OpenOpen: 0, ClosedClosed: 1, OpenClosed: 2, ClosedOpen: 3 };
const ExtensionKind = { UI: 1, Workspace: 2 };
const TestRunProfileKind = { Run: 1, Debug: 2, Coverage: 3 };
const NotebookCellKind = { Markup: 1, Code: 2 };
const CommentThreadCollapsibleState = { Collapsed: 0, Expanded: 1 };
const CommentMode = { Editing: 0, Preview: 1 };

class NotebookCellData {
    constructor(kind, value, languageId) {
        this.kind = kind ?? NotebookCellKind.Code;
        this.value = String(value || '');
        this.languageId = String(languageId || 'plaintext');
        this.outputs = [];
        this.metadata = {};
    }
}

class NotebookData {
    constructor(cells = []) {
        this.cells = Array.isArray(cells) ? cells : [];
        this.metadata = {};
    }
}

class TestMessage {
    constructor(message) {
        this.message = message;
    }
}

class TestRunRequest {
    constructor(include, exclude, profile, continuous = false) {
        this.include = include;
        this.exclude = exclude;
        this.profile = profile;
        this.continuous = Boolean(continuous);
    }
}

class DebugAdapterExecutable {
    constructor(command, args = [], options = {}) {
        this.command = command;
        this.args = Array.isArray(args) ? args : [];
        this.options = options;
    }
}

class DebugAdapterServer {
    constructor(port, host = '127.0.0.1') {
        this.port = port;
        this.host = host;
    }
}

class RelativePattern {
    constructor(base, pattern) {
        this.baseUri = base instanceof Uri ? base : Uri.file(typeof base === 'string' ? base : base?.uri?.fsPath || process.cwd());
        this.base = this.baseUri.fsPath;
        this.pattern = String(pattern || '**/*');
    }
}

class DocumentSymbol {
    constructor(name, detail, kind, range, selectionRange) {
        this.name = String(name || '');
        this.detail = String(detail || '');
        this.kind = kind ?? SymbolKind.Variable;
        this.range = range;
        this.selectionRange = selectionRange || range;
        this.children = [];
    }
}

class SymbolInformation {
    constructor(name, kind, containerNameOrRange, location) {
        this.name = String(name || '');
        this.kind = kind ?? SymbolKind.Variable;
        if (location) {
            this.containerName = String(containerNameOrRange || '');
            this.location = location;
        } else {
            this.containerName = '';
            this.location = containerNameOrRange;
        }
    }
}

class Diagnostic {
    constructor(range, message, severity = DiagnosticSeverity.Error) {
        this.range = range;
        this.message = String(message || '');
        this.severity = severity;
        this.source = '';
        this.code = undefined;
    }
}

class MarkdownString {
    constructor(value = '', supportThemeIcons = false) {
        this.value = String(value || '');
        this.isTrusted = false;
        this.supportThemeIcons = supportThemeIcons;
    }
    appendText(val) { this.value += String(val || ''); return this; }
    appendMarkdown(val) { this.value += String(val || ''); return this; }
    appendCodeblock(code, language = '') {
        this.value += `\n\`\`\`${language}\n${code}\n\`\`\`\n`;
        return this;
    }
}

class Hover {
    constructor(contents, range) {
        this.contents = Array.isArray(contents) ? contents : [contents];
        this.range = range;
    }
}

class ParameterInformation {
    constructor(label, documentation) {
        this.label = label;
        this.documentation = documentation;
    }
}

class SignatureInformation {
    constructor(label, documentation) {
        this.label = String(label || '');
        this.documentation = documentation;
        this.parameters = [];
    }
}

class SignatureHelp {
    constructor() {
        this.signatures = [];
        this.activeSignature = 0;
        this.activeParameter = 0;
    }
}

class CompletionItem {
    constructor(label, kind = CompletionItemKind.Text) {
        this.label = label;
        this.kind = kind;
    }
}

class CompletionList {
    constructor(items = [], isIncomplete = false) {
        this.items = items;
        this.isIncomplete = isIncomplete;
    }
}

class CodeAction {
    constructor(title, kind) {
        this.title = title;
        this.kind = kind;
    }
}

class ThemeColor { constructor(id) { this.id = id; } }
class ThemeIcon { constructor(id, color) { this.id = id; this.color = color; } }

class TreeItem {
    constructor(label, collapsibleState = TreeItemCollapsibleState.None) {
        this.label = label;
        this.collapsibleState = collapsibleState;
    }
}

// ─── Runtime Host State Mirrors ──────────────────────────────────────────────

const registeredCommands = new Map();
const documentsByPath = new Map();
let activeEditorPath = null;
let workspaceFoldersList = [];
let configStore = {};
const configDefaults = {};

const activatedExtensions = new Map(); // extensionId -> { meta, context, exports, status }
const registeredProviders = {
    formatting: [],      // { id, extensionId, selector, provider }
    rangeFormatting: [], // { id, extensionId, selector, provider }
    completion: [],      // { id, extensionId, selector, provider, triggerCharacters }
    hover: [],           // { id, extensionId, selector, provider }
    codeAction: [],      // { id, extensionId, selector, provider, metadata }
    definition: [],      // { id, extensionId, selector, provider }
    reference: [],       // { id, extensionId, selector, provider }
    documentSymbol: [],  // { id, extensionId, selector, provider }
    rename: [],          // { id, extensionId, selector, provider }
    signatureHelp: [],   // { id, extensionId, selector, provider }
    semanticTokens: [],  // { id, extensionId, selector, provider, legend, isRange }
};
const registeredFileSystemProviders = new Map(); // scheme -> { extensionId, provider, options }
const languageStatusItems = new Map();
const activeFileWatchers = new Set();
const extensionTerminals = [];
function emitTreeViewsSnapshot() {
    notifyHost('ext:treeViewsChanged', {
        treeViews: Array.from(treeProviders.entries()).map(([viewId, v]) => ({
            viewId,
            extensionId: v.extensionId,
            title: v.title || viewId,
        })),
    });
}
let nextProviderId = 1;
const statusBarItems = new Map();
const outputChannels = new Map();
const diagnosticCollections = new Map();
const webviewPanels = new Map();
const treeProviders = new Map();       // viewId -> { extensionId, provider, title }
const webviewViewProviders = new Map(); // viewId -> { extensionId, provider, options }
const scmSourceControls = [];         // { id, label, rootPath, inputBox, groups, extensionId }
const taskProviders = [];             // { id, extensionId, type, provider }
const authProviders = new Map();      // providerId -> { label, provider, supportsMultipleAccounts, extensionId }
const debugFactories = [];            // { id, debugType, factory, extensionId }
const debugConfigProviders = [];      // { id, debugType, provider, extensionId }
const testControllers = new Map();    // controllerId -> { id, label, extensionId, itemsMap, runs, profiles }
const notebookSerializers = new Map(); // notebookType -> { serializer, options, extensionId }
const commentControllers = new Map();  // controllerId -> { id, label, extensionId, threads }
const customEditorProviders = new Map(); // viewType -> { provider, options, extensionId }
const onDidChangeSessionsEmitter = new EventEmitter();
const onDidStartDebugSessionEmitter = new EventEmitter();
const onDidTerminateDebugSessionEmitter = new EventEmitter();
const onDidChangeBreakpointsEmitter = new EventEmitter();
const decorationTypes = new Map();
let nextDecorationId = 1;

const onDidOpenTextDocumentEmitter = new EventEmitter();
const onDidChangeTextDocumentEmitter = new EventEmitter();
const onDidSaveTextDocumentEmitter = new EventEmitter();
const onDidCloseTextDocumentEmitter = new EventEmitter();
const onDidChangeActiveTextEditorEmitter = new EventEmitter();
const onDidChangeVisibleTextEditorsEmitter = new EventEmitter();
const onDidChangeTextEditorSelectionEmitter = new EventEmitter();
const onDidChangeWorkspaceFoldersEmitter = new EventEmitter();
const onDidChangeConfigurationEmitter = new EventEmitter();
const onDidChangeExtensionsEmitter = new EventEmitter();
const onDidGrantWorkspaceTrustEmitter = new EventEmitter();

function normalizePathKey(p) {
    const s = String(p || '');
    if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[a-zA-Z]:[\\/]/.test(s) && !/^file:/i.test(s)) {
        return s;
    }
    const resolved = path.resolve(s);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function coerceUri(uriOrPath) {
    if (uriOrPath instanceof Uri) return uriOrPath;
    const raw = String(uriOrPath?.uri ? uriOrPath.uri : uriOrPath || '');
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[a-zA-Z]:[\\/]/.test(raw)) {
        return Uri.parse(raw);
    }
    return Uri.file(raw);
}

function positionAtInText(rawText, offset) {
    const txt = String(rawText || '');
    const clamped = Math.max(0, Math.min(txt.length, offset));
    const prefix = txt.slice(0, clamped);
    const split = prefix.split(/\r?\n/);
    return new Position(split.length - 1, (split[split.length - 1] || '').length);
}

function offsetAtInText(rawText, position) {
    const lines = String(rawText || '').split(/\r?\n/);
    const ln = Math.max(0, Math.min(lines.length - 1, position?.line ?? 0));
    let offset = 0;
    for (let i = 0; i < ln; i++) {
        offset += lines[i].length + 1;
    }
    return offset + Math.max(0, Math.min((lines[ln] || '').length, position?.character ?? 0));
}

function applyTextEditsToState(docState, edits) {
    if (!docState || !Array.isArray(edits) || edits.length === 0) return false;
    let text = String(docState.content || '');
    const resolved = edits
        .map((e) => ({
            start: offsetAtInText(text, e.range?.start),
            end: offsetAtInText(text, e.range?.end),
            newText: String(e.newText ?? ''),
        }))
        .sort((a, b) => (b.start !== a.start ? b.start - a.start : b.end - a.end));
    for (const ed of resolved) {
        text = text.slice(0, ed.start) + ed.newText + text.slice(ed.end);
    }
    docState.content = text;
    docState.version = (Number(docState.version) || 1) + 1;
    return true;
}

function buildTextDocument(docState) {
    if (!docState) return undefined;
    if (docState.documentObj) return docState.documentObj;
    const fsPath = docState.filePath;
    const uri = docState.uriObj ? docState.uriObj : (docState.uriString ? Uri.parse(docState.uriString) : Uri.file(fsPath));
    const getLines = () => String(docState.content || '').split(/\r?\n/);
    const getText = (range) => {
        const txt = String(docState.content || '');
        if (!range) return txt;
        const startOff = offsetAtInText(txt, range.start);
        const endOff = offsetAtInText(txt, range.end);
        return txt.slice(Math.min(startOff, endOff), Math.max(startOff, endOff));
    };
    const doc = {
        uri,
        fileName: fsPath,
        isUntitled: false,
        get languageId() { return docState.languageId || 'plaintext'; },
        get version() { return Number(docState.version) || 1; },
        get isDirty() { return Boolean(docState.isDirty); },
        get isClosed() { return Boolean(docState.isClosed); },
        eol: EndOfLine.LF,
        get lineCount() { return getLines().length; },
        getText,
        lineAt(lineOrPos) {
            const linesArr = getLines();
            const idx = Math.max(0, Math.min(linesArr.length - 1, typeof lineOrPos === 'number' ? lineOrPos : (lineOrPos?.line ?? 0)));
            const text = linesArr[idx] || '';
            return {
                lineNumber: idx,
                text,
                range: new Range(idx, 0, idx, text.length),
                rangeIncludingLineBreak: new Range(idx, 0, idx + 1, 0),
                firstNonWhitespaceCharacterIndex: text.search(/\S|$/),
                isEmptyOrWhitespace: text.trim().length === 0,
            };
        },
        positionAt(offset) {
            return positionAtInText(docState.content, offset);
        },
        offsetAt(position) {
            return offsetAtInText(docState.content, position);
        },
        save: async () => true,
        validateRange: (r) => r,
        validatePosition: (p) => p,
    };
    docState.documentObj = doc;
    return doc;
}

function buildTextEditor(docState) {
    if (!docState) return undefined;
    if (docState.editorObj) return docState.editorObj;
    const document = buildTextDocument(docState);
    const getSel = () => {
        const sel = docState.selection || { startLine: 0, startCol: 0, endLine: 0, endCol: 0 };
        return new Selection(sel.startLine || 0, sel.startCol || 0, sel.endLine || 0, sel.endCol || 0);
    };
    const ed = {
        document,
        get selection() { return getSel(); },
        get selections() { return [getSel()]; },
        options: { tabSize: docState.tabSize || 2, insertSpaces: true },
        viewColumn: ViewColumn.One,
        edit: async (callback) => {
            const edits = [];
            const editBuilder = {
                replace: (location, val) => {
                    const range = location instanceof Position ? new Range(location, location) : location;
                    edits.push(TextEdit.replace(range, val));
                },
                insert: (pos, val) => edits.push(TextEdit.insert(pos, val)),
                delete: (range) => edits.push(TextEdit.delete(range)),
            };
            callback(editBuilder);
            if (edits.length === 0) return true;
            const prevText = String(docState.content || '');
            applyTextEditsToState(docState, edits);
            await callHost('workspace:applyEdits', {
                filePath: docState.filePath,
                edits: edits.map((e) => ({
                    range: {
                        start: { line: e.range.start.line, character: e.range.start.character },
                        end: { line: e.range.end.line, character: e.range.end.character },
                    },
                    newText: e.newText,
                })),
            });
            const changes = computeContentChanges(prevText, docState.content);
            onDidChangeTextDocumentEmitter.fire({ document, contentChanges: changes, reason: undefined });
            return true;
        },
        revealRange: () => {},
        setDecorations: (decorationType, rangesOrOptions) => {
            const decKey = decorationType?.key || String(decorationType || '');
            const decMeta = decorationTypes.get(decKey)?.options || {};
            const normalized = (Array.isArray(rangesOrOptions) ? rangesOrOptions : []).slice(0, 200).map((item) => {
                const r = item?.range || item;
                return {
                    startLine: r?.start?.line ?? 0,
                    startCol: r?.start?.character ?? 0,
                    endLine: r?.end?.line ?? r?.start?.line ?? 0,
                    endCol: r?.end?.character ?? r?.start?.character ?? 0,
                    hoverMessage: typeof item?.hoverMessage === 'string'
                        ? item.hoverMessage
                        : (item?.hoverMessage?.value || ''),
                };
            });
            notifyHost('ext:editorDecorations', {
                filePath: docState.filePath,
                decorationKey: decKey,
                options: decMeta,
                ranges: normalized,
            });
        },
    };
    docState.editorObj = ed;
    return ed;
}

function globToRegExp(globStr) {
    const normalized = String(globStr || '').replace(/\\/g, '/');
    let out = '^';
    let i = 0;
    while (i < normalized.length) {
        const ch = normalized[i];
        if (ch === '*') {
            if (normalized[i + 1] === '*') {
                if (normalized[i + 2] === '/') {
                    out += '(?:.*/)?';
                    i += 3;
                    continue;
                }
                out += '.*';
                i += 2;
                continue;
            }
            out += '[^/]*';
            i += 1;
            continue;
        }
        if (ch === '?') {
            out += '[^/]';
            i += 1;
            continue;
        }
        if (ch === '{') {
            const close = normalized.indexOf('}', i + 1);
            if (close > i) {
                const body = normalized.slice(i + 1, close)
                    .split(',')
                    .map((alt) => alt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
                    .join('|');
                out += `(?:${body})`;
                i = close + 1;
                continue;
            }
        }
        out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        i += 1;
    }
    return new RegExp(`${out}$`, process.platform === 'win32' ? 'i' : '');
}

function matchGlobPattern(pattern, filePath) {
    if (!pattern) return true;
    const rawPat = typeof pattern === 'string' ? pattern : String(pattern.pattern || '**/*');
    const normPath = String(filePath || '').replace(/\\/g, '/');
    try {
        return globToRegExp(rawPat).test(normPath);
    } catch {
        return false;
    }
}

function matchDocumentFilterScore(filter, doc) {
    if (!filter || !doc) return 0;
    if (typeof filter === 'string') {
        if (filter === '*') return 5;
        return filter === doc.languageId ? 10 : 0;
    }
    if (typeof filter === 'object') {
        if (filter.language && filter.language !== '*' && filter.language !== doc.languageId) return 0;
        if (filter.scheme && filter.scheme !== '*' && filter.scheme !== doc.uri.scheme) return 0;
        if (filter.pattern && !matchGlobPattern(filter.pattern, doc.uri.fsPath)) return 0;
        if (filter.language || filter.pattern || filter.scheme) return 10;
    }
    return 0;
}

function matchesSelector(selector, doc) {
    if (!selector) return true;
    const list = Array.isArray(selector) ? selector : [selector];
    return list.some((item) => matchDocumentFilterScore(item, doc) > 0);
}

function computeContentChanges(prevText, nextText) {
    const oldStr = String(prevText || '');
    const newStr = String(nextText || '');
    if (oldStr === newStr) return [];
    let start = 0;
    const minLen = Math.min(oldStr.length, newStr.length);
    while (start < minLen && oldStr[start] === newStr[start]) start++;
    let oldEnd = oldStr.length;
    let newEnd = newStr.length;
    while (oldEnd > start && newEnd > start && oldStr[oldEnd - 1] === newStr[newEnd - 1]) {
        oldEnd--;
        newEnd--;
    }
    const startPos = positionAtInText(oldStr, start);
    const endPos = positionAtInText(oldStr, oldEnd);
    return [{
        range: new Range(startPos, endPos),
        rangeOffset: start,
        rangeLength: oldEnd - start,
        text: newStr.slice(start, newEnd),
    }];
}

function toExtWebviewUri(localUri) {
    if (!localUri) return Uri.from({ scheme: 'shilpi-ext', authority: 'local', path: '/asset' });
    if (localUri instanceof Uri && localUri.scheme === 'shilpi-ext') return localUri;
    const fsPath = localUri instanceof Uri ? localUri.fsPath : String(localUri || '');
    return Uri.from({
        scheme: 'shilpi-ext',
        authority: 'local',
        path: '/asset',
        query: `path=${encodeURIComponent(fsPath)}`,
    });
}

function createVscodeApiForExtension(extensionMeta) {
    const extId = extensionMeta.id;
    return {
        version: '1.89.0',
        ExtensionMode,
        ExtensionKind,
        Uri,
        Position,
        Range,
        Selection,
        Location,
        TextEdit,
        WorkspaceEdit,
        Diagnostic,
        DiagnosticSeverity,
        DiagnosticTag,
        FileType,
        FileChangeType,
        FileSystemError,
        SemanticTokens,
        SemanticTokensLegend,
        SemanticTokensBuilder,
        MarkdownString,
        Hover,
        ParameterInformation,
        SignatureInformation,
        SignatureHelp,
        CompletionItem,
        CompletionItemKind,
        CompletionTriggerKind,
        CompletionList,
        CodeAction,
        CodeActionKind,
        CodeActionTriggerKind,
        LanguageStatusSeverity,
        LogLevel,
        OverviewRulerLane,
        DecorationRangeBehavior,
        TestRunProfileKind,
        TestMessage,
        TestRunRequest,
        NotebookCellKind,
        NotebookCellData,
        NotebookData,
        CommentThreadCollapsibleState,
        CommentMode,
        DebugAdapterExecutable,
        DebugAdapterServer,
        SymbolKind,
        SymbolInformation,
        DocumentSymbol,
        RelativePattern,
        ThemeColor,
        ThemeIcon,
        TreeItem,
        TreeItemCollapsibleState,
        StatusBarAlignment,
        ViewColumn,
        ConfigurationTarget,
        ProgressLocation,
        EndOfLine,
        FileType,
        TaskScope,
        TaskGroup,
        TaskRevealKind,
        ShellExecution,
        ProcessExecution,
        Task,
        Disposable,
        EventEmitter,
        CancellationTokenSource,
        env: {
            appName: 'Shilpi Code IDE',
            appRoot: extensionMeta.extensionPath,
            language: 'en',
            uriScheme: 'shilpi',
            clipboard: {
                readText: async () => callHost('env:clipboardRead', {}),
                writeText: async (txt) => callHost('env:clipboardWrite', { text: String(txt || '') }),
            },
            openExternal: async (target) => callHost('env:openExternal', { url: target.toString() }),
        },
        commands: {
            registerCommand(commandId, callback, thisArg) {
                const fn = thisArg ? callback.bind(thisArg) : callback;
                registeredCommands.set(commandId, { extensionId: extId, callback: fn });
                notifyHost('ext:commandRegistered', { commandId, extensionId: extId });
                return new Disposable(() => {
                    const cur = registeredCommands.get(commandId);
                    if (cur && cur.extensionId === extId) {
                        registeredCommands.delete(commandId);
                    }
                });
            },
            registerTextEditorCommand(commandId, callback, thisArg) {
                return this.registerCommand(commandId, (...args) => {
                    const activeState = activeEditorPath ? documentsByPath.get(normalizePathKey(activeEditorPath)) : null;
                    const editor = buildTextEditor(activeState);
                    if (!editor) return undefined;
                    return callback.call(thisArg, editor, { replace: () => {}, insert: () => {}, delete: () => {} }, ...args);
                });
            },
            async executeCommand(commandId, ...args) {
                const entry = registeredCommands.get(commandId);
                if (entry) {
                    return await entry.callback(...args);
                }
                return await callHost('commands:executeBuiltin', { commandId, args });
            },
            async getCommands(filterInternal = false) {
                const all = Array.from(registeredCommands.keys());
                return filterInternal ? all.filter((c) => !c.startsWith('_')) : all;
            },
        },
        window: {
            get activeTextEditor() {
                const activeState = activeEditorPath ? documentsByPath.get(normalizePathKey(activeEditorPath)) : null;
                return buildTextEditor(activeState);
            },
            get visibleTextEditors() {
                return Array.from(documentsByPath.values()).map((d) => buildTextEditor(d)).filter(Boolean);
            },
            onDidChangeActiveTextEditor: onDidChangeActiveTextEditorEmitter.event,
            onDidChangeVisibleTextEditors: onDidChangeVisibleTextEditorsEmitter.event,
            onDidChangeTextEditorSelection: onDidChangeTextEditorSelectionEmitter.event,
            async showTextDocument(docOrUri) {
                const uri = docOrUri instanceof Uri ? docOrUri : (docOrUri?.uri instanceof Uri ? docOrUri.uri : coerceUri(docOrUri?.fileName || docOrUri));
                const isCustomScheme = uri.scheme && uri.scheme !== 'file';
                const targetPath = isCustomScheme ? uri.toString() : uri.fsPath;
                if (!targetPath) return undefined;
                const key = normalizePathKey(targetPath);
                let docState = documentsByPath.get(key);
                if (!docState) {
                    let content = '';
                    if (isCustomScheme) {
                        const fsp = registeredFileSystemProviders.get(uri.scheme);
                        if (!fsp?.provider?.readFile) throw FileSystemError.Unavailable(uri);
                        const bytes = await Promise.resolve(fsp.provider.readFile(uri));
                        content = Buffer.from(bytes).toString('utf8');
                    } else if (fs.existsSync(targetPath)) {
                        content = await fs.promises.readFile(targetPath, 'utf8');
                    }
                    docState = { filePath: targetPath, uriString: uri.toString(), uriObj: uri, content, languageId: inferLanguageId(uri.path || targetPath), version: 1, isDirty: false, isClosed: false };
                    documentsByPath.set(key, docState);
                    onDidOpenTextDocumentEmitter.fire(buildTextDocument(docState));
                }
                activeEditorPath = targetPath;
                const ed = buildTextEditor(docState);
                onDidChangeActiveTextEditorEmitter.fire(ed);
                return ed;
            },
            async showOpenDialog() { return undefined; },
            async showSaveDialog() { return undefined; },
            createTextEditorDecorationType(options = {}) {
                const decId = `${extId}:dec:${nextDecorationId++}`;
                decorationTypes.set(decId, { id: decId, extensionId: extId, options });
                return {
                    key: decId,
                    dispose() { decorationTypes.delete(decId); },
                };
            },
            registerTreeDataProvider(viewId, treeDataProvider) {
                const id = String(viewId || '');
                treeProviders.set(id, { extensionId: extId, provider: treeDataProvider, title: id });
                notifyHost('ext:treeViewRegistered', { viewId: id, extensionId: extId, title: id });
                emitTreeViewsSnapshot();
                let changeDisp = null;
                if (typeof treeDataProvider?.onDidChangeTreeData === 'function') {
                    changeDisp = treeDataProvider.onDidChangeTreeData(() => {
                        notifyHost('ext:treeViewUpdated', { viewId: id, extensionId: extId });
                    });
                }
                return new Disposable(() => {
                    treeProviders.delete(id);
                    try { changeDisp?.dispose?.(); } catch {}
                    emitTreeViewsSnapshot();
                });
            },
            get terminals() { return extensionTerminals; },
            createTerminal(nameOrOptions, shellPath, shellArgs) {
                const name = typeof nameOrOptions === 'string'
                    ? nameOrOptions
                    : String(nameOrOptions?.name || `${extId} Terminal`);
                const termId = `${extId}:term:${extensionTerminals.length + 1}`;
                const closeEmitter = new EventEmitter();
                const term = {
                    name,
                    processId: Promise.resolve(process.pid),
                    creationOptions: typeof nameOrOptions === 'object' ? nameOrOptions : { name, shellPath, shellArgs },
                    exitStatus: undefined,
                    sendText: (text, addNewLine = true) => {
                        notifyHost('ext:terminalSendText', { termId, name, extensionId: extId, text: String(text || '') + (addNewLine ? '\n' : '') });
                    },
                    show: () => notifyHost('ext:terminalShow', { termId, name, extensionId: extId }),
                    hide: () => {},
                    dispose: () => {
                        const idx = extensionTerminals.indexOf(term);
                        if (idx >= 0) extensionTerminals.splice(idx, 1);
                        closeEmitter.fire(term);
                        closeEmitter.dispose();
                    },
                };
                extensionTerminals.push(term);
                notifyHost('ext:terminalCreate', { termId, name, extensionId: extId });
                return term;
            },
            createTreeView(viewId, options = {}) {
                const id = String(viewId || '');
                const disp = options?.treeDataProvider
                    ? this.registerTreeDataProvider(id, options.treeDataProvider)
                    : new Disposable();
                const selEmitter = new EventEmitter();
                return {
                    title: id,
                    description: '',
                    selection: [],
                    visible: true,
                    onDidChangeSelection: selEmitter.event,
                    onDidChangeVisibility: new EventEmitter().event,
                    onDidCollapseElement: new EventEmitter().event,
                    onDidExpandElement: new EventEmitter().event,
                    reveal: async () => {},
                    dispose: () => {
                        disp.dispose();
                        selEmitter.dispose();
                    },
                };
            },
            registerWebviewViewProvider(viewId, provider, options = {}) {
                const id = String(viewId || '');
                webviewViewProviders.set(id, { extensionId: extId, provider, options });
                const panelId = `${extId}:wvview:${id}`;
                const onDidDisposeEmitter = new EventEmitter();
                const onDidReceiveMessageEmitter = new EventEmitter();
                let _html = '';
                const webviewView = {
                    viewType: id,
                    title: id,
                    visible: true,
                    webview: {
                        options: options?.webviewOptions || {},
                        cspSource: 'shilpi-ext: https: data: blob:',
                        get html() { return _html; },
                        set html(v) {
                            _html = String(v || '');
                            notifyHost('ext:webviewPanel', { panelId, extensionId: extId, viewType: id, title: id, html: _html, active: false });
                        },
                        asWebviewUri: (localUri) => toExtWebviewUri(localUri),
                        postMessage: (message) => {
                            notifyHost('ext:webviewPostMessage', { panelId, message });
                            return Promise.resolve(true);
                        },
                        onDidReceiveMessage: onDidReceiveMessageEmitter.event,
                    },
                    onDidDispose: onDidDisposeEmitter.event,
                    onDidChangeVisibility: new EventEmitter().event,
                    show: () => notifyHost('ext:webviewPanel', { panelId, extensionId: extId, viewType: id, title: id, html: _html, active: true }),
                };
                if (typeof provider?.resolveWebviewView === 'function') {
                    try {
                        Promise.resolve(
                            provider.resolveWebviewView(webviewView, { state: undefined }, new CancellationTokenSource().token)
                        ).catch(() => {});
                    } catch {}
                }
                return new Disposable(() => {
                    webviewViewProviders.delete(id);
                    onDidDisposeEmitter.fire();
                    onDidDisposeEmitter.dispose();
                    onDidReceiveMessageEmitter.dispose();
                });
            },
            registerCustomEditorProvider(viewType, provider, options = {}) {
                const vt = String(viewType || '');
                customEditorProviders.set(vt, { provider, options, extensionId: extId });
                return new Disposable(() => {
                    customEditorProviders.delete(vt);
                });
            },
            showInformationMessage(message, ...items) {
                const itemTitles = items.filter((i) => typeof i === 'string' || (i && typeof i.title === 'string')).map((i) => (typeof i === 'string' ? i : i.title));
                return callHost('window:showMessage', { level: 'info', extensionId: extId, message: String(message || ''), actions: itemTitles });
            },
            showWarningMessage(message, ...items) {
                const itemTitles = items.filter((i) => typeof i === 'string' || (i && typeof i.title === 'string')).map((i) => (typeof i === 'string' ? i : i.title));
                return callHost('window:showMessage', { level: 'warn', extensionId: extId, message: String(message || ''), actions: itemTitles });
            },
            showErrorMessage(message, ...items) {
                const itemTitles = items.filter((i) => typeof i === 'string' || (i && typeof i.title === 'string')).map((i) => (typeof i === 'string' ? i : i.title));
                return callHost('window:showMessage', { level: 'error', extensionId: extId, message: String(message || ''), actions: itemTitles });
            },
            showInputBox(options = {}) {
                return callHost('window:showInputBox', { extensionId: extId, options });
            },
            showQuickPick(items, options = {}) {
                return Promise.resolve(items).then((resolved) => callHost('window:showQuickPick', { extensionId: extId, items: resolved, options }));
            },
            createOutputChannel(name, options) {
                const channelId = `${extId}::${name}`;
                let buffer = '';
                const isLog = Boolean(options && typeof options === 'object' && options.log);
                const logLevelEmitter = new EventEmitter();
                const appendFormattedLine = (lvl, msg, ...args) => {
                    const extra = args.length > 0 ? ' ' + args.map((a) => (a instanceof Error ? (a.stack || a.message) : (typeof a === 'object' ? JSON.stringify(a) : String(a)))).join(' ') : '';
                    ch.appendLine(`[${lvl}] ${String(msg ?? '')}${extra}`);
                };
                const ch = {
                    name,
                    logLevel: isLog ? LogLevel.Info : LogLevel.Info,
                    onDidChangeLogLevel: logLevelEmitter.event,
                    append(value) {
                        const s = String(value || '');
                        buffer += s;
                        notifyHost('ext:outputAppend', { channelId, name, extensionId: extId, text: s, show: false });
                    },
                    appendLine(value) {
                        const s = String(value || '') + '\n';
                        buffer += s;
                        notifyHost('ext:outputAppend', { channelId, name, extensionId: extId, text: s, show: false });
                    },
                    trace(msg, ...args) { appendFormattedLine('trace', msg, ...args); },
                    debug(msg, ...args) { appendFormattedLine('debug', msg, ...args); },
                    info(msg, ...args) { appendFormattedLine('info', msg, ...args); },
                    warn(msg, ...args) { appendFormattedLine('warn', msg, ...args); },
                    error(msg, ...args) { appendFormattedLine('error', msg, ...args); },
                    replace(value) {
                        buffer = String(value || '');
                        notifyHost('ext:outputReplace', { channelId, name, extensionId: extId, text: buffer });
                    },
                    clear() {
                        buffer = '';
                        notifyHost('ext:outputClear', { channelId, name, extensionId: extId });
                    },
                    show(preserveFocus = false) {
                        notifyHost('ext:outputShow', { channelId, name, extensionId: extId, preserveFocus: Boolean(preserveFocus) });
                    },
                    hide() {},
                    dispose() {
                        outputChannels.delete(channelId);
                        logLevelEmitter.dispose();
                        notifyHost('ext:outputDispose', { channelId, name, extensionId: extId });
                    },
                };
                outputChannels.set(channelId, ch);
                return ch;
            },
            createStatusBarItem(alignmentOrId = StatusBarAlignment.Left, priorityArg = 0) {
                const itemId = typeof alignmentOrId === 'string' ? alignmentOrId : `${extId}:sb:${statusBarItems.size + 1}`;
                const alignment = typeof alignmentOrId === 'number' ? alignmentOrId : StatusBarAlignment.Left;
                const state = { id: itemId, extensionId: extId, alignment, priority: Number(priorityArg) || 0, name: '', text: '', tooltip: '', command: '', color: '', backgroundColor: undefined, visible: false };
                const sync = () => notifyHost('ext:statusBarUpdate', { ...state });
                let _name = '', _text = '', _tooltip = '', _command = '', _color = '', _bg = undefined;
                const item = {
                    id: itemId,
                    alignment,
                    priority: state.priority,
                    get name() { return _name; },
                    set name(v) { _name = String(v || ''); state.name = _name; },
                    get text() { return _text; },
                    set text(v) { _text = String(v || ''); state.text = _text; if (state.visible) sync(); },
                    get tooltip() { return _tooltip; },
                    set tooltip(v) { _tooltip = typeof v === 'string' ? v : (v?.value || ''); state.tooltip = _tooltip; if (state.visible) sync(); },
                    get command() { return _command; },
                    set command(v) { _command = typeof v === 'string' ? v : (v?.command || ''); state.command = _command; if (state.visible) sync(); },
                    get color() { return _color; },
                    set color(v) { _color = typeof v === 'string' ? v : (v?.id || ''); state.color = _color; if (state.visible) sync(); },
                    get backgroundColor() { return _bg; },
                    set backgroundColor(v) { _bg = v; state.backgroundColor = v?.id || v; },
                    show() { state.visible = true; sync(); },
                    hide() { state.visible = false; sync(); },
                    dispose() {
                        statusBarItems.delete(itemId);
                        state.visible = false;
                        notifyHost('ext:statusBarDispose', { id: itemId });
                    },
                };
                statusBarItems.set(itemId, item);
                return item;
            },
            createWebviewPanel(viewType, title, showOptions = ViewColumn.One, options = {}) {
                const panelId = `${extId}:wv:${Date.now()}:${webviewPanels.size + 1}`;
                const onDidDisposeEmitter = new EventEmitter();
                const onDidChangeViewStateEmitter = new EventEmitter();
                const onDidReceiveMessageEmitter = new EventEmitter();
                let _title = String(title || viewType);
                let _html = '';
                let _disposed = false;
                const panel = {
                    viewType,
                    get title() { return _title; },
                    set title(v) { _title = String(v || ''); notifyHost('ext:webviewPanel', { panelId, extensionId: extId, viewType, title: _title, html: _html, active: true }); },
                    viewColumn: typeof showOptions === 'number' ? showOptions : (showOptions?.viewColumn || ViewColumn.One),
                    active: true,
                    visible: true,
                    options,
                    onDidDispose: onDidDisposeEmitter.event,
                    onDidChangeViewState: onDidChangeViewStateEmitter.event,
                    webview: {
                        options: options || {},
                        cspSource: 'shilpi-ext: https: data: blob:',
                        get html() { return _html; },
                        set html(v) {
                            _html = String(v || '');
                            notifyHost('ext:webviewPanel', { panelId, extensionId: extId, viewType, title: _title, html: _html, active: true });
                        },
                        asWebviewUri: (localUri) => toExtWebviewUri(localUri),
                        postMessage: (message) => {
                            notifyHost('ext:webviewPostMessage', { panelId, message });
                            return Promise.resolve(true);
                        },
                        onDidReceiveMessage: onDidReceiveMessageEmitter.event,
                    },
                    reveal: () => notifyHost('ext:webviewPanel', { panelId, extensionId: extId, viewType, title: _title, html: _html, active: true }),
                    dispose: () => {
                        if (_disposed) return;
                        _disposed = true;
                        webviewPanels.delete(panelId);
                        onDidDisposeEmitter.fire();
                        onDidDisposeEmitter.dispose();
                        onDidReceiveMessageEmitter.dispose();
                        notifyHost('ext:webviewDispose', { panelId });
                    },
                    _deliverWebviewMessage: (msg) => onDidReceiveMessageEmitter.fire(msg),
                };
                webviewPanels.set(panelId, panel);
                notifyHost('ext:webviewPanel', { panelId, extensionId: extId, viewType, title: _title, html: _html, active: true });
                return panel;
            },
            async withProgress(options, task) {
                const title = String(options?.title || 'Extension Task');
                notifyHost('ext:progress', { extensionId: extId, state: 'start', title });
                try {
                    return await task({ report: (val) => notifyHost('ext:progress', { extensionId: extId, state: 'report', title, message: val?.message || '' }) }, new CancellationTokenSource().token);
                } finally {
                    notifyHost('ext:progress', { extensionId: extId, state: 'done', title });
                }
            },
        },
        workspace: {
            get workspaceFolders() { return workspaceFoldersList; },
            get name() { return workspaceFoldersList[0]?.name; },
            get isTrusted() { return true; },
            onDidGrantWorkspaceTrust: onDidGrantWorkspaceTrustEmitter.event,
            get textDocuments() { return Array.from(documentsByPath.values()).map((d) => buildTextDocument(d)); },
            getWorkspaceFolder(uri) {
                const rawPath = uri instanceof Uri ? uri.fsPath : String(uri?.fsPath || uri || '');
                if (!rawPath) return undefined;
                const normTarget = normalizePathKey(rawPath);
                let bestMatch = undefined;
                let bestLen = -1;
                for (const wf of workspaceFoldersList) {
                    const wfRoot = normalizePathKey(wf.uri.fsPath);
                    if (normTarget === wfRoot || normTarget.startsWith(wfRoot + path.sep)) {
                        if (wfRoot.length > bestLen) {
                            bestLen = wfRoot.length;
                            bestMatch = wf;
                        }
                    }
                }
                return bestMatch;
            },
            onDidOpenTextDocument: onDidOpenTextDocumentEmitter.event,
            onDidChangeTextDocument: onDidChangeTextDocumentEmitter.event,
            onDidSaveTextDocument: onDidSaveTextDocumentEmitter.event,
            onDidCloseTextDocument: onDidCloseTextDocumentEmitter.event,
            onDidChangeWorkspaceFolders: onDidChangeWorkspaceFoldersEmitter.event,
            onDidChangeConfiguration: onDidChangeConfigurationEmitter.event,
            asRelativePath(pathOrUri, includeWorkspaceFolder) {
                const rawPath = pathOrUri instanceof Uri ? pathOrUri.fsPath : String(pathOrUri || '');
                for (const wf of workspaceFoldersList) {
                    const rel = path.relative(wf.uri.fsPath, rawPath);
                    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
                        return includeWorkspaceFolder && workspaceFoldersList.length > 1
                            ? `${wf.name}/${rel.replace(/\\/g, '/')}`
                            : rel.replace(/\\/g, '/');
                    }
                }
                return rawPath;
            },
            getConfiguration(section) {
                const merged = { ...configDefaults, ...configStore };
                const prefix = section ? `${section}.` : '';
                const cfg = {};
                const assignNested = (obj, pathStr, val) => {
                    const parts = pathStr.split('.');
                    let cur = obj;
                    for (let i = 0; i < parts.length - 1; i++) {
                        const seg = parts[i];
                        if (!cur[seg] || typeof cur[seg] !== 'object' || Array.isArray(cur[seg])) {
                            cur[seg] = {};
                        }
                        cur = cur[seg];
                    }
                    cur[parts[parts.length - 1]] = val;
                };
                for (const [k, val] of Object.entries(merged)) {
                    if (section) {
                        if (k.startsWith(prefix)) {
                            assignNested(cfg, k.slice(prefix.length), val);
                        }
                    } else {
                        assignNested(cfg, k, val);
                    }
                }
                const methods = {
                    get(key, defaultValue) {
                        const fullKey = prefix + key;
                        if (Object.prototype.hasOwnProperty.call(merged, fullKey)) return merged[fullKey];
                        if (!section && Object.prototype.hasOwnProperty.call(merged, key)) return merged[key];
                        return defaultValue;
                    },
                    has(key) {
                        const fullKey = prefix + key;
                        if (Object.prototype.hasOwnProperty.call(merged, fullKey)) return true;
                        const dotPrefix = `${fullKey}.`;
                        return Object.keys(merged).some((mk) => mk.startsWith(dotPrefix));
                    },
                    inspect(key) {
                        const fullKey = prefix + key;
                        return {
                            key: fullKey,
                            defaultValue: configDefaults[fullKey],
                            globalValue: configStore[fullKey],
                            workspaceValue: configStore[fullKey],
                        };
                    },
                    async update(key, value) {
                        const fullKey = prefix + key;
                        configStore[fullKey] = value;
                        notifyHost('ext:configUpdated', { key: fullKey, value });
                        onDidChangeConfigurationEmitter.fire({ affectsConfiguration: (s) => fullKey.startsWith(s) });
                    },
                };
                for (const [mName, fn] of Object.entries(methods)) {
                    Object.defineProperty(cfg, mName, { value: fn, enumerable: false, configurable: true, writable: true });
                }
                return cfg;
            },
            async openTextDocument(uriOrPath) {
                const uri = coerceUri(uriOrPath);
                const isCustomScheme = uri.scheme && uri.scheme !== 'file';
                const targetPath = isCustomScheme ? uri.toString() : uri.fsPath;
                const key = normalizePathKey(targetPath);
                if (documentsByPath.has(key)) return buildTextDocument(documentsByPath.get(key));
                let content = '';
                if (isCustomScheme) {
                    const fsp = registeredFileSystemProviders.get(uri.scheme);
                    if (!fsp?.provider?.readFile) {
                        throw FileSystemError.Unavailable(uri);
                    }
                    const bytes = await Promise.resolve(fsp.provider.readFile(uri));
                    content = Buffer.from(bytes).toString('utf8');
                } else {
                    content = fs.existsSync(targetPath) ? await fs.promises.readFile(targetPath, 'utf8') : '';
                }
                const docState = { filePath: targetPath, uriString: uri.toString(), uriObj: uri, languageId: inferLanguageId(uri.path || targetPath), version: 1, isDirty: false, content };
                documentsByPath.set(key, docState);
                return buildTextDocument(docState);
            },
            registerFileSystemProvider(scheme, provider, options = {}) {
                const cleanScheme = String(scheme || '').trim();
                if (!cleanScheme || cleanScheme === 'file') {
                    throw new Error(`Invalid custom FileSystemProvider scheme: ${cleanScheme}`);
                }
                let changeDisp = null;
                if (typeof provider?.onDidChangeFile === 'function') {
                    changeDisp = provider.onDidChangeFile((changes) => {
                        notifyHost('ext:fileSystemChanged', {
                            scheme: cleanScheme,
                            extensionId: extId,
                            changes: Array.isArray(changes) ? changes.map((c) => ({ type: c.type, uri: c.uri?.toString?.() || String(c.uri || '') })) : [],
                        });
                    });
                }
                registeredFileSystemProviders.set(cleanScheme, { extensionId: extId, provider, options });
                notifyHost('ext:fileSystemProviderRegistered', { scheme: cleanScheme, extensionId: extId });
                return new Disposable(() => {
                    const cur = registeredFileSystemProviders.get(cleanScheme);
                    if (cur && cur.provider === provider) registeredFileSystemProviders.delete(cleanScheme);
                    try { changeDisp?.dispose?.(); } catch {}
                });
            },
            async findFiles(include, exclude, maxResults = 200) {
                const res = await callHost('workspace:findFiles', { include: String(include || '**/*'), exclude: String(exclude || ''), maxResults });
                return Array.isArray(res) ? res.map((fp) => Uri.file(fp)) : [];
            },
            createFileSystemWatcher(globPattern, ignoreCreateEvents = false, ignoreChangeEvents = false, ignoreDeleteEvents = false) {
                const createEmitter = new EventEmitter();
                const changeEmitter = new EventEmitter();
                const deleteEmitter = new EventEmitter();
                const rawPat = typeof globPattern === 'string'
                    ? globPattern
                    : String(globPattern?.pattern || '**/*');
                const cleanExtMatch = rawPat.match(/\*(\.[a-z0-9_]+)$/i)?.[1]?.toLowerCase() || '';
                const baseDirs = [];
                if (globPattern instanceof RelativePattern && fs.existsSync(globPattern.base)) {
                    baseDirs.push(globPattern.base);
                } else {
                    for (const wf of workspaceFoldersList) {
                        if (wf?.uri?.fsPath && fs.existsSync(wf.uri.fsPath)) baseDirs.push(wf.uri.fsPath);
                    }
                }
                const fsWatchers = [];
                for (const dir of baseDirs.slice(0, 4)) {
                    try {
                        const w = fs.watch(dir, { recursive: true }, (eventType, filename) => {
                            if (!filename) return;
                            const fullPath = path.join(dir, String(filename));
                            if (cleanExtMatch && !fullPath.toLowerCase().endsWith(cleanExtMatch)) return;
                            const uri = Uri.file(fullPath);
                            if (eventType === 'rename') {
                                if (fs.existsSync(fullPath)) {
                                    if (!ignoreCreateEvents) createEmitter.fire(uri);
                                } else if (!ignoreDeleteEvents) {
                                    deleteEmitter.fire(uri);
                                }
                            } else if (!ignoreChangeEvents) {
                                changeEmitter.fire(uri);
                            }
                        });
                        w.on('error', () => {});
                        fsWatchers.push(w);
                    } catch {}
                }
                const watcherObj = {
                    ignoreCreateEvents,
                    ignoreChangeEvents,
                    ignoreDeleteEvents,
                    onDidCreate: createEmitter.event,
                    onDidChange: changeEmitter.event,
                    onDidDelete: deleteEmitter.event,
                    dispose() {
                        activeFileWatchers.delete(watcherObj);
                        for (const w of fsWatchers) { try { w.close(); } catch {} }
                        createEmitter.dispose();
                        changeEmitter.dispose();
                        deleteEmitter.dispose();
                    },
                };
                activeFileWatchers.add(watcherObj);
                return watcherObj;
            },
            async applyEdit(workspaceEdit) {
                const entries = workspaceEdit.entries();
                for (const [uri, edits] of entries) {
                    const key = normalizePathKey(uri.fsPath);
                    const docState = documentsByPath.get(key);
                    if (docState) {
                        const prevText = String(docState.content || '');
                        applyTextEditsToState(docState, edits);
                        const changes = computeContentChanges(prevText, docState.content);
                        if (changes.length > 0) {
                            onDidChangeTextDocumentEmitter.fire({ document: buildTextDocument(docState), contentChanges: changes, reason: undefined });
                        }
                    }
                    await callHost('workspace:applyEdits', {
                        filePath: uri.fsPath,
                        edits: edits.map((e) => ({
                            range: { start: { line: e.range.start.line, character: e.range.start.character }, end: { line: e.range.end.line, character: e.range.end.character } },
                            newText: e.newText,
                        })),
                    });
                }
                return true;
            },
            fs: {
                readFile: async (uriOrStr) => {
                    const uri = coerceUri(uriOrStr);
                    if (uri.scheme && uri.scheme !== 'file') {
                        const fsp = registeredFileSystemProviders.get(uri.scheme);
                        if (!fsp?.provider?.readFile) throw FileSystemError.Unavailable(uri);
                        const res = await Promise.resolve(fsp.provider.readFile(uri));
                        return res instanceof Uint8Array ? res : new Uint8Array(res || []);
                    }
                    return new Uint8Array(await fs.promises.readFile(uri.fsPath));
                },
                writeFile: async (uriOrStr, bytes, opts) => {
                    const uri = coerceUri(uriOrStr);
                    const buf = bytes instanceof Uint8Array ? bytes : Buffer.from(bytes || '');
                    if (uri.scheme && uri.scheme !== 'file') {
                        const fsp = registeredFileSystemProviders.get(uri.scheme);
                        if (!fsp?.provider?.writeFile) throw FileSystemError.Unavailable(uri);
                        if (fsp.options?.isReadonly) throw FileSystemError.NoPermissions(uri);
                        await Promise.resolve(fsp.provider.writeFile(uri, buf, opts || { create: true, overwrite: true }));
                        return;
                    }
                    await fs.promises.writeFile(uri.fsPath, Buffer.from(buf));
                },
                stat: async (uriOrStr) => {
                    const uri = coerceUri(uriOrStr);
                    if (uri.scheme && uri.scheme !== 'file') {
                        const fsp = registeredFileSystemProviders.get(uri.scheme);
                        if (!fsp?.provider?.stat) throw FileSystemError.Unavailable(uri);
                        return await Promise.resolve(fsp.provider.stat(uri));
                    }
                    const st = await fs.promises.stat(uri.fsPath);
                    return { type: st.isDirectory() ? FileType.Directory : FileType.File, ctime: st.ctimeMs, mtime: st.mtimeMs, size: st.size };
                },
                readDirectory: async (uriOrStr) => {
                    const uri = coerceUri(uriOrStr);
                    if (uri.scheme && uri.scheme !== 'file') {
                        const fsp = registeredFileSystemProviders.get(uri.scheme);
                        if (!fsp?.provider?.readDirectory) throw FileSystemError.Unavailable(uri);
                        return await Promise.resolve(fsp.provider.readDirectory(uri));
                    }
                    const ents = await fs.promises.readdir(uri.fsPath, { withFileTypes: true });
                    return ents.map((e) => [e.name, e.isDirectory() ? FileType.Directory : FileType.File]);
                },
                createDirectory: async (uriOrStr) => {
                    const uri = coerceUri(uriOrStr);
                    if (uri.scheme && uri.scheme !== 'file') {
                        const fsp = registeredFileSystemProviders.get(uri.scheme);
                        if (!fsp?.provider?.createDirectory) throw FileSystemError.Unavailable(uri);
                        await Promise.resolve(fsp.provider.createDirectory(uri));
                        return;
                    }
                    await fs.promises.mkdir(uri.fsPath, { recursive: true });
                },
                delete: async (uriOrStr, opts) => {
                    const uri = coerceUri(uriOrStr);
                    if (uri.scheme && uri.scheme !== 'file') {
                        const fsp = registeredFileSystemProviders.get(uri.scheme);
                        if (!fsp?.provider?.delete) throw FileSystemError.Unavailable(uri);
                        await Promise.resolve(fsp.provider.delete(uri, opts || { recursive: false }));
                        return;
                    }
                    await fs.promises.rm(uri.fsPath, { recursive: Boolean(opts?.recursive), force: true });
                },
                rename: async (srcOrStr, dstOrStr, opts) => {
                    const src = coerceUri(srcOrStr);
                    const dst = coerceUri(dstOrStr);
                    if ((src.scheme && src.scheme !== 'file') || (dst.scheme && dst.scheme !== 'file')) {
                        const fsp = registeredFileSystemProviders.get(src.scheme || dst.scheme);
                        if (!fsp?.provider?.rename) throw FileSystemError.Unavailable(src);
                        await Promise.resolve(fsp.provider.rename(src, dst, opts || { overwrite: false }));
                        return;
                    }
                    await fs.promises.rename(src.fsPath, dst.fsPath);
                },
                copy: async (srcOrStr, dstOrStr, opts) => {
                    const src = coerceUri(srcOrStr);
                    const dst = coerceUri(dstOrStr);
                    if (src.scheme && src.scheme !== 'file') {
                        const fsp = registeredFileSystemProviders.get(src.scheme);
                        if (typeof fsp?.provider?.copy === 'function') {
                            await Promise.resolve(fsp.provider.copy(src, dst, opts || { overwrite: false }));
                            return;
                        }
                        if (fsp?.provider?.readFile && fsp?.provider?.writeFile) {
                            const bytes = await Promise.resolve(fsp.provider.readFile(src));
                            await Promise.resolve(fsp.provider.writeFile(dst, bytes, { create: true, overwrite: Boolean(opts?.overwrite) }));
                            return;
                        }
                        throw FileSystemError.Unavailable(src);
                    }
                    await fs.promises.copyFile(src.fsPath, dst.fsPath);
                },
            },
        },
        languages: {
            createDiagnosticCollection(name = 'default') {
                const entries = new Map();
                const colId = `${extId}::${name}`;
                const emitAll = () => {
                    const serialized = [];
                    for (const [fsPath, diags] of entries.entries()) {
                        serialized.push({
                            filePath: fsPath,
                            diagnostics: diags.map((d) => ({
                                startLineNumber: (d.range?.start?.line ?? 0) + 1,
                                startColumn: (d.range?.start?.character ?? 0) + 1,
                                endLineNumber: (d.range?.end?.line ?? 0) + 1,
                                endColumn: Math.max(2, (d.range?.end?.character ?? 0) + 1),
                                message: String(d.message || ''),
                                severity: d.severity ?? DiagnosticSeverity.Error,
                                source: d.source || name || extId,
                            })),
                        });
                    }
                    notifyHost('ext:diagnostics', { collectionId: colId, extensionId: extId, entries: serialized });
                };
                const col = {
                    name,
                    set(uriOrEntries, diagnostics) {
                        if (Array.isArray(uriOrEntries)) {
                            for (const [u, d] of uriOrEntries) {
                                entries.set(u instanceof Uri ? u.fsPath : String(u), d || []);
                            }
                        } else {
                            const key = uriOrEntries instanceof Uri ? uriOrEntries.fsPath : String(uriOrEntries);
                            if (!diagnostics) entries.delete(key);
                            else entries.set(key, diagnostics);
                        }
                        emitAll();
                    },
                    delete(uri) { entries.delete(uri instanceof Uri ? uri.fsPath : String(uri)); emitAll(); },
                    clear() { entries.clear(); emitAll(); },
                    get(uri) { return entries.get(uri instanceof Uri ? uri.fsPath : String(uri)); },
                    forEach(cb) { entries.forEach((d, k) => cb(Uri.file(k), d, col)); },
                    dispose() { entries.clear(); diagnosticCollections.delete(colId); emitAll(); },
                };
                diagnosticCollections.set(colId, col);
                return col;
            },
            registerDocumentFormattingEditProvider(selector, provider) {
                const id = nextProviderId++;
                registeredProviders.formatting.push({ id, extensionId: extId, selector, provider });
                return new Disposable(() => {
                    const idx = registeredProviders.formatting.findIndex((p) => p.id === id);
                    if (idx >= 0) registeredProviders.formatting.splice(idx, 1);
                });
            },
            registerDocumentRangeFormattingEditProvider(selector, provider) {
                const id = nextProviderId++;
                registeredProviders.rangeFormatting.push({ id, extensionId: extId, selector, provider });
                return new Disposable(() => {
                    const idx = registeredProviders.rangeFormatting.findIndex((p) => p.id === id);
                    if (idx >= 0) registeredProviders.rangeFormatting.splice(idx, 1);
                });
            },
            match(selector, doc) {
                if (!selector || !doc) return 0;
                const list = Array.isArray(selector) ? selector : [selector];
                let maxScore = 0;
                for (const item of list) {
                    const s = matchDocumentFilterScore(item, doc);
                    if (s > maxScore) maxScore = s;
                }
                return maxScore;
            },
            async getLanguages() {
                return [
                    'plaintext', 'javascript', 'javascriptreact', 'typescript', 'typescriptreact',
                    'json', 'jsonc', 'html', 'css', 'scss', 'less', 'markdown', 'yaml', 'python', 'rust', 'go', 'graphql',
                ];
            },
            createLanguageStatusItem(id, selector) {
                const itemId = String(id || `${extId}:langstatus:${languageStatusItems.size + 1}`);
                const item = {
                    id: itemId,
                    name: '',
                    selector: selector || [],
                    severity: LanguageStatusSeverity.Information,
                    text: '',
                    detail: '',
                    busy: false,
                    command: undefined,
                    accessibilityInformation: undefined,
                    dispose() {
                        languageStatusItems.delete(itemId);
                    },
                };
                languageStatusItems.set(itemId, item);
                return item;
            },
            registerCompletionItemProvider(selector, provider, ...triggerCharacters) {
                const id = nextProviderId++;
                registeredProviders.completion.push({ id, extensionId: extId, selector, provider, triggerCharacters });
                return new Disposable(() => {
                    const idx = registeredProviders.completion.findIndex((p) => p.id === id);
                    if (idx >= 0) registeredProviders.completion.splice(idx, 1);
                });
            },
            registerHoverProvider(selector, provider) {
                const id = nextProviderId++;
                registeredProviders.hover.push({ id, extensionId: extId, selector, provider });
                return new Disposable(() => {
                    const idx = registeredProviders.hover.findIndex((p) => p.id === id);
                    if (idx >= 0) registeredProviders.hover.splice(idx, 1);
                });
            },
            registerCodeActionsProvider(selector, provider, metadata = {}) {
                const id = nextProviderId++;
                registeredProviders.codeAction.push({ id, extensionId: extId, selector, provider, metadata });
                return new Disposable(() => {
                    const idx = registeredProviders.codeAction.findIndex((p) => p.id === id);
                    if (idx >= 0) registeredProviders.codeAction.splice(idx, 1);
                });
            },
            registerDefinitionProvider(selector, provider) {
                const id = nextProviderId++;
                registeredProviders.definition.push({ id, extensionId: extId, selector, provider });
                return new Disposable(() => {
                    const idx = registeredProviders.definition.findIndex((p) => p.id === id);
                    if (idx >= 0) registeredProviders.definition.splice(idx, 1);
                });
            },
            registerReferenceProvider(selector, provider) {
                const id = nextProviderId++;
                registeredProviders.reference.push({ id, extensionId: extId, selector, provider });
                return new Disposable(() => {
                    const idx = registeredProviders.reference.findIndex((p) => p.id === id);
                    if (idx >= 0) registeredProviders.reference.splice(idx, 1);
                });
            },
            registerDocumentSymbolProvider(selector, provider) {
                const id = nextProviderId++;
                registeredProviders.documentSymbol.push({ id, extensionId: extId, selector, provider });
                return new Disposable(() => {
                    const idx = registeredProviders.documentSymbol.findIndex((p) => p.id === id);
                    if (idx >= 0) registeredProviders.documentSymbol.splice(idx, 1);
                });
            },
            registerRenameProvider(selector, provider) {
                const id = nextProviderId++;
                registeredProviders.rename.push({ id, extensionId: extId, selector, provider });
                return new Disposable(() => {
                    const idx = registeredProviders.rename.findIndex((p) => p.id === id);
                    if (idx >= 0) registeredProviders.rename.splice(idx, 1);
                });
            },
            registerSignatureHelpProvider(selector, provider, ...triggerCharacters) {
                const id = nextProviderId++;
                registeredProviders.signatureHelp.push({ id, extensionId: extId, selector, provider, triggerCharacters });
                return new Disposable(() => {
                    const idx = registeredProviders.signatureHelp.findIndex((p) => p.id === id);
                    if (idx >= 0) registeredProviders.signatureHelp.splice(idx, 1);
                });
            },
            registerDocumentSemanticTokensProvider(selector, provider, legend) {
                const id = nextProviderId++;
                registeredProviders.semanticTokens.push({ id, extensionId: extId, selector, provider, legend, isRange: false });
                return new Disposable(() => {
                    const idx = registeredProviders.semanticTokens.findIndex((p) => p.id === id);
                    if (idx >= 0) registeredProviders.semanticTokens.splice(idx, 1);
                });
            },
            registerDocumentRangeSemanticTokensProvider(selector, provider, legend) {
                const id = nextProviderId++;
                registeredProviders.semanticTokens.push({ id, extensionId: extId, selector, provider, legend, isRange: true });
                return new Disposable(() => {
                    const idx = registeredProviders.semanticTokens.findIndex((p) => p.id === id);
                    if (idx >= 0) registeredProviders.semanticTokens.splice(idx, 1);
                });
            },
            getDiagnostics(resource) {
                if (resource) {
                    const fp = resource instanceof Uri ? resource.fsPath : String(resource);
                    const out = [];
                    for (const col of diagnosticCollections.values()) {
                        const got = col.get(fp);
                        if (Array.isArray(got)) out.push(...got);
                    }
                    return out;
                }
                return [];
            },
        },
        extensions: {
            get all() {
                return Array.from(activatedExtensions.values()).map((e) => ({
                    id: e.meta.id,
                    extensionPath: e.meta.extensionPath,
                    extensionUri: Uri.file(e.meta.extensionPath),
                    isActive: e.status === 'active',
                    packageJSON: e.meta.packageJSON,
                    exports: e.exports,
                }));
            },
            getExtension(id) {
                const found = activatedExtensions.get(id);
                if (!found) return undefined;
                return {
                    id: found.meta.id,
                    extensionPath: found.meta.extensionPath,
                    extensionUri: Uri.file(found.meta.extensionPath),
                    isActive: found.status === 'active',
                    packageJSON: found.meta.packageJSON,
                    exports: found.exports,
                };
            },
            onDidChange: onDidChangeExtensionsEmitter.event,
        },
        scm: {
            createSourceControl(id, label, rootUri) {
                const groups = new Map();
                const sc = {
                    id: String(id || 'scm'),
                    label: String(label || id || 'Source Control'),
                    rootPath: rootUri instanceof Uri ? rootUri.fsPath : (workspaceFoldersList[0]?.uri?.fsPath || ''),
                    extensionId: extId,
                    inputBox: { value: '', placeholder: '', enabled: true },
                    groups,
                };
                scmSourceControls.push(sc);
                const apiControl = {
                    id: sc.id,
                    label: sc.label,
                    rootUri: rootUri || workspaceFoldersList[0]?.uri,
                    inputBox: sc.inputBox,
                    count: 0,
                    createResourceGroup(groupId, groupLabel) {
                        let _states = [];
                        const grp = {
                            id: String(groupId || 'changes'),
                            label: String(groupLabel || groupId || 'Changes'),
                            hideWhenEmpty: false,
                            get resourceStates() { return _states; },
                            set resourceStates(val) {
                                _states = Array.isArray(val) ? val : [];
                                sc.groups.set(grp.id, {
                                    id: grp.id,
                                    label: grp.label,
                                    count: _states.length,
                                });
                                apiControl.count = Array.from(sc.groups.values()).reduce((sum, g) => sum + g.count, 0);
                            },
                            dispose() {
                                sc.groups.delete(grp.id);
                            },
                        };
                        sc.groups.set(grp.id, { id: grp.id, label: grp.label, count: 0 });
                        return grp;
                    },
                    dispose() {
                        const idx = scmSourceControls.indexOf(sc);
                        if (idx >= 0) scmSourceControls.splice(idx, 1);
                    },
                };
                return apiControl;
            },
        },
        tasks: {
            registerTaskProvider(type, provider) {
                const id = nextProviderId++;
                taskProviders.push({ id, extensionId: extId, type: String(type || 'shell'), provider });
                return new Disposable(() => {
                    const idx = taskProviders.findIndex((p) => p.id === id);
                    if (idx >= 0) taskProviders.splice(idx, 1);
                });
            },
            async fetchTasks(filter) {
                const cts = new CancellationTokenSource();
                const out = [];
                for (const p of taskProviders) {
                    if (filter?.type && p.type !== filter.type) continue;
                    try {
                        const res = await Promise.resolve(p.provider?.provideTasks?.(cts.token));
                        if (Array.isArray(res)) out.push(...res);
                    } catch {}
                }
                return out;
            },
            async executeTask(task) {
                const cmd = task?.execution?.commandLine
                    || (task?.execution?.command ? `${task.execution.command} ${(task.execution.args || []).join(' ')}`.trim() : '');
                if (cmd) {
                    const term = extensionTerminals[0] || null;
                    notifyHost('ext:terminalSendText', {
                        termId: term ? `${extId}:task` : `${extId}:task`,
                        name: task?.name || 'Task',
                        extensionId: extId,
                        text: cmd + '\n',
                    });
                }
                return { task, terminate: () => {} };
            },
        },
        l10n: {
            bundle: null,
            uri: undefined,
            t(message, ...args) {
                const raw = typeof message === 'string' ? message : String(message?.message || '');
                if (args.length === 1 && args[0] && typeof args[0] === 'object' && !Array.isArray(args[0])) {
                    return raw.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) =>
                        Object.prototype.hasOwnProperty.call(args[0], k) ? String(args[0][k]) : `{${k}}`
                    );
                }
                return raw.replace(/\{(\d+)\}/g, (_, idxStr) => {
                    const idx = Number(idxStr);
                    return idx < args.length ? String(args[idx]) : `{${idxStr}}`;
                });
            },
        },
        authentication: {
            onDidChangeSessions: onDidChangeSessionsEmitter.event,
            registerAuthenticationProvider(id, label, provider, options = {}) {
                const pid = String(id || '');
                authProviders.set(pid, {
                    label: String(label || pid),
                    provider,
                    supportsMultipleAccounts: Boolean(options?.supportsMultipleAccounts),
                    extensionId: extId,
                });
                onDidChangeSessionsEmitter.fire({ provider: { id: pid, label: String(label || pid) } });
                return new Disposable(() => {
                    authProviders.delete(pid);
                    onDidChangeSessionsEmitter.fire({ provider: { id: pid, label: String(label || pid) } });
                });
            },
            async getSession(providerId, scopes = [], options = {}) {
                const entry = authProviders.get(String(providerId || ''));
                if (!entry || !entry.provider) return undefined;
                if (typeof entry.provider.getSessions === 'function') {
                    const sessions = await Promise.resolve(entry.provider.getSessions(scopes, options));
                    if (Array.isArray(sessions) && sessions.length > 0) return sessions[0];
                }
                if (options?.createIfNone && typeof entry.provider.createSession === 'function') {
                    return await Promise.resolve(entry.provider.createSession(scopes, options));
                }
                return undefined;
            },
        },
        debug: {
            activeDebugSession: undefined,
            breakpoints: [],
            onDidStartDebugSession: onDidStartDebugSessionEmitter.event,
            onDidTerminateDebugSession: onDidTerminateDebugSessionEmitter.event,
            onDidChangeBreakpoints: onDidChangeBreakpointsEmitter.event,
            registerDebugAdapterDescriptorFactory(debugType, factory) {
                const id = nextProviderId++;
                debugFactories.push({ id, debugType: String(debugType || ''), factory, extensionId: extId });
                return new Disposable(() => {
                    const idx = debugFactories.findIndex((f) => f.id === id);
                    if (idx >= 0) debugFactories.splice(idx, 1);
                });
            },
            registerDebugConfigurationProvider(debugType, provider) {
                const id = nextProviderId++;
                debugConfigProviders.push({ id, debugType: String(debugType || ''), provider, extensionId: extId });
                return new Disposable(() => {
                    const idx = debugConfigProviders.findIndex((p) => p.id === id);
                    if (idx >= 0) debugConfigProviders.splice(idx, 1);
                });
            },
            async startDebugging(folder, nameOrConfiguration) {
                const ok = await callHost('debug:startDebugging', {
                    extensionId: extId,
                    folderPath: folder?.uri?.fsPath || workspaceFoldersList[0]?.uri?.fsPath || '',
                    config: nameOrConfiguration,
                });
                return Boolean(ok);
            },
            async stopDebugging() {
                return true;
            },
            addBreakpoints(bps) {
                if (Array.isArray(bps)) {
                    this.breakpoints.push(...bps);
                    onDidChangeBreakpointsEmitter.fire({ added: bps, removed: [], changed: [] });
                }
            },
            removeBreakpoints(bps) {
                if (!Array.isArray(bps)) return;
                const set = new Set(bps);
                this.breakpoints = this.breakpoints.filter((b) => !set.has(b));
                onDidChangeBreakpointsEmitter.fire({ added: [], removed: bps, changed: [] });
            },
        },
        tests: {
            createTestController(id, label) {
                const cid = String(id || `test-${testControllers.size + 1}`);
                const itemsMap = new Map();
                const profiles = [];
                const makeCollection = () => ({
                    get size() { return itemsMap.size; },
                    replace(items) {
                        itemsMap.clear();
                        for (const it of items || []) {
                            if (it?.id) itemsMap.set(it.id, it);
                        }
                    },
                    add(item) {
                        if (item?.id) itemsMap.set(item.id, item);
                    },
                    delete(itemId) { itemsMap.delete(itemId); },
                    get(itemId) { return itemsMap.get(itemId); },
                    forEach(cb) { itemsMap.forEach((v) => cb(v)); },
                    [Symbol.iterator]() { return itemsMap.values(); },
                });
                const record = { id: cid, label: String(label || cid), extensionId: extId, itemsMap, profiles, lastRunResults: [] };
                testControllers.set(cid, record);
                const ctrl = {
                    id: cid,
                    label: record.label,
                    items: makeCollection(),
                    createTestItem(itemId, itemLabel, uri) {
                        const childMap = new Map();
                        return {
                            id: String(itemId),
                            label: String(itemLabel || itemId),
                            uri,
                            children: {
                                get size() { return childMap.size; },
                                replace(items) { childMap.clear(); for (const c of items || []) if (c?.id) childMap.set(c.id, c); },
                                add(c) { if (c?.id) childMap.set(c.id, c); },
                                delete(idKey) { childMap.delete(idKey); },
                                get(idKey) { return childMap.get(idKey); },
                                forEach(cb) { childMap.forEach((v) => cb(v)); },
                            },
                            range: undefined,
                            tags: [],
                            canResolveChildren: false,
                            busy: false,
                        };
                    },
                    createRunProfile(profileLabel, kind, runHandler, isDefault = false) {
                        const prof = { label: String(profileLabel || 'Run'), kind, runHandler, isDefault, dispose() {} };
                        profiles.push(prof);
                        return prof;
                    },
                    createTestRun(_request, name) {
                        const runCts = new CancellationTokenSource();
                        return {
                            name: String(name || cid),
                            token: runCts.token,
                            isPersisted: false,
                            enqueued(test) { record.lastRunResults.push({ id: test?.id, state: 'enqueued' }); },
                            started(test) { record.lastRunResults.push({ id: test?.id, state: 'started' }); },
                            skipped(test) { record.lastRunResults.push({ id: test?.id, state: 'skipped' }); },
                            passed(test, duration) { record.lastRunResults.push({ id: test?.id, state: 'passed', duration }); },
                            failed(test, message, duration) { record.lastRunResults.push({ id: test?.id, state: 'failed', message: String(message?.message || message || ''), duration }); },
                            errored(test, message, duration) { record.lastRunResults.push({ id: test?.id, state: 'errored', message: String(message?.message || message || ''), duration }); },
                            appendOutput() {},
                            end() { runCts.dispose(); },
                        };
                    },
                    invalidateTestResults() {},
                    dispose() { testControllers.delete(cid); },
                };
                return ctrl;
            },
        },
        notebooks: {
            registerNotebookSerializer(notebookType, serializer, options = {}) {
                const nt = String(notebookType || '');
                notebookSerializers.set(nt, { serializer, options, extensionId: extId });
                return new Disposable(() => {
                    notebookSerializers.delete(nt);
                });
            },
        },
        comments: {
            createCommentController(id, label) {
                const cid = String(id || `comment-${commentControllers.size + 1}`);
                const threads = [];
                const controller = {
                    id: cid,
                    label: String(label || cid),
                    createCommentThread(uri, range, comments = []) {
                        const th = {
                            uri,
                            range,
                            comments: Array.isArray(comments) ? comments : [],
                            collapsibleState: CommentThreadCollapsibleState.Expanded,
                            canReply: true,
                            dispose() {
                                const idx = threads.indexOf(th);
                                if (idx >= 0) threads.splice(idx, 1);
                            },
                        };
                        threads.push(th);
                        return th;
                    },
                    dispose() {
                        commentControllers.delete(cid);
                    },
                };
                commentControllers.set(cid, controller);
                return controller;
            },
        },
    };
}

function inferLanguageId(filePath) {
    const ext = path.extname(String(filePath || '')).toLowerCase();
    const map = {
        '.ts': 'typescript', '.tsx': 'typescriptreact', '.js': 'javascript', '.jsx': 'javascriptreact',
        '.py': 'python', '.json': 'json', '.md': 'markdown', '.css': 'css', '.html': 'html',
        '.rs': 'rust', '.go': 'go', '.yaml': 'yaml', '.yml': 'yaml',
    };
    return map[ext] || 'plaintext';
}

// Install global Node Module._load hook for `require('vscode')` and ESM hook for `import ... from 'vscode'`
let activeExtensionContextOwner = { id: 'shilpi.exthost', extensionPath: process.cwd(), packageJSON: {} };
globalThis.__shilpiGetVscodeApi = (fromUrl) => {
    let fsPath = '';
    if (fromUrl && typeof fromUrl === 'string' && fromUrl.startsWith('file:')) {
        try { fsPath = fileURLToPath(fromUrl); } catch {}
    }
    const owner = findOwnerForFilename(fsPath) || activeExtensionContextOwner;
    return createVscodeApiForExtension(owner);
};

let esmVscodeHookRegistered = false;
function ensureEsmVscodeHook() {
    if (esmVscodeHookRegistered || typeof Module.register !== 'function') return;
    esmVscodeHookRegistered = true;
    const exportKeys = Object.keys(createVscodeApiForExtension({ id: 'shilpi.exthost', extensionPath: process.cwd(), packageJSON: {} }));
    const loaderSource = `
let keys = [];
export async function initialize(data) {
    if (Array.isArray(data)) keys = data;
}
export async function resolve(specifier, context, nextResolve) {
    if (specifier === 'vscode') {
        const parent = context?.parentURL || '';
        return { url: 'shilpi-vscode:shim?parent=' + encodeURIComponent(parent), shortCircuit: true };
    }
    return nextResolve(specifier, context);
}
export async function load(url, context, nextLoad) {
    if (url.startsWith('shilpi-vscode:shim')) {
        const parsed = new URL(url);
        const parentUrl = parsed.searchParams.get('parent') || '';
        const exportsCode = keys.map((k) => 'export const ' + k + ' = api[' + JSON.stringify(k) + '];').join('\\n');
        const source = 'const api = globalThis.__shilpiGetVscodeApi(' + JSON.stringify(parentUrl) + ');\\nexport default api;\\n' + exportsCode + '\\n';
        return { format: 'module', shortCircuit: true, source };
    }
    return nextLoad(url, context);
}
`;
    const loaderUrl = 'data:text/javascript;base64,' + Buffer.from(loaderSource, 'utf8').toString('base64');
    Module.register(loaderUrl, pathToFileURL(__filename).href, { data: exportKeys });
}

const origModuleLoad = Module._load;
Module._load = function shilpiVscodeShimLoad(request, parent, isMain) {
    if (request === 'vscode') {
        const owner = findOwnerForFilename(parent?.filename) || activeExtensionContextOwner;
        return createVscodeApiForExtension(owner);
    }
    return origModuleLoad.apply(this, arguments);
};

function findOwnerForFilename(filename) {
    if (!filename) return null;
    const norm = normalizePathKey(filename);
    for (const entry of activatedExtensions.values()) {
        const root = normalizePathKey(entry.meta.extensionPath);
        if (norm.startsWith(root)) return entry.meta;
    }
    return null;
}

// ─── RPC Method Dispatch ─────────────────────────────────────────────────────

const handlers = {
    async activateExtension({ extensionId, extensionPath, mainPath, packageJSON }) {
        if (activatedExtensions.has(extensionId) && activatedExtensions.get(extensionId).status === 'active') {
            return { ok: true, alreadyActive: true, commands: getCommandsForExtension(extensionId) };
        }
        const configContribs = Array.isArray(packageJSON?.contributes?.configuration)
            ? packageJSON.contributes.configuration
            : (packageJSON?.contributes?.configuration ? [packageJSON.contributes.configuration] : []);
        for (const cfgSection of configContribs) {
            const props = cfgSection?.properties || {};
            for (const [k, schema] of Object.entries(props)) {
                if (schema && Object.prototype.hasOwnProperty.call(schema, 'default') && !Object.prototype.hasOwnProperty.call(configDefaults, k)) {
                    configDefaults[k] = schema.default;
                }
            }
        }
        const resolvedMain = path.isAbsolute(mainPath) ? mainPath : path.resolve(extensionPath, mainPath);
        if (!fs.existsSync(resolvedMain)) {
            return { ok: false, error: `Entrypoint not found: ${resolvedMain}` };
        }
        const meta = { id: extensionId, extensionPath, mainPath: resolvedMain, packageJSON: packageJSON || {} };
        const subscriptions = [];
        const memGlobal = new Map();
        const memWorkspace = new Map();
        const memSecrets = new Map();
        const secretsChangeEmitter = new EventEmitter();
        const envVarsMap = new Map();
        const makeEnvVarCollection = () => ({
            persistent: true,
            description: `${extensionId} environment overrides`,
            replace(variable, value) { envVarsMap.set(String(variable), { value: String(value), type: 1 }); },
            append(variable, value) { envVarsMap.set(String(variable), { value: String(value), type: 2 }); },
            prepend(variable, value) { envVarsMap.set(String(variable), { value: String(value), type: 3 }); },
            get(variable) { return envVarsMap.get(String(variable)); },
            forEach(cb, thisArg) { envVarsMap.forEach((v, k) => cb.call(thisArg, k, v, this)); },
            delete(variable) { envVarsMap.delete(String(variable)); },
            clear() { envVarsMap.clear(); },
            getScoped() { return makeEnvVarCollection(); },
        });
        const context = {
            subscriptions,
            extensionPath,
            extensionUri: Uri.file(extensionPath),
            extensionMode: ExtensionMode.Production,
            globalStorageUri: Uri.file(path.join(extensionPath, '.global-storage')),
            storageUri: Uri.file(path.join(extensionPath, '.ws-storage')),
            logUri: Uri.file(path.join(extensionPath, '.log')),
            asAbsolutePath: (rel) => path.resolve(extensionPath, rel),
            globalState: { get: (k, d) => (memGlobal.has(k) ? memGlobal.get(k) : d), update: async (k, v) => { memGlobal.set(k, v); }, keys: () => Array.from(memGlobal.keys()), setKeysForSync: () => {} },
            workspaceState: { get: (k, d) => (memWorkspace.has(k) ? memWorkspace.get(k) : d), update: async (k, v) => { memWorkspace.set(k, v); }, keys: () => Array.from(memWorkspace.keys()) },
            secrets: {
                get: async (k) => {
                    const keyStr = String(k);
                    try {
                        const remote = await callHost('secrets:get', { extensionId, key: keyStr });
                        if (remote !== null && remote !== undefined) return String(remote);
                    } catch {
                        // Fall back to process-local cache if host RPC is unavailable
                    }
                    return memSecrets.get(keyStr);
                },
                store: async (k, v) => {
                    const keyStr = String(k);
                    const valStr = String(v ?? '');
                    memSecrets.set(keyStr, valStr);
                    try {
                        await callHost('secrets:store', { extensionId, key: keyStr, value: valStr });
                    } catch {
                        // Fall back silently if standalone worker has no secret store RPC
                    }
                    secretsChangeEmitter.fire({ key: keyStr });
                },
                delete: async (k) => {
                    const keyStr = String(k);
                    memSecrets.delete(keyStr);
                    try {
                        await callHost('secrets:delete', { extensionId, key: keyStr });
                    } catch {
                        // Fall back silently
                    }
                    secretsChangeEmitter.fire({ key: keyStr });
                },
                onDidChange: secretsChangeEmitter.event,
            },
            environmentVariableCollection: makeEnvVarCollection(),
            extension: {
                id: extensionId,
                extensionUri: Uri.file(extensionPath),
                extensionPath,
                isActive: true,
                packageJSON: packageJSON || {},
                extensionKind: ExtensionKind.Workspace,
            },
        };
        const record = { meta, context, exports: undefined, moduleExports: undefined, status: 'activating' };
        activatedExtensions.set(extensionId, record);
        activeExtensionContextOwner = meta;
        try {
            let mod;
            const prefersEsm = packageJSON?.type === 'module' || resolvedMain.endsWith('.mjs');
            if (prefersEsm) {
                ensureEsmVscodeHook();
                mod = await import(pathToFileURL(resolvedMain).href);
            } else {
                try {
                    mod = require(resolvedMain);
                } catch (reqErr) {
                    if (reqErr?.code === 'ERR_REQUIRE_ESM') {
                        ensureEsmVscodeHook();
                        mod = await import(pathToFileURL(resolvedMain).href);
                    } else {
                        throw reqErr;
                    }
                }
            }
            record.moduleExports = mod;
            if (typeof mod?.activate === 'function') {
                record.exports = await Promise.resolve(mod.activate(context));
            }
            record.status = 'active';
            onDidChangeExtensionsEmitter.fire();
            return { ok: true, commands: getCommandsForExtension(extensionId) };
        } catch (err) {
            record.status = 'error';
            return { ok: false, error: err?.stack || err?.message || String(err) };
        }
    },

    async deactivateExtension({ extensionId }) {
        const rec = activatedExtensions.get(extensionId);
        if (!rec) return { ok: true };
        for (const sub of rec.context.subscriptions || []) {
            if (sub && typeof sub.dispose === 'function') {
                try { sub.dispose(); } catch {}
            }
        }
        try {
            const mod = rec.moduleExports || require(rec.meta.mainPath);
            if (typeof mod?.deactivate === 'function') await Promise.resolve(mod.deactivate());
        } catch {}
        activatedExtensions.delete(extensionId);
        return { ok: true };
    },

    async executeCommand({ commandId, args = [] }) {
        const cmd = registeredCommands.get(commandId);
        if (!cmd) return { ok: false, error: `Command not registered: ${commandId}` };
        const result = await Promise.resolve(cmd.callback(...args));
        return { ok: true, result: result === undefined ? null : result };
    },

    async syncWorkspace({ roots = [], config = {} }) {
        workspaceFoldersList = (roots || []).filter(Boolean).map((rp, idx) => ({
            uri: Uri.file(rp),
            name: path.basename(rp) || `workspace-${idx + 1}`,
            index: idx,
        }));
        if (config && typeof config === 'object') {
            configStore = { ...configStore, ...config };
            onDidChangeConfigurationEmitter.fire({ affectsConfiguration: () => true });
        }
        onDidChangeWorkspaceFoldersEmitter.fire({ added: workspaceFoldersList, removed: [] });
        return { ok: true };
    },

    async syncDocument({ filePath, content, languageId, version, isDirty, isActive, selection, eventType }) {
        const key = normalizePathKey(filePath);
        const existing = documentsByPath.get(key);
        const nextContent = String(content || '');
        const nextLang = languageId || existing?.languageId || inferLanguageId(filePath);
        const nextVersion = Number(version) || (existing ? existing.version + 1 : 1);
        let docState = existing;
        let contentChanges = [];
        if (!docState) {
            docState = {
                filePath,
                content: nextContent,
                languageId: nextLang,
                version: nextVersion,
                isDirty: Boolean(isDirty),
                isClosed: false,
                selection,
            };
            documentsByPath.set(key, docState);
        } else {
            const prevContent = docState.content;
            contentChanges = computeContentChanges(prevContent, nextContent);
            docState.content = nextContent;
            docState.languageId = nextLang;
            docState.version = nextVersion;
            docState.isDirty = Boolean(isDirty);
            docState.isClosed = eventType === 'close';
            if (selection !== undefined) docState.selection = selection;
        }
        const doc = buildTextDocument(docState);
        if (!existing || eventType === 'open') {
            onDidOpenTextDocumentEmitter.fire(doc);
        } else if (eventType === 'save') {
            onDidSaveTextDocumentEmitter.fire(doc);
        } else if (eventType === 'close') {
            documentsByPath.delete(key);
            onDidCloseTextDocumentEmitter.fire(doc);
            if (activeEditorPath && normalizePathKey(activeEditorPath) === key) activeEditorPath = null;
            return { ok: true };
        } else if (contentChanges.length > 0 || eventType === 'change') {
            onDidChangeTextDocumentEmitter.fire({ document: doc, contentChanges, reason: undefined });
        }
        if (isActive) {
            activeEditorPath = filePath;
            onDidChangeActiveTextEditorEmitter.fire(buildTextEditor(docState));
        }
        return { ok: true };
    },

    async provideCompletion({ filePath, line, character, triggerCharacter }) {
        const docState = documentsByPath.get(normalizePathKey(filePath));
        if (!docState) return [];
        const doc = buildTextDocument(docState);
        const pos = new Position(line, character);
        const cts = new CancellationTokenSource();
        const items = [];
        for (const p of registeredProviders.completion) {
            if (!matchesSelector(p.selector, doc)) continue;
            try {
                const res = await Promise.resolve(p.provider.provideCompletionItems(doc, pos, cts.token, { triggerKind: triggerCharacter ? 1 : 0, triggerCharacter }));
                const arr = Array.isArray(res) ? res : (res?.items || []);
                for (const it of arr.slice(0, 80)) {
                    items.push({
                        label: typeof it.label === 'string' ? it.label : (it.label?.label || String(it.label)),
                        kind: it.kind ?? CompletionItemKind.Text,
                        detail: it.detail || '',
                        documentation: typeof it.documentation === 'string' ? it.documentation : (it.documentation?.value || ''),
                        insertText: typeof it.insertText === 'string' ? it.insertText : (it.insertText?.value || undefined),
                    });
                }
            } catch {}
        }
        return items;
    },

    async provideHover({ filePath, line, character }) {
        const docState = documentsByPath.get(normalizePathKey(filePath));
        if (!docState) return null;
        const doc = buildTextDocument(docState);
        const pos = new Position(line, character);
        const cts = new CancellationTokenSource();
        for (const p of registeredProviders.hover) {
            if (!matchesSelector(p.selector, doc)) continue;
            try {
                const hover = await Promise.resolve(p.provider.provideHover(doc, pos, cts.token));
                if (hover && Array.isArray(hover.contents) && hover.contents.length > 0) {
                    return {
                        contents: hover.contents.map((c) => typeof c === 'string' ? c : (c?.value || '')).filter(Boolean),
                    };
                }
            } catch {}
        }
        return null;
    },

    async provideCodeActions({ filePath, range, onlyKind }) {
        const docState = documentsByPath.get(normalizePathKey(filePath));
        if (!docState) return [];
        const doc = buildTextDocument(docState);
        const r = new Range(
            range?.startLine ?? 0,
            range?.startCol ?? 0,
            range?.endLine ?? 0,
            range?.endCol ?? 0
        );
        const cts = new CancellationTokenSource();
        const diags = [];
        for (const col of diagnosticCollections.values()) {
            const got = col.get(filePath);
            if (Array.isArray(got)) diags.push(...got);
        }
        const out = [];
        for (const p of registeredProviders.codeAction) {
            if (!matchesSelector(p.selector, doc)) continue;
            try {
                const res = await Promise.resolve(
                    p.provider.provideCodeActions(doc, r, { diagnostics: diags, only: onlyKind }, cts.token)
                );
                if (!Array.isArray(res)) continue;
                for (const item of res.slice(0, 30)) {
                    if (!item) continue;
                    const edits = [];
                    if (item.edit && typeof item.edit.entries === 'function') {
                        for (const [uri, textEdits] of item.edit.entries()) {
                            for (const te of textEdits || []) {
                                edits.push({
                                    filePath: uri?.fsPath || filePath,
                                    range: {
                                        start: { line: te.range.start.line, character: te.range.start.character },
                                        end: { line: te.range.end.line, character: te.range.end.character },
                                    },
                                    newText: te.newText,
                                });
                            }
                        }
                    }
                    out.push({
                        title: String(item.title || 'Code Action'),
                        kind: typeof item.kind === 'string' ? item.kind : (item.kind?.value || CodeActionKind.QuickFix.value),
                        isPreferred: Boolean(item.isPreferred),
                        edits: edits.length > 0 ? edits : undefined,
                        command: item.command || undefined,
                    });
                }
            } catch {}
        }
        return out;
    },

    async provideDefinition({ filePath, line, character }) {
        const docState = documentsByPath.get(normalizePathKey(filePath));
        if (!docState) return [];
        const doc = buildTextDocument(docState);
        const pos = new Position(line, character);
        const cts = new CancellationTokenSource();
        const out = [];
        const pushLoc = (loc) => {
            if (!loc) return;
            const targetUri = loc.uri || loc.targetUri;
            const targetRange = loc.range || loc.targetSelectionRange || loc.targetRange;
            const fp = targetUri instanceof Uri ? targetUri.fsPath : (targetUri?.fsPath || filePath);
            if (!targetRange) return;
            out.push({
                filePath: fp,
                startLine: targetRange.start?.line ?? 0,
                startCol: targetRange.start?.character ?? 0,
                endLine: targetRange.end?.line ?? 0,
                endCol: targetRange.end?.character ?? 0,
            });
        };
        for (const p of registeredProviders.definition) {
            if (!matchesSelector(p.selector, doc)) continue;
            try {
                const res = await Promise.resolve(p.provider.provideDefinition(doc, pos, cts.token));
                if (Array.isArray(res)) res.forEach(pushLoc);
                else pushLoc(res);
            } catch {}
        }
        return out;
    },

    async provideReferences({ filePath, line, character, includeDeclaration = true }) {
        const docState = documentsByPath.get(normalizePathKey(filePath));
        if (!docState) return [];
        const doc = buildTextDocument(docState);
        const pos = new Position(line, character);
        const cts = new CancellationTokenSource();
        const out = [];
        for (const p of registeredProviders.reference) {
            if (!matchesSelector(p.selector, doc)) continue;
            try {
                const res = await Promise.resolve(p.provider.provideReferences(doc, pos, { includeDeclaration }, cts.token));
                if (!Array.isArray(res)) continue;
                for (const loc of res.slice(0, 150)) {
                    const targetUri = loc?.uri || loc?.targetUri;
                    const r = loc?.range || loc?.targetSelectionRange || loc?.targetRange;
                    if (!r) continue;
                    out.push({
                        filePath: targetUri instanceof Uri ? targetUri.fsPath : (targetUri?.fsPath || filePath),
                        startLine: r.start?.line ?? 0,
                        startCol: r.start?.character ?? 0,
                        endLine: r.end?.line ?? 0,
                        endCol: r.end?.character ?? 0,
                    });
                }
            } catch {}
        }
        return out;
    },

    async provideDocumentSymbols({ filePath }) {
        const docState = documentsByPath.get(normalizePathKey(filePath));
        if (!docState) return [];
        const doc = buildTextDocument(docState);
        const cts = new CancellationTokenSource();
        const serializeSym = (s) => {
            const r = s?.range || s?.location?.range;
            const sr = s?.selectionRange || r;
            if (!r) return null;
            return {
                name: String(s.name || ''),
                detail: String(s.detail || s.containerName || ''),
                kind: typeof s.kind === 'number' ? s.kind : SymbolKind.Variable,
                range: {
                    startLine: r.start?.line ?? 0,
                    startCol: r.start?.character ?? 0,
                    endLine: r.end?.line ?? 0,
                    endCol: r.end?.character ?? 0,
                },
                selectionRange: {
                    startLine: sr.start?.line ?? 0,
                    startCol: sr.start?.character ?? 0,
                    endLine: sr.end?.line ?? 0,
                    endCol: sr.end?.character ?? 0,
                },
                children: Array.isArray(s.children) ? s.children.map(serializeSym).filter(Boolean) : [],
            };
        };
        const out = [];
        for (const p of registeredProviders.documentSymbol) {
            if (!matchesSelector(p.selector, doc)) continue;
            try {
                const res = await Promise.resolve(p.provider.provideDocumentSymbols(doc, cts.token));
                if (!Array.isArray(res)) continue;
                for (const s of res.slice(0, 200)) {
                    const norm = serializeSym(s);
                    if (norm) out.push(norm);
                }
            } catch {}
        }
        return out;
    },

    async provideRenameEdits({ filePath, line, character, newName }) {
        const docState = documentsByPath.get(normalizePathKey(filePath));
        if (!docState) return [];
        const doc = buildTextDocument(docState);
        const pos = new Position(line, character);
        const cts = new CancellationTokenSource();
        for (const p of registeredProviders.rename) {
            if (!matchesSelector(p.selector, doc)) continue;
            try {
                const wsEdit = await Promise.resolve(p.provider.provideRenameEdits(doc, pos, String(newName || ''), cts.token));
                if (wsEdit && typeof wsEdit.entries === 'function') {
                    const out = [];
                    for (const [uri, edits] of wsEdit.entries()) {
                        for (const te of edits || []) {
                            out.push({
                                filePath: uri instanceof Uri ? uri.fsPath : (uri?.fsPath || filePath),
                                range: {
                                    start: { line: te.range.start.line, character: te.range.start.character },
                                    end: { line: te.range.end.line, character: te.range.end.character },
                                },
                                newText: te.newText,
                            });
                        }
                    }
                    if (out.length > 0) return out;
                }
            } catch {}
        }
        return [];
    },

    async provideSignatureHelp({ filePath, line, character, triggerCharacter }) {
        const docState = documentsByPath.get(normalizePathKey(filePath));
        if (!docState) return null;
        const doc = buildTextDocument(docState);
        const pos = new Position(line, character);
        const cts = new CancellationTokenSource();
        for (const p of registeredProviders.signatureHelp) {
            if (!matchesSelector(p.selector, doc)) continue;
            try {
                const res = await Promise.resolve(
                    p.provider.provideSignatureHelp(doc, pos, cts.token, { triggerKind: triggerCharacter ? 2 : 1, triggerCharacter, isRetrigger: false })
                );
                if (res && Array.isArray(res.signatures) && res.signatures.length > 0) {
                    return {
                        activeSignature: Number(res.activeSignature || 0),
                        activeParameter: Number(res.activeParameter || 0),
                        signatures: res.signatures.map((sig) => ({
                            label: String(sig.label || ''),
                            documentation: typeof sig.documentation === 'string' ? sig.documentation : (sig.documentation?.value || ''),
                            parameters: Array.isArray(sig.parameters)
                                ? sig.parameters.map((pm) => ({
                                    label: pm.label,
                                    documentation: typeof pm.documentation === 'string' ? pm.documentation : (pm.documentation?.value || ''),
                                }))
                                : [],
                        })),
                    };
                }
            } catch {}
        }
        return null;
    },

    async provideSemanticTokens({ filePath, range }) {
        const docState = documentsByPath.get(normalizePathKey(filePath));
        if (!docState) return null;
        const doc = buildTextDocument(docState);
        const cts = new CancellationTokenSource();
        for (const p of registeredProviders.semanticTokens) {
            if (!matchesSelector(p.selector, doc)) continue;
            try {
                let res = null;
                if (range && p.isRange && typeof p.provider?.provideDocumentRangeSemanticTokens === 'function') {
                    const r = new Range(range.startLine || 0, range.startCol || 0, range.endLine || 0, range.endCol || 0);
                    res = await Promise.resolve(p.provider.provideDocumentRangeSemanticTokens(doc, r, cts.token));
                } else if (!p.isRange && typeof p.provider?.provideDocumentSemanticTokens === 'function') {
                    res = await Promise.resolve(p.provider.provideDocumentSemanticTokens(doc, cts.token));
                } else if (range && typeof p.provider?.provideDocumentSemanticTokens === 'function') {
                    res = await Promise.resolve(p.provider.provideDocumentSemanticTokens(doc, cts.token));
                }
                if (res && res.data) {
                    return {
                        resultId: res.resultId,
                        legend: {
                            tokenTypes: Array.isArray(p.legend?.tokenTypes) ? p.legend.tokenTypes : [],
                            tokenModifiers: Array.isArray(p.legend?.tokenModifiers) ? p.legend.tokenModifiers : [],
                        },
                        data: Array.from(res.data),
                    };
                }
            } catch {}
        }
        return null;
    },

    async fsStat({ uri }) {
        const u = coerceUri(uri);
        if (u.scheme && u.scheme !== 'file') {
            const fsp = registeredFileSystemProviders.get(u.scheme);
            if (!fsp?.provider?.stat) throw FileSystemError.Unavailable(u);
            return await Promise.resolve(fsp.provider.stat(u));
        }
        const st = await fs.promises.stat(u.fsPath);
        return { type: st.isDirectory() ? FileType.Directory : FileType.File, ctime: st.ctimeMs, mtime: st.mtimeMs, size: st.size };
    },

    async fsReadDirectory({ uri }) {
        const u = coerceUri(uri);
        if (u.scheme && u.scheme !== 'file') {
            const fsp = registeredFileSystemProviders.get(u.scheme);
            if (!fsp?.provider?.readDirectory) throw FileSystemError.Unavailable(u);
            return await Promise.resolve(fsp.provider.readDirectory(u));
        }
        const ents = await fs.promises.readdir(u.fsPath, { withFileTypes: true });
        return ents.map((e) => [e.name, e.isDirectory() ? FileType.Directory : FileType.File]);
    },

    async fsReadFile({ uri }) {
        const u = coerceUri(uri);
        if (u.scheme && u.scheme !== 'file') {
            const fsp = registeredFileSystemProviders.get(u.scheme);
            if (!fsp?.provider?.readFile) throw FileSystemError.Unavailable(u);
            const bytes = await Promise.resolve(fsp.provider.readFile(u));
            return Buffer.from(bytes).toString('base64');
        }
        return (await fs.promises.readFile(u.fsPath)).toString('base64');
    },

    async fsWriteFile({ uri, contentBase64, create = true, overwrite = true }) {
        const u = coerceUri(uri);
        const buf = Buffer.from(String(contentBase64 || ''), 'base64');
        if (u.scheme && u.scheme !== 'file') {
            const fsp = registeredFileSystemProviders.get(u.scheme);
            if (!fsp?.provider?.writeFile) throw FileSystemError.Unavailable(u);
            await Promise.resolve(fsp.provider.writeFile(u, new Uint8Array(buf), { create, overwrite }));
            return { ok: true };
        }
        await fs.promises.writeFile(u.fsPath, buf);
        return { ok: true };
    },

    async getTreeViewItems({ viewId }) {
        const entry = treeProviders.get(String(viewId || ''));
        if (!entry || !entry.provider) return [];
        try {
            const children = await Promise.resolve(entry.provider.getChildren?.(undefined));
            if (!Array.isArray(children)) return [];
            const out = [];
            for (const el of children.slice(0, 100)) {
                const item = entry.provider.getTreeItem ? await Promise.resolve(entry.provider.getTreeItem(el)) : el;
                if (!item) continue;
                out.push({
                    id: String(item.id || (typeof item.label === 'string' ? item.label : item.label?.label) || out.length),
                    label: typeof item.label === 'string' ? item.label : String(item.label?.label || ''),
                    description: typeof item.description === 'string' ? item.description : '',
                    tooltip: typeof item.tooltip === 'string' ? item.tooltip : (item.tooltip?.value || ''),
                    collapsibleState: item.collapsibleState ?? TreeItemCollapsibleState.None,
                    command: typeof item.command === 'string' ? item.command : (item.command?.command || ''),
                });
            }
            return out;
        } catch {
            return [];
        }
    },

    async formatDocument({ filePath, tabSize = 2, insertSpaces = true, range }) {
        const docState = documentsByPath.get(normalizePathKey(filePath));
        if (!docState) return [];
        const doc = buildTextDocument(docState);
        const cts = new CancellationTokenSource();
        const serializeEdits = (edits) => edits.map((e) => ({
            range: {
                start: { line: e.range.start.line, character: e.range.start.character },
                end: { line: e.range.end.line, character: e.range.end.character },
            },
            newText: e.newText,
        }));
        if (!range) {
            for (const p of registeredProviders.formatting) {
                if (!matchesSelector(p.selector, doc)) continue;
                try {
                    const edits = await Promise.resolve(p.provider.provideDocumentFormattingEdits(doc, { tabSize, insertSpaces }, cts.token));
                    if (Array.isArray(edits) && edits.length > 0) {
                        return serializeEdits(edits);
                    }
                } catch {}
            }
        }
        const lastIdx = Math.max(0, doc.lineCount - 1);
        const targetRange = range
            ? new Range(range.startLine ?? 0, range.startCol ?? 0, range.endLine ?? lastIdx, range.endCol ?? doc.lineAt(lastIdx).text.length)
            : new Range(0, 0, lastIdx, doc.lineAt(lastIdx).text.length);
        for (const p of registeredProviders.rangeFormatting) {
            if (!matchesSelector(p.selector, doc)) continue;
            try {
                const edits = await Promise.resolve(p.provider.provideDocumentRangeFormattingEdits(doc, targetRange, { tabSize, insertSpaces }, cts.token));
                if (Array.isArray(edits) && edits.length > 0) {
                    return serializeEdits(edits);
                }
            } catch {}
        }
        return [];
    },

    async deliverWebviewMessage({ panelId, message }) {
        const panel = webviewPanels.get(panelId);
        if (panel) panel._deliverWebviewMessage(message);
        return { ok: Boolean(panel) };
    },

    async disposeWebview({ panelId }) {
        const panel = webviewPanels.get(panelId);
        if (panel) panel.dispose();
        return { ok: true };
    },

    async fetchExtensionTasks({ typeFilter } = {}) {
        const cts = new CancellationTokenSource();
        const out = [];
        for (const p of taskProviders) {
            if (typeFilter && p.type !== typeFilter) continue;
            try {
                const res = await Promise.resolve(p.provider?.provideTasks?.(cts.token));
                if (!Array.isArray(res)) continue;
                for (const t of res.slice(0, 50)) {
                    const exec = t?.execution;
                    const commandLine = exec?.commandLine
                        || (exec?.command ? `${exec.command} ${(exec.args || []).join(' ')}`.trim() : (exec?.process || ''));
                    out.push({
                        extensionId: p.extensionId,
                        type: t?.definition?.type || p.type,
                        name: String(t?.name || 'Task'),
                        source: String(t?.source || p.extensionId),
                        commandLine: String(commandLine || ''),
                    });
                }
            } catch {}
        }
        return out;
    },

    async getScmControls() {
        return scmSourceControls.map((sc) => ({
            id: sc.id,
            label: sc.label,
            rootPath: sc.rootPath,
            extensionId: sc.extensionId,
            groups: Array.from(sc.groups.values()),
        }));
    },

    async getExtensionTests() {
        return Array.from(testControllers.values()).map((c) => ({
            id: c.id,
            label: c.label,
            extensionId: c.extensionId,
            items: Array.from(c.itemsMap.values()).map((it) => ({
                id: it.id,
                label: it.label,
                fsPath: it.uri?.fsPath || '',
            })),
            profiles: c.profiles.map((p) => p.label),
            lastRunResults: c.lastRunResults.slice(-50),
        }));
    },

    async getState() {
        return {
            activatedExtensions: Array.from(activatedExtensions.values()).map((e) => ({
                id: e.meta.id,
                status: e.status,
            })),
            registeredCommands: Array.from(registeredCommands.entries()).map(([command, v]) => ({
                command,
                extensionId: v.extensionId,
            })),
        };
    },
};

function getCommandsForExtension(extensionId) {
    const out = [];
    for (const [cmd, entry] of registeredCommands.entries()) {
        if (entry.extensionId === extensionId) out.push(cmd);
    }
    return out;
}

async function handleRpcMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.kind === 'rpc_response') {
        const pending = pendingHostCalls.get(msg.id);
        if (!pending) return;
        clearTimeout(pending.timer);
        pendingHostCalls.delete(msg.id);
        if (msg.error) pending.reject(new Error(msg.error));
        else pending.resolve(msg.result);
        return;
    }
    if (msg.kind === 'rpc_request') {
        const fn = handlers[msg.method];
        if (!fn) {
            sendRpc({ kind: 'rpc_response', id: msg.id, error: `Unknown extHost method: ${msg.method}` });
            return;
        }
        try {
            const result = await fn(msg.params || {});
            sendRpc({ kind: 'rpc_response', id: msg.id, result });
        } catch (err) {
            sendRpc({ kind: 'rpc_response', id: msg.id, error: err?.message || String(err) });
        }
    }
}

process.on('message', (msg) => {
    void handleRpcMessage(msg);
});

if (isStdioTransport) {
    let stdinBuf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
        stdinBuf += chunk;
        let idx;
        while ((idx = stdinBuf.indexOf('\n')) >= 0) {
            const line = stdinBuf.slice(0, idx).trim();
            stdinBuf = stdinBuf.slice(idx + 1);
            if (!line) continue;
            try {
                const msg = JSON.parse(line);
                void handleRpcMessage(msg);
            } catch {
                // Ignore non-JSON noise on stdin
            }
        }
    });
    process.stdin.on('end', () => {
        for (const w of Array.from(activeFileWatchers)) {
            try { w.dispose(); } catch {}
        }
        process.exit(0);
    });
}

process.on('disconnect', () => {
    for (const w of Array.from(activeFileWatchers)) {
        try { w.dispose(); } catch {}
    }
    process.exit(0);
});

sendRpc({ kind: 'rpc_event', event: 'ext:workerReady', payload: { pid: process.pid } });
