import { contextBridge, ipcRenderer, clipboard } from 'electron'

// Terminal API - VS Code-grade terminal with tabs & shells
const terminalAPI = {
    getWsPort: (): Promise<number> =>
        ipcRenderer.invoke('terminal:getWsPort'),
    create: (data: { id: string; cwd: string; shell: string }) =>
        ipcRenderer.invoke('terminal:create', data),
    getAvailableShells: () =>
        ipcRenderer.invoke('terminal:availableShells'),
    input: (data: { id: string; data: string }) => {
        ipcRenderer.send('terminal:input', data)
        return Promise.resolve()
    },
    resize: (data: { id: string; cols: number; rows: number }) => {
        ipcRenderer.send('terminal:resize', data.id, data.cols, data.rows)
        return Promise.resolve()
    },
    kill: (id: string) =>
        ipcRenderer.invoke('terminal:kill', id),
    list: () =>
        ipcRenderer.invoke('terminal:list'),
    onData: (id: string, callback: (data: string) => void) => {
        const handler = (_: any, incomingId: string, data: string) => {
            if (incomingId === id) callback(data)
        }
        ipcRenderer.on('terminal:data', handler)
        return () => ipcRenderer.removeListener('terminal:data', handler)
    },
    onExit: (id: string, callback: (code: number) => void) => {
        const handler = (_: any, incomingId: string, code: number) => {
            if (incomingId === id) callback(code)
        }
        ipcRenderer.on('terminal:exit', handler)
        return () => ipcRenderer.removeListener('terminal:exit', handler)
    }
}

// File System API
const fsAPI = {
    openFolder: (): Promise<string | null> =>
        ipcRenderer.invoke('fs:openFolder'),
    listDir: (dirPath: string): Promise<Array<{ name: string; path: string; type: 'file' | 'directory'; kind?: string; relativePath?: string; isIgnored?: boolean; isHidden?: boolean; error?: string }>> =>
        ipcRenderer.invoke('fs:listDir', dirPath),
    readDir: (workspaceRoot: string, relativePath?: string): Promise<Array<any>> =>
        ipcRenderer.invoke('fs:readDir', workspaceRoot, relativePath),
    listFilesRecursive: (rootPath: string, maxDepth?: number): Promise<Array<{ name: string; relativePath: string; absolutePath: string; isDirectory: boolean }>> =>
        ipcRenderer.invoke('fs:listFilesRecursive', rootPath, maxDepth),
    readFile: (filePath: string): Promise<string> =>
        ipcRenderer.invoke('fs:readFile', filePath),
    readFileWithMeta: (filePath: string, maxBytes?: number): Promise<{ content: string; sizeBytes: number; truncated: boolean; previewBytes: number; isLargeFile: boolean }> =>
        ipcRenderer.invoke('fs:readFileWithMeta', filePath, maxBytes),
    readFileChunk: (params: { filePath: string; offsetBytes?: number; lengthBytes?: number }): Promise<{ content: string; offsetBytes: number; lengthBytes: number; bytesRead: number; sizeBytes: number; hasPrev: boolean; hasNext: boolean }> =>
        ipcRenderer.invoke('fs:readFileChunk', params),
    writeFile: (filePath: string, content: string): Promise<void> =>
        ipcRenderer.invoke('fs:writeFile', filePath, content),
    createFile: (filePath: string, initialContent?: string): Promise<void> =>
        ipcRenderer.invoke('fs:createFile', filePath, initialContent),
    createFolder: (dirPath: string): Promise<void> =>
        ipcRenderer.invoke('fs:createFolder', dirPath),
    rename: (oldPath: string, newPath: string): Promise<void> =>
        ipcRenderer.invoke('fs:rename', oldPath, newPath),
    copyPath: (sourcePath: string, destPath: string): Promise<void> =>
        ipcRenderer.invoke('fs:copyPath', sourcePath, destPath),
    delete: (targetPath: string): Promise<boolean> =>
        ipcRenderer.invoke('fs:delete', targetPath),
    reveal: (targetPath: string): Promise<void> =>
        ipcRenderer.invoke('fs:reveal', targetPath),
    exists: (filePath: string): Promise<boolean> =>
        ipcRenderer.invoke('fs:exists', filePath),
    searchWorkspace: (params: any): Promise<any[]> =>
        ipcRenderer.invoke('fs:searchWorkspace', params),
    replaceInFile: (filePath: string, searchPattern: string, replacement: string, isRegex?: boolean, isCaseSensitive?: boolean, isWholeWord?: boolean): Promise<number> =>
        ipcRenderer.invoke('fs:replaceInFile', filePath, searchPattern, replacement, isRegex, isCaseSensitive, isWholeWord),
    replaceAll: (params: any): Promise<{ filesModified: number; totalReplacements: number }> =>
        ipcRenderer.invoke('fs:replaceAll', params)
}

// Git API
const gitAPI = {
    status: (rootPath: string) =>
        ipcRenderer.invoke('git:status', rootPath),
    diff: (params: { rootPath: string; filePath: string; staged?: boolean }) =>
        ipcRenderer.invoke('git:diff', params),
    stage: (params: { rootPath: string; filePaths: string[] }) =>
        ipcRenderer.invoke('git:stage', params),
    stageAll: (rootPath: string) =>
        ipcRenderer.invoke('git:stageAll', rootPath),
    unstage: (params: { rootPath: string; filePaths: string[] }) =>
        ipcRenderer.invoke('git:unstage', params),
    unstageAll: (rootPath: string) =>
        ipcRenderer.invoke('git:unstageAll', rootPath),
    discard: (params: { rootPath: string; filePath: string; untracked?: boolean }) =>
        ipcRenderer.invoke('git:discard', params),
    commit: (params: { rootPath: string; message: string; amend?: boolean }) =>
        ipcRenderer.invoke('git:commit', params),
    branches: (rootPath: string) =>
        ipcRenderer.invoke('git:branches', rootPath),
    checkout: (params: { rootPath: string; branch: string }) =>
        ipcRenderer.invoke('git:checkout', params),
    createBranch: (params: { rootPath: string; branch: string }) =>
        ipcRenderer.invoke('git:createBranch', params),
    sync: (params: { rootPath: string; action: 'push' | 'pull' | 'fetch' }) =>
        ipcRenderer.invoke('git:sync', params),
    remotes: (rootPath: string) =>
        ipcRenderer.invoke('git:remotes', rootPath),
    setRemote: (params: { rootPath: string; name?: string; url: string }) =>
        ipcRenderer.invoke('git:setRemote', params),
    init: (rootPath: string) =>
        ipcRenderer.invoke('git:init', rootPath),
    log: (params: { rootPath: string; maxCount?: number }) =>
        ipcRenderer.invoke('git:log', params),
    commitDetails: (params: { rootPath: string; hash: string }) =>
        ipcRenderer.invoke('git:commitDetails', params),
    worktreeList: (rootPath: string) =>
        ipcRenderer.invoke('git:worktreeList', rootPath),
    worktreeCreate: (params: { rootPath: string; branchName: string; worktreePath?: string; baseRef?: string }) =>
        ipcRenderer.invoke('git:worktreeCreate', params),
    worktreeDiff: (params: { rootPath: string; worktreePath: string; branch?: string; baseBranch?: string }) =>
        ipcRenderer.invoke('git:worktreeDiff', params),
    worktreeMerge: (params: { rootPath: string; worktreePath?: string; branch: string; commitMessage?: string }) =>
        ipcRenderer.invoke('git:worktreeMerge', params),
    worktreeRemove: (params: { rootPath: string; worktreePath: string; branch?: string; deleteBranch?: boolean }) =>
        ipcRenderer.invoke('git:worktreeRemove', params),
    createPullRequest: (params: {
        rootPath: string
        worktreePath?: string
        branch: string
        baseBranch?: string
        title?: string
        body?: string
        pushBranch?: boolean
    }) => ipcRenderer.invoke('git:createPullRequest', params),
}

// Agent API
const agentAPI = {
    sendCommand: (text: string, context?: string): Promise<void> =>
        ipcRenderer.invoke('agent:command', text, context),
    onResponse: (callback: (chunk: string, done: boolean) => void): void => {
        ipcRenderer.on('agent:response', (_, chunk: string, done: boolean) => callback(chunk, done))
    },
    onSync: (callback: (data: any) => void): (() => void) => {
        const handler = (_: any, data: any) => callback(data)
        ipcRenderer.on('agent:sync', handler)
        return () => ipcRenderer.removeListener('agent:sync', handler)
    },
    cancel: (): void => ipcRenderer.send('agent:cancel'),
    setOverlayIgnoreMouse: (ignore: boolean): void => ipcRenderer.send('overlay:setIgnoreMouse', ignore),
    setOverlayCardRect: (rect: { left: number; top: number; right: number; bottom: number } | null): void =>
        ipcRenderer.send('overlay:setCardRect', rect),
    setOverlayCardSize: (metrics: { width: number; height: number; edge: 'top' | 'bottom' }): void =>
        ipcRenderer.send('overlay:setCardSize', metrics),
    setOverlayCardOpen: (open?: boolean): void => ipcRenderer.send('overlay:setCardOpen', open),
    setOverlayMotion: (motion: 'reduced' | 'normal' | boolean): void => ipcRenderer.send('overlay:setMotion', motion)
}

// Tasks API
const tasksAPI = {
    detect: (rootPath: string) =>
        ipcRenderer.invoke('tasks:detect', rootPath),
    runNotebookCell: (params: { code: string; cwd?: string | null; timeoutMs?: number }) =>
        ipcRenderer.invoke('tasks:runNotebookCell', params)
}

// Extensions API
const extensionsAPI = {
    list: (workspaceRoot?: string) =>
        ipcRenderer.invoke('extensions:list', workspaceRoot),
    search: (query: string) =>
        ipcRenderer.invoke('extensions:search', query),
    install: (extensionId: string) =>
        ipcRenderer.invoke('extensions:install', extensionId),
    installVsix: (params?: { vsixPath?: string; vsixUrl?: string }) =>
        ipcRenderer.invoke('extensions:installVsix', params),
    uninstall: (extensionId: string) =>
        ipcRenderer.invoke('extensions:uninstall', extensionId),
    toggle: (params: { extensionId: string; enabled: boolean }) =>
        ipcRenderer.invoke('extensions:toggle', params),
    getTheme: (params: { extensionId: string; themePath: string }) =>
        ipcRenderer.invoke('extensions:getTheme', params),
    hostState: () =>
        ipcRenderer.invoke('extensions:hostState'),
    activate: (extensionId: string) =>
        ipcRenderer.invoke('extensions:activate', extensionId),
    executeCommand: (params: { commandId: string; args?: any[] }) =>
        ipcRenderer.invoke('extensions:executeCommand', params),
    syncWorkspace: (params: { workspaceRoots: string[]; config?: Record<string, any> }) =>
        ipcRenderer.invoke('extensions:syncWorkspace', params),
    syncDocument: (params: {
        filePath: string
        content: string
        languageId: string
        version?: number
        isDirty?: boolean
        isActive?: boolean
        selection?: { startLine: number; startCol: number; endLine: number; endCol: number }
        eventType?: 'open' | 'change' | 'save' | 'close'
    }) => ipcRenderer.invoke('extensions:syncDocument', params),
    provideCompletion: (params: { filePath: string; line: number; character: number; triggerCharacter?: string }) =>
        ipcRenderer.invoke('extensions:provideCompletion', params),
    provideHover: (params: { filePath: string; line: number; character: number }) =>
        ipcRenderer.invoke('extensions:provideHover', params),
    provideCodeActions: (params: {
        filePath: string
        range: { startLine: number; startCol: number; endLine: number; endCol: number }
        onlyKind?: string
    }) => ipcRenderer.invoke('extensions:provideCodeActions', params),
    provideDefinition: (params: { filePath: string; line: number; character: number }) =>
        ipcRenderer.invoke('extensions:provideDefinition', params),
    provideReferences: (params: { filePath: string; line: number; character: number; includeDeclaration?: boolean }) =>
        ipcRenderer.invoke('extensions:provideReferences', params),
    provideDocumentSymbols: (params: { filePath: string }) =>
        ipcRenderer.invoke('extensions:provideDocumentSymbols', params),
    provideRenameEdits: (params: { filePath: string; line: number; character: number; newName: string }) =>
        ipcRenderer.invoke('extensions:provideRenameEdits', params),
    provideSignatureHelp: (params: { filePath: string; line: number; character: number; triggerCharacter?: string }) =>
        ipcRenderer.invoke('extensions:provideSignatureHelp', params),
    provideSemanticTokens: (params: { filePath: string; range?: { startLine: number; startCol: number; endLine: number; endCol: number } }) =>
        ipcRenderer.invoke('extensions:provideSemanticTokens', params),
    languageContributions: () =>
        ipcRenderer.invoke('extensions:languageContributions'),
    fsStatUri: (uri: string) =>
        ipcRenderer.invoke('extensions:fsStatUri', uri),
    fsReadDirUri: (uri: string) =>
        ipcRenderer.invoke('extensions:fsReadDirUri', uri),
    fsReadUri: (uri: string) =>
        ipcRenderer.invoke('extensions:fsReadUri', uri),
    fsWriteUri: (params: { uri: string; content: string; create?: boolean; overwrite?: boolean }) =>
        ipcRenderer.invoke('extensions:fsWriteUri', params),
    connectRemote: (target: any) =>
        ipcRenderer.invoke('extensions:connectRemote', target),
    disconnectRemote: () =>
        ipcRenderer.invoke('extensions:disconnectRemote'),
    getTreeViewItems: (viewId: string) =>
        ipcRenderer.invoke('extensions:getTreeViewItems', viewId),
    formatDocument: (params: { filePath: string; tabSize?: number; insertSpaces?: boolean }) =>
        ipcRenderer.invoke('extensions:formatDocument', params),
    resolveUiRequest: (params: { requestId: string; value: any }) =>
        ipcRenderer.invoke('extensions:resolveUiRequest', params),
    webviewMessage: (params: { panelId: string; message: any }) =>
        ipcRenderer.invoke('extensions:webviewMessage', params),
    disposeWebview: (panelId: string) =>
        ipcRenderer.invoke('extensions:disposeWebview', panelId),
    onEvent: (cb: (ev: { type: string; payload: any }) => void): (() => void) => {
        const handler = (_: any, ev: { type: string; payload: any }) => cb(ev)
        ipcRenderer.on('extensions:event', handler)
        return () => ipcRenderer.removeListener('extensions:event', handler)
    },
}

// Workspace API
const workspaceAPI = {
    getDiagnostics: () =>
        ipcRenderer.invoke('workspace:getDiagnostics'),
    getBuildStamp: () =>
        ipcRenderer.invoke('workspace:getBuildStamp'),
    detectProject: (rootPath: string) =>
        ipcRenderer.invoke('workspace:detectProject', rootPath),
    compareWithDisk: (params: { rootPath: string; explorerPaths: string[] }) =>
        ipcRenderer.invoke('workspace:compareWithDisk', params),
    setActiveRoot: (rootPath: string | string[] | null) =>
        ipcRenderer.invoke('workspace:setActiveRoot', rootPath),
    openWorkspaceFile: () =>
        ipcRenderer.invoke('workspace:openWorkspaceFile'),
    saveWorkspaceFile: (params: { roots: string[]; name?: string }) =>
        ipcRenderer.invoke('workspace:saveWorkspaceFile', params),
    inspectRemoteEnvironment: (params?: { workspaceRoot?: string | null; sshTarget?: string }) =>
        ipcRenderer.invoke('workspace:inspectRemoteEnvironment', params),
    listRemoteProfiles: () =>
        ipcRenderer.invoke('workspace:listRemoteProfiles'),
    saveRemoteProfile: (params: any) =>
        ipcRenderer.invoke('workspace:saveRemoteProfile', params),
    deleteRemoteProfile: (id: string) =>
        ipcRenderer.invoke('workspace:deleteRemoteProfile', id),
    connectRemoteHost: (params: { workspaceRoot?: string; target: any }) =>
        ipcRenderer.invoke('workspace:connectRemoteHost', params),
    disconnectRemoteHost: (params?: { workspaceRoot?: string }) =>
        ipcRenderer.invoke('workspace:disconnectRemoteHost', params),
    onIpcLog: (callback: (record: any) => void): (() => void) => {
        const handler = (_: any, record: any) => callback(record)
        ipcRenderer.on('workspace:ipcLog', handler)
        return () => ipcRenderer.removeListener('workspace:ipcLog', handler)
    },
    onFilesChanged: (callback: (ev: { roots: string[]; filename?: string | null }) => void): (() => void) => {
        const handler = (_: any, ev: { roots: string[]; filename?: string | null }) => callback(ev)
        ipcRenderer.on('workspace:filesChanged', handler)
        return () => ipcRenderer.removeListener('workspace:filesChanged', handler)
    }
}

// System API
const systemAPI = {
    runCommand: (cmd: string): Promise<{ approved: boolean; output?: string; error?: string }> =>
        ipcRenderer.invoke('system:runCommand', cmd),
    openApp: (appName: string): Promise<{ approved: boolean }> =>
        ipcRenderer.invoke('system:openApp', appName),
    openUrl: (url: string): Promise<void> =>
        ipcRenderer.invoke('system:openUrl', url),
    notify: (params: { title?: string; body?: string; focusOnClick?: boolean }): Promise<{ shown: boolean }> =>
        ipcRenderer.invoke('system:notify', params),
    getPerfMetrics: () => ipcRenderer.invoke('system:getPerfMetrics'),
    getUpdateStatus: () => ipcRenderer.invoke('system:getUpdateStatus'),
    setUpdateChannel: (channel: 'stable' | 'beta' | 'nightly') =>
        ipcRenderer.invoke('system:setUpdateChannel', channel),
    checkForUpdates: (params?: { feedUrl?: string; entries?: any[] }) =>
        ipcRenderer.invoke('system:checkForUpdates', params),
    isPackaged: Boolean(ipcRenderer.sendSync('system:isPackagedSync')),
    consumePendingDeepLink: () => ipcRenderer.invoke('system:consumePendingDeepLink'),
    getRuntimePorts: (): Promise<{ terminalWsPort: number; backendHttpPort: number; updatedAt: number }> =>
        ipcRenderer.invoke('system:getRuntimePorts'),
    onRuntimePortsChanged: (cb: (ports: { terminalWsPort: number; backendHttpPort: number; updatedAt: number }) => void): (() => void) => {
        const handler = (_: any, ports: { terminalWsPort: number; backendHttpPort: number; updatedAt: number }) => cb(ports)
        ipcRenderer.on('system:runtimePortsChanged', handler)
        return () => ipcRenderer.removeListener('system:runtimePortsChanged', handler)
    },
    loadWorkbenchState: (): Promise<{ projectPages?: any[]; activeProjectPageId?: string; chatsByKey?: Record<string, any>; updatedAt?: number }> =>
        ipcRenderer.invoke('system:loadWorkbenchState'),
    saveWorkbenchState: (patch: { projectPages?: any[]; activeProjectPageId?: string; chatsByKey?: Record<string, any> }): Promise<{ ok: boolean; error?: string }> =>
        ipcRenderer.invoke('system:saveWorkbenchState', patch),
    onBuildUpdated: (cb: (info: { mtimeMs: number }) => void): (() => void) => {
        const handler = (_: any, info: { mtimeMs: number }) => cb(info)
        ipcRenderer.on('system:buildUpdated', handler)
        return () => ipcRenderer.removeListener('system:buildUpdated', handler)
    },
    onDeepLink: (cb: (action: any) => void): (() => void) => {
        const handler = (_: any, action: any) => cb(action)
        ipcRenderer.on('system:deepLink', handler)
        return () => ipcRenderer.removeListener('system:deepLink', handler)
    },
}

// OpenCode Dual-Engine Coding Agent API
const opencodeAPI = {
    setConfig: (settings: any): Promise<{ ok: boolean }> =>
        ipcRenderer.invoke('opencode:setConfig', settings),
    getStatus: (): Promise<{ binaryFound: boolean; binaryPath: string | null; running: boolean; serverUrl: string | null }> =>
        ipcRenderer.invoke('opencode:getStatus'),
    models: (settings?: any): Promise<{ ok: boolean; binaryFound: boolean; models: Array<{ id: string; name: string; tag: 'local' | 'cloud'; provider: string }> }> =>
        ipcRenderer.invoke('opencode:models', settings),
    run: (payload: any): Promise<{ ok: boolean; aborted?: boolean; fallbackToClassic?: boolean; error?: string; finalEvent?: Record<string, any> }> =>
        ipcRenderer.invoke('opencode:run', payload),
    abort: (runId: string): Promise<{ ok: boolean }> =>
        ipcRenderer.invoke('opencode:abort', runId),
    permissionDecision: (approvalId: string, decision: 'approved' | 'denied' | 'auto_approve'): Promise<{ ok: boolean }> =>
        ipcRenderer.invoke('opencode:permissionDecision', approvalId, decision),
    prewarm: (payload?: { workspaceRoot?: string | null; modelName?: string; provider?: string; chatSessionId?: string }): Promise<{ ok: boolean; prewarmed: boolean; reason: string }> =>
        ipcRenderer.invoke('opencode:prewarm', payload),
    cacheMetrics: (filter?: { sessionId?: string; taskId?: string; limit?: number }): Promise<{ ok: boolean; summary: any; session: any; task: any; recent: any[]; policy?: any; markdown?: string }> =>
        ipcRenderer.invoke('opencode:cacheMetrics', filter),
    onEvent: (cb: (ev: any) => void): (() => void) => {
        const handler = (_: any, ev: any) => cb(ev)
        ipcRenderer.on('opencode:event', handler)
        return () => ipcRenderer.removeListener('opencode:event', handler)
    }
}

// LSP API - Language Server Protocol bridge
const lspAPI = {
    status: (): Promise<any[]> =>
        ipcRenderer.invoke('lsp:status'),
    didOpen: (params: { rootPath: string; filePath: string; languageId: string; version: number; text: string }): Promise<{ ok: boolean }> =>
        ipcRenderer.invoke('lsp:didOpen', params),
    didChange: (params: { rootPath: string; filePath: string; version: number; text: string }): Promise<{ ok: boolean }> =>
        ipcRenderer.invoke('lsp:didChange', params),
    didClose: (params: { rootPath: string; filePath: string }): Promise<{ ok: boolean }> =>
        ipcRenderer.invoke('lsp:didClose', params),
    completion: (params: { rootPath: string; filePath: string; line: number; character: number }): Promise<any[]> =>
        ipcRenderer.invoke('lsp:completion', params),
    hover: (params: { rootPath: string; filePath: string; line: number; character: number }): Promise<any> =>
        ipcRenderer.invoke('lsp:hover', params),
    definition: (params: { rootPath: string; filePath: string; line: number; character: number }): Promise<any> =>
        ipcRenderer.invoke('lsp:definition', params),
    references: (params: { rootPath: string; filePath: string; line: number; character: number }): Promise<any[]> =>
        ipcRenderer.invoke('lsp:references', params),
    signatureHelp: (params: { rootPath: string; filePath: string; line: number; character: number }): Promise<any> =>
        ipcRenderer.invoke('lsp:signatureHelp', params),
    documentSymbol: (params: { rootPath: string; filePath: string }): Promise<any[]> =>
        ipcRenderer.invoke('lsp:documentSymbol', params),
    codeAction: (params: { rootPath: string; filePath: string; range: any; diagnostics: any[] }): Promise<any[]> =>
        ipcRenderer.invoke('lsp:codeAction', params),
    getDiagnostics: (params: { rootPath: string; filePath: string }): Promise<any[]> =>
        ipcRenderer.invoke('lsp:getDiagnostics', params),
    getAllDiagnostics: (params: { rootPath: string }): Promise<any[]> =>
        ipcRenderer.invoke('lsp:getAllDiagnostics', params),
    stopForRoot: (rootPath: string): Promise<{ ok: boolean }> =>
        ipcRenderer.invoke('lsp:stopForRoot', rootPath),
    onDiagnostics: (cb: (data: { uri: string; diagnostics: any[]; source: string }) => void): (() => void) => {
        const handler = (_: any, data: { uri: string; diagnostics: any[]; source: string }) => cb(data)
        ipcRenderer.on('lsp:diagnostics', handler)
        return () => ipcRenderer.removeListener('lsp:diagnostics', handler)
    }
}

// Debug Adapter Protocol (DAP) API
const debugAPI = {
    detectConfigs: (params: { roots: string[]; activeFile?: string | null }): Promise<any[]> =>
        ipcRenderer.invoke('debug:detectConfigs', params),
    getState: (): Promise<any> =>
        ipcRenderer.invoke('debug:getState'),
    start: (params: { config: any; breakpoints: any[] }): Promise<{ ok: boolean; sessionId: string; error?: string }> =>
        ipcRenderer.invoke('debug:start', params),
    stop: (): Promise<{ ok: boolean }> =>
        ipcRenderer.invoke('debug:stop'),
    restart: (breakpoints?: any[]): Promise<{ ok: boolean; error?: string }> =>
        ipcRenderer.invoke('debug:restart', breakpoints),
    setBreakpoints: (params: { filePath: string; lines: number[]; conditions?: Record<number, string> }): Promise<any> =>
        ipcRenderer.invoke('debug:setBreakpoints', params),
    continue: (): Promise<{ ok: boolean }> =>
        ipcRenderer.invoke('debug:continue'),
    pause: (): Promise<{ ok: boolean }> =>
        ipcRenderer.invoke('debug:pause'),
    next: (): Promise<{ ok: boolean }> =>
        ipcRenderer.invoke('debug:next'),
    stepIn: (): Promise<{ ok: boolean }> =>
        ipcRenderer.invoke('debug:stepIn'),
    stepOut: (): Promise<{ ok: boolean }> =>
        ipcRenderer.invoke('debug:stepOut'),
    stackTrace: (threadId?: number): Promise<any[]> =>
        ipcRenderer.invoke('debug:stackTrace', threadId),
    scopes: (frameId: number): Promise<any[]> =>
        ipcRenderer.invoke('debug:scopes', frameId),
    variables: (variablesReference: number): Promise<any[]> =>
        ipcRenderer.invoke('debug:variables', variablesReference),
    evaluate: (params: { expression: string; frameId?: number; context?: 'watch' | 'repl' | 'hover' }): Promise<any> =>
        ipcRenderer.invoke('debug:evaluate', params),
    onEvent: (cb: (ev: any) => void): (() => void) => {
        const handler = (_: any, ev: any) => cb(ev)
        ipcRenderer.on('debug:event', handler)
        return () => ipcRenderer.removeListener('debug:event', handler)
    }
}

// Testing API - discovery & test runner
const testingAPI = {
    discover: (roots: string[] | string): Promise<{ suites: any[]; frameworks: string[] }> =>
        ipcRenderer.invoke('testing:discover', roots),
    run: (req: { rootPath: string; framework?: string; filePath?: string; testName?: string; fullName?: string; testIds?: string[] }): Promise<{ ok: boolean; runId: string; error?: string }> =>
        ipcRenderer.invoke('testing:run', req),
    stop: (runId?: string): Promise<{ ok: boolean }> =>
        ipcRenderer.invoke('testing:stop', runId),
    onEvent: (cb: (ev: any) => void): (() => void) => {
        const handler = (_: any, ev: any) => cb(ev)
        ipcRenderer.on('testing:event', handler)
        return () => ipcRenderer.removeListener('testing:event', handler)
    }
}

// Phase C: Context Engine API (Rules, Skills, Knowledge Store)
const contextAPI = {
    listRules: (workspaceRoot?: string | null) => ipcRenderer.invoke('context:listRules', workspaceRoot),
    saveRule: (params: any) => ipcRenderer.invoke('context:saveRule', params),
    toggleRule: (params: { id: string; enabled: boolean }) => ipcRenderer.invoke('context:toggleRule', params),
    deleteRule: (filePath: string) => ipcRenderer.invoke('context:deleteRule', filePath),
    listSkills: (workspaceRoot?: string | null) => ipcRenderer.invoke('context:listSkills', workspaceRoot),
    saveSkill: (params: any) => ipcRenderer.invoke('context:saveSkill', params),
    toggleSkill: (params: { id: string; enabled: boolean }) => ipcRenderer.invoke('context:toggleSkill', params),
    deleteSkill: (dirPath: string) => ipcRenderer.invoke('context:deleteSkill', dirPath),
    getKnowledge: (workspaceRoot?: string | null) => ipcRenderer.invoke('context:getKnowledge', workspaceRoot),
    setAutoLearn: (enabled: boolean) => ipcRenderer.invoke('context:setAutoLearn', enabled),
    upsertKnowledge: (params: any) => ipcRenderer.invoke('context:upsertKnowledge', params),
    deleteKnowledge: (params: { workspaceRoot?: string | null; id: string }) => ipcRenderer.invoke('context:deleteKnowledge', params),
    clearKnowledge: (workspaceRoot?: string | null) => ipcRenderer.invoke('context:clearKnowledge', workspaceRoot),
    buildPrompt: (params: { workspaceRoot?: string | null; activeFilePath?: string | null }) =>
        ipcRenderer.invoke('context:buildPrompt', params),
}

// Phase C: MCP Client & Server Manager API
const mcpAPI = {
    listServers: (workspaceRoot?: string | null) => ipcRenderer.invoke('mcp:listServers', workspaceRoot),
    saveServer: (params: any) => ipcRenderer.invoke('mcp:saveServer', params),
    toggleServer: (params: { id: string; enabled: boolean }) => ipcRenderer.invoke('mcp:toggleServer', params),
    deleteServer: (id: string) => ipcRenderer.invoke('mcp:deleteServer', id),
    connectServer: (params: { id: string; workspaceRoot?: string | null }) => ipcRenderer.invoke('mcp:connectServer', params),
    disconnectServer: (id: string) => ipcRenderer.invoke('mcp:disconnectServer', id),
    callTool: (params: { serverId: string; toolName: string; args?: Record<string, any>; workspaceRoot?: string | null }) =>
        ipcRenderer.invoke('mcp:callTool', params),
}

// Phase C: ACP External Agent Connectivity API
const acpAPI = {
    listAgents: () => ipcRenderer.invoke('acp:listAgents'),
    listPresets: () => ipcRenderer.invoke('acp:listPresets'),
    saveAgent: (params: any) => ipcRenderer.invoke('acp:saveAgent', params),
    toggleAgent: (params: { id: string; enabled: boolean }) => ipcRenderer.invoke('acp:toggleAgent', params),
    deleteAgent: (id: string) => ipcRenderer.invoke('acp:deleteAgent', id),
    testAgent: (params: { id: string; workspaceRoot?: string | null }) => ipcRenderer.invoke('acp:testAgent', params),
    run: (payload: any) => ipcRenderer.invoke('acp:run', payload),
    cancel: (runId: string) => ipcRenderer.invoke('acp:cancel', runId),
    permissionDecision: (params: { approvalId: string; decision: 'approved' | 'denied' | 'auto_approve' }) =>
        ipcRenderer.invoke('acp:permissionDecision', params),
    onEvent: (cb: (ev: any) => void): (() => void) => {
        const handler = (_: any, ev: any) => cb(ev)
        ipcRenderer.on('acp:event', handler)
        return () => ipcRenderer.removeListener('acp:event', handler)
    },
}

// Phase D: Persistent Artifact & Inline Review API
const artifactsAPI = {
    list: (params?: { workspaceRoot?: string | null; sessionId?: string; kind?: string }) =>
        ipcRenderer.invoke('artifacts:list', params),
    get: (params: { id: string; workspaceRoot?: string | null }) =>
        ipcRenderer.invoke('artifacts:get', params),
    create: (input: any) => ipcRenderer.invoke('artifacts:create', input),
    update: (params: { id: string; patch: Record<string, any>; workspaceRoot?: string | null }) =>
        ipcRenderer.invoke('artifacts:update', params),
    setStatus: (params: { id: string; status: string; workspaceRoot?: string | null }) =>
        ipcRenderer.invoke('artifacts:setStatus', params),
    delete: (params: { id: string; workspaceRoot?: string | null }) =>
        ipcRenderer.invoke('artifacts:delete', params),
    addComment: (params: {
        artifactId: string
        workspaceRoot?: string | null
        targetLabel: string
        filePath?: string
        lineStart?: number
        lineEnd?: number
        quote?: string
        text: string
        author?: 'user' | 'agent'
    }) => ipcRenderer.invoke('artifacts:addComment', params),
    resolveComment: (params: {
        artifactId: string
        commentId: string
        status?: 'open' | 'resolved'
        workspaceRoot?: string | null
    }) => ipcRenderer.invoke('artifacts:resolveComment', params),
    resolveAllOpenComments: (params: { artifactId: string; workspaceRoot?: string | null }) =>
        ipcRenderer.invoke('artifacts:resolveAllOpenComments', params),
    deleteComment: (params: { artifactId: string; commentId: string; workspaceRoot?: string | null }) =>
        ipcRenderer.invoke('artifacts:deleteComment', params),
}

// Phase E: Security Policy, OS Keyring Vault & Immutable Audit API
const securityAPI = {
    getPolicy: () => ipcRenderer.invoke('security:getPolicy'),
    getManagedPolicy: () => ipcRenderer.invoke('security:getManagedPolicy'),
    savePolicy: (patch: Record<string, any>) => ipcRenderer.invoke('security:savePolicy', patch),
    evaluateSso: (claim: { email?: string; issuer?: string; audience?: string; issuedAtMs?: number }) =>
        ipcRenderer.invoke('security:evaluateSso', claim),
    isWorkspaceTrusted: (workspaceRoot?: string | null) =>
        ipcRenderer.invoke('security:isWorkspaceTrusted', workspaceRoot),
    setWorkspaceTrusted: (params: { workspaceRoot: string; trusted: boolean }) =>
        ipcRenderer.invoke('security:setWorkspaceTrusted', params),
    evaluateCommand: (params: { command: string; workspaceRoot?: string | null }) =>
        ipcRenderer.invoke('security:evaluateCommand', params),
    scanInjection: (params: { text: string; source?: string; sessionId?: string }) =>
        ipcRenderer.invoke('security:scanInjection', params),
    evaluateBrowserUrl: (url: string) =>
        ipcRenderer.invoke('security:evaluateBrowserUrl', url),
    allowBrowserHost: (hostOrUrl: string) =>
        ipcRenderer.invoke('security:allowBrowserHost', hostOrUrl),
    listAudit: (limit?: number) => ipcRenderer.invoke('security:listAudit', limit),
    verifyAudit: () => ipcRenderer.invoke('security:verifyAudit'),
    exportAudit: (params?: { format?: 'json' | 'ndjson' | 'csv'; saveViaDialog?: boolean; targetPath?: string; limit?: number }) =>
        ipcRenderer.invoke('security:exportAudit', params),
    applyRetention: (params?: { dryRun?: boolean }) =>
        ipcRenderer.invoke('security:applyRetention', params),
    appendAudit: (input: Record<string, any>) => ipcRenderer.invoke('security:appendAudit', input),
    vaultStatus: () => ipcRenderer.invoke('security:vaultStatus'),
    setSecret: (params: { key: string; value: string }) => ipcRenderer.invoke('security:setSecret', params),
    getAllSecrets: () => ipcRenderer.invoke('security:getAllSecrets'),
    deleteSecret: (key: string) => ipcRenderer.invoke('security:deleteSecret', key),
}

// Phase F: Browser Subagent & Live Chromium Preview API
const browserAPI = {
    getState: () => ipcRenderer.invoke('browser:getState'),
    setOpen: (isOpen: boolean) => ipcRenderer.invoke('browser:setOpen', isOpen),
    setBackendMode: (mode: 'embedded' | 'cdp') => ipcRenderer.invoke('browser:setBackendMode', mode),
    registerGuest: (guestId: number) => ipcRenderer.invoke('browser:registerGuest', guestId),
    detachGuest: () => ipcRenderer.invoke('browser:detachGuest'),
    navigate: (url: string) => ipcRenderer.invoke('browser:navigate', url),
    navControl: (action: 'back' | 'forward' | 'reload' | 'stop') =>
        ipcRenderer.invoke('browser:navControl', action),
    takeover: () => ipcRenderer.invoke('browser:takeover'),
    resumeAgent: () => ipcRenderer.invoke('browser:resumeAgent'),
    stopAgent: () => ipcRenderer.invoke('browser:stopAgent'),
    clearStopLock: () => ipcRenderer.invoke('browser:clearStopLock'),
    resolveUrlApproval: (params: { approvalId: string; decision: 'allow_once' | 'allow_host' | 'deny' }) =>
        ipcRenderer.invoke('browser:resolveUrlApproval', params),
    captureScreenshot: (params?: { title?: string; sessionId?: string; workspaceRoot?: string | null }) =>
        ipcRenderer.invoke('browser:captureScreenshot', params),
    recordingStart: (params?: { sessionId?: string; workspaceRoot?: string | null }) =>
        ipcRenderer.invoke('browser:recordingStart', params),
    recordingStop: (title?: string) => ipcRenderer.invoke('browser:recordingStop', title),
    executeTool: (params: { toolName: string; args?: Record<string, any> }) =>
        ipcRenderer.invoke('browser:executeTool', params),
    getMcpInfo: () => ipcRenderer.invoke('browser:getMcpInfo'),
    onEvent: (cb: (ev: any) => void): (() => void) => {
        const handler = (_: any, ev: any) => cb(ev)
        ipcRenderer.on('browser:event', handler)
        return () => ipcRenderer.removeListener('browser:event', handler)
    },
}

// Phase G: Lifecycle Hooks, Plugin Registry & Recurring Scheduler APIs
const hooksAPI = {
    list: (workspaceRoot?: string | null) => ipcRenderer.invoke('hooks:list', workspaceRoot),
    save: (params: any) => ipcRenderer.invoke('hooks:save', params),
    toggle: (params: { id: string; enabled: boolean; workspaceRoot?: string | null }) =>
        ipcRenderer.invoke('hooks:toggle', params),
    delete: (params: { id: string; workspaceRoot?: string | null }) =>
        ipcRenderer.invoke('hooks:delete', params),
    exportJson: (params: { scope: 'global' | 'workspace'; workspaceRoot?: string | null }) =>
        ipcRenderer.invoke('hooks:exportJson', params),
    importJson: (params: { rawJson: string; scope: 'global' | 'workspace'; workspaceRoot?: string | null }) =>
        ipcRenderer.invoke('hooks:importJson', params),
    history: (limit?: number) => ipcRenderer.invoke('hooks:history', limit),
    testPreTool: (params: { tool: string; args?: Record<string, any>; workspaceRoot?: string | null }) =>
        ipcRenderer.invoke('hooks:testPreTool', params),
}

const pluginsAPI = {
    catalog: () => ipcRenderer.invoke('plugins:catalog'),
    verify: (manifest: any) => ipcRenderer.invoke('plugins:verify', manifest),
    install: (params: any) => ipcRenderer.invoke('plugins:install', params),
    toggle: (params: { id: string; enabled: boolean; workspaceRoot?: string | null }) =>
        ipcRenderer.invoke('plugins:toggle', params),
    uninstall: (params: { id: string; workspaceRoot?: string | null }) =>
        ipcRenderer.invoke('plugins:uninstall', params),
    installMcpFromRegistry: (params: any) =>
        ipcRenderer.invoke('plugins:installMcpFromRegistry', params),
}

const schedulerAPI = {
    list: () => ipcRenderer.invoke('scheduler:list'),
    save: (params: any) => ipcRenderer.invoke('scheduler:save', params),
    toggle: (params: { id: string; enabled: boolean }) => ipcRenderer.invoke('scheduler:toggle', params),
    delete: (id: string) => ipcRenderer.invoke('scheduler:delete', id),
    runNow: (id: string) => ipcRenderer.invoke('scheduler:runNow', id),
    onEvent: (cb: (ev: any) => void): (() => void) => {
        const handler = (_: any, ev: any) => cb(ev)
        ipcRenderer.on('scheduler:event', handler)
        return () => ipcRenderer.removeListener('scheduler:event', handler)
    },
}

const remoteAPI = {
    getStatus: () => ipcRenderer.invoke('remote:getStatus'),
    start: (opts?: { host?: '127.0.0.1' | '0.0.0.0'; port?: number }) => ipcRenderer.invoke('remote:start', opts),
    stop: () => ipcRenderer.invoke('remote:stop'),
    createPairingCode: (opts?: { ttlMs?: number; host?: '127.0.0.1' | '0.0.0.0'; port?: number }) =>
        ipcRenderer.invoke('remote:createPairingCode', opts),
    listDevices: () => ipcRenderer.invoke('remote:listDevices'),
    revokeDevice: (deviceId: string) => ipcRenderer.invoke('remote:revokeDevice', deviceId),
    revokeAll: () => ipcRenderer.invoke('remote:revokeAll'),
    pushEvent: (params: { runId?: string; event: Record<string, any> }) => ipcRenderer.invoke('remote:pushEvent', params),
    completeRun: (params: { runId: string; ok: boolean; summary?: string; error?: string; aborted?: boolean }) =>
        ipcRenderer.invoke('remote:completeRun', params),
    registerApproval: (approval: {
        approvalId: string;
        runId?: string;
        command: string;
        cwd?: string;
        reason?: string;
    }) => ipcRenderer.invoke('remote:registerApproval', approval),
    clearApproval: (approvalId: string) => ipcRenderer.invoke('remote:clearApproval', approvalId),
    onEvent: (cb: (ev: any) => void) => {
        const listener = (_event: any, payload: any) => cb(payload);
        ipcRenderer.on('remote:event', listener);
        return () => ipcRenderer.removeListener('remote:event', listener);
    },
}

const migrationAPI = {
    scan: (workspaceRoot?: string | null) => ipcRenderer.invoke('migration:scan', workspaceRoot),
    apply: (params: { workspaceRoot?: string | null; itemIds: string[]; scopeOverride?: 'global' | 'workspace' }) =>
        ipcRenderer.invoke('migration:apply', params),
}

// Window control API (for custom title bar)
const windowAPI = {
    minimize: (): Promise<void> => ipcRenderer.invoke('window:minimize'),
    maximize: (): Promise<void> => ipcRenderer.invoke('window:maximize'),
    toggleMaximize: (): Promise<void> => ipcRenderer.invoke('window:maximize'),
    toggleFullScreen: (): Promise<void> => ipcRenderer.invoke('window:toggleFullScreen'),
    close: (): Promise<void> => ipcRenderer.invoke('window:close'),
    getState: (): Promise<{ isMaximized: boolean; isFullScreen: boolean }> => ipcRenderer.invoke('window:getState'),
    onState: (cb: (state: { isMaximized: boolean; isFullScreen: boolean }) => void): (() => void) => {
        const handler = (_: any, state: { isMaximized: boolean; isFullScreen: boolean }) => cb(state)
        ipcRenderer.on('window:state', handler)
        return () => {
            ipcRenderer.removeListener('window:state', handler)
        }
    },
    openDetachedEditor: (params: {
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
    }): Promise<{ ok: boolean; windowId?: string; error?: string }> =>
        ipcRenderer.invoke('window:openDetachedEditor', params),
    getDetachedPayload: (windowId: string): Promise<any> =>
        ipcRenderer.invoke('window:getDetachedPayload', windowId),
    notifyDetachedSaved: (filePath: string, content: string): Promise<{ ok: boolean }> =>
        ipcRenderer.invoke('window:notifyDetachedSaved', { filePath, content }),
    onDetachedSaved: (cb: (payload: { filePath: string; content: string }) => void): (() => void) => {
        const handler = (_: any, payload: { filePath: string; content: string }) => cb(payload)
        ipcRenderer.on('window:detachedSaved', handler)
        return () => {
            ipcRenderer.removeListener('window:detachedSaved', handler)
        }
    },
}

// Menu API
const menuAPI = {
    onNewFile: (cb: () => void): void => { ipcRenderer.on('menu:newFile', () => cb()) },
    onOpenFolder: (cb: (path: string) => void): void => { ipcRenderer.on('menu:openFolder', (_, p: string) => cb(p)) },
    onSave: (cb: () => void): void => { ipcRenderer.on('menu:save', () => cb()) },
    onToggleCodeEditor: (cb: () => void): void => { ipcRenderer.on('menu:toggleCodeEditor', () => cb()) },
    onToggleTerminal: (cb: () => void): void => { ipcRenderer.on('menu:toggleTerminal', () => cb()) },
    onNewTerminal: (cb: (shell?: string) => void): void => { ipcRenderer.on('menu:newTerminal', (_, s?: string) => cb(s)) }
}

// Expose APIs to renderer
if (process.contextIsolated) {
    try {
        contextBridge.exposeInMainWorld('terminalAPI', terminalAPI)
        contextBridge.exposeInMainWorld('api', {
            win: windowAPI,
            terminal: terminalAPI,
            fs: fsAPI,
            git: gitAPI,
            tasks: tasksAPI,
            extensions: extensionsAPI,
            workspace: workspaceAPI,
            agent: agentAPI,
            system: systemAPI,
            opencode: opencodeAPI,
            menu: menuAPI,
            lsp: lspAPI,
            debug: debugAPI,
            testing: testingAPI,
            context: contextAPI,
            mcp: mcpAPI,
            acp: acpAPI,
            artifacts: artifactsAPI,
            security: securityAPI,
            browser: browserAPI,
            hooks: hooksAPI,
            plugins: pluginsAPI,
            scheduler: schedulerAPI,
            remote: remoteAPI,
            migration: migrationAPI,
        })
        contextBridge.exposeInMainWorld('electronAPI', {
            terminal: terminalAPI,
            fs: fsAPI,
            git: gitAPI,
            tasks: tasksAPI,
            extensions: extensionsAPI,
            workspace: workspaceAPI,
            agent: agentAPI,
            system: systemAPI,
            opencode: opencodeAPI,
            menu: menuAPI,
            lsp: lspAPI,
            debug: debugAPI,
            testing: testingAPI,
            context: contextAPI,
            mcp: mcpAPI,
            acp: acpAPI,
            artifacts: artifactsAPI,
            security: securityAPI,
            browser: browserAPI,
            hooks: hooksAPI,
            plugins: pluginsAPI,
            scheduler: schedulerAPI,
            remote: remoteAPI,
            migration: migrationAPI,
            window: windowAPI,
            win: windowAPI,
            clipboard: {
                writeText: (text: string) => clipboard.writeText(text),
            },
        })
    } catch (error) {
        console.error(error)
    }
} else {
    // @ts-ignore
    window.terminalAPI = terminalAPI
    // @ts-ignore
    window.api = { win: windowAPI, terminal: terminalAPI, fs: fsAPI, git: gitAPI, tasks: tasksAPI, extensions: extensionsAPI, workspace: workspaceAPI, agent: agentAPI, system: systemAPI, opencode: opencodeAPI, menu: menuAPI, lsp: lspAPI, debug: debugAPI, testing: testingAPI, context: contextAPI, mcp: mcpAPI, acp: acpAPI, artifacts: artifactsAPI, security: securityAPI, browser: browserAPI, hooks: hooksAPI, plugins: pluginsAPI, scheduler: schedulerAPI, remote: remoteAPI, migration: migrationAPI }
    // @ts-ignore
    window.electronAPI = { terminal: terminalAPI, fs: fsAPI, git: gitAPI, tasks: tasksAPI, extensions: extensionsAPI, workspace: workspaceAPI, agent: agentAPI, system: systemAPI, opencode: opencodeAPI, menu: menuAPI, lsp: lspAPI, debug: debugAPI, testing: testingAPI, context: contextAPI, mcp: mcpAPI, acp: acpAPI, artifacts: artifactsAPI, security: securityAPI, browser: browserAPI, hooks: hooksAPI, plugins: pluginsAPI, scheduler: schedulerAPI, remote: remoteAPI, migration: migrationAPI, window: windowAPI, win: windowAPI, clipboard: { writeText: (text: string) => clipboard.writeText(text) } }
}
