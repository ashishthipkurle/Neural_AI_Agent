#!/usr/bin/env node
/**
 * Shilpi Standalone CLI (Interactive REPL + Headless + Remote + ACP over SSH).
 *
 * Usage examples:
 *   node cli/shilpi.mjs -p "Explain src/index.ts" --workspace .
 *   node cli/shilpi.mjs --json -p "Run typecheck and summarize errors"
 *   node cli/shilpi.mjs pair --code AB12CD --remote http://127.0.0.1:41900
 *   node cli/shilpi.mjs status
 *   node cli/shilpi.mjs models
 *   node cli/shilpi.mjs                      # interactive REPL (SSH-friendly)
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI_CONFIG_DIR = path.join(os.homedir(), '.shilpi');
const CLI_CONFIG_PATH = path.join(CLI_CONFIG_DIR, 'cli-remote.json');

export function loadCliConfig(configPath = CLI_CONFIG_PATH) {
    try {
        if (!fs.existsSync(configPath)) return {};
        return JSON.parse(fs.readFileSync(configPath, 'utf-8')) || {};
    } catch {
        return {};
    }
}

export function saveCliConfig(cfg, configPath = CLI_CONFIG_PATH) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), { encoding: 'utf-8', mode: 0o600 });
}

export function parseCliArgs(argv) {
    const args = {
        subcommand: null,
        prompt: null,
        workspace: process.cwd(),
        model: 'auto',
        daemon: process.env.SHILPI_DAEMON_URL || 'http://127.0.0.1:8000',
        remote: null,
        token: null,
        code: null,
        deviceName: `shilpi-cli@${os.hostname()}`,
        approvalId: null,
        decision: 'allow',
        autoApprove: false,
        json: false,
        acp: false,
        help: false,
    };

    const positional = [];
    for (let i = 0; i < argv.length; i++) {
        const cur = argv[i];
        if (cur === '-h' || cur === '--help') args.help = true;
        else if (cur === '-p' || cur === '--prompt') args.prompt = argv[++i] ?? '';
        else if (cur === '-w' || cur === '--workspace') args.workspace = path.resolve(argv[++i] || '.');
        else if (cur === '-m' || cur === '--model') args.model = argv[++i] || 'auto';
        else if (cur === '--daemon') args.daemon = argv[++i] || args.daemon;
        else if (cur === '--remote') args.remote = argv[++i] || null;
        else if (cur === '--token') args.token = argv[++i] || null;
        else if (cur === '--code') args.code = argv[++i] || null;
        else if (cur === '--device') args.deviceName = argv[++i] || args.deviceName;
        else if (cur === '--auto-approve') args.autoApprove = true;
        else if (cur === '--json') args.json = true;
        else if (cur === '--acp') args.acp = true;
        else if (!cur.startsWith('-')) positional.push(cur);
    }

    if (positional.length > 0 && ['pair', 'status', 'models', 'approve', 'run', 'acp', 'cost-report'].includes(positional[0])) {
        args.subcommand = positional.shift();
        if (args.subcommand === 'acp') args.acp = true;
        if (args.subcommand === 'pair') {
            if (!args.remote && positional[0] && /^https?:\/\//i.test(positional[0])) args.remote = positional[0];
            if (!args.code && positional[1]) args.code = positional[1];
            else if (!args.code && positional[0] && !/^https?:\/\//i.test(positional[0])) args.code = positional[0];
        }
        if (args.subcommand === 'approve') {
            args.approvalId = positional[0] || null;
            args.decision = positional[1] || 'allow';
        }
    }
    if (!args.prompt && positional.length > 0) {
        args.prompt = positional.join(' ');
    }
    return args;
}

function printHelp() {
    console.log(`Shilpi CLI (interactive & headless, SSH-friendly)

Usage:
  shilpi [options]                       Start interactive REPL
  shilpi -p "<prompt>" [options]         Run one-shot headless prompt
  shilpi status                          Show daemon / remote control status
  shilpi models                          List available local & cloud models
  shilpi cost-report                     Show prompt caching hit rate, savings & miss report
  shilpi pair --code <CODE> --remote <URL>
  shilpi approve <APPROVAL_ID> <allow|always|reject>

Options:
  -p, --prompt <text>       Prompt to run in headless mode
  -w, --workspace <path>    Workspace root (default: cwd)
  -m, --model <id>          Model override (default: auto)
  --daemon <url>            Python daemon URL (default: http://127.0.0.1:8000)
  --remote <url>            Electron Remote Control URL
  --token <token>           Paired device bearer token
  --auto-approve            Auto-approve workspace terminal commands
  --acp                     Run via local stdio ACP (python -m agent.acp_server)
  --json                    Emit raw NDJSON events
  -h, --help                Show help`);
}

function formatEventLine(ev) {
    switch (ev.type) {
        case 'status':
            return `[status] ${ev.text || ev.phase || ''}`;
        case 'tool_start':
            return `[tool:start] ${ev.tool}${ev.target ? ` (${ev.target})` : ''}`;
        case 'tool_done':
            return `[tool:${ev.status || 'done'}] ${ev.tool} ${ev.detail || ''}`;
        case 'command_approval':
            return `[approval required: ${ev.approval_id}] ${ev.command}`;
        case 'file_change':
            return `[file] ${ev.file?.rel_path || ev.file?.file_path || 'updated'} (+${ev.file?.added || 0}/-${ev.file?.removed || 0})`;
        case 'chunk':
            return ev.text || '';
        case 'final':
            return `\n${ev.summary || 'Done.'}\n`;
        case 'error':
            return `[error] ${ev.message || ev.title || 'Error'}`;
        case 'aborted':
            return `[aborted] ${ev.text || 'Stopped.'}`;
        default:
            return null;
    }
}

async function runAcpOneShot(prompt, workspace, emitJson) {
    return new Promise((resolve, reject) => {
        const proc = spawn('python', ['-m', 'agent.acp_server'], {
            cwd: workspace,
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        let nextId = 1;
        let buf = '';
        const pending = new Map();

        proc.stdout.on('data', (chunk) => {
            buf += chunk.toString('utf-8');
            const lines = buf.split(/\r?\n/);
            buf = lines.pop() || '';
            for (const ln of lines) {
                const tr = ln.trim();
                if (!tr) continue;
                try {
                    const msg = JSON.parse(tr);
                    if (msg.method === 'session/update') {
                        if (emitJson) {
                            console.log(JSON.stringify(msg.params));
                        } else {
                            const txt = msg.params?.update?.content?.text;
                            if (txt) process.stdout.write(txt);
                        }
                    }
                    if (typeof msg.id === 'number' && pending.has(msg.id)) {
                        const p = pending.get(msg.id);
                        pending.delete(msg.id);
                        if (msg.error) p.reject(new Error(msg.error.message || 'ACP error'));
                        else p.resolve(msg.result);
                    }
                } catch {}
            }
        });
        proc.on('error', reject);

        const rpc = (method, params) =>
            new Promise((res, rej) => {
                const id = nextId++;
                pending.set(id, { resolve: res, reject: rej });
                proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
            });

        (async () => {
            try {
                await rpc('initialize', { protocolVersion: 1, clientInfo: { name: 'shilpi-cli', version: '1.0.0' } });
                const sess = await rpc('session/new', { cwd: workspace, mcpServers: [] });
                const out = await rpc('session/prompt', {
                    sessionId: sess.sessionId,
                    prompt: [{ type: 'text', text: prompt }],
                });
                proc.kill();
                resolve(out);
            } catch (err) {
                proc.kill();
                reject(err);
            }
        })();
    });
}

async function runDaemonPrompt(opts, prompt) {
    if (opts.acp) {
        const res = await runAcpOneShot(prompt, opts.workspace, opts.json);
        if (!opts.json) console.log('\n[done]', JSON.stringify(res));
        return true;
    }

    if (opts.remote && opts.token) {
        const snapRes = await fetch(`${opts.remote.replace(/\/+$/, '')}/api/remote/status?since=0`, {
            headers: { Authorization: `Bearer ${opts.token}` },
        });
        const snap = await snapRes.json();
        let seenSeq = Math.max(0, ...(snap.recentEvents || []).map((e) => Number(e.seq || 0)));

        const startRes = await fetch(`${opts.remote.replace(/\/+$/, '')}/api/remote/run`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${opts.token}`,
            },
            body: JSON.stringify({
                instruction: prompt,
                workspaceRoot: opts.workspace,
                model: opts.model,
            }),
        });
        const started = await startRes.json();
        if (!startRes.ok) throw new Error(started?.error || `HTTP ${startRes.status}`);
        const runId = started.runId;

        while (true) {
            const pollRes = await fetch(`${opts.remote.replace(/\/+$/, '')}/api/remote/status?since=${seenSeq}`, {
                headers: { Authorization: `Bearer ${opts.token}` },
            });
            const poll = await pollRes.json();
            for (const pkt of poll.recentEvents || []) {
                if (Number(pkt.seq) > seenSeq) seenSeq = Number(pkt.seq);
                const ev = pkt.event || {};
                if (ev.runId && ev.runId !== runId) continue;
                if (opts.json) console.log(JSON.stringify(ev));
                else {
                    const line = formatEventLine(ev);
                    if (line) console.log(line);
                }
                if (ev.type === 'run_finished' || ev.type === 'aborted') {
                    return ev.status !== 'failed';
                }
            }
            await new Promise((r) => setTimeout(r, 350));
        }
    }

    const res = await fetch(`${opts.daemon.replace(/\/+$/, '')}/api/coding/run-stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            instruction: prompt,
            model_name: opts.model,
            workspace_root: opts.workspace,
            auto_approve_commands: opts.autoApprove,
        }),
    });
    if (!res.ok || !res.body) {
        throw new Error(await res.text().catch(() => `HTTP ${res.status}`));
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let hadError = false;
    while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
            const tr = line.trim();
            if (!tr) continue;
            try {
                const ev = JSON.parse(tr);
                if (ev.type === 'error') hadError = true;
                if (opts.json) console.log(JSON.stringify(ev));
                else {
                    const out = formatEventLine(ev);
                    if (out) console.log(out);
                }
            } catch {}
        }
    }
    return !hadError;
}

async function runRepl(opts) {
    console.log(`Shilpi Interactive CLI | workspace=${opts.workspace} | daemon=${opts.remote || opts.daemon}`);
    console.log('Type a coding instruction, or /help, /status, /models, /exit\n');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'shilpi> ' });
    rl.prompt();
    for await (const rawLine of rl) {
        const line = rawLine.trim();
        if (!line) {
            rl.prompt();
            continue;
        }
        if (line === '/exit' || line === '/quit') break;
        if (line === '/help') {
            console.log('/status  /models  /cost-report  /approve <id> <allow|always|reject>  /exit');
            rl.prompt();
            continue;
        }
        if (line === '/cost-report' || line === '/cost') {
            const r = await fetch(`${opts.daemon}/api/llm/cache-report`).then((x) => x.json()).catch((e) => ({ error: e.message }));
            if (r?.markdown && !opts.json) {
                console.log(r.markdown);
            } else {
                console.log(JSON.stringify(r, null, 2));
            }
            rl.prompt();
            continue;
        }
        if (line === '/status') {
            const url = opts.remote ? `${opts.remote}/api/remote/status` : `${opts.daemon}/api/health`;
            const hdrs = opts.token ? { Authorization: `Bearer ${opts.token}` } : {};
            const r = await fetch(url, { headers: hdrs }).then((x) => x.json()).catch((e) => ({ error: e.message }));
            console.log(JSON.stringify(r, null, 2));
            rl.prompt();
            continue;
        }
        if (line === '/models') {
            const r = await fetch(`${opts.daemon}/api/coding/models`).then((x) => x.json()).catch((e) => ({ error: e.message }));
            console.log(JSON.stringify(r, null, 2));
            rl.prompt();
            continue;
        }
        if (line.startsWith('/approve ')) {
            const [, aid, dec = 'allow'] = line.split(/\s+/);
            const url = opts.remote ? `${opts.remote}/api/remote/approve` : `${opts.daemon}/api/coding/command-decision`;
            const hdrs = { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) };
            const body = opts.remote ? { approvalId: aid, decision: dec } : { approval_id: aid, decision: dec };
            const r = await fetch(url, { method: 'POST', headers: hdrs, body: JSON.stringify(body) }).then((x) => x.json());
            console.log(JSON.stringify(r));
            rl.prompt();
            continue;
        }
        try {
            await runDaemonPrompt(opts, line);
        } catch (err) {
            console.error('[error]', err?.message || String(err));
        }
        rl.prompt();
    }
    rl.close();
}

export async function main(argv = process.argv.slice(2)) {
    const saved = loadCliConfig();
    const opts = parseCliArgs(argv);
    if (!opts.remote && saved.remoteUrl) opts.remote = saved.remoteUrl;
    if (!opts.token && saved.token) opts.token = saved.token;

    if (opts.help) {
        printHelp();
        return;
    }

    if (opts.subcommand === 'pair') {
        if (!opts.code || !opts.remote) {
            console.error('pair requires --code <CODE> and --remote <URL>');
            process.exitCode = 1;
            return;
        }
        const res = await fetch(`${opts.remote.replace(/\/+$/, '')}/api/remote/pair`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: opts.code, deviceName: opts.deviceName }),
        });
        const data = await res.json();
        if (!res.ok) {
            console.error('Pairing failed:', data.error || res.status);
            process.exitCode = 1;
            return;
        }
        saveCliConfig({ remoteUrl: opts.remote.replace(/\/+$/, ''), token: data.token, deviceName: data.deviceName });
        console.log(`Paired as "${data.deviceName}" and saved token to ${CLI_CONFIG_PATH}`);
        return;
    }

    if (opts.subcommand === 'status') {
        const target = opts.remote && opts.token ? `${opts.remote}/api/remote/status` : `${opts.daemon}/api/health`;
        const headers = opts.token && opts.remote ? { Authorization: `Bearer ${opts.token}` } : {};
        const r = await fetch(target, { headers });
        console.log(JSON.stringify(await r.json(), null, 2));
        return;
    }

    if (opts.subcommand === 'models') {
        const r = await fetch(`${opts.daemon}/api/coding/models`);
        console.log(JSON.stringify(await r.json(), null, 2));
        return;
    }

    if (opts.subcommand === 'cost-report') {
        const r = await fetch(`${opts.daemon}/api/llm/cache-report`);
        const data = await r.json();
        if (opts.json) {
            console.log(JSON.stringify(data, null, 2));
        } else {
            console.log(data?.markdown || JSON.stringify(data, null, 2));
        }
        return;
    }

    if (opts.subcommand === 'approve') {
        if (!opts.approvalId) {
            console.error('Usage: shilpi approve <APPROVAL_ID> <allow|always|reject>');
            process.exitCode = 1;
            return;
        }
        const useRemote = Boolean(opts.remote && opts.token);
        const url = useRemote ? `${opts.remote}/api/remote/approve` : `${opts.daemon}/api/coding/command-decision`;
        const headers = {
            'Content-Type': 'application/json',
            ...(useRemote ? { Authorization: `Bearer ${opts.token}` } : {}),
        };
        const payload = useRemote
            ? { approvalId: opts.approvalId, decision: opts.decision }
            : { approval_id: opts.approvalId, decision: opts.decision };
        const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload) });
        console.log(JSON.stringify(await r.json(), null, 2));
        return;
    }

    if (opts.prompt !== null) {
        const ok = await runDaemonPrompt(opts, opts.prompt);
        if (!ok) process.exitCode = 1;
        return;
    }

    await runRepl(opts);
}

const isEntry = (() => {
    try {
        const metaUrl = import.meta?.url;
        if (!metaUrl || typeof process === 'undefined' || !Array.isArray(process.argv) || !process.argv[1]) {
            return false;
        }
        return path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(metaUrl)).toLowerCase();
    } catch {
        return false;
    }
})();

if (isEntry) {
    main().catch((err) => {
        console.error(err?.message || String(err));
        process.exit(1);
    });
}
