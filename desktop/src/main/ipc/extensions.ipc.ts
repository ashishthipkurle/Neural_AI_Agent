import { IpcMain } from 'electron'
import fs from 'fs'
import path from 'path'
import os from 'os'

export interface ExtensionManifest {
    name: string
    displayName?: string
    publisher: string
    version: string
    description?: string
    icon?: string
    engines?: { neural?: string; vscode?: string }
    main?: string
    activationEvents?: string[]
    contributes?: {
        commands?: Array<{ command: string; title: string; category?: string }>
        themes?: Array<{ label: string; uiTheme: string; path: string }>
        snippets?: Array<{ language: string; path: string }>
        languages?: Array<{ id: string; extensions: string[]; aliases?: string[] }>
    }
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
    contributes?: ExtensionManifest['contributes']
}

/**
 * Pure validator for VS Code-style extension package.json
 */
export function validateExtensionManifest(data: any): ExtensionManifest | null {
    if (!data || typeof data !== 'object') return null
    if (!data.name || typeof data.name !== 'string') return null
    if (!data.publisher || typeof data.publisher !== 'string') return null
    if (!data.version || typeof data.version !== 'string') return null

    return {
        name: data.name,
        displayName: data.displayName || data.name,
        publisher: data.publisher,
        version: data.version,
        description: data.description || '',
        icon: data.icon,
        engines: data.engines,
        main: data.main,
        activationEvents: Array.isArray(data.activationEvents) ? data.activationEvents : [],
        contributes: data.contributes || {}
    }
}

/**
 * Built-in and verified marketplace registry
 */
export const MARKETPLACE_EXTENSIONS: ExtensionItem[] = [
    {
        id: 'neural.theme-obsidian',
        name: 'theme-obsidian-pro',
        displayName: 'Obsidian Pro Theme',
        publisher: 'Neural AI',
        version: '1.4.0',
        description: 'Sleek dark and translucent glass color theme engineered for deep focus and AI pairing.',
        icon: 'Palette',
        installed: true,
        enabled: true,
        downloads: 84200,
        rating: 4.9,
        category: 'Themes',
        contributes: {
            themes: [
                { label: 'Neural Light', uiTheme: 'vs', path: './themes/neural-light.json' },
                { label: 'Neural Dark', uiTheme: 'vs-dark', path: './themes/neural-dark.json' }
            ]
        }
    },
    {
        id: 'esbenp.prettier-vscode',
        name: 'prettier-vscode',
        displayName: 'Prettier - Code Formatter',
        publisher: 'Prettier',
        version: '10.4.0',
        description: 'Code formatter using prettier for JavaScript, TypeScript, CSS, HTML, JSON, and Markdown.',
        icon: 'Code2',
        installed: true,
        enabled: true,
        downloads: 41200000,
        rating: 4.8,
        category: 'Formatters',
        contributes: {
            commands: [
                { command: 'prettier.formatDocument', title: 'Format Document (Prettier)', category: 'Prettier' }
            ]
        }
    },
    {
        id: 'dbaeumer.vscode-eslint',
        name: 'vscode-eslint',
        displayName: 'ESLint',
        publisher: 'Microsoft',
        version: '3.0.12',
        description: 'Integrates ESLint JavaScript and TypeScript linting into the editor with autofix support.',
        icon: 'CheckCircle2',
        installed: true,
        enabled: true,
        downloads: 32500000,
        rating: 4.7,
        category: 'Linters',
        contributes: {
            commands: [
                { command: 'eslint.executeAutofix', title: 'Fix All Auto-fixable Problems', category: 'ESLint' }
            ]
        }
    },
    {
        id: 'bradlc.vscode-tailwindcss',
        name: 'vscode-tailwindcss',
        displayName: 'Tailwind CSS IntelliSense',
        publisher: 'Tailwind Labs',
        version: '0.14.3',
        description: 'Intelligent Tailwind CSS tooling for autocompletion, syntax highlighting, and class sorting.',
        icon: 'Sparkles',
        installed: true,
        enabled: true,
        downloads: 14800000,
        rating: 4.9,
        category: 'Linters'
    },
    {
        id: 'eamodio.gitlens',
        name: 'gitlens',
        displayName: 'GitLens — Git supercharged',
        publisher: 'GitKraken',
        version: '15.8.0',
        description: 'Supercharge Git with blame annotations, code authorship history, and repository comparisons.',
        icon: 'GitBranch',
        installed: false,
        enabled: false,
        downloads: 29800000,
        rating: 4.8,
        category: 'Source Control',
        contributes: {
            commands: [
                { command: 'gitlens.toggleFileBlame', title: 'Toggle File Blame Annotations', category: 'GitLens' },
                { command: 'gitlens.showCommitDetails', title: 'Show Commit Details View', category: 'GitLens' }
            ]
        }
    },
    {
        id: 'ms-python.python',
        name: 'python',
        displayName: 'Python Language Support',
        publisher: 'Microsoft',
        version: '2024.24.0',
        description: 'Rich support for Python with linting, debugging, code navigation, and virtual environment discovery.',
        icon: 'Terminal',
        installed: true,
        enabled: true,
        downloads: 120000000,
        rating: 4.6,
        category: 'Languages',
        contributes: {
            commands: [
                { command: 'python.execInTerminal', title: 'Run Python File in Terminal', category: 'Python' }
            ]
        }
    },
    {
        id: 'rangav.vscode-thunder-client',
        name: 'vscode-thunder-client',
        displayName: 'Thunder Client',
        publisher: 'Thunder Client',
        version: '2.32.0',
        description: 'Lightweight, fast REST API client for testing endpoints and GraphQL queries inside the IDE.',
        icon: 'Zap',
        installed: false,
        enabled: false,
        downloads: 5400000,
        rating: 4.7,
        category: 'API Testing',
        contributes: {
            commands: [
                { command: 'thunder-client.open', title: 'Open Thunder Client Request Runner', category: 'Thunder Client' }
            ]
        }
    },
    {
        id: 'ritwickdey.liveserver',
        name: 'liveserver',
        displayName: 'Live Server',
        publisher: 'Ritwick Dey',
        version: '5.7.9',
        description: 'Launch a local development server with live reload feature for static and dynamic pages.',
        icon: 'Radio',
        installed: false,
        enabled: false,
        downloads: 48000000,
        rating: 4.5,
        category: 'Web',
        contributes: {
            commands: [
                { command: 'liveServer.goLive', title: 'Go Live (Start Server)', category: 'Live Server' },
                { command: 'liveServer.goOffline', title: 'Stop Live Server', category: 'Live Server' }
            ]
        }
    }
]

function getExtensionsStoragePath(): string {
    const neuralHome = path.join(os.homedir(), '.neural')
    if (!fs.existsSync(neuralHome)) {
        try { fs.mkdirSync(neuralHome, { recursive: true }) } catch { /* ignore */ }
    }
    return path.join(neuralHome, 'extensions.json')
}

function loadPersistedExtensionsState(): Record<string, { installed: boolean; enabled: boolean }> {
    try {
        const filePath = getExtensionsStoragePath()
        if (fs.existsSync(filePath)) {
            const raw = fs.readFileSync(filePath, 'utf-8')
            return JSON.parse(raw)
        }
    } catch {
        // Fallback
    }
    return {}
}

function savePersistedExtensionsState(state: Record<string, { installed: boolean; enabled: boolean }>): void {
    try {
        const filePath = getExtensionsStoragePath()
        fs.writeFileSync(filePath, JSON.stringify(state, null, 2), 'utf-8')
    } catch (err) {
        console.error('Failed to save extensions state:', err)
    }
}

export function registerExtensionsHandlers(ipcMain: IpcMain): void {
    // List all extensions (merges registry with persisted state & local extensions folder)
    ipcMain.handle('extensions:list', async (_, workspaceRoot?: string): Promise<ExtensionItem[]> => {
        const savedState = loadPersistedExtensionsState()
        const items = MARKETPLACE_EXTENSIONS.map(ext => {
            const saved = savedState[ext.id]
            if (saved) {
                return { ...ext, installed: saved.installed, enabled: saved.enabled }
            }
            return ext
        })

        // Check if workspace has .neural/extensions or .vscode/extensions
        if (workspaceRoot && fs.existsSync(workspaceRoot)) {
            const localExtDir = path.join(workspaceRoot, '.neural', 'extensions')
            if (fs.existsSync(localExtDir)) {
                try {
                    const entries = await fs.promises.readdir(localExtDir, { withFileTypes: true })
                    for (const entry of entries) {
                        if (entry.isDirectory()) {
                            const manifestPath = path.join(localExtDir, entry.name, 'package.json')
                            if (fs.existsSync(manifestPath)) {
                                const raw = await fs.promises.readFile(manifestPath, 'utf-8')
                                const manifest = validateExtensionManifest(JSON.parse(raw))
                                if (manifest) {
                                    const extId = `${manifest.publisher}.${manifest.name}`
                                    const saved = savedState[extId]
                                    items.push({
                                        id: extId,
                                        name: manifest.name,
                                        displayName: manifest.displayName || manifest.name,
                                        publisher: manifest.publisher,
                                        version: manifest.version,
                                        description: manifest.description || 'Workspace extension',
                                        icon: 'Package',
                                        installed: true,
                                        enabled: saved ? saved.enabled : true,
                                        downloads: 1,
                                        rating: 5.0,
                                        category: 'Workspace',
                                        contributes: manifest.contributes
                                    })
                                }
                            }
                        }
                    }
                } catch (err) {
                    console.error('Error scanning local extensions:', err)
                }
            }
        }

        return items
    })

    // Install extension
    ipcMain.handle('extensions:install', async (_, extensionId: string): Promise<{ success: boolean }> => {
        const state = loadPersistedExtensionsState()
        state[extensionId] = { installed: true, enabled: true }
        savePersistedExtensionsState(state)
        return { success: true }
    })

    // Uninstall extension
    ipcMain.handle('extensions:uninstall', async (_, extensionId: string): Promise<{ success: boolean }> => {
        const state = loadPersistedExtensionsState()
        state[extensionId] = { installed: false, enabled: false }
        savePersistedExtensionsState(state)
        return { success: true }
    })

    // Enable / disable extension
    ipcMain.handle('extensions:toggle', async (_, { extensionId, enabled }: { extensionId: string; enabled: boolean }): Promise<{ success: boolean }> => {
        const state = loadPersistedExtensionsState()
        const currentInstalled = state[extensionId]?.installed ?? true
        state[extensionId] = { installed: currentInstalled, enabled }
        savePersistedExtensionsState(state)
        return { success: true }
    })
}
