import path from 'node:path';

/**
 * Normalizes any Windows or POSIX path:
 * - Strips redundant trailing slashes (except root)
 * - Standardizes Windows drive letters (e.g. 'd:\' -> 'D:\')
 * - Resolves '.' and '..'
 * - Handles \\?\ long paths and UNC paths
 */
export function normalizeWorkspacePath(rawPath: string): string {
    if (!rawPath || typeof rawPath !== 'string') return '';
    let p = rawPath.trim();

    // Strip file:// prefix if present
    if (p.startsWith('file:///')) {
        p = decodeURIComponent(p.substring(8));
        // On Windows file:///D:/... becomes D:/...
        if (/^[a-zA-Z]:/.test(p)) {
            // Keep as is
        } else {
            p = '/' + p;
        }
    } else if (p.startsWith('file://')) {
        p = decodeURIComponent(p.substring(7));
    }

    // Handle extended-length path prefix \\?\
    let hasExtendedPrefix = false;
    if (p.startsWith('\\\\?\\')) {
        hasExtendedPrefix = true;
        p = p.substring(4);
    }

    // Normalize path separators based on platform
    let normalized = path.normalize(p);

    // Normalize Windows drive letter to uppercase (e.g. c:\ -> C:\)
    if (/^[a-z]:[\\\/]/i.test(normalized)) {
        normalized = normalized[0].toUpperCase() + normalized.substring(1);
    }

    // Strip trailing slash/backslash unless it's the root drive (e.g. "C:\" or "/")
    if (normalized.length > 3 && (normalized.endsWith('\\') || normalized.endsWith('/'))) {
        normalized = normalized.slice(0, -1);
    }

    if (hasExtendedPrefix) {
        return '\\\\?\\' + normalized;
    }

    return normalized;
}

/**
 * Returns a clean relative POSIX path ('dir/subdir/file.ext')
 * Useful for consistent UI tree keys regardless of OS.
 */
export function toRelativePosix(rootPath: string, fullPath: string): string {
    const normRoot = normalizeWorkspacePath(rootPath).toLowerCase();
    const normFull = normalizeWorkspacePath(fullPath);

    if (normFull.toLowerCase() === normRoot) {
        return '';
    }

    const rel = path.relative(normRoot, normFull.toLowerCase());
    // Convert Windows backslashes to POSIX forward slashes
    // Use actual path casing for the relative portion
    const actualRel = path.relative(normRoot, normFull);
    return actualRel.split(path.sep).join('/');
}

/**
 * Safe check to verify whether target is inside root directory
 */
export function isInsideWorkspace(root: string, target: string): boolean {
    const normRoot = normalizeWorkspacePath(root).toLowerCase();
    const normTarget = normalizeWorkspacePath(target).toLowerCase();

    if (normRoot === normTarget) return true;

    const rel = path.relative(normRoot, normTarget);
    return !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Joins segments and returns normalized path
 */
export function joinCanonical(base: string, ...segments: string[]): string {
    const rawJoined = path.join(base, ...segments);
    return normalizeWorkspacePath(rawJoined);
}
