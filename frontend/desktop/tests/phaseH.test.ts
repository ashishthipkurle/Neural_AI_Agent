import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { RemoteControlServer } from '../src/main/remote/RemoteControlServer';
import { SecurityManager } from '../src/main/security/SecurityManager';
import { ShilpiClient } from '../../../tools/sdk/typescript/shilpiSdk';
import { loadCliConfig, main as cliMain, parseCliArgs, saveCliConfig } from '../../../tools/cli/shilpi.mjs';

function makeTempDir(prefix: string): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('RemoteControlServer: pairing, SHA-256 token hashing, rate limit, approvals, and revocation', async () => {
    const dir = makeTempDir('shilpi-phaseH-remote-');
    try {
        const sec = new SecurityManager(path.join(dir, 'sec'));
        const resolvedDecisions: Array<{ id: string; decision: string }> = [];
        const abortedIds: Array<string | undefined> = [];

        const server = new RemoteControlServer({
            baseDir: dir,
            securityManager: sec,
            getStatusSnapshot: () => ({ workspaceReady: true }),
            onStartRun: async ({ runId, instruction, emit }) => {
                emit({ type: 'tool_done', tool: 'read_file', detail: `Handled: ${instruction}` });
                return { ok: true, summary: `Finished ${runId}` };
            },
            onResolveApproval: async (approvalId, decision) => {
                resolvedDecisions.push({ id: approvalId, decision });
                return true;
            },
            onAbortRun: async (runId) => {
                abortedIds.push(runId);
                return true;
            },
        });

        // 1. Serves self-contained Remote Web UI
        const uiRes = await server.processRawRequest({ method: 'GET', url: '/' });
        assert.equal(uiRes.status, 200);
        assert.match(uiRes.contentType, /text\/html/);
        assert.ok(String(uiRes.body).includes('Shilpi Remote Control'));
        assert.ok(String(uiRes.body).includes('/api/remote/approve'));

        // 2. Unauthenticated API access fails
        const unauthRes = await server.processRawRequest({ method: 'GET', url: '/api/remote/status' });
        assert.equal(unauthRes.status, 401);

        // 3. Mint pairing code & redeem once
        const ticket = server.createPairingCode();
        assert.equal(ticket.code.length, 6);

        const badPair = await server.processRawRequest({
            method: 'POST',
            url: '/api/remote/pair',
            remoteIp: '10.0.0.5',
            rawBody: JSON.stringify({ code: '000000', deviceName: 'Bad' }),
        });
        assert.equal(badPair.status, 401);

        const goodPair = await server.processRawRequest({
            method: 'POST',
            url: '/api/remote/pair',
            remoteIp: '10.0.0.2',
            rawBody: JSON.stringify({ code: ticket.code, deviceName: 'Pixel 9 Pro' }),
        });
        assert.equal(goodPair.status, 200);
        assert.ok(String(goodPair.body.token).startsWith('shilpi_rem_'));
        const token = String(goodPair.body.token);
        const deviceId = String(goodPair.body.deviceId);

        // One-time code cannot be redeemed again
        const replayPair = await server.processRawRequest({
            method: 'POST',
            url: '/api/remote/pair',
            remoteIp: '10.0.0.2',
            rawBody: JSON.stringify({ code: ticket.code, deviceName: 'Replay' }),
        });
        assert.equal(replayPair.status, 401);

        // Persisted device store must hash token (never plaintext)
        const storedRaw = fs.readFileSync(path.join(dir, 'remote-devices.json'), 'utf-8');
        assert.ok(!storedRaw.includes(token), 'Plaintext token must never be saved to disk');
        const devices = server.listDevices();
        assert.equal(devices.length, 1);
        assert.match(devices[0].tokenHash, /^[a-f0-9]{64}$/);

        // 4. Rate limit kicks in after 8 failures from same IP
        for (let i = 0; i < 8; i++) {
            const failRes = await server.processRawRequest({
                method: 'POST',
                url: '/api/remote/pair',
                remoteIp: '10.0.0.99',
                rawBody: JSON.stringify({ code: 'FFFFFF', deviceName: 'Brute' }),
            });
            assert.equal(failRes.status, 401);
        }
        const limitedRes = await server.processRawRequest({
            method: 'POST',
            url: '/api/remote/pair',
            remoteIp: '10.0.0.99',
            rawBody: JSON.stringify({ code: 'FFFFFF', deviceName: 'Brute' }),
        });
        assert.equal(limitedRes.status, 429);

        // 5. Trigger remote run + pending approval + resolve + abort
        const runRes = await server.processRawRequest({
            method: 'POST',
            url: '/api/remote/run',
            headers: { authorization: `Bearer ${token}` },
            rawBody: JSON.stringify({ instruction: 'Run lint check', workspaceRoot: dir }),
        });
        assert.equal(runRes.status, 200);
        assert.ok(String(runRes.body.runId).startsWith('rem-'));

        await new Promise((r) => setTimeout(r, 20));
        server.registerPendingApproval({
            approvalId: 'app-remote-1',
            runId: runRes.body.runId,
            command: 'npm test',
            cwd: dir,
            createdAt: Date.now(),
        });

        const statusRes = await server.processRawRequest({
            method: 'GET',
            url: '/api/remote/status?since=0',
            headers: { authorization: `Bearer ${token}` },
        });
        assert.equal(statusRes.status, 200);
        assert.equal(statusRes.body.workspaceReady, true);
        assert.equal(statusRes.body.pendingApprovals.length, 1);
        assert.ok(statusRes.body.recentEvents.some((e: any) => e.event?.type === 'run_finished'));

        const approveRes = await server.processRawRequest({
            method: 'POST',
            url: '/api/remote/approve',
            headers: { authorization: `Bearer ${token}` },
            rawBody: JSON.stringify({ approvalId: 'app-remote-1', decision: 'allow' }),
        });
        assert.equal(approveRes.status, 200);
        assert.equal(approveRes.body.ok, true);
        assert.deepEqual(resolvedDecisions, [{ id: 'app-remote-1', decision: 'allow' }]);

        const abortRes = await server.processRawRequest({
            method: 'POST',
            url: '/api/remote/abort',
            headers: { authorization: `Bearer ${token}` },
            rawBody: JSON.stringify({ runId: runRes.body.runId }),
        });
        assert.equal(abortRes.status, 200);
        assert.ok(abortedIds.includes(runRes.body.runId));

        // 6. Revocation invalidates bearer token immediately
        assert.equal(server.revokeDevice(deviceId), true);
        const postRevoke = await server.processRawRequest({
            method: 'GET',
            url: '/api/remote/status',
            headers: { authorization: `Bearer ${token}` },
        });
        assert.equal(postRevoke.status, 401);
        assert.equal(server.revokeAllDevices(), 0);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('TypeScript SDK: custom tools, pairing, remote runs, daemon NDJSON streaming, parallel subagents & approvals', async () => {
    const dir = makeTempDir('shilpi-phaseH-sdk-');
    const origFetch = globalThis.fetch;
    try {
        const remote = new RemoteControlServer({
            baseDir: dir,
            onStartRun: async ({ runId, emit }) => {
                emit({ type: 'tool_start', tool: 'search_files', target: 'src' });
                return { ok: true, summary: `Completed ${runId}` };
            },
            onResolveApproval: async () => true,
        });
        const ticket = remote.createPairingCode();
        remote.registerPendingApproval({
            approvalId: 'sdk-app-1',
            command: 'git status',
            createdAt: Date.now(),
        });

        const daemonBodies: Array<Record<string, any>> = [];

        globalThis.fetch = (async (urlInput: string | URL, init?: RequestInit): Promise<Response> => {
            const urlStr = String(urlInput);
            if (urlStr.startsWith('http://remote.test')) {
                const parsedUrl = new URL(urlStr);
                const hdrs: Record<string, string> = {};
                if (init?.headers && typeof init.headers === 'object') {
                    for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
                        hdrs[k.toLowerCase()] = String(v);
                    }
                }
                const res = await remote.processRawRequest({
                    method: init?.method || 'GET',
                    url: parsedUrl.pathname + parsedUrl.search,
                    headers: hdrs,
                    rawBody: typeof init?.body === 'string' ? init.body : undefined,
                });
                return new Response(typeof res.body === 'string' ? res.body : JSON.stringify(res.body), {
                    status: res.status,
                    headers: { 'Content-Type': res.contentType },
                });
            }

            if (urlStr === 'http://127.0.0.1:8000/api/coding/models') {
                return new Response(JSON.stringify({ models: [{ id: 'qwen-local', name: 'Qwen Local' }] }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }

            if (urlStr === 'http://127.0.0.1:8000/api/coding/run-stream') {
                const parsed = JSON.parse(String(init?.body || '{}'));
                daemonBodies.push(parsed);
                const ndjson =
                    JSON.stringify({ type: 'status', text: 'Planning...' }) +
                    '\n' +
                    JSON.stringify({ type: 'final', summary: `Ran: ${parsed.instruction}` }) +
                    '\n';
                return new Response(ndjson, {
                    status: 200,
                    headers: { 'Content-Type': 'application/x-ndjson' },
                });
            }

            throw new Error(`Unexpected fetch URL in offline test: ${urlStr}`);
        }) as typeof fetch;

        // Custom tools + Daemon NDJSON streaming + Parallel subagents
        const client = new ShilpiClient({ daemonUrl: 'http://127.0.0.1:8000' });
        client.registerTool({
            name: 'check_coverage',
            description: 'Return line coverage metric',
            handler: ({ file }) => ({ file, coverage: 94.5 }),
        });
        const agent = client.createAgent({
            name: 'ci-auditor',
            model: 'qwen-local',
            systemPrompt: 'Focus on security.',
            workspaceRoot: dir,
        });
        agent.registerTool({
            name: 'score_risk',
            description: 'Score risk locally',
            handler: ({ level }) => ({ scored: level }),
        });

        assert.deepEqual(await agent.invokeRegisteredTool('check_coverage', { file: 'auth.ts' }), {
            file: 'auth.ts',
            coverage: 94.5,
        });
        assert.deepEqual(await agent.invokeRegisteredTool('score_risk', { level: 'high' }), {
            scored: 'high',
        });

        const models = await client.listModels();
        assert.equal(models[0].id, 'qwen-local');

        const single = await agent.run('Verify exports');
        assert.equal(single.type, 'final');
        assert.match(String(daemonBodies[0].context_instructions), /Registered SDK Tools/);
        assert.match(String(daemonBodies[0].context_instructions), /check_coverage/);
        assert.match(String(daemonBodies[0].context_instructions), /score_risk/);

        const subResults = await agent.spawnSubagents(['Audit API routes', 'Audit tests']);
        assert.equal(subResults.length, 2);
        assert.ok(subResults.every((r) => r.type === 'final'));

        // Remote pairing + remote agent execution + command approval
        const paired = await client.pairDevice(ticket.code, 'TS SDK Test', 'http://remote.test');
        assert.equal(paired.ok, true);
        assert.ok(client.remoteToken);

        const remoteRun = await agent.run('Remote inspect');
        assert.equal(remoteRun.type, 'run_finished');
        assert.equal(remoteRun.status, 'completed');

        const appRes = await client.approveCommand('sdk-app-1', 'always');
        assert.equal(appRes.ok, true);
        assert.equal(appRes.decision, 'always');
    } finally {
        globalThis.fetch = origFetch;
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('Standalone Node CLI: argument parsing, config persistence, and --help', async () => {
    const dir = makeTempDir('shilpi-phaseH-cli-');
    try {
        const headless = parseCliArgs(['-p', 'Explain auth.ts', '--json', '--auto-approve', '-m', 'auto', '-w', dir]);
        assert.equal(headless.prompt, 'Explain auth.ts');
        assert.equal(headless.json, true);
        assert.equal(headless.autoApprove, true);
        assert.equal(headless.workspace, path.resolve(dir));

        const pairFlags = parseCliArgs(['pair', '--remote', 'http://127.0.0.1:8787', '--code', 'AB12CD']);
        assert.equal(pairFlags.subcommand, 'pair');
        assert.equal(pairFlags.remote, 'http://127.0.0.1:8787');
        assert.equal(pairFlags.code, 'AB12CD');

        const pairPositional = parseCliArgs(['pair', 'http://127.0.0.1:8787', 'EF56GH']);
        assert.equal(pairPositional.subcommand, 'pair');
        assert.equal(pairPositional.remote, 'http://127.0.0.1:8787');
        assert.equal(pairPositional.code, 'EF56GH');

        const approveParsed = parseCliArgs(['approve', 'app-99', 'reject']);
        assert.equal(approveParsed.subcommand, 'approve');
        assert.equal(approveParsed.approvalId, 'app-99');
        assert.equal(approveParsed.decision, 'reject');

        const acpParsed = parseCliArgs(['--acp', 'Check tests']);
        assert.equal(acpParsed.acp, true);
        assert.equal(acpParsed.prompt, 'Check tests');

        const cfgPath = path.join(dir, 'cli-remote.json');
        saveCliConfig({ remoteUrl: 'http://127.0.0.1:8787', token: 'shilpi_rem_abc' }, cfgPath);
        const loaded = loadCliConfig(cfgPath);
        assert.equal(loaded.remoteUrl, 'http://127.0.0.1:8787');
        assert.equal(loaded.token, 'shilpi_rem_abc');

        await cliMain(['--help']);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
