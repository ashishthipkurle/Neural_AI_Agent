import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
    parseDevContainerConfig,
    detectDevContainer,
    buildDevContainerExecArgs,
    isWslUncPath,
    translateWslPath,
    parseSshTarget,
    buildSshRemoteCommands,
    RemoteProfilesStore,
} from '../src/main/services/remoteWorkspace';
import { createDefaultUnifiedLlmSettings } from '../src/renderer/src/lib/llmSettings';
import {
    pickFallbackSuggestion,
    resolveModelProviderFolder,
    groupModelsByProvider,
    formatModelRowBracketSpecs,
    type ModelOption,
} from '../src/renderer/src/components/CodeEditor/codeAgentTypes';

const DESKTOP_DIR = path.resolve(process.cwd());
const ROOT_DIR = path.resolve(DESKTOP_DIR, '..');

test('Dev Container JSONC parser, workspace detector, and docker exec arg builder', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-phaseM-dc-'));
    try {
        const dcDir = path.join(tmp, '.devcontainer');
        fs.mkdirSync(dcDir, { recursive: true });
        const jsonc = `{
            // Comment inside devcontainer
            "name": "Shilpi Dev Box",
            "image": "mcr.microsoft.com/devcontainers/typescript-node:22",
            "workspaceFolder": "/workspaces/app",
            "remoteUser": "node",
            "forwardPorts": [3000, 8000,],
            "remoteEnv": { "NODE_ENV": "development" },
            "customizations": {
                "vscode": {
                    "extensions": ["esbenp.prettier-vscode", "dbaeumer.vscode-eslint"],
                    "settings": { "editor.tabSize": 2 }
                }
            },
        }`;
        fs.writeFileSync(path.join(dcDir, 'devcontainer.json'), jsonc, 'utf-8');

        const detected = detectDevContainer(tmp);
        assert.equal(detected.found, true);
        assert.equal(detected.config?.name, 'Shilpi Dev Box');
        assert.equal(detected.config?.workspaceFolder, '/workspaces/app');
        assert.deepEqual(detected.config?.forwardPorts, [3000, 8000]);
        assert.deepEqual(detected.config?.vscodeExtensions, [
            'esbenp.prettier-vscode',
            'dbaeumer.vscode-eslint',
        ]);

        const direct = parseDevContainerConfig(jsonc);
        assert.equal(direct.remoteEnv.NODE_ENV, 'development');

        const execArgs = buildDevContainerExecArgs({
            containerId: 'shilpi_ctr_1',
            workspaceFolder: detected.config!.workspaceFolder,
            remoteUser: detected.config!.remoteUser,
            env: { SHILPI_MODE: 'headless', 'BAD;KEY': 'ignored' },
            commandArgs: ['shilpi', '--prompt', 'fix build'],
        });
        assert.deepEqual(execArgs, [
            'exec',
            '-i',
            '-u',
            'node',
            '-w',
            '/workspaces/app',
            '-e',
            'SHILPI_MODE=headless',
            'shilpi_ctr_1',
            'shilpi',
            '--prompt',
            'fix build',
        ]);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('WSL path translation, SSH target parser/sanitizer, and remote profile persistence', () => {
    assert.equal(isWslUncPath('\\\\wsl.localhost\\Ubuntu\\home\\ashish\\repo'), true);
    assert.equal(isWslUncPath('D:\\All Projects\\My AI Agent'), false);

    const unc = translateWslPath('\\\\wsl$\\Ubuntu-24.04\\home\\ashish\\app');
    assert.equal(unc.isWsl, true);
    assert.equal(unc.distro, 'Ubuntu-24.04');
    assert.equal(unc.posixPath, '/home/ashish/app');
    assert.equal(unc.windowsUncPath, '\\\\wsl.localhost\\Ubuntu-24.04\\home\\ashish\\app');

    const mnt = translateWslPath('/mnt/d/All Projects/repo');
    assert.equal(mnt.isWsl, true);
    assert.equal(mnt.mountedWindowsPath, 'D:\\All Projects\\repo');

    const win = translateWslPath('D:\\All Projects\\repo');
    assert.equal(win.isWsl, false);
    assert.equal(win.mountedWslPath, '/mnt/d/All Projects/repo');

    assert.throws(() => parseSshTarget('user@host;rm -rf /'), /disallowed shell characters/);
    const parsedSsh = parseSshTarget('ssh://dev@10.0.0.15:2222/srv/shilpi-app');
    assert.equal(parsedSsh.user, 'dev');
    assert.equal(parsedSsh.host, '10.0.0.15');
    assert.equal(parsedSsh.port, 2222);
    assert.equal(parsedSsh.remotePath, '/srv/shilpi-app');

    const cmds = buildSshRemoteCommands(parsedSsh, { localRemotePort: 8787 });
    assert.ok(cmds.headlessRun.includes('ssh -p 2222 dev@10.0.0.15'));
    assert.ok(cmds.acpTunnel.includes('python -m agent.acp_server'));
    assert.ok(cmds.remotePair.includes('-R 8787:127.0.0.1:8787'));

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-phaseM-prof-'));
    try {
        const store = new RemoteProfilesStore(tmp);
        const saved = store.save({
            name: 'Prod GPU Box',
            kind: 'ssh',
            host: 'gpu.example.internal',
            user: 'ashish',
            port: 2222,
            remotePath: '/srv/app',
        });
        assert.equal(store.list().length, 1);
        assert.equal(store.list()[0].host, 'gpu.example.internal');
        assert.equal(store.delete(saved.id), true);
        assert.equal(store.list().length, 0);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('Gemini 3.8 starter defaults, deprecation upgrade suggestion, overload fallback, and Phase M parity', () => {
    const defaults = createDefaultUnifiedLlmSettings();
    const gemini = defaults.providers.find((p) => p.id === 'gemini');
    assert.ok(gemini);
    assert.ok(gemini!.models.includes('gemini-3.8-flash'));

    const pool: ModelOption[] = [
        { id: 'google/gemini-2.5-flash', name: 'Gemini 2.5 Flash', tag: 'cloud', provider: 'google', installed: true, available: true },
        { id: 'google/gemini-3.8-flash', name: 'Gemini 3.8 Flash', tag: 'cloud', provider: 'google', installed: true, available: true },
        { id: 'google/gemini-3.7-flash', name: 'Gemini 3.7 Flash', tag: 'cloud', provider: 'google', installed: true, available: true },
        { id: 'phi3:mini', name: 'Phi-3 Mini', tag: 'local', provider: 'ollama', installed: true, available: true },
        { id: 'qwen2.5:1.5b', name: 'Qwen 2.5', tag: 'local', provider: 'ollama', installed: true, available: true },
    ];

    // Legacy deprecation redirects cleanly to Gemini 3.8 Flash instead of phi3:mini
    const recUpgrade = pickFallbackSuggestion(
        pool,
        'gemini-2.5-flash',
        'This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.8-flash.'
    );
    assert.equal(recUpgrade, 'google/gemini-3.8-flash');

    // Transient 503 overload prefers sibling Gemini 3.7 cloud model rather than local phi3:mini
    const recOverload = pickFallbackSuggestion(
        pool,
        'gemini-3.8-flash',
        'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.'
    );
    assert.equal(recOverload, 'google/gemini-3.7-flash');

    const runner = fs.readFileSync(path.join(DESKTOP_DIR, 'scripts', 'run-all-tests.mjs'), 'utf-8');
    assert.ok(runner.includes("'M'"));

    const genScriptPath = path.join(DESKTOP_DIR, 'scripts', 'generate-inventories.mjs');
    const cliVerify = execFileSync(process.execPath, [genScriptPath, '--verify'], {
        cwd: ROOT_DIR,
        encoding: 'utf-8',
    });
    assert.ok(cliVerify.includes('Inventory verification OK'));
});

test('Model picker categorizes models into provider folders and omits duplicate upper capability tags', () => {
    const sampleModels: ModelOption[] = [
        { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', tag: 'cloud', provider: 'gemini', vision: true, tools: true, thinking: true },
        { id: 'google/gemini-2.5-pro', name: 'Gemini 2.5 Pro', tag: 'cloud', provider: 'google', vision: true, tools: true, thinking: true },
        { id: 'gemma-4-26b-a4b-it', name: 'gemma-4-26b-a4b-it', tag: 'cloud', provider: 'gemini', params: '26B' },
        { id: 'google/gemini-2.5-pro', name: 'Gemini 2.5 Pro', tag: 'cloud', provider: 'openrouter', vision: true, tools: true },
        { id: 'qwen3-coder:480b-cloud', name: 'Qwen 3 Coder', tag: 'cloud', provider: 'ollama', params: '480B', tools: true, thinking: true },
        { id: 'claude-sonnet-4-20250514', name: 'Claude Sonnet 4', tag: 'cloud', provider: 'anthropic', vision: true, tools: true, thinking: true },
        { id: 'gpt-4o', name: 'GPT-4o', tag: 'cloud', provider: 'openai', vision: true, tools: true },
        { id: 'my-model', name: 'Custom Gateway Model', tag: 'cloud', provider: 'custom_corp', capacity: 'Corp Gateway' },
        { id: 'deepseek-coder:6.7b', name: 'DeepSeek Coder', tag: 'local', provider: 'ollama', params: '7B', sizeGb: 3.56, heavy: true },
    ];

    assert.equal(resolveModelProviderFolder(sampleModels[0]).label, 'Gemini');
    assert.equal(resolveModelProviderFolder(sampleModels[1]).label, 'Gemini');
    assert.equal(resolveModelProviderFolder(sampleModels[3]).label, 'OpenRouter');
    assert.equal(resolveModelProviderFolder(sampleModels[4]).label, 'Ollama Cloud');
    assert.equal(resolveModelProviderFolder(sampleModels[8]).label, 'Ollama (Local)');

    const cloudGroups = groupModelsByProvider(sampleModels.filter((m) => m.tag === 'cloud'));
    assert.deepEqual(
        cloudGroups.map((g) => g.label),
        ['Gemini', 'OpenAI', 'Anthropic', 'Ollama Cloud', 'OpenRouter', 'Corp Gateway']
    );
    assert.equal(cloudGroups[0].models.length, 3);

    const localGroups = groupModelsByProvider(sampleModels.filter((m) => m.tag === 'local'));
    assert.deepEqual(
        localGroups.map((g) => g.label),
        ['Ollama (Local)']
    );

    // Dropdown row upper bracket specs must omit Thinking / Vision / Tools / Low RAM since badges render below
    assert.equal(
        formatModelRowBracketSpecs({
            isCloud: true,
            rawId: 'gemini-3.8-flash',
            hasCapabilityPills: true,
        }),
        ''
    );
    assert.equal(
        formatModelRowBracketSpecs({
            param: '480B',
            isCloud: true,
            rawId: 'qwen3-coder:480b-cloud',
            hasCapabilityPills: true,
        }),
        '480B'
    );
    assert.equal(
        formatModelRowBracketSpecs({
            param: '7B',
            isCloud: false,
            sizeGb: 3.56,
            rawId: 'deepseek-coder:6.7b',
            hasCapabilityPills: true,
        }),
        '7B · 3.6GB'
    );

    const agentPanelSrc = fs.readFileSync(
        path.join(DESKTOP_DIR, 'src', 'renderer', 'src', 'components', 'CodeEditor', 'AgentPanel.tsx'),
        'utf-8'
    );
    assert.ok(agentPanelSrc.includes('meta.rowBracketSpecs'));
    assert.ok(agentPanelSrc.includes('cloudFolders.map(renderFolderGroup)'));
    assert.ok(agentPanelSrc.includes('localFolders.map(renderFolderGroup)'));
});
