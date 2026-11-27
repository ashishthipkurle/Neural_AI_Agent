import { IpcMain } from 'electron'
import { execFile } from 'child_process'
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

export interface PersistedExtensionData {
    installed: boolean
    enabled: boolean
    meta?: Partial<ExtensionItem>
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
 * Built-in and verified marketplace registry (with offline fallbacks)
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
    },
    // Top Graph Marketplace Extensions from Open VSX
    {
        id: 'PranayDas.codelens-graph',
        name: 'codelens-graph',
        displayName: 'CodeLens Graph',
        publisher: 'PranayDev',
        version: '0.4.0',
        description: 'Builds a live knowledge graph of your codebase so AI agents understand everything before acting.',
        icon: 'GitBranch',
        installed: false,
        enabled: false,
        downloads: 3733,
        rating: 4.9,
        category: 'Knowledge Graph'
    },
    {
        id: 'leoustc.agent-graph',
        name: 'agent-graph',
        displayName: 'Agent Graph',
        publisher: 'leoustc',
        version: '0.3.4',
        description: 'Chat with a Manager Agent to design, coordinate, and observe multi-agent engineering workflows.',
        icon: 'Sparkles',
        installed: false,
        enabled: false,
        downloads: 4544,
        rating: 4.8,
        category: 'AI Agents'
    },
    {
        id: 'ToppyMicroServices.beads-git-graph',
        name: 'beads-git-graph',
        displayName: 'Beads Git Graph',
        publisher: 'ToppyMicroServices',
        version: '1.2.1',
        description: 'Local tasks, dependencies, AI work, and Git history represented visually in your editor.',
        icon: 'GitBranch',
        installed: false,
        enabled: false,
        downloads: 73938,
        rating: 4.9,
        category: 'Source Control'
    },
    {
        id: 'OmniaInc.alembic-graph',
        name: 'alembic-graph',
        displayName: 'Alembic Graph',
        publisher: 'OmniaInc',
        version: '0.2.0',
        description: 'Visualize and manage Alembic database migrations and dependency branches interactively.',
        icon: 'GitBranch',
        installed: false,
        enabled: false,
        downloads: 2100,
        rating: 4.7,
        category: 'Database'
    },
    {
        id: 'magic5644.graph-it-live',
        name: 'graph-it-live',
        displayName: 'Graph-It Live',
        publisher: 'magic5644',
        version: '1.0.8',
        description: 'AI-first dependency graph & code intelligence for understanding project architectures.',
        icon: 'Code2',
        installed: false,
        enabled: false,
        downloads: 54200,
        rating: 4.8,
        category: 'Architecture'
    },
    {
        id: 'session-trace.agent-graph',
        name: 'agent-graph',
        displayName: 'Agent Graph',
        publisher: 'session-trace',
        version: '0.1.9',
        description: 'Live state-transition graph of agent interactions, tasks, and tool executions.',
        icon: 'Zap',
        installed: false,
        enabled: false,
        downloads: 1200,
        rating: 4.6,
        category: 'AI Agents'
    },
    {
        id: 'asispts.neo-git-graph',
        name: 'neo-git-graph',
        displayName: '(neo) Git Graph',
        publisher: 'asispts',
        version: '1.30.2',
        description: 'An MIT-licensed fork of Git Graph with visual history graph and repository tree visualization.',
        icon: 'GitBranch',
        installed: false,
        enabled: false,
        downloads: 3400,
        rating: 4.8,
        category: 'Source Control'
    },
    {
        id: 'mhutchie.git-graph',
        name: 'git-graph',
        displayName: 'Git Graph',
        publisher: 'mhutchie',
        version: '1.30.0',
        description: 'View a Git Graph of your repository, and easily perform Git actions directly from the graph.',
        icon: 'GitBranch',
        installed: false,
        enabled: false,
        downloads: 3820000,
        rating: 4.9,
        category: 'Source Control'
    },
    {
        id: 'drnev.atlas-graph',
        name: 'atlas-graph',
        displayName: 'Atlas Graph',
        publisher: 'drnev',
        version: '0.5.1',
        description: 'Visualize and navigate the code graph and symbol references across complex repositories.',
        icon: 'Code2',
        installed: false,
        enabled: false,
        downloads: 338,
        rating: 4.5,
        category: 'Navigation'
    },
    {
        id: 'saramorillon.terraform-graph',
        name: 'terraform-graph',
        displayName: 'Terraform Graph',
        publisher: 'saramorillon',
        version: '0.3.1',
        description: 'Visual representation of a Terraform plan, state, and resource dependency graph.',
        icon: 'Package',
        installed: false,
        enabled: false,
        downloads: 1100,
        rating: 4.6,
        category: 'DevOps'
    },
    {
        id: 'nekum.fork-graph',
        name: 'fork-graph',
        displayName: 'Fork Graph',
        publisher: 'nekum',
        version: '0.8.2',
        description: 'Visualize agent session fork genealogy, prompt branches, and experiment trees.',
        icon: 'GitBranch',
        installed: false,
        enabled: false,
        downloads: 18200,
        rating: 4.7,
        category: 'AI Agents'
    },
    {
        id: 'neophack.git-graph-rust',
        name: 'git-graph-rust',
        displayName: 'Git Graph (Rust)',
        publisher: 'neophack',
        version: '0.4.5',
        description: 'A fast Git graph view powered by an in-process Rust graph layout engine.',
        icon: 'GitBranch',
        installed: false,
        enabled: false,
        downloads: 18500,
        rating: 4.9,
        category: 'Source Control'
    },
    {
        id: 'KiberonLabs.behave-graph',
        name: 'behave-graph',
        displayName: 'Behave Graph',
        publisher: 'Kiberon Labs',
        version: '0.1.4',
        description: 'Run behave graphs locally in VS Code with interactive node execution graphs.',
        icon: 'Zap',
        installed: false,
        enabled: false,
        downloads: 751,
        rating: 4.5,
        category: 'Execution'
    }
]

// In-memory Open VSX search cache
const searchCache = new Map<string, { timestamp: number; items: ExtensionItem[] }>()
const CACHE_TTL_MS = 5 * 60 * 1000 // 5 minutes

function getExtensionsStoragePath(): string {
    const neuralHome = path.join(os.homedir(), '.neural')
    if (!fs.existsSync(neuralHome)) {
        try { fs.mkdirSync(neuralHome, { recursive: true }) } catch { /* ignore */ }
    }
    return path.join(neuralHome, 'extensions.json')
}

function loadPersistedExtensionsState(): Record<string, PersistedExtensionData> {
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

function savePersistedExtensionsState(state: Record<string, PersistedExtensionData>): void {
    try {
        const filePath = getExtensionsStoragePath()
        fs.writeFileSync(filePath, JSON.stringify(state, null, 2), 'utf-8')
    } catch (err) {
        console.error('Failed to save extensions state:', err)
    }
}

/**
 * Live search via Open VSX Registry API
 */
export async function searchOpenVsx(query: string, size = 30): Promise<ExtensionItem[]> {
    const trimmed = query.trim().toLowerCase()
    if (!trimmed) return []

    // Check cache
    const cached = searchCache.get(trimmed)
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
        return cached.items
    }

    try {
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 7000)

        const url = `https://open-vsx.org/api/-/search?query=${encodeURIComponent(trimmed)}&size=${size}`
        const res = await fetch(url, {
            signal: controller.signal,
            headers: {
                'Accept': 'application/json',
                'User-Agent': 'Neural-IDE/1.0 (Desktop Assistant)'
            }
        })
        clearTimeout(timeout)

        if (!res.ok) {
            console.warn(`[extensions] Open VSX returned HTTP ${res.status}`)
            return []
        }

        const data: any = await res.json()
        if (!data?.extensions || !Array.isArray(data.extensions)) {
            return []
        }

        const savedState = loadPersistedExtensionsState()
        const items: ExtensionItem[] = data.extensions.map((ext: any): ExtensionItem => {
            const id = `${ext.namespace}.${ext.name}`
            const saved = savedState[id]
            const rawIcon = ext.files?.icon

            return {
                id,
                name: ext.name,
                displayName: ext.displayName || ext.name,
                publisher: ext.namespace,
                version: ext.version || '1.0.0',
                description: ext.description || 'Extension from Open VSX Marketplace',
                icon: rawIcon || 'Package',
                installed: saved?.installed ?? false,
                enabled: saved?.enabled ?? (saved?.installed ?? false),
                downloads: ext.downloadCount || 0,
                rating: typeof ext.averageReview === 'number' && ext.averageReview > 0 ? ext.averageReview : 4.8,
                category: 'Marketplace'
            }
        })

        // Cache results
        searchCache.set(trimmed, { timestamp: Date.now(), items })
        return items
    } catch (err: any) {
        console.warn(`[extensions] Open VSX query for "${query}" failed (${err.message}). Using local catalog.`)
        return []
    }
}

export function registerExtensionsHandlers(ipcMain: IpcMain): void {
    // List all extensions (merges registry with persisted state & local extensions folder)
    ipcMain.handle('extensions:list', async (_, workspaceRoot?: string): Promise<ExtensionItem[]> => {
        const savedState = loadPersistedExtensionsState()
        const seenIds = new Set<string>()
        const items: ExtensionItem[] = []

        // Add built-in extensions
        for (const ext of MARKETPLACE_EXTENSIONS) {
            const saved = savedState[ext.id]
            seenIds.add(ext.id)
            if (saved) {
                items.push({ ...ext, installed: saved.installed, enabled: saved.enabled })
            } else {
                items.push(ext)
            }
        }

        // Add any previously installed extension from Open VSX stored in state
        for (const [id, record] of Object.entries(savedState)) {
            if (!seenIds.has(id) && record.installed && record.meta) {
                seenIds.add(id)
                items.push({
                    id,
                    name: record.meta.name || id,
                    displayName: record.meta.displayName || id,
                    publisher: record.meta.publisher || 'Marketplace',
                    version: record.meta.version || '1.0.0',
                    description: record.meta.description || '',
                    icon: record.meta.icon || 'Package',
                    installed: record.installed,
                    enabled: record.enabled,
                    downloads: record.meta.downloads || 1000,
                    rating: record.meta.rating || 4.8,
                    category: record.meta.category || 'Installed'
                })
            }
        }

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
                                    if (!seenIds.has(extId)) {
                                        seenIds.add(extId)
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
                    }
                } catch (err) {
                    console.error('Error scanning local extensions:', err)
                }
            }
        }

        return items
    })

    // Search extensions dynamically from Open VSX Marketplace + local catalog
    ipcMain.handle('extensions:search', async (_, query: string): Promise<ExtensionItem[]> => {
        const trimmed = (query || '').trim().toLowerCase()
        if (!trimmed) {
            // Return base list if empty query
            const listHandler = (ipcMain as any)._invokeHandlers?.get('extensions:list')
            if (listHandler) return listHandler({}, undefined)
            return MARKETPLACE_EXTENSIONS
        }

        const savedState = loadPersistedExtensionsState()
        const seenIds = new Set<string>()
        const results: ExtensionItem[] = []

        // 1. Live query to Open VSX
        const openVsxItems = await searchOpenVsx(trimmed, 30)
        for (const item of openVsxItems) {
            seenIds.add(item.id)
            const saved = savedState[item.id]
            if (saved) {
                results.push({ ...item, installed: saved.installed, enabled: saved.enabled })
            } else {
                results.push(item)
            }
        }

        // 2. Search local / built-in marketplace catalog
        for (const ext of MARKETPLACE_EXTENSIONS) {
            if (seenIds.has(ext.id)) continue
            const matches =
                ext.name.toLowerCase().includes(trimmed) ||
                ext.displayName.toLowerCase().includes(trimmed) ||
                ext.description.toLowerCase().includes(trimmed) ||
                ext.publisher.toLowerCase().includes(trimmed) ||
                ext.category.toLowerCase().includes(trimmed)

            if (matches) {
                seenIds.add(ext.id)
                const saved = savedState[ext.id]
                results.push(saved ? { ...ext, installed: saved.installed, enabled: saved.enabled } : ext)
            }
        }

        // 3. Search previously installed custom extensions
        for (const [id, record] of Object.entries(savedState)) {
            if (seenIds.has(id)) continue
            const meta = record.meta
            if (meta) {
                const matches =
                    id.toLowerCase().includes(trimmed) ||
                    (meta.displayName && meta.displayName.toLowerCase().includes(trimmed)) ||
                    (meta.description && meta.description.toLowerCase().includes(trimmed)) ||
                    (meta.publisher && meta.publisher.toLowerCase().includes(trimmed))

                if (matches) {
                    seenIds.add(id)
                    results.push({
                        id,
                        name: meta.name || id,
                        displayName: meta.displayName || id,
                        publisher: meta.publisher || 'Marketplace',
                        version: meta.version || '1.0.0',
                        description: meta.description || '',
                        icon: meta.icon || 'Package',
                        installed: record.installed,
                        enabled: record.enabled,
                        downloads: meta.downloads || 1000,
                        rating: meta.rating || 4.8,
                        category: meta.category || 'Installed'
                    })
                }
            }
        }

        return results
    })

    // Download and extract VSIX from Open VSX registry
    async function downloadAndExtractVsix(extensionId: string): Promise<ExtensionManifest | null> {
        const parts = extensionId.split('.')
        if (parts.length < 2) return null
        const namespace = parts[0]
        const name = parts.slice(1).join('.')

        const neuralHome = path.join(os.homedir(), '.neural')
        const extDir = path.join(neuralHome, 'extensions', extensionId)
        const cacheDir = path.join(neuralHome, 'cache')
        if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true })

        try {
            // Query Open VSX for extension download URL
            const metaUrl = `https://open-vsx.org/api/${namespace}/${name}`
            const metaRes = await fetch(metaUrl, { headers: { 'User-Agent': 'Neural-IDE/1.0' } })
            if (!metaRes.ok) return null
            const metaData: any = await metaRes.json()
            const downloadUrl = metaData.files?.download
            if (!downloadUrl) return null

            // Download VSIX buffer
            const vsixRes = await fetch(downloadUrl, { headers: { 'User-Agent': 'Neural-IDE/1.0' } })
            if (!vsixRes.ok) return null
            const vsixBuf = Buffer.from(await vsixRes.arrayBuffer())

            const tempVsixFile = path.join(cacheDir, `${extensionId}.vsix`)
            await fs.promises.writeFile(tempVsixFile, vsixBuf)

            if (!fs.existsSync(extDir)) fs.mkdirSync(extDir, { recursive: true })

            // Extract with tar
            await new Promise<void>((resolve, reject) => {
                execFile('tar', ['-xf', tempVsixFile, '-C', extDir], (err) => {
                    if (err) reject(err)
                    else resolve()
                })
            })

            // Clean up temp file
            try { await fs.promises.unlink(tempVsixFile) } catch {}

            // Read extracted package.json
            const pkgJsonPath = path.join(extDir, 'extension', 'package.json')
            if (fs.existsSync(pkgJsonPath)) {
                const raw = await fs.promises.readFile(pkgJsonPath, 'utf-8')
                return validateExtensionManifest(JSON.parse(raw))
            }
            return null
        } catch (err) {
            console.warn(`[extensions] VSIX extraction for ${extensionId} failed:`, err)
            return null
        }
    }

    // Install extension (downloads real VSIX, extracts, parses contributes)
    ipcMain.handle('extensions:install', async (_, extensionData: string | Partial<ExtensionItem>): Promise<{ success: boolean; manifest?: any }> => {
        const state = loadPersistedExtensionsState()
        const extensionId = typeof extensionData === 'string' ? extensionData : extensionData.id
        if (!extensionId) return { success: false }

        let meta = typeof extensionData === 'object' ? extensionData : undefined

        // Download and unpack VSIX in background
        try {
            const downloadedManifest = await downloadAndExtractVsix(extensionId)
            if (downloadedManifest) {
                meta = {
                    ...meta,
                    name: downloadedManifest.name,
                    displayName: downloadedManifest.displayName || meta?.displayName,
                    version: downloadedManifest.version || meta?.version,
                    description: downloadedManifest.description || meta?.description,
                    contributes: downloadedManifest.contributes
                }
            }
        } catch (e) {
            console.warn('[extensions] VSIX unpack note:', e)
        }

        state[extensionId] = {
            installed: true,
            enabled: true,
            meta: meta || state[extensionId]?.meta
        }
        savePersistedExtensionsState(state)
        return { success: true, manifest: meta?.contributes }
    })

    // Uninstall extension (removes files on disk)
    ipcMain.handle('extensions:uninstall', async (_, extensionId: string): Promise<{ success: boolean }> => {
        const state = loadPersistedExtensionsState()
        state[extensionId] = {
            ...state[extensionId],
            installed: false,
            enabled: false
        }
        savePersistedExtensionsState(state)

        // Clean up on-disk files
        try {
            const extDir = path.join(os.homedir(), '.neural', 'extensions', extensionId)
            if (fs.existsSync(extDir)) {
                await fs.promises.rm(extDir, { recursive: true, force: true })
            }
        } catch (err) {
            console.error('Error removing extension directory:', err)
        }

        return { success: true }
    })

    // Enable / disable extension
    ipcMain.handle('extensions:toggle', async (_, { extensionId, enabled }: { extensionId: string; enabled: boolean }): Promise<{ success: boolean }> => {
        const state = loadPersistedExtensionsState()
        const currentInstalled = state[extensionId]?.installed ?? true
        state[extensionId] = {
            ...state[extensionId],
            installed: currentInstalled,
            enabled
        }
        savePersistedExtensionsState(state)
        return { success: true }
    })

    // Get theme JSON from installed extension
    ipcMain.handle('extensions:getTheme', async (_, { extensionId, themePath }: { extensionId: string; themePath: string }) => {
        try {
            const neuralHome = path.join(os.homedir(), '.neural')
            const fullPath = path.join(neuralHome, 'extensions', extensionId, 'extension', themePath)
            if (fs.existsSync(fullPath)) {
                const raw = await fs.promises.readFile(fullPath, 'utf-8')
                return JSON.parse(raw)
            }
        } catch (err) {
            console.error('Failed to read theme file:', err)
        }
        return null
    })
}
