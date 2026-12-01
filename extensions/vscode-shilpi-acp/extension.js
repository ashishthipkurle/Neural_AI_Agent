'use strict';

const path = require('node:path');
const { ShilpiAcpStdioClient } = require('./acpClient');

/**
 * Formats an active editor selection + instruction into an ACP prompt.
 * Kept pure so unit tests can verify selection formatting outside VS Code host.
 */
function buildSelectionInstruction(mode, filePath, languageId, selectedText, extraNote = '') {
    const label = mode === 'fix' ? 'Fix issues in' : 'Explain clearly';
    const base = `${label} the selected ${languageId || 'code'} snippet from ${filePath || 'editor'}:\n\n\`\`\`${languageId || ''}\n${selectedText}\n\`\`\``;
    return extraNote ? `${base}\n\nAdditional context: ${extraNote}` : base;
}

function activate(context) {
    // Late require so pure helper tests can load outside VS Code host without vscode module
    const vscode = require('vscode');
    const output = vscode.window.createOutputChannel('Shilpi ACP');
    let client = null;

    function getClient() {
        const cfg = vscode.workspace.getConfiguration('shilpiAcp');
        const command = cfg.get('command') || 'python';
        const args = cfg.get('args') || ['-m', 'agent.acp_server'];
        const workspaceCwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd();
        const repoRoot = String(cfg.get('agentRepoRoot') || '').trim();
        const env = {};
        if (repoRoot) {
            const sep = process.platform === 'win32' ? ';' : ':';
            env.PYTHONPATH = process.env.PYTHONPATH ? `${repoRoot}${sep}${process.env.PYTHONPATH}` : repoRoot;
        }

        if (!client) {
            client = new ShilpiAcpStdioClient({ command, args, cwd: repoRoot || workspaceCwd, env });
            client.on('update', (params) => {
                const u = params?.update;
                if (!u) return;
                if (u.sessionUpdate === 'agent_thought_chunk' && u.content?.text) {
                    output.append(`[thought] ${u.content.text}\n`);
                } else if (u.sessionUpdate === 'tool_call') {
                    output.appendLine(`[tool:start] ${u.title} (${u.kind || 'tool'})`);
                } else if (u.sessionUpdate === 'tool_call_update') {
                    output.appendLine(`[tool:${u.status}] ${u.title}`);
                } else if (u.sessionUpdate === 'agent_message_chunk' && u.content?.text) {
                    output.appendLine(u.content.text);
                }
            });
            client.on('stderr', (txt) => output.append(`[stderr] ${txt}`));
        }
        return { client, workspaceCwd };
    }

    async function runPrompt(instruction) {
        const { client: activeClient, workspaceCwd } = getClient();
        output.show(true);
        output.appendLine(`\n>>> ${instruction.split('\n')[0]}`);
        try {
            await activeClient.ensureSession(workspaceCwd);
            const result = await activeClient.prompt(instruction, { cwd: workspaceCwd });
            if (result?.text) {
                output.appendLine(`\n=== Response ===\n${result.text}`);
            }
        } catch (err) {
            vscode.window.showErrorMessage(`Shilpi ACP error: ${err.message || err}`);
        }
    }

    context.subscriptions.push(
        output,
        vscode.commands.registerCommand('shilpiAcp.ask', async () => {
            const question = await vscode.window.showInputBox({
                prompt: 'Ask Shilpi Coding Agent via ACP',
                placeHolder: 'Refactor helper, inspect error, or write tests...',
            });
            if (question && question.trim()) {
                await runPrompt(question.trim());
            }
        }),
        vscode.commands.registerCommand('shilpiAcp.explainSelection', async () => {
            const ed = vscode.window.activeTextEditor;
            if (!ed || ed.selection.isEmpty) {
                vscode.window.showInformationMessage('Select code first to explain with Shilpi.');
                return;
            }
            const rel = vscode.workspace.asRelativePath(ed.document.uri) || path.basename(ed.document.fileName);
            await runPrompt(
                buildSelectionInstruction('explain', rel, ed.document.languageId, ed.document.getText(ed.selection))
            );
        }),
        vscode.commands.registerCommand('shilpiAcp.fixSelection', async () => {
            const ed = vscode.window.activeTextEditor;
            if (!ed || ed.selection.isEmpty) {
                vscode.window.showInformationMessage('Select code first to fix with Shilpi.');
                return;
            }
            const rel = vscode.workspace.asRelativePath(ed.document.uri) || path.basename(ed.document.fileName);
            const note = await vscode.window.showInputBox({
                prompt: 'Optional fix instruction',
                placeHolder: 'Leave empty to auto-diagnose and fix',
            });
            await runPrompt(
                buildSelectionInstruction('fix', rel, ed.document.languageId, ed.document.getText(ed.selection), note || '')
            );
        }),
        vscode.commands.registerCommand('shilpiAcp.resetSession', () => {
            if (client) {
                client.dispose();
                client = null;
            }
            vscode.window.showInformationMessage('Shilpi ACP session reset.');
        }),
        { dispose: () => client && client.dispose() }
    );
}

function deactivate() {}

module.exports = { activate, deactivate, buildSelectionInstruction };
