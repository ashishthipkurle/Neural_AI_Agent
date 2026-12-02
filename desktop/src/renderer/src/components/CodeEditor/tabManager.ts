export interface TabFile {
    path: string;
    name: string;
    content: string;
    language: string;
    modified: boolean;
    isDiff?: boolean;
    diffOriginal?: string;
    diffModified?: string;
    diffStaged?: boolean;
}

export interface FuzzyMatchResult {
    matches: boolean;
    score: number;
    indices: number[];
}

/**
 * Fuzzy matches a search query against a target string.
 * Calculates score based on consecutive matches, word boundaries, and prefix bonuses.
 */
export function fuzzyMatch(pattern: string, str: string): FuzzyMatchResult {
    pattern = pattern.toLowerCase();
    const target = str.toLowerCase();

    if (!pattern) return { matches: true, score: 0, indices: [] };

    let pIdx = 0;
    let score = 0;
    const indices: number[] = [];

    // Exact match bonus
    if (target === pattern) {
        return { matches: true, score: 1000, indices: Array.from({ length: target.length }, (_, i) => i) };
    }

    // Basename match bonus
    const lastSlash = target.lastIndexOf('/');
    const lastBackslash = target.lastIndexOf('\\');
    const baseIdx = Math.max(lastSlash, lastBackslash) + 1;
    const basename = target.slice(baseIdx);

    if (basename.startsWith(pattern)) {
        score += 200;
    } else if (basename.includes(pattern)) {
        score += 100;
    }

    for (let tIdx = 0; tIdx < target.length && pIdx < pattern.length; tIdx++) {
        if (target[tIdx] === pattern[pIdx]) {
            indices.push(tIdx);
            score += 10;
            // Consecutive match bonus
            if (indices.length > 1 && indices[indices.length - 2] === tIdx - 1) {
                score += 15;
            }
            // Word boundary match bonus
            if (
                tIdx === 0 ||
                target[tIdx - 1] === '/' ||
                target[tIdx - 1] === '\\' ||
                target[tIdx - 1] === '_' ||
                target[tIdx - 1] === '-' ||
                target[tIdx - 1] === '.'
            ) {
                score += 30;
            }
            pIdx++;
        }
    }

    const matches = pIdx === pattern.length;
    return { matches, score: matches ? score : 0, indices: matches ? indices : [] };
}

/**
 * Adds a new tab or returns existing tabs if already present.
 */
export function openTab(tabs: TabFile[], newTab: TabFile): { tabs: TabFile[]; activePath: string } {
    const existingIndex = tabs.findIndex((t) => t.path === newTab.path);
    if (existingIndex >= 0) {
        return { tabs, activePath: newTab.path };
    }
    return { tabs: [...tabs, newTab], activePath: newTab.path };
}

/**
 * Closes a tab by path and determines the next active tab.
 */
export function closeTab(tabs: TabFile[], path: string, activePath: string | null): { tabs: TabFile[]; nextActivePath: string | null } {
    const remaining = tabs.filter((t) => t.path !== path);
    if (activePath !== path) {
        return { tabs: remaining, nextActivePath: activePath };
    }
    if (remaining.length === 0) {
        return { tabs: [], nextActivePath: null };
    }
    const closedIndex = tabs.findIndex((t) => t.path === path);
    const nextIndex = Math.min(closedIndex, remaining.length - 1);
    return { tabs: remaining, nextActivePath: remaining[nextIndex].path };
}

/**
 * Closes all tabs except the specified one.
 */
export function closeOtherTabs(tabs: TabFile[], keepPath: string): { tabs: TabFile[]; nextActivePath: string } {
    const kept = tabs.filter((t) => t.path === keepPath);
    return { tabs: kept, nextActivePath: keepPath };
}

/**
 * Closes all tabs to the right of the specified one.
 */
export function closeTabsToRight(tabs: TabFile[], targetPath: string): { tabs: TabFile[]; nextActivePath: string | null } {
    const targetIdx = tabs.findIndex((t) => t.path === targetPath);
    if (targetIdx === -1) return { tabs, nextActivePath: null };

    const remaining = tabs.slice(0, targetIdx + 1);
    return { tabs: remaining, nextActivePath: targetPath };
}

/**
 * Reorders tabs by moving a tab from fromIndex to toIndex.
 */
export function reorderTabs(tabs: TabFile[], fromIndex: number, toIndex: number): TabFile[] {
    if (fromIndex < 0 || fromIndex >= tabs.length || toIndex < 0 || toIndex >= tabs.length || fromIndex === toIndex) {
        return tabs;
    }
    const result = [...tabs];
    const [moved] = result.splice(fromIndex, 1);
    result.splice(toIndex, 0, moved);
    return result;
}

/**
 * Updates dirty / modified state of a tab.
 */
export function markTabModified(tabs: TabFile[], path: string, modified: boolean, newContent?: string): TabFile[] {
    return tabs.map((t) => {
        if (t.path === path) {
            return {
                ...t,
                modified,
                ...(newContent !== undefined ? { content: newContent } : {})
            };
        }
        return t;
    });
}

/**
 * Resolves the secondary split-editor file path after tabs change (close / closeOthers / closeAll).
 */
export function resolveSplitAfterClose(
    remainingPaths: string[],
    currentSplitPath: string | null,
    nextPrimaryPath: string | null
): string | null {
    if (!currentSplitPath || remainingPaths.length === 0) return null;
    if (remainingPaths.includes(currentSplitPath)) {
        return currentSplitPath;
    }
    const fallback = remainingPaths.find((p) => p !== nextPrimaryPath);
    return fallback ?? null;
}

/**
 * Deterministic fallback formatter when a language lacks a rich LSP/Monaco formatter
 * or before saving: trims trailing spaces, normalizes line endings, ensures final newline,
 * and formats valid JSON cleanly.
 */
export function formatTextDeterministic(content: string, language: string, tabSize = 2): string {
    const raw = String(content ?? '');
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    const lang = String(language || '').toLowerCase();

    if (lang === 'json' || lang === 'jsonc') {
        try {
            const parsed = JSON.parse(raw);
            return JSON.stringify(parsed, null, Math.max(2, Math.min(8, tabSize))) + eol;
        } catch {
            // Fall back to line hygiene for JSONC or partial JSON
        }
    }

    const lines = raw.split(/\r?\n/).map((line) => line.replace(/[ \t]+$/g, ''));
    while (lines.length > 1 && lines[lines.length - 1] === '') {
        lines.pop();
    }
    const joined = lines.join(eol);
    return joined.length > 0 ? `${joined}${eol}` : '';
}
