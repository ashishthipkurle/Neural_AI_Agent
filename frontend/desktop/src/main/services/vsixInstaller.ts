import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ExtensionManifest {
    name: string;
    displayName?: string;
    publisher: string;
    version: string;
    description?: string;
    icon?: string;
    engines?: { neural?: string; vscode?: string };
    main?: string;
    browser?: string;
    type?: string;
    activationEvents?: string[];
    extensionDependencies?: string[];
    extensionPack?: string[];
    extensionKind?: string | string[];
    contributes?: {
        commands?: Array<{ command: string; title: string; category?: string }>;
        themes?: Array<{ label: string; uiTheme: string; path: string }>;
        snippets?: Array<{ language: string; path: string }>;
        languages?: Array<{ id: string; extensions: string[]; aliases?: string[] }>;
    };
}

export interface ExtensionItem {
    id: string;
    name: string;
    displayName: string;
    publisher: string;
    version: string;
    description: string;
    icon?: string;
    installed: boolean;
    enabled: boolean;
    downloads: number;
    rating: number;
    category: string;
    main?: string;
    activationEvents?: string[];
    installPath?: string;
    contributes?: ExtensionManifest['contributes'];
}

export interface PersistedExtensionData {
    installed: boolean;
    enabled: boolean;
    meta?: Partial<ExtensionItem>;
}

/**
 * Pure validator for VS Code-style extension package.json
 */
export function validateExtensionManifest(data: any): ExtensionManifest | null {
    if (!data || typeof data !== 'object') return null;
    if (!data.name || typeof data.name !== 'string') return null;
    if (!data.publisher || typeof data.publisher !== 'string') return null;
    if (!data.version || typeof data.version !== 'string') return null;

    return {
        name: data.name,
        displayName: data.displayName || data.name,
        publisher: data.publisher,
        version: data.version,
        description: data.description || '',
        icon: data.icon,
        engines: data.engines,
        main: data.main,
        browser: data.browser,
        type: data.type,
        activationEvents: Array.isArray(data.activationEvents) ? data.activationEvents : [],
        extensionDependencies: Array.isArray(data.extensionDependencies) ? data.extensionDependencies : undefined,
        extensionPack: Array.isArray(data.extensionPack) ? data.extensionPack : undefined,
        extensionKind: data.extensionKind,
        contributes: data.contributes || {},
    };
}

export function getExtensionsStoragePath(): string {
    const neuralHome = path.join(os.homedir(), '.neural');
    if (!fs.existsSync(neuralHome)) {
        try {
            fs.mkdirSync(neuralHome, { recursive: true });
        } catch {
            /* ignore */
        }
    }
    return path.join(neuralHome, 'extensions.json');
}

export function loadPersistedExtensionsState(customPath?: string): Record<string, PersistedExtensionData> {
    try {
        const filePath = customPath || getExtensionsStoragePath();
        if (fs.existsSync(filePath)) {
            const raw = fs.readFileSync(filePath, 'utf-8');
            return JSON.parse(raw);
        }
    } catch {
        // Fallback
    }
    return {};
}

export function savePersistedExtensionsState(
    state: Record<string, PersistedExtensionData>,
    customPath?: string
): void {
    try {
        const filePath = customPath || getExtensionsStoragePath();
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, JSON.stringify(state, null, 2), 'utf-8');
    } catch (err) {
        console.error('Failed to save extensions state:', err);
    }
}

export function resolveExtensionRootDir(dirPath: string): string | null {
    if (!dirPath) return null;
    for (const candidate of [path.join(dirPath, 'extension'), dirPath]) {
        if (fs.existsSync(path.join(candidate, 'package.json'))) {
            return candidate;
        }
    }
    return null;
}

const ICON_MIME_BY_EXT: Record<string, string> = {
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.ico': 'image/x-icon',
};

/**
 * Resolve a local extension package.json `icon` file inside `extRoot` to a base64 `data:image/...` URI.
 */
export function resolveLocalExtensionIconDataUrl(extRoot: string, rawIcon?: string): string | undefined {
    const trimmed = String(rawIcon || '').trim();
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('data:image/')) {
        return trimmed;
    }
    if (!extRoot || !fs.existsSync(extRoot)) return undefined;

    const rootResolved = path.resolve(extRoot);
    const candidates = trimmed && !/^[A-Za-z0-9]+$/.test(trimmed)
        ? [trimmed]
        : ['icon.png', 'icon.svg', 'images/icon.png', 'assets/icon.png'];

    for (const rel of candidates) {
        const cleanRel = rel.replace(/^[\\/]+/, '');
        const abs = path.resolve(rootResolved, cleanRel);
        if (abs !== rootResolved && !abs.startsWith(rootResolved + path.sep)) {
            continue;
        }
        const ext = path.extname(abs).toLowerCase();
        const mime = ICON_MIME_BY_EXT[ext];
        if (!mime) continue;
        try {
            const st = fs.statSync(abs);
            if (!st.isFile() || st.size <= 0 || st.size > 512 * 1024) continue;
            const buf = fs.readFileSync(abs);
            return `data:${mime};base64,${buf.toString('base64')}`;
        } catch {
            // keep trying fallback candidates
        }
    }
    return undefined;
}

function scanDirForExtensionRoot(containerDir: string, extensionId: string): string | null {
    if (!containerDir || !fs.existsSync(containerDir)) return null;
    const direct = resolveExtensionRootDir(path.join(containerDir, extensionId));
    if (direct) return direct;
    const targetLower = extensionId.toLowerCase();
    try {
        for (const entry of fs.readdirSync(containerDir, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const nameLower = entry.name.toLowerCase();
            if (nameLower !== targetLower && !nameLower.startsWith(`${targetLower}-`)) continue;
            const root = resolveExtensionRootDir(path.join(containerDir, entry.name));
            if (!root) continue;
            try {
                const raw = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
                const m = validateExtensionManifest(raw);
                if (m && `${m.publisher}.${m.name}`.toLowerCase() === targetLower) {
                    return root;
                }
            } catch {
                // ignore unreadable manifest
            }
        }
    } catch {
        // ignore inaccessible dir
    }
    return null;
}

/**
 * Find an actually unpacked extension root directory on disk (global or workspace).
 */
export function findInstalledExtensionRoot(
    extensionId: string,
    workspaceRoot?: string,
    globalExtensionsDir?: string
): string | null {
    if (!extensionId) return null;
    const globalDir = globalExtensionsDir || path.join(os.homedir(), '.neural', 'extensions');
    const globalHit = scanDirForExtensionRoot(globalDir, extensionId);
    if (globalHit) return globalHit;
    if (workspaceRoot) {
        return (
            scanDirForExtensionRoot(path.join(workspaceRoot, '.neural', 'extensions'), extensionId) ||
            scanDirForExtensionRoot(path.join(workspaceRoot, '.vscode', 'extensions'), extensionId)
        );
    }
    return null;
}

async function unpackVsixToStaging(vsixFilePath: string, stagingDir: string): Promise<ExtensionManifest | null> {
    fs.mkdirSync(stagingDir, { recursive: true });
    await new Promise<void>((resolve, reject) => {
        execFile('tar', ['-xf', vsixFilePath, '-C', stagingDir], (err) => {
            if (err) reject(err);
            else resolve();
        });
    });
    const candidates = [
        path.join(stagingDir, 'extension', 'package.json'),
        path.join(stagingDir, 'package.json'),
    ];
    for (const pkgPath of candidates) {
        if (fs.existsSync(pkgPath)) {
            const raw = await fs.promises.readFile(pkgPath, 'utf-8');
            return validateExtensionManifest(JSON.parse(raw));
        }
    }
    return null;
}

/**
 * Sideload a local `.vsix` package or remote `.vsix` URL, validate manifest, extract, and persist state.
 */
export async function sideloadVsixPackage(params: {
    vsixPath?: string;
    vsixUrl?: string;
    extensionsDir?: string;
    stateFile?: string;
}): Promise<{
    success: boolean;
    extensionId?: string;
    manifest?: ExtensionManifest;
    installDir?: string;
    error?: string;
}> {
    const neuralHome = path.join(os.homedir(), '.neural');
    const extensionsDir = params.extensionsDir || path.join(neuralHome, 'extensions');
    const cacheDir = path.join(path.dirname(extensionsDir), 'cache');
    fs.mkdirSync(cacheDir, { recursive: true });

    let tempVsixPath = params.vsixPath ? path.resolve(params.vsixPath) : '';
    let downloadedTemp = false;

    try {
        if (!tempVsixPath && params.vsixUrl) {
            const parsedUrl = new URL(params.vsixUrl);
            if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
                return { success: false, error: 'Only http:// or https:// VSIX URLs are supported' };
            }
            const res = await fetch(parsedUrl.toString(), { headers: { 'User-Agent': 'Neural-IDE/1.0' } });
            if (!res.ok) {
                return { success: false, error: `Failed to download VSIX: HTTP ${res.status}` };
            }
            const buf = Buffer.from(await res.arrayBuffer());
            tempVsixPath = path.join(cacheDir, `sideload-${Date.now()}.vsix`);
            await fs.promises.writeFile(tempVsixPath, buf);
            downloadedTemp = true;
        }

        if (!tempVsixPath || !fs.existsSync(tempVsixPath)) {
            return { success: false, error: 'VSIX file not found' };
        }

        const stagingDir = path.join(cacheDir, `stage-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
        try {
            const manifest = await unpackVsixToStaging(tempVsixPath, stagingDir);
            if (!manifest) {
                return { success: false, error: 'Invalid VSIX archive: missing valid package.json manifest' };
            }

            const extensionId = `${manifest.publisher}.${manifest.name}`;
            const destDir = path.join(extensionsDir, extensionId);
            await fs.promises.rm(destDir, { recursive: true, force: true });
            await fs.promises.mkdir(path.dirname(destDir), { recursive: true });
            await fs.promises.cp(stagingDir, destDir, { recursive: true });

            const unpackedPath = resolveExtensionRootDir(destDir) || destDir;
            const resolvedIcon = resolveLocalExtensionIconDataUrl(unpackedPath, manifest.icon) || 'Package';

            const state = loadPersistedExtensionsState(params.stateFile);
            state[extensionId] = {
                installed: true,
                enabled: true,
                meta: {
                    id: extensionId,
                    name: manifest.name,
                    displayName: manifest.displayName || manifest.name,
                    publisher: manifest.publisher,
                    version: manifest.version,
                    description: manifest.description || '',
                    icon: resolvedIcon,
                    category: 'Installed',
                    main: manifest.main,
                    activationEvents: manifest.activationEvents,
                    installPath: unpackedPath,
                    contributes: manifest.contributes,
                },
            };
            savePersistedExtensionsState(state, params.stateFile);

            return {
                success: true,
                extensionId,
                manifest: { ...manifest, icon: resolvedIcon },
                installDir: destDir,
            };
        } finally {
            await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
            if (downloadedTemp && tempVsixPath) {
                await fs.promises.unlink(tempVsixPath).catch(() => undefined);
            }
        }
    } catch (err: any) {
        return { success: false, error: err?.message || String(err) };
    }
}
