import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    parseFrontmatter,
    serializeFrontmatter,
    matchGlobPattern,
    getMatchingRules,
    formatSkillIndexPrompt,
    ContextEngine,
    type RuleEntry,
} from '../src/main/context/ContextEngine';
import { McpManager, parseSseJsonRpcResponse } from '../src/main/protocols/McpManager';
import { AcpManager } from '../src/main/protocols/AcpManager';

function makeTmpDir(prefix: string): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDir(dir: string): void {
    try {
        fs.rmSync(dir, { recursive: true, force: true });
    } catch {
        // Best effort cleanup
    }
}

test('ContextEngine: frontmatter parse & serialize roundtrip', () => {
    const raw = `---
name: Strict TS
description: Enforce strict typing
mode: glob
globs:
  - src/**/*.ts
  - src/**/*.tsx
---
Always avoid \`any\`.`;
    const parsed = parseFrontmatter(raw);
    assert.equal(parsed.data.name, 'Strict TS');
    assert.equal(parsed.data.mode, 'glob');
    assert.deepEqual(parsed.data.globs, ['src/**/*.ts', 'src/**/*.tsx']);
    assert.equal(parsed.body, 'Always avoid `any`.');

    const rebuilt = serializeFrontmatter(
        { name: 'Strict TS', mode: 'glob', globs: ['src/**/*.ts', 'src/**/*.tsx'] },
        'Always avoid `any`.'
    );
    const reparsed = parseFrontmatter(rebuilt);
    assert.equal(reparsed.data.name, 'Strict TS');
    assert.deepEqual(reparsed.data.globs, ['src/**/*.ts', 'src/**/*.tsx']);
    assert.equal(reparsed.body, 'Always avoid `any`.');
});

test('ContextEngine: glob matching and rule filtering respects mode & enabled flag', () => {
    assert.equal(matchGlobPattern('src/utils/foo.ts', '**/*.ts'), true);
    assert.equal(matchGlobPattern('src/utils/foo.tsx', '**/*.{ts,tsx}'), true);
    assert.equal(matchGlobPattern('agent/server.py', '**/*.ts'), false);

    const rules: RuleEntry[] = [
        {
            id: 'r1',
            name: 'Always Rule',
            scope: 'workspace',
            mode: 'always',
            globs: [],
            filePath: '/w/AGENTS.md',
            content: 'Be concise.',
            rawContent: 'Be concise.',
            enabled: true,
        },
        {
            id: 'r2',
            name: 'TS Rule',
            scope: 'workspace',
            mode: 'glob',
            globs: ['src/**/*.ts'],
            filePath: '/w/.shilpi/rules/ts.md',
            content: 'Strict TS.',
            rawContent: '',
            enabled: true,
        },
        {
            id: 'r3',
            name: 'Manual Rule',
            scope: 'workspace',
            mode: 'manual',
            globs: [],
            filePath: '/w/.shilpi/rules/manual.md',
            content: 'Manual only.',
            rawContent: '',
            enabled: true,
        },
        {
            id: 'r4',
            name: 'Disabled Rule',
            scope: 'workspace',
            mode: 'always',
            globs: [],
            filePath: '/w/.shilpi/rules/off.md',
            content: 'Off.',
            rawContent: '',
            enabled: false,
        },
    ];

    const matchedTs = getMatchingRules(rules, '/w/src/app/index.ts', '/w');
    assert.deepEqual(
        matchedTs.map((r) => r.name),
        ['Always Rule', 'TS Rule']
    );

    const matchedPy = getMatchingRules(rules, '/w/main.py', '/w');
    assert.deepEqual(
        matchedPy.map((r) => r.name),
        ['Always Rule']
    );
});

test('ContextEngine: rules, skills progressive disclosure, and opt-in knowledge store', () => {
    const tmpBase = makeTmpDir('shilpi-ctx-base-');
    const tmpWs = makeTmpDir('shilpi-ctx-ws-');
    try {
        fs.writeFileSync(path.join(tmpWs, 'AGENTS.md'), 'Always write clean unit tests.\n', 'utf-8');
        const skillDir = path.join(tmpWs, '.agents', 'skills', 'api-reviewer');
        fs.mkdirSync(path.join(skillDir, 'scripts'), { recursive: true });
        fs.writeFileSync(path.join(skillDir, 'scripts', 'check.py'), 'print("ok")\n', 'utf-8');
        fs.writeFileSync(
            path.join(skillDir, 'SKILL.md'),
            `---
name: api-reviewer
description: Review REST endpoints for auth and validation
---
SECRET_FULL_BODY_SHOULD_NOT_BE_IN_INDEX_PROMPT
Step 1: Check Pydantic models.`,
            'utf-8'
        );

        const engine = new ContextEngine(tmpBase);
        const rules = engine.listRules(tmpWs);
        assert.ok(rules.some((r) => r.name === 'AGENTS.md' && r.mode === 'always'));

        const savedRule = engine.saveRule({
            scope: 'workspace',
            workspaceRoot: tmpWs,
            name: 'Python Style',
            mode: 'glob',
            globs: ['**/*.py'],
            content: 'Use type hints.',
        });
        assert.ok(fs.existsSync(savedRule.filePath));

        const skills = engine.listSkills(tmpWs);
        assert.equal(skills.length, 1);
        assert.equal(skills[0].name, 'api-reviewer');
        assert.equal(skills[0].scripts.length, 1);
        assert.equal(path.basename(skills[0].scripts[0]), 'check.py');
        assert.ok(fs.existsSync(skills[0].scripts[0]));

        const indexPrompt = formatSkillIndexPrompt(skills);
        assert.ok(indexPrompt.includes('/api-reviewer'));
        assert.ok(!indexPrompt.includes('SECRET_FULL_BODY_SHOULD_NOT_BE_IN_INDEX_PROMPT'));

        // Knowledge defaults to opt-in OFF
        const initKnowledge = engine.getKnowledgeState(tmpWs);
        assert.equal(initKnowledge.autoLearnEnabled, false);
        assert.equal(initKnowledge.entries.length, 0);

        engine.setAutoLearnEnabled(true);
        const updatedKnow = engine.upsertKnowledge(tmpWs, {
            topic: 'Build Command',
            category: 'commands',
            content: 'Use npm run build inside desktop.',
            source: 'agent',
            enabled: true,
        });
        assert.equal(updatedKnow.autoLearnEnabled, true);
        assert.equal(updatedKnow.entries.length, 1);
        assert.equal(updatedKnow.entries[0].source, 'agent');

        const bundle = engine.buildPromptContext(tmpWs, path.join(tmpWs, 'app.py'));
        assert.ok(bundle.activeRuleNames.includes('AGENTS.md'));
        assert.ok(bundle.activeRuleNames.includes('Python Style'));
        assert.deepEqual(bundle.skillNames, ['api-reviewer']);
        assert.equal(bundle.knowledgeCount, 1);
        assert.ok(bundle.promptBlock.includes('Use type hints.'));
        assert.ok(bundle.promptBlock.includes('Build Command'));
        assert.ok(!bundle.promptBlock.includes('SECRET_FULL_BODY_SHOULD_NOT_BE_IN_INDEX_PROMPT'));

        // Disable rule & clear knowledge
        engine.toggleRule(savedRule.id, false);
        const afterToggle = engine.buildPromptContext(tmpWs, path.join(tmpWs, 'app.py'));
        assert.ok(!afterToggle.activeRuleNames.includes('Python Style'));

        const cleared = engine.clearKnowledge(tmpWs);
        assert.equal(cleared.entries.length, 0);
    } finally {
        cleanupDir(tmpBase);
        cleanupDir(tmpWs);
    }
});

test('McpManager: SSE response parser & stdio fake MCP server lifecycle', async () => {
    const sseSample = [
        'event: log\ndata: {"jsonrpc":"2.0","method":"notifications/log","params":{"msg":"hi"}}',
        'event: message\ndata: {"jsonrpc":"2.0","id":7,"result":{"tools":[{"name":"echo"}]}}',
    ].join('\n\n');
    const sseParsed = parseSseJsonRpcResponse(sseSample, 7);
    assert.equal(sseParsed?.id, 7);
    assert.equal(sseParsed?.result?.tools?.[0]?.name, 'echo');

    const tmpBase = makeTmpDir('shilpi-mcp-');
    const fakeServerPath = path.join(tmpBase, 'fake-mcp.mjs');
    fs.writeFileSync(
        fakeServerPath,
        `import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id === undefined) return;
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { protocolVersion: '2024-11-05', serverInfo: { name: 'fake-mcp', version: '0.1.0' }, capabilities: { tools: {} } }
    }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { tools: [{ name: 'echo', description: 'Echo input', inputSchema: { type: 'object' } }] }
    }) + '\\n');
  } else if (msg.method === 'resources/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { resources: [{ uri: 'mem://readme', name: 'Readme' }] }
    }) + '\\n');
  } else if (msg.method === 'tools/call') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { content: [{ type: 'text', text: 'ECHO:' + (msg.params?.arguments?.text || '') }] }
    }) + '\\n');
  } else {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Unknown' } }) + '\\n');
  }
});
`,
        'utf-8'
    );

    const mgr = new McpManager(tmpBase);
    try {
        const srv = mgr.saveServer({
            name: 'Fake Echo',
            scope: 'global',
            transport: 'stdio',
            command: process.execPath,
            args: [fakeServerPath],
            enabled: true,
        });

        const status = await mgr.connectServer(srv.id);
        assert.equal(status.status, 'connected');
        assert.equal(status.serverInfo?.name, 'fake-mcp');
        assert.equal(status.tools.length, 1);
        assert.equal(status.tools[0].name, 'echo');
        assert.equal(status.resources.length, 1);

        const callRes = await mgr.callTool(srv.id, 'echo', { text: 'hello-shilpi' });
        assert.equal(callRes?.content?.[0]?.text, 'ECHO:hello-shilpi');

        const ocMcp = mgr.toOpencodeMcpConfig();
        assert.deepEqual(ocMcp.fake_echo.type, 'local');
        assert.deepEqual(ocMcp.fake_echo.command, [process.execPath, fakeServerPath]);
    } finally {
        mgr.stopAll();
        cleanupDir(tmpBase);
    }
});

test('AcpManager: handshake test, streaming updates, fs read/write, permission, and terminal delegation', async () => {
    const tmpBase = makeTmpDir('shilpi-acp-base-');
    const tmpWs = makeTmpDir('shilpi-acp-ws-');
    fs.writeFileSync(path.join(tmpWs, 'hello.txt'), 'original line\n', 'utf-8');

    const fakeAcpPath = path.join(tmpBase, 'fake-acp.mjs');
    fs.writeFileSync(
        fakeAcpPath,
        `import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
let clientNextId = 100;
const pendingClient = new Map();
let seenMcp = [];

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}
function reqClient(method, params) {
  return new Promise((resolve, reject) => {
    const id = clientNextId++;
    pendingClient.set(id, { resolve, reject });
    send({ jsonrpc: '2.0', id, method, params });
  });
}

rl.on('line', async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id !== undefined && msg.method === undefined && pendingClient.has(msg.id)) {
    const p = pendingClient.get(msg.id);
    pendingClient.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message || 'client err'));
    else p.resolve(msg.result);
    return;
  }
  if (!msg.method) return;

  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { protocolVersion: 1, agentInfo: { name: 'fake-acp', title: 'Fake ACP Agent', version: '1.0' } }
    });
  } else if (msg.method === 'session/new') {
    seenMcp = msg.params?.mcpServers || [];
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-1' } });
  } else if (msg.method === 'session/prompt') {
    const sid = msg.params.sessionId;
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Inspecting hello.txt' } } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'plan', entries: [{ content: 'Update hello.txt', status: 'in_progress' }] } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read hello.txt', kind: 'read', status: 'in_progress' } } });

    const readRes = await reqClient('fs/read_text_file', { sessionId: sid, path: 'hello.txt' });
    const permRes = await reqClient('session/request_permission', {
      sessionId: sid,
      toolCall: { title: 'Write updated hello.txt', kind: 'edit' },
      options: [{ optionId: 'allow-once', kind: 'allow_once', name: 'Allow' }, { optionId: 'reject-once', kind: 'reject_once', name: 'Reject' }]
    });
    if (permRes?.outcome?.optionId === 'allow-once') {
      await reqClient('fs/write_text_file', { sessionId: sid, path: 'hello.txt', content: (readRes?.content || '') + 'acp line\\n' });
    }
    const term = await reqClient('terminal/create', { sessionId: sid, command: process.execPath, args: ['-e', 'console.log("acp-term-ok")'] });
    await reqClient('terminal/wait_for_exit', { sessionId: sid, terminalId: term.terminalId });

    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', title: 'Done edit', status: 'completed' } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Updated via ACP with ' + seenMcp.length + ' MCP server(s).' } } } });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
});
`,
        'utf-8'
    );

    const acp = new AcpManager(tmpBase);
    try {
        const agent = acp.saveAgent({
            name: 'Fake ACP',
            command: process.execPath,
            args: [fakeAcpPath],
            enabled: true,
        });

        const testRes = await acp.testAgent(agent.id, tmpWs);
        assert.equal(testRes.ok, true);
        assert.equal(testRes.agentInfo?.title, 'Fake ACP Agent');
        assert.equal(testRes.protocolVersion, 1);

        const events: any[] = [];
        const runResult = await acp.runPrompt(
            {
                runId: 'run-1',
                agentId: agent.id,
                instruction: 'Update hello.txt',
                workspaceRoot: tmpWs,
                mcpServers: [{ name: 'dummy', command: 'echo', args: ['hi'] }],
            },
            (ev) => {
                events.push(ev);
                if (ev.type === 'command_approval' && ev.approval_id) {
                    setImmediate(() => acp.resolvePermission(ev.approval_id, 'approved'));
                }
            }
        );

        assert.equal(runResult.ok, true);
        assert.equal(fs.readFileSync(path.join(tmpWs, 'hello.txt'), 'utf-8'), 'original line\nacp line\n');
        assert.ok(events.some((e) => e.type === 'thought' && e.text.includes('Inspecting hello.txt')));
        assert.ok(events.some((e) => e.type === 'task_update' && e.tasks.length === 1));
        assert.ok(events.some((e) => e.type === 'tool_start' && e.tool === 'read'));
        assert.ok(events.some((e) => e.type === 'file_change' && e.file?.added === 1));
        assert.ok(events.some((e) => e.type === 'terminal_cmd' && e.output.includes('acp-term-ok')));
        const finalEv = events.find((e) => e.type === 'final');
        assert.ok(finalEv?.summary.includes('Updated via ACP with 1 MCP server(s).'));

        // Verify cancelRun aborts in-flight ACP prompt & emits aborted
        const slowAgentPath = path.join(tmpBase, 'slow-acp.mjs');
        fs.writeFileSync(
            slowAgentPath,
            `import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
let pendingReqId = null;
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'slow-acp' } } }) + '\\n');
  } else if (msg.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-slow' } }) + '\\n');
  } else if (msg.method === 'session/prompt') {
    pendingReqId = msg.id;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'WAITING_FOR_CANCEL' } } } }) + '\\n');
  } else if (msg.method === 'session/cancel' && pendingReqId !== null) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: pendingReqId, result: { stopReason: 'cancelled' } }) + '\\n');
    pendingReqId = null;
  }
});
`,
            'utf-8'
        );
        const slowAgent = acp.saveAgent({
            name: 'Slow ACP',
            command: process.execPath,
            args: [slowAgentPath],
            enabled: true,
        });
        const cancelEvents: any[] = [];
        let cancelledOnce = false;
        const cancelRes = await acp.runPrompt(
            { runId: 'run-cancel', agentId: slowAgent.id, instruction: 'Wait', workspaceRoot: tmpWs },
            (ev) => {
                cancelEvents.push(ev);
                if (!cancelledOnce && ev.type === 'thought' && ev.text?.includes('WAITING_FOR_CANCEL')) {
                    cancelledOnce = true;
                    setImmediate(() => acp.cancelRun('run-cancel'));
                }
            }
        );
        assert.equal(cancelRes.aborted, true);
        assert.ok(cancelEvents.some((e) => e.type === 'aborted'));
    } finally {
        acp.stopAll();
        cleanupDir(tmpBase);
        cleanupDir(tmpWs);
    }
});
