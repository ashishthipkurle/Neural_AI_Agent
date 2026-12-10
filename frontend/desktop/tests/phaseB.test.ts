import test from 'node:test';
import assert from 'node:assert/strict';

import {
    BUILTIN_SLASH_COMMANDS,
    normalizeSlashCommandName,
    loadSavedPrompts,
    saveCustomPrompt,
    deleteCustomPrompt,
    getAllSlashCommands,
    detectComposerTrigger,
    applyTriggerReplacement,
    expandSlashTemplate,
    filterMentionItems,
    filterSlashCommands,
    buildMentionInsertText,
    parseMentionTokens,
    resolveComposerPrompt,
    type MentionItem,
} from '../src/renderer/src/components/CodeEditor/mentionSlashTypes';
import { buildCheckpoints } from '../src/renderer/src/components/CodeEditor/CheckpointUI';
import {
    computeNextEditSuggestions,
    NextEditNavigator,
} from '../src/renderer/src/components/CodeEditor/nextEditSuggestions';
import type { TimelineEntry } from '../src/renderer/src/components/CodeEditor/codeAgentTypes';

function createMemoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
    const map = new Map<string, string>();
    return {
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => {
            map.set(k, v);
        },
    };
}

test('detectComposerTrigger detects @-mentions and line-start /slash commands accurately', () => {
    // At start of input
    assert.deepEqual(detectComposerTrigger('@app', 4), { mode: 'mention', query: 'app', start: 0 });
    assert.deepEqual(detectComposerTrigger('/exp', 4), { mode: 'slash', query: 'exp', start: 0 });

    // After whitespace
    assert.deepEqual(detectComposerTrigger('Check @prob', 11), { mode: 'mention', query: 'prob', start: 6 });

    // Reject email / mid-word '@'
    assert.equal(detectComposerTrigger('user@example.com', 10), null);

    // Reject '/' in middle of a line (e.g. URL/path)
    assert.equal(detectComposerTrigger('see src/utils', 13), null);

    // Allow '/' on a new line even with leading indentation
    assert.deepEqual(detectComposerTrigger('hello\n  /fix', 12), { mode: 'slash', query: 'fix', start: 8 });

    // Closed by trailing space
    assert.equal(detectComposerTrigger('/fix ', 5), null);
    assert.equal(detectComposerTrigger('check @problems ', 16), null);
});

test('applyTriggerReplacement and buildMentionInsertText handle paths with spaces safely', () => {
    const quotedFile = buildMentionInsertText({
        kind: 'file',
        label: 'my file.ts',
        filePath: 'D:\\All Projects\\my file.ts',
        insertText: '',
    });
    assert.equal(quotedFile, '@file:"D:\\All Projects\\my file.ts"');

    const unquotedFile = buildMentionInsertText({
        kind: 'file',
        label: 'App.tsx',
        filePath: 'src/App.tsx',
        insertText: '',
    });
    assert.equal(unquotedFile, '@file:src/App.tsx');

    const replaced = applyTriggerReplacement('Check @app and fix', 6, 10, unquotedFile);
    assert.equal(replaced.nextValue, 'Check @file:src/App.tsx and fix');
    assert.equal(replaced.nextCursorPos, 23);

    const slashReplaced = applyTriggerReplacement('/ex', 0, 3, '/explain');
    assert.equal(slashReplaced.nextValue, '/explain ');
    assert.equal(slashReplaced.nextCursorPos, 9);
});

test('parseMentionTokens extracts all 7 mention kinds including quoted paths', () => {
    const prompt =
        'Inspect @file:"D:\\All Projects\\My AI Agent\\src/App.tsx" @folder:src/utils @symbol:AgentPanel @terminal @problems @diff @selection';
    const tokens = parseMentionTokens(prompt);
    assert.deepEqual(
        tokens.map((t) => [t.kind, t.value]),
        [
            ['file', 'D:\\All Projects\\My AI Agent\\src/App.tsx'],
            ['folder', 'src/utils'],
            ['symbol', 'AgentPanel'],
            ['terminal', 'terminal'],
            ['problems', 'problems'],
            ['diff', 'diff'],
            ['selection', 'selection'],
        ]
    );
});

test('filterMentionItems prioritizes exact, prefix, substring, detail, and kind matches', () => {
    const items: MentionItem[] = [
        { kind: 'file', label: 'myAppRouter.ts', detail: 'src/router', insertText: '@file:myAppRouter.ts' },
        { kind: 'file', label: 'appConfig.ts', detail: 'src/config', insertText: '@file:appConfig.ts' },
        { kind: 'file', label: 'app', detail: 'src/app.ts', insertText: '@file:app' },
        { kind: 'terminal', label: '@terminal', detail: 'Recent output', insertText: '@terminal' },
    ];
    const filtered = filterMentionItems(items, 'app');
    assert.equal(filtered.length, 3);
    assert.equal(filtered[0].label, 'app');            // exact match (100)
    assert.equal(filtered[1].label, 'appConfig.ts');   // prefix match (80)
    assert.equal(filtered[2].label, 'myAppRouter.ts'); // substring match (60)

    const filteredSlash = filterSlashCommands(BUILTIN_SLASH_COMMANDS, 'commit');
    assert.equal(filteredSlash.length, 1);
    assert.equal(filteredSlash[0].command, '/commit');
});

test('Saved custom prompt CRUD persists, overrides built-ins cleanly, and deletes', () => {
    const store = createMemoryStorage();
    assert.equal(normalizeSlashCommandName('  My Audit! '), '/my-audit');

    saveCustomPrompt(
        {
            command: 'security-audit',
            label: 'Security Audit',
            description: 'Check OWASP issues',
            promptTemplate: 'Audit for XSS/SQLi:\n{{selection_or_file}}',
        },
        store
    );
    saveCustomPrompt(
        {
            command: '/explain',
            label: 'Short Explain',
            promptTemplate: 'Brief 3-bullet summary:\n{{selection_or_file}}',
        },
        store
    );

    const saved = loadSavedPrompts(store);
    assert.equal(saved.length, 2);

    const all = getAllSlashCommands(saved);
    const customExplain = all.find((c) => c.command === '/explain');
    assert.ok(customExplain?.isCustom);
    assert.equal(customExplain?.label, 'Short Explain');
    assert.ok(all.some((c) => c.command === '/security-audit' && c.isCustom));

    const afterDelete = deleteCustomPrompt('/explain', store);
    assert.equal(afterDelete.length, 1);
    const restoredExplain = getAllSlashCommands(afterDelete).find((c) => c.command === '/explain');
    assert.equal(restoredExplain?.isCustom, undefined);
});

test('expandSlashTemplate and resolveComposerPrompt inject workspace context accurately', () => {
    const expanded = expandSlashTemplate(
        'Fix:\n{{selection_or_file}}\n\n{{problems}}',
        {
            selection: 'const x: number = "bad";',
            selectionFilePath: 'src/index.ts',
            selectionLineRange: { start: 10, end: 10 },
            problems: '[ERROR] src/index.ts:10 - Type mismatch',
        },
        'preserve exported signature'
    );
    assert.ok(expanded.includes('Selection (src/index.ts:10-10):'));
    assert.ok(expanded.includes('[ERROR] src/index.ts:10 - Type mismatch'));
    assert.ok(expanded.includes('Additional instructions: preserve exported signature'));

    const resolved = resolveComposerPrompt(
        '/fix keep strict types @file:"src/my utils.ts" @terminal @diff',
        {
            activeFilePath: 'src/index.ts',
            activeFileContent: 'const x = 1;',
            problems: 'Line 1 warning',
            terminalOutput: 'TypeError: x is not a function',
            diff: 'diff --git a/src/index.ts b/src/index.ts',
        }
    );
    assert.equal(resolved.matchedSlashCommand?.command, '/fix');
    assert.deepEqual(resolved.mentionedFilePaths, ['src/my utils.ts']);
    assert.ok(resolved.usedKinds.includes('terminal'));
    assert.ok(resolved.usedKinds.includes('diff'));
    assert.ok(resolved.resolvedPrompt.includes('Additional instructions: keep strict types @file:"src/my utils.ts" @terminal @diff'));
    assert.ok(resolved.resolvedPrompt.includes('Recent Terminal Output'));
    assert.ok(resolved.resolvedPrompt.includes('TypeError: x is not a function'));
    assert.ok(resolved.resolvedPrompt.includes('Current Git Diff'));
});

test('buildCheckpoints extracts completed turns with preTurnFiles snapshots and skips in-progress turns', () => {
    const timeline: TimelineEntry[] = [
        { id: 'u1', role: 'user', timestamp: 1000, content: 'edit a.ts' },
        {
            id: 't1',
            role: 'turn',
            timestamp: 1001,
            isWorking: false,
            summary: 'Updated a.ts',
            modelUsed: 'qwen3-coder',
            preTurnFiles: [{ path: 'src/a.ts', content: 'old', isNew: false }],
            fileChanges: [
                {
                    filePath: 'src/a.ts',
                    name: 'a.ts',
                    isNew: false,
                    originalContent: 'old',
                    newContent: 'new',
                    diff: '',
                    added: 1,
                    removed: 1,
                    changedLines: [1],
                },
            ],
        },
        {
            id: 't2',
            role: 'turn',
            timestamp: 2000,
            isWorking: true,
            preTurnFiles: [{ path: 'src/b.ts', content: 'old b', isNew: false }],
        },
    ];

    const checkpoints = buildCheckpoints(timeline);
    assert.equal(checkpoints.length, 1);
    assert.equal(checkpoints[0].id, 't1');
    assert.equal(checkpoints[0].turnIndex, 1);
    assert.equal(checkpoints[0].filesSnapshot[0].content, 'old');
    assert.deepEqual(checkpoints[0].filesChanged, ['src/a.ts']);
    assert.equal(checkpoints[0].modelUsed, 'qwen3-coder');
});

test('computeNextEditSuggestions prioritizes diagnostics, nearby TODOs, test files, and dependents', () => {
    const suggestions = computeNextEditSuggestions({
        changedFiles: [
            {
                filePath: 'src/billing.ts',
                changedLines: [10],
                content: [
                    'export function calculateTotal(items: number[]) {',
                    ...Array(7).fill('  // filler'),
                    '  // TODO: handle currency rounding',
                    '  return items.reduce((a, b) => a + b, 0);',
                    ...Array(30).fill('  // spacer'),
                    '  // TODO: far away item outside 20-line window',
                    '}',
                ].join('\n'),
            },
        ],
        allFiles: ['src/billing.ts', 'src/billing.test.ts', 'src/checkout.ts'],
        allFileContents: {
            'src/checkout.ts': "import { calculateTotal } from './billing';\nexport const run = () => calculateTotal([1, 2]);",
        },
        diagnostics: [
            { filePath: 'src/billing.ts', line: 3, message: 'Unused variable', severity: 'error' },
        ],
    });

    assert.equal(suggestions.length, 4);
    assert.equal(suggestions[0].kind, 'diagnostic'); // priority 10
    assert.equal(suggestions[1].kind, 'todo');       // priority 8 (far TODO at line 42 excluded)
    assert.equal(suggestions[1].line, 9);
    assert.equal(suggestions[2].kind, 'test');       // priority 7
    assert.equal(suggestions[2].filePath, 'src/billing.test.ts');
    assert.equal(suggestions[3].kind, 'dependent');  // priority 6
    assert.equal(suggestions[3].filePath, 'src/checkout.ts');

    const nav = new NextEditNavigator();
    nav.update(suggestions);
    assert.equal(nav.count(), 4);
    assert.equal(nav.next()?.kind, 'diagnostic');
    assert.equal(nav.next()?.kind, 'todo');
    assert.equal(nav.previous()?.kind, 'diagnostic');
    assert.equal(nav.previous()?.kind, 'dependent'); // wraps cleanly
    nav.clear();
    assert.equal(nav.next(), null);
});
