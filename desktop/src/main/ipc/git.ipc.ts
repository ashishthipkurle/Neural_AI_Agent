import { IpcMain } from 'electron'
import { execFile } from 'child_process'
import path from 'path'
import fs from 'fs'

export interface GitStatusFile {
    path: string
    status: 'M' | 'A' | 'D' | 'R' | 'C' | 'U' | '?'
    staged: boolean
    oldPath?: string
}

export interface GitStatusResult {
    isRepo: boolean
    branch: string
    upstream?: string
    ahead: number
    behind: number
    staged: GitStatusFile[]
    unstaged: GitStatusFile[]
    untracked: { path: string }[]
}

export interface GitDiffResult {
    diff: string
    original: string
    modified: string
}

export interface GitBranchesResult {
    current: string
    local: string[]
    remote: string[]
}

/**
 * Pure parser for `git status --porcelain=v1 -b -u`
 */
export function parseGitStatus(output: string): Omit<GitStatusResult, 'isRepo'> {
    const lines = output.split(/\r?\n/).filter(line => line.length > 0)
    let branch = 'HEAD'
    let upstream: string | undefined = undefined
    let ahead = 0
    let behind = 0
    const staged: GitStatusFile[] = []
    const unstaged: GitStatusFile[] = []
    const untracked: { path: string }[] = []

    for (const line of lines) {
        if (line.startsWith('## ')) {
            const branchLine = line.substring(3).trim()
            if (branchLine.startsWith('Initial commit on ') || branchLine.startsWith('No commits yet on ')) {
                branch = branchLine.split(' on ')[1] || 'main'
            } else if (branchLine.startsWith('HEAD (no branch)') || branchLine.startsWith('HEAD (detached')) {
                branch = 'HEAD (detached)'
            } else {
                // e.g. "main...origin/main [ahead 1, behind 2]" or "main"
                const parts = branchLine.split(' ')
                const branchSpec = parts[0]
                if (branchSpec.includes('...')) {
                    const [local, remote] = branchSpec.split('...')
                    branch = local
                    upstream = remote
                } else {
                    branch = branchSpec
                }

                const aheadMatch = branchLine.match(/ahead\s+(\d+)/)
                if (aheadMatch) ahead = parseInt(aheadMatch[1], 10)

                const behindMatch = branchLine.match(/behind\s+(\d+)/)
                if (behindMatch) behind = parseInt(behindMatch[1], 10)
            }
            continue
        }

        if (line.length < 3) continue

        const x = line[0]
        const y = line[1]
        let filePath = line.substring(3).trim()
        let oldPath: string | undefined = undefined

        if (filePath.includes(' -> ')) {
            const arrowParts = filePath.split(' -> ')
            oldPath = arrowParts[0].trim().replace(/^"|"$/g, '')
            filePath = arrowParts[1].trim().replace(/^"|"$/g, '')
        } else {
            filePath = filePath.replace(/^"|"$/g, '')
        }

        // Untracked
        if (x === '?' && y === '?') {
            untracked.push({ path: filePath })
            continue
        }

        // Staged changes (X)
        if (x !== ' ' && x !== '?' && x !== '!') {
            staged.push({
                path: filePath,
                status: x as GitStatusFile['status'],
                staged: true,
                oldPath
            })
        }

        // Unstaged changes (Y)
        if (y !== ' ' && y !== '?' && y !== '!') {
            unstaged.push({
                path: filePath,
                status: y as GitStatusFile['status'],
                staged: false
            })
        }
    }

    return {
        branch,
        upstream,
        ahead,
        behind,
        staged,
        unstaged,
        untracked
    }
}

/**
 * Execute git command with argument array safely
 */
function runGit(cwd: string, args: string[]): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    return new Promise((resolve) => {
        execFile('git', args, { cwd, windowsHide: true, maxBuffer: 15 * 1024 * 1024 }, (err, stdout, stderr) => {
            const exitCode = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0
            resolve({
                stdout: stdout || '',
                stderr: stderr || '',
                exitCode
            })
        })
    })
}

export function registerGitHandlers(ipcMain: IpcMain): void {
    // Check if git repo & get status
    ipcMain.handle('git:status', async (_, rootPath: string): Promise<GitStatusResult> => {
        if (!rootPath || typeof rootPath !== 'string') {
            return { isRepo: false, branch: '', ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [] }
        }

        try {
            const check = await runGit(rootPath, ['rev-parse', '--is-inside-work-tree'])
            if (check.exitCode !== 0 || !check.stdout.includes('true')) {
                return { isRepo: false, branch: '', ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [] }
            }

            const statusRes = await runGit(rootPath, ['status', '--porcelain=v1', '-b', '-u'])
            const parsed = parseGitStatus(statusRes.stdout)

            return {
                isRepo: true,
                ...parsed
            }
        } catch (err) {
            console.error('git:status error:', err)
            return { isRepo: false, branch: '', ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [] }
        }
    })

    // Get file diff and contents for Monaco DiffEditor
    ipcMain.handle('git:diff', async (_, { rootPath, filePath, staged }: { rootPath: string; filePath: string; staged?: boolean }): Promise<GitDiffResult> => {
        if (!rootPath || !filePath) {
            return { diff: '', original: '', modified: '' }
        }

        try {
            const diffArgs = staged
                ? ['diff', '--cached', '--', filePath]
                : ['diff', '--', filePath]

            const diffRes = await runGit(rootPath, diffArgs)

            let original = ''
            let modified = ''

            const fullPath = path.isAbsolute(filePath) ? filePath : path.join(rootPath, filePath)

            if (staged) {
                // Original is HEAD:filePath
                const origRes = await runGit(rootPath, ['show', `HEAD:${filePath}`])
                original = origRes.exitCode === 0 ? origRes.stdout : ''
                // Modified is index content: :filePath
                const modRes = await runGit(rootPath, ['show', `:${filePath}`])
                modified = modRes.exitCode === 0 ? modRes.stdout : ''
            } else {
                // Original is staged index or HEAD
                const origRes = await runGit(rootPath, ['show', `:${filePath}`])
                if (origRes.exitCode === 0) {
                    original = origRes.stdout
                } else {
                    const headRes = await runGit(rootPath, ['show', `HEAD:${filePath}`])
                    original = headRes.exitCode === 0 ? headRes.stdout : ''
                }
                // Modified is disk content
                if (fs.existsSync(fullPath)) {
                    try {
                        modified = await fs.promises.readFile(fullPath, 'utf-8')
                    } catch {
                        modified = ''
                    }
                }
            }

            return {
                diff: diffRes.stdout,
                original,
                modified
            }
        } catch (err) {
            console.error('git:diff error:', err)
            return { diff: '', original: '', modified: '' }
        }
    })

    // Stage file(s)
    ipcMain.handle('git:stage', async (_, { rootPath, filePaths }: { rootPath: string; filePaths: string[] }) => {
        if (!rootPath || !Array.isArray(filePaths) || filePaths.length === 0) return { success: false }
        const res = await runGit(rootPath, ['add', '--', ...filePaths])
        return { success: res.exitCode === 0, error: res.stderr }
    })

    // Stage all
    ipcMain.handle('git:stageAll', async (_, rootPath: string) => {
        if (!rootPath) return { success: false }
        const res = await runGit(rootPath, ['add', '-A'])
        return { success: res.exitCode === 0, error: res.stderr }
    })

    // Unstage file(s)
    ipcMain.handle('git:unstage', async (_, { rootPath, filePaths }: { rootPath: string; filePaths: string[] }) => {
        if (!rootPath || !Array.isArray(filePaths) || filePaths.length === 0) return { success: false }
        let res = await runGit(rootPath, ['restore', '--staged', '--', ...filePaths])
        if (res.exitCode !== 0) {
            res = await runGit(rootPath, ['reset', 'HEAD', '--', ...filePaths])
        }
        return { success: res.exitCode === 0, error: res.stderr }
    })

    // Unstage all
    ipcMain.handle('git:unstageAll', async (_, rootPath: string) => {
        if (!rootPath) return { success: false }
        let res = await runGit(rootPath, ['restore', '--staged', '.'])
        if (res.exitCode !== 0) {
            res = await runGit(rootPath, ['reset', 'HEAD'])
        }
        return { success: res.exitCode === 0, error: res.stderr }
    })

    // Discard changes
    ipcMain.handle('git:discard', async (_, { rootPath, filePath, untracked }: { rootPath: string; filePath: string; untracked?: boolean }) => {
        if (!rootPath || !filePath) return { success: false }
        if (untracked) {
            const fullPath = path.isAbsolute(filePath) ? filePath : path.join(rootPath, filePath)
            try {
                if (fs.existsSync(fullPath)) {
                    const stat = await fs.promises.stat(fullPath)
                    if (stat.isDirectory()) {
                        await fs.promises.rm(fullPath, { recursive: true, force: true })
                    } else {
                        await fs.promises.unlink(fullPath)
                    }
                }
                return { success: true }
            } catch (err: any) {
                return { success: false, error: err.message }
            }
        } else {
            let res = await runGit(rootPath, ['restore', '--', filePath])
            if (res.exitCode !== 0) {
                res = await runGit(rootPath, ['checkout', '--', filePath])
            }
            return { success: res.exitCode === 0, error: res.stderr }
        }
    })

    // Commit
    ipcMain.handle('git:commit', async (_, { rootPath, message, amend }: { rootPath: string; message: string; amend?: boolean }) => {
        if (!rootPath || !message?.trim()) return { success: false, error: 'Commit message required' }
        const args = ['commit', '-m', message.trim()]
        if (amend) args.push('--amend')
        const res = await runGit(rootPath, args)
        return { success: res.exitCode === 0, stdout: res.stdout, error: res.stderr }
    })

    // List branches
    ipcMain.handle('git:branches', async (_, rootPath: string): Promise<GitBranchesResult> => {
        if (!rootPath) return { current: '', local: [], remote: [] }
        try {
            const res = await runGit(rootPath, ['branch', '-a', '--no-color'])
            if (res.exitCode !== 0) return { current: '', local: [], remote: [] }

            let current = ''
            const local: string[] = []
            const remote: string[] = []

            const lines = res.stdout.split(/\r?\n/)
            for (const line of lines) {
                const trimmed = line.trim()
                if (!trimmed) continue

                const isCurrent = line.startsWith('* ')
                const branchName = trimmed.replace(/^\*\s+/, '')

                if (isCurrent) {
                    current = branchName
                }

                if (branchName.startsWith('remotes/')) {
                    const cleaned = branchName.replace(/^remotes\//, '')
                    if (!cleaned.includes('HEAD ->')) {
                        remote.push(cleaned)
                    }
                } else {
                    local.push(branchName)
                }
            }

            return { current, local, remote }
        } catch (err) {
            console.error('git:branches error:', err)
            return { current: '', local: [], remote: [] }
        }
    })

    // Checkout branch
    ipcMain.handle('git:checkout', async (_, { rootPath, branch }: { rootPath: string; branch: string }) => {
        if (!rootPath || !branch) return { success: false }
        const res = await runGit(rootPath, ['checkout', branch])
        return { success: res.exitCode === 0, stdout: res.stdout, error: res.stderr }
    })

    // Create and checkout branch
    ipcMain.handle('git:createBranch', async (_, { rootPath, branch }: { rootPath: string; branch: string }) => {
        if (!rootPath || !branch) return { success: false }
        const res = await runGit(rootPath, ['checkout', '-b', branch])
        return { success: res.exitCode === 0, stdout: res.stdout, error: res.stderr }
    })

    // Sync (pull, push, fetch)
    ipcMain.handle('git:sync', async (_, { rootPath, action }: { rootPath: string; action: 'push' | 'pull' | 'fetch' }) => {
        if (!rootPath) return { success: false }
        const res = await runGit(rootPath, [action])
        return { success: res.exitCode === 0, stdout: res.stdout, error: res.stderr }
    })

    // Git init
    ipcMain.handle('git:init', async (_, rootPath: string) => {
        if (!rootPath) return { success: false }
        const res = await runGit(rootPath, ['init'])
        return { success: res.exitCode === 0, stdout: res.stdout, error: res.stderr }
    })
}
