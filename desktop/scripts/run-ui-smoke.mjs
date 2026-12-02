import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_DIR = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

const electronBin = require(path.join(DESKTOP_DIR, 'node_modules', 'electron'));
const mainScript = path.join(DESKTOP_DIR, 'scripts', 'ui-smoke-main.cjs');
const indexHtml = path.join(DESKTOP_DIR, 'out', 'renderer', 'index.html');

if (!fs.existsSync(indexHtml)) {
    console.error(`Built renderer missing at ${indexHtml}. Run: npm --prefix desktop run build`);
    process.exit(1);
}

const cleanEnv = { ...process.env };
delete cleanEnv.ELECTRON_RUN_AS_NODE;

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
