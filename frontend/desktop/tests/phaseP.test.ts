import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
    ExtensionHostManager,
    discoverRunnableExtensions,
    resolveExtHostWorkerPath,
    resolveExtensionEntrypoint,
} from '../src/main/extensions/ExtensionHostManager';
import { applyTextEditsToString } from '../src/renderer/src/components/CodeEditor/useExtensionHost';
import {
    createInitialEditorGrid,
    splitEditorGroup,
    closeEditorGroup,
    collectGridGroups,
    setGroupActiveFile,
    setSplitGroupSizes,
    closeTabInGroup,
    moveTabBetweenGroups,
    replaceMissingFileInGrid,
} from '../src/renderer/src/components/CodeEditor/tabManager';
import {
    parseRipgrepJsonOutput,
    readFileWithMetaSafely,
    readFileChunkSafely,
} from '../src/main/services/monorepoScale';
import {
    estimateTokenCount,
    resolveProviderTpmBudget,
    planPreFlightTokenBudget,
    buildDomainAwareTasks,
    detectPostEditVerificationCommand,
    detectPostEditVerificationSequence,
    runVerificationShellCommand,
} from '../src/main/ipc/tokenBudgetAndVerifier';
import {
    getTightTpmOpencodeOverrides,
    sanitizeOpencodeTodosForProgress,
} from '../src/main/ipc/opencodeHelpers';
import {
    findFreeLocalPort,
    setRuntimePort,
    getRuntimePortsSnapshot,
    findPythonBackendRepoRoot,
    ensureManagedPythonBackend,
    resolveBundledBackendExecutable,
    resolveBackendLaunchCommand,
    readActiveBackendStartupInfo,
} from '../src/main/services/daemonLifecycle';
import {
    extractErrorCauseChain,
    isLocalServerConnectionFailure,
    formatOpencodeRunError,
    isOpencodeFallbackWorthyError,
    resolveKnownSlashProviderAlias,
} from '../src/main/ipc/opencodeErrorHelper';
import { SecretVault } from '../src/main/security/SecretVault';
import {
    convertTextMateGrammarToMonarch,
    convertLanguageConfigToMonaco,
} from '../src/renderer/src/components/CodeEditor/languages/textmateToMonarch';
import {
    buildRemoteExtHostSpawnSpec,
    buildRemoteLspSpawnSpec,
    mapLocalFilePathToRemoteUri,
} from '../src/main/services/remoteHostRuntime';
import { LspManager } from '../src/main/lsp/LspManager';
import {
    resolveModelRef,
    mergeProviderSettingsSafe,
    parseCustomModelList,
    extractFilePathsFromPermission,
    formatToolLabel,
} from '../src/main/ipc/OpencodeProcessManager';
import { startOpencodeStreamBridge } from '../src/main/ipc/OpencodeStreamBridge';
import { isElectronNodeFallback, resolveTsServerPath, withNodeRuntimeEnv } from '../src/main/utils/toolchain';
import {
    findInstalledExtensionRoot,
    resolveLocalExtensionIconDataUrl,
} from '../src/main/services/vsixInstaller';

test('Phase P Milestone 1: Out-of-process VS Code Extension Host runs real vscode.* extensions safely', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-exthost-test-'));
    const wsDir = path.join(tmpRoot, 'workspace');
    const extBaseDir = path.join(wsDir, '.neural', 'extensions');
    const extDir = path.join(extBaseDir, 'sample-formatter');
    const badExtDir = path.join(extBaseDir, 'broken-ext');
    fs.mkdirSync(extDir, { recursive: true });
    fs.mkdirSync(badExtDir, { recursive: true });
    fs.writeFileSync(path.join(wsDir, 'sample.ts'), 'const   x=1;\n', 'utf8');
    fs.writeFileSync(path.join(wsDir, 'edit-target.txt'), 'BAD00_LINE\n', 'utf8');

    // Write a real CommonJS VS Code extension exercising commands, config, status bar, output, diagnostics,
    // formatting, completions, hover, inputBox, informationMessage, and WebviewPanel messaging
    fs.writeFileSync(
        path.join(extDir, 'package.json'),
        JSON.stringify(
            {
                name: 'sample-formatter',
                displayName: 'Sample Formatter',
                publisher: 'testpub',
                version: '1.0.0',
                main: './extension.js',
                activationEvents: ['onCommand:sample.runDemo', 'onLanguage:typescript'],
                contributes: {
                    commands: [{ command: 'sample.runDemo', title: 'Run Sample Demo' }],
                    configuration: {
                        properties: {
                            'sampleExt.prefix': { type: 'string', default: 'SHILPI_EXT' },
                        },
                    },
                },
            },
            null,
            2
        ),
        'utf8'
    );

    fs.writeFileSync(
        path.join(extDir, 'extension.js'),
        `'use strict';
const path = require('node:path');
const vscode = require('vscode');
function activate(context) {
    const out = vscode.window.createOutputChannel('Sample Output');
    const sb = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50);
    sb.text = '$(sparkle) ExtReady';
    sb.tooltip = 'Sample Extension Active';
    sb.command = 'sample.runDemo';
    sb.show();

    const diags = vscode.languages.createDiagnosticCollection('sample-lint');
    const decType = vscode.window.createTextEditorDecorationType({ backgroundColor: 'rgba(91,70,232,0.1)', overviewRulerColor: '#7c5cff' });
    const watcherTerm = vscode.window.createTerminal({ name: 'Ext Test Term' });
    watcherTerm.sendText('echo ok');
    let webviewReplies = [];

    context.subscriptions.push(
        out,
        sb,
        diags,
        decType,
        watcherTerm,
        vscode.languages.registerDocumentFormattingEditProvider('typescript', {
            provideDocumentFormattingEdits(doc) {
                const txt = doc.getText();
                const clean = txt.replace(/   +/g, ' ');
                if (clean === txt) return [];
                const lastLine = Math.max(0, doc.lineCount - 1);
                const fullRange = new vscode.Range(0, 0, lastLine, doc.lineAt(lastLine).text.length);
                return [vscode.TextEdit.replace(fullRange, clean)];
            }
        }),
        vscode.languages.registerCompletionItemProvider('typescript', {
            provideCompletionItems() {
                const item = new vscode.CompletionItem('shilpiMagicHelper', vscode.CompletionItemKind.Function);
                item.detail = 'From VS Code Extension Host';
                return [item];
            }
        }),
        vscode.languages.registerHoverProvider('typescript', {
            provideHover() {
                return new vscode.Hover(new vscode.MarkdownString('**Extension Hover Info**'));
            }
        }),
        vscode.languages.registerCodeActionsProvider('typescript', {
            provideCodeActions(doc) {
                const act = new vscode.CodeAction('Fix triple spaces', vscode.CodeActionKind.QuickFix);
                const edit = new vscode.WorkspaceEdit();
                edit.replace(doc.uri, new vscode.Range(0, 0, 0, 12), 'const x = 1;');
                act.edit = edit;
                return [act];
            }
        }),
        vscode.languages.registerDefinitionProvider('typescript', {
            provideDefinition(doc) {
                return new vscode.Location(doc.uri, new vscode.Range(0, 6, 0, 7));
            }
        }),
        vscode.languages.registerReferenceProvider('typescript', {
            provideReferences(doc) {
                return [new vscode.Location(doc.uri, new vscode.Range(0, 6, 0, 7))];
            }
        }),
        vscode.languages.registerDocumentSymbolProvider('typescript', {
            provideDocumentSymbols() {
                return [
                    new vscode.DocumentSymbol(
                        'x',
                        'number',
                        vscode.SymbolKind.Variable,
                        new vscode.Range(0, 0, 0, 12),
                        new vscode.Range(0, 6, 0, 7)
                    ),
                ];
            }
        }),
        vscode.languages.registerRenameProvider('typescript', {
            provideRenameEdits(doc, pos, newName) {
                const edit = new vscode.WorkspaceEdit();
                edit.replace(doc.uri, new vscode.Range(pos.line, pos.character, pos.line, pos.character + 1), newName);
                return edit;
            }
        }),
        vscode.languages.registerSignatureHelpProvider('typescript', {
            provideSignatureHelp() {
                const help = new vscode.SignatureHelp();
                const sig = new vscode.SignatureInformation('greet(name: string): string', 'Greets user');
                sig.parameters = [new vscode.ParameterInformation('name: string', 'User name')];
                help.signatures = [sig];
                help.activeSignature = 0;
                help.activeParameter = 0;
                return help;
            }
        }, '('),
        vscode.workspace.createFileSystemWatcher('**/*.ts'),
        vscode.window.registerTreeDataProvider('sampleTreeView', {
            getTreeItem(el) { return el; },
            getChildren() {
                const it = new vscode.TreeItem('Sample Tree Root', vscode.TreeItemCollapsibleState.Collapsed);
                it.description = 'ext-host';
                return [it];
            }
        }),
        vscode.window.registerWebviewViewProvider('sampleSidebarView', {
            resolveWebviewView(view) {
                view.webview.html = '<p>Sidebar Webview</p>';
            }
        }),
        vscode.commands.registerCommand('sample.runDemo', async () => {
            const prefix = vscode.workspace.getConfiguration('sampleExt').get('prefix');
            const name = await vscode.window.showInputBox({ prompt: 'Enter name' });
            out.appendLine(prefix + ':' + name);
            out.show(true);

            const files = await vscode.workspace.findFiles('**/*.ts', '', 20);
            if (files[0]) {
                diags.set(files[0], [
                    new vscode.Diagnostic(new vscode.Range(0, 0, 0, 5), 'Sample lint hint', vscode.DiagnosticSeverity.Warning),
                ]);
            }

            const panel = vscode.window.createWebviewPanel('sampleWebview', 'Sample Panel', vscode.ViewColumn.One, { enableScripts: true });
            if (vscode.window.activeTextEditor) {
                vscode.window.activeTextEditor.setDecorations(decType, [new vscode.Range(0, 0, 0, 5)]);
            }
            const we = new vscode.WorkspaceEdit();
            we.replace(vscode.Uri.file(path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, 'edit-target.txt')), new vscode.Range(0, 0, 0, 5), 'FIXED');
            await vscode.workspace.applyEdit(we);
            panel.webview.html = '<h1>Hello ' + name + '</h1>';
            const assetUri = panel.webview.asWebviewUri(vscode.Uri.file(path.join(context.extensionPath, 'media', 'app.js')));
            panel.webview.html += '<script src="' + assetUri.toString() + '"></script>';
            const scm = vscode.scm.createSourceControl('sample-git', 'Sample Git', vscode.workspace.workspaceFolders[0]?.uri);
            const scmGroup = scm.createResourceGroup('changes', 'Changes');
            scmGroup.resourceStates = files[0] ? [{ resourceUri: files[0] }] : [];
            context.subscriptions.push(
                scm,
                vscode.tasks.registerTaskProvider('npm', {
                    provideTasks() {
                        return [
                            new vscode.Task(
                                { type: 'npm', script: 'build' },
                                vscode.TaskScope.Workspace,
                                'Build Sample',
                                'sample-ext',
                                new vscode.ShellExecution('npm run build')
                            ),
                        ];
                    }
                }),
                vscode.authentication.registerAuthenticationProvider('sample-auth', 'Sample Auth', {
                    async getSessions() { return [{ id: 'sess-1', accessToken: 'tok-123', account: { id: 'u1', label: 'dev@shilpi' }, scopes: ['read'] }]; },
                }),
                vscode.debug.registerDebugAdapterDescriptorFactory('node', {
                    createDebugAdapterDescriptor() { return new vscode.DebugAdapterExecutable('node', ['--inspect']); }
                }),
                vscode.notebooks.registerNotebookSerializer('sample-nb', {
                    deserializeNotebook() { return new vscode.NotebookData([new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'console.log(1)', 'javascript')]); },
                    serializeNotebook() { return new Uint8Array(); }
                }),
                vscode.window.registerCustomEditorProvider('sample.customHex', { resolveCustomTextEditor() {} }),
                vscode.comments.createCommentController('sample-comments', 'Sample Comments')
            );
            const authSess = await vscode.authentication.getSession('sample-auth', ['read']);
            const l10nMsg = vscode.l10n.t('Hello {0}', 'Shilpi');
            const tc = vscode.tests.createTestController('sample-tests', 'Sample Tests');
            const tItem = tc.createTestItem('t1', 'Should add numbers', files[0]);
            tc.items.add(tItem);
            const tr = tc.createTestRun(new vscode.TestRunRequest([tItem]), 'Run 1');
            tr.passed(tItem, 4);
            tr.end();
            context.subscriptions.push(tc);
            panel.webview.onDidReceiveMessage((m) => {
                webviewReplies.push(m);
                vscode.window.showInformationMessage('Webview said:' + JSON.stringify(m));
            });
            await vscode.window.showInformationMessage('Activated:' + prefix + ':' + name);
            return {
                prefix,
                name,
                fileCount: files.length,
                panelTitle: panel.title,
                webviewRepliesCount: webviewReplies.length,
                authAccount: authSess?.account?.label,
                l10nMsg,
                hasDiagnosticTag: vscode.DiagnosticTag.Deprecated === 2,
            };
        }),
        vscode.commands.registerCommand('sample.getWebviewReplies', () => webviewReplies)
    );
}
function deactivate() {}
module.exports = { activate, deactivate };
`,
        'utf8'
    );

    // Faulty extension must fail isolated without crashing the Extension Host or healthy extension
    fs.writeFileSync(
        path.join(badExtDir, 'package.json'),
        JSON.stringify({
            name: 'broken-ext',
            publisher: 'testpub',
            version: '0.0.1',
            main: './index.js',
            activationEvents: ['*'],
        }),
        'utf8'
    );
    fs.writeFileSync(path.join(badExtDir, 'index.js'), 'exports.activate = () => { throw new Error("boom in extension"); };', 'utf8');

    const events: Array<{ type: string; payload: any }> = [];
    const repoExtensionsDir = path.resolve(
        process.cwd(),
        fs.existsSync(path.join(process.cwd(), 'tools', 'extensions')) ? 'tools/extensions' : '../../tools/extensions'
    );
    const manager = new ExtensionHostManager({
        workerPath: resolveExtHostWorkerPath(),
        globalExtensionsDir: path.join(tmpRoot, 'empty-global'),
        stateFile: path.join(tmpRoot, 'state.json'),
        extraExtensionDirs: [repoExtensionsDir],
        onEvent: (type, payload) => events.push({ type, payload }),
        uiRequestHandler: async (req) => {
            if (req.kind === 'inputBox') return 'World';
            if (req.kind === 'message') return 'OK';
            return undefined;
        },
    });

    try {
        const discovered = discoverRunnableExtensions({
            workspaceRoots: [wsDir],
            globalExtensionsDir: path.join(tmpRoot, 'empty-global'),
            stateFile: path.join(tmpRoot, 'state.json'),
            extraExtensionDirs: [repoExtensionsDir],
        });
        assert.ok(discovered.some((d) => d.id === 'testpub.sample-formatter'));
        assert.ok(discovered.some((d) => d.id === 'shilpi.shilpi-acp'));

        // Sync workspace -> broken-ext fails safely in activationErrors without crashing host
        const initialSnap = await manager.syncWorkspace([wsDir]);
        assert.equal(initialSnap.status, 'running');
        assert.ok(initialSnap.activationErrors['testpub.broken-ext']?.includes('boom in extension'));
        assert.equal(initialSnap.activeExtensions.includes('testpub.sample-formatter'), false);

        // Execute lazy onCommand:sample.runDemo -> activates automatically, prompts InputBox, creates StatusBar, Output, Diagnostics, Webview
        const cmdRes = await manager.executeCommand('sample.runDemo');
        assert.equal(cmdRes.ok, true);
        assert.equal(cmdRes.result.prefix, 'SHILPI_EXT');
        assert.equal(cmdRes.result.name, 'World');
        assert.equal(cmdRes.result.fileCount, 1);

        // Wait briefly for event notifications to flush over IPC
        await new Promise((r) => setTimeout(r, 120));

        const snapAfter = manager.getStateSnapshot();
        assert.ok(snapAfter.activeExtensions.includes('testpub.sample-formatter'));
        assert.ok(snapAfter.statusBarItems.some((s) => s.text.includes('ExtReady')));
        assert.ok(snapAfter.outputChannels.some((o) => o.name === 'Sample Output' && o.text.includes('SHILPI_EXT:World')));
        const mainWebview = snapAfter.webviews.find((w) => w.viewType === 'sampleWebview');
        assert.ok(mainWebview);
        assert.ok(mainWebview.html.includes('<h1>Hello World</h1>'));
        assert.ok(mainWebview.html.includes('shilpi-ext://local/asset?path='));
        assert.ok(snapAfter.webviews.some((w) => w.viewType === 'sampleSidebarView' && w.html.includes('Sidebar Webview')));

        const extTasks = await manager.fetchExtensionTasks();
        assert.ok(extTasks.some((t) => t.name === 'Build Sample' && t.commandLine === 'npm run build'));

        const scmControls = await manager.getScmControls();
        assert.ok(scmControls.some((sc) => sc.id === 'sample-git' && sc.groups.some((g) => g.id === 'changes' && g.count === 1)));
        assert.equal(cmdRes.result.authAccount, 'dev@shilpi');
        assert.equal(cmdRes.result.l10nMsg, 'Hello Shilpi');
        assert.equal(cmdRes.result.hasDiagnosticTag, true);
        const extTests = await manager.getExtensionTests();
        assert.ok(extTests.some((c) => c.id === 'sample-tests' && c.items.some((i) => i.id === 't1') && c.lastRunResults.some((r) => r.state === 'passed')));

        const diags = manager.getMergedDiagnostics();
        assert.equal(diags.length, 1);
        assert.equal(diags[0].diagnostics[0].message, 'Sample lint hint');

        // Post message back into WebviewPanel and verify delivery into extension callback
        await manager.postWebviewMessage(mainWebview.panelId, { ping: 42 });
        await new Promise((r) => setTimeout(r, 80));
        const replies = await manager.executeCommand('sample.getWebviewReplies');
        assert.deepEqual(replies.result, [{ ping: 42 }]);

        // Sync TypeScript document and verify extension Formatting, Completion, and Hover providers
        const sampleFile = path.join(wsDir, 'sample.ts');
        const rawDoc = 'const   x=1;\n';
        await manager.syncDocument({
            filePath: sampleFile,
            content: rawDoc,
            languageId: 'typescript',
            isActive: true,
            eventType: 'open',
        });

        const formattedEdits = await manager.formatDocument({ filePath: sampleFile, tabSize: 2, insertSpaces: true });
        assert.equal(formattedEdits.length, 1);
        const formatted = applyTextEditsToString(rawDoc, formattedEdits);
        assert.equal(formatted, 'const x=1;\n');

        const completions = await manager.provideCompletion({ filePath: sampleFile, line: 0, character: 2 });
        assert.ok(completions.some((c) => c.label === 'shilpiMagicHelper'));

        const hover = await manager.provideHover({ filePath: sampleFile, line: 0, character: 6 });
        assert.ok(hover?.contents?.some((c) => c.includes('Extension Hover Info')));

        const codeActions = await manager.provideCodeActions({
            filePath: sampleFile,
            range: { startLine: 0, startCol: 0, endLine: 0, endCol: 10 },
        });
        assert.ok(codeActions.some((a) => a.title === 'Fix triple spaces' && Array.isArray(a.edits) && a.edits.length === 1));

        const defs = await manager.provideDefinition({ filePath: sampleFile, line: 0, character: 6 });
        assert.equal(defs.length, 1);
        assert.equal(defs[0].startLine, 0);
        assert.equal(defs[0].startCol, 6);

        const refs = await manager.provideReferences({ filePath: sampleFile, line: 0, character: 6 });
        assert.equal(refs.length, 1);
        assert.equal(refs[0].startCol, 6);

        const syms = await manager.provideDocumentSymbols({ filePath: sampleFile });
        assert.ok(syms.some((s) => s.name === 'x' && s.detail === 'number'));

        const renameEdits = await manager.provideRenameEdits({ filePath: sampleFile, line: 0, character: 8, newName: 'y' });
        assert.equal(renameEdits.length, 1);
        assert.equal(renameEdits[0].newText, 'y');

        const sigHelp = await manager.provideSignatureHelp({ filePath: sampleFile, line: 0, character: 8, triggerCharacter: '(' });
        assert.equal(sigHelp?.signatures?.[0]?.label, 'greet(name: string): string');
        assert.equal(sigHelp?.signatures?.[0]?.parameters?.[0]?.label, 'name: string');

        const treeItems = await manager.getTreeViewItems('sampleTreeView');
        assert.ok(treeItems.some((it) => it.label === 'Sample Tree Root' && it.description === 'ext-host'));
        assert.ok(manager.getStateSnapshot().treeViews.some((tv) => tv.viewId === 'sampleTreeView'));
        assert.equal(fs.readFileSync(path.join(wsDir, 'edit-target.txt'), 'utf8'), 'FIXED_LINE\n');

        assert.ok(manager.getStateSnapshot().webviews.some((w) => w.viewType === 'sampleSidebarView' && w.html.includes('Sidebar Webview')));

        // Also test real repo extension shilpi.shilpi-acp activation + resetSession command!
        const acpRes = await manager.executeCommand('shilpiAcp.resetSession');
        assert.equal(acpRes.ok, true);
        assert.ok(manager.getStateSnapshot().activeExtensions.includes('shilpi.shilpi-acp'));
    } finally {
        manager.dispose();
        fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});

test('Phase P Milestone 3: Arbitrary nested split editor grid supports 2x2 splits and clean collapse', () => {
    const init = createInitialEditorGrid('a.ts');
    assert.equal(collectGridGroups(init.root).length, 1);

    // Split horizontally (left | right) -> 2 groups
    const s1 = splitEditorGroup(init.root, init.focusedGroupId, 'horizontal', 'b.ts');
    assert.equal(collectGridGroups(s1.root).length, 2);

    // Split secondary pane vertically (top / bottom) -> 3 groups (left + stacked right column)
    const s2 = splitEditorGroup(s1.root, s1.newGroupId, 'vertical', 'c.ts');
    const groups3 = collectGridGroups(s2.root);
    assert.equal(groups3.length, 3);
    assert.deepEqual(
        groups3.map((g) => g.activeTab),
        ['a.ts', 'b.ts', 'c.ts']
    );

    // Switch file in third pane and test split ratio resizing + cross-pane tab transfer + per-group close
    const updated = setGroupActiveFile(s2.root, s2.newGroupId, 'd.ts');
    const resized = setSplitGroupSizes(updated, (s1.root as any).id, [35, 65]);
    assert.deepEqual((resized as any).sizes, [35, 65]);

    const transferred = moveTabBetweenGroups(resized, s1.newGroupId, 'group-primary', 'b.ts');
    assert.ok(collectGridGroups(transferred)[0].tabs?.includes('b.ts'));

    const closedTab = closeTabInGroup(transferred, 'group-primary', 'b.ts');
    assert.equal(collectGridGroups(closedTab.root)[0].tabs?.includes('b.ts'), false);

    const cleanedFirst = replaceMissingFileInGrid(updated, 'd.ts', 'a.ts');
    assert.equal(collectGridGroups(cleanedFirst)[2].activeTab, 'c.ts');
    const cleaned = replaceMissingFileInGrid(cleanedFirst, 'c.ts', 'a.ts');
    assert.equal(collectGridGroups(cleaned)[2].activeTab, 'a.ts');

    // Close both secondary panes -> collapses back down to single leaf group cleanly
    const c1 = closeEditorGroup(cleaned, s2.newGroupId);
    assert.equal(collectGridGroups(c1.root).length, 2);
    const c2 = closeEditorGroup(c1.root, s1.newGroupId);
    assert.equal(collectGridGroups(c2.root).length, 1);
    assert.equal(c2.root.kind, 'group');
});

test('Phase P Milestone 3: Ripgrep JSON parser & >5MB large-file streaming preview guard work safely', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-monorepo-test-'));
    try {
        const rgJson = [
            JSON.stringify({
                type: 'match',
                data: {
                    path: { text: 'src/index.ts' },
                    lines: { text: 'const hello = "world";\n' },
                    line_number: 12,
                    submatches: [{ match: { text: 'hello' }, start: 6, end: 11 }],
                },
            }),
            JSON.stringify({
                type: 'match',
                data: {
                    path: { text: 'src/app.ts' },
                    lines: { text: 'hello(); hello();\n' },
                    line_number: 4,
                    submatches: [
                        { match: { text: 'hello' }, start: 0, end: 5 },
                        { match: { text: 'hello' }, start: 9, end: 14 },
                    ],
                },
            }),
        ].join('\n');

        const parsed = parseRipgrepJsonOutput(rgJson, tmpRoot, 100);
        assert.equal(parsed.length, 2);
        assert.equal(parsed[0].fileName, 'index.ts');
        assert.equal(parsed[0].matches[0].lineNumber, 12);
        assert.equal(parsed[1].matches.length, 2);

        const bigFile = path.join(tmpRoot, 'huge.log');
        const chunk = 'A'.repeat(1024 * 1024); // 1 MB
        fs.writeFileSync(bigFile, chunk.repeat(6), 'utf8'); // 6 MB > 5 MB cap

        const meta = await readFileWithMetaSafely(bigFile, 5 * 1024 * 1024, 256 * 1024);
        assert.equal(meta.isLargeFile, true);
        assert.equal(meta.truncated, true);
        assert.equal(meta.sizeBytes, 6 * 1024 * 1024);
        assert.equal(meta.previewBytes, 256 * 1024);
        assert.equal(meta.content.length, 256 * 1024);

        const page1 = await readFileChunkSafely(bigFile, 0, 512 * 1024);
        assert.equal(page1.hasPrev, false);
        assert.equal(page1.hasNext, true);
        assert.equal(page1.bytesRead, 512 * 1024);

        const pageMid = await readFileChunkSafely(bigFile, 512 * 1024, 512 * 1024);
        assert.equal(pageMid.hasPrev, true);
        assert.equal(pageMid.hasNext, true);

        const pageTail = await readFileChunkSafely(bigFile, 6 * 1024 * 1024 - 1024, 512 * 1024);
        assert.equal(pageTail.hasPrev, true);
        assert.equal(pageTail.hasNext, false);
        assert.equal(pageTail.bytesRead, 1024);

        const smallFile = path.join(tmpRoot, 'small.txt');
        fs.writeFileSync(smallFile, 'hello shilpi', 'utf8');
        const smallMeta = await readFileWithMetaSafely(smallFile, 5 * 1024 * 1024);
        assert.equal(smallMeta.isLargeFile, false);
        assert.equal(smallMeta.truncated, false);
        assert.equal(smallMeta.content, 'hello shilpi');
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test('Phase P Milestone 4: Pre-flight token budgeter prevents Groq 8k TPM overflows & verifier detects project checks', async () => {
    assert.ok(estimateTokenCount('hello world') >= 3);

    // Tight-TPM Groq prompt overflowing 8,000 TPM due to bloated contextFilesBlock + previous history
    const bloatedContext = 'x'.repeat(18000); // ~5,000 tokens
    const planTrimOnly = planPreFlightTokenBudget({
        providerID: 'groq',
        systemPrompt: 'You are Shilpi.',
        volatileContext: {
            activeFile: 'src/App.tsx',
            contextFilesBlock: bloatedContext,
            diagnostics: 'src/App.tsx:10 error TS2304 Cannot find name foo',
        },
        userInstruction: 'Fix the missing import',
        sessionHasHistory: false,
        prevSessionTokens: 0,
    });
    assert.equal(planTrimOnly.tightTpm, true);
    assert.equal(planTrimOnly.action, 'trim_volatile');
    assert.ok(planTrimOnly.estimatedTokensAfter <= planTrimOnly.safeInputBudget);
    assert.equal(planTrimOnly.trimmedVolatileContext.activeFile, 'src/App.tsx');

    // With accumulated session history on top -> triggers proactive rotate_compact BEFORE 429 happens
    const planRotate = planPreFlightTokenBudget({
        providerID: 'groq',
        systemPrompt: 'You are Shilpi.',
        volatileContext: {
            activeFile: 'src/App.tsx',
            contextFilesBlock: bloatedContext,
        },
        userInstruction: 'Continue building the dashboard',
        sessionHasHistory: true,
        prevSessionTokens: 4900,
    });
    assert.equal(planRotate.action, 'rotate_compact');
    assert.ok(planRotate.estimatedTokensAfter < planRotate.estimatedTokensBefore);

    // Non-tight provider leaves full context intact
    const anthropicPlan = planPreFlightTokenBudget({
        providerID: 'anthropic',
        systemPrompt: 'You are Shilpi.',
        volatileContext: { contextFilesBlock: bloatedContext },
        userInstruction: 'Build feature',
        sessionHasHistory: true,
        prevSessionTokens: 4000,
    });
    assert.equal(anthropicPlan.action, 'ok');
    assert.equal(anthropicPlan.withinBudget, true);

    // Domain-aware planning differentiates casual chat vs React UI vs API tasks
    assert.deepEqual(buildDomainAwareTasks('hi'), []);
    const uiTasks = buildDomainAwareTasks('Create a responsive React dashboard card', 'Dashboard.tsx');
    assert.equal(uiTasks.length, 3);
    assert.ok(uiTasks[0].title.includes('Dashboard.tsx'));

    // Verification command detection + execution on temp Node/TS workspace
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-verify-test-'));
    try {
        fs.writeFileSync(
            path.join(tmpWs, 'package.json'),
            JSON.stringify({ scripts: { typecheck: 'node -e "process.exit(0)"', build: 'vite build' } })
        );
        const tsCandidate = detectPostEditVerificationCommand(tmpWs, ['src/index.ts'], []);
        assert.equal(tsCandidate?.command, 'npm run typecheck');

        fs.writeFileSync(
            path.join(tmpWs, 'package.json'),
            JSON.stringify({ scripts: { typecheck: 'tsc --noEmit', test: 'node --test' } })
        );
        const seq = detectPostEditVerificationSequence(tmpWs, ['src/index.ts'], []);
        assert.deepEqual(
            seq.map((s) => s.command),
            ['npm run typecheck', 'npm test']
        );

        // Skip if already verified in this turn
        const skipped = detectPostEditVerificationCommand(tmpWs, ['src/index.ts'], [
            { command: 'npm run typecheck', output: 'ok', exitCode: 0 },
        ]);
        assert.equal(skipped, null);

        const execRes = await runVerificationShellCommand('node -e "console.log(\'verify-ok\')"', tmpWs);
        assert.equal(execRes.exitCode, 0);
        assert.ok(execRes.output.includes('verify-ok'));
    } finally {
        fs.rmSync(tmpWs, { recursive: true, force: true });
    }
});

test('Phase P Milestone 5: Dynamic free-port negotiation falls back cleanly on EADDRINUSE collisions', async () => {
    const net = await import('node:net');
    const busyServer = net.createServer();
    await new Promise<void>((resolve) => busyServer.listen(0, '127.0.0.1', () => resolve()));
    try {
        const addr = busyServer.address();
        const busyPort = typeof addr === 'object' && addr ? addr.port : 0;
        assert.ok(busyPort > 0);

        const resolvedPort = await findFreeLocalPort(busyPort, '127.0.0.1');
        assert.ok(resolvedPort > 0);
        assert.notEqual(resolvedPort, busyPort);

        setRuntimePort('terminalWsPort', resolvedPort);
        assert.equal(getRuntimePortsSnapshot().terminalWsPort, resolvedPort);
    } finally {
        await new Promise<void>((resolve) => busyServer.close(() => resolve()));
    }
});

test('Phase P.6: dynamic backend HTTP/WS resolution, env/file precedence, and /api/health probe', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const http = await import('node:http');
    const {
        resolveBackendHttpPort,
        getBackendHttpBaseUrl,
        getBackendWsUrl,
        probeBackendHealth,
        discoverAndSetBackendPort,
        setRuntimePort,
        getRuntimePortsSnapshot,
    } = await import('../src/main/services/daemonLifecycle');
    const {
        backendUrl,
        backendWsUrl,
        setBackendHttpPort,
        _resetBackendPortForTest,
    } = await import('../src/renderer/src/lib/backendUrl');

    const prevSnapshot = getRuntimePortsSnapshot().backendHttpPort;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-port-'));
    const runtimeFile = path.join(tmpDir, 'runtime-ports.json');
    fs.writeFileSync(runtimeFile, JSON.stringify({ backendHttpPort: 9123 }), 'utf-8');

    const srv = http.createServer((req, res) => {
        if (req.url === '/api/health') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ status: 'healthy', agent_ready: true }));
            return;
        }
        res.writeHead(404);
        res.end();
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));

    try {
        assert.equal(resolveBackendHttpPort(8222, { SHILPI_BACKEND_PORT: '9001' } as any, runtimeFile), 8222);
        assert.equal(resolveBackendHttpPort(undefined, { SHILPI_BACKEND_PORT: '9001' } as any, runtimeFile), 9001);
        assert.equal(resolveBackendHttpPort(undefined, {} as any, runtimeFile), 9123);
        assert.equal(resolveBackendHttpPort(undefined, {} as any, path.join(tmpDir, 'missing.json')), 8000);

        const addr = srv.address();
        const serverPort = typeof addr === 'object' && addr ? addr.port : 0;
        assert.ok(serverPort > 0);

        const mockHealthyReq = (opts: { port: number; path: string }, cb: (res: { statusCode?: number; resume: () => void }) => void) => {
            const handlers: Record<string, () => void> = {};
            return {
                on: (ev: string, fn: () => void) => {
                    handlers[ev] = fn;
                },
                destroy: () => {},
                end: () => {
                    if (opts.port === serverPort && opts.path === '/api/health') {
                        cb({ statusCode: 200, resume: () => {} });
                    } else {
                        handlers.error?.();
                    }
                },
            };
        };

        const probeOk = await probeBackendHealth(serverPort, 1000, mockHealthyReq as any);
        assert.equal(probeOk.ok, true);
        assert.equal(probeOk.port, serverPort);
        assert.equal(probeOk.status, 200);

        const probeClosed = await probeBackendHealth(8000, 300, mockHealthyReq as any);
        assert.equal(probeClosed.ok, false);

        const chosen = await discoverAndSetBackendPort({
            candidatePorts: [8000, serverPort],
            probeFn: (port, timeoutMs) => probeBackendHealth(port, timeoutMs, mockHealthyReq as any),
        });
        assert.equal(chosen, serverPort);
        assert.equal(getRuntimePortsSnapshot().backendHttpPort, serverPort);
        assert.equal(getBackendHttpBaseUrl(), `http://127.0.0.1:${serverPort}`);
        assert.equal(getBackendWsUrl('/api/ws'), `ws://127.0.0.1:${serverPort}/api/ws`);

        _resetBackendPortForTest(8000);
        setBackendHttpPort(serverPort);
        assert.equal(backendUrl('/api/coding/run-stream'), `http://127.0.0.1:${serverPort}/api/coding/run-stream`);
        assert.equal(backendWsUrl('/api/ws'), `ws://127.0.0.1:${serverPort}/api/ws`);
    } finally {
        setRuntimePort('backendHttpPort', prevSnapshot);
        _resetBackendPortForTest(8000);
        await new Promise<void>((resolve) => srv.close(() => resolve()));
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('Phase P.7: Compiled Electron main bundle has no unbundled relative require calls', () => {
    const outMain = path.resolve(__dirname, '../out/main/index.js');
    if (!fs.existsSync(outMain)) return;
    const bundle = fs.readFileSync(outMain, 'utf8');
    const unbundledRelRequires = bundle.match(/\brequire\(\s*['"]\.\.?\//g) || [];
    assert.deepEqual(unbundledRelRequires, []);
});

test('Phase P.8: Backend repo discovery and duplicate-spawn guard work safely', async () => {
    const detectedRoot = findPythonBackendRepoRoot([path.resolve(__dirname, '..')]);
    assert.ok(detectedRoot && fs.existsSync(path.join(detectedRoot, 'agent', 'api_server.py')));

    let spawnCount = 0;
    const resAlready = await ensureManagedPythonBackend({
        repoRoot: detectedRoot,
        probeFn: async (port) => ({ ok: true, port, latencyMs: 1, status: 200 }),
        spawnFn: (() => {
            spawnCount++;
            return {} as any;
        }) as any,
    });
    assert.equal(resAlready.alreadyRunning, true);
    assert.equal(resAlready.started, false);
    assert.equal(spawnCount, 0);
});

test('Phase P.9: Extension Host supports ESM extensions, range formatting fallback, LogOutputChannel, Secrets, EnvVarCollection, and Document identity/contentChanges', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-exthost-esm-test-'));
    const wsDir = path.join(tmpRoot, 'ws');
    const esmExtDir = path.join(wsDir, '.neural', 'extensions', 'esm-range-fmt');
    const noExtExtDir = path.join(wsDir, '.neural', 'extensions', 'extensionless-main');
    fs.mkdirSync(path.join(esmExtDir, 'dist'), { recursive: true });
    fs.mkdirSync(path.join(noExtExtDir, 'out'), { recursive: true });
    const targetFile = path.join(wsDir, 'app.ts');
    fs.writeFileSync(targetFile, 'const  z=1;\n', 'utf8');

    // Extensionless main entrypoint (`./out/ext` -> `./out/ext.js`)
    fs.writeFileSync(
        path.join(noExtExtDir, 'package.json'),
        JSON.stringify({
            name: 'extensionless-main',
            publisher: 'shilpitest',
            version: '0.0.1',
            main: './out/ext',
            activationEvents: ['*'],
        }),
        'utf8'
    );
    fs.writeFileSync(
        path.join(noExtExtDir, 'out', 'ext.js'),
        `exports.activate = function () {};`,
        'utf8'
    );

    // Pure ES Module extension ("type": "module") using named & namespace imports from 'vscode'
    fs.writeFileSync(
        path.join(esmExtDir, 'package.json'),
        JSON.stringify({
            name: 'esm-range-fmt',
            publisher: 'shilpitest',
            version: '1.0.0',
            type: 'module',
            main: './dist/index.js',
            engines: { vscode: '^1.101.0' },
            activationEvents: ['onStartupFinished'],
        }),
        'utf8'
    );
    fs.writeFileSync(
        path.join(esmExtDir, 'dist', 'index.js'),
        `import vscode, {
    CodeActionKind,
    LanguageStatusSeverity,
    Range,
    TextEdit,
    commands,
    languages,
    window,
    workspace
} from 'vscode';

export async function activate(context) {
    const logOut = window.createOutputChannel('ESM Logger', { log: true });
    logOut.info('activated', { ok: true });
    logOut.warn('sample warning');

    const langItem = languages.createLanguageStatusItem('esm.status', [{ language: 'typescript' }]);
    langItem.severity = LanguageStatusSeverity.Information;
    langItem.text = 'ESM Ready';

    await context.secrets.store('apiToken', 'secret-42');
    const loadedSecret = await context.secrets.get('apiToken');
    context.environmentVariableCollection.replace('SHILPI_EXT_ENV', 'enabled');
    const envVal = context.environmentVariableCollection.get('SHILPI_EXT_ENV')?.value;

    const kindVal = CodeActionKind.SourceFixAll.append('prettier').value;
    const allLangs = await languages.getLanguages();

    let sawIdentityMatch = false;
    let sawContentChanges = 0;

    context.subscriptions.push(
        logOut,
        langItem,
        languages.registerDocumentRangeFormattingEditProvider(
            [{ language: 'typescript', scheme: 'file' }],
            {
                provideDocumentRangeFormattingEdits(document, range) {
                    const text = document.getText(range);
                    return [TextEdit.replace(range, text.replace('const  z=1;', 'const z = 1;'))];
                }
            }
        ),
        workspace.onDidChangeTextDocument((ev) => {
            if (ev.document === window.activeTextEditor?.document) {
                sawIdentityMatch = true;
            }
            if (Array.isArray(ev.contentChanges) && ev.contentChanges.length > 0) {
                sawContentChanges += ev.contentChanges.length;
            }
        }),
        commands.registerCommand('esmFmt.inspect', () => ({
            loadedSecret,
            envVal,
            kindVal,
            hasTsLang: allLangs.includes('typescript'),
            hasWorkspaceFolder: Boolean(workspace.getWorkspaceFolder(vscode.Uri.file(${JSON.stringify(targetFile)}))),
            matchScore: window.activeTextEditor ? languages.match({ scheme: 'file', pattern: '**/*.ts' }, window.activeTextEditor.document) : 0,
            sawIdentityMatch,
            sawContentChanges,
        }))
    );
}
`,
        'utf8'
    );

    const resolved = resolveExtensionEntrypoint(noExtExtDir, './out/ext');
    assert.ok(resolved && resolved.endsWith(path.join('out', 'ext.js')));

    const manager = new ExtensionHostManager({
        workerPath: resolveExtHostWorkerPath(),
        globalExtensionsDir: path.join(tmpRoot, 'empty-global'),
        stateFile: path.join(tmpRoot, 'state.json'),
    });

    try {
        const snap = await manager.syncWorkspace([wsDir]);
        assert.ok(snap.activeExtensions.includes('shilpitest.esm-range-fmt'), `Expected esm-range-fmt active, errors=${JSON.stringify(snap.activationErrors)}`);
        assert.ok(snap.activeExtensions.includes('shilpitest.extensionless-main'));

        // Sync initial document open + incremental edit (tests identity preservation & contentChanges diff!)
        await manager.syncDocument({
            filePath: targetFile,
            content: 'const  z=1;\n',
            languageId: 'typescript',
            isActive: true,
            eventType: 'open',
        });
        await manager.syncDocument({
            filePath: targetFile,
            content: 'const  z=1;\n// edited\n',
            languageId: 'typescript',
            isActive: true,
            eventType: 'change',
        });

        // Range formatting fallback when no whole-doc formatter registered
        const fmtEdits = await manager.formatDocument({ filePath: targetFile, tabSize: 2, insertSpaces: true });
        assert.equal(fmtEdits.length, 1);
        const formatted = applyTextEditsToString('const  z=1;\n// edited\n', fmtEdits);
        assert.equal(formatted, 'const z = 1;\n// edited\n');

        const inspectRes = await manager.executeCommand('esmFmt.inspect');
        assert.equal(inspectRes.ok, true);
        assert.equal(inspectRes.result.loadedSecret, 'secret-42');
        assert.equal(inspectRes.result.envVal, 'enabled');
        assert.equal(inspectRes.result.kindVal, 'source.fixAll.prettier');
        assert.equal(inspectRes.result.hasTsLang, true);
        assert.equal(inspectRes.result.hasWorkspaceFolder, true);
        assert.ok(inspectRes.result.matchScore > 0);
        assert.equal(inspectRes.result.sawIdentityMatch, true);
        assert.ok(inspectRes.result.sawContentChanges >= 1);

        const logs = manager.getStateSnapshot().outputChannels.find((c) => c.name === 'ESM Logger')?.text || '';
        assert.ok(logs.includes('[info] activated') && logs.includes('[warn] sample warning'));
    } finally {
        manager.dispose();
        fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});

test('Phase P.10: Real installed VS Code Prettier & Auto Rename Tag extensions activate & operate cleanly when present', async () => {
    const vscodeExtRoot = path.join(os.homedir(), '.vscode', 'extensions');
    const prettierDir = path.join(vscodeExtRoot, 'esbenp.prettier-vscode-12.4.0');
    const renameTagDir = path.join(vscodeExtRoot, 'formulahendry.auto-rename-tag-0.1.10');
    const eslintDir = path.join(vscodeExtRoot, 'dbaeumer.vscode-eslint-3.0.34');
    try {
        if (!fs.existsSync(prettierDir) || !fs.existsSync(path.join(prettierDir, 'package.json'))) {
            return;
        }
        fs.readFileSync(path.join(prettierDir, 'package.json'), 'utf8');
    } catch {
        return; // Unreadable under restricted sandbox environments
    }

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-real-ext-test-'));
    const wsDir = path.join(tmpRoot, 'ws');
    fs.mkdirSync(wsDir, { recursive: true });
    const jsFile = path.join(wsDir, 'ugly.js');
    fs.writeFileSync(jsFile, 'function  add(a,b){return   a+b}\n', 'utf8');

    const extraDirs = [prettierDir];
    if (fs.existsSync(renameTagDir)) extraDirs.push(renameTagDir);
    if (fs.existsSync(eslintDir)) extraDirs.push(eslintDir);

    const discovered = discoverRunnableExtensions({
        workspaceRoots: [wsDir],
        globalExtensionsDir: path.join(tmpRoot, 'empty-global'),
        stateFile: path.join(tmpRoot, 'state.json'),
        extraExtensionDirs: extraDirs,
    });
    assert.ok(discovered.some((e) => e.id === 'esbenp.prettier-vscode'));
    if (fs.existsSync(eslintDir)) {
        assert.ok(discovered.some((e) => e.id === 'dbaeumer.vscode-eslint'));
    }

    const manager = new ExtensionHostManager({
        workerPath: resolveExtHostWorkerPath(),
        globalExtensionsDir: path.join(tmpRoot, 'empty-global'),
        stateFile: path.join(tmpRoot, 'state.json'),
        extraExtensionDirs: [prettierDir],
    });

    try {
        const snap = await manager.syncWorkspace([wsDir]);
        assert.ok(snap.activeExtensions.includes('esbenp.prettier-vscode'), `Prettier failed: ${JSON.stringify(snap.activationErrors)}`);

        await manager.syncDocument({
            filePath: jsFile,
            content: 'function  add(a,b){return   a+b}\n',
            languageId: 'javascript',
            isActive: true,
            eventType: 'open',
        });

        const edits = await manager.formatDocument({ filePath: jsFile, tabSize: 2, insertSpaces: true });
        assert.ok(edits.length > 0, 'Expected real Prettier extension to produce formatting edits');
        const out = applyTextEditsToString('function  add(a,b){return   a+b}\n', edits);
        assert.equal(out, 'function add(a, b) {\n  return a + b;\n}\n');
    } finally {
        manager.dispose();
        fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});

test('Phase P.11: Shilpi 2 fetch-failed diagnostics, local connection recovery classification, and Groq slash-model routing', () => {
    const innerCause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:41999'), { code: 'ECONNREFUSED' });
    const fetchErr = new TypeError('fetch failed', { cause: innerCause } as any);

    const chain = extractErrorCauseChain(fetchErr);
    assert.ok(chain.codes.includes('ECONNREFUSED'));
    assert.ok(chain.summary.includes('fetch failed') && chain.summary.includes('connect ECONNREFUSED'));
    assert.equal(isLocalServerConnectionFailure(fetchErr), true);

    const formatted = formatOpencodeRunError(fetchErr, {
        serverUrl: 'http://127.0.0.1:41999',
        modelLabel: 'groq/openai/gpt-oss-120b',
        sandboxNetworkOff: false,
    });
    assert.ok(formatted.includes('ECONNREFUSED') && formatted.includes('127.0.0.1:41999'));
    assert.equal(isOpencodeFallbackWorthyError(formatted), true);

    const sandboxMsg = formatOpencodeRunError(new Error('fetch failed'), { sandboxNetworkOff: true });
    assert.ok(sandboxMsg.includes('Security Sandbox'));

    // Known Groq slash model like openai/gpt-oss-120b must route to groq instead of stripping openai/ when Groq key is set
    const routed = resolveKnownSlashProviderAlias('openai/gpt-oss-120b', undefined, { groqKey: 'gsk-test' });
    assert.deepEqual(routed, { providerID: 'groq', modelID: 'openai/gpt-oss-120b' });
    const overrideBypassed = resolveKnownSlashProviderAlias('openai/gpt-oss-120b', 'openai', { groqKey: 'gsk-test' });
    assert.equal(overrideBypassed, null);
});

test('Phase P.12: Decomposed OpencodeProcessManager / StreamBridge & CodeEditorView slice extraction integrity', () => {
    assert.equal(typeof startOpencodeStreamBridge, 'function');
    const resolved = resolveModelRef('anthropic/claude-sonnet-4-5', {
        ollamaUrl: 'http://127.0.0.1:11434',
        customServerUrl: '',
        customServerKey: '',
        customModels: '',
        anthropicKey: 'sk-ant-test',
        openaiKey: '',
        geminiKey: '',
        openrouterKey: '',
        deepseekKey: '',
        groqKey: '',
    });
    assert.deepEqual(resolved, { providerID: 'anthropic', modelID: 'claude-sonnet-4-5' });
    const merged = mergeProviderSettingsSafe(
        {
            ollamaUrl: 'http://127.0.0.1:11434',
            customServerUrl: '',
            customServerKey: '',
            customModels: '',
            anthropicKey: 'keep-me',
            openaiKey: '',
            geminiKey: '',
            openrouterKey: '',
            deepseekKey: '',
            groqKey: '',
        },
        { anthropicKey: '', openaiKey: 'sk-new' },
        false
    );
    assert.equal(merged.anthropicKey, 'keep-me');
    assert.equal(merged.openaiKey, 'sk-new');
    assert.deepEqual(parseCustomModelList('a, b\nc'), ['a', 'b', 'c']);
    const permFiles = extractFilePathsFromPermission(process.cwd(), ['*.ts'], { filePath: 'src/index.ts' });
    assert.ok(permFiles[0].endsWith(path.join('src', 'index.ts')));
    assert.equal(formatToolLabel('bash', { command: 'npm test' }), 'npm test');

    const codeEditorLines = fs.readFileSync(
        path.join(process.cwd(), 'src', 'renderer', 'src', 'components', 'CodeEditor', 'CodeEditorView.tsx'),
        'utf8'
    ).split(/\r?\n/).length;
    assert.ok(codeEditorLines < 3000, `Expected CodeEditorView.tsx < 3000 lines after decomposition, got ${codeEditorLines}`);
    for (const rel of [
        'src/renderer/src/components/CodeEditor/useWorkspaceTreeController.ts',
        'src/renderer/src/components/CodeEditor/useEditorTabsAndSplitController.ts',
        'src/renderer/src/components/CodeEditor/useAgentExecutionController.ts',
        'src/renderer/src/components/CodeEditor/useSourceControlAndTasksController.ts',
        'src/renderer/src/components/CodeEditor/useChatSessionAndModelController.ts',
        'src/renderer/src/components/CodeEditor/EditorBottomPanel.tsx',
        'src/renderer/src/components/CodeEditor/EditorSidebarPane.tsx',
        'src/renderer/src/components/CodeEditor/EditorCenterColumn.tsx',
        'src/main/ipc/OpencodeProcessManager.ts',
        'src/main/ipc/OpencodeStreamBridge.ts',
        'src/main/ipc/OpencodeHandlers.ts',
    ]) {
        assert.ok(fs.existsSync(path.join(process.cwd(), rel)), `Missing decomposed module: ${rel}`);
    }
});

test('Phase P.13: Extension context.secrets persists encrypted across ExtensionHostManager restarts via SecretVault', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-ext-secrets-'));
    const vaultDir = path.join(tmpRoot, 'vault');
    const wsDir = path.join(tmpRoot, 'ws');
    const extDir = path.join(wsDir, '.neural', 'extensions', 'secrets-ext');
    fs.mkdirSync(extDir, { recursive: true });
    fs.writeFileSync(path.join(extDir, 'package.json'), JSON.stringify({
        name: 'secrets-ext',
        publisher: 'shilpi-test',
        version: '1.0.0',
        engines: { vscode: '^1.80.0' },
        main: './extension.js',
        activationEvents: ['*'],
    }), 'utf8');
    fs.writeFileSync(path.join(extDir, 'extension.js'), `
const vscode = require('vscode');
let events = [];
exports.activate = function(context) {
    context.subscriptions.push(context.secrets.onDidChange((e) => events.push(e.key)));
    context.subscriptions.push(vscode.commands.registerCommand('secrets.put', async (k, v) => {
        await context.secrets.store(k, v);
        return { events: [...events] };
    }));
    context.subscriptions.push(vscode.commands.registerCommand('secrets.get', async (k) => {
        return await context.secrets.get(k);
    }));
    context.subscriptions.push(vscode.commands.registerCommand('secrets.del', async (k) => {
        await context.secrets.delete(k);
        return true;
    }));
};
`, 'utf8');

    const vault = new SecretVault(vaultDir, {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(Buffer.from(s, 'utf8').toString('base64'), 'utf8'),
        decryptString: (b) => Buffer.from(b.toString('utf8'), 'base64').toString('utf8'),
    });

    const mgr1 = new ExtensionHostManager({
        workerPath: resolveExtHostWorkerPath(),
        globalExtensionsDir: path.join(tmpRoot, 'empty-global'),
        stateFile: path.join(tmpRoot, 'state.json'),
        secretStore: vault,
    });
    try {
        await mgr1.syncWorkspace([wsDir]);
        const putRes = await mgr1.executeCommand('secrets.put', ['apiToken', 'shilpi-top-secret-42']);
        assert.equal(putRes.ok, true);
        assert.deepEqual(putRes.result.events, ['apiToken']);
        assert.equal(vault.getSecret('ext:shilpi-test.secrets-ext:apiToken'), 'shilpi-top-secret-42');
    } finally {
        mgr1.dispose();
    }

    // Boot a completely fresh worker process and confirm persisted secret is retrieved from SecretVault
    const mgr2 = new ExtensionHostManager({
        workerPath: resolveExtHostWorkerPath(),
        globalExtensionsDir: path.join(tmpRoot, 'empty-global'),
        stateFile: path.join(tmpRoot, 'state.json'),
        secretStore: vault,
    });
    try {
        await mgr2.syncWorkspace([wsDir]);
        const getRes = await mgr2.executeCommand('secrets.get', ['apiToken']);
        assert.equal(getRes.ok, true);
        assert.equal(getRes.result, 'shilpi-top-secret-42');
        await mgr2.executeCommand('secrets.del', ['apiToken']);
        const afterDel = await mgr2.executeCommand('secrets.get', ['apiToken']);
        assert.equal(afterDel.result, null);
    } finally {
        mgr2.dispose();
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test('Phase P.14: SemanticTokensProvider + TextMate .tmLanguage.json grammar bridges cleanly', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-ext-semantic-'));
    const wsDir = path.join(tmpRoot, 'ws');
    const extDir = path.join(wsDir, '.neural', 'extensions', 'semantic-lang-ext');
    fs.mkdirSync(path.join(extDir, 'syntaxes'), { recursive: true });
    const sampleFile = path.join(wsDir, 'query.shilpiql');
    fs.writeFileSync(sampleFile, 'FIND ServiceToken\n// trailing note\n', 'utf8');

    const grammarJson = {
        scopeName: 'source.shilpiql',
        patterns: [
            { include: '#comments' },
            { match: '\\b(FIND|WHERE|SELECT)\\b', name: 'keyword.control.shilpiql' },
            { begin: '"', end: '"', name: 'string.quoted.double.shilpiql' },
        ],
        repository: {
            comments: {
                match: '//.*$',
                name: 'comment.line.double-slash.shilpiql',
            },
        },
    };
    const langCfgJson = {
        comments: { lineComment: '//' },
        brackets: [['{', '}'], ['(', ')']],
        autoClosingPairs: [['"', '"']],
    };
    fs.writeFileSync(path.join(extDir, 'syntaxes', 'shilpiql.tmLanguage.json'), JSON.stringify(grammarJson), 'utf8');
    fs.writeFileSync(path.join(extDir, 'language-configuration.json'), JSON.stringify(langCfgJson), 'utf8');
    fs.writeFileSync(path.join(extDir, 'package.json'), JSON.stringify({
        name: 'semantic-lang-ext',
        publisher: 'shilpi-test',
        version: '1.0.0',
        engines: { vscode: '^1.80.0' },
        main: './extension.js',
        activationEvents: ['*'],
        contributes: {
            languages: [{ id: 'shilpiql', extensions: ['.shilpiql'], configuration: './language-configuration.json' }],
            grammars: [{ language: 'shilpiql', scopeName: 'source.shilpiql', path: './syntaxes/shilpiql.tmLanguage.json' }],
        },
    }), 'utf8');
    fs.writeFileSync(path.join(extDir, 'extension.js'), `
const vscode = require('vscode');
exports.activate = function(context) {
    const legend = new vscode.SemanticTokensLegend(['keyword', 'class'], ['declaration']);
    context.subscriptions.push(
        vscode.languages.registerDocumentSemanticTokensProvider({ scheme: 'file' }, {
            provideDocumentSemanticTokens(doc) {
                const b = new vscode.SemanticTokensBuilder(legend);
                b.push(0, 0, 4, 'keyword', []);
                b.push(0, 5, 12, 'class', ['declaration']);
                return b.build('v1');
            }
        }, legend)
    );
};
`, 'utf8');

    const monarch = convertTextMateGrammarToMonarch(grammarJson);
    assert.ok(Array.isArray(monarch.tokenizer.root) && monarch.tokenizer.root.length >= 3);
    assert.ok(monarch.tokenizer.tm_state_1);
    const monacoCfg = convertLanguageConfigToMonaco(langCfgJson);
    assert.equal(monacoCfg.comments?.lineComment, '//');

    const manager = new ExtensionHostManager({
        workerPath: resolveExtHostWorkerPath(),
        globalExtensionsDir: path.join(tmpRoot, 'empty-global'),
        stateFile: path.join(tmpRoot, 'state.json'),
    });
    try {
        await mgrEnsureReady();
        async function mgrEnsureReady() {
            await manager.syncWorkspace([wsDir]);
        }
        const contribs = manager.getLanguageContributions();
        assert.ok(contribs.languages.some((l) => l.id === 'shilpiql' && l.configurationJson?.comments?.lineComment === '//'));
        assert.ok(contribs.grammars.some((g) => g.language === 'shilpiql' && g.scopeName === 'source.shilpiql'));

        await manager.syncDocument({
            filePath: sampleFile,
            content: 'FIND ServiceToken\n// trailing note\n',
            languageId: 'shilpiql',
            isActive: true,
            eventType: 'open',
        });
        const sem = await manager.provideSemanticTokens({ filePath: sampleFile });
        assert.ok(sem && sem.resultId === 'v1');
        assert.deepEqual(sem.legend.tokenTypes, ['keyword', 'class']);
        assert.deepEqual(sem.data, [
            0, 0, 4, 0, 0,
            0, 5, 12, 1, 1,
        ]);
    } finally {
        manager.dispose();
        fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});

test('Phase P.15: Custom non-file FileSystemProvider schemes (memfs:/) route workspace.fs & openTextDocument', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-ext-memfs-'));
    const wsDir = path.join(tmpRoot, 'ws');
    const extDir = path.join(wsDir, '.neural', 'extensions', 'memfs-ext');
    fs.mkdirSync(extDir, { recursive: true });
    fs.writeFileSync(path.join(extDir, 'package.json'), JSON.stringify({
        name: 'memfs-ext',
        publisher: 'shilpi-test',
        version: '1.0.0',
        engines: { vscode: '^1.80.0' },
        main: './extension.js',
        activationEvents: ['*'],
    }), 'utf8');
    fs.writeFileSync(path.join(extDir, 'extension.js'), `
const vscode = require('vscode');
const files = new Map();
exports.activate = function(context) {
    const emitter = new vscode.EventEmitter();
    const provider = {
        onDidChangeFile: emitter.event,
        stat(uri) {
            if (uri.path === '/') return { type: vscode.FileType.Directory, ctime: 1, mtime: 1, size: 0 };
            if (!files.has(uri.path)) throw vscode.FileSystemError.FileNotFound(uri);
            const buf = files.get(uri.path);
            return { type: vscode.FileType.File, ctime: 1, mtime: 2, size: buf.length };
        },
        readDirectory() {
            return Array.from(files.keys()).map((k) => [k.replace(/^\\//, ''), vscode.FileType.File]);
        },
        readFile(uri) {
            if (!files.has(uri.path)) throw vscode.FileSystemError.FileNotFound(uri);
            return files.get(uri.path);
        },
        writeFile(uri, content) {
            files.set(uri.path, Buffer.from(content));
            emitter.fire([{ type: vscode.FileChangeType.Changed, uri }]);
        },
        createDirectory() {},
        delete(uri) { files.delete(uri.path); },
        rename(oldUri, newUri) {
            files.set(newUri.path, files.get(oldUri.path) || Buffer.alloc(0));
            files.delete(oldUri.path);
        },
    };
    context.subscriptions.push(vscode.workspace.registerFileSystemProvider('memfs', provider, { isCaseSensitive: true }));
    context.subscriptions.push(vscode.commands.registerCommand('memfs.openDoc', async (uriStr) => {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(uriStr));
        const rawBytes = await vscode.workspace.fs.readFile(vscode.Uri.parse(uriStr));
        return { scheme: doc.uri.scheme, path: doc.uri.path, text: doc.getText(), byteLen: rawBytes.length };
    }));
};
`, 'utf8');

    const manager = new ExtensionHostManager({
        workerPath: resolveExtHostWorkerPath(),
        globalExtensionsDir: path.join(tmpRoot, 'empty-global'),
        stateFile: path.join(tmpRoot, 'state.json'),
    });
    try {
        const snap = await manager.syncWorkspace([wsDir]);
        assert.ok(snap.fileSystemSchemes.includes('memfs'));
        await manager.writeUri('memfs:/hello.ts', 'export const n = 42;\n');
        const st = await manager.statUri('memfs:/hello.ts');
        assert.equal(st.size, 'export const n = 42;\n'.length);
        const dir = await manager.readDirectoryUri('memfs:/');
        assert.equal(dir[0][0], 'hello.ts');
        const content = await manager.readUri('memfs:/hello.ts');
        assert.equal(content, 'export const n = 42;\n');
        const docRes = await manager.executeCommand('memfs.openDoc', ['memfs:/hello.ts']);
        assert.equal(docRes.ok, true);
        assert.deepEqual(docRes.result, {
            scheme: 'memfs',
            path: '/hello.ts',
            text: 'export const n = 42;\n',
            byteLen: 21,
        });
    } finally {
        manager.dispose();
        fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});

test('Phase P.16: Remote Host Execution runs extHostWorker --stdio over NDJSON and plans SSH/Docker/WSL LSPs', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-remote-host-'));
    const wsDir = path.join(tmpRoot, 'remote-ws');
    const extDir = path.join(wsDir, '.neural', 'extensions', 'remote-ping');
    fs.mkdirSync(extDir, { recursive: true });
    fs.writeFileSync(path.join(extDir, 'package.json'), JSON.stringify({
        name: 'remote-ping',
        publisher: 'shilpi-test',
        version: '1.0.0',
        engines: { vscode: '^1.80.0' },
        main: './extension.js',
        activationEvents: ['*'],
    }), 'utf8');
    fs.writeFileSync(path.join(extDir, 'extension.js'), `
const vscode = require('vscode');
exports.activate = function(context) {
    console.log('noisy-log-on-stdout-must-go-to-stderr-in-stdio-mode');
    context.subscriptions.push(vscode.commands.registerCommand('remote.ping', () => ({ pid: process.pid, stdio: process.argv.includes('--stdio') })));
};
`, 'utf8');

    const sshSpec = buildRemoteExtHostSpawnSpec(
        { kind: 'ssh', host: 'devbox.example.com', user: 'alice', port: 2222, remoteWorkspace: '/srv/app' },
        resolveExtHostWorkerPath()
    );
    assert.equal(sshSpec.command, 'ssh');
    assert.ok(sshSpec.args.includes('-T') && sshSpec.args.includes('-p') && sshSpec.args.includes('2222') && sshSpec.args.includes('alice@devbox.example.com'));
    assert.ok(sshSpec.args[sshSpec.args.length - 1].includes('--stdio'));

    const dockerSpec = buildRemoteExtHostSpawnSpec(
        { kind: 'container', containerId: 'dev_ctr_1', remoteWorkspace: '/workspaces/repo', remoteUser: 'vscode' },
        resolveExtHostWorkerPath()
    );
    assert.equal(dockerSpec.command, 'docker');
    assert.ok(dockerSpec.args.includes('exec') && dockerSpec.args.includes('-i') && dockerSpec.args.includes('dev_ctr_1'));

    const remotePyLsp = buildRemoteLspSpawnSpec(
        { kind: 'ssh', host: 'devbox.example.com', user: 'alice', remoteWorkspace: '/srv/app' },
        'python'
    );
    assert.ok(remotePyLsp && remotePyLsp.command === 'ssh' && remotePyLsp.rootUri === 'file:///srv/app' && remotePyLsp.skipLocalCwd);
    assert.equal(
        mapLocalFilePathToRemoteUri('C:\\repo\\src\\main.py', 'C:\\repo', { kind: 'ssh', host: 'h', remoteWorkspace: '/srv/app' }),
        'file:///srv/app/src/main.py'
    );

    const lspMgr = new LspManager();
    lspMgr.setRemoteTarget('C:\\repo', { kind: 'ssh', host: 'devbox.example.com', remoteWorkspace: '/srv/app' });
    assert.equal(lspMgr.getRemoteTarget('C:\\repo')?.kind, 'ssh');

    const manager = new ExtensionHostManager({
        workerPath: resolveExtHostWorkerPath(),
        globalExtensionsDir: path.join(tmpRoot, 'empty-global'),
        stateFile: path.join(tmpRoot, 'state.json'),
    });
    try {
        const snap = await manager.connectRemoteHost({
            kind: 'local_stdio',
            workerPath: resolveExtHostWorkerPath(),
            remoteWorkspace: wsDir,
        });
        assert.equal(snap.transportMode, 'stdio');
        assert.equal(snap.status, 'running');
        await manager.refreshCatalog();
        const ping = await manager.executeCommand('remote.ping');
        assert.equal(ping.ok, true);
        assert.equal(ping.result.stdio, true);
        const disconnected = await manager.disconnectRemoteHost();
        assert.equal(disconnected.transportMode, 'ipc');
    } finally {
        manager.dispose();
        fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});

test('Phase P.17: Self-contained Python backend binary discovery & Windows Authenticode signing hook', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-selfcontained-'));
    const resDir = path.join(tmpRoot, 'resources');
    const backendDir = path.join(resDir, 'backend', 'shilpi-backend');
    fs.mkdirSync(backendDir, { recursive: true });
    const exeName = process.platform === 'win32' ? 'shilpi-backend.exe' : 'shilpi-backend';
    const fakeExe = path.join(backendDir, exeName);
    fs.writeFileSync(fakeExe, 'stub-binary', 'utf8');

    try {
        const found = resolveBundledBackendExecutable({}, null, resDir);
        assert.equal(found, fakeExe);
        const launchSpec = resolveBackendLaunchCommand({ repoRoot: null, resourcesPath: resDir, env: { ...process.env } });
        assert.ok(launchSpec && launchSpec.mode === 'bundled_binary' && launchSpec.command === fakeExe);
        assert.deepEqual(launchSpec.args, []);

        const { buildPyInstallerArgs } = await import('../scripts/bundle-python-backend.mjs');
        const pyArgs = buildPyInstallerArgs({ rootDir: tmpRoot, distDir: resDir });
        assert.ok(pyArgs.includes('PyInstaller') && pyArgs.includes('--onedir') && pyArgs.includes('shilpi-backend'));

        const signMod = await import('../scripts/sign-windows.mjs');
        const noCert = signMod.resolveSigningConfig({});
        assert.equal(noCert.configured, false);
        const thumbCfg = signMod.resolveSigningConfig({ SHILPI_CERT_THUMBPRINT: 'ABCDEF1234' });
        assert.equal(thumbCfg.mode, 'thumbprint');
        const signArgs = signMod.buildSignToolArgs('C:\\out\\Setup.exe', thumbCfg);
        assert.ok(signArgs.includes('/sha1') && signArgs.includes('ABCDEF1234') && signArgs.includes('C:\\out\\Setup.exe'));
        // Default unsigned dev build returns gracefully without throwing
        await signMod.default({ path: 'C:\\out\\Setup.exe' });

        // Zero-Node fresh-machine fallback checks
        assert.equal(isElectronNodeFallback('C:\\Apps\\electron.exe'), true);
        assert.equal(withNodeRuntimeEnv('C:\\Apps\\electron.exe', {}).ELECTRON_RUN_AS_NODE, '1');
        assert.equal(withNodeRuntimeEnv('C:\\Program Files\\nodejs\\node.exe', {}).ELECTRON_RUN_AS_NODE, undefined);
        const tsServer = resolveTsServerPath();
        assert.ok(tsServer && fs.existsSync(tsServer), `Expected tsserver.js to resolve cleanly, got ${tsServer}`);
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test('Phase P.18: Extension icons resolve locally, disabled active extensions reload cleanly, and marketplace installed state is honest', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-ext-icons-'));
    const wsDir = path.join(tmpRoot, 'ws');
    const extRoot = path.join(wsDir, '.neural', 'extensions', 'demo.icon-ext');
    const stateFile = path.join(tmpRoot, 'extensions.json');
    fs.mkdirSync(path.join(extRoot, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'secret.png'), 'outside-root', 'utf8');
    fs.writeFileSync(
        path.join(extRoot, 'assets', 'logo.svg'),
        '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"></svg>',
        'utf8'
    );
    fs.writeFileSync(
        path.join(extRoot, 'package.json'),
        JSON.stringify({
            name: 'icon-ext',
            publisher: 'demo',
            version: '1.0.0',
            icon: 'assets/logo.svg',
            main: './extension.js',
            activationEvents: ['*'],
        }),
        'utf8'
    );
    fs.writeFileSync(
        path.join(extRoot, 'extension.js'),
        `const vscode = require('vscode'); exports.activate = (ctx) => { ctx.subscriptions.push(vscode.commands.registerCommand('demo.ping', () => 'pong')); };`,
        'utf8'
    );

    const manager = new ExtensionHostManager({
        workerPath: resolveExtHostWorkerPath(),
        globalExtensionsDir: path.join(tmpRoot, 'empty-global'),
        stateFile,
    });

    try {
        const iconData = resolveLocalExtensionIconDataUrl(extRoot, 'assets/logo.svg');
        assert.ok(iconData && iconData.startsWith('data:image/svg+xml;base64,'));
        assert.equal(resolveLocalExtensionIconDataUrl(extRoot, '../../../secret.png'), undefined);
        assert.equal(resolveLocalExtensionIconDataUrl(extRoot, 'https://example.com/a.png'), 'https://example.com/a.png');
        assert.equal(findInstalledExtensionRoot('demo.icon-ext', wsDir, path.join(tmpRoot, 'empty-global')), extRoot);

        // Activate extension, then mark disabled in persisted state and reloadRuntime()
        const snap1 = await manager.syncWorkspace([wsDir]);
        assert.ok(snap1.activeExtensions.includes('demo.icon-ext'));
        fs.writeFileSync(
            stateFile,
            JSON.stringify({ 'demo.icon-ext': { installed: true, enabled: false } }),
            'utf8'
        );
        const snap2 = await manager.reloadRuntime('demo.icon-ext');
        assert.equal(snap2.activeExtensions.includes('demo.icon-ext'), false);

        // Verify extensions.ipc.ts & ExtensionsPanel.tsx icon + install truthfulness guards
        const repoDesktopDir = fs.existsSync(path.join(process.cwd(), 'src', 'main', 'ipc', 'extensions.ipc.ts'))
            ? process.cwd()
            : path.resolve(__dirname, '..');
        const ipcSrc = fs.readFileSync(path.join(repoDesktopDir, 'src/main/ipc/extensions.ipc.ts'), 'utf8');
        const panelSrc = fs.readFileSync(
            path.join(repoDesktopDir, 'src/renderer/src/components/CodeEditor/ExtensionsPanel.tsx'),
            'utf8'
        );
        assert.ok(ipcSrc.includes('triggerOpenVsxIconHydration') && ipcSrc.includes('buildExtensionsList'));
        assert.ok(ipcSrc.includes("https://open-vsx.org/api/esbenp/prettier-vscode/12.4.0/file/icon.png"));
        assert.ok(ipcSrc.includes("https://open-vsx.org/api/dbaeumer/vscode-eslint/3.0.34/file/eslint_icon.png"));
        assert.ok(ipcSrc.includes("return { success: false, error: dl.error || `Could not install ${extensionId} from Open VSX` }"));
        assert.ok(panelSrc.includes("ext.icon.startsWith('data:image/')"));
        assert.ok(panelSrc.includes("ev.type === 'extensions:iconsUpdated'"));
        assert.ok(panelSrc.includes('hostState.activationErrors'));
    } finally {
        manager.dispose();
        fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});

test('Phase P.19: Starting backend PID lock prevents duplicate backend spawns and pre-binds port exclusively', async () => {
    const { spawn } = await import('node:child_process');
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-backend-lock-'));
    const runtimeFilePath = path.join(tmpRoot, 'runtime-ports.json');
    const dummy = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], {
        stdio: 'ignore',
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    try {
        fs.writeFileSync(
            runtimeFilePath,
            JSON.stringify({
                backendHttpPort: 8123,
                pid: dummy.pid,
                status: 'starting',
                updatedAt: new Date().toISOString(),
            }),
            'utf8'
        );
        const info = readActiveBackendStartupInfo(process.env, runtimeFilePath);
        assert.ok(info && info.pid === dummy.pid && info.port === 8123);

        let spawnCount = 0;
        const detectedRoot = findPythonBackendRepoRoot([path.resolve(__dirname, '..')]);
        const res = await ensureManagedPythonBackend({
            repoRoot: detectedRoot,
            runtimeFilePath,
            probeFn: async (port) => ({ ok: false, port, latencyMs: 1 }),
            spawnFn: (() => {
                spawnCount++;
                return {} as any;
            }) as any,
        });
        assert.equal(res.alreadyRunning, true);
        assert.equal(res.started, false);
        assert.equal(res.port, 8123);
        assert.equal(res.pid, dummy.pid);
        assert.equal(spawnCount, 0);

        const backendRoot = detectedRoot || path.resolve(__dirname, '..', '..', '..', 'backend');
        const repoRoot = path.basename(backendRoot) === 'backend' ? path.dirname(backendRoot) : backendRoot;
        const apiServerSrc = fs.readFileSync(path.join(backendRoot, 'agent', 'api_server.py'), 'utf8');
        const skillLoaderSrc = fs.readFileSync(path.join(backendRoot, 'agent', 'skills', 'skill_loader.py'), 'utf8');
        const startAllBat = fs.readFileSync(path.join(repoRoot, 'start-all.bat'), 'utf8');
        assert.ok(apiServerSrc.includes('_bind_backend_socket') && apiServerSrc.includes('SO_EXCLUSIVEADDRUSE'));
        assert.ok(apiServerSrc.includes('.run(sockets=[_bound_sock])'));
        assert.ok(skillLoaderSrc.includes('inspect.isawaitable(unload_res)'));
        assert.ok(startAllBat.includes('SHILPI_NO_AUTO_BACKEND=1'));
    } finally {
        try { dummy.kill(); } catch {}
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test('Phase P.20: Safe IPC send skips disposed frames and main window hardens DevTools/renderer load & early backend lock', async () => {
    const { isWebContentsReady, safeSendToWebContents, safeSendToWindow } = await import('../src/main/utils/safeIpcSend');
    const sent: Array<{ ch: string; args: unknown[] }> = [];

    const makeWc = (opts: {
        destroyed?: boolean;
        crashed?: boolean;
        url?: string;
        hasMainFrame?: boolean;
        frameDestroyed?: boolean;
        throwOnSend?: boolean;
    }) =>
        ({
            isDestroyed: () => Boolean(opts.destroyed),
            isCrashed: () => Boolean(opts.crashed),
            getURL: () => opts.url ?? 'http://127.0.0.1:5173/',
            mainFrame: opts.hasMainFrame === false ? null : { isDestroyed: () => Boolean(opts.frameDestroyed) },
            send: (ch: string, ...args: unknown[]) => {
                if (opts.throwOnSend) {
                    throw new Error('Render frame was disposed before WebFrameMain could be accessed');
                }
                sent.push({ ch, args });
            },
        }) as any;

    // Healthy live frame
    const okWc = makeWc({});
    assert.equal(isWebContentsReady(okWc), true);
    assert.equal(safeSendToWebContents(okWc, 'agent:sync', { type: 'ok' }), true);
    assert.equal(sent.length, 1);

    // Disposed/crashed/error/devtools frames must safely return false without throwing
    assert.equal(isWebContentsReady(makeWc({ destroyed: true })), false);
    assert.equal(isWebContentsReady(makeWc({ crashed: true })), false);
    assert.equal(isWebContentsReady(makeWc({ hasMainFrame: false })), false);
    assert.equal(isWebContentsReady(makeWc({ frameDestroyed: true })), false);
    assert.equal(isWebContentsReady(makeWc({ url: 'devtools://devtools/bundled/inspector.html' })), false);
    assert.equal(isWebContentsReady(makeWc({ url: 'chrome-error://chromewebdata/' })), false);
    assert.equal(safeSendToWebContents(makeWc({ throwOnSend: true }), 'agent:sync', {}), false);
    assert.equal(safeSendToWindow({ isDestroyed: () => true, webContents: okWc } as any, 'agent:sync', {}), false);
    assert.equal(safeSendToWindow({ isDestroyed: () => false, webContents: okWc } as any, 'agent:sync', { n: 2 }), true);

    const repoDesktopDir = fs.existsSync(path.join(process.cwd(), 'src', 'main', 'index.ts'))
        ? process.cwd()
        : path.resolve(__dirname, '..');
    const repoRoot = path.resolve(repoDesktopDir, '../..');
    const mainIndexSrc = fs.readFileSync(path.join(repoDesktopDir, 'src/main/index.ts'), 'utf8');
    const viteCfgSrc = fs.readFileSync(path.join(repoDesktopDir, 'electron.vite.config.ts'), 'utf8');
    const apiServerSrc = fs.readFileSync(path.join(repoRoot, 'backend', 'agent', 'api_server.py'), 'utf8');

    assert.ok(mainIndexSrc.includes("SHILPI_OPEN_DEVTOOLS'] === '1'"));
    assert.ok(mainIndexSrc.includes('did-fail-load') && mainIndexSrc.includes('render-process-gone'));
    assert.ok(mainIndexSrc.includes('safeSendToWindow(win, \'agent:sync\', event)'));
    assert.ok(viteCfgSrc.includes('port: 5173') && !viteCfgSrc.includes("host: '127.0.0.1'"));
    const earlyLockIdx = apiServerSrc.indexOf('_EARLY_BACKEND_LOCK = (_early_sock');
    const fastapiIdx = apiServerSrc.indexOf('from fastapi import FastAPI');
    assert.ok(earlyLockIdx > 0 && fastapiIdx > earlyLockIdx);
    assert.ok(apiServerSrc.includes('_mark_runtime_port_stopped_if_owned'));
});

test('Phase P.21: LLM company icon resolver maps creators & providers and workbench disk sync protects chat history', async () => {
    const { resolveLlmCompany, resolveProviderFolderCompany } = await import(
        '../src/renderer/src/components/CodeEditor/ModelCompanyIcon'
    );
    const { hasMeaningfulChatHistory, hydrateWorkbenchStateFromDisk } = await import(
        '../src/renderer/src/components/CodeEditor/sessionPersistence'
    );

    assert.equal(resolveLlmCompany({ id: 'auto' }).id, 'auto');
    assert.equal(resolveLlmCompany({ id: 'openai/gpt-oss:120b-cloud', provider: 'openrouter' }).id, 'openai');
    assert.equal(resolveLlmCompany({ id: 'gpt-4o', provider: 'openai' }).id, 'openai');
    assert.equal(resolveLlmCompany({ id: 'claude-sonnet-4-20250514', provider: 'anthropic' }).id, 'anthropic');
    assert.equal(resolveLlmCompany({ id: 'gemini-3.8-flash', provider: 'gemini' }).id, 'google');
    assert.equal(resolveLlmCompany({ id: 'gemma-3-27b-it', provider: 'ollama' }).id, 'google');
    assert.equal(resolveLlmCompany({ id: 'qwen3-coder:480b-cloud', provider: 'ollama' }).id, 'qwen');
    assert.equal(resolveLlmCompany({ id: 'deepseek-r1:14b', provider: 'ollama' }).id, 'deepseek');
    assert.equal(resolveLlmCompany({ id: 'llama-3.3-70b-versatile', provider: 'groq' }).id, 'meta');
    assert.equal(resolveLlmCompany({ id: 'codestral-latest', provider: 'mistral' }).id, 'mistral');
    assert.equal(resolveLlmCompany({ id: 'kimi-k2.5:cloud', provider: 'ollama' }).id, 'moonshot');
    assert.equal(resolveLlmCompany({ id: 'glm-5:cloud', provider: 'ollama' }).id, 'zhipu');
    assert.equal(resolveLlmCompany({ id: 'minimax-m2:cloud', provider: 'ollama' }).id, 'minimax');
    assert.equal(resolveLlmCompany({ id: 'phi3:mini', provider: 'ollama' }).id, 'microsoft');
    assert.equal(resolveLlmCompany({ id: 'grok-3', provider: 'xai' }).id, 'xai');
    assert.equal(resolveLlmCompany({ id: 'nemotron-70b', provider: 'nvidia' }).id, 'nvidia');
    assert.equal(resolveLlmCompany({ id: 'command-r-plus', provider: 'cohere' }).id, 'cohere');

    assert.equal(resolveProviderFolderCompany('cloud:gemini').id, 'google');
    assert.equal(resolveProviderFolderCompany('cloud:ollama_cloud').id, 'ollama');
    assert.equal(resolveProviderFolderCompany('cloud:groq').id, 'groq');
    assert.equal(resolveProviderFolderCompany('cloud:openrouter').id, 'openrouter');
    assert.equal(resolveProviderFolderCompany('local:huggingface_local').id, 'huggingface');

    assert.equal(
        hasMeaningfulChatHistory([
            {
                id: 's1',
                title: 'Chat 1',
                createdAt: 1,
                updatedAt: 1,
                timeline: [{ id: 'init', role: 'assistant', timestamp: 1, content: 'Shilpi initialized.' }],
            },
        ]),
        false
    );
    assert.equal(
        hasMeaningfulChatHistory([
            {
                id: 's1',
                title: 'Chat 1',
                createdAt: 1,
                updatedAt: 2,
                timeline: [
                    { id: 'init', role: 'assistant', timestamp: 1, content: 'Shilpi initialized.' },
                    { id: 'u1', role: 'user', timestamp: 2, content: 'Refactor auth' },
                ],
            },
        ]),
        true
    );

    const store = new Map<string, string>();
    (globalThis as any).localStorage = {
        get length() {
            return store.size;
        },
        key: (idx: number) => Array.from(store.keys())[idx] ?? null,
        getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
        setItem: (k: string, v: string) => store.set(k, String(v)),
        removeItem: (k: string) => store.delete(k),
    };
    (globalThis as any).window = {
        electronAPI: {
            system: {
                loadWorkbenchState: async () => ({
                    projectPages: [{ id: 'proj-9', name: 'Test_project_3', path: 'D:\\All Projects\\Test_project_3', openFiles: [], activeFile: null }],
                    activeProjectPageId: 'proj-9',
                    chatsByKey: {
                        'neural_code_chats_path_d:/all projects/test_project_3': {
                            activeSessionId: 's-hist',
                            sessions: [
                                {
                                    id: 's-hist',
                                    title: 'Old Chat',
                                    createdAt: 1,
                                    updatedAt: 2,
                                    timeline: [
                                        { id: 'init', role: 'assistant', timestamp: 1, content: 'Shilpi initialized.' },
                                        { id: 'u1', role: 'user', timestamp: 2, content: 'Build employee CLI' },
                                    ],
                                },
                            ],
                        },
                    },
                }),
            },
        },
    };
    try {
        const res = await hydrateWorkbenchStateFromDisk(false);
        assert.equal(res.restoredPages?.length, 1);
        assert.equal(res.restoredActiveId, 'proj-9');
        assert.equal(res.backfilledChats, true);
        assert.ok(store.get('neural_code_project_pages')?.includes('Test_project_3'));
        assert.ok(store.get('neural_code_chats_path_d:/all projects/test_project_3')?.includes('Build employee CLI'));
    } finally {
        delete (globalThis as any).localStorage;
        delete (globalThis as any).window;
    }

    const repoDesktopDir = fs.existsSync(path.join(process.cwd(), 'src', 'main', 'index.ts'))
        ? process.cwd()
        : path.resolve(__dirname, '..');
    const agentPanelSrc = fs.readFileSync(
        path.join(repoDesktopDir, 'src/renderer/src/components/CodeEditor/AgentPanel.tsx'),
        'utf8'
    );
    assert.ok(agentPanelSrc.includes('ModelCompanyIcon'));
    assert.ok(agentPanelSrc.includes('resolveLlmCompany'));
});

test('Phase P.22: Groq 8k TPM tight budget, clear error note, and no premature todo completion', () => {
    const groqBudget = resolveProviderTpmBudget('groq');
    assert.equal(groqBudget.tightTpm, true);
    assert.equal(groqBudget.maxRequestTokens, 8000);
    assert.equal(groqBudget.safeInputBudget, 3800);
    assert.equal(groqBudget.openCodeToolOverheadTokens, 1750);

    const overrides = getTightTpmOpencodeOverrides();
    assert.equal(overrides.tools.apply_patch, false);
    assert.equal(overrides.tools.todoread, true);
    assert.match(String(overrides.agent.build.prompt), /never mark a step completed/i);

    const msg = formatOpencodeRunError(
        new Error("Request too large for model 'openai/gpt-oss-120b' on tokens per minute (TPM): Limit 8000, Requested 8170")
    );
    assert.match(msg, /Groq free tier 8,000 tokens\/min/i);
    assert.match(msg, /not exhausted credits/i);

    const rawTodos = [
        { id: '1', title: 'Inspect index.ts & error diagnostics', status: 'completed' as const },
        { id: '2', title: 'Fix issues in index.ts', status: 'completed' as const },
        { id: '3', title: 'Verify changes & summarize results', status: 'pending' as const },
    ];
    const guarded = sanitizeOpencodeTodosForProgress(rawTodos, false);
    assert.equal(guarded[0].status, 'in_progress');
    assert.equal(guarded[1].status, 'pending');
    assert.equal(guarded[2].status, 'pending');

    const afterWork = sanitizeOpencodeTodosForProgress(rawTodos, true);
    assert.equal(afterWork[0].status, 'completed');
    assert.equal(afterWork[1].status, 'completed');
});

test('Phase P.23: AIGlobe mounts only on Home page and agent switches do not pulse bogus working jitter', () => {
    const repoDesktopDir = fs.existsSync(path.join(process.cwd(), 'src', 'main', 'index.ts'))
        ? process.cwd()
        : path.resolve(__dirname, '..');
    const appSrc = fs.readFileSync(path.join(repoDesktopDir, 'src/renderer/src/App.tsx'), 'utf8');
    const aiStateHookSrc = fs.readFileSync(path.join(repoDesktopDir, 'src/renderer/src/hooks/useAIState.ts'), 'utf8');
    const globeSrc = fs.readFileSync(path.join(repoDesktopDir, 'src/renderer/src/components/AIGlobe.tsx'), 'utf8');

    assert.match(appSrc, /const isHomePage = activeAgent === "general" && !showDashboard && liveFeedMode === "idle"/);
    assert.match(appSrc, /\{isHomePage && \([\s\S]*?<AIGlobe/);
    assert.equal(appSrc.includes('setAiState("working")'), false);
    assert.ok(aiStateHookSrc.includes('setAiStateCallback'));
    assert.equal(globeSrc.includes('this.modeT > 1.8'), false);
});
