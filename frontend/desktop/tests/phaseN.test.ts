import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
    estimateTokens,
    computeRunTokenUsage,
    formatTokenCount,
    formatCostUsd,
} from '../src/renderer/src/lib/tokenCostTracker';
import {
    parseShilpiDeepLink,
    isNewerSemver,
    computeRolloutBucket,
    evaluateUpdateManifest,
    AutoUpdateManager,
    evaluatePerfBudget,
} from '../src/main/services/deepLinkAndUpdates';
import { buildPullRequestCompareUrl } from '../src/main/ipc/git.ipc';

const DESKTOP_DIR = path.resolve(process.cwd());
const ROOT_DIR = path.resolve(DESKTOP_DIR, '../..');

test('Token & Cost tracker computes exact provider usage and estimates local/cloud fallback cost', () => {
    assert.equal(estimateTokens('hello world'), 3);
    assert.equal(estimateTokens(''), 0);

    // Cloud model with raw usage
    const geminiUsage = computeRunTokenUsage({
        modelId: 'gemini-3.8-flash',
        rawUsage: { input: 1000, output: 500 },
    });
    assert.equal(geminiUsage.inputTokens, 1000);
    assert.equal(geminiUsage.outputTokens, 500);
    assert.equal(geminiUsage.totalTokens, 1500);
    assert.equal(geminiUsage.estimated, false);
    assert.ok(geminiUsage.estimatedCostUsd > 0);
    assert.equal(formatTokenCount(geminiUsage.totalTokens), '1.5k tok');

    // Local Ollama model falls back to character estimation at $0.00 cost
    const localUsage = computeRunTokenUsage({
        modelId: 'ollama:qwen2.5:1.5b',
        promptText: 'Write a hello world helper function in Python.',
        outputText: 'def hello():\n    return "world"\n',
    });
    assert.equal(localUsage.estimated, true);
    assert.ok(localUsage.totalTokens > 0);
    assert.equal(localUsage.estimatedCostUsd, 0);
    assert.equal(formatCostUsd(localUsage.estimatedCostUsd), '$0.00');
});

test('Deep-link shilpi:// parser validates schemes, parameters, and routes safely', () => {
    const openLink = parseShilpiDeepLink('shilpi://open?path=D%3A%2FProjects%2Fdemo');
    assert.equal(openLink.valid, true);
    assert.equal(openLink.action, 'open');
    assert.equal(openLink.path, 'D:/Projects/demo');

    const agentLink = parseShilpiDeepLink('shilpi://agent?prompt=Fix%20tests&model=gemini-3.8-flash');
    assert.equal(agentLink.valid, true);
    assert.equal(agentLink.action, 'agent');
    assert.equal(agentLink.prompt, 'Fix tests');
    assert.equal(agentLink.model, 'gemini-3.8-flash');

    const settingsLink = parseShilpiDeepLink('shilpi://settings?tab=security');
    assert.equal(settingsLink.valid, true);
    assert.equal(settingsLink.action, 'settings');
    assert.equal(settingsLink.tab, 'security');

    assert.equal(parseShilpiDeepLink('https://evil.example.com/open').valid, false);
    assert.equal(parseShilpiDeepLink('shilpi://open').valid, false);
});

test('Staged AutoUpdateManager and Performance Budget evaluate channels and resource limits cleanly', async () => {
    assert.equal(isNewerSemver('1.2.0', '1.0.9'), true);
    assert.equal(isNewerSemver('1.0.0', '1.0.0'), false);

    // Deterministic rollout bucket checks
    const bucket = computeRolloutBucket('machine-alpha:1.2.0:beta');
    const gatedOut = evaluateUpdateManifest({
        entries: [{ version: '1.2.0', channel: 'beta', rolloutPercent: 0 }],
        currentVersion: '1.0.0',
        channel: 'beta',
        machineSeed: 'machine-alpha',
    });
    assert.equal(gatedOut.eligibleForRollout, false);
    assert.equal(gatedOut.updateAvailable, false);

    const allowed = evaluateUpdateManifest({
        entries: [{ version: '1.2.0', channel: 'beta', rolloutPercent: 100, notes: 'Beta release' }],
        currentVersion: '1.0.0',
        channel: 'beta',
        machineSeed: 'machine-alpha',
    });
    assert.equal(allowed.rolloutBucket, bucket);
    assert.equal(allowed.eligibleForRollout, true);
    assert.equal(allowed.updateAvailable, true);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-phaseN-upd-'));
    try {
        const mgr = new AutoUpdateManager(tmp, '1.0.0', 'test-host');
        assert.equal(mgr.setChannel('nightly').channel, 'nightly');
        const reloaded = new AutoUpdateManager(tmp, '1.0.0', 'test-host');
        assert.equal(reloaded.getStatus().channel, 'nightly');
        const chk = await reloaded.checkForUpdates({
            entries: [{ version: '1.0.5', channel: 'beta', rolloutPercent: 100 }],
        });
        assert.equal(chk.updateAvailable, true);
        assert.equal(chk.latestVersion, '1.0.5');
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }

    const okPerf = evaluatePerfBudget({ startupMs: 1850, startupBudgetMs: 8000, memoryBudgetMb: 10_000 });
    assert.equal(okPerf.startupWithinBudget, true);
    assert.equal(okPerf.memoryWithinBudget, true);
});

test('Git PR compare URL builder, CONTRIBUTIONS_INVENTORY.csv, demo script & Phase N parity', () => {
    assert.equal(
        buildPullRequestCompareUrl('git@github.com:org/shilpi-ide.git', 'shilpi/feat-1', 'main'),
        'https://github.com/org/shilpi-ide/compare/main...shilpi%2Ffeat-1?expand=1'
    );
    assert.equal(
        buildPullRequestCompareUrl('https://user:token@github.com/org/repo.git', 'agent-fix', 'develop'),
        'https://github.com/org/repo/compare/develop...agent-fix?expand=1'
    );
    assert.equal(
        buildPullRequestCompareUrl('https://gitlab.com/team/app.git', 'wt-branch', 'main'),
        'https://gitlab.com/team/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=wt-branch&merge_request%5Btarget_branch%5D=main'
    );

    const contribCsvPath = path.join(ROOT_DIR, 'docs', 'CONTRIBUTIONS_INVENTORY.csv');
    assert.equal(fs.existsSync(contribCsvPath), true);
    const contribCsv = fs.readFileSync(contribCsvPath, 'utf-8');
    assert.ok(contribCsv.includes('shilpi.shilpi-acp'));
    assert.ok(contribCsv.includes('NEURAL_LIGHT_MONACO_THEME'));

    const demoOut = execFileSync(process.execPath, [path.join(ROOT_DIR, 'scripts', 'demo.mjs')], {
        cwd: ROOT_DIR,
        encoding: 'utf-8',
    });
    assert.ok(demoOut.includes('Offline demo complete'));

    const runner = fs.readFileSync(path.join(DESKTOP_DIR, 'scripts', 'run-all-tests.mjs'), 'utf-8');
    assert.ok(runner.includes("'N'"));
});
