import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { SecurityManager } from '../src/main/security/SecurityManager';
import { sideloadVsixPackage } from '../src/main/services/vsixInstaller';

const DESKTOP_DIR = path.resolve(process.cwd());
const ROOT_DIR = path.resolve(DESKTOP_DIR, '../..');
const requireCjs = createRequire(path.join(DESKTOP_DIR, 'package.json'));

test('Enterprise Governance: managed policy locks, SSO validation, audit export, and retention re-anchoring', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-phaseK-ent-'));
    const secDir = path.join(tmp, 'security');
    const managedPath = path.join(tmp, 'managed-policy.json');
    const artifactDir = path.join(tmp, 'artifacts');
    fs.mkdirSync(artifactDir, { recursive: true });

    fs.writeFileSync(
        managedPath,
        JSON.stringify(
            {
                organizationName: 'Acme Corp',
                lockedKeys: ['preset', 'sandboxNetworkOff', 'enterpriseSso'],
                policy: {
                    preset: 'review',
                    sandboxNetworkOff: true,
                    enterpriseSso: {
                        enabled: true,
                        providerName: 'Okta',
                        issuerUrl: 'https://sso.acme.com/oauth2',
                        clientId: 'shilpi-acme',
                        allowedDomains: ['acme.com'],
                        requireSsoLogin: true,
                        sessionTimeoutMinutes: 60,
                    },
                },
            },
            null,
            2
        ),
        'utf-8'
    );

    const sec = new SecurityManager(secDir, { managedPolicyPath: managedPath });
    const managedStatus = sec.getManagedPolicyStatus();
    assert.equal(managedStatus.active, true);
    assert.equal(managedStatus.organizationName, 'Acme Corp');
    assert.deepEqual(managedStatus.lockedKeys, ['preset', 'sandboxNetworkOff', 'enterpriseSso']);

    // User tries to weaken locked keys -> blocked/overridden by managed policy
    const updated = sec.savePolicy({
        preset: 'turbo',
        sandboxNetworkOff: false,
        dataRetention: {
            auditLogDays: 7,
            artifactDays: 7,
            sessionHistoryDays: 30,
            autoPruneOnStartup: true,
        },
    });
    assert.equal(updated.preset, 'review');
    assert.equal(updated.sandboxNetworkOff, true);
    assert.equal(updated.dataRetention?.auditLogDays, 7);

    // SSO domain, issuer, and session expiration checks
    const now = Date.now();
    assert.equal(
        sec.evaluateSsoIdentity({
            email: 'dev@acme.com',
            issuer: 'https://sso.acme.com/oauth2/',
            audience: 'shilpi-acme',
            issuedAtMs: now - 60_000,
            nowMs: now,
        }).allowed,
        true
    );
    assert.equal(
        sec.evaluateSsoIdentity({
            email: 'intruder@personal.org',
            issuer: 'https://sso.acme.com/oauth2',
            audience: 'shilpi-acme',
            issuedAtMs: now,
            nowMs: now,
        }).allowed,
        false
    );
    assert.equal(
        sec.evaluateSsoIdentity({
            email: 'dev@acme.com',
            issuer: 'https://sso.acme.com/oauth2',
            audience: 'shilpi-acme',
            issuedAtMs: now - 120 * 60_000,
            nowMs: now,
        }).allowed,
        false
    );

    // Structured audit export (JSON, NDJSON, CSV)
    sec.appendAudit({
        actor: 'agent',
        action: 'tool_run',
        target: 'pytest',
        decision: 'allow',
        detail: 'Unit test execution',
    });

    const jsonOutPath = path.join(tmp, 'exports', 'audit.json');
    const jsonExp = sec.exportAuditLog({ format: 'json', targetPath: jsonOutPath });
    assert.equal(jsonExp.chainValid, true);
    assert.ok(jsonExp.count >= 2);
    assert.ok(fs.existsSync(jsonOutPath));
    const parsedJson = JSON.parse(fs.readFileSync(jsonOutPath, 'utf-8'));
    assert.equal(parsedJson.chainIntegrity.valid, true);

    const csvExp = sec.exportAuditLog({ format: 'csv' });
    assert.ok(csvExp.content.startsWith('id,timestamp,actor,'));
    const ndjsonExp = sec.exportAuditLog({ format: 'ndjson' });
    assert.ok(ndjsonExp.content.trim().split('\n').length >= 2);

    // Data retention sweep: backdate one audit entry and one artifact file beyond 7 days
    const auditFile = path.join(secDir, 'audit.jsonl');
    const auditLines = fs
        .readFileSync(auditFile, 'utf-8')
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0)
        .map((l) => JSON.parse(l));
    assert.ok(auditLines.length >= 2);

    const staleTime = new Date(now - 20 * 86_400_000);
    auditLines[0].timestamp = staleTime.toISOString();
    fs.writeFileSync(auditFile, auditLines.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf-8');

    const oldArtifact = path.join(artifactDir, 'old-plan.json');
    const freshArtifact = path.join(artifactDir, 'fresh-plan.json');
    fs.writeFileSync(oldArtifact, '{}', 'utf-8');
    fs.writeFileSync(freshArtifact, '{}', 'utf-8');
    fs.utimesSync(oldArtifact, staleTime, staleTime);

    const sweep = sec.applyDataRetention({ nowMs: now, artifactDir });
    assert.equal(sweep.removedAuditEntries, 1);
    assert.equal(sweep.removedArtifactFiles, 1);
    assert.equal(sweep.chainReAnchored, true);
    assert.equal(fs.existsSync(oldArtifact), false);
    assert.equal(fs.existsSync(freshArtifact), true);

    // Chain integrity must remain valid after re-anchoring
    assert.equal(sec.verifyAuditIntegrity().valid, true);

    fs.rmSync(tmp, { recursive: true, force: true });
});

test('VSIX sideloading packages and installs tools/extensions/vscode-shilpi-acp cleanly', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-phaseK-vsix-'));
    const extSrc = path.join(ROOT_DIR, 'tools', 'extensions', 'vscode-shilpi-acp');
    const vsixPath = path.join(tmp, 'shilpi-acp-1.0.0.vsix');
    const extensionsDir = path.join(tmp, 'installed-ext');
    const stateFile = path.join(tmp, 'extensions.json');

    // Create a genuine VSIX ZIP archive containing extension/package.json + files
    const pyScript = [
        'import os, sys, zipfile',
        'src, out = sys.argv[1], sys.argv[2]',
        'with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zf:',
        '    for name in os.listdir(src):',
        '        full = os.path.join(src, name)',
        '        if os.path.isfile(full):',
        '            zf.write(full, os.path.join("extension", name))',
    ].join('\n');
    const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';
    execFileSync(pythonCmd, ['-c', pyScript, extSrc, vsixPath], { cwd: ROOT_DIR });

    const res = await sideloadVsixPackage({ vsixPath, extensionsDir, stateFile });
    assert.equal(res.success, true, res.error);
    assert.equal(res.extensionId, 'shilpi.shilpi-acp');
    assert.equal(res.manifest?.version, '1.0.0');
    assert.ok(res.manifest?.contributes?.commands?.some((c) => c.command === 'shilpiAcp.ask'));
    assert.ok(fs.existsSync(path.join(extensionsDir, 'shilpi.shilpi-acp', 'extension', 'acpClient.js')));

    const persisted = JSON.parse(fs.readFileSync(stateFile, 'utf-8'));
    assert.equal(persisted['shilpi.shilpi-acp']?.installed, true);
    assert.equal(persisted['shilpi.shilpi-acp']?.enabled, true);

    fs.rmSync(tmp, { recursive: true, force: true });
});

test('External editor ACP extension client formats prompts and completes ACP JSON-RPC handshake', async () => {
    const { buildSelectionInstruction } = requireCjs(
        path.join(ROOT_DIR, 'tools', 'extensions', 'vscode-shilpi-acp', 'extension.js')
    );
    const { ShilpiAcpStdioClient } = requireCjs(
        path.join(ROOT_DIR, 'tools', 'extensions', 'vscode-shilpi-acp', 'acpClient.js')
    );

    const formatted = buildSelectionInstruction('fix', 'src/app.ts', 'typescript', 'const x: number = "a";', 'Preserve API');
    assert.ok(formatted.includes('Fix issues in'));
    assert.ok(formatted.includes('src/app.ts'));
    assert.ok(formatted.includes('Preserve API'));

    // Test real stdio JSON-RPC handshake + streaming session/update using fake ACP peer
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-phaseK-acp-'));
    const peerPath = path.join(tmp, 'fake-acp.cjs');
    fs.writeFileSync(
        peerPath,
        [
            'const rl = require("node:readline").createInterface({ input: process.stdin });',
            'rl.on("line", (line) => {',
            '  const msg = JSON.parse(line);',
            '  if (msg.method === "initialize") {',
            '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "fake-shilpi", version: "1.0.0" } } }) + "\\n");',
            '  } else if (msg.method === "session/new") {',
            '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess-test-1" } }) + "\\n");',
            '  } else if (msg.method === "session/prompt") {',
            '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-test-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Stream chunk OK" } } } }) + "\\n");',
            '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn", text: "Done OK" } }) + "\\n");',
            '  }',
            '});',
        ].join('\n'),
        'utf-8'
    );

    const client = new ShilpiAcpStdioClient({ command: process.execPath, args: [peerPath], cwd: ROOT_DIR });
    const updates = [];
    client.on('update', (u) => updates.push(u));
    try {
        const init = await client.initialize();
        assert.equal(init.protocolVersion, 1);
        const promptRes = await client.prompt('Say hello');
        assert.equal(promptRes.stopReason, 'end_turn');
        assert.equal(promptRes.text, 'Done OK');
        assert.ok(updates.some((u) => u.update?.sessionUpdate === 'agent_message_chunk'));
    } finally {
        client.dispose();
        fs.rmSync(tmp, { recursive: true, force: true });
    }

    // Live handshake against python -m agent.acp_server when live checks are enabled
    if (process.env.SUTRA_SKIP_LIVE !== '1') {
        const liveClient = new ShilpiAcpStdioClient({
            command: process.platform === 'win32' ? 'python' : 'python3',
            args: ['-m', 'agent.acp_server'],
            cwd: path.join(ROOT_DIR, 'backend'),
            requestTimeoutMs: 15_000,
        });
        try {
            const init = await liveClient.initialize();
            assert.equal(init.agentInfo?.name, 'shilpi-agent');
            const sid = await liveClient.ensureSession(ROOT_DIR);
            assert.ok(String(sid).startsWith('shilpi-acp-'));
        } finally {
            liveClient.dispose();
        }
    }
});

test('Inventories, DECISIONS.md, Known Non-Goals, CI matrix, bootstrap check, and bundle budget are up to date', async () => {
    const genScriptPath = path.join(DESKTOP_DIR, 'scripts', 'generate-inventories.mjs');
    const cliVerifyOut = execFileSync(process.execPath, [genScriptPath, '--verify'], {
        cwd: ROOT_DIR,
        encoding: 'utf-8',
    });
    assert.ok(cliVerifyOut.includes('Inventory verification OK'));

    const genMod = await import(pathToFileURL(genScriptPath).href);
    const verifyRes = genMod.generateAllInventories(ROOT_DIR, { verify: true });
    assert.equal(
        verifyRes.ok,
        true,
        `Inventory drift detected in: ${verifyRes.drifted.join(', ')}. Run: npm --prefix frontend/desktop run inventories`
    );
    assert.ok(verifyRes.counts.ipc >= 40, `Expected >= 40 IPC channels, got ${verifyRes.counts.ipc}`);
    assert.ok(verifyRes.counts.settings >= 20, `Expected >= 20 settings keys, got ${verifyRes.counts.settings}`);
    assert.ok(verifyRes.counts.commands >= 25, `Expected >= 25 commands, got ${verifyRes.counts.commands}`);

    const decisionsMd = fs.readFileSync(path.join(ROOT_DIR, 'docs', 'DECISIONS.md'), 'utf-8');
    assert.ok(decisionsMd.includes('Open VSX'));
    assert.ok(decisionsMd.includes('agent/acp_server.py'));

    const readmeMd = fs.readFileSync(path.join(ROOT_DIR, 'README.md'), 'utf-8');
    assert.ok(readmeMd.includes('Known Non-Goals'));

    assert.ok(fs.existsSync(path.join(ROOT_DIR, '.github', 'workflows', 'ci-release.yml')));

    if (process.platform === 'win32') {
        const bootOut = execFileSync(
            'powershell.exe',
            ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT_DIR, 'scripts', 'bootstrap.ps1'), '-Check'],
            { cwd: ROOT_DIR, encoding: 'utf-8' }
        );
        assert.ok(bootOut.includes('Check-only mode (-Check): prerequisites verified.'));
    } else {
        const bootOut = execFileSync('bash', [path.join(ROOT_DIR, 'scripts', 'bootstrap.sh'), '--check'], {
            cwd: ROOT_DIR,
            encoding: 'utf-8',
        });
        assert.ok(bootOut.includes('Check-only mode (--check): prerequisites verified.'));
    }

    // Performance budget check on built Electron bundles if present
    const mainBundle = path.join(DESKTOP_DIR, 'out', 'main', 'index.js');
    const preloadBundle = path.join(DESKTOP_DIR, 'out', 'preload', 'index.js');
    if (fs.existsSync(mainBundle) && fs.existsSync(preloadBundle)) {
        const mainBytes = fs.statSync(mainBundle).size;
        const preloadBytes = fs.statSync(preloadBundle).size;
        assert.ok(mainBytes < 2_000_000, `Main bundle exceeds 2MB budget: ${mainBytes}`);
        assert.ok(preloadBytes < 100_000, `Preload bundle exceeds 100KB budget: ${preloadBytes}`);
    }

    const allRunner = fs.readFileSync(path.join(DESKTOP_DIR, 'scripts', 'run-all-tests.mjs'), 'utf-8');
    for (const p of ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K']) {
        assert.ok(allRunner.includes(`'${p}'`), `Missing phase ${p} in run-all-tests.mjs`);
        assert.ok(fs.existsSync(path.join(DESKTOP_DIR, 'scripts', `run-phase${p}-tests.mjs`)));
    }
});
