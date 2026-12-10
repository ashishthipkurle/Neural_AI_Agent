import { IpcMain, dialog, BrowserWindow, shell, IpcMainInvokeEvent } from 'electron'
import { readdir, readFile, writeFile, mkdir, access, rename, rm, stat, cp } from 'fs/promises'
import { join, isAbsolute, normalize, dirname, relative, basename } from 'path'
import { listDirSafe, WorkspaceFileEntry } from '../services/workspaceListing'
import { normalizeWorkspacePath } from '../services/canonicalPath'
import { tryRipgrepSearch, readFileWithMetaSafely, readFileChunkSafely } from '../services/monorepoScale'
import { safeSendToWindow } from '../utils/safeIpcSend'

export interface FileEntry {
    name: string
    path: string
    type: 'file' | 'directory'
    kind?: 'file' | 'dir' | 'symlink'
    relativePath?: string
    size?: number
    mtime?: number
    isIgnored?: boolean
    isHidden?: boolean
    error?: string
}

export interface RecursiveFileEntry {
    name: string
    relativePath: string
    absolutePath: string
    isDirectory: boolean
}

export interface SearchMatch {
    lineNumber: number
    lineContent: string
    matchStart: number
    matchEnd: number
}

export interface FileSearchResult {
    filePath: string
    relativePath: string
    fileName: string
    matches: SearchMatch[]
}

export interface WorkspaceSearchParams {
    rootPath: string
    query: string
    isRegex?: boolean
    isCaseSensitive?: boolean
    isWholeWord?: boolean
    includeGlob?: string
    excludeGlob?: string
    maxResults?: number
}

const IGNORED_NAMES = new Set([
    'node_modules',
    '.git',
    'dist',
    'target',
    'venv',
    '.venv',
    '__pycache__',
    '.vscode',
    '.idea',
    '.next',
    'out',
    'build',
    '.DS_Store',
    'coverage',
    '.cache',
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock'
])

const BINARY_EXTENSIONS = new Set([
    'apk', 'exe', 'dll', 'so', 'dylib', 'bin', 'iso',
    'png', 'jpg', 'jpeg', 'gif', 'bmp', 'ico', 'webp', 'svg',
    'pdf', 'zip', 'tar', 'gz', '7z', 'rar',
    'mp3', 'wav', 'ogg', 'mp4', 'webm', 'mov', 'avi',
    'woff', 'woff2', 'ttf', 'eot', 'otf',
    'db', 'sqlite', 'sqlite3', 'db-wal', 'db-shm'
])

function logFsCall(event: IpcMainInvokeEvent, channel: string, args: any, resolvedPath: string, count?: number, error?: string): void {
    const record = {
        timestamp: Date.now(),
        channel,
        args,
        resolvedPath,
        entryCount: count,
        error
    }
    console.log(`[FS IPC][${channel}] path="${resolvedPath}" count=${count ?? 0}${error ? ' error=' + error : ''}`)
    try {
        const win = BrowserWindow.fromWebContents(event.sender)
        safeSendToWindow(win, 'workspace:ipcLog', record)
    } catch {}
}

function validatePath(filePath: string): boolean {
    if (!filePath || typeof filePath !== 'string') return false
    const normalized = normalizeWorkspacePath(filePath)
    return isAbsolute(normalized)
}

function matchesGlob(relPath: string, globPattern: string): boolean {
    if (!globPattern || !globPattern.trim()) return true
    const patterns = globPattern.split(',').map((p) => p.trim()).filter(Boolean)
    if (patterns.length === 0) return true

    const normalizedPath = relPath.replace(/\\/g, '/')
    return patterns.some((pattern) => {
        const cleanPattern = pattern.replace(/\\/g, '/')
        if (cleanPattern.startsWith('*.')) {
            const ext = cleanPattern.slice(1)
            return normalizedPath.endsWith(ext)
        }
        if (cleanPattern.includes('**')) {
            const regexStr = '^' + cleanPattern.replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*') + '$'
            try {
                return new RegExp(regexStr, 'i').test(normalizedPath)
            } catch {
                return false
            }
        }
        return normalizedPath.includes(cleanPattern.replace(/\*/g, ''))
    })
}

export function registerFileSystemHandlers(ipcMain: IpcMain): void {
    console.log('DEBUG: Registering FileSystem Handlers (Phase 2 Enhanced)')

    // Remove existing handlers to avoid duplicates
    const handlers = [
        'fs:openFolder',
        'fs:listDir',
        'fs:listFilesRecursive',
        'fs:readFile',
        'fs:readFileWithMeta',
        'fs:readFileChunk',
        'fs:writeFile',
        'fs:createFile',
        'fs:createFolder',
        'fs:rename',
        'fs:delete',
        'fs:reveal',
        'fs:exists',
        'fs:searchWorkspace',
        'fs:replaceInFile',
        'fs:replaceAll'
    ]
    handlers.forEach((h) => ipcMain.removeHandler(h))

    try {
        // 1. Open Folder Dialog
        ipcMain.handle('fs:openFolder', async (event) => {
            const window = BrowserWindow.fromWebContents(event.sender)
            if (!window) return null
            const result = await dialog.showOpenDialog(window, {
                properties: ['openDirectory'],
                title: 'Open Workspace Folder'
            })
            return result.canceled ? null : result.filePaths[0]
        })

        // 2. List Immediate Directory
        ipcMain.handle('fs:listDir', async (event, dirPath: string): Promise<FileEntry[]> => {
            const norm = normalizeWorkspacePath(dirPath)
            if (!validatePath(norm)) {
                logFsCall(event, 'fs:listDir', { dirPath }, norm, 0, 'Invalid path')
                throw new Error('Invalid path')
            }
            try {
                const entries = await listDirSafe(norm)
                logFsCall(event, 'fs:listDir', { dirPath }, norm, entries.length)
                return entries
            } catch (err: any) {
                logFsCall(event, 'fs:listDir', { dirPath }, norm, 0, err.message)
                throw err
            }
        })

        // 2b. Read Workspace Directory (resolves relativePath against workspace root)
        ipcMain.handle('fs:readDir', async (event, workspaceRoot: string, relativePath?: string): Promise<FileEntry[]> => {
            const normRoot = normalizeWorkspacePath(workspaceRoot)
            const target = relativePath ? join(normRoot, relativePath) : normRoot
            const normTarget = normalizeWorkspacePath(target)
            if (!validatePath(normTarget)) {
                logFsCall(event, 'fs:readDir', { workspaceRoot, relativePath }, normTarget, 0, 'Invalid path')
                throw new Error('Invalid path')
            }
            try {
                const entries = await listDirSafe(normTarget, normRoot)
                logFsCall(event, 'fs:readDir', { workspaceRoot, relativePath }, normTarget, entries.length)
                return entries
            } catch (err: any) {
                logFsCall(event, 'fs:readDir', { workspaceRoot, relativePath }, normTarget, 0, err.message)
                throw err
            }
        })

        // 3. Fast Recursive File Listing (for Quick Open / Ctrl+P)
        ipcMain.handle('fs:listFilesRecursive', async (_, rootPath: string, maxDepth = 10): Promise<RecursiveFileEntry[]> => {
            if (!validatePath(rootPath)) throw new Error('Invalid path')
            const result: RecursiveFileEntry[] = []
            const maxFiles = 12000

            async function walk(currentDir: string, currentDepth: number) {
                if (currentDepth > maxDepth || result.length >= maxFiles) return

                let entries
                try {
                    entries = await readdir(currentDir, { withFileTypes: true })
                } catch {
                    return
                }

                for (const entry of entries) {
                    if (result.length >= maxFiles) break
                    if (entry.name.startsWith('.') && entry.name !== '.env') continue
                    if (IGNORED_NAMES.has(entry.name)) continue

                    const fullPath = join(currentDir, entry.name)
                    const rel = relative(rootPath, fullPath)

                    if (entry.isDirectory()) {
                        result.push({
                            name: entry.name,
                            relativePath: rel,
                            absolutePath: fullPath,
                            isDirectory: true
                        })
                        await walk(fullPath, currentDepth + 1)
                    } else {
                        result.push({
                            name: entry.name,
                            relativePath: rel,
                            absolutePath: fullPath,
                            isDirectory: false
                        })
                    }
                }
            }

            await walk(rootPath, 0)
            return result
        })

        // 4. Read File
        ipcMain.handle('fs:readFile', async (event, filePath: string): Promise<string> => {
            const norm = normalizeWorkspacePath(filePath)
            if (!validatePath(norm)) {
                logFsCall(event, 'fs:readFile', { filePath }, norm, 0, 'Invalid path')
                throw new Error('Invalid path')
            }
            try {
                const content = await readFile(norm, 'utf-8')
                logFsCall(event, 'fs:readFile', { filePath }, norm, content.length)
                return content
            } catch (err: any) {
                logFsCall(event, 'fs:readFile', { filePath }, norm, 0, err.message)
                throw err
            }
        })

        // 5. Write File
        ipcMain.handle('fs:writeFile', async (event, filePath: string, content: string): Promise<void> => {
            const norm = normalizeWorkspacePath(filePath)
            if (!validatePath(norm)) {
                logFsCall(event, 'fs:writeFile', { filePath }, norm, 0, 'Invalid path')
                throw new Error('Invalid path')
            }
            try {
                await mkdir(dirname(norm), { recursive: true })
                await writeFile(norm, content, 'utf-8')
                logFsCall(event, 'fs:writeFile', { filePath }, norm, content.length)
            } catch (err: any) {
                logFsCall(event, 'fs:writeFile', { filePath }, norm, 0, err.message)
                throw err
            }
        })

        // 6. Create New File
        ipcMain.handle('fs:createFile', async (event, filePath: string, initialContent = ''): Promise<void> => {
            const norm = normalizeWorkspacePath(filePath)
            if (!validatePath(norm)) {
                logFsCall(event, 'fs:createFile', { filePath }, norm, 0, 'Invalid path')
                throw new Error('Invalid path')
            }
            try {
                await access(norm)
                throw new Error(`File already exists: ${basename(norm)}`)
            } catch (err: any) {
                if (err.code !== 'ENOENT') {
                    logFsCall(event, 'fs:createFile', { filePath }, norm, 0, err.message)
                    throw err
                }
            }
            try {
                await mkdir(dirname(norm), { recursive: true })
                await writeFile(norm, initialContent, 'utf-8')
                logFsCall(event, 'fs:createFile', { filePath }, norm, 1)
            } catch (err: any) {
                logFsCall(event, 'fs:createFile', { filePath }, norm, 0, err.message)
                throw err
            }
        })

        // 7. Create New Folder
        ipcMain.handle('fs:createFolder', async (event, dirPath: string): Promise<void> => {
            const norm = normalizeWorkspacePath(dirPath)
            if (!validatePath(norm)) {
                logFsCall(event, 'fs:createFolder', { dirPath }, norm, 0, 'Invalid path')
                throw new Error('Invalid path')
            }
            try {
                await mkdir(norm, { recursive: true })
                logFsCall(event, 'fs:createFolder', { dirPath }, norm, 1)
            } catch (err: any) {
                logFsCall(event, 'fs:createFolder', { dirPath }, norm, 0, err.message)
                throw err
            }
        })

        // 8. Rename Path
        ipcMain.handle('fs:rename', async (event, oldPath: string, newPath: string): Promise<void> => {
            const normOld = normalizeWorkspacePath(oldPath)
            const normNew = normalizeWorkspacePath(newPath)
            if (!validatePath(normOld) || !validatePath(normNew)) {
                logFsCall(event, 'fs:rename', { oldPath, newPath }, normOld, 0, 'Invalid path')
                throw new Error('Invalid path')
            }
            try {
                await rename(normOld, normNew)
                logFsCall(event, 'fs:rename', { oldPath, newPath }, normNew, 1)
            } catch (err: any) {
                logFsCall(event, 'fs:rename', { oldPath, newPath }, normOld, 0, err.message)
                throw err
            }
        })

        // 8b. Copy Path (File or Folder)
        ipcMain.handle('fs:copyPath', async (event, sourcePath: string, destPath: string): Promise<void> => {
            const normSrc = normalizeWorkspacePath(sourcePath)
            const normDest = normalizeWorkspacePath(destPath)
            if (!validatePath(normSrc) || !validatePath(normDest)) {
                logFsCall(event, 'fs:copyPath', { sourcePath, destPath }, normSrc, 0, 'Invalid path')
                throw new Error('Invalid path')
            }
            try {
                await cp(normSrc, normDest, { recursive: true, force: false, errorOnExist: true })
                logFsCall(event, 'fs:copyPath', { sourcePath, destPath }, normDest, 1)
            } catch (err: any) {
                logFsCall(event, 'fs:copyPath', { sourcePath, destPath }, normSrc, 0, err.message)
                throw err
            }
        })

        // 9. Delete Path (Trash to OS Recycle Bin, fallback to rm)
        ipcMain.handle('fs:delete', async (event, targetPath: string): Promise<boolean> => {
            const norm = normalizeWorkspacePath(targetPath)
            if (!validatePath(norm)) {
                logFsCall(event, 'fs:delete', { targetPath }, norm, 0, 'Invalid path')
                throw new Error('Invalid path')
            }
            try {
                if (shell && typeof shell.trashItem === 'function') {
                    await shell.trashItem(norm)
                    logFsCall(event, 'fs:delete', { targetPath }, norm, 1)
                    return true
                }
            } catch (trashErr) {
                console.warn('[fs:delete] trashItem failed, falling back to permanent rm:', trashErr)
            }
            try {
                await rm(norm, { recursive: true, force: true })
                logFsCall(event, 'fs:delete', { targetPath }, norm, 1)
                return true
            } catch (err: any) {
                logFsCall(event, 'fs:delete', { targetPath }, norm, 0, err.message)
                throw err
            }
        })

        // 10. Reveal in OS File Manager
        ipcMain.handle('fs:reveal', async (_, targetPath: string): Promise<void> => {
            if (!validatePath(targetPath)) throw new Error('Invalid path')
            shell.showItemInFolder(targetPath)
        })

        // 11. Exists Check
        ipcMain.handle('fs:exists', async (_, filePath: string): Promise<boolean> => {
            if (!validatePath(filePath)) return false
            try {
                await access(filePath)
                return true
            } catch {
                return false
            }
        })

        // 12. Full-Workspace Search
        ipcMain.handle('fs:searchWorkspace', async (_, params: WorkspaceSearchParams): Promise<FileSearchResult[]> => {
            const {
                rootPath,
                query,
                isRegex = false,
                isCaseSensitive = false,
                isWholeWord = false,
                includeGlob = '',
                excludeGlob = '',
                maxResults = 500
            } = params

            if (!validatePath(rootPath) || !query || !query.trim()) return []

            let searchRegex: RegExp
            try {
                let patternStr = isRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
                if (isWholeWord) {
                    patternStr = `\\b${patternStr}\\b`
                }
                searchRegex = new RegExp(patternStr, isCaseSensitive ? 'g' : 'gi')
            } catch (regexErr) {
                throw new Error(`Invalid search pattern: ${(regexErr as Error).message}`)
            }

            // Fast path: native ripgrep (rg --json) for 100k+ file monorepo scale
            const rgResults = await tryRipgrepSearch({
                rootPath,
                query,
                isRegex,
                isCaseSensitive,
                isWholeWord,
                includeGlob,
                excludeGlob,
                maxResults,
            })
            if (rgResults !== null) {
                return rgResults
            }

            const results: FileSearchResult[] = []
            let totalMatches = 0

            async function scanFile(filePath: string, relPath: string) {
                if (totalMatches >= maxResults) return

                const ext = filePath.split('.').pop()?.toLowerCase() || ''
                if (BINARY_EXTENSIONS.has(ext)) return

                try {
                    const fileStat = await stat(filePath)
                    if (fileStat.size > 2 * 1024 * 1024) return // Skip files > 2MB

                    const content = await readFile(filePath, 'utf-8')
                    // Quick check for null bytes
                    if (content.slice(0, 512).includes('\0')) return

                    const lines = content.split(/\r?\n/)
                    const fileMatches: SearchMatch[] = []

                    for (let i = 0; i < lines.length; i++) {
                        if (totalMatches >= maxResults) break
                        const line = lines[i]
                        searchRegex.lastIndex = 0

                        let match: RegExpExecArray | null
                        while ((match = searchRegex.exec(line)) !== null) {
                            fileMatches.push({
                                lineNumber: i + 1,
                                lineContent: line.slice(0, 300),
                                matchStart: match.index,
                                matchEnd: match.index + match[0].length
                            })
                            totalMatches++
                            if (match[0].length === 0) break // Prevent infinite loop on empty regex
                            if (totalMatches >= maxResults) break
                        }
                    }

                    if (fileMatches.length > 0) {
                        results.push({
                            filePath,
                            relativePath: relPath,
                            fileName: basename(filePath),
                            matches: fileMatches
                        })
                    }
                } catch {
                    // Skip unreadable files
                }
            }

            async function walk(dir: string, depth: number) {
                if (depth > 12 || totalMatches >= maxResults) return

                let entries
                try {
                    entries = await readdir(dir, { withFileTypes: true })
                } catch {
                    return
                }

                for (const entry of entries) {
                    if (totalMatches >= maxResults) break
                    if (entry.name.startsWith('.') && entry.name !== '.env') continue
                    if (IGNORED_NAMES.has(entry.name)) continue

                    const fullPath = join(dir, entry.name)
                    const rel = relative(rootPath, fullPath)

                    if (entry.isDirectory()) {
                        await walk(fullPath, depth + 1)
                    } else {
                        if (includeGlob && !matchesGlob(rel, includeGlob)) continue
                        if (excludeGlob && matchesGlob(rel, excludeGlob)) continue
                        await scanFile(fullPath, rel)
                    }
                }
            }

            await walk(rootPath, 0)
            return results
        })

        // 13. Replace in Single File
        ipcMain.handle('fs:replaceInFile', async (_, filePath: string, searchPattern: string, replacement: string, isRegex = false, isCaseSensitive = false, isWholeWord = false): Promise<number> => {
            if (!validatePath(filePath)) throw new Error('Invalid path')

            const content = await readFile(filePath, 'utf-8')
            let patternStr = isRegex ? searchPattern : searchPattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            if (isWholeWord) patternStr = `\\b${patternStr}\\b`
            const regex = new RegExp(patternStr, isCaseSensitive ? 'g' : 'gi')

            let count = 0
            const newContent = content.replace(regex, (match) => {
                count++
                return replacement
            })

            if (count > 0) {
                await writeFile(filePath, newContent, 'utf-8')
            }
            return count
        })

        // 14. Replace All across Workspace
        ipcMain.handle('fs:replaceAll', async (_, params: WorkspaceSearchParams & { replacement: string }): Promise<{ filesModified: number; totalReplacements: number }> => {
            const { rootPath, query, replacement = '', isRegex = false, isCaseSensitive = false, isWholeWord = false, includeGlob = '', excludeGlob = '' } = params
            if (!validatePath(rootPath) || !query) return { filesModified: 0, totalReplacements: 0 }

            const searchResults = await (ipcMain as any)._handlers['fs:searchWorkspace'](null, {
                rootPath,
                query,
                isRegex,
                isCaseSensitive,
                isWholeWord,
                includeGlob,
                excludeGlob,
                maxResults: 2000
            })

            let filesModified = 0
            let totalReplacements = 0

            for (const fileResult of searchResults) {
                try {
                    const replacedCount = await (ipcMain as any)._handlers['fs:replaceInFile'](
                        null,
                        fileResult.filePath,
                        query,
                        replacement,
                        isRegex,
                        isCaseSensitive,
                        isWholeWord
                    )
                    if (replacedCount > 0) {
                        filesModified++
                        totalReplacements += replacedCount
                    }
                } catch (e) {
                    console.error(`Failed to replace in ${fileResult.filePath}:`, e)
                }
            }

            return { filesModified, totalReplacements }
        })

        // 15. Large-File Safe Reader (5 MB guard — streams 512 KB preview without OOM)
        ipcMain.handle(
            'fs:readFileWithMeta',
            async (_, filePath: string, maxBytes = 5 * 1024 * 1024) => {
                const norm = normalizeWorkspacePath(filePath)
                if (!validatePath(norm)) throw new Error('Invalid path')
                return readFileWithMetaSafely(norm, maxBytes)
            }
        )

        // 16. Byte-Range Paged Chunk Reader (allows browsing 50MB+ files in 512 KB windows)
        ipcMain.handle(
            'fs:readFileChunk',
            async (_, params: { filePath: string; offsetBytes?: number; lengthBytes?: number }) => {
                const norm = normalizeWorkspacePath(String(params?.filePath || ''))
                if (!validatePath(norm)) throw new Error('Invalid path')
                return readFileChunkSafely(norm, params?.offsetBytes ?? 0, params?.lengthBytes ?? 512 * 1024)
            }
        )

    } catch (error) {
        console.error('ERROR: Failed to register FileSystem handlers:', error)
    }
}
