import fs from 'node:fs';
import path from 'node:path';
import { normalizeWorkspacePath } from './canonicalPath';

export interface WorkspaceFileEntry {
    name: string;
    path: string;
    relativePath: string;
    kind: 'file' | 'dir' | 'symlink';
    type: 'file' | 'directory'; // Backward compat for renderer
    size?: number;
    mtime?: number;
    isIgnored: boolean;
    isHidden: boolean;
    error?: string;
}

export interface ListDirResult {
    path: string;
    entries: WorkspaceFileEntry[];
    error?: string;
    totalCount: number;
}

export const KNOWN_IGNORED_NAMES = new Set([
    '.git',
    'node_modules',
    'build',
    'out',
    'dist',
    '.dart_tool',
    '.idea',
    '.vscode',
    '__pycache__',
    '.venv',
    'venv',
    '.cache',
    '.next',
    'coverage',
    '.DS_Store',
    'Thumbs.db'
]);

/**
 * Safely lists directory contents with per-entry error tolerance.
 * Does NOT drop dotfiles or ignored folders; tags them with isHidden / isIgnored.
 */
export async function listDirSafe(targetDir: string, workspaceRoot?: string): Promise<WorkspaceFileEntry[]> {
    const normalizedDir = normalizeWorkspacePath(targetDir);
    const root = workspaceRoot ? normalizeWorkspacePath(workspaceRoot) : normalizedDir;

    let dirents: fs.Dirent[];
    try {
        dirents = await fs.promises.readdir(normalizedDir, { withFileTypes: true });
    } catch (err: any) {
        throw new Error(`Can't read this folder: ${err.code || err.message}`);
    }

    const settledEntries = await Promise.allSettled(
        dirents.map(async (dirent): Promise<WorkspaceFileEntry> => {
            const fullPath = path.join(normalizedDir, dirent.name);
            const relativePath = path.relative(root, fullPath).split(path.sep).join('/');
            const isDir = dirent.isDirectory();
            const isSym = dirent.isSymbolicLink();
            const isIgnored = KNOWN_IGNORED_NAMES.has(dirent.name);
            const isHidden = dirent.name.startsWith('.') && dirent.name !== '.env';

            let size: number | undefined;
            let mtime: number | undefined;
            let entryError: string | undefined;

            try {
                // If it's a file, get size and mtime (without failing the whole folder on error)
                if (!isDir) {
                    const st = await fs.promises.stat(fullPath);
                    size = st.size;
                    mtime = st.mtimeMs;
                }
            } catch (statErr: any) {
                entryError = statErr.code || statErr.message;
            }

            return {
                name: dirent.name,
                path: fullPath,
                relativePath: relativePath || dirent.name,
                kind: isDir ? 'dir' : (isSym ? 'symlink' : 'file'),
                type: isDir ? 'directory' : 'file',
                size,
                mtime,
                isIgnored,
                isHidden,
                error: entryError
            };
        })
    );

    const result: WorkspaceFileEntry[] = [];
    for (const item of settledEntries) {
        if (item.status === 'fulfilled') {
            result.push(item.value);
        }
    }

    // Sort folders first, then files, sorted case-insensitively
    result.sort((a, b) => {
        const aIsDir = a.kind === 'dir' ? 0 : 1;
        const bIsDir = b.kind === 'dir' ? 0 : 1;
        if (aIsDir !== bIsDir) return aIsDir - bIsDir;
        return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });

    return result;
}
