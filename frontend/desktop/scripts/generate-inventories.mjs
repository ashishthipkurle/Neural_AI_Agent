#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentFile =
    typeof __filename !== 'undefined' ? __filename : fileURLToPath(import.meta.url);
const currentDir = path.dirname(currentFile);
const DEFAULT_ROOT = path.resolve(currentDir, '../../..');

function csvEscape(val) {
    const str = String(val ?? '');
    if (/[",\r\n]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

function toCsv(headers, rows) {
    const lines = [headers.map(csvEscape).join(',')];
    for (const row of rows) {
        lines.push(headers.map((h) => csvEscape(row[h])).join(','));
    }
    return lines.join('\n') + '\n';
}

function lineNumberAt(text, index) {
    let line = 1;
    for (let i = 0; i < index; i++) {
        if (text.charCodeAt(i) === 10) line++;
    }
    return line;
}

function walkFiles(dir, exts) {
    if (!fs.existsSync(dir)) return [];
    const results = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (['node_modules', '.git', 'dist', 'out', '__tests__'].includes(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            results.push(...walkFiles(full, exts));
        } else if (!exts || exts.some((e) => entry.name.endsWith(e))) {
            results.push(full);
        }
    }
    return results;
}

export function extractIpcInventory(rootDir = DEFAULT_ROOT) {
    const ipcDir = path.join(rootDir, 'frontend', 'desktop', 'src', 'main', 'ipc');
    const files = [
        ...walkFiles(ipcDir, ['.ts', '.js']),
        path.join(rootDir, 'frontend', 'desktop', 'src', 'main', 'index.ts'),
    ].filter((f) => fs.existsSync(f));

    const preloadPath = path.join(rootDir, 'frontend', 'desktop', 'src', 'preload', 'index.ts');
    const preloadText = fs.existsSync(preloadPath) ? fs.readFileSync(preloadPath, 'utf8') : '';

    const rows = [];
    const seen = new Set();
    const re = /ipcMain\.(handle|on)\(\s*['"]([^'"]+)['"]/g;

    for (const file of files) {
        const text = fs.readFileSync(file, 'utf8');
        const relFile = path.relative(rootDir, file).replace(/\\/g, '/');
        let match;
        while ((match = re.exec(text)) !== null) {
            const kind = match[1];
            const channel = match[2];
            const key = `${kind}:${channel}:${relFile}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const preloadExposed =
                preloadText.includes(`'${channel}'`) || preloadText.includes(`"${channel}"`);
            rows.push({
                channel,
                kind,
                source_file: relFile,
                line: lineNumberAt(text, match.index),
                preload_exposed: preloadExposed ? 'true' : 'false',
            });
        }
    }

    rows.sort((a, b) => a.channel.localeCompare(b.channel) || a.source_file.localeCompare(b.source_file));
    return rows;
}

function parseInterfaceFields(text, interfaceName) {
    const startRe = new RegExp(`export interface ${interfaceName}\\s*\\{`);
    const match = startRe.exec(text);
    if (!match) return [];
    const bodyStart = match.index + match[0].length;
    let depth = 1;
    let end = bodyStart;
    while (end < text.length && depth > 0) {
        if (text[end] === '{') depth++;
        else if (text[end] === '}') depth--;
        end++;
    }
    const body = text.slice(bodyStart, end - 1);
    const fields = [];
    const fieldRe = /^\s*([a-zA-Z0-9_]+)\??:\s*([^;{\n]+);/gm;
    let fMatch;
    while ((fMatch = fieldRe.exec(body)) !== null) {
        fields.push({ key: fMatch[1], type: fMatch[2].trim() });
    }
    return fields;
}

export function extractSettingsInventory(rootDir = DEFAULT_ROOT) {
    const rows = [];

    const secFile = path.join(rootDir, 'frontend', 'desktop', 'src', 'main', 'security', 'SecurityManager.ts');
    const secText = fs.readFileSync(secFile, 'utf8');
    for (const [iface, scope] of [
        ['SecurityPolicyConfig', 'security'],
        ['EnterpriseSsoConfig', 'enterprise.sso'],
        ['DataRetentionPolicy', 'enterprise.retention'],
    ]) {
        for (const field of parseInterfaceFields(secText, iface)) {
            rows.push({
                key: `${scope}.${field.key}`,
                type: field.type,
                scope,
                owner: 'SecurityManager',
                source_file: 'frontend/desktop/src/main/security/SecurityManager.ts',
            });
        }
    }

    const modalFile = path.join(rootDir, 'frontend', 'desktop', 'src', 'renderer', 'src', 'components', 'Settings', 'UnifiedSettingsModal.tsx');
    const modalText = fs.readFileSync(modalFile, 'utf8');
    const tabMatch = modalText.match(/export type SettingsTabId\s*=\s*([^;]+);/);
    if (tabMatch) {
        const tabs = [...tabMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
        for (const t of tabs) {
            rows.push({
                key: `settings.tab.${t}`,
                type: 'SettingsTabId',
                scope: 'ui.settings',
                owner: 'UnifiedSettingsModal',
                source_file: 'frontend/desktop/src/renderer/src/components/Settings/UnifiedSettingsModal.tsx',
            });
        }
    }

    const roleRe = /key:\s*'([^']+)'/g;
    const roleSectionMatch = modalText.match(/const ROLE_DESCRIPTIONS[^=]*=\s*\[([\s\S]*?)\];/);
    if (roleSectionMatch) {
        let rm;
        while ((rm = roleRe.exec(roleSectionMatch[1])) !== null) {
            rows.push({
                key: `llm.roles.${rm[1]}`,
                type: 'LlmRoleTarget',
                scope: 'llm.routing',
                owner: 'UnifiedLlmSettings',
                source_file: 'frontend/desktop/src/renderer/src/components/Settings/UnifiedSettingsModal.tsx',
            });
        }
    }

    for (const field of parseInterfaceFields(modalText, 'WorkspaceEditorSettingsProps')) {
        if (field.key.startsWith('on')) continue;
        rows.push({
            key: `editor.${field.key}`,
            type: field.type,
            scope: 'workspace.editor',
            owner: 'CodeEditorView',
            source_file: 'frontend/desktop/src/renderer/src/components/Settings/UnifiedSettingsModal.tsx',
        });
    }

    const llmSettingsFile = path.join(rootDir, 'frontend', 'desktop', 'src', 'renderer', 'src', 'lib', 'llmSettings.ts');
    if (fs.existsSync(llmSettingsFile)) {
        const llmSettingsText = fs.readFileSync(llmSettingsFile, 'utf8');
        for (const field of parseInterfaceFields(llmSettingsText, 'PromptCachingSettings')) {
            rows.push({
                key: `prompt_caching.${field.key}`,
                type: field.type,
                scope: 'prompt_caching',
                owner: 'UnifiedSettingsModal',
                source_file: 'frontend/desktop/src/renderer/src/lib/llmSettings.ts',
            });
        }
    }

    const prefsFile = path.join(rootDir, 'frontend', 'desktop', 'src', 'renderer', 'src', 'lib', 'workbenchPrefs.ts');
    if (fs.existsSync(prefsFile)) {
        const prefsText = fs.readFileSync(prefsFile, 'utf8');
        for (const [iface, scope] of [
            ['IdeProfileSettings', 'workbench.profile'],
            ['AccessibilityPrefs', 'workbench.accessibility'],
        ]) {
            for (const field of parseInterfaceFields(prefsText, iface)) {
                rows.push({
                    key: `${scope}.${field.key}`,
                    type: field.type,
                    scope,
                    owner: 'workbenchPrefs',
                    source_file: 'frontend/desktop/src/renderer/src/lib/workbenchPrefs.ts',
                });
            }
        }
    }

    const vscodeExtPkg = path.join(rootDir, 'tools', 'extensions', 'vscode-shilpi-acp', 'package.json');
    if (fs.existsSync(vscodeExtPkg)) {
        const pkg = JSON.parse(fs.readFileSync(vscodeExtPkg, 'utf8'));
        const props = pkg?.contributes?.configuration?.properties || {};
        for (const [k, v] of Object.entries(props)) {
            rows.push({
                key: k,
                type: String(v.type || 'string'),
                scope: 'extension.vscode-shilpi-acp',
                owner: 'vscode-shilpi-acp',
                source_file: 'tools/extensions/vscode-shilpi-acp/package.json',
            });
        }
    }

    rows.sort((a, b) => a.key.localeCompare(b.key));
    return rows;
}

export function extractCommandsInventory(rootDir = DEFAULT_ROOT) {
    const rows = [];
    const seen = new Set();
    const pushCmd = (item) => {
        const k = `${item.source}:${item.id}`;
        if (seen.has(k)) return;
        seen.add(k);
        rows.push(item);
    };

    const editorPath = path.join(rootDir, 'frontend', 'desktop', 'src', 'renderer', 'src', 'components', 'CodeEditor', 'CodeEditorView.tsx');
    const editorText = fs.readFileSync(editorPath, 'utf8');
    const commandsHookPath = path.join(rootDir, 'frontend', 'desktop', 'src', 'renderer', 'src', 'components', 'CodeEditor', 'useWorkbenchCommands.ts');
    const commandsHookText = fs.existsSync(commandsHookPath) ? fs.readFileSync(commandsHookPath, 'utf8') : '';

    for (const [srcLabel, srcText] of [
        ['frontend/desktop/src/renderer/src/components/CodeEditor/useWorkbenchCommands.ts', commandsHookText],
        ['frontend/desktop/src/renderer/src/components/CodeEditor/CodeEditorView.tsx', editorText],
    ]) {
        const palStart = srcText.indexOf('const baseCmds: PaletteCommand[]');
        const markerEnd =
            srcText.indexOf('Contributed commands from active extensions', palStart) >= 0
                ? srcText.indexOf('Contributed commands from active extensions', palStart)
                : srcText.indexOf('const seenExtCmds =', palStart);
        if (palStart >= 0 && markerEnd > palStart) {
            const block = srcText.slice(palStart, markerEnd);
            const cmdRe = /id:\s*'([^']+)'[\s\S]{0,160}?title:\s*'([^']+)'[\s\S]{0,160}?category:\s*'([^']+)'(?:[\s\S]{0,120}?shortcut:\s*'([^']+)')?/g;
            let m;
            while ((m = cmdRe.exec(block)) !== null) {
                pushCmd({
                    id: m[1],
                    title: m[2],
                    category: m[3],
                    shortcut: m[4] || '',
                    source: 'command_palette',
                    source_file: srcLabel,
                });
            }
        }
    }

    const tabsCtrlPath = path.join(rootDir, 'frontend', 'desktop', 'src', 'renderer', 'src', 'components', 'CodeEditor', 'useEditorTabsAndSplitController.ts');
    const tabsCtrlText = fs.existsSync(tabsCtrlPath) ? fs.readFileSync(tabsCtrlPath, 'utf8') : '';
    const actionRe = /editor\.addAction\(\{\s*id:\s*'([^']+)',\s*label:\s*'([^']+)'/g;
    for (const [srcLabel, srcText] of [
        ['frontend/desktop/src/renderer/src/components/CodeEditor/CodeEditorView.tsx', editorText],
        ['frontend/desktop/src/renderer/src/components/CodeEditor/useEditorTabsAndSplitController.ts', tabsCtrlText],
    ]) {
        actionRe.lastIndex = 0;
        let am;
        while ((am = actionRe.exec(srcText)) !== null) {
            pushCmd({
                id: am[1],
                title: am[2],
                category: 'Editor Context Action',
                shortcut: '',
                source: 'monaco_action',
                source_file: srcLabel,
            });
        }
    }

    const slashPath = path.join(rootDir, 'frontend', 'desktop', 'src', 'renderer', 'src', 'components', 'CodeEditor', 'mentionSlashTypes.ts');
    const slashText = fs.readFileSync(slashPath, 'utf8');
    const slashRe = /command:\s*'(\/[^']+)',\s*label:\s*'([^']+)',\s*description:\s*'([^']+)'/g;
    let sm;
    while ((sm = slashRe.exec(slashText)) !== null) {
        pushCmd({
            id: sm[1],
            title: sm[2],
            category: 'Composer Slash Command',
            shortcut: '',
            source: 'slash_command',
            source_file: 'frontend/desktop/src/renderer/src/components/CodeEditor/mentionSlashTypes.ts',
        });
    }

    const extPkgPath = path.join(rootDir, 'tools', 'extensions', 'vscode-shilpi-acp', 'package.json');
    if (fs.existsSync(extPkgPath)) {
        const extPkg = JSON.parse(fs.readFileSync(extPkgPath, 'utf8'));
        for (const cmd of extPkg?.contributes?.commands || []) {
            pushCmd({
                id: cmd.command,
                title: cmd.title,
                category: cmd.category || 'Shilpi',
                shortcut: '',
                source: 'vscode_extension',
                source_file: 'tools/extensions/vscode-shilpi-acp/package.json',
            });
        }
    }

    const cliPath = path.join(rootDir, 'tools', 'cli', 'shilpi.mjs');
    if (fs.existsSync(cliPath)) {
        for (const sub of ['shilpi (REPL)', 'shilpi -p', 'shilpi status', 'shilpi models', 'shilpi pair', 'shilpi approve', 'shilpi --acp']) {
            pushCmd({
                id: sub,
                title: sub,
                category: 'CLI',
                shortcut: '',
                source: 'cli',
                source_file: 'tools/cli/shilpi.mjs',
            });
        }
    }

    rows.sort((a, b) => a.source.localeCompare(b.source) || a.id.localeCompare(b.id));
    return rows;
}

export function extractUiInventory(rootDir = DEFAULT_ROOT) {
    const compRoot = path.join(rootDir, 'frontend', 'desktop', 'src', 'renderer', 'src', 'components');
    const files = walkFiles(compRoot, ['.tsx', '.ts']).filter(
        (f) => !f.includes('__tests__')
    );

    const groups = new Map();
    for (const file of files) {
        const rel = path.relative(compRoot, file).replace(/\\/g, '/');
        const top = rel.includes('/') ? rel.split('/')[0] : 'Root';
        if (!groups.has(top)) groups.set(top, []);
        groups.get(top).push(rel);
    }

    const sortedGroups = [...groups.keys()].sort();
    const lines = [
        '# Shilpi UI Component Inventory',
        '',
        'Auto-generated from `frontend/desktop/src/renderer/src/components/`. Do not hand-edit.',
        '',
        `Total UI component/module files: **${files.length}** across **${sortedGroups.length}** surface groups.`,
        '',
    ];

    for (const group of sortedGroups) {
        const items = groups.get(group).sort();
        lines.push(`## ${group} (${items.length})`, '');
        for (const item of items) {
            lines.push(`- \`${item}\``);
        }
        lines.push('');
    }
    return { markdown: lines.join('\n'), totalFiles: files.length, groupCount: sortedGroups.length };
}

export function extractContributionsInventory(rootDir = DEFAULT_ROOT) {
    const rows = [];
    const seen = new Set();
    const pushContrib = (row) => {
        const key = `${row.source}:${row.kind}:${row.id}`;
        if (!row.id || seen.has(key)) return;
        seen.add(key);
        rows.push(row);
    };

    // 1. Parse package.json `contributes` from every extension directory under tools/extensions/
    const extRoot = path.join(rootDir, 'tools', 'extensions');
    if (fs.existsSync(extRoot)) {
        for (const entry of fs.readdirSync(extRoot, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const pkgPath = path.join(extRoot, entry.name, 'package.json');
            if (!fs.existsSync(pkgPath)) continue;
            const relFile = path.relative(rootDir, pkgPath).replace(/\\/g, '/');
            const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
            const contributes = pkg?.contributes || {};
            const sourceId = pkg.publisher ? `${pkg.publisher}.${pkg.name}` : entry.name;

            for (const kind of ['commands', 'languages', 'grammars', 'themes', 'iconThemes', 'snippets', 'debuggers', 'walkthroughs']) {
                const list = contributes[kind];
                if (!Array.isArray(list)) continue;
                for (const item of list) {
                    const id = item.command || item.id || item.scopeName || item.type || item.label || item.path || '';
                    const label = item.title || item.label || item.name || item.language || String(id);
                    pushContrib({
                        source: sourceId,
                        kind,
                        id: String(id),
                        label: String(label),
                        detail: item.category || item.uiTheme || item.path || '',
                        source_file: relFile,
                    });
                }
            }

            if (contributes.views && typeof contributes.views === 'object') {
                for (const [containerId, viewList] of Object.entries(contributes.views)) {
                    for (const v of Array.isArray(viewList) ? viewList : []) {
                        pushContrib({
                            source: sourceId,
                            kind: 'views',
                            id: String(v.id || v.name || containerId),
                            label: String(v.name || v.id || ''),
                            detail: containerId,
                            source_file: relFile,
                        });
                    }
                }
            }

            if (contributes.menus && typeof contributes.menus === 'object') {
                for (const [menuId, entries] of Object.entries(contributes.menus)) {
                    for (const m of Array.isArray(entries) ? entries : []) {
                        pushContrib({
                            source: sourceId,
                            kind: 'menus',
                            id: `${menuId}:${m.command || ''}`,
                            label: String(m.command || ''),
                            detail: String(m.when || ''),
                            source_file: relFile,
                        });
                    }
                }
            }

            const cfgProps = contributes.configuration?.properties;
            if (cfgProps && typeof cfgProps === 'object') {
                for (const [propKey, propMeta] of Object.entries(cfgProps)) {
                    pushContrib({
                        source: sourceId,
                        kind: 'configuration',
                        id: propKey,
                        label: String(propMeta?.type || 'string'),
                        detail: String(propMeta?.description || ''),
                        source_file: relFile,
                    });
                }
            }
        }
    }

    // 2. Built-in Monaco Themes & Language Completions
    const themesPath = path.join(rootDir, 'frontend', 'desktop', 'src', 'renderer', 'src', 'theme', 'monacoThemes.ts');
    if (fs.existsSync(themesPath)) {
        const themeText = fs.readFileSync(themesPath, 'utf8');
        const re = /export const ([A-Z0-9_]+_MONACO_THEME)\b[\s\S]{0,120}?base:\s*'([^']+)'/g;
        let tm;
        while ((tm = re.exec(themeText)) !== null) {
            pushContrib({
                source: 'shilpi.builtin',
                kind: 'themes',
                id: tm[1],
                label: tm[1].replace(/_MONACO_THEME$/, '').replace(/_/g, ' '),
                detail: `base:${tm[2]}`,
                source_file: 'frontend/desktop/src/renderer/src/theme/monacoThemes.ts',
            });
        }
    }

    const langPath = path.join(rootDir, 'frontend', 'desktop', 'src', 'renderer', 'src', 'components', 'CodeEditor', 'registerLanguageCompletions.ts');
    if (fs.existsSync(langPath)) {
        const langText = fs.readFileSync(langPath, 'utf8');
        const re = /registerCompletionItemProvider\(\s*'([^']+)'/g;
        let lm;
        while ((lm = re.exec(langText)) !== null) {
            pushContrib({
                source: 'shilpi.builtin',
                kind: 'languages',
                id: lm[1],
                label: lm[1],
                detail: 'monaco-completion-provider',
                source_file: 'frontend/desktop/src/renderer/src/components/CodeEditor/registerLanguageCompletions.ts',
            });
        }
    }

    // 3. Built-in DAP Debuggers
    for (const dbg of [
        { id: 'node', label: 'Node.js Inspector DAP', detail: 'javascript,typescript' },
        { id: 'python', label: 'Python debugpy DAP', detail: 'python' },
    ]) {
        pushContrib({
            source: 'shilpi.builtin',
            kind: 'debuggers',
            id: dbg.id,
            label: dbg.label,
            detail: dbg.detail,
            source_file: 'frontend/desktop/src/main/dap/DapManager.ts',
        });
    }

    rows.sort((a, b) => a.source.localeCompare(b.source) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
    return rows;
}

export function buildParityMarkdown({ ipcRows, settingRows, commandRows, contributionRows = [], uiSummary, rootDir = DEFAULT_ROOT }) {
    const testDir = path.join(rootDir, 'frontend', 'desktop', 'tests');
    const testFiles = fs.existsSync(testDir)
        ? fs.readdirSync(testDir).filter((f) => /^phase[A-Z]\.test\.ts$/i.test(f)).sort()
        : [];

    const exposedCount = ipcRows.filter((r) => r.preload_exposed === 'true').length;

    const phaseMatrix = [
        ['0', 'Environment Bootstrap & Clean Setup', 'Complete', '`scripts/bootstrap.sh`, `scripts/bootstrap.ps1`', '`phaseK.test.ts`'],
        ['1', 'Inventories & Core IDE Features (LSP, DAP, Testing, Notebooks, Profiles, Keybindings, Shell Integration)', 'Complete', '`generate-inventories.mjs`, `LspManager.ts`, `DapManager.ts`, `testing.ipc.ts`, `workspace.ipc.ts`, `remoteWorkspace.ts`, `NotebookEditor.tsx`, `workbenchPrefs.ts`, `terminalShellIntegration.ts`', '`phaseA.test.ts`, `phaseK.test.ts`, `phaseL.test.ts`, `phaseM.test.ts`, `phaseO.test.ts`'],
        ['2', 'Open VSX Marketplace, VSIX Sideloading & Extension Themes', 'Complete', '`extensions.ipc.ts` (`sideloadVsixPackage`), `ExtensionsPanel.tsx`, `monacoThemes.ts`', '`phaseK.test.ts`, `phaseL.test.ts`'],
        ['3', 'Open Alternatives Documentation', 'Complete', '`docs/DECISIONS.md`', '`phaseK.test.ts`'],
        ['4', 'Shared Agent Daemon & Multi-Provider LLM', 'Complete', '`backend/agent/api_server.py`, `backend/agent/acp_server.py`, `llmSettings.ts`', '`phaseC.test.ts`, `phaseH.test.ts`'],
        ['5', 'ACP Client + MCP Servers', 'Complete', '`McpManager.ts`, `AcpManager.ts`, `ProtocolsContextTabs.tsx`', '`phaseC.test.ts`'],
        ['6', 'Editor UX: Diffs, @Mentions, Code Actions, Checkpoints, Search & Fork', 'Complete', '`AgentPanel.tsx`, `CodeEditorView.tsx`, `CheckpointUI.tsx`, `mentionSlashTypes.ts`, `forkChatSession`', '`phaseB.test.ts`, `phaseL.test.ts`'],
        ['7', 'Inline Intelligence (FIM Debounce/Cache/Cancel, Ctrl+K Edit, Next Edit)', 'Complete', '`inlineCompletionEngine.ts`, `InlineCompletionProvider.tsx`, `InlineEditWidget.tsx`, `NextEditPanel.tsx`', '`phaseB.test.ts`, `phaseL.test.ts`'],
        ['8', 'Context Engine: Rules, Skills, Knowledge', 'Complete', '`ContextEngine.ts`, `protocolsAndContext.ipc.ts`', '`phaseC.test.ts`'],
        ['9', 'Planning Mode, Artifacts & Inline Comments', 'Complete', '`ArtifactManager.ts`, `ArtifactViewerModal.tsx`, `PlanPanel.tsx`', '`phaseD.test.ts`'],
        ['10', 'Permissions, Vault, Sandbox & Injection Guard', 'Complete', '`SecurityManager.ts`, `SecretVault.ts`, `prompt_guard.py`, `SecurityTab.tsx`', '`phaseE.test.ts`'],
        ['11', 'Parallel Subagents, Manager View & Git Worktrees', 'Complete', '`git.ipc.ts`, `AgentManagerModal.tsx`', '`phaseE.test.ts`'],
        ['12', 'Browser Subagent & Authenticated Browser MCP', 'Complete', '`BrowserController.ts`, `CdpBrowserClient.ts`, `BrowserMcpServer.ts`, `BrowserPane.tsx`', '`phaseF.test.ts`'],
        ['13', 'Recurring Scheduling & Voice Pipeline', 'Complete', '`AgentScheduler.ts`, `AutomationTab.tsx`, `VoiceOverlay.tsx`', '`phaseG.test.ts`'],
        ['14', 'Standalone CLI, SDKs & External Editor ACP Extension', 'Complete', '`tools/cli/shilpi.mjs`, `backend/agent/cli.py`, `shilpi_sdk.py`, `shilpiSdk.ts`, `tools/extensions/vscode-shilpi-acp/`', '`phaseH.test.ts`, `phaseK.test.ts`'],
        ['15', 'Standalone Agent & Dashboard Views', 'Complete', '`Dashboard/*`, `AgentChatView.tsx`, `AgentManagerModal.tsx` (integrated inside Shilpi app)', '`phaseE.test.ts`'],
        ['16', 'Remote Control Server, Device Pairing, WSL/SSH & Dev Containers', 'Complete', '`RemoteControlServer.ts`, `RemoteControlTab.tsx`, `remoteWorkspace.ts`, `workspace.ipc.ts`', '`phaseH.test.ts`, `phaseM.test.ts`'],
        ['17', 'Lifecycle Hooks, Ed25519 Signed Plugins & MCP Registry', 'Complete', '`HooksManager.ts`, `PluginsManager.ts`, `PluginsRegistryTab.tsx`', '`phaseG.test.ts`'],
        ['18', 'Enterprise Governance (Managed Policy, SSO, Audit Export, Retention)', 'Complete', '`SecurityManager.ts`, `security.ipc.ts`, `SecurityTab.tsx`', '`phaseK.test.ts`'],
        ['19', 'Dedicated Settings UI & Config/Keybindings/Extension Importer', 'Complete', '`UnifiedSettingsModal.tsx`, `MigrationImporter.ts`, `MigrateTab.tsx`', '`phaseI.test.ts`, `phaseO.test.ts`'],
        ['20', 'Cross-Platform Packaging, Launchers & CI Matrix', 'Complete', '`.github/workflows/ci-release.yml`, `launch-electron.mjs`, `force-restart.bat`, `start-all.bat`', '`phaseJ.test.ts`, `phaseK.test.ts`'],
        ['21', 'Automated Inventories, E2E Budget & Maintenance Rebase Routine', 'Complete', '`generate-inventories.mjs`, `scripts/rebase-upstream.sh`, `run-all-tests.mjs`, `deepLinkAndUpdates.ts`, `tokenCostTracker.ts`, `phaseK.test.ts`, `phaseL.test.ts`, `phaseN.test.ts`', '`phaseK.test.ts`, `phaseL.test.ts`, `phaseN.test.ts`'],
    ];

    const lines = [
        '# Shilpi Completeness & Parity Matrix',
        '',
        'Auto-generated by `frontend/desktop/scripts/generate-inventories.mjs`. Verification fails (`--verify`) if source code drifts from these inventories.',
        '',
        '## Live Extracted Inventory Summary',
        '',
        '| Inventory | File | Count | Notes |',
        '| --- | --- | --- | --- |',
        `| IPC Channels | [IPC_INVENTORY.csv](IPC_INVENTORY.csv) | ${ipcRows.length} | ${exposedCount} exposed via \`preload/index.ts\` |`,
        `| Settings Keys | [SETTINGS_INVENTORY.csv](SETTINGS_INVENTORY.csv) | ${settingRows.length} | Security, Enterprise SSO, Retention, UI tabs, LLM roles, Editor & ACP settings |`,
        `| Commands & Actions | [COMMANDS_INVENTORY.csv](COMMANDS_INVENTORY.csv) | ${commandRows.length} | Command Palette, Monaco context actions, \`/slash\` commands, VS Code ACP extension, CLI |`,
        `| Extension Contributions | [CONTRIBUTIONS_INVENTORY.csv](CONTRIBUTIONS_INVENTORY.csv) | ${contributionRows.length} | Languages, themes, debuggers, menus, commands & config from extensions/built-ins |`,
        `| UI Modules | [UI_INVENTORY.md](UI_INVENTORY.md) | ${uiSummary.totalFiles} | Spanning ${uiSummary.groupCount} UI surface groups |`,
        `| Verification Suites | \`frontend/desktop/tests/phase*.test.ts\` | ${testFiles.length} | ${testFiles.map((f) => `\`${f}\``).join(', ')} |`,
        '',
        '## Master Prompt Parity Status (Phases 0–21)',
        '',
        '| Phase | Scope | Status | Primary Implementation | Verification |',
        '| --- | --- | --- | --- | --- |',
        ...phaseMatrix.map(([p, s, st, imp, ver]) => `| **${p}** | ${s} | ${st} | ${imp} | ${ver} |`),
        '',
        '## Intentional Architectural Differences',
        '',
        '- **Native Shilpi Electron/React Workbench (No Visual Redesign)**: Implemented full VS Code / Antigravity capabilities directly inside Shilpi\'s existing Electron + React + Monaco architecture rather than replacing Shilpi\'s UI chrome with raw Code-OSS.',
        '- **Hybrid Local Python + Electron Architecture**: Coding loops, RAG/FAISS, voice, and ACP live in the local Python daemon (`backend/agent/api_server.py`, `backend/agent/acp_server.py`) while desktop subsystems (`SecurityManager`, `BrowserController`, `LspManager`, `DapManager`, `RemoteControlServer`, `AgentScheduler`) run cleanly in the Electron main process behind context-isolated preload bridges.',
        '',
        '## Known Non-Goals',
        '',
        '- Microsoft Visual Studio Marketplace access and Microsoft-proprietary extensions (replaced with Open VSX + local `.vsix` sideloading).',
        '- GitHub Copilot / Google-hosted Antigravity proprietary backend services, telemetry, and Settings Sync servers (replaced with local Ollama, BYOK Cloud APIs, MCP/ACP, and file-based config migration).',
        '- Copying proprietary code, prompts, trademarks, or branding.',
        '',
    ];

    return lines.join('\n');
}

export function generateAllInventories(rootDir = DEFAULT_ROOT, { verify = false } = {}) {
    const docsDir = path.join(rootDir, 'docs');
    fs.mkdirSync(docsDir, { recursive: true });

    const ipcRows = extractIpcInventory(rootDir);
    const settingRows = extractSettingsInventory(rootDir);
    const commandRows = extractCommandsInventory(rootDir);
    const contributionRows = extractContributionsInventory(rootDir);
    const uiSummary = extractUiInventory(rootDir);
    const parityMd = buildParityMarkdown({
        ipcRows,
        settingRows,
        commandRows,
        contributionRows,
        uiSummary,
        rootDir,
    });

    const outputs = new Map([
        [path.join(docsDir, 'IPC_INVENTORY.csv'), toCsv(['channel', 'kind', 'source_file', 'line', 'preload_exposed'], ipcRows)],
        [path.join(docsDir, 'SETTINGS_INVENTORY.csv'), toCsv(['key', 'type', 'scope', 'owner', 'source_file'], settingRows)],
        [path.join(docsDir, 'COMMANDS_INVENTORY.csv'), toCsv(['id', 'title', 'category', 'shortcut', 'source', 'source_file'], commandRows)],
        [path.join(docsDir, 'CONTRIBUTIONS_INVENTORY.csv'), toCsv(['source', 'kind', 'id', 'label', 'detail', 'source_file'], contributionRows)],
        [path.join(docsDir, 'UI_INVENTORY.md'), uiSummary.markdown],
        [path.join(docsDir, 'PARITY.md'), parityMd],
    ]);

    const drifted = [];
    for (const [filePath, expectedContent] of outputs.entries()) {
        if (verify) {
            const current = fs.existsSync(filePath)
                ? fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n')
                : null;
            if (current !== expectedContent) {
                drifted.push(path.relative(rootDir, filePath).replace(/\\/g, '/'));
            }
        } else {
            fs.writeFileSync(filePath, expectedContent, 'utf8');
        }
    }

    return {
        ok: drifted.length === 0,
        drifted,
        counts: {
            ipc: ipcRows.length,
            settings: settingRows.length,
            commands: commandRows.length,
            contributions: contributionRows.length,
            uiFiles: uiSummary.totalFiles,
        },
    };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(currentFile)) {
    const verify = process.argv.includes('--verify');
    const result = generateAllInventories(DEFAULT_ROOT, { verify });
    if (verify) {
        if (!result.ok) {
            console.error('Inventory verification FAILED. Out-of-date files:', result.drifted.join(', '));
            process.exit(1);
        }
        console.log('Inventory verification OK:', JSON.stringify(result.counts));
    } else {
        console.log('Generated inventories successfully:', JSON.stringify(result.counts));
    }
}
