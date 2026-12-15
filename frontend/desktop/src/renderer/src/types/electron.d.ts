export interface WindowApiWin {
    minimize: () => Promise<void>
    maximize: () => Promise<void>
    toggleMaximize: () => Promise<void>
    toggleFullScreen: () => Promise<void>
    close: () => Promise<void>
    getState: () => Promise<{ isMaximized: boolean; isFullScreen: boolean }>
    onState: (cb: (state: { isMaximized: boolean; isFullScreen: boolean }) => void) => () => void
    openDetachedEditor?: (params: {
        filePath: string
        title?: string
        content?: string
        language?: string
        themeMode?: 'light' | 'dark'
        isReadOnly?: boolean
        rootPath?: string | null
        tabs?: Array<{
            filePath: string
            title?: string
            content?: string
            language?: string
            isReadOnly?: boolean
        }>
    }) => Promise<{ ok: boolean; windowId?: string; error?: string }>
    getDetachedPayload?: (windowId: string) => Promise<any>
    notifyDetachedSaved?: (filePath: string, content: string) => Promise<{ ok: boolean }>
    onDetachedSaved?: (cb: (payload: { filePath: string; content: string }) => void) => () => void
}

export interface GitStatusFile {
    path: string
    status: 'M' | 'A' | 'D' | 'R' | 'C' | 'U' | '?'
    staged: boolean
    oldPath?: string
}

export interface GitStatusResult {
    isRepo: boolean
    branch: string
    upstream?: string
    ahead: number
    behind: number
    staged: GitStatusFile[]
    unstaged: GitStatusFile[]
    untracked: { path: string }[]
    conflicts?: GitStatusFile[]
}

export interface GitDiffResult {
    diff: string
    original: string
    modified: string
}

export interface GitBranchesResult {
    current: string
    local: string[]
    remote: string[]
}

export interface AvailableShell {
    id: string
    name: string
    path: string
}

export interface DetectedTask {
    id: string
    name: string
    command: string
    source: 'npm' | 'vscode' | 'python' | 'custom'
    description?: string
}

export interface ExtensionItem {
    id: string
    name: string
    displayName: string
    publisher: string
    version: string
    description: string
    icon?: string
    installed: boolean
    enabled: boolean
    downloads: number
    rating: number
    category: string
    contributes?: {
        commands?: Array<{ command: string; title: string; category?: string }>
        themes?: Array<{ label: string; uiTheme: string; path: string }>
        snippets?: Array<{ language: string; path: string }>
        languages?: Array<{ id: string; extensions: string[]; aliases?: string[] }>
    }
}

export interface WorkspaceDiagnosticState {
    activeRoot: string | null
    workspaceId: string | null
    indexStatus: {
        state: 'uninitialized' | 'indexing' | 'ready' | 'error'
        fileCount: number
        lastIndexedAt?: number
    }
    watcherStatus: {
        active: boolean
        watchedPath: string | null
    }
    sandboxRoots: string[]
    agentBoundRoot: string | null
    gitRoot: string | null
    terminalCwds: string[]
    lastIpcErrors: Array<{
        timestamp: number
        channel: string
        error: string
        workspaceId?: string
    }>
    buildStamp?: {
        commit: string
        builtAt: string
    }
}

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

export interface OpencodeAPI {
    setConfig: (settings: Partial<OpencodeProviderSettings> & { __explicitReplace?: boolean }) => Promise<{ ok: boolean }>
    getStatus: () => Promise<{ binaryFound: boolean; binaryPath: string | null; running: boolean; serverUrl: string | null }>
    models: (settings?: Partial<OpencodeProviderSettings>) => Promise<{
        ok: boolean
        binaryFound: boolean
        models: Array<{ id: string; name: string; tag: 'local' | 'cloud'; provider: string }>
    }>
    run: (payload: {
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
    }) => Promise<{ ok: boolean; aborted?: boolean; fallbackToClassic?: boolean; error?: string; finalEvent?: Record<string, any> }>
    abort: (runId: string) => Promise<{ ok: boolean }>
    permissionDecision: (approvalId: string, decision: 'approved' | 'denied' | 'auto_approve') => Promise<{ ok: boolean }>
    prewarm: (payload?: { workspaceRoot?: string | null; modelName?: string; provider?: string; chatSessionId?: string }) => Promise<{ ok: boolean; prewarmed: boolean; reason: string }>
    cacheMetrics: (filter?: { sessionId?: string; taskId?: string; limit?: number }) => Promise<{
        ok: boolean
        summary: any
        session: any
        task: any
        recent: any[]
        policy?: any
        markdown?: string
    }>
    onEvent: (cb: (ev: any) => void) => () => void
}

export interface LspServerInfo {
    id: string;
    name: string;
    rootPath: string;
    languages: string[];
    status: 'starting' | 'running' | 'stopped' | 'error';
    error?: string;
}

export interface LspAPI {
    status: () => Promise<LspServerInfo[]>;
    didOpen: (params: { rootPath: string; filePath: string; languageId: string; version: number; text: string }) => Promise<{ ok: boolean }>;
    didChange: (params: { rootPath: string; filePath: string; version: number; text: string }) => Promise<{ ok: boolean }>;
    didClose: (params: { rootPath: string; filePath: string }) => Promise<{ ok: boolean }>;
    completion: (params: { rootPath: string; filePath: string; line: number; character: number }) => Promise<any[]>;
    hover: (params: { rootPath: string; filePath: string; line: number; character: number }) => Promise<any>;
    definition: (params: { rootPath: string; filePath: string; line: number; character: number }) => Promise<any>;
    references: (params: { rootPath: string; filePath: string; line: number; character: number }) => Promise<any[]>;
    signatureHelp: (params: { rootPath: string; filePath: string; line: number; character: number }) => Promise<any>;
    documentSymbol: (params: { rootPath: string; filePath: string }) => Promise<any[]>;
    codeAction: (params: { rootPath: string; filePath: string; range: any; diagnostics: any[] }) => Promise<any[]>;
    getDiagnostics: (params: { rootPath: string; filePath: string }) => Promise<any[]>;
    getAllDiagnostics: (params: { rootPath: string }) => Promise<any[]>;
    stopForRoot: (rootPath: string) => Promise<{ ok: boolean }>;
    onDiagnostics: (cb: (data: { uri: string; diagnostics: any[]; source: string }) => void) => (() => void);
}

export interface DebugLaunchConfig {
    id: string;
    name: string;
    type: 'python' | 'node' | 'auto';
    request: 'launch' | 'attach';
    program: string;
    module?: string;
    args?: string[];
    cwd?: string;
    env?: Record<string, string>;
    port?: number;
    stopOnEntry?: boolean;
    justMyCode?: boolean;
    source?: 'launch.json' | 'auto';
}

export interface DebugStackFrame {
    id: number;
    name: string;
    filePath: string;
    line: number;
    column: number;
}

export interface DebugScope {
    name: string;
    variablesReference: number;
    expensive?: boolean;
}

export interface DebugVariable {
    name: string;
    value: string;
    type?: string;
    variablesReference: number;
}

export interface DebugEvalResult {
    result: string;
    type?: string;
    variablesReference: number;
}

export interface DebugAPI {
    detectConfigs: (params: { roots: string[]; activeFile?: string | null }) => Promise<DebugLaunchConfig[]>;
    getState: () => Promise<{ sessionId: string | null; status: 'idle' | 'starting' | 'running' | 'paused' | 'stopped'; config: DebugLaunchConfig | null }>;
    start: (params: { config: DebugLaunchConfig; breakpoints: Array<{ filePath: string; lines: number[]; conditions?: Record<number, string> }> }) => Promise<{ ok: boolean; sessionId: string; error?: string }>;
    stop: () => Promise<{ ok: boolean }>;
    restart: (breakpoints?: Array<{ filePath: string; lines: number[]; conditions?: Record<number, string> }>) => Promise<{ ok: boolean; error?: string }>;
    setBreakpoints: (params: { filePath: string; lines: number[]; conditions?: Record<number, string> }) => Promise<any>;
    continue: () => Promise<{ ok: boolean }>;
    pause: () => Promise<{ ok: boolean }>;
    next: () => Promise<{ ok: boolean }>;
    stepIn: () => Promise<{ ok: boolean }>;
    stepOut: () => Promise<{ ok: boolean }>;
    stackTrace: (threadId?: number) => Promise<DebugStackFrame[]>;
    scopes: (frameId: number) => Promise<DebugScope[]>;
    variables: (variablesReference: number) => Promise<DebugVariable[]>;
    evaluate: (params: { expression: string; frameId?: number; context?: 'watch' | 'repl' | 'hover' }) => Promise<DebugEvalResult>;
    onEvent: (cb: (ev: any) => void) => (() => void);
}

export type TestFrameworkId = 'pytest' | 'vitest' | 'jest' | 'mocha' | 'cargo' | 'go' | 'node';
export type TestStatus = 'idle' | 'running' | 'passed' | 'failed' | 'skipped' | 'error';

export interface DiscoveredTestCase {
    id: string;
    name: string;
    fullName: string;
    filePath: string;
    rootPath: string;
    line: number;
    framework: TestFrameworkId;
    suiteName?: string;
}

export interface DiscoveredTestSuite {
    id: string;
    name: string;
    filePath: string;
    rootPath: string;
    framework: TestFrameworkId;
    tests: DiscoveredTestCase[];
}

export interface TestRunResult {
    testId: string;
    filePath: string;
    line?: number;
    name: string;
    fullName?: string;
    status: TestStatus;
    durationMs?: number;
    message?: string;
    output?: string;
}

export interface TestingAPI {
    discover: (roots: string[] | string) => Promise<{ suites: DiscoveredTestSuite[]; frameworks: TestFrameworkId[] }>;
    run: (req: { rootPath: string; framework?: TestFrameworkId; filePath?: string; testName?: string; fullName?: string; testIds?: string[] }) => Promise<{ ok: boolean; runId: string; error?: string }>;
    stop: (runId?: string) => Promise<{ ok: boolean }>;
    onEvent: (cb: (ev: any) => void) => (() => void);
}

export interface ContextRuleItem {
    id: string;
    name: string;
    description?: string;
    scope: 'workspace' | 'global';
    mode: 'always' | 'glob' | 'manual';
    globs: string[];
    filePath: string;
    content: string;
    rawContent: string;
    enabled: boolean;
}

export interface ContextSkillItem {
    id: string;
    name: string;
    description: string;
    scope: 'workspace' | 'global';
    filePath: string;
    dirPath: string;
    instructions: string;
    rawContent: string;
    scripts: string[];
    enabled: boolean;
}

export interface ContextKnowledgeEntry {
    id: string;
    topic: string;
    category: string;
    content: string;
    source: 'user' | 'agent';
    enabled: boolean;
    createdAt: number;
    updatedAt: number;
}

export interface ContextAPI {
    listRules: (workspaceRoot?: string | null) => Promise<ContextRuleItem[]>;
    saveRule: (params: { filePath?: string; scope: 'workspace' | 'global'; workspaceRoot?: string | null; name: string; description?: string; mode?: 'always' | 'glob' | 'manual'; globs?: string[]; content: string }) => Promise<ContextRuleItem>;
    toggleRule: (params: { id: string; enabled: boolean }) => Promise<{ ok: boolean }>;
    deleteRule: (filePath: string) => Promise<{ ok: boolean }>;
    listSkills: (workspaceRoot?: string | null) => Promise<ContextSkillItem[]>;
    saveSkill: (params: { scope: 'workspace' | 'global'; workspaceRoot?: string | null; name: string; description: string; instructions: string; dirPath?: string }) => Promise<ContextSkillItem>;
    toggleSkill: (params: { id: string; enabled: boolean }) => Promise<{ ok: boolean }>;
    deleteSkill: (dirPath: string) => Promise<{ ok: boolean }>;
    getKnowledge: (workspaceRoot?: string | null) => Promise<{ autoLearnEnabled: boolean; entries: ContextKnowledgeEntry[] }>;
    setAutoLearn: (enabled: boolean) => Promise<{ autoLearnEnabled: boolean }>;
    upsertKnowledge: (params: { workspaceRoot?: string | null; id?: string; topic: string; category?: string; content: string; source?: 'user' | 'agent'; enabled?: boolean }) => Promise<{ autoLearnEnabled: boolean; entries: ContextKnowledgeEntry[] }>;
    deleteKnowledge: (params: { workspaceRoot?: string | null; id: string }) => Promise<{ autoLearnEnabled: boolean; entries: ContextKnowledgeEntry[] }>;
    clearKnowledge: (workspaceRoot?: string | null) => Promise<{ autoLearnEnabled: boolean; entries: ContextKnowledgeEntry[] }>;
    buildPrompt: (params: { workspaceRoot?: string | null; activeFilePath?: string | null }) => Promise<{ promptBlock: string; activeRuleNames: string[]; skillNames: string[]; knowledgeCount: number }>;
}

export interface McpServerEntry {
    id: string;
    name: string;
    scope: 'global' | 'workspace';
    workspaceRoot?: string | null;
    transport: 'stdio' | 'http';
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    url?: string;
    headers?: Record<string, string>;
    enabled: boolean;
    createdAt: number;
    updatedAt: number;
    runtime: {
        serverId: string;
        status: 'disconnected' | 'connecting' | 'connected' | 'error';
        serverInfo?: { name?: string; version?: string };
        protocolVersion?: string;
        tools: Array<{ name: string; description?: string; inputSchema?: Record<string, any> }>;
        resources: Array<{ uri: string; name?: string; description?: string; mimeType?: string }>;
        latencyMs?: number;
        error?: string;
    };
}

export interface McpAPI {
    listServers: (workspaceRoot?: string | null) => Promise<McpServerEntry[]>;
    saveServer: (params: any) => Promise<McpServerEntry>;
    toggleServer: (params: { id: string; enabled: boolean }) => Promise<McpServerEntry | null>;
    deleteServer: (id: string) => Promise<{ ok: boolean }>;
    connectServer: (params: { id: string; workspaceRoot?: string | null }) => Promise<McpServerEntry['runtime']>;
    disconnectServer: (id: string) => Promise<{ ok: boolean }>;
    callTool: (params: { serverId: string; toolName: string; args?: Record<string, any>; workspaceRoot?: string | null }) => Promise<any>;
}

export interface AcpAgentEntry {
    id: string;
    name: string;
    description?: string;
    command: string;
    args: string[];
    env?: Record<string, string>;
    enabled: boolean;
    createdAt: number;
    updatedAt: number;
}

export interface AcpAPI {
    listAgents: () => Promise<AcpAgentEntry[]>;
    listPresets: () => Promise<Array<{ name: string; description: string; command: string; args: string[] }>>;
    saveAgent: (params: any) => Promise<AcpAgentEntry>;
    toggleAgent: (params: { id: string; enabled: boolean }) => Promise<AcpAgentEntry | null>;
    deleteAgent: (id: string) => Promise<{ ok: boolean }>;
    testAgent: (params: { id: string; workspaceRoot?: string | null }) => Promise<{ ok: boolean; latencyMs: number; protocolVersion?: number | string; agentInfo?: any; agentCapabilities?: any; error?: string }>;
    run: (payload: any) => Promise<{ ok: boolean; aborted?: boolean; error?: string }>;
    cancel: (runId: string) => Promise<{ ok: boolean }>;
    permissionDecision: (params: { approvalId: string; decision: 'approved' | 'denied' | 'auto_approve' }) => Promise<{ ok: boolean }>;
    onEvent: (cb: (ev: any) => void) => (() => void);
}

export type {
    ArtifactKind,
    ArtifactReviewStatus,
    ArtifactComment,
    ArtifactDiffFile,
    ArtifactRecord,
} from '../components/CodeEditor/artifactHelpers';

import type {
    ArtifactKind,
    ArtifactReviewStatus,
    ArtifactRecord,
} from '../components/CodeEditor/artifactHelpers';

export interface ArtifactsAPI {
    list: (params?: { workspaceRoot?: string | null; sessionId?: string; kind?: ArtifactKind }) => Promise<ArtifactRecord[]>;
    get: (params: { id: string; workspaceRoot?: string | null }) => Promise<ArtifactRecord | null>;
    create: (input: any) => Promise<ArtifactRecord>;
    update: (params: { id: string; patch: Record<string, any>; workspaceRoot?: string | null }) => Promise<ArtifactRecord | null>;
    setStatus: (params: { id: string; status: ArtifactReviewStatus; workspaceRoot?: string | null }) => Promise<ArtifactRecord | null>;
    delete: (params: { id: string; workspaceRoot?: string | null }) => Promise<{ ok: boolean }>;
    addComment: (params: {
        artifactId: string;
        workspaceRoot?: string | null;
        targetLabel: string;
        filePath?: string;
        lineStart?: number;
        lineEnd?: number;
        quote?: string;
        text: string;
        author?: 'user' | 'agent';
    }) => Promise<ArtifactRecord | null>;
    resolveComment: (params: {
        artifactId: string;
        commentId: string;
        status?: 'open' | 'resolved';
        workspaceRoot?: string | null;
    }) => Promise<ArtifactRecord | null>;
    resolveAllOpenComments: (params: { artifactId: string; workspaceRoot?: string | null }) => Promise<ArtifactRecord | null>;
    deleteComment: (params: { artifactId: string; commentId: string; workspaceRoot?: string | null }) => Promise<ArtifactRecord | null>;
}

export interface SecurityPolicyConfig {
    preset: 'review' | 'auto' | 'turbo';
    sandboxNetworkOff: boolean;
    workspaceOnlyFs: boolean;
    requireWorkspaceTrust: boolean;
    promptInjectionGuard: boolean;
    terminalAllowList: string[];
    terminalDenyList: string[];
    browserAllowList: string[];
    trustedWorkspaces: string[];
    enterpriseSso?: {
        enabled: boolean;
        providerName: string;
        issuerUrl: string;
        clientId: string;
        allowedDomains: string[];
        requireSsoLogin: boolean;
        sessionTimeoutMinutes: number;
    };
    dataRetention?: {
        auditLogDays: number;
        artifactDays: number;
        sessionHistoryDays: number;
        autoPruneOnStartup: boolean;
    };
}

export interface ManagedPolicyStatus {
    active: boolean;
    sourcePath?: string;
    organizationName?: string;
    lockedKeys: string[];
    loadedAt?: string;
}

export interface AuditLogEntry {
    id: string;
    timestamp: string;
    actor: string;
    sessionId?: string;
    workspaceRoot?: string;
    action: string;
    target: string;
    decision: string;
    detail?: string;
    prevHash: string;
    entryHash: string;
}

export interface SecurityAPI {
    getPolicy: () => Promise<SecurityPolicyConfig>;
    getManagedPolicy?: () => Promise<ManagedPolicyStatus>;
    savePolicy: (patch: Partial<SecurityPolicyConfig>) => Promise<SecurityPolicyConfig>;
    evaluateSso?: (claim: { email?: string; issuer?: string; audience?: string; issuedAtMs?: number }) => Promise<{ allowed: boolean; reason: string }>;
    isWorkspaceTrusted: (workspaceRoot?: string | null) => Promise<boolean>;
    setWorkspaceTrusted: (params: { workspaceRoot: string; trusted: boolean }) => Promise<SecurityPolicyConfig>;
    evaluateCommand: (params: { command: string; workspaceRoot?: string | null }) => Promise<{ decision: 'allow' | 'ask' | 'deny'; reason: string }>;
    scanInjection: (params: { text: string; source?: string; sessionId?: string }) => Promise<{ detected: boolean; severity: 'none' | 'medium' | 'high'; matches: string[]; sanitizedText: string }>;
    evaluateBrowserUrl?: (url: string) => Promise<{ allowed: boolean; normalizedUrl?: string; hostname?: string; isLocalhost?: boolean; reason: string }>;
    allowBrowserHost?: (hostOrUrl: string) => Promise<SecurityPolicyConfig>;
    listAudit: (limit?: number) => Promise<AuditLogEntry[]>;
    verifyAudit: () => Promise<{ valid: boolean; count: number; brokenIndex?: number }>;
    exportAudit?: (params?: { format?: 'json' | 'ndjson' | 'csv'; saveViaDialog?: boolean; targetPath?: string; limit?: number }) => Promise<{ canceled?: boolean; format?: string; count?: number; chainValid?: boolean; exportedAt?: string; content?: string; filePath?: string }>;
    applyRetention?: (params?: { dryRun?: boolean }) => Promise<{ removedAuditEntries: number; removedArtifactFiles: number; removedSessionFiles: number; retainedAuditEntries: number; chainReAnchored: boolean }>;
    appendAudit: (input: { actor: string; sessionId?: string; workspaceRoot?: string; action: string; target: string; decision: string; detail?: string }) => Promise<AuditLogEntry>;
    vaultStatus: () => Promise<{ keyringAvailable: boolean; secrets: Array<{ key: string; masked: string; encrypted: boolean; updatedAt: number }> }>;
    setSecret: (params: { key: string; value: string }) => Promise<{ key: string; masked: string; encrypted: boolean; updatedAt: number }>;
    getAllSecrets: () => Promise<Record<string, string>>;
    deleteSecret: (key: string) => Promise<{ ok: boolean }>;
}

export interface BrowserStateSnapshot {
    isOpen: boolean;
    backendMode: 'embedded' | 'cdp';
    controlMode: 'idle' | 'agent' | 'manual' | 'stopped' | 'needs_approval';
    agentControlling: boolean;
    currentAction?: string;
    currentUrl: string;
    pageTitle: string;
    canGoBack: boolean;
    canGoForward: boolean;
    isLoading: boolean;
    recording: boolean;
    recordingFramesCount: number;
    pendingUrlApproval?: {
        approvalId: string;
        url: string;
        hostname: string;
        reason: string;
        requestedAt: number;
    };
    consoleLogs: Array<{ level: string; message: string; timestamp: number }>;
    lastArtifactId?: string;
    cdpAvailable: boolean;
    lastError?: string;
    guestAttached: boolean;
}

export interface BrowserAPI {
    getState: () => Promise<BrowserStateSnapshot>;
    setOpen: (isOpen: boolean) => Promise<BrowserStateSnapshot>;
    setBackendMode: (mode: 'embedded' | 'cdp') => Promise<BrowserStateSnapshot>;
    registerGuest: (guestId: number) => Promise<BrowserStateSnapshot>;
    detachGuest: () => Promise<BrowserStateSnapshot>;
    navigate: (url: string) => Promise<BrowserStateSnapshot>;
    navControl: (action: 'back' | 'forward' | 'reload' | 'stop') => Promise<BrowserStateSnapshot>;
    takeover: () => Promise<BrowserStateSnapshot>;
    resumeAgent: () => Promise<BrowserStateSnapshot>;
    stopAgent: () => Promise<BrowserStateSnapshot>;
    clearStopLock: () => Promise<BrowserStateSnapshot>;
    resolveUrlApproval: (params: { approvalId: string; decision: 'allow_once' | 'allow_host' | 'deny' }) => Promise<BrowserStateSnapshot>;
    captureScreenshot: (params?: { title?: string; sessionId?: string; workspaceRoot?: string | null }) => Promise<{ artifact: ArtifactRecord; filePath: string }>;
    recordingStart: (params?: { sessionId?: string; workspaceRoot?: string | null }) => Promise<{ started: boolean }>;
    recordingStop: (title?: string) => Promise<{ artifact?: ArtifactRecord; frameCount: number }>;
    executeTool: (params: { toolName: string; args?: Record<string, any> }) => Promise<Record<string, any>>;
    getMcpInfo: () => Promise<{ running: boolean; url: string | null }>;
    onEvent: (cb: (ev: { type: string; state?: BrowserStateSnapshot; artifact?: ArtifactRecord }) => void) => (() => void);
}

export interface LifecycleHookRule {
    id: string;
    name: string;
    event: 'PreToolUse' | 'PostToolUse' | 'OnStop' | 'OnError';
    matcher?: string;
    command: string;
    scope: 'global' | 'workspace';
    workspaceRoot?: string | null;
    pluginId?: string;
    enabled: boolean;
    blockOnNonZero?: boolean;
    timeoutMs?: number;
    createdAt: number;
    updatedAt: number;
}

export interface HookExecutionRecord {
    id: string;
    hookId: string;
    hookName: string;
    event: 'PreToolUse' | 'PostToolUse' | 'OnStop' | 'OnError';
    tool?: string;
    decision: 'allow' | 'block' | 'modify' | 'ok' | 'error';
    reason?: string;
    stdout?: string;
    stderr?: string;
    durationMs: number;
    timestamp: number;
}

export interface HooksAPI {
    list: (workspaceRoot?: string | null) => Promise<LifecycleHookRule[]>;
    save: (params: Partial<LifecycleHookRule> & { name: string; event: LifecycleHookRule['event']; command: string }) => Promise<LifecycleHookRule>;
    toggle: (params: { id: string; enabled: boolean; workspaceRoot?: string | null }) => Promise<LifecycleHookRule | null>;
    delete: (params: { id: string; workspaceRoot?: string | null }) => Promise<{ ok: boolean }>;
    exportJson: (params: { scope: 'global' | 'workspace'; workspaceRoot?: string | null }) => Promise<string>;
    importJson: (params: { rawJson: string; scope: 'global' | 'workspace'; workspaceRoot?: string | null }) => Promise<LifecycleHookRule[]>;
    history: (limit?: number) => Promise<HookExecutionRecord[]>;
    testPreTool: (params: { tool: string; args?: Record<string, any>; workspaceRoot?: string | null }) => Promise<{ blocked: boolean; reason?: string; args: Record<string, any>; executions: HookExecutionRecord[] }>;
}

export interface McpRegistryEntry {
    id: string;
    name: string;
    description: string;
    category: string;
    transport: 'stdio' | 'http';
    command?: string;
    args?: string[];
    url?: string;
    envKeys?: string[];
    author: string;
    verified?: boolean;
}

export interface ShilpiPluginManifest {
    id: string;
    name: string;
    version: string;
    description: string;
    author: string;
    category: string;
    verified?: boolean;
    sha256?: string;
    ed25519Signature?: string;
    publicKeyPem?: string;
    skills?: any[];
    rules?: any[];
    hooks?: any[];
    mcpServers?: any[];
    installed?: {
        id: string;
        version: string;
        enabled: boolean;
        scope: 'global' | 'workspace';
        sha256: string;
        signatureVerified: boolean;
        installedAt: number;
    };
}

export interface PluginsAPI {
    catalog: () => Promise<{ plugins: ShilpiPluginManifest[]; mcpRegistry: McpRegistryEntry[]; installed: any[] }>;
    verify: (manifest: ShilpiPluginManifest) => Promise<{ valid: boolean; sha256: string; signatureVerified: boolean; reason: string }>;
    install: (params: { manifest: ShilpiPluginManifest; scope?: 'global' | 'workspace'; workspaceRoot?: string | null; allowUnverified?: boolean }) => Promise<{ ok: boolean; record?: any; error?: string }>;
    toggle: (params: { id: string; enabled: boolean; workspaceRoot?: string | null }) => Promise<any>;
    uninstall: (params: { id: string; workspaceRoot?: string | null }) => Promise<{ ok: boolean }>;
    installMcpFromRegistry: (params: { entryId: string; scope?: 'global' | 'workspace'; workspaceRoot?: string | null; envOverrides?: Record<string, string> }) => Promise<any>;
}

export interface ScheduledTaskRunRecord {
    id: string;
    startedAt: number;
    endedAt: number;
    durationMs: number;
    status: 'success' | 'failed';
    summary: string;
    error?: string;
    artifactId?: string;
}

export interface ScheduledTaskConfig {
    id: string;
    name: string;
    enabled: boolean;
    scheduleKind: 'cron' | 'interval';
    cronExpr: string;
    intervalMinutes: number;
    target: 'terminal' | 'agent';
    command?: string;
    prompt?: string;
    engine?: 'auto' | 'opencode' | 'classic' | 'acp';
    model?: string;
    workspaceRoot?: string | null;
    saveResultAsArtifact: boolean;
    notifyOnFailure: boolean;
    lastRunAt?: number;
    nextRunAt?: number;
    lastStatus?: 'idle' | 'running' | 'success' | 'failed';
    history: ScheduledTaskRunRecord[];
    createdAt: number;
    updatedAt: number;
}

export interface SchedulerAPI {
    list: () => Promise<ScheduledTaskConfig[]>;
    save: (params: any) => Promise<ScheduledTaskConfig>;
    toggle: (params: { id: string; enabled: boolean }) => Promise<ScheduledTaskConfig | null>;
    delete: (id: string) => Promise<{ ok: boolean }>;
    runNow: (id: string) => Promise<ScheduledTaskRunRecord>;
    onEvent: (cb: (ev: any) => void) => (() => void);
}

export interface PairedDeviceRecord {
    id: string;
    name: string;
    tokenHash: string;
    tokenHint: string;
    createdAt: number;
    lastSeenAt: number;
    revoked: boolean;
}

export interface RemoteConnectionInfo {
    running: boolean;
    host: string;
    port: number;
    url: string | null;
    activeDeviceCount: number;
    devices: PairedDeviceRecord[];
}

export interface RemoteAPI {
    getStatus: () => Promise<RemoteConnectionInfo>;
    start: (opts?: { host?: '127.0.0.1' | '0.0.0.0'; port?: number }) => Promise<RemoteConnectionInfo>;
    stop: () => Promise<RemoteConnectionInfo>;
    createPairingCode: (opts?: { ttlMs?: number; host?: '127.0.0.1' | '0.0.0.0'; port?: number }) => Promise<{
        code: string;
        expiresAt: number;
        used: boolean;
        connection: { running: boolean; host: string; port: number; url: string | null };
    }>;
    listDevices: () => Promise<PairedDeviceRecord[]>;
    revokeDevice: (deviceId: string) => Promise<{ ok: boolean }>;
    revokeAll: () => Promise<{ count: number }>;
    pushEvent: (params: { runId?: string; event: Record<string, any> }) => Promise<{ ok: boolean }>;
    completeRun: (params: { runId: string; ok: boolean; summary?: string; error?: string; aborted?: boolean }) => Promise<{ ok: boolean }>;
    registerApproval: (approval: {
        approvalId: string;
        runId?: string;
        command: string;
        cwd?: string;
        reason?: string;
    }) => Promise<{ ok: boolean }>;
    clearApproval: (approvalId: string) => Promise<{ ok: boolean }>;
    onEvent: (cb: (ev: any) => void) => (() => void);
}

export type MigrationScope = 'global' | 'workspace';
export type MigrationSourceId = 'vscode' | 'cursor' | 'claude' | 'antigravity';
export type MigrationItemKind = 'rule' | 'skill' | 'mcp' | 'hook' | 'editor_settings' | 'keybindings' | 'extensions';

export interface MigrationKeybindingEntry {
    key: string;
    command: string;
    when?: string;
}

export interface MigrationCandidate {
    id: string;
    source: MigrationSourceId;
    kind: MigrationItemKind;
    name: string;
    description: string;
    sourcePath: string;
    scope: MigrationScope;
    preview: string;
    alreadyImported: boolean;
}

export interface MigrationSourceSummary {
    source: MigrationSourceId;
    label: string;
    detected: boolean;
    itemCount: number;
    paths: string[];
}

export interface MigrationScanResult {
    scannedAt: number;
    sourcesDetected: MigrationSourceSummary[];
    items: MigrationCandidate[];
}

export interface MigrationEditorPreferences {
    fontSize?: number;
    tabSize?: number;
    minimap?: boolean;
    formatOnSave?: boolean;
    recommendedExtensions?: string[];
    keybindings?: MigrationKeybindingEntry[];
    installedExtensions?: string[];
}

export interface MigrationApplyResult {
    appliedCount: number;
    skippedCount: number;
    errors: Array<{ id: string; name: string; error: string }>;
    appliedItems: Array<{ id: string; kind: MigrationItemKind; name: string }>;
    editorPreferences: MigrationEditorPreferences;
}

export interface MigrationAPI {
    scan: (workspaceRoot?: string | null) => Promise<MigrationScanResult>;
    apply: (params: {
        workspaceRoot?: string | null;
        itemIds: string[];
        scopeOverride?: MigrationScope;
    }) => Promise<MigrationApplyResult>;
}

export interface ElectronAPI {
    opencode?: OpencodeAPI
    lsp?: LspAPI
    debug?: DebugAPI
    testing?: TestingAPI
    context?: ContextAPI
    mcp?: McpAPI
    acp?: AcpAPI
    artifacts?: ArtifactsAPI
    security?: SecurityAPI
    browser?: BrowserAPI
    hooks?: HooksAPI
    plugins?: PluginsAPI
    scheduler?: SchedulerAPI
    remote?: RemoteAPI
    migration?: MigrationAPI
    terminal: {
        getWsPort?: () => Promise<number>
        create: (data: { id: string; cwd: string; shell: string }) => Promise<any>
        getAvailableShells?: () => Promise<AvailableShell[]>
        input: (data: { id: string; data: string }) => Promise<any>
        resize: (data: { id: string; cols: number; rows: number }) => Promise<any>
        kill: (id: string) => Promise<any>
        list: () => Promise<string[]>
        onData: (id: string, callback: (data: string) => void) => () => void
        onExit: (id: string, callback: (code: number) => void) => () => void
    }
    fs: {
        openFolder: () => Promise<string | null>
        listDir: (dirPath: string) => Promise<Array<{ name: string; path: string; type: 'file' | 'directory'; kind?: string; relativePath?: string; isIgnored?: boolean; isHidden?: boolean; error?: string }>>
        readDir?: (workspaceRoot: string, relativePath?: string) => Promise<Array<any>>
        listFilesRecursive: (rootPath: string, maxDepth?: number) => Promise<Array<{ name: string; relativePath: string; absolutePath: string; isDirectory: boolean }>>
        readFile: (filePath: string) => Promise<string>
        readFileWithMeta?: (
            filePath: string,
            maxBytes?: number
        ) => Promise<{
            content: string
            sizeBytes: number
            truncated: boolean
            previewBytes: number
            isLargeFile: boolean
        }>
        readFileChunk?: (params: {
            filePath: string
            offsetBytes?: number
            lengthBytes?: number
        }) => Promise<{
            content: string
            offsetBytes: number
            lengthBytes: number
            bytesRead: number
            sizeBytes: number
            hasPrev: boolean
            hasNext: boolean
        }>
        writeFile: (filePath: string, content: string) => Promise<void>
        createFile: (filePath: string, initialContent?: string) => Promise<void>
        createFolder: (dirPath: string) => Promise<void>
        rename: (oldPath: string, newPath: string) => Promise<void>
        copyPath?: (sourcePath: string, destPath: string) => Promise<void>
        delete: (targetPath: string) => Promise<boolean>
        reveal: (targetPath: string) => Promise<void>
        exists: (filePath: string) => Promise<boolean>
        searchWorkspace: (params: {
            rootPath: string
            query: string
            isRegex?: boolean
            isCaseSensitive?: boolean
            isWholeWord?: boolean
            includeGlob?: string
            excludeGlob?: string
            maxResults?: number
        }) => Promise<Array<{
            filePath: string
            relativePath: string
            fileName: string
            matches: Array<{
                lineNumber: number
                lineContent: string
                matchStart: number
                matchEnd: number
            }>
        }>>
        replaceInFile: (
            filePath: string,
            searchPattern: string,
            replacement: string,
            isRegex?: boolean,
            isCaseSensitive?: boolean,
            isWholeWord?: boolean
        ) => Promise<number>
        replaceAll: (params: {
            rootPath: string
            query: string
            replacement: string
            isRegex?: boolean
            isCaseSensitive?: boolean
            isWholeWord?: boolean
            includeGlob?: string
            excludeGlob?: string
        }) => Promise<{ filesModified: number; totalReplacements: number }>
    }
    git: {
        status: (rootPath: string) => Promise<GitStatusResult>
        diff: (params: { rootPath: string; filePath: string; staged?: boolean }) => Promise<GitDiffResult>
        stage: (params: { rootPath: string; filePaths: string[] }) => Promise<{ success: boolean; error?: string }>
        stageAll: (rootPath: string) => Promise<{ success: boolean; error?: string }>
        unstage: (params: { rootPath: string; filePaths: string[] }) => Promise<{ success: boolean; error?: string }>
        unstageAll: (rootPath: string) => Promise<{ success: boolean; error?: string }>
        discard: (params: { rootPath: string; filePath: string; untracked?: boolean }) => Promise<{ success: boolean; error?: string }>
        commit: (params: { rootPath: string; message: string; amend?: boolean }) => Promise<{ success: boolean; stdout?: string; error?: string }>
        branches: (rootPath: string) => Promise<GitBranchesResult>
        checkout: (params: { rootPath: string; branch: string }) => Promise<{ success: boolean; stdout?: string; error?: string }>
        createBranch: (params: { rootPath: string; branch: string }) => Promise<{ success: boolean; stdout?: string; error?: string }>
        sync: (params: { rootPath: string; action: 'push' | 'pull' | 'fetch' }) => Promise<{ success: boolean; stdout?: string; error?: string; needsRemote?: boolean }>
        remotes?: (rootPath: string) => Promise<{ remotes: Array<{ name: string; fetchUrl: string; pushUrl: string }> }>
        setRemote?: (params: { rootPath: string; name?: string; url: string }) => Promise<{ success: boolean; error?: string; remotes: Array<{ name: string; fetchUrl: string; pushUrl: string }> }>
        init: (rootPath: string) => Promise<{ success: boolean; branch?: string; stdout?: string; error?: string }>
        log?: (params: { rootPath: string; maxCount?: number }) => Promise<{ commits: Array<{ hash: string; shortHash: string; parents: string[]; author: string; email: string; date: string; subject: string; refs: string[] }> }>
        commitDetails?: (params: { rootPath: string; hash: string }) => Promise<{ files: Array<{ status: string; path: string }> }>
        worktreeList?: (rootPath: string) => Promise<{ worktrees: Array<{ worktreePath: string; head: string; branch?: string; isMain: boolean; isBare?: boolean; locked?: boolean; prunable?: boolean }>; error?: string }>
        worktreeCreate?: (params: { rootPath: string; branchName: string; worktreePath?: string; baseRef?: string }) => Promise<{ success: boolean; worktreePath?: string; branch?: string; baseBranch?: string; stdout?: string; error?: string }>
        worktreeDiff?: (params: { rootPath: string; worktreePath: string; branch?: string; baseBranch?: string }) => Promise<{ diff: string; statusLines?: string[] }>
        worktreeMerge?: (params: { rootPath: string; worktreePath?: string; branch: string; commitMessage?: string }) => Promise<{ success: boolean; stdout?: string; error?: string }>
        worktreeRemove?: (params: { rootPath: string; worktreePath: string; branch?: string; deleteBranch?: boolean }) => Promise<{ success: boolean; error?: string }>
        createPullRequest?: (params: {
            rootPath: string
            worktreePath?: string
            branch: string
            baseBranch?: string
            title?: string
            body?: string
            pushBranch?: boolean
        }) => Promise<{ success: boolean; method?: string; url?: string; message?: string; error?: string }>
    }
    tasks?: {
        detect: (rootPath: string) => Promise<DetectedTask[]>
        runNotebookCell?: (params: { code: string; cwd?: string | null; timeoutMs?: number }) => Promise<{ ok: boolean; output: string; exitCode: number }>
    }
    extensions?: {
        list: (workspaceRoot?: string) => Promise<ExtensionItem[]>
        search?: (query: string) => Promise<ExtensionItem[]>
        install: (extensionId: string | Partial<ExtensionItem>) => Promise<{ success: boolean; error?: string; manifest?: any; item?: ExtensionItem }>
        installVsix?: (params?: { vsixPath?: string; vsixUrl?: string }) => Promise<{ success: boolean; canceled?: boolean; extensionId?: string; manifest?: any; error?: string }>
        uninstall: (extensionId: string) => Promise<{ success: boolean }>
        toggle: (params: { extensionId: string; enabled: boolean }) => Promise<{ success: boolean }>
        getTheme?: (params: { extensionId: string; themePath: string }) => Promise<any>
        hostState?: () => Promise<any>
        activate?: (extensionId: string) => Promise<{ ok: boolean; state?: any }>
        executeCommand?: (params: { commandId: string; args?: any[] }) => Promise<{ ok: boolean; result?: any; error?: string }>
        syncWorkspace?: (params: { workspaceRoots: string[]; config?: Record<string, any> }) => Promise<any>
        syncDocument?: (params: {
            filePath: string
            content: string
            languageId: string
            version?: number
            isDirty?: boolean
            isActive?: boolean
            selection?: { startLine: number; startCol: number; endLine: number; endCol: number }
            eventType?: 'open' | 'change' | 'save' | 'close'
        }) => Promise<{ ok: boolean }>
        provideCompletion?: (params: { filePath: string; line: number; character: number; triggerCharacter?: string }) => Promise<any[]>
        provideHover?: (params: { filePath: string; line: number; character: number }) => Promise<{ contents: string[] } | null>
        provideCodeActions?: (params: {
            filePath: string
            range: { startLine: number; startCol: number; endLine: number; endCol: number }
            onlyKind?: string
        }) => Promise<any[]>
        provideDefinition?: (params: {
            filePath: string
            line: number
            character: number
        }) => Promise<Array<{ filePath: string; startLine: number; startCol: number; endLine: number; endCol: number }>>
        provideReferences?: (params: {
            filePath: string
            line: number
            character: number
            includeDeclaration?: boolean
        }) => Promise<Array<{ filePath: string; startLine: number; startCol: number; endLine: number; endCol: number }>>
        provideDocumentSymbols?: (params: { filePath: string }) => Promise<any[]>
        provideRenameEdits?: (params: { filePath: string; line: number; character: number; newName: string }) => Promise<any[]>
        provideSignatureHelp?: (params: { filePath: string; line: number; character: number; triggerCharacter?: string }) => Promise<any | null>
        provideSemanticTokens?: (params: { filePath: string; range?: { startLine: number; startCol: number; endLine: number; endCol: number } }) => Promise<{ resultId?: string; legend: { tokenTypes: string[]; tokenModifiers: string[] }; data: number[] } | null>
        languageContributions?: () => Promise<{ languages: any[]; grammars: any[] }>
        fsStatUri?: (uri: string) => Promise<{ type: number; ctime: number; mtime: number; size: number }>
        fsReadDirUri?: (uri: string) => Promise<Array<[string, number]>>
        fsReadUri?: (uri: string) => Promise<string>
        fsWriteUri?: (params: { uri: string; content: string; create?: boolean; overwrite?: boolean }) => Promise<{ ok: boolean }>
        connectRemote?: (target: any) => Promise<any>
        disconnectRemote?: () => Promise<any>
        getTreeViewItems?: (viewId: string) => Promise<Array<{ id: string; label: string; description?: string; tooltip?: string; collapsibleState?: number; command?: string }>>
        formatDocument?: (params: { filePath: string; tabSize?: number; insertSpaces?: boolean }) => Promise<any[]>
        resolveUiRequest?: (params: { requestId: string; value: any }) => Promise<{ ok: boolean }>
        webviewMessage?: (params: { panelId: string; message: any }) => Promise<{ ok: boolean }>
        disposeWebview?: (panelId: string) => Promise<{ ok: boolean }>
        onEvent?: (cb: (ev: { type: string; payload: any }) => void) => () => void
    }
    workspace?: {
        getDiagnostics: () => Promise<WorkspaceDiagnosticState>
        getBuildStamp?: () => Promise<{ commit: string; builtAt: string }>
        detectProject?: (rootPath: string) => Promise<any>
        compareWithDisk?: (params: { rootPath: string; explorerPaths: string[] }) => Promise<any>
        setActiveRoot: (rootPath: string | string[] | null) => Promise<{ success: boolean; workspaceId: string | null }>
        openWorkspaceFile?: () => Promise<{ filePath?: string; name?: string; roots: string[]; error?: string } | null>
        saveWorkspaceFile?: (params: { roots: string[]; name?: string }) => Promise<{ success: boolean; filePath?: string }>
        inspectRemoteEnvironment?: (params?: { workspaceRoot?: string | null; sshTarget?: string }) => Promise<{
            workspaceRoot: string | null;
            devContainer: {
                found: boolean;
                configPath?: string;
                config?: {
                    name?: string;
                    image?: string;
                    dockerFile?: string;
                    workspaceFolder?: string;
                    remoteUser?: string;
                    forwardPorts: Array<number | string>;
                    remoteEnv: Record<string, string>;
                    postCreateCommand?: string | string[] | Record<string, string | string[]>;
                    vscodeExtensions: string[];
                };
                error?: string;
            };
            wslPath: {
                isWsl: boolean;
                distro?: string;
                posixPath?: string;
                windowsUncPath?: string;
                mountedWindowsPath?: string;
                mountedWslPath?: string;
            } | null;
            dockerAvailable: boolean;
            dockerVersion?: string;
            wslAvailable: boolean;
            wslDistros: string[];
            sshExampleCommands?: {
                headlessRun: string;
                acpTunnel: string;
                remotePair: string;
            };
        }>
        listRemoteProfiles?: () => Promise<Array<{
            id: string;
            name: string;
            kind: 'ssh' | 'wsl' | 'devcontainer';
            host?: string;
            user?: string;
            port?: number;
            distro?: string;
            remotePath: string;
            createdAt: number;
        }>>
        saveRemoteProfile?: (params: {
            id?: string;
            name: string;
            kind: 'ssh' | 'wsl' | 'devcontainer';
            sshTarget?: string;
            host?: string;
            user?: string;
            port?: number;
            distro?: string;
            remotePath: string;
        }) => Promise<{
            ok: boolean;
            profile: any;
            commands?: { headlessRun: string; acpTunnel: string; remotePair: string };
        }>
        deleteRemoteProfile?: (id: string) => Promise<{ ok: boolean }>
        connectRemoteHost?: (params: { workspaceRoot?: string; target: any }) => Promise<{ ok: boolean; workspaceRoot: string | null; hostState: any }>
        disconnectRemoteHost?: (params?: { workspaceRoot?: string }) => Promise<{ ok: boolean; hostState: any }>
        onIpcLog?: (callback: (record: any) => void) => (() => void)
        onFilesChanged?: (callback: (ev: { roots: string[]; filename?: string | null }) => void) => (() => void)
    }
    agent: {
        sendCommand: (text: string, context?: string) => Promise<void>
        onResponse: (callback: (chunk: string, done: boolean) => void) => void
        onSync: (callback: (data: any) => void) => (() => void)
        cancel: () => void
        setOverlayIgnoreMouse?: (ignore: boolean) => void
        setOverlayMotion?: (motion: 'reduced' | 'normal' | boolean) => void
    }
    system: {
        runCommand: (cmd: string) => Promise<{ approved: boolean, output?: string, error?: string }>
        openApp: (appName: string) => Promise<{ approved: boolean }>
        openUrl: (url: string) => Promise<void>
        notify?: (params: { title?: string; body?: string; focusOnClick?: boolean }) => Promise<{ shown: boolean }>
        getPerfMetrics?: () => Promise<{
            processUptimeMs: number
            startupMs: number
            startupBudgetMs: number
            startupWithinBudget: boolean
            rssMb: number
            heapUsedMb: number
            heapTotalMb: number
            memoryBudgetMb: number
            memoryWithinBudget: boolean
            recordedAt: number
        }>
        getUpdateStatus?: () => Promise<{
            currentVersion: string
            channel: 'stable' | 'beta' | 'nightly'
            rolloutBucket: number
            lastCheck: any
        }>
        setUpdateChannel?: (channel: 'stable' | 'beta' | 'nightly') => Promise<{ ok: boolean; channel: string }>
        checkForUpdates?: (params?: { feedUrl?: string; entries?: any[] }) => Promise<any>
        isPackaged?: boolean
        consumePendingDeepLink?: () => Promise<any>
        getRuntimePorts?: () => Promise<{ terminalWsPort: number; backendHttpPort: number; updatedAt: number }>
        loadWorkbenchState?: () => Promise<{
            projectPages?: any[]
            activeProjectPageId?: string
            chatsByKey?: Record<string, any>
            updatedAt?: number
        }>
        saveWorkbenchState?: (patch: {
            projectPages?: any[]
            activeProjectPageId?: string
            chatsByKey?: Record<string, any>
        }) => Promise<{ ok: boolean; error?: string }>
        onBuildUpdated?: (cb: (info: { mtimeMs: number }) => void) => () => void
        onDeepLink?: (cb: (action: any) => void) => () => void
    }
    menu: {
        onNewFile: (cb: () => void) => void
        onOpenFolder: (cb: (path: string) => void) => void
        onSave: (cb: () => void) => void
        onToggleCodeEditor: (cb: () => void) => void
        onToggleTerminal: (cb: () => void) => void
        onNewTerminal: (cb: (shell?: string) => void) => void
    }
    window?: WindowApiWin
    win?: WindowApiWin
    clipboard?: {
        writeText: (text: string) => void
    }
}

declare module '*borderMotion.js'

declare global {
    interface Window {
        ovBorder?: {
            show: (reduced?: boolean) => void
            hide: () => void
        }
        electronAPI: ElectronAPI
        api?: {
            win: WindowApiWin
            terminal: ElectronAPI['terminal']
            fs: ElectronAPI['fs']
            git: ElectronAPI['git']
            tasks?: ElectronAPI['tasks']
            extensions?: ElectronAPI['extensions']
            workspace?: ElectronAPI['workspace']
            agent: ElectronAPI['agent']
            system: ElectronAPI['system']
            opencode?: OpencodeAPI
            lsp?: LspAPI
            debug?: DebugAPI
            testing?: TestingAPI
            context?: ContextAPI
            mcp?: McpAPI
            acp?: AcpAPI
            artifacts?: ArtifactsAPI
            security?: SecurityAPI
            browser?: BrowserAPI
            hooks?: HooksAPI
            plugins?: PluginsAPI
            scheduler?: SchedulerAPI
            remote?: RemoteAPI
            migration?: MigrationAPI
            menu: ElectronAPI['menu']
        }
    }

    namespace JSX {
        interface IntrinsicElements {
            webview: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
                src?: string;
                partition?: string;
                allowpopups?: string;
                webpreferences?: string;
            };
        }
    }
}
