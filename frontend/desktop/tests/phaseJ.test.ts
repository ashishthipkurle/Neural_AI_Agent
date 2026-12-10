import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { buildSanitizedElectronEnv, resolveElectronViteEntry } from '../scripts/launch-electron.mjs';

const DESKTOP_DIR = path.resolve(process.cwd());
const ROOT_DIR = path.resolve(DESKTOP_DIR, '../..');

test('launch-electron wrapper strips ELECTRON_RUN_AS_NODE while preserving runtime env', () => {
    const dirtyEnv = {
        PATH: 'C:\\Windows\\System32',
        OLLAMA_VULKAN: '1',
        ELECTRON_RUN_AS_NODE: '1',
    };
    const sanitized = buildSanitizedElectronEnv(dirtyEnv);
    assert.equal('ELECTRON_RUN_AS_NODE' in sanitized, false);
    assert.equal(sanitized.OLLAMA_VULKAN, '1');
    assert.equal(dirtyEnv.ELECTRON_RUN_AS_NODE, '1');

    const viteEntry = resolveElectronViteEntry(DESKTOP_DIR);
    assert.ok(fs.existsSync(viteEntry), `Expected electron-vite CLI at ${viteEntry}`);
});

test('Launcher batch files, desktop package scripts, and gitignore harden release workflow', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(DESKTOP_DIR, 'package.json'), 'utf-8'));
    assert.equal(pkg.scripts.dev, 'node scripts/launch-electron.mjs dev');
    assert.equal(pkg.scripts.start, 'node scripts/launch-electron.mjs preview');
    assert.equal(pkg.scripts.test, 'node scripts/run-all-tests.mjs');
    assert.equal(pkg.scripts['test:live'], 'node scripts/run-all-tests.mjs --live');
    assert.ok(String(pkg.scripts.dist).includes('electron-builder'));
    assert.ok(pkg.build?.appId);

    const startBat = fs.readFileSync(path.join(ROOT_DIR, 'start-all.bat'), 'utf-8');
    assert.ok(
        startBat.includes('set "ELECTRON_RUN_AS_NODE="') || startBat.includes('set ELECTRON_RUN_AS_NODE='),
        'start-all.bat must clear ELECTRON_RUN_AS_NODE'
    );
    assert.ok(!/(?<!\r)\n/.test(startBat), 'start-all.bat must use CRLF line endings');

    const restartBat = fs.readFileSync(path.join(ROOT_DIR, 'force-restart.bat'), 'utf-8');
    assert.ok(!/taskkill\s+\/F\s+\/IM\s+node\.exe/i.test(restartBat));
    assert.ok(!/taskkill\s+\/F\s+\/IM\s+python\.exe/i.test(restartBat));
    assert.ok(!/(?<!\r)\n/.test(restartBat), 'force-restart.bat must use CRLF line endings');
    assert.ok(!/[()]/.test(restartBat), 'force-restart.bat should stay parenthesis-free for cmd.exe safety');
    for (const line of restartBat.split(/\r\n/)) {
        if (/^\s*echo\b/i.test(line)) {
            assert.ok(!/&/.test(line), `force-restart.bat echo line must not contain unquoted &: ${line}`);
        }
    }
    assert.ok(restartBat.includes('stop-shilpi-services.ps1'));

    const stopPs1 = fs.readFileSync(path.join(DESKTOP_DIR, 'scripts', 'stop-shilpi-services.ps1'), 'utf-8');
    assert.ok(stopPs1.includes('agent\\.api_server'));
    assert.ok(stopPs1.includes('Get-AncestorProcessIds'));

    const gitignore = fs.readFileSync(path.join(ROOT_DIR, '.gitignore'), 'utf-8');
    assert.ok(gitignore.includes('*.tsbuildinfo'));
    assert.ok(gitignore.includes('frontend/desktop/.tmp-phase*.cjs'));
});

test('Windows batch launchers parse and dry-run cleanly under cmd.exe', async (t) => {
    if (process.platform !== 'win32') {
        t.skip('Windows batch execution test skipped on non-Windows hosts');
        return;
    }

    const { execFileSync } = await import('node:child_process');
    const restartBatPath = path.join(ROOT_DIR, 'force-restart.bat');
    const startBatPath = path.join(ROOT_DIR, 'start-all.bat');
    const stopPs1Path = path.join(DESKTOP_DIR, 'scripts', 'stop-shilpi-services.ps1');

    const defaultDryRun = execFileSync('cmd.exe', ['/d', '/c', restartBatPath, '/dry-run'], {
        cwd: ROOT_DIR,
        encoding: 'utf-8',
    });
    assert.ok(defaultDryRun.includes('SAFE RESTART - SHILPI SERVICES'));
    assert.ok(defaultDryRun.includes('Keeping existing Ollama instance'));
    assert.ok(defaultDryRun.includes('[DRY-RUN] Syntax and argument parsing OK.'));
    assert.ok(!/unexpected at this time/i.test(defaultDryRun));

    const allDryRun = execFileSync('cmd.exe', ['/d', '/c', restartBatPath, '/all', '/dry-run'], {
        cwd: ROOT_DIR,
        encoding: 'utf-8',
    });
    assert.ok(allDryRun.includes('[1/4] Stopping Ollama...'));
    assert.ok(allDryRun.includes('[DRY-RUN] Syntax and argument parsing OK.'));
    assert.ok(!/unexpected at this time/i.test(allDryRun));

    const stopDryRun = execFileSync('cmd.exe', ['/d', '/c', restartBatPath, '/stop', '/dry-run'], {
        cwd: ROOT_DIR,
        encoding: 'utf-8',
    });
    assert.ok(stopDryRun.includes('Stop-only requested; skipping startup.'));
    assert.ok(!/unexpected at this time/i.test(stopDryRun));

    const startDryRun = execFileSync('cmd.exe', ['/d', '/c', startBatPath, '/dry-run'], {
        cwd: ROOT_DIR,
        encoding: 'utf-8',
    });
    assert.ok(startDryRun.includes('[DRY-RUN] start-all.bat syntax OK.'));
    assert.ok(!/unexpected at this time/i.test(startDryRun));

    const psDryRun = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', stopPs1Path, '-DryRun'],
        { cwd: ROOT_DIR, encoding: 'utf-8' }
    );
    assert.match(psDryRun, /No active Shilpi processes found|Would stop PID/i);
});

test('Unified test runner registers Phases A through J', () => {
    const allRunner = fs.readFileSync(path.join(DESKTOP_DIR, 'scripts', 'run-all-tests.mjs'), 'utf-8');
    for (const p of ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J']) {
        assert.ok(allRunner.includes(`'${p}'`), `Missing phase ${p} in run-all-tests.mjs`);
        assert.ok(
            fs.existsSync(path.join(DESKTOP_DIR, 'scripts', `run-phase${p}-tests.mjs`)),
            `Missing run-phase${p}-tests.mjs`
        );
    }
});
