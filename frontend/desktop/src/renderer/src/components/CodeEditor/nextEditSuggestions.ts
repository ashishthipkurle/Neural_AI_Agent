/**
 * Phase B — Next-Edit Suggestions
 *
 * After an agent edit, this module analyzes the changes and predicts
 * where the user might want to edit next. It shows ghost-text indicators
 * in the editor gutter and provides a keyboard shortcut to jump to the
 * next suggested edit location.
 *
 * Heuristics:
 * 1. Files with TODO/FIXME comments near changed lines
 * 2. Import statements that reference moved/renamed symbols
 * 3. Test files corresponding to changed source files
 * 4. Files that import from a changed file (dependency graph)
 * 5. Consecutive edit patterns (if user edited line N, suggest N+1)
 */

export interface NextEditSuggestion {
    id: string
    filePath: string
    line: number
    reason: string
    priority: number          // higher = more likely
    preview?: string          // one-line preview
    kind: 'todo' | 'import' | 'test' | 'dependent' | 'pattern' | 'diagnostic'
}

// ─── Heuristic: Find TODO/FIXME near changed lines ──────────────────────────

function findTodosNearChanges(
    fileContent: string,
    filePath: string,
    changedLines: number[]
): NextEditSuggestion[] {
    if (!fileContent || changedLines.length === 0) return []

    const lines = fileContent.split('\n')
    const suggestions: NextEditSuggestion[] = []
    const todoPattern = /\b(TODO|FIXME|HACK|XXX|WARN|BUG)\b[:\s]*(.*)/i

    for (let i = 0; i < lines.length; i++) {
        const match = todoPattern.exec(lines[i])
        if (!match) continue

        // Check if this TODO is within 20 lines of a changed line
        const nearby = changedLines.some(cl => Math.abs(cl - (i + 1)) <= 20)
        if (!nearby) continue

        suggestions.push({
            id: `todo-${filePath}-${i + 1}`,
            filePath,
            line: i + 1,
            reason: `${match[1]}: ${(match[2] || '').trim() || 'pending item'}`,
            priority: 8,
            preview: lines[i].trim(),
            kind: 'todo',
        })
    }

    return suggestions
}

// ─── Heuristic: Find test files for changed source files ────────────────────

function suggestTestFiles(
    changedFiles: string[],
    allFiles: string[]
): NextEditSuggestion[] {
    const suggestions: NextEditSuggestion[] = []

    for (const changed of changedFiles) {
        const basename = changed.split(/[\\/]/).pop() || ''
        const nameNoExt = basename.replace(/\.[^.]+$/, '')

        // Skip if the changed file is already a test
        if (/\.(test|spec|_test)\b/.test(basename)) continue

        // Look for corresponding test file
        const testPatterns = [
            `${nameNoExt}.test.`,
            `${nameNoExt}.spec.`,
            `${nameNoExt}_test.`,
            `test_${nameNoExt}.`,
        ]

        for (const pattern of testPatterns) {
            const testFile = allFiles.find(f => {
                const fb = f.split(/[\\/]/).pop() || ''
                return fb.startsWith(pattern)
            })
            if (testFile) {
                suggestions.push({
                    id: `test-${testFile}`,
                    filePath: testFile,
                    line: 1,
                    reason: `Test file for ${basename} may need updates`,
                    priority: 7,
                    kind: 'test',
                })
                break
            }
        }
    }

    return suggestions
}

// ─── Heuristic: Find files that import from changed files ───────────────────

function suggestDependentFiles(
    changedFiles: string[],
    allFileContents: Record<string, string>
): NextEditSuggestion[] {
    const suggestions: NextEditSuggestion[] = []

    for (const changed of changedFiles) {
        const basename = changed.split(/[\\/]/).pop() || ''
        const nameNoExt = basename.replace(/\.[^.]+$/, '')

        // Simple heuristic: search for imports of the changed file
        for (const [filePath, content] of Object.entries(allFileContents)) {
            if (filePath === changed) continue

            // Check for imports like: from './changedFile' or require('./changedFile')
            const importPattern = new RegExp(
                `(?:from\\s+['"\`].*${escapeRegex(nameNoExt)}['"\`]|require\\s*\\(\\s*['"\`].*${escapeRegex(nameNoExt)}['"\`]\\s*\\))`,
                'i'
            )

            if (importPattern.test(content)) {
                const lines = content.split('\n')
                const importLine = lines.findIndex(l => importPattern.test(l))

                suggestions.push({
                    id: `dep-${filePath}-${changed}`,
                    filePath,
                    line: importLine >= 0 ? importLine + 1 : 1,
                    reason: `Imports from ${basename} — may need updates`,
                    priority: 6,
                    preview: importLine >= 0 ? lines[importLine].trim() : undefined,
                    kind: 'dependent',
                })
            }
        }
    }

    return suggestions
}

// ─── Heuristic: Find diagnostics in changed files ───────────────────────────

export interface DiagnosticInfo {
    filePath: string
    line: number
    message: string
    severity: 'error' | 'warning' | 'info'
}

function suggestFromDiagnostics(
    diagnostics: DiagnosticInfo[],
    changedFiles: string[]
): NextEditSuggestion[] {
    // Only suggest diagnostics in files that were just changed
    const changedSet = new Set(changedFiles.map(f => f.replace(/\\/g, '/').toLowerCase()))

    return diagnostics
        .filter(d => changedSet.has(d.filePath.replace(/\\/g, '/').toLowerCase()))
        .filter(d => d.severity === 'error' || d.severity === 'warning')
        .map(d => ({
            id: `diag-${d.filePath}-${d.line}`,
            filePath: d.filePath,
            line: d.line,
            reason: d.message,
            priority: d.severity === 'error' ? 10 : 5,
            kind: 'diagnostic' as const,
        }))
}

// ─── Main: Compute next-edit suggestions ────────────────────────────────────

export interface NextEditContext {
    changedFiles: Array<{
        filePath: string
        content: string
        changedLines: number[]
    }>
    allFiles: string[]
    allFileContents: Record<string, string>
    diagnostics: DiagnosticInfo[]
}

export function computeNextEditSuggestions(ctx: NextEditContext): NextEditSuggestion[] {
    const all: NextEditSuggestion[] = []

    // 1. TODOs near changes
    for (const cf of ctx.changedFiles) {
        all.push(...findTodosNearChanges(cf.content, cf.filePath, cf.changedLines))
    }

    // 2. Test file suggestions
    all.push(...suggestTestFiles(ctx.changedFiles.map(f => f.filePath), ctx.allFiles))

    // 3. Dependent file suggestions
    all.push(...suggestDependentFiles(ctx.changedFiles.map(f => f.filePath), ctx.allFileContents))

    // 4. Diagnostics in changed files
    all.push(...suggestFromDiagnostics(ctx.diagnostics, ctx.changedFiles.map(f => f.filePath)))

    // Deduplicate by filePath+line
    const seen = new Set<string>()
    const unique = all.filter(s => {
        const key = `${s.filePath}:${s.line}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
    })

    // Sort by priority descending
    unique.sort((a, b) => b.priority - a.priority)

    return unique.slice(0, 10)
}

// ─── Helper ─────────────────────────────────────────────────────────────────

function escapeRegex(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// ─── Next-Edit Navigation ───────────────────────────────────────────────────
// Tracks current position in suggestion list for Tab-to-jump behavior.

export class NextEditNavigator {
    private suggestions: NextEditSuggestion[] = []
    private currentIndex = -1

    update(suggestions: NextEditSuggestion[]): void {
        this.suggestions = suggestions
        this.currentIndex = -1
    }

    next(): NextEditSuggestion | null {
        if (this.suggestions.length === 0) return null
        this.currentIndex = (this.currentIndex + 1) % this.suggestions.length
        return this.suggestions[this.currentIndex]
    }

    previous(): NextEditSuggestion | null {
        if (this.suggestions.length === 0) return null
        this.currentIndex = (this.currentIndex - 1 + this.suggestions.length) % this.suggestions.length
        return this.suggestions[this.currentIndex]
    }

    current(): NextEditSuggestion | null {
        if (this.currentIndex < 0 || this.currentIndex >= this.suggestions.length) return null
        return this.suggestions[this.currentIndex]
    }

    count(): number {
        return this.suggestions.length
    }

    clear(): void {
        this.suggestions = []
        this.currentIndex = -1
    }
}
