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
    activationEvents?: string[];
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
        activationEvents: Array.isArray(data.activationEvents) ? data.activationEvents : [],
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
                    icon: manifest.icon || 'Package',
                    category: 'Installed',
                    contributes: manifest.contributes,
                },
            };
            savePersistedExtensionsState(state, params.stateFile);

            return {
                success: true,
                extensionId,
                manifest,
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
