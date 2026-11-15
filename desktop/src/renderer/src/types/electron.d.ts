export interface WindowApiWin {
    minimize: () => Promise<void>
    maximize: () => Promise<void>
    toggleMaximize: () => Promise<void>
    toggleFullScreen: () => Promise<void>
    close: () => Promise<void>
    getState: () => Promise<{ isMaximized: boolean; isFullScreen: boolean }>
    onState: (cb: (state: { isMaximized: boolean; isFullScreen: boolean }) => void) => () => void
}

export interface ElectronAPI {
    terminal: {
        create: (data: { id: string; cwd: string; shell: 'powershell' | 'cmd' }) => Promise<any>
        input: (data: { id: string; data: string }) => Promise<any>
        resize: (data: { id: string; cols: number; rows: number }) => Promise<any>
        kill: (id: string) => Promise<any>
        list: () => Promise<string[]>
        onData: (id: string, callback: (data: string) => void) => () => void
        onExit: (id: string, callback: (code: number) => void) => () => void
    }
    fs: {
        openFolder: () => Promise<string | null>
        listDir: (dirPath: string) => Promise<Array<{ name: string; path: string; type: 'file' | 'directory' }>>
        listFilesRecursive: (rootPath: string, maxDepth?: number) => Promise<Array<{ name: string; relativePath: string; absolutePath: string; isDirectory: boolean }>>
        readFile: (filePath: string) => Promise<string>
        writeFile: (filePath: string, content: string) => Promise<void>
        createFile: (filePath: string, initialContent?: string) => Promise<void>
        createFolder: (dirPath: string) => Promise<void>
        rename: (oldPath: string, newPath: string) => Promise<void>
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
    agent: {
        sendCommand: (text: string, context?: string) => Promise<void>
        onResponse: (callback: (chunk: string, done: boolean) => void) => void
        onSync: (callback: (data: any) => void) => (() => void)
        cancel: () => void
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
}

declare global {
    interface Window {
        electronAPI: ElectronAPI
        api?: {
            win: WindowApiWin
            terminal: ElectronAPI['terminal']
            fs: ElectronAPI['fs']
            agent: ElectronAPI['agent']
            system: ElectronAPI['system']
            menu: ElectronAPI['menu']
        }
    }
}
