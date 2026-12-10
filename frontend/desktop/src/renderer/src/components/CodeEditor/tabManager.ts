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

// ─── Arbitrary Recursive Split Grid (Horizontal & Vertical Panes) ──────────

export type SplitDirection = 'horizontal' | 'vertical';

export interface EditorGroupLeaf {
    kind: 'group';
    id: string;
    activeTab: string | null;
    tabs?: string[];
}

export interface EditorGroupSplit {
    kind: 'split';
    id: string;
    direction: SplitDirection;
    children: EditorGroupNode[];
    sizes?: number[];
}

export type EditorGroupNode = EditorGroupLeaf | EditorGroupSplit;

let nextGroupSeq = 1;
function allocGroupId(prefix: string): string {
    nextGroupSeq += 1;
    return `${prefix}-${nextGroupSeq}`;
}

export function normalizeGroupSizes(count: number, sizes?: number[]): number[] {
    if (count <= 0) return [];
    if (Array.isArray(sizes) && sizes.length === count) {
        const sum = sizes.reduce((acc, n) => acc + (Number.isFinite(n) && n > 0 ? n : 0), 0);
        if (sum > 0) {
            return sizes.map((n) => ((Number.isFinite(n) && n > 0 ? n : sum / count) / sum) * 100);
        }
    }
    const equal = 100 / count;
    return Array.from({ length: count }, () => equal);
}

export function createInitialEditorGrid(primaryFile: string | null = null): {
    root: EditorGroupNode;
    focusedGroupId: string;
} {
    return {
        root: {
            kind: 'group',
            id: 'group-primary',
            activeTab: primaryFile ?? null,
            tabs: primaryFile ? [primaryFile] : [],
        },
        focusedGroupId: 'group-primary',
    };
}

export function collectGridGroups(node: EditorGroupNode): EditorGroupLeaf[] {
    if (node.kind === 'group') return [node];
    const out: EditorGroupLeaf[] = [];
    for (const child of node.children) {
        out.push(...collectGridGroups(child));
    }
    return out;
}

export function findGroupInGrid(node: EditorGroupNode, groupId: string): EditorGroupLeaf | null {
    if (node.kind === 'group') {
        return node.id === groupId ? node : null;
    }
    for (const child of node.children) {
        const hit = findGroupInGrid(child, groupId);
        if (hit) return hit;
    }
    return null;
}

/**
 * Splits `targetGroupId` into a horizontal (side-by-side) or vertical (top/bottom) container.
 * If the direct parent split already matches `direction`, appends as a sibling column/row cleanly.
 */
export function splitEditorGroup(
    root: EditorGroupNode,
    targetGroupId: string,
    direction: SplitDirection,
    filePath: string | null
): { root: EditorGroupNode; newGroupId: string } {
    const newGroupId = allocGroupId('group');
    const newLeaf: EditorGroupLeaf = {
        kind: 'group',
        id: newGroupId,
        activeTab: filePath,
        tabs: filePath ? [filePath] : [],
    };

    const transform = (node: EditorGroupNode): EditorGroupNode => {
        if (node.kind === 'group') {
            if (node.id !== targetGroupId) return node;
            return {
                kind: 'split',
                id: allocGroupId('split'),
                direction,
                children: [node, newLeaf],
                sizes: [50, 50],
            };
        }
        const directIdx = node.children.findIndex(
            (ch) => ch.kind === 'group' && ch.id === targetGroupId
        );
        if (directIdx >= 0 && node.direction === direction) {
            const nextChildren = [...node.children];
            nextChildren.splice(directIdx + 1, 0, newLeaf);
            return {
                ...node,
                children: nextChildren,
                sizes: normalizeGroupSizes(nextChildren.length),
            };
        }
        return {
            ...node,
            children: node.children.map(transform),
        };
    };

    const nextRoot = transform(root);
    return { root: nextRoot, newGroupId };
}

/**
 * Closes a leaf group and collapses redundant 1-child split containers.
 * Never removes the last remaining group.
 */
export function closeEditorGroup(
    root: EditorGroupNode,
    groupId: string
): { root: EditorGroupNode; nextFocusId: string } {
    const allBefore = collectGridGroups(root);
    if (allBefore.length <= 1) {
        return { root, nextFocusId: allBefore[0]?.id || 'group-primary' };
    }

    const collapse = (node: EditorGroupNode): EditorGroupNode | null => {
        if (node.kind === 'group') {
            return node.id === groupId ? null : node;
        }
        const remaining: EditorGroupNode[] = [];
        const remainingSizes: number[] = [];
        const curSizes = normalizeGroupSizes(node.children.length, node.sizes);
        for (let i = 0; i < node.children.length; i++) {
            const collapsed = collapse(node.children[i]);
            if (collapsed !== null) {
                remaining.push(collapsed);
                remainingSizes.push(curSizes[i]);
            }
        }
        if (remaining.length === 0) return null;
        if (remaining.length === 1) return remaining[0];
        return {
            ...node,
            children: remaining,
            sizes: normalizeGroupSizes(remaining.length, remainingSizes),
        };
    };

    const nextRoot = collapse(root) || root;
    const after = collectGridGroups(nextRoot);
    return {
        root: nextRoot,
        nextFocusId: after[0]?.id || 'group-primary',
    };
}

export function setSplitGroupSizes(
    root: EditorGroupNode,
    splitId: string,
    sizes: number[]
): EditorGroupNode {
    if (root.kind === 'group') return root;
    if (root.id === splitId) {
        return {
            ...root,
            sizes: normalizeGroupSizes(root.children.length, sizes),
        };
    }
    return {
        ...root,
        children: root.children.map((ch) => setSplitGroupSizes(ch, splitId, sizes)),
    };
}

export function setGroupActiveFile(
    root: EditorGroupNode,
    groupId: string,
    filePath: string | null
): EditorGroupNode {
    if (root.kind === 'group') {
        if (root.id !== groupId) return root;
        const baseTabs = Array.isArray(root.tabs) ? root.tabs.filter(Boolean) : [];
        const nextTabs = filePath && !baseTabs.includes(filePath) ? [...baseTabs, filePath] : baseTabs;
        return { ...root, activeTab: filePath, tabs: nextTabs };
    }
    return {
        ...root,
        children: root.children.map((ch) => setGroupActiveFile(ch, groupId, filePath)),
    };
}

export function closeTabInGroup(
    root: EditorGroupNode,
    groupId: string,
    filePath: string
): { root: EditorGroupNode; nextFocusId: string } {
    const target = findGroupInGrid(root, groupId);
    if (!target) return { root, nextFocusId: groupId };
    const prevTabs = Array.isArray(target.tabs) && target.tabs.length > 0
        ? target.tabs
        : (target.activeTab ? [target.activeTab] : []);
    const remainingTabs = prevTabs.filter((t) => t !== filePath);
    if (remainingTabs.length === 0 && collectGridGroups(root).length > 1) {
        return closeEditorGroup(root, groupId);
    }
    const nextActive = target.activeTab === filePath ? (remainingTabs[remainingTabs.length - 1] ?? null) : target.activeTab;
    const updateLeaf = (node: EditorGroupNode): EditorGroupNode => {
        if (node.kind === 'group') {
            return node.id === groupId ? { ...node, activeTab: nextActive, tabs: remainingTabs } : node;
        }
        return { ...node, children: node.children.map(updateLeaf) };
    };
    return { root: updateLeaf(root), nextFocusId: groupId };
}

export function moveTabBetweenGroups(
    root: EditorGroupNode,
    sourceGroupId: string,
    targetGroupId: string,
    filePath: string
): EditorGroupNode {
    if (!filePath || sourceGroupId === targetGroupId) return root;
    const withAdded = setGroupActiveFile(root, targetGroupId, filePath);
    if (collectGridGroups(withAdded).length <= 1) return withAdded;
    const src = findGroupInGrid(withAdded, sourceGroupId);
    if (!src) return withAdded;
    const srcTabs = (Array.isArray(src.tabs) && src.tabs.length > 0 ? src.tabs : (src.activeTab ? [src.activeTab] : [])).filter(
        (t) => t !== filePath
    );
    if (srcTabs.length === 0) {
        return closeEditorGroup(withAdded, sourceGroupId).root;
    }
    const nextSrcActive = src.activeTab === filePath ? srcTabs[srcTabs.length - 1] : src.activeTab;
    const updateSrc = (node: EditorGroupNode): EditorGroupNode => {
        if (node.kind === 'group') {
            return node.id === sourceGroupId ? { ...node, activeTab: nextSrcActive, tabs: srcTabs } : node;
        }
        return { ...node, children: node.children.map(updateSrc) };
    };
    return updateSrc(withAdded);
}

export function replaceMissingFileInGrid(
    root: EditorGroupNode,
    removedPath: string,
    fallbackPath: string | null
): EditorGroupNode {
    if (root.kind === 'group') {
        const filteredTabs = (root.tabs || []).filter((t) => t !== removedPath);
        if (root.activeTab !== removedPath) {
            return filteredTabs.length === (root.tabs || []).length ? root : { ...root, tabs: filteredTabs };
        }
        const nextActive = filteredTabs[filteredTabs.length - 1] ?? fallbackPath;
        const nextTabs = nextActive && !filteredTabs.includes(nextActive) ? [...filteredTabs, nextActive] : filteredTabs;
        return { ...root, activeTab: nextActive, tabs: nextTabs };
    }
    return {
        ...root,
        children: root.children.map((ch) => replaceMissingFileInGrid(ch, removedPath, fallbackPath)),
    };
}
