import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ContextEngine } from '../src/main/context/ContextEngine';
import { HooksManager } from '../src/main/hooks/HooksManager';
import { McpManager } from '../src/main/protocols/McpManager';
import { MigrationImporter } from '../src/main/services/MigrationImporter';

function makeTempDir(prefix: string): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFileTree(base: string, relPath: string, content: string): string {
    const abs = path.join(base, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf-8');
    return abs;
}

test('MigrationImporter: scans VS Code JSONC, Cursor, Claude, and Antigravity configs and applies selectively', () => {
    const root = makeTempDir('shilpi-phaseI-mig-');
    try {
        const storageDir = path.join(root, 'shilpi-data');
        const wsDir = path.join(root, 'workspace');
        const homeDir = path.join(root, 'home');
        const vscodeUserDir = path.join(root, 'vscode-user');

        fs.mkdirSync(wsDir, { recursive: true });
        fs.mkdirSync(homeDir, { recursive: true });
        fs.mkdirSync(vscodeUserDir, { recursive: true });

        // VS Code workspace JSONC settings + MCP + extensions
        writeFileTree(
            wsDir,
            '.vscode/settings.json',
            `{
                // Keep URL in string literal safe
                "editor.fontSize": 15,
                "editor.tabSize": 2,
                "editor.minimap.enabled": false,
                "editor.formatOnSave": true,
            }`
        );
        writeFileTree(
            wsDir,
            '.vscode/mcp.json',
            JSON.stringify({
                servers: {
                    vscodeDocs: { url: 'https://mcp.example.com/sse' },
                },
            })
        );
        writeFileTree(
            wsDir,
            '.vscode/extensions.json',
            JSON.stringify({ recommendations: ['esbenp.prettier-vscode', 'dbaeumer.vscode-eslint'] })
        );

        // Cursor rules & MCP
        writeFileTree(wsDir, '.cursorrules', 'Always write strict TypeScript without any-casts.');
        writeFileTree(
            wsDir,
            '.cursor/rules/ts.mdc',
            `---\nname: ts-rules\ndescription: TS conventions\nglobs: ["*.ts", "*.tsx"]\n---\nPrefer readonly interfaces.`
        );
        writeFileTree(
            wsDir,
            '.cursor/mcp.json',
            JSON.stringify({ mcpServers: { cursorGit: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-git'] } } })
        );

        // Claude CLAUDE.md + hooks + skills + .mcp.json
        writeFileTree(wsDir, 'CLAUDE.md', '# Project Guide\nRun tests before commit.');
        writeFileTree(
            wsDir,
            '.claude/settings.json',
            JSON.stringify({
                hooks: {
                    PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'echo check-bash' }] }],
                },
            })
        );
        writeFileTree(
            homeDir,
            '.claude/skills/triage/SKILL.md',
            `---\nname: triage\ndescription: Triage failures quickly\n---\nCheck logs first.`
        );

        // Antigravity global GEMINI.md + skills + mcp_config.json + workspace rule
        writeFileTree(homeDir, '.gemini/GEMINI.md', 'Global Antigravity instructions.');
        writeFileTree(
            homeDir,
            '.gemini/antigravity/skills/review/SKILL.md',
            `---\nname: agy-review\ndescription: Code review helper\n---\nCheck security edge cases.`
        );
        writeFileTree(
            homeDir,
            '.gemini/antigravity/mcp_config.json',
            JSON.stringify({ mcpServers: { agyLocal: { command: 'python', args: ['-m', 'mcp_local'] } } })
        );
        writeFileTree(wsDir, '.agent/rules/style.md', 'Keep functions cohesive.');

        const contextEngine = new ContextEngine(path.join(storageDir, 'ctx'));
        const mcpManager = new McpManager(path.join(storageDir, 'ctx'));
        const hooksManager = new HooksManager(path.join(storageDir, 'hooks'));

        const importer = new MigrationImporter({
            contextEngine,
            mcpManager,
            hooksManager,
            homeDir,
            vscodeUserDir,
        });

        const scan1 = importer.scan(wsDir);
        assert.equal(scan1.sourcesDetected.filter((s) => s.detected).length, 4);

        const byKind = new Map<string, number>();
        for (const item of scan1.items) {
            byKind.set(item.kind, (byKind.get(item.kind) || 0) + 1);
            assert.equal(item.alreadyImported, false);
        }
        assert.ok((byKind.get('rule') || 0) >= 5);
        assert.ok((byKind.get('skill') || 0) >= 2);
        assert.ok((byKind.get('mcp') || 0) >= 3);
        assert.ok((byKind.get('hook') || 0) >= 1);
        assert.ok((byKind.get('editor_settings') || 0) >= 2);

        // Select everything except one item (keep 1 skipped cleanly)
        const skippedItem = scan1.items.find((i) => i.name === 'agy-style')!;
        assert.ok(skippedItem);
        const chosenIds = scan1.items.filter((i) => i.id !== skippedItem.id).map((i) => i.id);

        const applied = importer.applyMigration({
            workspaceRoot: wsDir,
            itemIds: chosenIds,
        });
        assert.equal(applied.errors.length, 0);
        assert.equal(applied.appliedCount, chosenIds.length);
        assert.equal(applied.skippedCount, 1);

        assert.equal(applied.editorPreferences.fontSize, 15);
        assert.equal(applied.editorPreferences.tabSize, 2);
        assert.equal(applied.editorPreferences.minimap, false);
        assert.deepEqual(applied.editorPreferences.recommendedExtensions, [
            'esbenp.prettier-vscode',
            'dbaeumer.vscode-eslint',
        ]);

        const rules = contextEngine.listRules(wsDir);
        assert.ok(rules.some((r) => r.name === 'ts-rules' && r.globs.includes('*.tsx')));
        assert.ok(rules.some((r) => r.name === 'claude-project-md'));

        const skills = contextEngine.listSkills(wsDir);
        assert.ok(skills.some((s) => s.name === 'triage'));
        assert.ok(skills.some((s) => s.name === 'agy-review'));

        const mcps = mcpManager.listServers(wsDir);
        assert.ok(mcps.some((m) => m.name === 'vscodeDocs' && m.transport === 'http'));
        assert.ok(mcps.some((m) => m.name === 'cursorGit' && m.transport === 'stdio'));
        assert.ok(mcps.some((m) => m.name === 'agyLocal' && m.transport === 'stdio'));

        const hooks = hooksManager.listHooks(wsDir);
        assert.ok(hooks.some((h) => h.event === 'PreToolUse' && h.command === 'echo check-bash'));

        // Re-scan confirms imported flags update idempotently
        const scan2 = importer.scan(wsDir);
        const tsRule2 = scan2.items.find((i) => i.name === 'ts-rules')!;
        const skippedItem2 = scan2.items.find((i) => i.id === skippedItem.id)!;
        assert.equal(tsRule2.alreadyImported, true);
        assert.equal(skippedItem2.alreadyImported, false);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('Unified desktop test runner lists Phases A through I scripts on disk', () => {
    const scriptsDir = path.resolve(process.cwd(), 'scripts');
    for (const p of ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I']) {
        assert.ok(
            fs.existsSync(path.join(scriptsDir, `run-phase${p}-tests.mjs`)),
            `Missing run-phase${p}-tests.mjs`
        );
    }
    assert.ok(fs.existsSync(path.join(scriptsDir, 'run-all-tests.mjs')));
});
