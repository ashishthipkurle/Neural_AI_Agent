import { BrowserWindow, dialog, type IpcMain } from 'electron'
import { execFile } from 'child_process'
import fs from 'fs'
import path from 'path'
import os from 'os'
import {
    validateExtensionManifest,
    loadPersistedExtensionsState,
    savePersistedExtensionsState,
    sideloadVsixPackage,
    resolveExtensionRootDir,
    resolveLocalExtensionIconDataUrl,
    findInstalledExtensionRoot,
    type ExtensionManifest,
    type ExtensionItem,
    type PersistedExtensionData,
} from '../services/vsixInstaller'
import { ExtensionHostManager } from '../extensions/ExtensionHostManager'
import { getSecretVault } from '../security/securityRefs'
import { safeSendToWindow } from '../utils/safeIpcSend'

let sharedExtensionHost: ExtensionHostManager | null = null

export function getExtensionHostManager(): ExtensionHostManager {
    if (!sharedExtensionHost) {
        const repoExtensionsCandidates = [
            path.resolve(__dirname, '../../../extensions'),
            path.resolve(__dirname, '../../../../extensions'),
            path.join(process.cwd(), 'extensions'),
            path.join(process.cwd(), '..', 'extensions'),
        ].filter((p) => fs.existsSync(p))
        sharedExtensionHost = new ExtensionHostManager({
            extraExtensionDirs: repoExtensionsCandidates.slice(0, 1),
            secretStore: getSecretVault(),
            onEvent: (type, payload) => {
                for (const bw of BrowserWindow.getAllWindows()) {
                    safeSendToWindow(bw, 'extensions:event', { type, payload })
                }
            },
        })
    }
    return sharedExtensionHost
}

export function stopExtensionHost(): void {
    if (sharedExtensionHost) {
        sharedExtensionHost.dispose()
        sharedExtensionHost = null
    }
}

export {
    validateExtensionManifest,
    sideloadVsixPackage,
    type ExtensionManifest,
    type ExtensionItem,
    type PersistedExtensionData,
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
        version: '12.4.0',
        description: 'Code formatter using prettier for JavaScript, TypeScript, CSS, HTML, JSON, and Markdown.',
        icon: 'https://open-vsx.org/api/esbenp/prettier-vscode/12.4.0/file/icon.png',
        installed: false,
        enabled: false,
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
        version: '3.0.34',
        description: 'Integrates ESLint JavaScript and TypeScript linting into the editor with autofix support.',
        icon: 'https://open-vsx.org/api/dbaeumer/vscode-eslint/3.0.34/file/eslint_icon.png',
        installed: false,
        enabled: false,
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
        version: '0.16.0',
        description: 'Intelligent Tailwind CSS tooling for autocompletion, syntax highlighting, and class sorting.',
        icon: 'https://open-vsx.org/api/bradlc/vscode-tailwindcss/0.16.0/file/icon.png',
        installed: false,
        enabled: false,
        downloads: 14800000,
        rating: 4.9,
        category: 'Linters'
    },
    {
        id: 'eamodio.gitlens',
        name: 'gitlens',
        displayName: 'GitLens — Git supercharged',
        publisher: 'GitKraken',
        version: '2026.12.40410',
        description: 'Supercharge Git with blame annotations, code authorship history, and repository comparisons.',
        icon: 'https://open-vsx.org/api/eamodio/gitlens/2026.12.40410/file/gitlens-icon.png',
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
        version: '2026.10.0',
        description: 'Rich support for Python with linting, debugging, code navigation, and virtual environment discovery.',
        icon: 'https://open-vsx.org/api/ms-python/python/2026.10.0/file/icon.png',
        installed: false,
        enabled: false,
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
        version: '3.2.7',
        description: 'Lightweight, fast REST API client for testing endpoints and GraphQL queries inside the IDE.',
        icon: 'https://open-vsx.org/api/rangav/vscode-thunder-client/3.2.7/file/thunder-icon.png',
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
        version: '5.7.10',
        description: 'Launch a local development server with live reload feature for static and dynamic pages.',
        icon: 'https://open-vsx.org/api/ritwickdey/LiveServer/5.7.10/file/icon.png',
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
        icon: 'https://open-vsx.org/api/PranayDas/codelens-graph/0.4.0/file/code-lens-graph-logo.png',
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
        icon: 'https://open-vsx.org/api/leoustc/agent-graph/0.3.4/file/marketplace-icon.png',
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
        version: '0.10.20261204',
        description: 'Local tasks, dependencies, AI work, and Git history represented visually in your editor.',
        icon: 'https://open-vsx.org/api/ToppyMicroServices/beads-git-graph/0.10.20261204/file/icon.png',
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
        version: '0.0.6',
        description: 'Visualize and manage Alembic database migrations and dependency branches interactively.',
        icon: 'https://open-vsx.org/api/OmniaInc/alembic-graph/0.0.6/file/icon.png',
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
        version: '1.26.3',
        description: 'AI-first dependency graph & code intelligence for understanding project architectures.',
        icon: 'https://open-vsx.org/api/magic5644/graph-it-live/1.26.3/file/Graph-It-Live-Logo-256.png',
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
        version: '0.1.4',
        description: 'Live state-transition graph of agent interactions, tasks, and tool executions.',
        icon: 'https://open-vsx.org/api/session-trace/agent-graph/0.1.4/file/icon.png',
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
        version: '0.6.0',
        description: 'An MIT-licensed fork of Git Graph with visual history graph and repository tree visualization.',
        icon: 'https://open-vsx.org/api/asispts/neo-git-graph/0.6.0/file/icon.png',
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
        icon: 'https://open-vsx.org/api/mhutchie/git-graph/1.30.0/file/icon.png',
        installed: false,
        enabled: false,
        downloads: 3820000,
        rating: 4.9,
        category: 'Source Control'
    },
    {
        id: 'saramorillon.terraform-graph',
        name: 'terraform-graph',
        displayName: 'Terraform Graph',
        publisher: 'saramorillon',
        version: '1.6.0',
        description: 'Visual representation of a Terraform plan, state, and resource dependency graph.',
        icon: 'https://open-vsx.org/api/saramorillon/terraform-graph/1.6.0/file/icon.png',
        installed: false,
        enabled: false,
        downloads: 1100,
        rating: 4.6,
        category: 'DevOps'
    }
]

// In-memory Open VSX search & icon caches
const searchCache = new Map<string, { timestamp: number; items: ExtensionItem[] }>()
const CACHE_TTL_MS = 5 * 60 * 1000 // 5 minutes
const openVsxIconCache = new Map<string, { timestamp: number; iconUrl: string | null }>()
const ICON_CACHE_TTL_MS = 30 * 60 * 1000
let activeIconHydrationPromise: Promise<void> | null = null

function isRenderableIconUrl(icon?: string | null): boolean {
    if (!icon || typeof icon !== 'string') return false
    return icon.startsWith('http://') || icon.startsWith('https://') || icon.startsWith('data:image/')
}

const BUILTIN_OBSIDIAN_ICON_SVG =
    'data:image/svg+xml;base64,' +
    Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#7c5cff"/><stop offset="100%" stop-color="#3b2678"/></linearGradient></defs><rect width="64" height="64" rx="14" fill="url(#g)"/><polygon points="32,12 48,24 44,48 20,52 16,26" fill="#e9e4ff" fill-opacity="0.92"/><polygon points="32,12 48,24 32,34" fill="#c4b5fd"/><polygon points="16,26 32,34 20,52" fill="#a78bfa"/></svg>`
    ).toString('base64')

function readManifestFromExtRoot(extRoot: string): ExtensionManifest | null {
    try {
        const pkgPath = path.join(extRoot, 'package.json')
        if (!fs.existsSync(pkgPath)) return null
        return validateExtensionManifest(JSON.parse(fs.readFileSync(pkgPath, 'utf-8')))
    } catch {
        return null
    }
}

function resolveExtensionIcon(
    extensionId: string,
    fallbackIcon?: string,
    diskRoot?: string | null,
    manifest?: ExtensionManifest | null
): string {
    if (extensionId === 'neural.theme-obsidian') {
        return BUILTIN_OBSIDIAN_ICON_SVG
    }
    if (diskRoot) {
        const resolvedManifest = manifest ?? readManifestFromExtRoot(diskRoot)
        const localDataUrl = resolveLocalExtensionIconDataUrl(diskRoot, resolvedManifest?.icon || fallbackIcon)
        if (localDataUrl) return localDataUrl
    }
    if (isRenderableIconUrl(fallbackIcon)) {
        return String(fallbackIcon)
    }
    const cached = openVsxIconCache.get(extensionId)
    if (cached?.iconUrl && Date.now() - cached.timestamp < ICON_CACHE_TTL_MS) {
        return cached.iconUrl
    }
    return fallbackIcon || 'Package'
}

async function fetchOpenVsxIconUrl(extensionId: string): Promise<string | null> {
    if (process.env.SUTRA_SKIP_LIVE === '1') return null
    const cached = openVsxIconCache.get(extensionId)
    if (cached && Date.now() - cached.timestamp < ICON_CACHE_TTL_MS) {
        return cached.iconUrl
    }
    const parts = extensionId.split('.')
    if (parts.length < 2 || parts[0] === 'neural') {
        openVsxIconCache.set(extensionId, { timestamp: Date.now(), iconUrl: null })
        return null
    }
    const namespace = parts[0]
    const name = parts.slice(1).join('.')
    try {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 15000)
        const res = await fetch(`https://open-vsx.org/api/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`, {
            signal: controller.signal,
            headers: {
                Accept: 'application/json',
                'User-Agent': 'Neural-IDE/1.0 (Desktop Assistant)',
            },
        })
        clearTimeout(timer)
        if (!res.ok) {
            if (res.status === 404) {
                openVsxIconCache.set(extensionId, { timestamp: Date.now(), iconUrl: null })
            }
            return null
        }
        const data: any = await res.json()
        const iconUrl = typeof data?.files?.icon === 'string' && isRenderableIconUrl(data.files.icon)
            ? data.files.icon
            : null
        openVsxIconCache.set(extensionId, { timestamp: Date.now(), iconUrl })
        return iconUrl
    } catch {
        return null
    }
}

function broadcastExtensionIcons(iconsById: Record<string, string>): void {
    if (Object.keys(iconsById).length === 0) return
    for (const bw of BrowserWindow.getAllWindows()) {
        safeSendToWindow(bw, 'extensions:event', {
            type: 'extensions:iconsUpdated',
            payload: { iconsById },
        })
    }
}

function triggerOpenVsxIconHydration(extensionIds: string[]): void {
    if (process.env.SUTRA_SKIP_LIVE === '1' || activeIconHydrationPromise) return
    const pendingIds = extensionIds.filter((id) => {
        if (!id || id.startsWith('neural.')) return false
        const cached = openVsxIconCache.get(id)
        return !cached || Date.now() - cached.timestamp >= ICON_CACHE_TTL_MS
    })
    if (pendingIds.length === 0) return

    activeIconHydrationPromise = (async () => {
        const BATCH_SIZE = 6
        for (let i = 0; i < pendingIds.length; i += BATCH_SIZE) {
            const batch = pendingIds.slice(i, i + BATCH_SIZE)
            const settled = await Promise.all(
                batch.map(async (id) => ({ id, iconUrl: await fetchOpenVsxIconUrl(id) }))
            )
            const updates: Record<string, string> = {}
            for (const { id, iconUrl } of settled) {
                if (iconUrl) updates[id] = iconUrl
            }
            broadcastExtensionIcons(updates)
        }
    })()
        .catch(() => undefined)
        .finally(() => {
            activeIconHydrationPromise = null
        })
}

export async function buildExtensionsList(workspaceRoot?: string): Promise<ExtensionItem[]> {
    const savedState = loadPersistedExtensionsState()
    const seenIds = new Set<string>()
    const items: ExtensionItem[] = []
    const hydrateTargets: string[] = []

    // 1. Default / curated catalog entries (installed truth checked against disk except built-in theme)
    for (const ext of MARKETPLACE_EXTENSIONS) {
        const saved = savedState[ext.id]
        seenIds.add(ext.id)
        const isBuiltin = ext.id === 'neural.theme-obsidian'
        const diskRoot = isBuiltin ? null : findInstalledExtensionRoot(ext.id, workspaceRoot)
        const diskManifest = diskRoot ? readManifestFromExtRoot(diskRoot) : null
        const installed = isBuiltin ? (saved?.installed ?? true) : Boolean(diskRoot)
        const enabled = isBuiltin ? (saved?.enabled ?? installed) : (installed && (saved ? saved.enabled : true))
        const savedIcon = isRenderableIconUrl(saved?.meta?.icon) ? saved?.meta?.icon : undefined
        const resolvedIcon = resolveExtensionIcon(ext.id, savedIcon || ext.icon, diskRoot, diskManifest)
        if (!isRenderableIconUrl(resolvedIcon)) {
            hydrateTargets.push(ext.id)
        }
        items.push({
            ...ext,
            version: diskManifest?.version || saved?.meta?.version || ext.version,
            description: diskManifest?.description || saved?.meta?.description || ext.description,
            icon: resolvedIcon,
            installed,
            enabled,
            contributes: diskManifest?.contributes || saved?.meta?.contributes || ext.contributes,
        })
    }

    // 2. Previously installed extensions from Open VSX / sideloaded .vsix present on disk
    for (const [id, record] of Object.entries(savedState)) {
        if (seenIds.has(id) || !record.meta) continue
        const diskRoot = findInstalledExtensionRoot(id, workspaceRoot)
        if (!diskRoot) continue
        seenIds.add(id)
        const diskManifest = readManifestFromExtRoot(diskRoot)
        const resolvedIcon = resolveExtensionIcon(id, record.meta.icon, diskRoot, diskManifest)
        items.push({
            id,
            name: diskManifest?.name || record.meta.name || id,
            displayName: diskManifest?.displayName || record.meta.displayName || id,
            publisher: diskManifest?.publisher || record.meta.publisher || 'Marketplace',
            version: diskManifest?.version || record.meta.version || '1.0.0',
            description: diskManifest?.description || record.meta.description || '',
            icon: resolvedIcon,
            installed: true,
            enabled: record.enabled,
            downloads: record.meta.downloads || 1000,
            rating: record.meta.rating || 4.8,
            category: record.meta.category || 'Installed',
            contributes: diskManifest?.contributes || record.meta.contributes,
        })
    }

    // 3. Workspace extensions under .neural/extensions or .vscode/extensions
    if (workspaceRoot && fs.existsSync(workspaceRoot)) {
        for (const subDir of [path.join(workspaceRoot, '.neural', 'extensions'), path.join(workspaceRoot, '.vscode', 'extensions')]) {
            if (!fs.existsSync(subDir)) continue
            try {
                const entries = await fs.promises.readdir(subDir, { withFileTypes: true })
                for (const entry of entries) {
                    if (!entry.isDirectory()) continue
                    const extRoot = resolveExtensionRootDir(path.join(subDir, entry.name))
                    if (!extRoot) continue
                    const manifest = readManifestFromExtRoot(extRoot)
                    if (!manifest) continue
                    const extId = `${manifest.publisher}.${manifest.name}`
                    if (seenIds.has(extId)) continue
                    seenIds.add(extId)
                    const saved = savedState[extId]
                    items.push({
                        id: extId,
                        name: manifest.name,
                        displayName: manifest.displayName || manifest.name,
                        publisher: manifest.publisher,
                        version: manifest.version,
                        description: manifest.description || 'Workspace extension',
                        icon: resolveExtensionIcon(extId, undefined, extRoot, manifest),
                        installed: true,
                        enabled: saved ? saved.enabled : true,
                        downloads: 1,
                        rating: 5.0,
                        category: 'Workspace',
                        contributes: manifest.contributes,
                    })
                }
            } catch (err) {
                console.error('Error scanning local extensions:', err)
            }
        }
    }

    triggerOpenVsxIconHydration(hydrateTargets)
    return items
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
        const timeout = setTimeout(() => controller.abort(), 12000)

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
            const rawIcon = typeof ext.files?.icon === 'string' && isRenderableIconUrl(ext.files.icon)
                ? ext.files.icon
                : undefined
            if (rawIcon) {
                openVsxIconCache.set(id, { timestamp: Date.now(), iconUrl: rawIcon })
            }
            const diskRoot = findInstalledExtensionRoot(id)
            const diskManifest = diskRoot ? readManifestFromExtRoot(diskRoot) : null
            const installed = Boolean(diskRoot)

            return {
                id,
                name: ext.name,
                displayName: ext.displayName || ext.name,
                publisher: ext.namespace,
                version: ext.version || '1.0.0',
                description: ext.description || 'Extension from Open VSX Marketplace',
                icon: rawIcon || resolveExtensionIcon(id, saved?.meta?.icon, diskRoot, diskManifest),
                installed,
                enabled: installed ? (saved?.enabled ?? true) : false,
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
    // List all extensions (merges registry with persisted state & actual unpacked extensions on disk)
    ipcMain.handle('extensions:list', async (_, workspaceRoot?: string): Promise<ExtensionItem[]> => {
        return buildExtensionsList(workspaceRoot)
    })

    // Search extensions dynamically from Open VSX Marketplace + local catalog
    ipcMain.handle('extensions:search', async (_, query: string): Promise<ExtensionItem[]> => {
        const trimmed = (query || '').trim().toLowerCase()
        if (!trimmed) {
            return buildExtensionsList(undefined)
        }

        const savedState = loadPersistedExtensionsState()
        const seenIds = new Set<string>()
        const results: ExtensionItem[] = []
        const hydrateTargets: string[] = []

        // 1. Live query to Open VSX
        const openVsxItems = await searchOpenVsx(trimmed, 30)
        for (const item of openVsxItems) {
            seenIds.add(item.id)
            const diskRoot = findInstalledExtensionRoot(item.id)
            const diskManifest = diskRoot ? readManifestFromExtRoot(diskRoot) : null
            const saved = savedState[item.id]
            const installed = Boolean(diskRoot)
            results.push({
                ...item,
                icon: isRenderableIconUrl(item.icon) ? item.icon : resolveExtensionIcon(item.id, saved?.meta?.icon, diskRoot, diskManifest),
                installed,
                enabled: installed ? (saved?.enabled ?? true) : false,
            })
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
                const isBuiltin = ext.id === 'neural.theme-obsidian'
                const diskRoot = isBuiltin ? null : findInstalledExtensionRoot(ext.id)
                const diskManifest = diskRoot ? readManifestFromExtRoot(diskRoot) : null
                const installed = isBuiltin ? (saved?.installed ?? true) : Boolean(diskRoot)
                const savedIcon = isRenderableIconUrl(saved?.meta?.icon) ? saved?.meta?.icon : undefined
                const resolvedIcon = resolveExtensionIcon(ext.id, savedIcon || ext.icon, diskRoot, diskManifest)
                if (!isRenderableIconUrl(resolvedIcon)) {
                    hydrateTargets.push(ext.id)
                }
                results.push({
                    ...ext,
                    icon: resolvedIcon,
                    installed,
                    enabled: isBuiltin ? (saved?.enabled ?? installed) : (installed && (saved ? saved.enabled : true)),
                })
            }
        }

        // 3. Search previously installed custom extensions actually on disk
        for (const [id, record] of Object.entries(savedState)) {
            if (seenIds.has(id)) continue
            const diskRoot = findInstalledExtensionRoot(id)
            if (!diskRoot) continue
            const meta = record.meta
            if (meta) {
                const matches =
                    id.toLowerCase().includes(trimmed) ||
                    (meta.displayName && meta.displayName.toLowerCase().includes(trimmed)) ||
                    (meta.description && meta.description.toLowerCase().includes(trimmed)) ||
                    (meta.publisher && meta.publisher.toLowerCase().includes(trimmed))

                if (matches) {
                    seenIds.add(id)
                    const diskManifest = readManifestFromExtRoot(diskRoot)
                    results.push({
                        id,
                        name: diskManifest?.name || meta.name || id,
                        displayName: diskManifest?.displayName || meta.displayName || id,
                        publisher: diskManifest?.publisher || meta.publisher || 'Marketplace',
                        version: diskManifest?.version || meta.version || '1.0.0',
                        description: diskManifest?.description || meta.description || '',
                        icon: resolveExtensionIcon(id, meta.icon, diskRoot, diskManifest),
                        installed: true,
                        enabled: record.enabled,
                        downloads: meta.downloads || 1000,
                        rating: meta.rating || 4.8,
                        category: meta.category || 'Installed',
                        contributes: diskManifest?.contributes || meta.contributes,
                    })
                }
            }
        }

        triggerOpenVsxIconHydration(hydrateTargets)
        return results
    })

    // Download and extract VSIX from Open VSX registry
    async function downloadAndExtractVsix(extensionId: string): Promise<{
        manifest?: ExtensionManifest
        extRoot?: string
        iconUrl?: string
        error?: string
    }> {
        const parts = extensionId.split('.')
        if (parts.length < 2) {
            return { error: `Invalid extension ID "${extensionId}"` }
        }
        const namespace = parts[0]
        const name = parts.slice(1).join('.')

        const neuralHome = path.join(os.homedir(), '.neural')
        const extDir = path.join(neuralHome, 'extensions', extensionId)
        const cacheDir = path.join(neuralHome, 'cache')
        if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true })
        const tempVsixFile = path.join(cacheDir, `${extensionId}-${Date.now()}.vsix`)

        try {
            // Query Open VSX for extension download & icon URLs
            const metaUrl = `https://open-vsx.org/api/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`
            const metaRes = await fetch(metaUrl, { headers: { Accept: 'application/json', 'User-Agent': 'Neural-IDE/1.0' } })
            if (!metaRes.ok) {
                return { error: `Open VSX lookup failed (HTTP ${metaRes.status}) for ${extensionId}` }
            }
            const metaData: any = await metaRes.json()
            if (metaData?.error) {
                return { error: String(metaData.error) }
            }
            const iconUrl = typeof metaData?.files?.icon === 'string' && isRenderableIconUrl(metaData.files.icon)
                ? metaData.files.icon
                : undefined
            const downloadUrl = metaData?.files?.download
            if (!downloadUrl) {
                return { error: `No VSIX download available on Open VSX for ${extensionId}` }
            }

            const vsixRes = await fetch(downloadUrl, { headers: { 'User-Agent': 'Neural-IDE/1.0' } })
            if (!vsixRes.ok) {
                return { error: `Failed to download VSIX (HTTP ${vsixRes.status})` }
            }
            const vsixBuf = Buffer.from(await vsixRes.arrayBuffer())
            await fs.promises.writeFile(tempVsixFile, vsixBuf)

            await fs.promises.rm(extDir, { recursive: true, force: true })
            await fs.promises.mkdir(extDir, { recursive: true })

            await new Promise<void>((resolve, reject) => {
                execFile('tar', ['-xf', tempVsixFile, '-C', extDir], (err) => {
                    if (err) reject(err)
                    else resolve()
                })
            })

            const extRoot = resolveExtensionRootDir(extDir)
            const manifest = extRoot ? readManifestFromExtRoot(extRoot) : null
            if (!extRoot || !manifest) {
                await fs.promises.rm(extDir, { recursive: true, force: true }).catch(() => undefined)
                return { error: `Downloaded package for ${extensionId} is missing a valid package.json` }
            }
            return { manifest, extRoot, iconUrl }
        } catch (err: any) {
            console.warn(`[extensions] VSIX extraction for ${extensionId} failed:`, err)
            return { error: err?.message || String(err) }
        } finally {
            try { await fs.promises.unlink(tempVsixFile) } catch {}
        }
    }

    // Install extension (downloads real VSIX, extracts, resolves icon, and updates runtime cleanly)
    ipcMain.handle('extensions:install', async (_, extensionData: string | Partial<ExtensionItem>): Promise<{
        success: boolean
        manifest?: any
        item?: ExtensionItem
        error?: string
    }> => {
        const state = loadPersistedExtensionsState()
        const extensionId = typeof extensionData === 'string' ? extensionData : extensionData.id
        if (!extensionId) return { success: false, error: 'Missing extension id' }

        const inputMeta = typeof extensionData === 'object' ? extensionData : undefined
        const catalogEntry = MARKETPLACE_EXTENSIONS.find((e) => e.id === extensionId)
        const baseMeta: Partial<ExtensionItem> = {
            ...catalogEntry,
            ...inputMeta,
            id: extensionId,
        }

        if (extensionId === 'neural.theme-obsidian') {
            state[extensionId] = {
                installed: true,
                enabled: true,
                meta: { ...baseMeta, icon: BUILTIN_OBSIDIAN_ICON_SVG },
            }
            savePersistedExtensionsState(state)
            return {
                success: true,
                manifest: baseMeta.contributes,
                item: {
                    ...(baseMeta as ExtensionItem),
                    icon: BUILTIN_OBSIDIAN_ICON_SVG,
                    installed: true,
                    enabled: true,
                },
            }
        }

        let extRoot = findInstalledExtensionRoot(extensionId)
        let downloadedManifest = extRoot ? readManifestFromExtRoot(extRoot) : null
        let downloadedIconUrl: string | undefined

        if (!extRoot || !downloadedManifest) {
            const dl = await downloadAndExtractVsix(extensionId)
            if (!dl.manifest || !dl.extRoot) {
                return { success: false, error: dl.error || `Could not install ${extensionId} from Open VSX` }
            }
            downloadedManifest = dl.manifest
            extRoot = dl.extRoot
            downloadedIconUrl = dl.iconUrl
        }

        if (downloadedIconUrl) {
            openVsxIconCache.set(extensionId, { timestamp: Date.now(), iconUrl: downloadedIconUrl })
        }

        const resolvedIcon =
            resolveLocalExtensionIconDataUrl(extRoot, downloadedManifest.icon) ||
            downloadedIconUrl ||
            resolveExtensionIcon(extensionId, baseMeta.icon, extRoot, downloadedManifest)

        const savedMeta: Partial<ExtensionItem> = {
            ...baseMeta,
            id: extensionId,
            name: downloadedManifest.name,
            displayName: downloadedManifest.displayName || baseMeta.displayName || downloadedManifest.name,
            publisher: downloadedManifest.publisher || baseMeta.publisher || 'Marketplace',
            version: downloadedManifest.version || baseMeta.version || '1.0.0',
            description: downloadedManifest.description || baseMeta.description || '',
            icon: resolvedIcon,
            main: downloadedManifest.main,
            activationEvents: downloadedManifest.activationEvents,
            installPath: extRoot,
            contributes: downloadedManifest.contributes,
            downloads: baseMeta.downloads || 1000,
            rating: baseMeta.rating || 4.8,
            category: baseMeta.category || 'Installed',
        }

        state[extensionId] = {
            installed: true,
            enabled: true,
            meta: savedMeta,
        }
        savePersistedExtensionsState(state)

        try {
            await getExtensionHostManager().refreshCatalog()
        } catch (err) {
            console.warn('[extensions] refreshCatalog after install warning:', err)
        }

        return {
            success: true,
            manifest: savedMeta.contributes,
            item: {
                ...(savedMeta as ExtensionItem),
                installed: true,
                enabled: true,
            },
        }
    })

    // Sideload extension from local .vsix file (with native open dialog fallback) or remote URL
    ipcMain.handle(
        'extensions:installVsix',
        async (_, params?: { vsixPath?: string; vsixUrl?: string }) => {
            let targetPath = params?.vsixPath
            if (!targetPath && !params?.vsixUrl) {
                const pick = await dialog.showOpenDialog({
                    title: 'Install Extension from VSIX',
                    properties: ['openFile'],
                    filters: [
                        { name: 'VS Code Extension Package', extensions: ['vsix', 'zip'] },
                        { name: 'All Files', extensions: ['*'] },
                    ],
                })
                if (pick.canceled || pick.filePaths.length === 0) {
                    return { success: false, canceled: true }
                }
                targetPath = pick.filePaths[0]
            }
            const res = await sideloadVsixPackage({
                vsixPath: targetPath,
                vsixUrl: params?.vsixUrl,
            })
            if (res.success) {
                void getExtensionHostManager().refreshCatalog().catch(() => undefined)
            }
            return res
        }
    )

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
        try {
            await getExtensionHostManager().reloadRuntime(extensionId)
        } catch {
            // ignore runtime reload failure
        }

        return { success: true }
    })

    // Enable / disable extension
    ipcMain.handle('extensions:toggle', async (_, { extensionId, enabled }: { extensionId: string; enabled: boolean }): Promise<{ success: boolean }> => {
        const state = loadPersistedExtensionsState()
        const diskRoot = extensionId === 'neural.theme-obsidian' ? 'builtin' : findInstalledExtensionRoot(extensionId)
        const currentInstalled = state[extensionId]?.installed ?? Boolean(diskRoot)
        state[extensionId] = {
            ...state[extensionId],
            installed: currentInstalled,
            enabled
        }
        savePersistedExtensionsState(state)
        try {
            await getExtensionHostManager().reloadRuntime(extensionId)
        } catch {
            // ignore runtime reload failure
        }
        return { success: true }
    })

    // Get theme JSON from installed extension
    ipcMain.handle('extensions:getTheme', async (_, { extensionId, themePath }: { extensionId: string; themePath: string }) => {
        try {
            const extRoot = findInstalledExtensionRoot(extensionId)
            if (extRoot) {
                const resolvedRoot = path.resolve(extRoot)
                const fullPath = path.resolve(resolvedRoot, String(themePath || '').replace(/^[\\/]+/, ''))
                if ((fullPath === resolvedRoot || fullPath.startsWith(resolvedRoot + path.sep)) && fs.existsSync(fullPath)) {
                    const raw = await fs.promises.readFile(fullPath, 'utf-8')
                    return JSON.parse(raw)
                }
            }
        } catch (err) {
            console.error('Failed to read theme file:', err)
        }
        return null
    })

    // Out-of-Process VS Code Extension Host Runtime IPC
    ipcMain.handle('extensions:hostState', async () => {
        return getExtensionHostManager().getStateSnapshot()
    })

    ipcMain.handle('extensions:activate', async (_, extensionId: string) => {
        const ok = await getExtensionHostManager().activateExtension(extensionId)
        return { ok, state: getExtensionHostManager().getStateSnapshot() }
    })

    ipcMain.handle('extensions:executeCommand', async (_, params: { commandId: string; args?: any[] }) => {
        return getExtensionHostManager().executeCommand(params.commandId, params.args || [])
    })

    ipcMain.handle('extensions:syncWorkspace', async (_, params: { workspaceRoots: string[]; config?: Record<string, any> }) => {
        return getExtensionHostManager().syncWorkspace(params?.workspaceRoots || [], params?.config || {})
    })

    ipcMain.handle('extensions:syncDocument', async (_, params: {
        filePath: string;
        content: string;
        languageId: string;
        version?: number;
        isDirty?: boolean;
        isActive?: boolean;
        selection?: { startLine: number; startCol: number; endLine: number; endCol: number };
        eventType?: 'open' | 'change' | 'save' | 'close';
    }) => {
        await getExtensionHostManager().syncDocument(params)
        return { ok: true }
    })

    ipcMain.handle('extensions:provideCompletion', async (_, params: { filePath: string; line: number; character: number; triggerCharacter?: string }) => {
        return getExtensionHostManager().provideCompletion(params)
    })

    ipcMain.handle('extensions:provideHover', async (_, params: { filePath: string; line: number; character: number }) => {
        return getExtensionHostManager().provideHover(params)
    })

    ipcMain.handle('extensions:provideCodeActions', async (_, params: {
        filePath: string;
        range: { startLine: number; startCol: number; endLine: number; endCol: number };
        onlyKind?: string;
    }) => {
        return getExtensionHostManager().provideCodeActions(params)
    })

    ipcMain.handle('extensions:provideDefinition', async (_, params: {
        filePath: string;
        line: number;
        character: number;
    }) => {
        return getExtensionHostManager().provideDefinition(params)
    })

    ipcMain.handle('extensions:provideReferences', async (_, params: {
        filePath: string;
        line: number;
        character: number;
        includeDeclaration?: boolean;
    }) => {
        return getExtensionHostManager().provideReferences(params)
    })

    ipcMain.handle('extensions:provideDocumentSymbols', async (_, params: { filePath: string }) => {
        return getExtensionHostManager().provideDocumentSymbols(params)
    })

    ipcMain.handle('extensions:provideRenameEdits', async (_, params: { filePath: string; line: number; character: number; newName: string }) => {
        return getExtensionHostManager().provideRenameEdits(params)
    })

    ipcMain.handle('extensions:provideSignatureHelp', async (_, params: { filePath: string; line: number; character: number; triggerCharacter?: string }) => {
        return getExtensionHostManager().provideSignatureHelp(params)
    })

    ipcMain.handle('extensions:provideSemanticTokens', async (_, params: { filePath: string; range?: { startLine: number; startCol: number; endLine: number; endCol: number } }) => {
        return getExtensionHostManager().provideSemanticTokens(params)
    })

    ipcMain.handle('extensions:languageContributions', async () => {
        return getExtensionHostManager().getLanguageContributions()
    })

    ipcMain.handle('extensions:fsStatUri', async (_, uri: string) => {
        return getExtensionHostManager().statUri(uri)
    })

    ipcMain.handle('extensions:fsReadDirUri', async (_, uri: string) => {
        return getExtensionHostManager().readDirectoryUri(uri)
    })

    ipcMain.handle('extensions:fsReadUri', async (_, uri: string) => {
        return getExtensionHostManager().readUri(uri)
    })

    ipcMain.handle('extensions:fsWriteUri', async (_, params: { uri: string; content: string; create?: boolean; overwrite?: boolean }) => {
        return getExtensionHostManager().writeUri(params.uri, params.content, { create: params.create, overwrite: params.overwrite })
    })

    ipcMain.handle('extensions:connectRemote', async (_, target: any) => {
        return getExtensionHostManager().connectRemoteHost(target)
    })

    ipcMain.handle('extensions:disconnectRemote', async () => {
        return getExtensionHostManager().disconnectRemoteHost()
    })

    ipcMain.handle('extensions:getTreeViewItems', async (_, viewId: string) => {
        return getExtensionHostManager().getTreeViewItems(viewId)
    })

    ipcMain.handle('extensions:formatDocument', async (_, params: { filePath: string; tabSize?: number; insertSpaces?: boolean }) => {
        return getExtensionHostManager().formatDocument(params)
    })

    ipcMain.handle('extensions:resolveUiRequest', async (_, params: { requestId: string; value: any }) => {
        return { ok: getExtensionHostManager().resolveUiRequest(params.requestId, params.value) }
    })

    ipcMain.handle('extensions:webviewMessage', async (_, params: { panelId: string; message: any }) => {
        await getExtensionHostManager().postWebviewMessage(params.panelId, params.message)
        return { ok: true }
    })

    ipcMain.handle('extensions:disposeWebview', async (_, panelId: string) => {
        await getExtensionHostManager().disposeWebview(panelId)
        return { ok: true }
    })
}
