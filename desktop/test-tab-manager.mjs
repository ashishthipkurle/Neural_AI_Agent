import test from 'node:test';
import assert from 'node:assert/strict';

// Helper functions reimplemented to test in node environment
function fuzzyMatch(pattern, str) {
    pattern = pattern.toLowerCase();
    const target = str.toLowerCase();

    if (!pattern) return { matches: true, score: 0, indices: [] };

    let pIdx = 0;
    let score = 0;
    const indices = [];

    if (target === pattern) {
        return { matches: true, score: 1000, indices: Array.from({ length: target.length }, (_, i) => i) };
    }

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
            if (indices.length > 1 && indices[indices.length - 2] === tIdx - 1) {
                score += 15;
            }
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

function openTab(tabs, newTab) {
    const existingIndex = tabs.findIndex((t) => t.path === newTab.path);
    if (existingIndex >= 0) {
        return { tabs, activePath: newTab.path };
    }
    return { tabs: [...tabs, newTab], activePath: newTab.path };
}

function closeTab(tabs, path, activePath) {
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

function closeOtherTabs(tabs, keepPath) {
    const kept = tabs.filter((t) => t.path === keepPath);
    return { tabs: kept, nextActivePath: keepPath };
}

function closeTabsToRight(tabs, targetPath) {
    const targetIdx = tabs.findIndex((t) => t.path === targetPath);
    if (targetIdx === -1) return { tabs, nextActivePath: null };
    const remaining = tabs.slice(0, targetIdx + 1);
    return { tabs: remaining, nextActivePath: targetPath };
}

function reorderTabs(tabs, fromIndex, toIndex) {
    if (fromIndex < 0 || fromIndex >= tabs.length || toIndex < 0 || toIndex >= tabs.length || fromIndex === toIndex) {
        return tabs;
    }
    const result = [...tabs];
    const [moved] = result.splice(fromIndex, 1);
    result.splice(toIndex, 0, moved);
    return result;
}

function markTabModified(tabs, path, modified, newContent) {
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

test('Fuzzy Match: exact matches score highest', () => {
    const res = fuzzyMatch('App.tsx', 'src/App.tsx');
    assert.equal(res.matches, true);
    assert.ok(res.score > 200, 'Score should include basename start bonus');
});

test('Fuzzy Match: partial characters match across paths', () => {
    const res = fuzzyMatch('cbar', 'src/components/CustomTitleBar.tsx');
    assert.equal(res.matches, true);
    assert.ok(res.indices.length >= 4);
});

test('Fuzzy Match: non-matching query returns false', () => {
    const res = fuzzyMatch('xyz123', 'src/App.tsx');
    assert.equal(res.matches, false);
    assert.equal(res.score, 0);
});

test('Tab Management: openTab adds new file and sets active', () => {
    const initialTabs = [];
    const tabA = { path: '/src/a.ts', name: 'a.ts', content: '', language: 'typescript', modified: false };
    const res = openTab(initialTabs, tabA);
    assert.equal(res.tabs.length, 1);
    assert.equal(res.activePath, '/src/a.ts');
});

test('Tab Management: openTab deduplicates already open file', () => {
    const tabA = { path: '/src/a.ts', name: 'a.ts', content: '', language: 'typescript', modified: false };
    const res1 = openTab([], tabA);
    const res2 = openTab(res1.tabs, tabA);
    assert.equal(res2.tabs.length, 1);
    assert.equal(res2.activePath, '/src/a.ts');
});

test('Tab Management: closeTab selects adjacent tab when closing active', () => {
    const tabA = { path: '/src/a.ts', name: 'a.ts', content: '', language: 'typescript', modified: false };
    const tabB = { path: '/src/b.ts', name: 'b.ts', content: '', language: 'typescript', modified: false };
    const tabC = { path: '/src/c.ts', name: 'c.ts', content: '', language: 'typescript', modified: false };
    const tabs = [tabA, tabB, tabC];

    const res = closeTab(tabs, '/src/b.ts', '/src/b.ts');
    assert.equal(res.tabs.length, 2);
    assert.equal(res.nextActivePath, '/src/c.ts');
});

test('Tab Management: closeTab on last tab leaves empty and null active', () => {
    const tabA = { path: '/src/a.ts', name: 'a.ts', content: '', language: 'typescript', modified: false };
    const res = closeTab([tabA], '/src/a.ts', '/src/a.ts');
    assert.equal(res.tabs.length, 0);
    assert.equal(res.nextActivePath, null);
});

test('Tab Management: closeOtherTabs preserves only target tab', () => {
    const tabA = { path: '/src/a.ts', name: 'a.ts', content: '', language: 'typescript', modified: false };
    const tabB = { path: '/src/b.ts', name: 'b.ts', content: '', language: 'typescript', modified: false };
    const tabC = { path: '/src/c.ts', name: 'c.ts', content: '', language: 'typescript', modified: false };
    const tabs = [tabA, tabB, tabC];

    const res = closeOtherTabs(tabs, '/src/b.ts');
    assert.equal(res.tabs.length, 1);
    assert.equal(res.tabs[0].path, '/src/b.ts');
    assert.equal(res.nextActivePath, '/src/b.ts');
});

test('Tab Management: closeTabsToRight removes all tabs after target', () => {
    const tabA = { path: '/src/a.ts', name: 'a.ts', content: '', language: 'typescript', modified: false };
    const tabB = { path: '/src/b.ts', name: 'b.ts', content: '', language: 'typescript', modified: false };
    const tabC = { path: '/src/c.ts', name: 'c.ts', content: '', language: 'typescript', modified: false };
    const tabs = [tabA, tabB, tabC];

    const res = closeTabsToRight(tabs, '/src/b.ts');
    assert.equal(res.tabs.length, 2);
    assert.deepEqual(res.tabs.map(t => t.path), ['/src/a.ts', '/src/b.ts']);
});

test('Tab Management: reorderTabs moves tab to new position', () => {
    const tabA = { path: '/src/a.ts', name: 'a.ts', content: '', language: 'typescript', modified: false };
    const tabB = { path: '/src/b.ts', name: 'b.ts', content: '', language: 'typescript', modified: false };
    const tabC = { path: '/src/c.ts', name: 'c.ts', content: '', language: 'typescript', modified: false };
    const tabs = [tabA, tabB, tabC];

    const reordered = reorderTabs(tabs, 2, 0);
    assert.deepEqual(reordered.map(t => t.path), ['/src/c.ts', '/src/a.ts', '/src/b.ts']);
});

test('Tab Management: markTabModified updates dirty flag and content', () => {
    const tabA = { path: '/src/a.ts', name: 'a.ts', content: 'hello', language: 'typescript', modified: false };
    const updated = markTabModified([tabA], '/src/a.ts', true, 'hello world');
    assert.equal(updated[0].modified, true);
    assert.equal(updated[0].content, 'hello world');
});
