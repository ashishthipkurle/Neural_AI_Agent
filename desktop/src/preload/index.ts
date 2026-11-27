import { contextBridge, ipcRenderer, clipboard } from 'electron'

// Terminal API - VS Code-grade terminal with tabs & shells
const terminalAPI = {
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
        ipcRenderer.invoke('git:commitDetails', params)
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
    setOverlayMotion: (motion: 'reduced' | 'normal' | boolean): void => ipcRenderer.send('overlay:setMotion', motion)
}

// Tasks API
const tasksAPI = {
    detect: (rootPath: string) =>
        ipcRenderer.invoke('tasks:detect', rootPath)
}

// Extensions API
const extensionsAPI = {
    list: (workspaceRoot?: string) =>
        ipcRenderer.invoke('extensions:list', workspaceRoot),
    search: (query: string) =>
        ipcRenderer.invoke('extensions:search', query),
    install: (extensionId: string) =>
        ipcRenderer.invoke('extensions:install', extensionId),
    uninstall: (extensionId: string) =>
        ipcRenderer.invoke('extensions:uninstall', extensionId),
    toggle: (params: { extensionId: string; enabled: boolean }) =>
        ipcRenderer.invoke('extensions:toggle', params),
    getTheme: (params: { extensionId: string; themePath: string }) =>
        ipcRenderer.invoke('extensions:getTheme', params)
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
    setActiveRoot: (rootPath: string | null) =>
        ipcRenderer.invoke('workspace:setActiveRoot', rootPath),
    onIpcLog: (callback: (record: any) => void): (() => void) => {
        const handler = (_: any, record: any) => callback(record)
        ipcRenderer.on('workspace:ipcLog', handler)
        return () => ipcRenderer.removeListener('workspace:ipcLog', handler)
    }
}

// System API
const systemAPI = {
    runCommand: (cmd: string): Promise<{ approved: boolean; output?: string; error?: string }> =>
        ipcRenderer.invoke('system:runCommand', cmd),
    openApp: (appName: string): Promise<{ approved: boolean }> =>
        ipcRenderer.invoke('system:openApp', appName),
    openUrl: (url: string): Promise<void> =>
        ipcRenderer.invoke('system:openUrl', url)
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
    }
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
            menu: menuAPI,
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
            menu: menuAPI,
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
    window.api = { win: windowAPI, terminal: terminalAPI, fs: fsAPI, git: gitAPI, tasks: tasksAPI, extensions: extensionsAPI, workspace: workspaceAPI, agent: agentAPI, system: systemAPI, menu: menuAPI }
    // @ts-ignore
    window.electronAPI = { terminal: terminalAPI, fs: fsAPI, git: gitAPI, tasks: tasksAPI, extensions: extensionsAPI, workspace: workspaceAPI, agent: agentAPI, system: systemAPI, menu: menuAPI, window: windowAPI, win: windowAPI, clipboard: { writeText: (text: string) => clipboard.writeText(text) } }
}
