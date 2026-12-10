import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ContextEngine } from '../src/main/context/ContextEngine';
import { HooksManager } from '../src/main/hooks/HooksManager';
import { McpManager } from '../src/main/protocols/McpManager';
import { MigrationImporter } from '../src/main/services/MigrationImporter';
import {
    advanceShilpi2Tasks,
    buildShilpi2DefaultTasks,
    detectReasoningLoop,
    isOpencodeCompactionText,
    resolveShilpi2SessionKey,
} from '../src/main/ipc/opencodeHelpers';
import {
    createShellIntegrationTracker,
    extractPassivePromptCwd,
    getShellIntegrationSetupSnippet,
    parseTerminalOscSequences,
} from '../src/renderer/src/components/CodeEditor/terminalShellIntegration';
import {
    DEFAULT_ACCESSIBILITY_PREFS,
    type StorageLike,
    deleteCustomProfile,
    eventToShortcutCombo,
    exportProfileBundle,
    getActiveProfile,
    getEffectiveShortcut,
    importProfileBundle,
    loadProfilesState,
    mapVsCodeKeybindingsToShilpi,
    matchesShortcut,
    normalizeShortcutCombo,
    saveProfilesState,
    switchActiveProfile,
    tLocale,
    upsertCustomProfile,
} from '../src/renderer/src/lib/workbenchPrefs';

function createMemoryStorage(): StorageLike {
    const map = new Map<string, string>();
    return {
        getItem(k: string) {
            return map.has(k) ? map.get(k)! : null;
        },
        setItem(k: string, v: string) {
            map.set(k, v);
        },
    };
}

test('Workbench Keybindings Registry normalizes shortcuts, matches events, and maps VS Code keybindings', () => {
    assert.equal(normalizeShortcutCombo('ctrl+shift+p'), 'Ctrl+Shift+P');
    assert.equal(normalizeShortcutCombo('cmd+k'), 'Ctrl+K');
    assert.equal(normalizeShortcutCombo('alt+z'), 'Alt+Z');

    const fakeEvent = { ctrlKey: true, metaKey: false, altKey: false, shiftKey: true, key: 'p' };
    assert.equal(eventToShortcutCombo(fakeEvent), 'Ctrl+Shift+P');
    assert.equal(matchesShortcut(fakeEvent, 'ctrl+shift+p'), true);
    assert.equal(matchesShortcut(fakeEvent, 'Ctrl+P'), false);

    assert.equal(getEffectiveShortcut('file:save', {}), 'Ctrl+S');
    assert.equal(getEffectiveShortcut('file:save', { 'file:save': 'ctrl+alt+s' }), 'Ctrl+Alt+S');

    const mapped = mapVsCodeKeybindingsToShilpi([
        { key: 'ctrl+e', command: 'workbench.action.quickOpen' },
        { key: 'ctrl+shift+w', command: 'editor.action.toggleWordWrap' },
        { key: 'ctrl+s', command: '-workbench.action.files.save' },
        { key: 'ctrl+f1', command: 'unknown.command.ignored' },
    ]);
    assert.equal(mapped['file:quickOpen'], 'Ctrl+E');
    assert.equal(mapped['editor:toggleWordWrap'], 'Ctrl+Shift+W');
    assert.equal(mapped['file:save'], undefined);
});

test('Workbench Profiles, Localization & Accessibility support switching, custom CRUD, and JSON import/export', () => {
    const storage = createMemoryStorage();
    let state = loadProfilesState(storage);
    assert.equal(state.activeProfileId, 'default');
    assert.ok(state.profiles.length >= 3);

    state = switchActiveProfile(state, 'pair-review');
    assert.equal(getActiveProfile(state).settings.accessibility.screenReaderMode, true);
    assert.equal(getActiveProfile(state).settings.themeMode, 'dark');

    state = upsertCustomProfile(state, {
        name: 'Hindi Focus',
        builtIn: false,
        settings: {
            themeMode: 'light',
            fontSize: 15,
            tabSize: 4,
            minimap: false,
            wordWrap: 'on',
            locale: 'hi',
            accessibility: { ...DEFAULT_ACCESSIBILITY_PREFS, reducedMotion: true },
            keybindings: { 'workbench:toggleTerminal': 'Ctrl+J' },
        },
    });
    saveProfilesState(state, storage);

    const reloaded = loadProfilesState(storage);
    const active = getActiveProfile(reloaded);
    assert.equal(active.name, 'Hindi Focus');
    assert.equal(active.settings.locale, 'hi');
    assert.equal(active.settings.accessibility.reducedMotion, true);
    assert.equal(tLocale(active.settings.locale, 'terminal'), 'टर्मिनल');
    assert.equal(tLocale('en', 'runTasks'), 'Run Task');
    assert.equal(tLocale('ja', 'settings'), '設定');

    const bundleJson = exportProfileBundle(active);
    const imported = importProfileBundle(bundleJson);
    assert.equal(imported.name, 'Hindi Focus');
    assert.equal(imported.settings.keybindings['workbench:toggleTerminal'], 'Ctrl+J');

    // Built-in profile cannot be deleted, custom profile can
    const customId = active.id;
    const afterAttemptDefaultDelete = deleteCustomProfile(reloaded, 'default');
    assert.ok(afterAttemptDefaultDelete.profiles.some((p) => p.id === 'default'));
    const afterCustomDelete = deleteCustomProfile(reloaded, customId);
    assert.equal(afterCustomDelete.profiles.some((p) => p.id === customId), false);
});

test('Terminal Shell Integration parses split OSC 633 / OSC 133 / OSC 7 sequences and passive prompts cleanly', () => {
    const tracker = createShellIntegrationTracker('D:\\Projects\\Demo');

    // Chunk 1 ends mid-escape sequence; Chunk 2 finishes it cleanly
    tracker.feed('\x1b]633;P;Cwd=D:\\Projects\\');
    tracker.feed('Shilpi\x07\x1b]633;A\x07\x1b]633;E;npm test\x07\x1b]633;C\x07running tests...');
    let st = tracker.getState();
    assert.equal(st.integrated, true);
    assert.equal(st.currentCwd, 'D:\\Projects\\Shilpi');
    assert.equal(st.phase, 'executing');
    assert.equal(st.runningCommand, 'npm test');

    st = tracker.feed('all good\x1b]633;D;0\x07\x1b]633;A\x07', Date.now() + 25);
    assert.equal(st.phase, 'prompt');
    assert.equal(st.lastExitCode, 0);
    assert.equal(st.lastCommand, 'npm test');
    assert.equal(st.history.length, 1);

    // Non-zero exit via OSC 133 + OSC 7 CWD update
    st = tracker.feed('\x1b]133;C\x07\x1b]7;file://localhost/D:/Work/Repo\x07\x1b]133;D;2\x07');
    assert.equal(st.lastExitCode, 2);
    assert.equal(st.currentCwd, 'D:/Work/Repo');

    assert.equal(extractPassivePromptCwd('(base) PS D:\\All Projects\\App> '), 'D:\\All Projects\\App');
    assert.equal(extractPassivePromptCwd('dev@box:~/src/app$ '), '~/src/app');
    assert.equal(parseTerminalOscSequences('\x1b]633;D;127\x07').events[0].exitCode, 127);
    assert.match(getShellIntegrationSetupSnippet('powershell'), /633;P;Cwd=/);
    assert.match(getShellIntegrationSetupSnippet('bash'), /PROMPT_COMMAND/);
});

test('MigrationImporter discovers keybindings & extensions from VS Code and Antigravity and Phase O runner is registered', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-phaseO-mig-'));
    try {
        const storageDir = path.join(root, 'shilpi');
        const homeDir = path.join(root, 'home');
        const vscodeUserDir = path.join(root, 'vscode-user');
        const antigravityUserDir = path.join(root, 'agy-user');
        const vscodeExtensionsDir = path.join(root, 'vscode-exts');
        const antigravityExtensionsDir = path.join(root, 'agy-exts');

        fs.mkdirSync(vscodeUserDir, { recursive: true });
        fs.mkdirSync(antigravityUserDir, { recursive: true });
        fs.mkdirSync(path.join(vscodeExtensionsDir, 'esbenp.prettier-vscode-10.1.0'), { recursive: true });
        fs.mkdirSync(path.join(antigravityExtensionsDir, 'ms-python.python-2025.1.0'), { recursive: true });

        fs.writeFileSync(
            path.join(vscodeExtensionsDir, 'esbenp.prettier-vscode-10.1.0', 'package.json'),
            JSON.stringify({ publisher: 'esbenp', name: 'prettier-vscode', version: '10.1.0' }),
            'utf-8'
        );
        fs.writeFileSync(
            path.join(antigravityExtensionsDir, 'ms-python.python-2025.1.0', 'package.json'),
            JSON.stringify({ publisher: 'ms-python', name: 'python', version: '2025.1.0' }),
            'utf-8'
        );

        fs.writeFileSync(
            path.join(vscodeUserDir, 'keybindings.json'),
            `// VS Code keybindings JSONC\n[{ "key": "ctrl+e", "command": "workbench.action.quickOpen" }]`,
            'utf-8'
        );
        fs.writeFileSync(
            path.join(antigravityUserDir, 'keybindings.json'),
            JSON.stringify([{ key: 'ctrl+shift+k', command: 'inlineChat.start' }]),
            'utf-8'
        );

        const importer = new MigrationImporter({
            contextEngine: new ContextEngine(path.join(storageDir, 'ctx')),
            mcpManager: new McpManager(path.join(storageDir, 'ctx')),
            hooksManager: new HooksManager(path.join(storageDir, 'hooks')),
            homeDir,
            vscodeUserDir,
            antigravityUserDir,
            vscodeExtensionsDir,
            antigravityExtensionsDir,
        });

        const scan = importer.scan(null);
        const kbItems = scan.items.filter((i) => i.kind === 'keybindings');
        const extItems = scan.items.filter((i) => i.kind === 'extensions');
        assert.equal(kbItems.length, 2);
        assert.equal(extItems.length, 2);

        const applied = importer.applyMigration({
            workspaceRoot: null,
            itemIds: [...kbItems.map((i) => i.id), ...extItems.map((i) => i.id)],
        });
        assert.equal(applied.errors.length, 0);
        assert.equal(applied.editorPreferences.keybindings?.length, 2);
        assert.deepEqual(
            applied.editorPreferences.installedExtensions?.slice().sort(),
            ['esbenp.prettier-vscode', 'ms-python.python']
        );

        const scriptsDir = path.resolve(process.cwd(), 'scripts');
        assert.ok(fs.existsSync(path.join(scriptsDir, 'run-phaseO-tests.mjs')));
        const runnerSrc = fs.readFileSync(path.join(scriptsDir, 'run-all-tests.mjs'), 'utf-8');
        assert.match(runnerSrc, /'N',\s*'O'/);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('OpenCode Shilpi 2 guards filter compaction summaries, stop reasoning loops, isolate sessions, and seed Shilpi tasks', () => {
    assert.equal(
        isOpencodeCompactionText(
            'We need to produce a summary based on conversation. Conversation only says that previous request exceeded provider size limit due to large media attachments.'
        ),
        true
    );
    assert.equal(isOpencodeCompactionText('Fixed missing closing brace in calculator.js.'), false);

    // Repeating monologue >=3 times triggers loop guard cleanly
    const repeated = 'Checking why calculator.js syntax fails around line 24 in getHandler. '.repeat(4);
    assert.equal(detectReasoningLoop(repeated, false).looped, true);
    assert.equal(detectReasoningLoop('Inspecting calculator.js around line 7.', true).looped, false);

    // Session keys isolate provider/model and chat session ID
    const kGemini = resolveShilpi2SessionKey('D:\\Proj', { providerID: 'google', modelID: 'gemini-3.8-flash' }, 'c1');
    const kGroq = resolveShilpi2SessionKey('D:\\Proj', { providerID: 'groq', modelID: 'openai/gpt-oss-120b' }, 'c1');
    assert.notEqual(kGemini, kGroq);

    // Seeded task steps progress identically to Shilpi UI
    const initial = buildShilpi2DefaultTasks('solve the error', 'calculator.js');
    assert.equal(initial.length, 3);
    assert.match(initial[0].title, /calculator\.js/i);
    assert.equal(initial[0].status, 'in_progress');

    const editing = advanceShilpi2Tasks(initial, 'editing');
    assert.equal(editing[0].status, 'completed');
    assert.equal(editing[1].status, 'in_progress');

    const done = advanceShilpi2Tasks(editing, 'completed');
    assert.ok(done.every((s) => s.status === 'completed'));
});

{
    const { test: unitTest } = require('node:test') as typeof import('node:test');

    unitTest('turnProgressHelpers models Working -> Thinking -> archived phaseSegments lifecycle', async () => {
        const {
            applyTaskUpdateTransition,
            deriveInitialPhaseLabel,
            summarizeToolGroup,
        } = await import('../src/renderer/src/components/CodeEditor/turnProgressHelpers');

        assert.equal(
            deriveInitialPhaseLabel({ isWorking: true, workPhase: 'working', currentActivity: 'Working' }),
            'Working'
        );
        assert.equal(
            deriveInitialPhaseLabel({ isWorking: true, workPhase: 'thinking', currentActivity: 'Thinking' }),
            'Thinking'
        );
        assert.equal(
            deriveInitialPhaseLabel({ isWorking: true, thoughtText: 'Checking syntax error', currentActivity: 'Working' }),
            'Thinking'
        );
        assert.equal(
            deriveInitialPhaseLabel({ isWorking: false, workPhase: 'done' }),
            'Done'
        );

        const initialTurn: any = {
            id: 'turn-1',
            role: 'turn',
            userText: 'solve the error',
            isWorking: true,
            workPhase: 'thinking',
            currentActivity: 'Thinking',
            phaseSegments: [],
            archivedToolCount: 0,
            tools: [
                {
                    id: 't1',
                    tool: 'read_file',
                    label: 'Reading',
                    target: 'calculator.js',
                    status: 'done',
                    startedAt: 1000,
                },
            ],
            steps: [
                { id: 1, title: 'Inspect calculator.js & error diagnostics', status: 'in_progress' },
                { id: 2, title: 'Fix issues in calculator.js', status: 'pending' },
                { id: 3, title: 'Verify changes & summarize results', status: 'pending' },
            ],
        };

        const afterInspect = applyTaskUpdateTransition(
            initialTurn,
            [
                { id: 1, title: 'Inspect calculator.js & error diagnostics', status: 'completed' },
                { id: 2, title: 'Fix issues in calculator.js', status: 'in_progress' },
                { id: 3, title: 'Verify changes & summarize results', status: 'pending' },
            ],
            'Found unclosed template string on line 8; applying fix.'
        );

        assert.equal(afterInspect.workPhase, 'executing');
        assert.equal(afterInspect.progressNote, 'Found unclosed template string on line 8; applying fix.');
        assert.equal(afterInspect.archivedToolCount, 1);
        assert.equal(afterInspect.phaseSegments?.length, 1);
        assert.equal(afterInspect.phaseSegments?.[0].summary, 'Explored files');
        assert.equal(afterInspect.phaseSegments?.[0].completed, true);

        const withEditTool: any = {
            ...afterInspect,
            tools: [
                ...(afterInspect.tools || []),
                {
                    id: 't2',
                    tool: 'write_file',
                    label: 'Updating',
                    target: 'calculator.js',
                    status: 'done',
                    startedAt: 2000,
                },
            ],
        };

        const afterEdit = applyTaskUpdateTransition(
            withEditTool,
            [
                { id: 1, title: 'Inspect calculator.js & error diagnostics', status: 'completed' },
                { id: 2, title: 'Fix issues in calculator.js', status: 'completed' },
                { id: 3, title: 'Verify changes & summarize results', status: 'in_progress' },
            ],
            'Applied fix to calculator.js; verifying syntax.'
        );

        assert.equal(afterEdit.archivedToolCount, 2);
        assert.equal(afterEdit.phaseSegments?.length, 2);
        assert.equal(afterEdit.phaseSegments?.[1].summary, 'Updated code');
        assert.equal(summarizeToolGroup([{ id: 't3', tool: 'write_file', label: 'Creating', target: 'new.js', status: 'done' }]), 'Created files');
    });

    unitTest('buildShilpi2GroundedSummary preserves root-cause explanation and adds per-file & total line stats', async () => {
        const { buildShilpi2GroundedSummary, isOpencodeCompactionText } = await import('../src/main/ipc/opencodeHelpers');

        const summary = buildShilpi2GroundedSummary(
            'The server handler failed because `htmlContent` had an unescaped backtick. Escaped the template literal cleanly.',
            [
                { name: 'calculator.js', is_new: false, added: 12, removed: 4 },
                { name: 'calculator.test.js', is_new: true, added: 18, removed: 0 },
            ],
            true
        );

        assert.match(summary, /unescaped backtick/i);
        assert.match(summary, /\*\*What changed & how:\*\*/);
        assert.match(summary, /Updated `calculator\.js` \(`\+12 -4`\)/);
        assert.match(summary, /Created `calculator\.test\.js` \(`\+18 -0`\)/);
        assert.match(summary, /\*\*Total changes:\*\* `\+30 -4` lines across 2 files\./);

        assert.equal(isOpencodeCompactionText('We need to produce a summary based on conversation'), true);
        assert.equal(isOpencodeCompactionText('Fixed unclosed brace in getHandler on line 7.'), false);
    });

    unitTest('tight-TPM Groq guards compact diagnostics, trim OpenCode config, and classify overflow/rate errors', async () => {
        const {
            compactDiagnosticsForPrompt,
            getTightTpmOpencodeOverrides,
            isOpencodeOverflowOrRateError,
            isTightTpmProvider,
        } = await import('../src/main/ipc/opencodeHelpers');

        assert.equal(isTightTpmProvider('groq'), true);
        assert.equal(isTightTpmProvider('Groq'), true);
        assert.equal(isTightTpmProvider('google'), false);

        assert.equal(
            isOpencodeOverflowOrRateError(
                'Request too large for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Requested 9208'
            ),
            true
        );
        assert.equal(isOpencodeOverflowOrRateError('SyntaxError on line 7'), false);

        const compacted = compactDiagnosticsForPrompt(
            [
                "[INFO] calculator.js:1 - File is a CommonJS module; it may be converted to an ES module.",
                "[INFO] calculator.js:1 - 'http' is declared but its value is never read.",
                "[ERROR] calculator.js:24 - ',' expected.",
                "[WARN] calculator.js:18 - Unreachable code.",
            ].join('\n')
        );
        const outLines = compacted.split('\n');
        assert.equal(outLines[0].startsWith('[ERROR]'), true);
        assert.equal(outLines[1].startsWith('[WARN]'), true);
        assert.equal(compacted.includes('CommonJS module'), false);

        const overrides = getTightTpmOpencodeOverrides();
        assert.equal(overrides.lsp, false);
        assert.equal(overrides.tools.read, true);
        assert.equal(overrides.tools.edit, true);
        assert.equal(overrides.tools.todowrite, true);
        assert.equal(overrides.tools.todoread, true);
        assert.equal(overrides.tools.webfetch, false);
        assert.equal(overrides.agent.title.disable, true);
        assert.equal(overrides.agent.compaction.disable, true);
    });

    unitTest('run-intent tasks, OpenCode todowrite mapping, and bash terminal event extraction work cleanly', async () => {
        const fs = await import('node:fs');
        const os = await import('node:os');
        const path = await import('node:path');
        const {
            buildShilpi2DefaultTasks,
            extractTerminalEventFromToolPart,
            isRunProjectInstruction,
            mapOpencodeTodosToTasks,
            resolveProjectLaunchCommand,
        } = await import('../src/main/ipc/opencodeHelpers');

        assert.equal(isRunProjectInstruction('run the calculator project'), true);
        assert.equal(isRunProjectInstruction('how to run calculator.js?'), false);

        const runTasks = buildShilpi2DefaultTasks('run the calculator project', 'calculator.js');
        assert.equal(runTasks.length, 3);
        assert.match(runTasks[1].title, /Run calculator\.js in terminal/i);
        assert.equal(/Implement changes/i.test(runTasks[1].title), false);

        const todos = mapOpencodeTodosToTasks([
            { id: '1', content: 'Inspect calculator server setup', status: 'completed', priority: 'high' },
            { content: 'Launch server on port 3000', status: 'in_progress' },
            { title: 'Verify HTTP 200 response', status: 'cancelled' },
        ]);
        assert.equal(todos.length, 3);
        assert.equal(todos[0].status, 'completed');
        assert.equal(todos[1].title, 'Launch server on port 3000');
        assert.equal(todos[1].status, 'in_progress');
        assert.equal(todos[2].status, 'failed');

        const bashEv = extractTerminalEventFromToolPart(
            'bash',
            'completed',
            { command: 'node --check calculator.js' },
            { output: 'SYNTAX_OK', metadata: { exit: 0 } },
            'D:\\All Projects\\Test_project_2'
        );
        assert.deepEqual(bashEv, {
            command: 'node --check calculator.js',
            cwd: 'D:\\All Projects\\Test_project_2',
            output: 'SYNTAX_OK',
            exit_code: 0,
        });
        assert.equal(
            extractTerminalEventFromToolPart('read', 'completed', { filePath: 'calculator.js' }, { output: 'ok' }, '.'),
            null
        );

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-launch-'));
        try {
            const srvFile = path.join(tmpDir, 'calculator.js');
            fs.writeFileSync(srvFile, 'const http = require("http"); http.createServer().listen(3000);', 'utf8');
            assert.equal(
                resolveProjectLaunchCommand({
                    instruction: 'run the calculator project',
                    directory: tmpDir,
                    activeFile: srvFile,
                    hasUnacceptedEdits: false,
                }),
                'node calculator.js'
            );
            assert.equal(
                resolveProjectLaunchCommand({
                    instruction: 'run the calculator project',
                    directory: tmpDir,
                    activeFile: srvFile,
                    hasUnacceptedEdits: true,
                }),
                null
            );

            const cliFile = path.join(tmpDir, 'script.js');
            fs.writeFileSync(cliFile, 'console.log(2 + 2);', 'utf8');
            assert.equal(
                resolveProjectLaunchCommand({
                    instruction: 'run script.js',
                    directory: tmpDir,
                    activeFile: cliFile,
                    ranCommands: [{ command: 'node script.js', output: '4', exitCode: 0 }],
                    hasUnacceptedEdits: false,
                }),
                null
            );
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    unitTest('isCasualChatPrompt prevents LSP diagnostics from hijacking greetings into fix tasks', async () => {
        const { buildShilpi2DefaultTasks } = await import('../src/main/ipc/opencodeHelpers');
        const { getAgentPanelHeaderLayout, isCasualChatPrompt } = await import(
            '../src/renderer/src/components/CodeEditor/turnProgressHelpers'
        );

        assert.equal(isCasualChatPrompt('hii'), true);
        assert.equal(isCasualChatPrompt('Hello!'), true);
        assert.equal(isCasualChatPrompt('solve the error'), false);
        assert.equal(isCasualChatPrompt('fix calculator.js'), false);

        const greetingWithDiag = buildShilpi2DefaultTasks(
            'hii\n\n[Active Editor / LSP Problems]\n[ERROR] calculator.js:24 - syntax error',
            'calculator.js'
        );
        assert.equal(greetingWithDiag[0].title, 'Inspect calculator.js & workspace context');
        assert.equal(greetingWithDiag[1].title, 'Implement changes in calculator.js');

        // Header layout breakpoints prevent button/text overlaps across narrow & medium widths
        assert.deepEqual(getAgentPanelHeaderLayout(520), {
            compactHeaderLabels: false,
            compactSessionTitle: false,
            ultraNarrow: false,
            compactStatusLabel: false,
        });
        assert.deepEqual(getAgentPanelHeaderLayout(395), {
            compactHeaderLabels: true,
            compactSessionTitle: false,
            ultraNarrow: false,
            compactStatusLabel: false,
        });
        assert.deepEqual(getAgentPanelHeaderLayout(340), {
            compactHeaderLabels: true,
            compactSessionTitle: true,
            ultraNarrow: false,
            compactStatusLabel: false,
        });
        assert.deepEqual(getAgentPanelHeaderLayout(250), {
            compactHeaderLabels: true,
            compactSessionTitle: true,
            ultraNarrow: true,
            compactStatusLabel: true,
        });
    });

    unitTest('classifyTerminalTabForCommand routes setup, tests, servers, explicit tags, and concurrent calls', async () => {
        const { classifyTerminalTabForCommand } = await import('../src/main/ipc/opencodeHelpers');

        assert.deepEqual(classifyTerminalTabForCommand('npm install typescript'), {
            tab_name: 'setup',
            create_new_tab: true,
        });
        assert.deepEqual(classifyTerminalTabForCommand('npm test'), {
            tab_name: 'tests',
            create_new_tab: true,
        });
        assert.deepEqual(classifyTerminalTabForCommand('# tab: db\ndocker compose up'), {
            tab_name: 'db',
            create_new_tab: true,
        });
        assert.deepEqual(
            classifyTerminalTabForCommand('node server.js', { executeInPty: true }),
            { tab_name: 'server', create_new_tab: true }
        );
        assert.deepEqual(
            classifyTerminalTabForCommand('echo hello', { isConcurrent: true, concurrentIndex: 2 }),
            { tab_name: 'agent-2', create_new_tab: true }
        );
        assert.deepEqual(classifyTerminalTabForCommand('node --check index.js'), {});
    });

    unitTest('shouldIgnoreWatchFilename filters git and nested node_modules churn while allowing workspace updates', async () => {
        const { shouldIgnoreWatchFilename } = await import('../src/main/ipc/workspace.ipc');

        assert.equal(shouldIgnoreWatchFilename('package.json'), false);
        assert.equal(shouldIgnoreWatchFilename('src\\Employee.ts'), false);
        assert.equal(shouldIgnoreWatchFilename('node_modules'), false);
        assert.equal(shouldIgnoreWatchFilename('node_modules\\typescript\\package.json'), true);
        assert.equal(shouldIgnoreWatchFilename('.git\\index.lock'), true);
        assert.equal(shouldIgnoreWatchFilename('tmp\\scratch.tmp'), true);
    });

    unitTest('composer Up/Down prompt history navigates recent messages and restores draft safely', async () => {
        const {
            buildComposerPromptHistory,
            loadComposerPromptHistory,
            recordComposerPromptHistory,
            stepPromptHistory,
        } = await import('../src/renderer/src/components/CodeEditor/mentionSlashTypes');

        const store = createMemoryStorage();
        recordComposerPromptHistory('older question', store);
        recordComposerPromptHistory('first question', store);
        assert.deepEqual(loadComposerPromptHistory(store), ['first question', 'older question']);

        const history = buildComposerPromptHistory(
            [
                { role: 'user', content: 'first question' },
                { role: 'turn', content: '' },
                { role: 'user', content: 'second question' },
                { role: 'user', content: 'second question' },
            ],
            loadComposerPromptHistory(store)
        );
        assert.deepEqual(history, ['second question', 'first question', 'older question']);

        let state = { historyIndex: -1, draftBeforeHistory: '' };
        // Up from unsent draft saves draft and recalls newest
        let res = stepPromptHistory({
            direction: 'up',
            currentValue: 'wip draft',
            selectionStart: 9,
            selectionEnd: 9,
            history,
            state,
        });
        assert.equal(res.handled, true);
        assert.equal(res.nextValue, 'second question');
        state = res.nextState;

        // Up again goes to older prompt
        res = stepPromptHistory({
            direction: 'up',
            currentValue: res.nextValue,
            selectionStart: res.nextValue.length,
            selectionEnd: res.nextValue.length,
            history,
            state,
            browsingUnedited: true,
        });
        assert.equal(res.handled, true);
        assert.equal(res.nextValue, 'first question');
        state = res.nextState;

        // Down returns to newer prompt, then restores draft
        res = stepPromptHistory({
            direction: 'down',
            currentValue: res.nextValue,
            selectionStart: res.nextValue.length,
            selectionEnd: res.nextValue.length,
            history,
            state,
            browsingUnedited: true,
        });
        assert.equal(res.handled, true);
        assert.equal(res.nextValue, 'second question');
        state = res.nextState;

        res = stepPromptHistory({
            direction: 'down',
            currentValue: res.nextValue,
            selectionStart: res.nextValue.length,
            selectionEnd: res.nextValue.length,
            history,
            state,
            browsingUnedited: true,
        });
        assert.equal(res.handled, true);
        assert.equal(res.nextValue, 'wip draft');
        assert.equal(res.nextState.historyIndex, -1);

        // Multiline draft with cursor on line 2 does not hijack Up arrow
        const multiRes = stepPromptHistory({
            direction: 'up',
            currentValue: 'line one\nline two',
            selectionStart: 17,
            selectionEnd: 17,
            history,
            state: { historyIndex: -1, draftBeforeHistory: '' },
        });
        assert.equal(multiRes.handled, false);
    });

    unitTest('tight-TPM overflow retryability classifier and carryover digest handle Groq limits safely', async () => {
        const {
            buildCompactCarryoverPrompt,
            classifyOverflowRetryability,
            estimateApproxTokens,
            isContinuationInstruction,
        } = await import('../src/main/ipc/opencodeHelpers');

        assert.equal(isContinuationInstruction('continue'), true);
        assert.equal(isContinuationInstruction('fix bug in Employee.ts'), false);
        assert.ok(estimateApproxTokens('hello world') >= 3);

        // Retryable TPM/size overflow on Groq -> retry immediately
        assert.deepEqual(
            classifyOverflowRetryability(
                'Request too large for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Requested 8211, please reduce your message size'
            ),
            { retryable: true, waitMs: 0 }
        );

        // Retryable short cooldown -> retry with bounded waitMs
        assert.deepEqual(
            classifyOverflowRetryability('Rate limit reached on tokens per minute (TPM). Please try again in 2.4s.'),
            { retryable: true, waitMs: 2400 }
        );

        // Hard daily quota / limit: 0 -> NOT retryable
        assert.deepEqual(
            classifyOverflowRetryability(
                'Quota exceeded for metric: requests per day, limit: 0, model: gemini-3.1-pro. Please retry in 16h18m.'
            ),
            { retryable: false, waitMs: 0 }
        );

        const carryover = buildCompactCarryoverPrompt({
            instruction: 'continue',
            previousSummary: 'Created Employee model and EmployeeManager skeleton.',
            touchedFiles: ['src/Employee.ts', 'src/EmployeeManager.ts'],
            ranCommands: [{ command: 'npm run build', exitCode: 1, output: 'TS2304 Cannot find Employee' }],
            tasks: [
                { title: 'Create Employee.ts', status: 'completed' },
                { title: 'Fix build errors', status: 'in_progress' },
            ],
            maxChars: 900,
        });
        assert.ok(carryover.includes('src/Employee.ts'));
        assert.ok(carryover.includes('[done] Create Employee.ts'));
        assert.ok(carryover.includes('TS2304'));
        assert.ok(carryover.length <= 900);
    });

    unitTest('workspaceTreeHelpers merges pending nested files, resolves deepest root, and halts turn steps', async () => {
        const {
            buildVirtualFileTree,
            haltTurnProgress,
            mergePendingFilesIntoTree,
            resolveRootForFile,
        } = await import('../src/renderer/src/components/CodeEditor/workspaceTreeHelpers');

        const best = resolveRootForFile(
            'D:\\Work\\Mono\\packages\\app\\index.ts',
            ['D:\\Work\\Mono', 'D:\\Work\\Mono\\packages\\app'],
            'D:\\Work\\Mono'
        );
        assert.equal(best, 'D:\\Work\\Mono\\packages\\app');

        const baseTree = [{ name: 'README.md', path: 'D:\\Proj\\README.md', type: 'file' as const }];
        const merged = mergePendingFilesIntoTree(
            baseTree,
            ['D:\\Proj\\src\\Employee.ts'],
            'D:\\Proj'
        );
        const srcFolder = merged.find((n) => n.name === 'src' && n.type === 'folder');
        assert.ok(srcFolder && srcFolder.expanded);
        assert.ok(srcFolder.children?.some((c) => c.name === 'Employee.ts'));

        const vtree = buildVirtualFileTree([{ name: 'a.ts', path: 'unsaved/src/a.ts' }]);
        assert.equal(vtree[0]?.name, 'src');
        assert.equal(vtree[0]?.children?.[0]?.name, 'a.ts');

        const halted = haltTurnProgress(
            {
                id: 't1',
                role: 'turn',
                timestamp: Date.now(),
                startedAt: Date.now() - 50,
                isWorking: true,
                steps: [
                    { id: 's1', title: 'Read', status: 'completed' },
                    { id: 's2', title: 'Edit', status: 'in_progress' },
                ],
                tools: [{ id: 'tl1', tool: 'bash', label: 'Run', target: 'npm test', status: 'running' }],
            },
            { outcome: 'failed' }
        );
        assert.equal(halted.isWorking, false);
        assert.equal(halted.workPhase, 'error');
        assert.equal(halted.steps?.[1]?.status, 'failed');
        assert.equal(halted.tools?.[0]?.status, 'error');
    });

    unitTest('tabManager split-group lifecycle and deterministic document formatter work cleanly', async () => {
        const {
            formatTextDeterministic,
            resolveSplitAfterClose,
        } = await import('../src/renderer/src/components/CodeEditor/tabManager');

        assert.equal(
            resolveSplitAfterClose(['a.ts', 'b.ts'], 'b.ts', 'a.ts'),
            'b.ts'
        );
        assert.equal(
            resolveSplitAfterClose(['a.ts', 'c.ts'], 'b.ts', 'a.ts'),
            'c.ts'
        );
        assert.equal(
            resolveSplitAfterClose(['a.ts'], 'b.ts', 'a.ts'),
            null
        );
        assert.equal(
            resolveSplitAfterClose([], 'b.ts', null),
            null
        );

        assert.equal(
            formatTextDeterministic('{"a":1,"b":[2,3]}', 'json', 2),
            '{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}\n'
        );
        assert.equal(
            formatTextDeterministic('const x = 1;   \r\nconst y = 2;\t \r\n\r\n', 'typescript', 2),
            'const x = 1;\r\nconst y = 2;\r\n'
        );
    });

    unitTest('Phase 1 DesktopPromptBuilder and ContextEngine.splitRulesAndContext keep cached prefixes deterministic', async () => {
        const { splitRulesAndContext } = await import('../src/main/context/ContextEngine');
        const {
            AppendOnlyHistory,
            DesktopPromptBuilder,
            FrozenSessionSpec,
            PROVIDER_CACHE_SPECS,
            VERIFIED_ON,
            detectVolatileInPrefix,
            hasSecretMaterial,
            redactSecrets,
            serializeToolsDeterministically,
            sortObjectKeysDeep,
        } = await import('../src/main/services/promptBuilder');

        assert.equal(VERIFIED_ON, '2026-12-03');
        assert.ok(PROVIDER_CACHE_SPECS.anthropic && PROVIDER_CACHE_SPECS.gemini && PROVIDER_CACHE_SPECS.groq);

        const split1 = splitRulesAndContext({
            rules: [
                {
                    id: 'r-always',
                    name: 'Strict TypeScript',
                    scope: 'workspace',
                    mode: 'always',
                    globs: [],
                    filePath: '/w/.shilpi/rules/ts.md',
                    content: 'Always run tsc --noEmit.',
                    rawContent: '',
                    enabled: true,
                },
                {
                    id: 'r-glob',
                    name: 'Test Files',
                    scope: 'workspace',
                    mode: 'glob',
                    globs: ['**/*.test.ts'],
                    filePath: '/w/.shilpi/rules/test.md',
                    content: 'Use node:assert/strict.',
                    rawContent: '',
                    enabled: true,
                },
            ],
            skills: [],
            knowledge: {
                autoLearnEnabled: true,
                entries: [
                    {
                        id: 'k1',
                        topic: 'Port',
                        category: 'env',
                        content: 'Dev port is 3000.',
                        source: 'agent',
                        enabled: true,
                        createdAt: 1,
                        updatedAt: 1,
                    },
                ],
            },
            activeFilePath: 'src/index.ts',
            workspaceRoot: '/w',
        });

        const split2 = splitRulesAndContext({
            rules: [
                {
                    id: 'r-always',
                    name: 'Strict TypeScript',
                    scope: 'workspace',
                    mode: 'always',
                    globs: [],
                    filePath: '/w/.shilpi/rules/ts.md',
                    content: 'Always run tsc --noEmit.',
                    rawContent: '',
                    enabled: true,
                },
                {
                    id: 'r-glob',
                    name: 'Test Files',
                    scope: 'workspace',
                    mode: 'glob',
                    globs: ['**/*.test.ts'],
                    filePath: '/w/.shilpi/rules/test.md',
                    content: 'Use node:assert/strict.',
                    rawContent: '',
                    enabled: true,
                },
            ],
            skills: [],
            knowledge: {
                autoLearnEnabled: true,
                entries: [
                    {
                        id: 'k1',
                        topic: 'Port',
                        category: 'env',
                        content: 'Dev port is 4000.',
                        source: 'agent',
                        enabled: true,
                        createdAt: 1,
                        updatedAt: 2,
                    },
                ],
            },
            activeFilePath: 'tests/app.test.ts',
            workspaceRoot: '/w',
        });

        // Stable block stays byte-identical even when active tab switches or knowledge updates
        assert.equal(split1.stableBlock, split2.stableBlock);
        assert.ok(split1.stableBlock.includes('Always run tsc --noEmit.'));
        assert.ok(!split1.stableBlock.includes('Dev port'));
        assert.ok(split2.volatileBlock.includes('Use node:assert/strict.'));
        assert.ok(split2.volatileBlock.includes('Dev port is 4000.'));

        // Tool serialization ignores array permutation, key order, and ephemeral metadata IDs
        const toolsA = serializeToolsDeterministically([
            { name: 'z_tool', description: 'Z tool', call_id: 'call_1', parameters: { type: 'object', properties: { id: { type: 'string' }, b: { type: 'number' } } } },
            { name: 'a_tool', description: 'A tool', uuid: 'u-1', parameters: { type: 'object', properties: {} } },
        ]);
        const toolsB = serializeToolsDeterministically([
            { parameters: { properties: {}, type: 'object' }, name: 'a_tool', description: 'A   tool', timestamp: 123 },
            { description: 'Z tool', name: 'z_tool', id: 'ephem-9', parameters: { properties: { b: { type: 'number' }, id: { type: 'string' } }, type: 'object' } },
        ]);
        assert.equal(toolsA, toolsB);
        assert.ok(toolsA.includes('"id"'), 'Schema property named id inside parameters.properties must be preserved');

        const sortedObj = sortObjectKeysDeep({ b: 1, a: { d: 4, c: 3 } });
        assert.deepEqual(Object.keys(sortedObj), ['a', 'b']);
        assert.deepEqual(Object.keys(sortedObj.a), ['c', 'd']);

        const hist = new AppendOnlyHistory([{ role: 'user', content: 'Turn 1' }]);
        const bundle1 = DesktopPromptBuilder.build({
            baseSystem: 'Static Shilpi system',
            stableContext: split1.stableBlock,
            history: hist.snapshot(),
            userInstruction: 'Fix error',
            volatileContext: { activeFile: 'src/index.ts', diagnostics: 'TS2304' },
        });
        assert.equal(detectVolatileInPrefix(bundle1.systemPrompt).length, 0);
        assert.ok(bundle1.userText.startsWith('Fix error'));
        assert.ok(bundle1.userText.includes('<turn_context>'));

        // Rule 6 secret rejection in cached prefix + redaction in volatile turn
        const fakeSecret = 'sk-proj-' + 'Z'.repeat(24);
        assert.equal(hasSecretMaterial(fakeSecret), true);
        assert.throws(() => DesktopPromptBuilder.build({ baseSystem: fakeSecret, userInstruction: 'hi' }));
        assert.ok(redactSecrets(`k=${fakeSecret}`).includes('[REDACTED_SECRET]'));

        const frozen = new FrozenSessionSpec({
            providerId: 'anthropic',
            model: 'claude-sonnet-4-5',
            systemPrompt: bundle1.systemPrompt,
            toolsJson: toolsA,
            thinkingEnabled: true,
        });
        assert.deepEqual(
            frozen.checkTransition({ model: 'claude-opus-4-1', thinkingEnabled: false }).sort(),
            ['model', 'thinking_enabled']
        );
    });

    unitTest('Phase 2 DesktopCacheStrategy enforces breakpoints, mixed-TTL order, break-even math, and kill switches', async () => {
        const {
            calculateTtlBreakEven,
            getDesktopCacheStrategy,
            loadDesktopPromptCachingPolicy,
            resolveOpencodeProviderCacheOptions,
            sanitizeDesktopAnthropicBreakpoints,
        } = await import('../src/main/services/promptBuilder');

        // Break-even math matches verified multipliers (1h beats 5m at W >= 2 windows/hr)
        const be = calculateTtlBreakEven('anthropic', 'claude-sonnet-4-5');
        assert.equal(be.write5mMultiplier, 1.25);
        assert.equal(be.write1hMultiplier, 2.0);
        assert.ok(be.readsToBreakEven5mVsUncached < 1);
        assert.ok(be.idleWindows1hBeats5m > 1 && be.idleWindows1hBeats5m < 2);

        // OpenCode setCacheKey enabled by default, disabled via kill switch or provider disable list
        const policyDefault = loadDesktopPromptCachingPolicy({}, {});
        const antPlan = resolveOpencodeProviderCacheOptions('anthropic', 'claude-sonnet-4-5', policyDefault);
        assert.equal(antPlan.applied, true);
        assert.equal(antPlan.opencodeProviderOptionsPatch.setCacheKey, true);
        assert.deepEqual(antPlan.topLevelCacheControl, { type: 'ephemeral' });

        const policyDisabled = loadDesktopPromptCachingPolicy(
            { disabledProviders: ['openai'] },
            { SHILPI_PROMPT_CACHING_DISABLED_PROVIDERS: '' }
        );
        const oaiKilled = resolveOpencodeProviderCacheOptions('openai', 'gpt-4.1', policyDisabled);
        assert.equal(oaiKilled.applied, false);
        assert.equal(oaiKilled.opencodeProviderOptionsPatch.setCacheKey, false);

        const globalOff = loadDesktopPromptCachingPolicy({}, { SHILPI_PROMPT_CACHING_ENABLED: 'false' });
        assert.equal(getDesktopCacheStrategy('anthropic', 'claude-sonnet-4-5', globalOff).strategyName, 'disabled');

        // Below-min-cache-tokens floor detection
        const smallHaiku = getDesktopCacheStrategy('anthropic', 'claude-haiku-4-5', policyDefault).plan({
            providerId: 'anthropic',
            modelName: 'claude-haiku-4-5',
            prefixChars: 1200,
            policy: policyDefault,
        });
        assert.equal(smallHaiku.belowMinCacheTokens, true);

        // Anthropic 4-breakpoint, empty-block & mixed-TTL sanitizer
        const sanitized = sanitizeDesktopAnthropicBreakpoints({
            blocks: [
                { role: 'system', text: 'Static rules', cache_control: { type: 'ephemeral' } },
                { role: 'user', text: '   ', cache_control: { type: 'ephemeral' } },
                { role: 'assistant', text: 'A1', cache_control: { type: 'ephemeral', ttl: '1h' } },
                { role: 'user', text: 'U2', cache_control: { type: 'ephemeral', ttl: '1h' } },
                { role: 'assistant', text: 'A2', cache_control: { type: 'ephemeral', ttl: '1h' } },
            ],
            topLevelCacheControl: { type: 'ephemeral', ttl: '1h' },
            maxBreakpoints: 4,
        });
        assert.ok(sanitized.totalBreakpoints <= 4);
        assert.equal(sanitized.blocks[1]?.cache_control, undefined);
        assert.deepEqual(sanitized.topLevelCacheControl, { type: 'ephemeral' });
        assert.ok(sanitized.notes.includes('normalized_mixed_ttl_monotonic_order'));
    });

    unitTest('Phase 3 DesktopSessionCacheCoordinator, summarizeToolOutputBeforeHistory, and cost-guarded typing prewarm work cleanly', async () => {
        const {
            DesktopSessionCacheCoordinator,
            evaluateKeepAliveCostGuardDesktop,
            loadDesktopPromptCachingPolicy,
            summarizeToolOutputBeforeHistory,
        } = await import('../src/main/services/promptBuilder');

        // 1) Tool output summarization redacts secrets, keeps failure signals, and trims before history
        const noisyLog = [
            'Running suite with key sk-proj-secret1234567890abcdef1234567890',
            ...Array.from({ length: 160 }, (_, idx) => `[info] step ${idx} completed in 12ms`),
            'AssertionError: expected status 200 but received 500',
        ].join('\n');
        const summarized = summarizeToolOutputBeforeHistory('run_tests', noisyLog, {
            maxChars: 900,
            isError: true,
        });
        assert.ok(summarized.length <= 900);
        assert.ok(!summarized.includes('sk-proj-secret1234567890abcdef1234567890'));
        assert.ok(summarized.includes('Summarized `run_tests` output'));
        assert.ok(summarized.includes('AssertionError: expected status 200 but received 500'));

        // 2) Mid-session model lock rejects switching mid-conversation
        let nowMs = 1_000_000;
        const coord = new DesktopSessionCacheCoordinator(() => nowMs);
        coord.lockSessionModel('sess-phase3-desktop', 'anthropic', 'claude-sonnet-4-5');
        coord.lockSessionModel('sess-phase3-desktop', 'anthropic', 'claude-sonnet-4-5');
        assert.throws(
            () => coord.lockSessionModel('sess-phase3-desktop', 'openai', 'gpt-4.1'),
            /Mid-session model switch blocked/
        );

        // 3) Generation-inclusive TTL clock + typing prewarm cooldown + cost-guard bounds
        const policy = loadDesktopPromptCachingPolicy({}, {});
        coord.recordTurnStart({
            sessionKey: 'sess-phase3-desktop',
            providerId: 'anthropic',
            modelName: 'claude-sonnet-4-5',
            prefixHash: 'hash-p3',
            prefixTokens: 2500,
            policy,
        });
        const firstTyping = coord.evaluateTypingPrewarm({
            sessionKey: 'sess-phase3-desktop',
            providerId: 'anthropic',
            modelName: 'claude-sonnet-4-5',
            prefixTokens: 2500,
            policy,
        });
        assert.equal(firstTyping.allowed, true);
        assert.equal(firstTyping.reason, 'typing_prewarm_allowed');

        nowMs += 5_000;
        const secondTyping = coord.evaluateTypingPrewarm({
            sessionKey: 'sess-phase3-desktop',
            providerId: 'anthropic',
            modelName: 'claude-sonnet-4-5',
            prefixTokens: 2500,
            policy,
        });
        assert.equal(secondTyping.allowed, false);
        assert.equal(secondTyping.reason, 'typing_prewarm_cooldown_active');

        const belowMin = evaluateKeepAliveCostGuardDesktop({
            providerId: 'anthropic',
            modelName: 'claude-sonnet-4-5',
            prefixTokens: 400,
            idleSeconds: 240,
            pingsUsed: 0,
            cumulativeIdleCostUsd: 0,
            ttlSeconds: 300,
            policy,
        });
        assert.equal(belowMin.allowed, false);
        assert.match(belowMin.reason, /^below_min_cache_tokens:/);

        const overBudget = evaluateKeepAliveCostGuardDesktop({
            providerId: 'anthropic',
            modelName: 'claude-sonnet-4-5',
            prefixTokens: 2500,
            idleSeconds: 240,
            pingsUsed: 1,
            cumulativeIdleCostUsd: 0.01,
            ttlSeconds: 300,
            policy,
        });
        assert.equal(overBudget.allowed, false);
        assert.equal(overBudget.reason, 'cost_guard_budget_exceeded');

        const expiredTtl = evaluateKeepAliveCostGuardDesktop({
            providerId: 'anthropic',
            modelName: 'claude-sonnet-4-5',
            prefixTokens: 2500,
            idleSeconds: 305,
            pingsUsed: 0,
            cumulativeIdleCostUsd: 0,
            ttlSeconds: 300,
            policy,
        });
        assert.equal(expiredTtl.allowed, false);
        assert.equal(expiredTtl.reason, 'ttl_already_expired');
    });

    unitTest('Phase 4 DesktopCacheObserver, usage extractors, and tokenCostTracker compute hit rate, savings, and miss diagnosis', async () => {
        const { DesktopCacheObserver, DesktopPromptBuilder } = await import('../src/main/services/promptBuilder');
        const { computeRunTokenUsage } = await import('../src/renderer/src/lib/tokenCostTracker');

        const logs: string[] = [];
        const observer = new DesktopCacheObserver(100, (_lvl, line) => logs.push(line));
        const toolsV1 = [{ name: 'read_file', description: 'Read file', parameters: { type: 'object' } }];
        const toolsV2 = [{ name: 'read_file', description: 'Read file MODIFIED', parameters: { type: 'object' } }];
        const canary = 'SECRET_DESKTOP_PROMPT_sk-proj-' + 'Z'.repeat(24);

        const b1 = DesktopPromptBuilder.build({
            baseSystem: 'Static Shilpi system instructions.',
            stableContext: 'Always check types.',
            tools: toolsV1,
            history: [],
            userInstruction: `Fix main.ts (${canary})`,
        });
        const c1 = observer.recordCall({
            sessionId: 'desk-obs-1',
            taskId: 'desk-task-1',
            providerId: 'anthropic',
            modelName: 'claude-sonnet-4-5',
            ttl: '5m',
            latencyMs: 650,
            bundleHashes: b1.hashes,
            rawUsage: { input: 100, output: 60, cache: { read: 0, write: 2000 } },
        });
        assert.equal(c1.inputTokens, 2100);
        assert.equal(c1.cacheWriteTokens, 2000);
        assert.equal(c1.missDiagnosis.missed, false);

        const b2 = DesktopPromptBuilder.build({
            baseSystem: 'Static Shilpi system instructions.',
            stableContext: 'Always check types.',
            tools: toolsV1,
            history: [
                { role: 'user', content: b1.userText },
                { role: 'assistant', content: 'Updated main.ts' },
            ],
            userInstruction: 'Run tests.',
        });
        const c2 = observer.recordCall({
            sessionId: 'desk-obs-1',
            taskId: 'desk-task-1',
            providerId: 'anthropic',
            modelName: 'claude-sonnet-4-5',
            ttl: '5m',
            latencyMs: 320,
            bundleHashes: b2.hashes,
            rawUsage: { input: 120, output: 45, cache: { read: 2100, write: 0 } },
        });
        assert.equal(c2.missDiagnosis.missed, false);
        assert.ok(c2.cacheHitRate > 0.9);
        assert.ok(c2.cacheSavingsUsd > 0);
        assert.equal(c2.lowHitRateFlag, false);

        // Deliberately mutate tools on turn 3 -> detects tools divergence + flags low hit rate
        const b3 = DesktopPromptBuilder.build({
            baseSystem: 'Static Shilpi system instructions.',
            stableContext: 'Always check types.',
            tools: toolsV2,
            history: b2.history,
            userInstruction: 'Check build.',
        });
        const c3 = observer.recordCall({
            sessionId: 'desk-obs-1',
            taskId: 'desk-task-2',
            providerId: 'anthropic',
            modelName: 'claude-sonnet-4-5',
            ttl: '5m',
            latencyMs: 710,
            bundleHashes: b3.hashes,
            rawUsage: { input: 140, output: 30, cache: { read: 0, write: 2200 } },
        });
        assert.equal(c3.missDiagnosis.missed, true);
        assert.ok(c3.missDiagnosis.divergedSegments.includes('tools'));
        assert.equal(c3.lowHitRateFlag, true);

        const sessAgg = observer.getSessionMetrics('desk-obs-1');
        const task1Agg = observer.getTaskMetrics('desk-task-1');
        assert.equal(sessAgg.calls, 3);
        assert.equal(sessAgg.missCount, 1);
        assert.equal(task1Agg.lowHitRateFlagged, false);
        assert.ok(task1Agg.cacheSavingsUsd > 0);

        // Rule 6: raw prompt content and secret canary never appear in logs
        const mergedLogs = logs.join('\n');
        assert.ok(mergedLogs.includes('PromptCacheCall'));
        assert.ok(!mergedLogs.includes(canary));
        assert.ok(!mergedLogs.includes('Static Shilpi system instructions.'));

        // tokenCostTracker reports cache hit rate & savings backward-compatibly
        const uiSummary = computeRunTokenUsage({
            modelId: 'shilpi2:anthropic/claude-sonnet-4-5',
            rawUsage: { input: 120, output: 80, cache: { read: 2400, write: 0 } },
        });
        assert.equal(uiSummary.inputTokens, 2520);
        assert.equal(uiSummary.cacheReadTokens, 2400);
        assert.ok((uiSummary.cacheHitRate || 0) > 0.9);
        assert.ok((uiSummary.cacheSavingsUsd || 0) > 0);
    });

    unitTest('Phase 5 Desktop prefix lint, determinism, breakpoint safety, and baseline cost savings checks', async () => {
        const {
            DesktopCacheObserver,
            DesktopPromptBuilder,
            computeDesktopCostBreakdown,
            detectVolatileInPrefix,
            getDesktopCacheStrategy,
            loadDesktopPromptCachingPolicy,
            serializeToolsDeterministically,
        } = await import('../src/main/services/promptBuilder');

        // 1) Prefix lint rejects ISO dates, wall times, UUIDs, unix timestamps, and random/nonce tokens
        assert.ok(detectVolatileInPrefix('Date 2026-12-03').includes('iso_date_or_slash_date'));
        assert.ok(detectVolatileInPrefix('At 12:30 PM').includes('wall_clock_time'));
        assert.ok(detectVolatileInPrefix('id=550e8400-e29b-41d4-a716-446655440000').includes('uuid'));
        assert.ok(detectVolatileInPrefix('ts=1796226110393').includes('unix_epoch_ts'));
        assert.ok(detectVolatileInPrefix('nonce=RandToken1234').includes('volatile_random_or_nonce'));

        // 2) Byte-identical serialization across tool permutation + ephemeral keys
        const t1 = [
            { name: 'bash', description: 'Run shell', id: 'id-1', timestamp: 1796226110, parameters: { type: 'object', properties: { cmd: { type: 'string' } } } },
            { name: 'read_file', description: 'Read file', uuid: '550e8400-e29b-41d4-a716-446655440000', parameters: { type: 'object', properties: {} } },
        ];
        const t2 = [
            { parameters: { properties: {}, type: 'object' }, description: 'Read   file', name: 'read_file', nonce: 'n999' },
            { description: 'Run   shell', name: 'bash', call_id: 'call-99', parameters: { properties: { cmd: { type: 'string' } }, type: 'object' } },
        ];
        assert.equal(serializeToolsDeterministically(t1), serializeToolsDeterministically(t2));

        const bA = DesktopPromptBuilder.build({ baseSystem: 'Static rule.', tools: t1, userInstruction: 'Go', volatileContext: { gitStatus: 'M a.ts' } });
        const bB = DesktopPromptBuilder.build({ baseSystem: 'Static rule.', tools: t2, userInstruction: 'Go', volatileContext: { gitStatus: 'M a.ts' } });
        assert.deepEqual(bA.hashes, bB.hashes);

        // 3) All registered strategies plan cleanly & caching beats uncached baseline cost
        const pol = loadDesktopPromptCachingPolicy({ enabled: true, ttlPolicy: '5m' });
        for (const [pid, model] of [
            ['anthropic', 'claude-sonnet-4-5'],
            ['openrouter', 'anthropic/claude-sonnet-4'],
            ['openai', 'gpt-4.1'],
            ['gemini', 'gemini-3.8-flash'],
            ['groq', 'openai/gpt-oss-120b'],
            ['deepseek', 'deepseek-chat'],
            ['ollama', 'qwen2.5:1.5b'],
        ] as const) {
            const p = getDesktopCacheStrategy(pid, model, pol).plan({
                providerId: pid,
                modelName: model,
                prefixChars: 18000,
                policy: pol,
            });
            assert.equal(p.applied, true);
            assert.ok(p.breakpointsPlaced <= 4);
        }

        const antCost = computeDesktopCostBreakdown({
            providerId: 'anthropic',
            modelName: 'claude-sonnet-4-5',
            inputTokens: 4500,
            cacheWriteTokens: 0,
            cacheReadTokens: 4100,
            outputTokens: 200,
            ttl: '5m',
        });
        assert.ok(antCost.cachedCostUsd < antCost.uncachedCostUsd);
        assert.ok(antCost.cacheSavingsUsd > 0);
        assert.ok(new DesktopCacheObserver() !== null);
    });
}

test('Phase 6: PromptCachingSettings roundtrip, /cost-report command, CLI cost-report, and CACHING.md', async () => {
        const {
            createDefaultPromptCachingSettings,
            createDefaultUnifiedLlmSettings,
            mergeProviderSettingsIntoUnified,
            toOpencodeProviderSettings,
        } = await import('../src/renderer/src/lib/llmSettings');
        const { BUILTIN_SLASH_COMMANDS } = await import(
            '../src/renderer/src/components/CodeEditor/mentionSlashTypes'
        );
        const {
            DesktopCacheObserver,
            DesktopPromptBuilder,
            formatDesktopCostReportMarkdown,
            loadDesktopPromptCachingPolicy,
        } = await import('../src/main/services/promptBuilder');

        const base = createDefaultUnifiedLlmSettings();
        assert.equal(base.prompt_caching?.enabled, true);
        assert.equal(base.prompt_caching?.ttl_policy, '5m');
        assert.equal(base.prompt_caching?.compaction_token_threshold, 24000);

        const modified = {
            ...base,
            prompt_caching: {
                ...createDefaultPromptCachingSettings(),
                ttl_policy: '1h' as const,
                disabled_providers: ['groq'],
                ollama_keep_alive: '60m',
            },
        };
        const ocCfg = toOpencodeProviderSettings(modified);
        assert.equal(ocCfg.promptCaching?.ttl_policy, '1h');
        assert.deepEqual(ocCfg.promptCaching?.disabled_providers, ['groq']);

        const remerged = mergeProviderSettingsIntoUnified(base, ocCfg);
        assert.equal(remerged.prompt_caching?.ollama_keep_alive, '60m');

        const costSlash = BUILTIN_SLASH_COMMANDS.find((c) => c.command === '/cost-report');
        assert.ok(costSlash, 'Expected /cost-report in BUILTIN_SLASH_COMMANDS');

        const obs = new DesktopCacheObserver();
        const pol = loadDesktopPromptCachingPolicy(modified.prompt_caching);
        const b1 = DesktopPromptBuilder.build({
            baseSystem: 'Static rule for Phase 6.',
            userInstruction: 'Turn 1',
        });
        const b2 = DesktopPromptBuilder.build({
            baseSystem: 'Static rule for Phase 6.',
            history: [
                { role: 'user', content: b1.userText },
                { role: 'assistant', content: 'Done.' },
            ],
            userInstruction: 'Turn 2',
        });
        obs.recordCall({
            sessionId: 'p6-desk',
            taskId: 'p6-desk-task',
            providerId: 'anthropic',
            modelName: 'claude-sonnet-4-5',
            ttl: '1h',
            latencyMs: 300,
            policy: pol,
            bundleHashes: b1.hashes,
            rawUsage: { input: 100, output: 80, cache: { write: 1900, read: 0 } },
        });
        obs.recordCall({
            sessionId: 'p6-desk',
            taskId: 'p6-desk-task',
            providerId: 'anthropic',
            modelName: 'claude-sonnet-4-5',
            ttl: '1h',
            latencyMs: 140,
            policy: pol,
            bundleHashes: b2.hashes,
            rawUsage: { input: 100, output: 60, cache: { write: 100, read: 1900 } },
        });
        const md = formatDesktopCostReportMarkdown({
            summary: obs.getSummary(),
            recent: obs.recentCalls(10),
            policy: pol,
        });
        assert.ok(md.includes('Desktop Shilpi 2 Cache Cost Report'));
        assert.ok(md.includes('ttl=1h'));
        assert.ok(md.includes('Cost vs Uncached Baseline'));

        const rootCand = path.resolve(process.cwd(), fs.existsSync(path.join(process.cwd(), 'docs', 'benchmarks', 'CACHING.md')) ? '.' : '../..');
        const cachingDocPath = path.join(rootCand, 'docs', 'benchmarks', 'CACHING.md');
        assert.ok(fs.existsSync(cachingDocPath), `Expected ${cachingDocPath} to exist`);
        const cachingDoc = fs.readFileSync(cachingDocPath, 'utf8');
        assert.ok(cachingDoc.includes('What Breaks the Cache'));
        assert.ok(cachingDoc.includes('/cost-report'));

        const cliMod = await import('../../../tools/cli/shilpi.mjs');
        const parsed = cliMod.parseCliArgs(['cost-report', '--json']);
        assert.equal(parsed.subcommand, 'cost-report');
        assert.equal(parsed.json, true);
    });
