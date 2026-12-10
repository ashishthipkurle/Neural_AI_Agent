import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
    extractFimWindow,
    FimCompletionCache,
    createDebouncedFimController,
} from '../src/renderer/src/components/CodeEditor/inlineCompletionEngine';
import {
    filterChatSessions,
    forkChatSession,
    type AgentChatSession,
} from '../src/renderer/src/components/CodeEditor/codeAgentTypes';
import {
    convertVsCodeThemeToMonaco,
    sanitizeExtensionThemeId,
} from '../src/renderer/src/theme/monacoThemes';
import {
    parseNotebookJson,
    serializeNotebookJson,
    addNotebookCell,
    updateNotebookCellSource,
    updateNotebookCellType,
    deleteNotebookCell,
    recordNotebookCellOutput,
    extractOutputPreview,
} from '../src/renderer/src/components/CodeEditor/notebookHelpers';
import {
    computeDiffHunks,
    applyHunkAcceptance,
    applyHunkRejection,
} from '../src/renderer/src/components/CodeEditor/editor-core/hunkDiff';
import { ShilpiClient } from '../../../tools/sdk/typescript/shilpiSdk';

const DESKTOP_DIR = path.resolve(process.cwd());
const ROOT_DIR = path.resolve(DESKTOP_DIR, '../..');

test('FIM Inline Engine: window extraction, LRU/TTL cache, debounce coalescing, and AbortSignal cancellation', async () => {
    const sample = Array.from({ length: 50 }, (_, i) => `const line_${i + 1} = ${i + 1};`).join('\n');
    const win = extractFimWindow(sample, 25, 10, 5, 3);
    assert.ok(win.prefix.includes('const line_20 = 20;'));
    assert.ok(!win.prefix.includes('const line_10 = 10;'));
    assert.ok(win.suffix.includes('const line_28 = 28;'));
    assert.ok(!win.suffix.includes('const line_35 = 35;'));

    // Cache LRU eviction and TTL expiration
    const cache = new FimCompletionCache(2, 1000);
    cache.set('k1', 'v1', 100);
    cache.set('k2', 'v2', 100);
    assert.equal(cache.get('k1', 200), 'v1'); // refreshes k1
    cache.set('k3', 'v3', 250); // evicts k2
    assert.equal(cache.get('k2', 300), null);
    assert.equal(cache.get('k1', 300), 'v1');
    assert.equal(cache.get('k1', 1500), null); // expired past TTL

    // Debounce coalesces rapid requests into one fetch + cancellation aborts in-flight fetch
    let fetchCalls = 0;
    let observedSignalAborted = false;
    const ctrl = createDebouncedFimController({
        debounceMs: 40,
        fetcher: async (_payload, signal) => {
            fetchCalls++;
            signal.addEventListener('abort', () => {
                observedSignalAborted = true;
            });
            await new Promise((r) => setTimeout(r, 40));
            if (signal.aborted) return null;
            return 'return a + b;';
        },
    });

    const p1 = ctrl.requestCompletion({
        filePath: 'math.ts',
        fileContent: 'function add(a: number, b: number) {\n  ',
        cursorLine: 2,
        cursorColumn: 3,
        language: 'typescript',
        modelName: 'qwen2.5:1.5b',
    });
    const p2 = ctrl.requestCompletion({
        filePath: 'math.ts',
        fileContent: 'function add(a: number, b: number) {\n  ret',
        cursorLine: 2,
        cursorColumn: 6,
        language: 'typescript',
        modelName: 'qwen2.5:1.5b',
    });
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1, null);
    assert.equal(r2, 'return a + b;');
    assert.equal(fetchCalls, 1);

    // Repeating same cursor location hits cache with zero extra fetch
    const rCached = await ctrl.requestCompletion({
        filePath: 'math.ts',
        fileContent: 'function add(a: number, b: number) {\n  ret',
        cursorLine: 2,
        cursorColumn: 6,
        language: 'typescript',
        modelName: 'qwen2.5:1.5b',
    });
    assert.equal(rCached, 'return a + b;');
    assert.equal(fetchCalls, 1);

    // Triggering cancellation mid-flight aborts signal
    const slowCtrl = createDebouncedFimController({
        debounceMs: 10,
        fetcher: async (_payload, signal) => {
            signal.addEventListener('abort', () => {
                observedSignalAborted = true;
            });
            await new Promise((r) => setTimeout(r, 200));
            return 'never-used';
        },
    });
    const listeners: Array<() => void> = [];
    const fakeToken = {
        isCancellationRequested: false,
        onCancellationRequested: (cb: () => void) => {
            listeners.push(cb);
            return { dispose: () => {} };
        },
    };
    const pAbort = slowCtrl.requestCompletion(
        { filePath: 'a.ts', fileContent: 'const x = ', cursorLine: 1, cursorColumn: 11, language: 'typescript' },
        fakeToken
    );
    await new Promise((r) => setTimeout(r, 35));
    fakeToken.isCancellationRequested = true;
    listeners.forEach((fn) => fn());
    const abortedRes = await pAbort;
    assert.equal(abortedRes, null);
    assert.equal(observedSignalAborted, true);
});

test('Conversations Search & Fork: filters by title/content and deep-forks timeline cleanly', () => {
    const sessions: AgentChatSession[] = [
        {
            id: 's1',
            title: 'Auth Refactor',
            createdAt: 1000,
            updatedAt: 2000,
            model: 'qwen2.5:1.5b',
            timeline: [
                { id: 't1', role: 'user', timestamp: 1100, content: 'Fix JWT expiry check' },
                { id: 't2', role: 'turn', timestamp: 1200, summary: 'Updated token validator', isWorking: true },
                { id: 't3', role: 'user', timestamp: 1300, content: 'Also add tests' },
            ],
        },
        {
            id: 's2',
            title: 'UI Styling',
            createdAt: 1500,
            updatedAt: 1600,
            timeline: [{ id: 't4', role: 'user', timestamp: 1550, content: 'Tune glassmorphism border' }],
        },
    ];

    assert.equal(filterChatSessions(sessions, 'jwt').length, 1);
    assert.equal(filterChatSessions(sessions, 'jwt')[0].id, 's1');
    assert.equal(filterChatSessions(sessions, 'glassmorphism')[0].id, 's2');
    assert.equal(filterChatSessions(sessions, '').length, 2);

    const forked = forkChatSession(sessions[0], 2, { upToEntryId: 't2', nowMs: 5000, newId: 's1-fork' });
    assert.equal(forked.id, 's1-fork');
    assert.equal(forked.title, 'Auth Refactor (Fork)');
    assert.equal(forked.model, 'qwen2.5:1.5b');
    assert.equal(forked.timeline.length, 2);
    assert.equal(forked.timeline[1].isWorking, false);

    // Mutating fork never affects original session
    forked.timeline[0].content = 'Mutated';
    assert.equal(sessions[0].timeline[0].content, 'Fix JWT expiry check');
});

test('Extension Theme Converter & Jupyter Notebook (.ipynb) Parser/Serializer roundtrip', () => {
    const vsTheme = {
        name: 'Tokyo Indigo',
        type: 'dark',
        colors: {
            'editor.background': '#1a1b26',
            'editor.foreground': '#c0caf5',
        },
        tokenColors: [
            { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: '#565f89', fontStyle: 'italic' } },
            { scope: 'keyword, storage.type', settings: { foreground: '#9d7cd8', fontStyle: 'bold' } },
        ],
    };
    const monacoData = convertVsCodeThemeToMonaco(vsTheme);
    assert.equal(monacoData.base, 'vs-dark');
    assert.equal(monacoData.colors['editor.background'], '#1a1b26');
    assert.ok(monacoData.rules.some((r) => r.token === 'keyword' && r.foreground === '9d7cd8'));
    assert.equal(sanitizeExtensionThemeId('dev.theme', 'Tokyo Indigo'), 'ext-dev-theme-tokyo-indigo');

    const rawNb = JSON.stringify({
        nbformat: 4,
        nbformat_minor: 5,
        metadata: { kernelspec: { name: 'python3' } },
        cells: [
            { id: 'c1', cell_type: 'markdown', metadata: {}, source: ['# Title\n', 'Intro'] },
            { id: 'c2', cell_type: 'code', execution_count: null, metadata: {}, outputs: [], source: 'print(2 + 2)' },
        ],
    });
    const parsed = parseNotebookJson(rawNb);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.notebook?.cells.length, 2);
    assert.equal(parsed.notebook?.cells[0].sourceText, '# Title\nIntro');

    let doc = addNotebookCell(parsed.notebook!, 'code', 1);
    const addedId = doc.cells[2].id;
    doc = updateNotebookCellSource(doc, addedId, 'x = 42\nprint(x)');
    doc = recordNotebookCellOutput(doc, addedId, '42', 1);
    assert.equal(extractOutputPreview(doc.cells[2].outputs), '42');
    doc = updateNotebookCellType(doc, addedId, 'markdown');
    assert.equal(doc.cells[2].cell_type, 'markdown');
    doc = deleteNotebookCell(doc, addedId);
    assert.equal(doc.cells.length, 2);

    const roundtripped = parseNotebookJson(serializeNotebookJson(doc));
    assert.equal(roundtripped.ok, true);
    assert.equal(roundtripped.notebook?.cells[1].sourceText, 'print(2 + 2)');
});

test('E2E IDE session workflow (workspace -> agent run -> multi-hunk accept/reject -> rebase check -> inventories)', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-phaseL-e2e-'));
    try {
        const filePath = path.join(tmp, 'calculator.ts');
        const original = [
            'export function add(a: number, b: number) {',
            '    return a + b;',
            '}',
            '',
            'export function mul(a: number, b: number) {',
            '    return a * b;',
            '}',
            '',
        ].join('\n');
        fs.writeFileSync(filePath, original, 'utf-8');

        // Agent proposes two hunks via SDK custom tool execution
        const client = new ShilpiClient();
        const agent = client.createAgent({ name: 'e2e-agent', workspaceRoot: tmp });
        agent.registerTool({
            name: 'propose_refactor',
            description: 'Proposes calculator refactor diff',
            handler: async ({ text }) =>
                String(text)
                    .replace('return a + b;', 'return Number(a) + Number(b);')
                    .replace('return a * b;', 'return 0; // unwanted'),
        });
        const proposed = await agent.invokeRegisteredTool('propose_refactor', { text: original });
        const hunks = computeDiffHunks(original, proposed);
        assert.equal(hunks.length, 2);

        // User accepts hunk 0 (safe Number coercion) and rejects hunk 1 (unwanted zero return)
        const afterAccept0 = applyHunkAcceptance(original, proposed, hunks[0]);
        assert.ok(afterAccept0.includes('Number(a) + Number(b)'));
        assert.ok(afterAccept0.includes('return a * b;'));

        const afterReject1 = applyHunkRejection(original, proposed, hunks[1]);
        assert.ok(afterReject1.includes('return Number(a) + Number(b);'));
        assert.ok(afterReject1.includes('return a * b;'));

        fs.writeFileSync(filePath, afterAccept0, 'utf-8');
        assert.ok(fs.readFileSync(filePath, 'utf-8').includes('Number(a) + Number(b)'));

        // Maintenance script & inventory verification
        const rebaseScript = path.join(ROOT_DIR, 'scripts', 'rebase-upstream.sh');
        assert.ok(fs.existsSync(rebaseScript));
        assert.ok(fs.readFileSync(rebaseScript, 'utf-8').includes('git rebase'));

        const genScriptPath = path.join(DESKTOP_DIR, 'scripts', 'generate-inventories.mjs');
        const cliVerify = execFileSync(process.execPath, [genScriptPath, '--verify'], {
            cwd: ROOT_DIR,
            encoding: 'utf-8',
        });
        assert.ok(cliVerify.includes('Inventory verification OK'));

        const genMod = await import(pathToFileURL(genScriptPath).href);
        assert.equal(genMod.generateAllInventories(ROOT_DIR, { verify: true }).ok, true);

        const allRunner = fs.readFileSync(path.join(DESKTOP_DIR, 'scripts', 'run-all-tests.mjs'), 'utf-8');
        for (const p of ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L']) {
            assert.ok(allRunner.includes(`'${p}'`), `Missing phase ${p} in run-all-tests.mjs`);
            assert.ok(fs.existsSync(path.join(DESKTOP_DIR, 'scripts', `run-phase${p}-tests.mjs`)));
        }
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
