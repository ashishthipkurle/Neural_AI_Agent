export interface WindowApiWin {
    minimize: () => Promise<void>
    maximize: () => Promise<void>
    toggleMaximize: () => Promise<void>
    toggleFullScreen: () => Promise<void>
    close: () => Promise<void>
    getState: () => Promise<{ isMaximized: boolean; isFullScreen: boolean }>
    onState: (cb: (state: { isMaximized: boolean; isFullScreen: boolean }) => void) => () => void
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

export interface ElectronAPI {
    terminal: {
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
    }
    tasks?: {
        detect: (rootPath: string) => Promise<DetectedTask[]>
    }
    extensions?: {
        list: (workspaceRoot?: string) => Promise<ExtensionItem[]>
        search?: (query: string) => Promise<ExtensionItem[]>
        install: (extensionId: string | Partial<ExtensionItem>) => Promise<{ success: boolean; manifest?: any }>
        uninstall: (extensionId: string) => Promise<{ success: boolean }>
        toggle: (params: { extensionId: string; enabled: boolean }) => Promise<{ success: boolean }>
        getTheme?: (params: { extensionId: string; themePath: string }) => Promise<any>
    }
    workspace?: {
        getDiagnostics: () => Promise<WorkspaceDiagnosticState>
        getBuildStamp?: () => Promise<{ commit: string; builtAt: string }>
        detectProject?: (rootPath: string) => Promise<any>
        compareWithDisk?: (params: { rootPath: string; explorerPaths: string[] }) => Promise<any>
        setActiveRoot: (rootPath: string | null) => Promise<{ success: boolean; workspaceId: string | null }>
        onIpcLog?: (callback: (record: any) => void) => (() => void)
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
            menu: ElectronAPI['menu']
        }
    }
}
