export interface DiffHunk {
    id: string
    index: number
    origStartLine: number
    origEndLine: number
    newStartLine: number
    newEndLine: number
    removedLines: string[]
    addedLines: string[]
    type: 'add' | 'delete' | 'modify'
}

function splitLines(text: string): string[] {
    if (!text) return []
    const norm = text.replace(/\r\n/g, '\n')
    const lines = norm.split('\n')
    if (lines.length > 0 && lines[lines.length - 1] === '' && norm.endsWith('\n')) {
        // Keep trailing empty line only if needed consistently; split without inventing extra phantom diff line
        lines.pop()
    }
    return lines
}

function joinLines(lines: string[], preserveTrailingNewline: boolean): string {
    if (lines.length === 0) return ''
    return lines.join('\n') + (preserveTrailingNewline ? '\n' : '')
}

/**
 * Compute per-hunk line differences between `originalText` and `modifiedText`.
 * Line numbers in `newStartLine`/`newEndLine` are 1-based positions inside `modifiedText`.
 */
export function computeDiffHunks(originalText: string, modifiedText: string): DiffHunk[] {
    const origNorm = (originalText || '').replace(/\r\n/g, '\n')
    const modNorm = (modifiedText || '').replace(/\r\n/g, '\n')
    if (origNorm === modNorm) return []

    const a = splitLines(origNorm)
    const b = splitLines(modNorm)

    if (a.length === 0 && b.length === 0) return []
    if (a.length === 0) {
        return [
            {
                id: 'hunk-0-1',
                index: 0,
                origStartLine: 1,
                origEndLine: 0,
                newStartLine: 1,
                newEndLine: b.length,
                removedLines: [],
                addedLines: b,
                type: 'add',
            },
        ]
    }
    if (b.length === 0) {
        return [
            {
                id: 'hunk-0-1',
                index: 0,
                origStartLine: 1,
                origEndLine: a.length,
                newStartLine: 1,
                newEndLine: 0,
                removedLines: a,
                addedLines: [],
                type: 'delete',
            },
        ]
    }

    // Trim common prefix and suffix to keep DP compact
    let prefix = 0
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
        prefix++
    }
    let suffix = 0
    while (
        suffix < a.length - prefix &&
        suffix < b.length - prefix &&
        a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
    ) {
        suffix++
    }

    const midA = a.slice(prefix, a.length - suffix)
    const midB = b.slice(prefix, b.length - suffix)

    // Guard very huge files against quadratic DP memory
    if (midA.length * midB.length > 2_000_000) {
        const type: DiffHunk['type'] = midA.length === 0 ? 'add' : midB.length === 0 ? 'delete' : 'modify'
        return [
            {
                id: `hunk-0-${prefix + 1}`,
                index: 0,
                origStartLine: prefix + 1,
                origEndLine: prefix + midA.length,
                newStartLine: prefix + 1,
                newEndLine: prefix + midB.length,
                removedLines: midA,
                addedLines: midB,
                type,
            },
        ]
    }

    const m = midA.length
    const n = midB.length
    const dp = new Int32Array((m + 1) * (n + 1))
    const stride = n + 1

    for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
            if (midA[i] === midB[j]) {
                dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1
            } else {
                const down = dp[(i + 1) * stride + j]
                const right = dp[i * stride + (j + 1)]
                dp[i * stride + j] = down >= right ? down : right
            }
        }
    }

    const ops: Array<{ kind: 'equal' | 'del' | 'add'; origIdx: number; newIdx: number; line: string }> = []
    let i = 0
    let j = 0
    while (i < m && j < n) {
        if (midA[i] === midB[j]) {
            ops.push({ kind: 'equal', origIdx: prefix + i, newIdx: prefix + j, line: midB[j] })
            i++
            j++
        } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
            ops.push({ kind: 'del', origIdx: prefix + i, newIdx: prefix + j, line: midA[i] })
            i++
        } else {
            ops.push({ kind: 'add', origIdx: prefix + i, newIdx: prefix + j, line: midB[j] })
            j++
        }
    }
    while (i < m) {
        ops.push({ kind: 'del', origIdx: prefix + i, newIdx: prefix + j, line: midA[i] })
        i++
    }
    while (j < n) {
        ops.push({ kind: 'add', origIdx: prefix + i, newIdx: prefix + j, line: midB[j] })
        j++
    }

    const hunks: DiffHunk[] = []
    let k = 0
    while (k < ops.length) {
        if (ops[k].kind === 'equal') {
            k++
            continue
        }
        const origStartLine = ops[k].origIdx + 1
        const newStartLine = ops[k].newIdx + 1
        const removedLines: string[] = []
        const addedLines: string[] = []

        while (k < ops.length && ops[k].kind !== 'equal') {
            if (ops[k].kind === 'del') removedLines.push(ops[k].line)
            else addedLines.push(ops[k].line)
            k++
        }

        const type: DiffHunk['type'] =
            removedLines.length > 0 && addedLines.length > 0
                ? 'modify'
                : addedLines.length > 0
                ? 'add'
                : 'delete'

        const index = hunks.length
        hunks.push({
            id: `hunk-${index}-${newStartLine}`,
            index,
            origStartLine,
            origEndLine: origStartLine + removedLines.length - 1,
            newStartLine,
            newEndLine: newStartLine + addedLines.length - 1,
            removedLines,
            addedLines,
            type,
        })
    }

    return hunks
}

/** Revert a single hunk in `modifiedText` back to its `removedLines` from `originalText`. */
export function applyHunkRejection(originalText: string, modifiedText: string, hunk: DiffHunk): string {
    const modNorm = (modifiedText || '').replace(/\r\n/g, '\n')
    const origNorm = (originalText || '').replace(/\r\n/g, '\n')
    const lines = splitLines(modNorm)
    const startIdx = Math.max(0, Math.min(lines.length, hunk.newStartLine - 1))
    lines.splice(startIdx, hunk.addedLines.length, ...hunk.removedLines)
    if (lines.length === 0) return ''
    return joinLines(lines, origNorm.endsWith('\n') || modNorm.endsWith('\n'))
}

/** Commit a single hunk into `originalText` baseline so only remaining hunks stay pending. */
export function applyHunkAcceptance(originalText: string, modifiedText: string, hunk: DiffHunk): string {
    const origNorm = (originalText || '').replace(/\r\n/g, '\n')
    const modNorm = (modifiedText || '').replace(/\r\n/g, '\n')
    const lines = splitLines(origNorm)
    const startIdx = Math.max(0, Math.min(lines.length, hunk.origStartLine - 1))
    lines.splice(startIdx, hunk.removedLines.length, ...hunk.addedLines)
    if (lines.length === 0) return ''
    return joinLines(lines, modNorm.endsWith('\n') || origNorm.endsWith('\n'))
}

export function computeChangedLinesFromHunks(hunks: DiffHunk[]): number[] {
    const out: number[] = []
    for (const h of hunks) {
        for (let ln = h.newStartLine; ln <= h.newEndLine; ln++) {
            out.push(ln)
        }
    }
    return out
}
