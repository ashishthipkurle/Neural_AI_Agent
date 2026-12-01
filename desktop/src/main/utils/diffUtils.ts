export function computeUnifiedDiffAndStats(
    filePath: string,
    original: string,
    modified: string
): {
    diff: string
    added: number
    removed: number
    changedLines: number[]
} {
    if (original === modified) {
        return { diff: '', added: 0, removed: 0, changedLines: [] }
    }
    const rel = filePath.replace(/\\/g, '/')
    const oldLines = original ? original.replace(/\r\n/g, '\n').split('\n') : []
    const newLines = modified ? modified.replace(/\r\n/g, '\n').split('\n') : []

    let prefix = 0
    while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
        prefix++
    }
    let suffix = 0
    while (
        suffix < oldLines.length - prefix &&
        suffix < newLines.length - prefix &&
        oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
    ) {
        suffix++
    }

    const oldStart = prefix + 1
    const oldCount = Math.max(0, oldLines.length - prefix - suffix)
    const newStart = prefix + 1
    const newCount = Math.max(0, newLines.length - prefix - suffix)

    const removedSlice = oldLines.slice(prefix, oldLines.length - suffix)
    const addedSlice = newLines.slice(prefix, newLines.length - suffix)
    const removed = removedSlice.map((l) => `-${l}`)
    const added = addedSlice.map((l) => `+${l}`)

    const changedLines: number[] = []
    for (let i = 0; i < addedSlice.length; i++) {
        changedLines.push(newStart + i)
    }

    const diff = [
        `--- a/${rel}`,
        `+++ b/${rel}`,
        `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
        ...removed,
        ...added,
    ].join('\n')

    return {
        diff,
        added: addedSlice.length,
        removed: removedSlice.length,
        changedLines,
    }
}
