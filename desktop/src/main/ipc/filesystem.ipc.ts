import { IpcMain, dialog, BrowserWindow, shell } from 'electron'
import { readdir, readFile, writeFile, mkdir, access, rename, rm, stat } from 'fs/promises'
import { join, isAbsolute, normalize, dirname, relative, basename } from 'path'

export interface FileEntry {
    name: string
    path: string
    type: 'file' | 'directory'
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
    'png', 'jpg', 'jpeg', 'gif', 'bmp', 'ico', 'webp', 'svg',
    'pdf', 'zip', 'tar', 'gz', '7z', 'rar',
    'exe', 'dll', 'so', 'dylib', 'bin', 'iso',
    'mp3', 'wav', 'ogg', 'mp4', 'webm', 'mov', 'avi',
    'woff', 'woff2', 'ttf', 'eot', 'otf',
    'db', 'sqlite', 'sqlite3', 'db-wal', 'db-shm'
])

function validatePath(filePath: string): boolean {
    if (!filePath || typeof filePath !== 'string') return false
    const normalized = normalize(filePath)
    return isAbsolute(normalized) && !normalized.includes('..')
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
        ipcMain.handle('fs:listDir', async (_, dirPath: string): Promise<FileEntry[]> => {
            if (!validatePath(dirPath)) throw new Error('Invalid path')
            const entries = await readdir(dirPath, { withFileTypes: true })
            const result: FileEntry[] = []

            for (const entry of entries) {
                if (entry.name.startsWith('.') && entry.name !== '.env') continue
                if (IGNORED_NAMES.has(entry.name)) continue

                result.push({
                    name: entry.name,
                    path: join(dirPath, entry.name),
                    type: entry.isDirectory() ? 'directory' : 'file'
                })
            }

            result.sort((a, b) => {
                if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
                return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
            })

            return result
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
        ipcMain.handle('fs:readFile', async (_, filePath: string): Promise<string> => {
            if (!validatePath(filePath)) throw new Error('Invalid path')
            return readFile(filePath, 'utf-8')
        })

        // 5. Write File
        ipcMain.handle('fs:writeFile', async (_, filePath: string, content: string): Promise<void> => {
            if (!validatePath(filePath)) throw new Error('Invalid path')
            await mkdir(dirname(filePath), { recursive: true })
            await writeFile(filePath, content, 'utf-8')
        })

        // 6. Create New File
        ipcMain.handle('fs:createFile', async (_, filePath: string, initialContent = ''): Promise<void> => {
            if (!validatePath(filePath)) throw new Error('Invalid path')
            try {
                await access(filePath)
                throw new Error(`File already exists: ${basename(filePath)}`)
            } catch (err: any) {
                if (err.code !== 'ENOENT') throw err
            }
            await mkdir(dirname(filePath), { recursive: true })
            await writeFile(filePath, initialContent, 'utf-8')
        })

        // 7. Create New Folder
        ipcMain.handle('fs:createFolder', async (_, dirPath: string): Promise<void> => {
            if (!validatePath(dirPath)) throw new Error('Invalid path')
            await mkdir(dirPath, { recursive: true })
        })

        // 8. Rename Path
        ipcMain.handle('fs:rename', async (_, oldPath: string, newPath: string): Promise<void> => {
            if (!validatePath(oldPath) || !validatePath(newPath)) throw new Error('Invalid path')
            await rename(oldPath, newPath)
        })

        // 9. Delete Path (Trash to OS Recycle Bin, fallback to rm)
        ipcMain.handle('fs:delete', async (_, targetPath: string): Promise<boolean> => {
            if (!validatePath(targetPath)) throw new Error('Invalid path')
            try {
                if (shell && typeof shell.trashItem === 'function') {
                    await shell.trashItem(targetPath)
                    return true
                }
            } catch (trashErr) {
                console.warn('[fs:delete] trashItem failed, falling back to permanent rm:', trashErr)
            }
            await rm(targetPath, { recursive: true, force: true })
            return true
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

    } catch (error) {
        console.error('ERROR: Failed to register FileSystem handlers:', error)
    }
}
