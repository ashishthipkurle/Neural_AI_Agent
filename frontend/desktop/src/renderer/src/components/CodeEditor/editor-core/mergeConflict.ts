/**
 * Pure parser and resolver for Git merge conflict markers:
 * Supports both 2-way (`<<<<<<<` / `=======` / `>>>>>>>`)
 * and 3-way diff3 (`<<<<<<<` / `|||||||` / `=======` / `>>>>>>>`) formats.
 */

export type MergeConflictResolution = 'current' | 'incoming' | 'both' | 'both_reverse';

export interface MergeConflictBlock {
    id: string;
    index: number;
    startLine: number; // 1-indexed line containing <<<<<<<
    baseSeparatorLine?: number; // 1-indexed line containing |||||||
    separatorLine: number; // 1-indexed line containing =======
    endLine: number; // 1-indexed line containing >>>>>>>
    currentLabel: string;
    incomingLabel: string;
    currentContent: string;
    baseContent?: string;
    incomingContent: string;
}

export function detectEol(text: string): string {
    return text.includes('\r\n') ? '\r\n' : '\n';
}

export function parseMergeConflicts(content: string): MergeConflictBlock[] {
    if (!content || !content.includes('<<<<<<<')) return [];
    const lines = content.split(/\r?\n/);
    const blocks: MergeConflictBlock[] = [];

    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        if (/^<<<<<<<(?:\s+(.*))?$/.test(line)) {
            const startMatch = line.match(/^<<<<<<<(?:\s+(.*))?$/);
            const currentLabel = (startMatch?.[1] || 'Current Change').trim();
            const startLine = i + 1;

            let baseSeparatorIdx = -1;
            let separatorIdx = -1;
            let endIdx = -1;

            for (let j = i + 1; j < lines.length; j++) {
                const candidate = lines[j];
                if (/^<<<<<<<(?:\s|$)/.test(candidate)) {
                    // Unclosed previous marker; restart scan from nested marker
                    break;
                }
                if (separatorIdx === -1 && baseSeparatorIdx === -1 && /^\|\|\|\|\|\|\|(?:\s|$)/.test(candidate)) {
                    baseSeparatorIdx = j;
                } else if (separatorIdx === -1 && /^=======\s*$/.test(candidate)) {
                    separatorIdx = j;
                } else if (separatorIdx !== -1 && /^>>>>>>>(?:\s+(.*))?$/.test(candidate)) {
                    endIdx = j;
                    break;
                }
            }

            if (separatorIdx !== -1 && endIdx !== -1) {
                const endMatch = lines[endIdx].match(/^>>>>>>>(?:\s+(.*))?$/);
                const incomingLabel = (endMatch?.[1] || 'Incoming Change').trim();
                const currentEnd = baseSeparatorIdx !== -1 ? baseSeparatorIdx : separatorIdx;

                const currentLines = lines.slice(i + 1, currentEnd);
                const baseLines = baseSeparatorIdx !== -1 ? lines.slice(baseSeparatorIdx + 1, separatorIdx) : undefined;
                const incomingLines = lines.slice(separatorIdx + 1, endIdx);

                blocks.push({
                    id: `conflict-${startLine}-${endIdx + 1}`,
                    index: blocks.length,
                    startLine,
                    baseSeparatorLine: baseSeparatorIdx !== -1 ? baseSeparatorIdx + 1 : undefined,
                    separatorLine: separatorIdx + 1,
                    endLine: endIdx + 1,
                    currentLabel,
                    incomingLabel,
                    currentContent: currentLines.join('\n'),
                    baseContent: baseLines ? baseLines.join('\n') : undefined,
                    incomingContent: incomingLines.join('\n'),
                });

                i = endIdx + 1;
                continue;
            }
        }
        i++;
    }

    return blocks;
}

function chooseReplacementLines(block: MergeConflictBlock, resolution: MergeConflictResolution): string[] {
    const currentLines = block.currentContent === '' && block.startLine + 1 === (block.baseSeparatorLine ?? block.separatorLine)
        ? []
        : block.currentContent.split('\n');
    const incomingLines = block.incomingContent === '' && block.separatorLine + 1 === block.endLine
        ? []
        : block.incomingContent.split('\n');

    switch (resolution) {
        case 'current':
            return currentLines;
        case 'incoming':
            return incomingLines;
        case 'both':
            return [...currentLines, ...incomingLines];
        case 'both_reverse':
            return [...incomingLines, ...currentLines];
    }
}

export function resolveMergeConflictBlock(
    content: string,
    blockId: string,
    resolution: MergeConflictResolution
): string {
    const blocks = parseMergeConflicts(content);
    const target = blocks.find((b) => b.id === blockId);
    if (!target) return content;

    const eol = detectEol(content);
    const lines = content.split(/\r?\n/);
    const replacement = chooseReplacementLines(target, resolution);

    const updated = [
        ...lines.slice(0, target.startLine - 1),
        ...replacement,
        ...lines.slice(target.endLine),
    ];
    return updated.join(eol);
}

export function resolveAllMergeConflicts(
    content: string,
    resolution: MergeConflictResolution
): string {
    const blocks = parseMergeConflicts(content);
    if (blocks.length === 0) return content;

    const eol = detectEol(content);
    const lines = content.split(/\r?\n/);

    // Apply from bottom to top so earlier line numbers stay invariant
    let current = [...lines];
    for (let k = blocks.length - 1; k >= 0; k--) {
        const block = blocks[k];
        const replacement = chooseReplacementLines(block, resolution);
        current = [
            ...current.slice(0, block.startLine - 1),
            ...replacement,
            ...current.slice(block.endLine),
        ];
    }
    return current.join(eol);
}
