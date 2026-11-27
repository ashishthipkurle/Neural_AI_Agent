import { ElectronAPI } from '../types/electron'

// Detect if we are running in Electron
const isElectron = typeof window !== 'undefined' && (window as any).electronAPI !== undefined

// Mock API for Web (to be implemented fully later or effectively no-op for now)
const webAPI: Partial<ElectronAPI> = {
    terminal: {
        create: async () => { console.warn('Terminal not supported on web yet'); return '' },
        getAvailableShells: async () => [
            { id: 'powershell', name: 'PowerShell', path: 'powershell.exe' },
            { id: 'cmd', name: 'Command Prompt', path: 'cmd.exe' }
        ],
        input: async () => { console.log('Terminal input not supported') },
        resize: async () => { },
        kill: async () => { },
        list: async () => [],
        onData: () => () => { },
        onExit: () => () => { }
    },
    fs: {
        openFolder: async () => null,
        listDir: async () => [],
        listFilesRecursive: async () => [],
        readFile: async () => '',
        writeFile: async () => { },
        createFile: async () => { },
        createFolder: async () => { },
        rename: async () => { },
        delete: async () => true,
        reveal: async () => { },
        exists: async () => false,
        readDir: async () => [],
        searchWorkspace: async () => [],
        replaceInFile: async () => 0,
        replaceAll: async () => ({ filesModified: 0, totalReplacements: 0 })
    },
    git: {
        status: async () => ({ isRepo: false, branch: '', ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [] }),
        init: async () => ({ success: true, branch: 'master' }),
        diff: async () => ({ diff: '', original: '', modified: '' }),
        stage: async () => ({ success: true }),
        stageAll: async () => ({ success: true }),
        unstage: async () => ({ success: true }),
        unstageAll: async () => ({ success: true }),
        discard: async () => ({ success: true }),
        commit: async () => ({ success: true }),
        branches: async () => ({ current: 'main', local: ['main'], remote: [] }),
        checkout: async () => ({ success: true }),
        createBranch: async () => ({ success: true }),
        sync: async () => ({ success: true }),
        log: async () => ({ commits: [] }),
        commitDetails: async () => ({ files: [] })
    },
    tasks: {
        detect: async () => [
            { id: 'npm:build', name: 'npm run build', command: 'npm run build', source: 'npm' },
            { id: 'npm:dev', name: 'npm run dev', command: 'npm run dev', source: 'npm' },
            { id: 'npm:test', name: 'npm run test', command: 'npm run test', source: 'npm' }
        ]
    },
    extensions: {
        list: async () => [],
        search: async () => [],
        install: async () => ({ success: true }),
        uninstall: async () => ({ success: true }),
        toggle: async () => ({ success: true }),
        getTheme: async () => null
    },
    workspace: {
        getDiagnostics: async () => ({
            activeRoot: null,
            workspaceId: null,
            indexStatus: { state: 'uninitialized' as const, fileCount: 0 },
            watcherStatus: { active: false, watchedPath: null },
            sandboxRoots: [],
            agentBoundRoot: null,
            gitRoot: null,
            terminalCwds: [],
            lastIpcErrors: [],
            buildStamp: { commit: '557059e', builtAt: new Date().toISOString() }
        }),
        getBuildStamp: async () => ({ commit: '557059e', builtAt: new Date().toISOString() }),
        detectProject: async (root: string) => ({
            rootPath: root,
            projectName: root.split(/[\\/]/).pop() || 'Workspace',
            projectTypes: [],
            summary: 'General project',
            greeting: `Opened ${root.split(/[\\/]/).pop() || 'Workspace'}`,
            fileCount: 0,
            hasFlutter: false,
            hasNodeElectron: false,
            hasAndroid: false,
            hasBatchScripts: false
        }),
        compareWithDisk: async () => ({ identical: true, diskCount: 0, explorerCount: 0, discrepancies: [] }),
        setActiveRoot: async () => ({ success: true, workspaceId: null }),
        onIpcLog: () => () => { }
    },
    agent: {
        sendCommand: async () => { },
        onResponse: () => { },
        onSync: () => () => { },
        cancel: () => { }
    },
    system: {
        runCommand: async () => ({ approved: false, error: 'Not supported' }),
        openApp: async () => ({ approved: false }),
        openUrl: async (url) => { window.open(url, '_blank') }
    },
    menu: {
        onNewFile: () => { },
        onOpenFolder: () => { },
        onSave: () => { },
        onToggleCodeEditor: () => { },
        onToggleTerminal: () => { },
        onNewTerminal: () => { }
    },
    window: {
        minimize: async () => { },
        maximize: async () => { },
        toggleMaximize: async () => { },
        toggleFullScreen: async () => { },
        close: async () => { },
        getState: async () => ({ isMaximized: false, isFullScreen: false }),
        onState: () => () => { }
    }
}

// Export the API
export const api = isElectron ? (window as any).electronAPI as ElectronAPI : webAPI as ElectronAPI
