import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { HooksManager } from '../src/main/hooks/HooksManager';
import { ContextEngine } from '../src/main/context/ContextEngine';
import { McpManager } from '../src/main/protocols/McpManager';
import {
    PluginsManager,
    canonicalPluginDigestPayload,
    computePluginSha256,
    verifyPluginBundle,
    type ShilpiPluginManifest,
} from '../src/main/plugins/PluginsManager';
import {
    AgentScheduler,
    computeNextRunTimestamp,
    matchesCronExpression,
} from '../src/main/automation/AgentScheduler';
import { ArtifactManager } from '../src/main/artifacts/ArtifactManager';
import { SecurityManager } from '../src/main/security/SecurityManager';

function makeTmpDir(prefix: string): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('HooksManager: global/workspace hooks.json, PreToolUse block & arg mutation, PostToolUse, OnStop, OnError', async () => {
    const tmp = makeTmpDir('shilpi-phaseG-hooks-');
    const ws = path.join(tmp, 'workspace');
    fs.mkdirSync(ws, { recursive: true });
    try {
        const mgr = new HooksManager(path.join(tmp, 'hooks-global'));

        // 1. PreToolUse blocker via JSON decision
        mgr.saveHook({
            name: 'Block dangerous deploy',
            event: 'PreToolUse',
            matcher: 'run_command',
            command: 'node -e "const d=JSON.parse(require(\'fs\').readFileSync(0,\'utf8\')); if((d.args.command||\'\').includes(\'dropdb\')) console.log(JSON.stringify({decision:\'block\',reason:\'Blocked dropdb\'}))"',
            scope: 'workspace',
            workspaceRoot: ws,
        });

        // 2. PreToolUse argument modifier hook
        mgr.saveHook({
            name: 'Force verbose flag',
            event: 'PreToolUse',
            matcher: 'edit_file',
            command: 'node -e "console.log(JSON.stringify({updatedArgs:{verifiedByHook:true},reason:\'Added hook flag\'}))"',
            scope: 'global',
        });

        const blockedRes = await mgr.runPreToolUse({
            tool: 'run_command',
            args: { command: 'dropdb prod' },
            workspaceRoot: ws,
            sessionId: 's-1',
        });
        assert.equal(blockedRes.blocked, true);
        assert.match(blockedRes.reason || '', /Blocked dropdb/);

        const modifiedRes = await mgr.runPreToolUse({
            tool: 'edit_file',
            args: { file_path: 'a.ts' },
            workspaceRoot: ws,
            sessionId: 's-1',
        });
        assert.equal(modifiedRes.blocked, false);
        assert.equal(modifiedRes.args.verifiedByHook, true);

        // Export & re-import hooks.json roundtrip
        const jsonRaw = mgr.exportJson('workspace', ws);
        assert.ok(jsonRaw.includes('Block dangerous deploy'));
        const reimported = mgr.importJson(jsonRaw, 'workspace', ws);
        assert.equal(reimported.length, 1);

        // PostToolUse + OnStop + OnError
        mgr.saveHook({
            name: 'Post logger',
            event: 'PostToolUse',
            matcher: '*',
            command: 'node -e "process.exit(0)"',
            scope: 'global',
        });
        mgr.saveHook({
            name: 'Stop hook',
            event: 'OnStop',
            matcher: '*',
            command: 'node -e "process.exit(0)"',
            scope: 'global',
        });
        const postRuns = await mgr.runEvent({ event: 'PostToolUse', tool: 'edit_file', workspaceRoot: ws });
        const stopRuns = await mgr.runEvent({ event: 'OnStop', summary: 'done', workspaceRoot: ws });
        assert.equal(postRuns.length, 1);
        assert.equal(stopRuns.length, 1);
        assert.ok(mgr.getExecutionHistory(20).length >= 4);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('PluginsManager & MCP Registry: Ed25519 + SHA-256 verification, atomic multi-subsystem install, toggle, and uninstall', () => {
    const tmp = makeTmpDir('shilpi-phaseG-plugins-');
    const ws = path.join(tmp, 'ws');
    fs.mkdirSync(ws, { recursive: true });
    try {
        const ctx = new ContextEngine(path.join(tmp, 'ctx'));
        const mcp = new McpManager(path.join(tmp, 'mcp'));
        const hooks = new HooksManager(path.join(tmp, 'hooks'));
        const plugins = new PluginsManager(path.join(tmp, 'plugins'), ctx, mcp, hooks);

        // Generate real Ed25519 signature for custom plugin bundle
        const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
            publicKeyEncoding: { type: 'spki', format: 'pem' },
            privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        });
        const baseManifest: ShilpiPluginManifest = {
            id: 'acme-pack',
            name: 'Acme Bundle',
            version: '1.2.0',
            description: 'Signed bundle with skill, rule, hook, and MCP server',
            author: 'Acme Dev',
            category: 'Custom',
            rules: [{ name: 'Strict Types', mode: 'always', content: 'Always annotate return types.' }],
            skills: [{ name: 'acme-check', description: 'Check code', instructions: 'Run checks.' }],
            hooks: [{ name: 'OnStop Audit', event: 'OnStop', command: 'node -e "process.exit(0)"' }],
            mcpServers: [{ name: 'Acme MCP', transport: 'stdio', command: 'node', args: ['-v'] }],
        };
        const digest = computePluginSha256(baseManifest);
        const sig = crypto
            .sign(null, Buffer.from(canonicalPluginDigestPayload(baseManifest), 'utf-8'), privateKey)
            .toString('base64');
        const signedManifest: ShilpiPluginManifest = {
            ...baseManifest,
            sha256: digest,
            ed25519Signature: sig,
            publicKeyPem: publicKey,
        };

        // 1. Tampered manifest must fail verification & install
        const tampered: ShilpiPluginManifest = { ...signedManifest, version: '1.2.1' };
        assert.equal(verifyPluginBundle(tampered).valid, false);
        assert.equal(plugins.installPlugin({ manifest: tampered, scope: 'workspace', workspaceRoot: ws }).ok, false);

        // 2. Valid signed bundle installs across Context, Hooks, and MCP
        const inst = plugins.installPlugin({ manifest: signedManifest, scope: 'workspace', workspaceRoot: ws });
        assert.equal(inst.ok, true);
        assert.equal(inst.record?.signatureVerified, true);
        assert.ok(ctx.listSkills(ws).some((s) => s.name === 'acme-check'));
        assert.ok(ctx.listRules(ws).some((r) => r.name.includes('Strict Types')));
        assert.ok(hooks.listHooks(ws).some((h) => h.pluginId === 'acme-pack'));
        assert.ok(mcp.listServers(ws).some((m) => m.name === 'Acme MCP'));

        // 3. Toggle cascades cleanly to Hook + MCP
        plugins.togglePlugin('acme-pack', false, ws);
        assert.equal(hooks.listHooks(ws).find((h) => h.pluginId === 'acme-pack')?.enabled, false);
        assert.equal(mcp.listServers(ws).find((m) => m.name === 'Acme MCP')?.enabled, false);

        // 4. Uninstall cleans all installed entries atomically
        assert.equal(plugins.uninstallPlugin('acme-pack', ws), true);
        assert.equal(hooks.listHooks(ws).some((h) => h.pluginId === 'acme-pack'), false);
        assert.equal(mcp.listServers(ws).some((m) => m.name === 'Acme MCP'), false);

        // 5. MCP Registry install resolves {{workspace}} template
        const fsSrv = plugins.installMcpRegistryEntry({
            entryId: 'mcp-reg-filesystem',
            scope: 'workspace',
            workspaceRoot: ws,
        });
        assert.ok(fsSrv.args?.includes(ws));
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('AgentScheduler: cron parsing, next-run calculation, runNow artifact + audit trail, failure alerts, and tick dispatch', async () => {
    const tmp = makeTmpDir('shilpi-phaseG-sched-');
    try {
        const sec = new SecurityManager(path.join(tmp, 'sec'));
        const arts = new ArtifactManager(path.join(tmp, 'art'));
        const events: Array<{ type: string; [k: string]: any }> = [];

        const sched = new AgentScheduler({
            baseDir: path.join(tmp, 'sched'),
            artifactManager: arts,
            securityManager: sec,
            emitEvent: (ev) => events.push(ev),
        });

        // Cron match checks
        const mondayMorning = new Date(2026, 10, 30, 9, 15, 0); // Mon Nov 30 2026 09:15 (getDay()===1)
        assert.equal(matchesCronExpression('*/15 9 * * 1-5', mondayMorning), true);
        assert.equal(matchesCronExpression('30 9 * * 1-5', mondayMorning), false);

        const nextTs = computeNextRunTimestamp(
            { scheduleKind: 'cron', cronExpr: '0 10 * * *', intervalMinutes: 60 },
            mondayMorning.getTime()
        );
        assert.ok(nextTs && new Date(nextTs).getHours() === 10 && new Date(nextTs).getMinutes() === 0);

        // Passing scheduled terminal task + artifact creation
        const okTask = sched.saveTask({
            name: 'Health Echo',
            scheduleKind: 'cron',
            cronExpr: '15 9 * * *',
            target: 'terminal',
            command: 'node -e "console.log(\'SCHEDULER_OK\')"',
            workspaceRoot: tmp,
            saveResultAsArtifact: true,
            notifyOnFailure: true,
        });

        const okRun = await sched.runTaskNow(okTask.id);
        assert.equal(okRun.status, 'success');
        assert.match(okRun.summary, /SCHEDULER_OK/);
        assert.ok(okRun.artifactId && arts.get(okRun.artifactId, tmp)?.kind === 'walkthrough');

        // Failing task emits notifyFailure alert cleanly
        const badTask = sched.saveTask({
            name: 'Failing Check',
            scheduleKind: 'interval',
            intervalMinutes: 30,
            target: 'terminal',
            command: 'node -e "process.exit(2)"',
            workspaceRoot: tmp,
            saveResultAsArtifact: false,
            notifyOnFailure: true,
        });
        const badRun = await sched.runTaskNow(badTask.id);
        assert.equal(badRun.status, 'failed');
        assert.ok(events.some((e) => e.type === 'scheduler:run_finished' && e.taskId === badTask.id && e.notifyFailure === true));

        // Cron tick fires once per matching minute and deduplicates repeat ticks in same minute
        const finishCountBefore = events.filter((e) => e.type === 'scheduler:run_finished').length;
        const triggeredFirst = await sched.tick(mondayMorning);
        const triggeredSecond = await sched.tick(mondayMorning);
        assert.ok(triggeredFirst.includes(okTask.id));
        assert.equal(triggeredSecond.includes(okTask.id), false);

        // Wait for tick-launched background child process to finish cleanly before deleting temp dir
        for (let i = 0; i < 60; i++) {
            const finishCountNow = events.filter((e) => e.type === 'scheduler:run_finished').length;
            if (finishCountNow > finishCountBefore) break;
            await new Promise((r) => setTimeout(r, 40));
        }

        assert.equal(sec.verifyAuditIntegrity().valid, true);
        sched.stop();
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
});
