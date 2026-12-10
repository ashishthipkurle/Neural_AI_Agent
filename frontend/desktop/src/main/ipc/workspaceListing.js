import fs from 'node:fs';
import path from 'node:path';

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

export function normalizeWorkspacePath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return '';
  let p = rawPath.trim();

  if (p.startsWith('file:///')) {
    p = decodeURIComponent(p.substring(8));
  } else if (p.startsWith('file://')) {
    p = decodeURIComponent(p.substring(7));
  }

  let normalized = path.normalize(p);
  if (/^[a-z]:[\\\/]/i.test(normalized)) {
    normalized = normalized[0].toUpperCase() + normalized.substring(1);
  }
  if (normalized.length > 3 && (normalized.endsWith('\\') || normalized.endsWith('/'))) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

export async function listDirSafe(targetDir, workspaceRoot) {
  const normalizedDir = normalizeWorkspacePath(targetDir);
  const root = workspaceRoot ? normalizeWorkspacePath(workspaceRoot) : normalizedDir;

  let dirents;
  try {
    dirents = await fs.promises.readdir(normalizedDir, { withFileTypes: true });
  } catch (err) {
    throw new Error(`Can't read this folder: ${err.code || err.message}`);
  }

  const settledEntries = await Promise.allSettled(
    dirents.map(async (dirent) => {
      const fullPath = path.join(normalizedDir, dirent.name);
      const relativePath = path.relative(root, fullPath).split(path.sep).join('/');
      const isDir = dirent.isDirectory();
      const isSym = dirent.isSymbolicLink();
      const isIgnored = KNOWN_IGNORED_NAMES.has(dirent.name);
      const isHidden = dirent.name.startsWith('.') && dirent.name !== '.env';

      let size;
      let mtime;
      let entryError;

      try {
        if (!isDir) {
          const st = await fs.promises.stat(fullPath);
          size = st.size;
          mtime = st.mtimeMs;
        }
      } catch (statErr) {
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

  const result = [];
  for (const item of settledEntries) {
    if (item.status === 'fulfilled') {
      result.push(item.value);
    }
  }

  result.sort((a, b) => {
    const aIsDir = a.kind === 'dir' ? 0 : 1;
    const bIsDir = b.kind === 'dir' ? 0 : 1;
    if (aIsDir !== bIsDir) return aIsDir - bIsDir;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });

  return result;
}
