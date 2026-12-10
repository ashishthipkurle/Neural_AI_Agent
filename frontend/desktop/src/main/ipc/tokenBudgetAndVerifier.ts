import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { ShilpiTaskStep, Shilpi2RanCommandRecord } from './opencodeHelpers'
import { isRunProjectInstruction, buildShilpi2DefaultTasks } from './opencodeHelpers'

export function isCasualGreetingPrompt(instruction?: string | null): boolean {
    const rawUser = String(instruction || '').split(/\[Active Editor \/ LSP Problems\]/i)[0] || ''
    const clean = rawUser.trim().toLowerCase().replace(/[!?.]+$/g, '')
    if (!clean || clean.length > 48) return false
    return /^(?:hi|hello|hey|yo|sup|hiya|good\s+(?:morning|afternoon|evening)|thanks|thank\s+you|ok|okay)$/.test(clean)
}

export interface ProviderTpmBudget {
    tightTpm: boolean
    maxRequestTokens: number
    safeInputBudget: number
    openCodeToolOverheadTokens: number
}

export function estimateTokenCount(text?: string | null): number {
    if (!text) return 0
    // Conservative 3.6 chars/token estimate for code, JSON, and stack traces
    return Math.ceil(text.length / 3.6)
}

export function resolveProviderTpmBudget(providerId?: string | null): ProviderTpmBudget {
    const low = String(providerId || '').toLowerCase()
    if (low.includes('groq')) {
        return {
            tightTpm: true,
            maxRequestTokens: 8000,
            safeInputBudget: 3800,
            openCodeToolOverheadTokens: 1750,
        }
    }
    if (low.includes('huggingface')) {
        return {
            tightTpm: true,
            maxRequestTokens: 16000,
            safeInputBudget: 11000,
            openCodeToolOverheadTokens: 1400,
        }
    }
    return {
        tightTpm: false,
        maxRequestTokens: 128000,
        safeInputBudget: 96000,
        openCodeToolOverheadTokens: 1500,
    }
}

export interface PreFlightBudgetPlan {
    action: 'ok' | 'trim_volatile' | 'rotate_compact'
    withinBudget: boolean
    tightTpm: boolean
    estimatedTokensBefore: number
    estimatedTokensAfter: number
    safeInputBudget: number
    maxRequestTokens: number
    trimmedVolatileContext: Record<string, string>
}

export function planPreFlightTokenBudget(opts: {
    providerID?: string | null
    systemPrompt: string
    volatileContext?: Record<string, string | undefined>
    userInstruction: string
    sessionHasHistory: boolean
    prevSessionTokens: number
}): PreFlightBudgetPlan {
    const budget = resolveProviderTpmBudget(opts.providerID)
    const rawVolatile: Record<string, string> = {}
    let volatileStr = ''
    for (const [k, v] of Object.entries(opts.volatileContext || {})) {
        if (typeof v === 'string' && v.trim()) {
            rawVolatile[k] = v
            volatileStr += `\n${v}`
        }
    }

    const baseTokens =
        budget.openCodeToolOverheadTokens +
        estimateTokenCount(opts.systemPrompt) +
        estimateTokenCount(opts.userInstruction)
    const historyTokens = opts.sessionHasHistory ? Math.max(0, Number(opts.prevSessionTokens || 0)) : 0
    const volatileTokens = estimateTokenCount(volatileStr)
    const beforeTotal = baseTokens + historyTokens + volatileTokens

    if (!budget.tightTpm || beforeTotal <= budget.safeInputBudget) {
        return {
            action: 'ok',
            withinBudget: true,
            tightTpm: budget.tightTpm,
            estimatedTokensBefore: beforeTotal,
            estimatedTokensAfter: beforeTotal,
            safeInputBudget: budget.safeInputBudget,
            maxRequestTokens: budget.maxRequestTokens,
            trimmedVolatileContext: rawVolatile,
        }
    }

    // Step 1: Compact & cap verbose volatile sections so current prompt fits comfortably with multi-turn headroom
    const availableForVolatile = Math.max(180, budget.safeInputBudget - baseTokens - (opts.sessionHasHistory ? Math.min(historyTokens, 950) : 0))
    const maxVolatileChars = availableForVolatile * 3.5
    const trimmedVolatile: Record<string, string> = {}

    // Priority order of volatile sections when tightening budget (matches VolatileTurnContext fields)
    const priorityOrder = [
        'carryoverContext',
        'activeFile',
        'cwd',
        'diagnostics',
        'activeFileBufferBlock',
        'contextFilesBlock',
        'unsavedBuffersBlock',
        'recentHistoryBlock',
        'globRulesBlock',
        'knowledgeBlock',
        'gitStatus',
    ]
    const allKeys = [...priorityOrder, ...Object.keys(rawVolatile).filter((k) => !priorityOrder.includes(k))]
    let usedChars = 0
    for (const key of allKeys) {
        const val = rawVolatile[key]
        if (!val) continue
        if (key === 'activeFile' || key === 'cwd' || key === 'currentTime') {
            trimmedVolatile[key] = val
            usedChars += val.length
            continue
        }
        const remainingChars = Math.max(0, Math.floor(maxVolatileChars - usedChars))
        if (remainingChars < 120) break
        const capForKey = Math.min(val.length, key === 'carryoverContext' ? 1000 : 850, remainingChars)
        const clipped = val.length > capForKey ? `${val.slice(0, capForKey)}\n... [trimmed for TPM budget]` : val
        trimmedVolatile[key] = clipped
        usedChars += clipped.length
    }

    const afterVolatileTokens = estimateTokenCount(Object.values(trimmedVolatile).join('\n'))
    const totalWithHistory = baseTokens + historyTokens + afterVolatileTokens
    const shouldRotate = opts.sessionHasHistory && totalWithHistory > budget.safeInputBudget

    return {
        action: shouldRotate ? 'rotate_compact' : 'trim_volatile',
        withinBudget: !shouldRotate && totalWithHistory <= budget.safeInputBudget,
        tightTpm: true,
        estimatedTokensBefore: beforeTotal,
        estimatedTokensAfter: shouldRotate ? baseTokens + afterVolatileTokens : totalWithHistory,
        safeInputBudget: budget.safeInputBudget,
        maxRequestTokens: budget.maxRequestTokens,
        trimmedVolatileContext: trimmedVolatile,
    }
}

export function buildDomainAwareTasks(instruction: string, activeFile?: string | null): ShilpiTaskStep[] {
    if (isCasualGreetingPrompt(instruction)) return []
    const rawUserPart = (instruction || '').split(/\[Active Editor \/ LSP Problems\]/i)[0] || ''
    const low = rawUserPart.toLowerCase()
    if (
        /\b(error|errors|fix|bug|solve|debug|issue|broken|syntax|lint|repair|failing|crash)\b/.test(low) ||
        isRunProjectInstruction(rawUserPart) ||
        /\b(test|tests|unit\s+test|spec|pytest|vitest|jest)\b/.test(low)
    ) {
        return buildShilpi2DefaultTasks(instruction, activeFile)
    }

    const targetName = activeFile ? path.basename(activeFile) : 'workspace'
    if (/\b(react|component|ui|css|tailwind|modal|page|dashboard|layout|form|sidebar)\b/.test(low)) {
        return [
            { id: 1, title: `Inspect ${targetName} layout, styles, and props`, status: 'in_progress' },
            { id: 2, title: 'Implement component structure and interactions', status: 'pending' },
            { id: 3, title: 'Verify build & check UI diagnostics', status: 'pending' },
        ]
    }
    if (/\b(api|endpoint|server|backend|route|database|sql|schema|auth|ipc)\b/.test(low)) {
        return [
            { id: 1, title: 'Inspect contracts, types, and backend handlers', status: 'in_progress' },
            { id: 2, title: 'Implement endpoint / handler logic & validation', status: 'pending' },
            { id: 3, title: 'Run typecheck & verify handler tests', status: 'pending' },
        ]
    }
    return buildShilpi2DefaultTasks(instruction, activeFile)
}

export interface VerificationCandidate {
    command: string
    label: string
    reason: string
}

const VERIFY_CMD_RE = /\b(?:tsc\b|typecheck|vite\s+build|npm\s+run\s+build|npm\s+test|pytest|vitest|jest|cargo\s+check|go\s+test|py_compile)\b/i

export function detectPostEditVerificationSequence(
    workspaceRoot: string,
    changedRelPaths: string[],
    ranCommands: Shilpi2RanCommandRecord[]
): VerificationCandidate[] {
    if (!workspaceRoot || !changedRelPaths || changedRelPaths.length === 0) return []

    const passedCmds = ranCommands.filter((c) => c.exitCode === 0).map((c) => String(c.command || ''))
    const hasPassedTypecheck = passedCmds.some((cmd) => /\b(?:tsc\b|typecheck)\b/i.test(cmd))
    const hasPassedBuild = passedCmds.some((cmd) => /\b(?:vite\s+build|npm\s+run\s+build)\b/i.test(cmd))
    const hasPassedTest = passedCmds.some((cmd) => /\b(?:npm\s+test|pytest|vitest|jest|cargo\s+test|go\s+test)\b/i.test(cmd))
    const hasPassedPyCompile = passedCmds.some((cmd) => /\bpy_compile\b/i.test(cmd))

    const hasTsChanges = changedRelPaths.some((p) => /\.(?:ts|tsx|mts|cts)$/i.test(p))
    const hasPyChanges = changedRelPaths.some((p) => /\.py$/i.test(p))
    const hasWebChanges = changedRelPaths.some((p) => /\.(?:ts|tsx|js|jsx|mjs|cjs|css|html)$/i.test(p))
    const touchedJsTests = changedRelPaths.some((p) => /\.(?:test|spec)\.(?:ts|tsx|js|jsx|mjs)$/i.test(p))
    const touchedPyTests = changedRelPaths.some((p) => /(?:^|[\\/])test_[^\\/]+\.py$|_test\.py$/i.test(p))

    const candidates: VerificationCandidate[] = []
    const pkgPath = path.join(workspaceRoot, 'package.json')
    const tsconfigPath = path.join(workspaceRoot, 'tsconfig.json')

    if (fs.existsSync(pkgPath)) {
        try {
            const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
            const scripts = (pkg?.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {}) as Record<string, string>
            if (hasTsChanges && !hasPassedTypecheck) {
                if (typeof scripts.typecheck === 'string' && !/watch/i.test(scripts.typecheck)) {
                    candidates.push({ command: 'npm run typecheck', label: 'TypeScript check', reason: 'Verify TypeScript types after edits' })
                } else if (fs.existsSync(tsconfigPath)) {
                    candidates.push({ command: 'npx tsc --noEmit', label: 'TypeScript check', reason: 'Verify tsconfig.json after .ts/.tsx edits' })
                }
            }
            if (hasWebChanges && typeof scripts.build === 'string' && !/(?:watch|dev|serve)/i.test(scripts.build) && !hasPassedBuild && candidates.length === 0) {
                candidates.push({ command: 'npm run build', label: 'Project build', reason: 'Verify production build after edits' })
            }
            if (typeof scripts.test === 'string' && !/(?:watch|--ui)/i.test(scripts.test) && !hasPassedTest) {
                if (touchedJsTests || (hasTsChanges && candidates.length > 0 && !/echo\s+["']?Error/i.test(scripts.test))) {
                    candidates.push({ command: 'npm test', label: 'Test suite', reason: 'Run project tests after edits' })
                }
            }
        } catch {
            // ignore unreadable package.json
        }
    } else if (hasTsChanges && fs.existsSync(tsconfigPath) && !hasPassedTypecheck) {
        candidates.push({ command: 'npx tsc --noEmit', label: 'TypeScript check', reason: 'Verify tsconfig.json after .ts/.tsx edits' })
    }

    if (hasPyChanges && !hasPassedPyCompile) {
        const firstPy = changedRelPaths.find((p) => /\.py$/i.test(p))!
        const quoted = firstPy.includes(' ') ? `"${firstPy}"` : firstPy
        candidates.push({ command: `python -m py_compile ${quoted}`, label: 'Python syntax check', reason: 'Verify Python syntax after edits' })
    }
    if (hasPyChanges && touchedPyTests && !hasPassedTest) {
        const testPy = changedRelPaths.find((p) => /(?:^|[\\/])test_[^\\/]+\.py$|_test\.py$/i.test(p))!
        const quoted = testPy.includes(' ') ? `"${testPy}"` : testPy
        candidates.push({ command: `python -m pytest -q ${quoted}`, label: 'Pytest unit check', reason: 'Run modified Python test file' })
    }

    // Preserve single-skip guard when caller already passed any verification command in the same turn
    if (passedCmds.some((cmd) => VERIFY_CMD_RE.test(cmd)) && candidates.length === 0) return []
    return candidates.slice(0, 2)
}

export function detectPostEditVerificationCommand(
    workspaceRoot: string,
    changedRelPaths: string[],
    ranCommands: Shilpi2RanCommandRecord[]
): VerificationCandidate | null {
    // Preserve strict skip if any verification command already passed in this turn
    if (ranCommands.some((c) => VERIFY_CMD_RE.test(c.command || '') && c.exitCode === 0)) {
        return null
    }
    const seq = detectPostEditVerificationSequence(workspaceRoot, changedRelPaths, ranCommands)
    return seq[0] ?? null
}

export function runVerificationShellCommand(
    command: string,
    cwd: string,
    timeoutMs = 45000
): Promise<{ exitCode: number; output: string }> {
    return new Promise((resolve) => {
        let output = ''
        let settled = false
        let child: ReturnType<typeof spawn> | null = null
        try {
            child = spawn(command, [], {
                cwd,
                shell: true,
                windowsHide: true,
                env: { ...process.env, CI: '1' },
            })
        } catch (err: any) {
            resolve({ exitCode: 1, output: String(err?.message || err) })
            return
        }
        const timer = setTimeout(() => {
            if (!settled) {
                settled = true
                try { child?.kill() } catch {}
                resolve({ exitCode: 124, output: `${output}\n[Verification timed out after ${timeoutMs}ms]`.trim() })
            }
        }, timeoutMs)

        const append = (chunk: Buffer | string) => {
            if (output.length < 8000) {
                output += String(chunk)
            }
        }
        child.stdout?.on('data', append)
        child.stderr?.on('data', append)
        child.on('error', (err) => {
            if (!settled) {
                settled = true
                clearTimeout(timer)
                resolve({ exitCode: 1, output: `${output}\n${err.message}`.trim() })
            }
        })
        child.on('close', (code) => {
            if (!settled) {
                settled = true
                clearTimeout(timer)
                resolve({ exitCode: typeof code === 'number' ? code : 1, output: output.slice(0, 6000).trim() })
            }
        })
    })
}
