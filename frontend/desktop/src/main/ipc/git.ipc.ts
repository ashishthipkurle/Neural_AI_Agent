import { IpcMain } from 'electron'
import { execFile } from 'child_process'
import path from 'path'
import fs from 'fs'
import { normalizeWorkspacePath } from '../services/canonicalPath'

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
    conflicts?: GitStatusFile[]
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

export interface GitWorktreeInfo {
    worktreePath: string
    head: string
    branch?: string
    isMain: boolean
    isBare?: boolean
    locked?: boolean
    prunable?: boolean
}

/** Pure parser for `git worktree list --porcelain` */
export function parseGitWorktreeList(output: string): GitWorktreeInfo[] {
    const blocks = (output || '')
        .replace(/\r\n/g, '\n')
        .split(/\n{2,}/)
        .map((b) => b.trim())
        .filter(Boolean)

    const items: GitWorktreeInfo[] = []
    blocks.forEach((block, idx) => {
        let worktreePath = ''
        let head = ''
        let branch: string | undefined
        let isBare = false
        let locked = false
        let prunable = false

        for (const rawLine of block.split('\n')) {
            const line = rawLine.trim()
            if (line.startsWith('worktree ')) {
                worktreePath = line.slice('worktree '.length).trim()
            } else if (line.startsWith('HEAD ')) {
                head = line.slice('HEAD '.length).trim()
            } else if (line.startsWith('branch ')) {
                branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '')
            } else if (line === 'bare') {
                isBare = true
            } else if (line === 'locked' || line.startsWith('locked ')) {
                locked = true
            } else if (line === 'prunable' || line.startsWith('prunable ')) {
                prunable = true
            }
        }
        if (worktreePath) {
            items.push({
                worktreePath,
                head,
                branch,
                isMain: idx === 0,
                isBare,
                locked,
                prunable,
            })
        }
    })
    return items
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
    const conflicts: GitStatusFile[] = []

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

        // Merge conflicts (UU, AA, DD, AU, UA, DU, UD)
        if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) {
            conflicts.push({
                path: filePath,
                status: 'U',
                staged: false,
                oldPath
            })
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
        untracked,
        conflicts
    }
}

/** Pure helper: convert SSH or HTTPS git remote URL into a web PR/compare URL. */
export function buildPullRequestCompareUrl(
    remoteUrl: string,
    branch: string,
    baseBranch = 'main'
): string | null {
    const raw = (remoteUrl || '').trim().replace(/\.git$/i, '')
    if (!raw || !branch) return null

    let webBase: string | null = null
    const scpMatch = raw.match(/^git@([^:]+):(.+)$/i)
    if (scpMatch) {
        webBase = `https://${scpMatch[1]}/${scpMatch[2]}`
    } else if (/^ssh:\/\/git@([^/]+)\/(.+)$/i.test(raw)) {
        const m = raw.match(/^ssh:\/\/git@([^/]+)\/(.+)$/i)!
        webBase = `https://${m[1]}/${m[2]}`
    } else if (/^https?:\/\//i.test(raw)) {
        webBase = raw.replace(/^(https?:\/\/)[^@]+@/i, '$1')
    }
    if (!webBase) return null

    const encBase = encodeURIComponent(baseBranch || 'main')
    const encHead = encodeURIComponent(branch)
    if (/gitlab/i.test(webBase)) {
        return `${webBase}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encHead}&merge_request%5Btarget_branch%5D=${encBase}`
    }
    if (/bitbucket/i.test(webBase)) {
        return `${webBase}/pull-requests/new?source=${encHead}&dest=${encBase}`
    }
    return `${webBase}/compare/${encBase}...${encHead}?expand=1`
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
            return { isRepo: false, branch: '', ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [], conflicts: [] }
        }

        const normRoot = normalizeWorkspacePath(rootPath)
        if (!normRoot || !fs.existsSync(normRoot)) {
            return { isRepo: false, branch: '', ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [], conflicts: [] }
        }

        try {
            const topLevelRes = await runGit(normRoot, ['rev-parse', '--show-toplevel'])
            if (topLevelRes.exitCode !== 0) {
                return { isRepo: false, branch: '', ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [], conflicts: [] }
            }

            const repoTopLevel = normalizeWorkspacePath(topLevelRes.stdout.trim())
            // CRITICAL: Only accept this repo if repoTopLevel matches normRoot or normRoot is inside repoTopLevel.
            // If repoTopLevel is outside normRoot, do NOT adopt it as this workspace's git repo!
            if (repoTopLevel.toLowerCase() !== normRoot.toLowerCase() && !normRoot.toLowerCase().startsWith(repoTopLevel.toLowerCase())) {
                return { isRepo: false, branch: '', ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [], conflicts: [] }
            }

            const statusRes = await runGit(normRoot, ['status', '--porcelain=v1', '-b', '-u'])
            const parsed = parseGitStatus(statusRes.stdout)

            return {
                isRepo: true,
                ...parsed
            }
        } catch (err) {
            console.error('git:status error:', err)
            return { isRepo: false, branch: '', ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [], conflicts: [] }
        }
    })

    // Initialize git repository
    ipcMain.handle('git:init', async (_, rootPath: string): Promise<{ success: boolean; branch?: string; error?: string }> => {
        const normRoot = normalizeWorkspacePath(rootPath)
        if (!normRoot || !fs.existsSync(normRoot)) {
            return { success: false, error: 'Directory does not exist' }
        }
        try {
            const res = await runGit(normRoot, ['init', '-b', 'master'])
            return { success: res.exitCode === 0, branch: 'master', error: res.exitCode === 0 ? undefined : res.stderr }
        } catch (err: any) {
            return { success: false, error: err.message }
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

    const readRemotes = async (rootPath: string) => {
        const res = await runGit(rootPath, ['remote', '-v'])
        if (res.exitCode !== 0) return []
        const byName = new Map<string, { name: string; fetchUrl: string; pushUrl: string }>()
        for (const rawLine of res.stdout.split(/\r?\n/)) {
            const match = rawLine.match(/^([^\s]+)\s+(.+?)\s+\((fetch|push)\)$/)
            if (!match) continue
            const [, name, remoteUrl, kind] = match
            const entry = byName.get(name) || { name, fetchUrl: '', pushUrl: '' }
            if (kind === 'fetch') entry.fetchUrl = remoteUrl.trim()
            else entry.pushUrl = remoteUrl.trim()
            byName.set(name, entry)
        }
        return Array.from(byName.values())
    }

    // List configured remotes (e.g. origin -> GitHub URL)
    ipcMain.handle('git:remotes', async (_, rootPath: string) => {
        if (!rootPath) return { remotes: [] }
        return { remotes: await readRemotes(rootPath) }
    })

    // Add or update a Git remote (defaults to origin)
    ipcMain.handle(
        'git:setRemote',
        async (_, { rootPath, name = 'origin', url }: { rootPath: string; name?: string; url: string }) => {
            if (!rootPath) return { success: false, error: 'Workspace path missing', remotes: [] }
            const cleanUrl = (url || '').trim()
            const remoteName = (name || 'origin').trim()
            if (!cleanUrl) {
                return { success: false, error: 'Repository URL is required', remotes: await readRemotes(rootPath) }
            }
            if (/[\s\r\n]/.test(cleanUrl)) {
                return { success: false, error: 'Repository URL cannot contain spaces', remotes: await readRemotes(rootPath) }
            }
            if (!/^[a-zA-Z0-9._-]+$/.test(remoteName)) {
                return { success: false, error: 'Invalid remote name', remotes: await readRemotes(rootPath) }
            }
            const existing = await readRemotes(rootPath)
            const args = existing.some((r) => r.name === remoteName)
                ? ['remote', 'set-url', remoteName, cleanUrl]
                : ['remote', 'add', remoteName, cleanUrl]
            const res = await runGit(rootPath, args)
            return {
                success: res.exitCode === 0,
                error: res.stderr,
                remotes: await readRemotes(rootPath)
            }
        }
    )

    // Sync (pull, push, fetch)
    ipcMain.handle('git:sync', async (_, { rootPath, action }: { rootPath: string; action: 'push' | 'pull' | 'fetch' }) => {
        if (!rootPath) return { success: false }
        const remotes = await readRemotes(rootPath)
        if (remotes.length === 0) {
            return {
                success: false,
                needsRemote: true,
                error: 'No remote repository linked. Connect a GitHub repository URL first.'
            }
        }

        let res = await runGit(rootPath, [action])
        if (
            res.exitCode !== 0 &&
            action === 'push' &&
            /no upstream branch|set-upstream|No configured push destination/i.test(res.stderr)
        ) {
            const branchRes = await runGit(rootPath, ['rev-parse', '--abbrev-ref', 'HEAD'])
            const currentBranch = branchRes.stdout.trim()
            const targetRemote = remotes.find((r) => r.name === 'origin')?.name || remotes[0].name
            if (branchRes.exitCode === 0 && currentBranch && currentBranch !== 'HEAD') {
                res = await runGit(rootPath, ['push', '-u', targetRemote, currentBranch])
            }
        }
        return { success: res.exitCode === 0, stdout: res.stdout, error: res.stderr }
    })

    // Git log for Visual Git Graph (DAG commits)
    ipcMain.handle('git:log', async (_, { rootPath, maxCount = 150 }: { rootPath: string; maxCount?: number }) => {
        if (!rootPath) return { commits: [] }
        try {
            const res = await runGit(rootPath, [
                'log',
                `--max-count=${maxCount}`,
                '--date=iso',
                '--format=%H|%h|%p|%an|%ae|%ad|%s|%d'
            ])
            if (res.exitCode !== 0) return { commits: [] }

            const lines = res.stdout.split(/\r?\n/).filter(Boolean)
            const commits = lines.map((line) => {
                const parts = line.split('|')
                const hash = parts[0] || ''
                const shortHash = parts[1] || hash.slice(0, 7)
                const parents = (parts[2] || '').split(' ').filter(Boolean)
                const author = parts[3] || ''
                const email = parts[4] || ''
                const date = parts[5] || ''
                const subject = parts[6] || ''
                const refsRaw = parts[7] || ''

                const refs = refsRaw
                    .replace(/^\s*\(/, '')
                    .replace(/\)\s*$/, '')
                    .split(',')
                    .map((r) => r.trim())
                    .filter(Boolean)

                return {
                    hash,
                    shortHash,
                    parents,
                    author,
                    email,
                    date,
                    subject,
                    refs
                }
            })

            return { commits }
        } catch (err) {
            console.error('git:log error:', err)
            return { commits: [] }
        }
    })

    // Git commit details (changed files)
    ipcMain.handle('git:commitDetails', async (_, { rootPath, hash }: { rootPath: string; hash: string }) => {
        if (!rootPath || !hash) return { files: [] }
        try {
            const res = await runGit(rootPath, ['show', '--stat', '--oneline', '--name-status', hash])
            if (res.exitCode !== 0) return { files: [] }

            const lines = res.stdout.split(/\r?\n/)
            const files: Array<{ path: string; status: string }> = []
            for (const line of lines) {
                const match = line.match(/^([MADRCU])\s+(.+)$/)
                if (match) {
                    files.push({
                        status: match[1],
                        path: match[2].trim()
                    })
                }
            }
            return { files }
        } catch (err) {
            return { files: [] }
        }
    })

    // Git Worktree List
    ipcMain.handle('git:worktreeList', async (_, rootPath: string) => {
        if (!rootPath) return { worktrees: [] }
        const res = await runGit(rootPath, ['worktree', 'list', '--porcelain'])
        if (res.exitCode !== 0) return { worktrees: [], error: res.stderr }
        return { worktrees: parseGitWorktreeList(res.stdout) }
    })

    // Create isolated Git worktree (used for parallel agents & branches)
    ipcMain.handle(
        'git:worktreeCreate',
        async (
            _,
            params: { rootPath: string; branchName: string; worktreePath?: string; baseRef?: string }
        ) => {
            const { rootPath, branchName, baseRef } = params || {}
            if (!rootPath || !branchName?.trim()) {
                return { success: false, error: 'rootPath and branchName are required' }
            }
            const cleanBranch = branchName
                .trim()
                .replace(/[^a-zA-Z0-9/_-]+/g, '-')
                .replace(/^-+|-+$/g, '')
            const slug = cleanBranch.replace(/[\\/]+/g, '-')
            const targetPath = params.worktreePath
                ? path.resolve(params.worktreePath)
                : path.join(path.dirname(rootPath), `${path.basename(rootPath)}.wt-${slug}-${Date.now().toString(36)}`)

            fs.mkdirSync(path.dirname(targetPath), { recursive: true })
            const curBranchRes = await runGit(rootPath, ['rev-parse', '--abbrev-ref', 'HEAD'])
            const baseBranch = curBranchRes.exitCode === 0 ? curBranchRes.stdout.trim() : 'HEAD'

            const args = ['worktree', 'add', '-b', cleanBranch, targetPath]
            if (baseRef && baseRef.trim()) args.push(baseRef.trim())
            const res = await runGit(rootPath, args)
            return {
                success: res.exitCode === 0,
                worktreePath: targetPath,
                branch: cleanBranch,
                baseBranch,
                stdout: res.stdout,
                error: res.exitCode === 0 ? undefined : res.stderr || res.stdout,
            }
        }
    )

    // Diff worktree changes vs base branch (committed + uncommitted)
    ipcMain.handle(
        'git:worktreeDiff',
        async (_, params: { rootPath: string; worktreePath: string; branch?: string; baseBranch?: string }) => {
            const { rootPath, worktreePath, branch, baseBranch } = params || {}
            if (!worktreePath) return { diff: '', files: [] }
            const workingDiff = await runGit(worktreePath, ['diff', 'HEAD'])
            const branchDiff =
                rootPath && branch && baseBranch
                    ? await runGit(rootPath, ['diff', `${baseBranch}...${branch}`])
                    : { exitCode: 0, stdout: '', stderr: '' }
            const st = await runGit(worktreePath, ['status', '--porcelain=v1', '-u'])
            return {
                diff: [branchDiff.stdout, workingDiff.stdout].filter(Boolean).join('\n'),
                statusLines: st.stdout.split(/\r?\n/).filter(Boolean),
            }
        }
    )

    // Commit pending worktree edits (if needed) and merge worktree branch into current branch
    ipcMain.handle(
        'git:worktreeMerge',
        async (
            _,
            params: { rootPath: string; worktreePath?: string; branch: string; commitMessage?: string }
        ) => {
            const { rootPath, worktreePath, branch, commitMessage } = params || {}
            if (!rootPath || !branch) {
                return { success: false, error: 'rootPath and branch are required' }
            }
            if (worktreePath && fs.existsSync(worktreePath)) {
                const st = await runGit(worktreePath, ['status', '--porcelain'])
                if (st.exitCode === 0 && st.stdout.trim()) {
                    await runGit(worktreePath, ['add', '-A'])
                    const commitRes = await runGit(worktreePath, [
                        'commit',
                        '-m',
                        commitMessage || `Shilpi worktree changes (${branch})`,
                    ])
                    if (commitRes.exitCode !== 0 && !/nothing to commit/i.test(commitRes.stdout + commitRes.stderr)) {
                        return { success: false, error: commitRes.stderr || commitRes.stdout }
                    }
                }
            }
            const mergeRes = await runGit(rootPath, [
                'merge',
                '--no-ff',
                branch,
                '-m',
                `Merge Shilpi worktree '${branch}'`,
            ])
            return {
                success: mergeRes.exitCode === 0,
                stdout: mergeRes.stdout,
                error: mergeRes.exitCode === 0 ? undefined : mergeRes.stderr || mergeRes.stdout,
            }
        }
    )

    // Remove Git worktree and optionally delete branch
    ipcMain.handle(
        'git:worktreeRemove',
        async (_, params: { rootPath: string; worktreePath: string; branch?: string; deleteBranch?: boolean }) => {
            const { rootPath, worktreePath, branch, deleteBranch } = params || {}
            if (!rootPath || !worktreePath) {
                return { success: false, error: 'rootPath and worktreePath are required' }
            }
            const rmRes = await runGit(rootPath, ['worktree', 'remove', '--force', worktreePath])
            if (deleteBranch && branch) {
                await runGit(rootPath, ['branch', '-D', branch])
            }
            return {
                success: rmRes.exitCode === 0,
                error: rmRes.exitCode === 0 ? undefined : rmRes.stderr || rmRes.stdout,
            }
        }
    )

    // Create Pull Request from branch / worktree via gh CLI or fallback compare URL
    ipcMain.handle(
        'git:createPullRequest',
        async (
            _,
            params: {
                rootPath: string
                worktreePath?: string
                branch: string
                baseBranch?: string
                title?: string
                body?: string
                pushBranch?: boolean
            }
        ) => {
            const { rootPath, worktreePath, branch, title, body, pushBranch = true } = params || {}
            if (!rootPath || !branch) {
                return { success: false, error: 'rootPath and branch are required' }
            }
            const repoDir = worktreePath && fs.existsSync(worktreePath) ? worktreePath : rootPath

            if (worktreePath && fs.existsSync(worktreePath)) {
                const st = await runGit(worktreePath, ['status', '--porcelain'])
                if (st.stdout.trim()) {
                    await runGit(worktreePath, ['add', '-A'])
                    await runGit(worktreePath, [
                        'commit',
                        '-m',
                        title || `Shilpi worktree changes (${branch})`,
                    ])
                }
            }

            let baseBranch = (params.baseBranch || '').trim()
            if (!baseBranch) {
                const headRef = await runGit(rootPath, ['rev-parse', '--abbrev-ref', 'HEAD'])
                baseBranch = headRef.exitCode === 0 && headRef.stdout.trim() && headRef.stdout.trim() !== branch
                    ? headRef.stdout.trim()
                    : 'main'
            }

            const remoteRes = await runGit(rootPath, ['remote', 'get-url', 'origin'])
            const remoteUrl = remoteRes.exitCode === 0 ? remoteRes.stdout.trim() : ''

            if (pushBranch && remoteUrl) {
                await runGit(repoDir, ['push', '-u', 'origin', branch])
            }

            const ghResult = await new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve) => {
                execFile(
                    'gh',
                    [
                        'pr',
                        'create',
                        '--title',
                        title || `Shilpi: ${branch}`,
                        '--body',
                        body || `Automated changes from Shilpi parallel agent on branch \`${branch}\`.`,
                        '--base',
                        baseBranch,
                        '--head',
                        branch,
                    ],
                    { cwd: rootPath, windowsHide: true, timeout: 15000 },
                    (err, stdout, stderr) => {
                        const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0
                        resolve({ exitCode: code, stdout: stdout || '', stderr: stderr || '' })
                    }
                )
            })

            if (ghResult.exitCode === 0) {
                const urlMatch = ghResult.stdout.match(/https?:\/\/\S+/)
                return {
                    success: true,
                    method: 'gh_cli',
                    url: urlMatch ? urlMatch[0] : ghResult.stdout.trim(),
                    message: 'Pull request created via GitHub CLI.',
                }
            }

            const compareUrl = buildPullRequestCompareUrl(remoteUrl, branch, baseBranch)
            if (compareUrl) {
                return {
                    success: true,
                    method: 'compare_url',
                    url: compareUrl,
                    message: `Compare PR link ready for ${branch} -> ${baseBranch}.`,
                }
            }

            return {
                success: false,
                error: ghResult.stderr.trim() || 'No git origin remote configured to open a pull request.',
            }
        }
    )
}
