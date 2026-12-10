import { existsSync } from 'fs'
import { spawn } from 'child_process'
import { stat, readFile, open } from 'fs/promises'
import { join, isAbsolute, relative, basename } from 'path'

export interface RipgrepMatchItem {
    lineNumber: number
    lineContent: string
    matchStart: number
    matchEnd: number
}

export interface RipgrepFileResult {
    filePath: string
    relativePath: string
    fileName: string
    matches: RipgrepMatchItem[]
}

export const IGNORED_SEARCH_DIRS = new Set([
    '.git',
    'node_modules',
    '.next',
    'dist',
    'out',
    'build',
    '__pycache__',
    '.venv',
    'venv',
    'coverage',
])

let cachedRgCommand: string | null | undefined = undefined

export function resolveRipgrepCommand(): string | null {
    if (cachedRgCommand !== undefined) return cachedRgCommand
    const candidates: string[] = []
    const exeName = process.platform === 'win32' ? 'rg.exe' : 'rg'
    candidates.push(
        join(process.cwd(), 'node_modules', '@vscode', 'ripgrep', 'bin', exeName),
        join(process.cwd(), 'desktop', 'node_modules', '@vscode', 'ripgrep', 'bin', exeName)
    )
    for (const c of candidates) {
        if (existsSync(c)) {
            cachedRgCommand = c
            return c
        }
    }
    if (process.platform === 'win32') {
        const systemCandidates = [
            'C:\\Program Files\\Git\\usr\\bin\\rg.exe',
            'C:\\ProgramData\\chocolatey\\bin\\rg.exe',
        ]
        for (const sc of systemCandidates) {
            if (existsSync(sc)) {
                cachedRgCommand = sc
                return sc
            }
        }
    }
    cachedRgCommand = 'rg'
    return 'rg'
}

export function parseRipgrepJsonOutput(
    stdout: string,
    rootPath: string,
    maxResults = 1000
): RipgrepFileResult[] {
    const byFile = new Map<string, RipgrepFileResult>()
    let total = 0
    for (const rawLine of String(stdout || '').split(/\r?\n/)) {
        if (!rawLine || total >= maxResults) continue
        let parsed: any
        try {
            parsed = JSON.parse(rawLine)
        } catch {
            continue
        }
        if (parsed?.type !== 'match' || !parsed?.data) continue
        const rawRel = String(parsed.data?.path?.text || '')
        if (!rawRel) continue
        const fullPath = isAbsolute(rawRel) ? rawRel : join(rootPath, rawRel)
        const relPath = relative(rootPath, fullPath)
        let entry = byFile.get(fullPath)
        if (!entry) {
            entry = {
                filePath: fullPath,
                relativePath: relPath || rawRel,
                fileName: basename(fullPath),
                matches: [],
            }
            byFile.set(fullPath, entry)
        }
        const lineText = String(parsed.data?.lines?.text || '').replace(/\r?\n$/, '')
        const lineNum = Number(parsed.data?.line_number || 1)
        const submatches: any[] = Array.isArray(parsed.data?.submatches) ? parsed.data.submatches : []
        if (submatches.length === 0) {
            entry.matches.push({
                lineNumber: lineNum,
                lineContent: lineText.slice(0, 300),
                matchStart: 0,
                matchEnd: 0,
            })
            total++
        } else {
            for (const sub of submatches) {
                if (total >= maxResults) break
                entry.matches.push({
                    lineNumber: lineNum,
                    lineContent: lineText.slice(0, 300),
                    matchStart: Number(sub?.start || 0),
                    matchEnd: Number(sub?.end || 0),
                })
                total++
            }
        }
    }
    return Array.from(byFile.values())
}

export async function tryRipgrepSearch(opts: {
    rootPath: string
    query: string
    isRegex?: boolean
    isCaseSensitive?: boolean
    isWholeWord?: boolean
    includeGlob?: string
    excludeGlob?: string
    maxResults?: number
}): Promise<RipgrepFileResult[] | null> {
    const cmd = resolveRipgrepCommand()
    if (!cmd) return null
    const maxResults = Math.max(1, Math.min(opts.maxResults || 1000, 5000))
    const args: string[] = [
        '--json',
        '--no-heading',
        '--line-number',
        '--column',
        '--max-filesize',
        '2M',
    ]
    if (!opts.isRegex) args.push('--fixed-strings')
    if (opts.isCaseSensitive) args.push('--case-sensitive')
    else args.push('--ignore-case')
    if (opts.isWholeWord) args.push('--word-regexp')
    for (const dir of IGNORED_SEARCH_DIRS) {
        args.push('--glob', `!${dir}/**`)
    }
    if (opts.includeGlob) {
        for (const g of opts.includeGlob.split(',').map((s) => s.trim()).filter(Boolean)) {
            args.push('--glob', g)
        }
    }
    if (opts.excludeGlob) {
        for (const g of opts.excludeGlob.split(',').map((s) => s.trim()).filter(Boolean)) {
            args.push('--glob', g.startsWith('!') ? g : `!${g}`)
        }
    }
    args.push('--', opts.query, opts.rootPath)

    return new Promise((resolve) => {
        let stdout = ''
        let settled = false
        let child: ReturnType<typeof spawn> | null = null
        try {
            child = spawn(cmd, args, { windowsHide: true })
        } catch {
            cachedRgCommand = null
            resolve(null)
            return
        }
        const timeout = setTimeout(() => {
            if (!settled) {
                settled = true
                try { child?.kill() } catch {}
                resolve(parseRipgrepJsonOutput(stdout, opts.rootPath, maxResults))
            }
        }, 8000)
        child.stdout?.on('data', (chunk) => {
            stdout += String(chunk)
            if (stdout.length > 6 * 1024 * 1024 && !settled) {
                settled = true
                clearTimeout(timeout)
                try { child?.kill() } catch {}
                resolve(parseRipgrepJsonOutput(stdout, opts.rootPath, maxResults))
            }
        })
        child.on('error', () => {
            if (!settled) {
                settled = true
                clearTimeout(timeout)
                cachedRgCommand = null
                resolve(null)
            }
        })
        child.on('close', (code) => {
            if (settled) return
            settled = true
            clearTimeout(timeout)
            if (code === 0 || code === 1 || (code === 2 && stdout.length > 0)) {
                resolve(parseRipgrepJsonOutput(stdout, opts.rootPath, maxResults))
            } else {
                resolve(null)
            }
        })
    })
}

export interface ReadFileWithMetaResult {
    content: string
    sizeBytes: number
    truncated: boolean
    previewBytes: number
    isLargeFile: boolean
}

export async function readFileWithMetaSafely(
    filePath: string,
    maxBytes = 5 * 1024 * 1024,
    previewCap = 512 * 1024
): Promise<ReadFileWithMetaResult> {
    const st = await stat(filePath)
    const sizeBytes = Number(st.size || 0)
    const limit = Math.max(64 * 1024, Number(maxBytes) || 5 * 1024 * 1024)
    if (sizeBytes <= limit) {
        const content = await readFile(filePath, 'utf-8')
        return {
            content,
            sizeBytes,
            truncated: false,
            previewBytes: sizeBytes,
            isLargeFile: false,
        }
    }
    const cap = Math.max(4096, Math.min(previewCap, limit))
    const handle = await open(filePath, 'r')
    try {
        const buf = Buffer.alloc(cap)
        const { bytesRead } = await handle.read(buf, 0, cap, 0)
        const content = buf.subarray(0, bytesRead).toString('utf-8')
        return {
            content,
            sizeBytes,
            truncated: true,
            previewBytes: bytesRead,
            isLargeFile: true,
        }
    } finally {
        await handle.close()
    }
}

export interface ReadFileChunkResult {
    content: string
    offsetBytes: number
    lengthBytes: number
    bytesRead: number
    sizeBytes: number
    hasPrev: boolean
    hasNext: boolean
}

export async function readFileChunkSafely(
    filePath: string,
    offsetBytes = 0,
    lengthBytes = 512 * 1024
): Promise<ReadFileChunkResult> {
    const st = await stat(filePath)
    const sizeBytes = Number(st.size || 0)
    const chunkLen = Math.max(4096, Math.min(Number(lengthBytes) || 512 * 1024, 1024 * 1024))
    const maxStart = Math.max(0, sizeBytes - 1)
    const safeOffset = Math.max(0, Math.min(Number(offsetBytes) || 0, maxStart))
    const toRead = Math.min(chunkLen, Math.max(0, sizeBytes - safeOffset))
    if (toRead <= 0) {
        return {
            content: '',
            offsetBytes: safeOffset,
            lengthBytes: chunkLen,
            bytesRead: 0,
            sizeBytes,
            hasPrev: safeOffset > 0,
            hasNext: false,
        }
    }
    const handle = await open(filePath, 'r')
    try {
        const buf = Buffer.alloc(toRead)
        const { bytesRead } = await handle.read(buf, 0, toRead, safeOffset)
        return {
            content: buf.subarray(0, bytesRead).toString('utf-8'),
            offsetBytes: safeOffset,
            lengthBytes: chunkLen,
            bytesRead,
            sizeBytes,
            hasPrev: safeOffset > 0,
            hasNext: safeOffset + bytesRead < sizeBytes,
        }
    } finally {
        await handle.close()
    }
}
