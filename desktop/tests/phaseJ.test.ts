import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { buildSanitizedElectronEnv, resolveElectronViteEntry } from '../scripts/launch-electron.mjs';

const DESKTOP_DIR = path.resolve(process.cwd());
const ROOT_DIR = path.resolve(DESKTOP_DIR, '..');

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
    assert.ok(startBat.includes('set ELECTRON_RUN_AS_NODE='));

    const restartBat = fs.readFileSync(path.join(ROOT_DIR, 'force-restart.bat'), 'utf-8');
    assert.ok(!/taskkill\s+\/F\s+\/IM\s+node\.exe/i.test(restartBat));
    assert.ok(!/taskkill\s+\/F\s+\/IM\s+python\.exe/i.test(restartBat));
    assert.ok(restartBat.includes('agent\\.api_server'));

    const gitignore = fs.readFileSync(path.join(ROOT_DIR, '.gitignore'), 'utf-8');
    assert.ok(gitignore.includes('*.tsbuildinfo'));
    assert.ok(gitignore.includes('desktop/.tmp-phase*.cjs'));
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
