import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_DIR = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

const electronBin = require(path.join(DESKTOP_DIR, 'node_modules', 'electron'));
const mainBundle = path.join(DESKTOP_DIR, 'out', 'main', 'index.js');
const mainScript = path.join(DESKTOP_DIR, 'scripts', 'ui-smoke-main.cjs');
const indexHtml = path.join(DESKTOP_DIR, 'out', 'renderer', 'index.html');

if (!fs.existsSync(indexHtml) || !fs.existsSync(mainBundle)) {
    console.error(`Built Electron bundle missing under ${path.dirname(mainBundle)}. Run: npm --prefix desktop run build`);
    process.exit(1);
}

const cleanEnv = { ...process.env };
delete cleanEnv.ELECTRON_RUN_AS_NODE;

// 1. Verify the REAL compiled main process (`out/main/index.js`) boots cleanly without missing modules or rejections
const smokeUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-main-boot-'));
let mainBootRes;
try {
    mainBootRes = spawnSync(electronBin, ['--no-sandbox', mainBundle], {
        cwd: DESKTOP_DIR,
        env: {
            ...cleanEnv,
            SHILPI_SMOKE_MAIN_EXIT: '1',
            SHILPI_ALLOW_MULTI_INSTANCE: '1',
            SHILPI_SMOKE_USER_DATA: smokeUserData,
        },
        encoding: 'utf8',
        timeout: 25_000,
    });
} finally {
    fs.rmSync(smokeUserData, { recursive: true, force: true });
}
if (mainBootRes.error || mainBootRes.status !== 0 || !String(mainBootRes.stdout || '').includes('MAIN_BOOT_SMOKE_OK')) {
    console.error('Compiled main-process boot check failed:', {
        status: mainBootRes.status,
        error: mainBootRes.error?.message,
        stdout: mainBootRes.stdout,
        stderr: mainBootRes.stderr,
    });
    process.exit(mainBootRes.status || 1);
}
console.log('MAIN_BOOT_SMOKE_OK');

// 2. Run Chromium UI layout/DOM regression harness
const res = spawnSync(electronBin, ['--no-sandbox', mainScript], {
    cwd: DESKTOP_DIR,
    env: cleanEnv,
    stdio: 'inherit',
    timeout: 45_000,
});

if (res.error) {
    console.error('Failed launching Electron UI smoke test:', res.error);
    process.exit(1);
}
process.exit(res.status ?? 1);
