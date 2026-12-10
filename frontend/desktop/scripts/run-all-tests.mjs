import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopDir = path.resolve(__dirname, '..');

const args = new Set(process.argv.slice(2));
const includeLive = args.has('--live');

const PHASES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P'];
const results = [];

const env = {
    ...process.env,
    ...(includeLive ? { SUTRA_SKIP_LIVE: '0' } : { SUTRA_SKIP_LIVE: '1' }),
};

console.log(`Running Shilpi Desktop Verification Suite (${includeLive ? 'live + unit' : 'offline unit mode, SUTRA_SKIP_LIVE=1'})`);

for (const phase of PHASES) {
    const scriptPath = path.join(__dirname, `run-phase${phase}-tests.mjs`);
    console.log(`\n=== Phase ${phase} ===`);
    const started = Date.now();
    const childArgs = includeLive ? [scriptPath, '--live'] : [scriptPath];
    const res = spawnSync(process.execPath, childArgs, {
        cwd: desktopDir,
        env,
        stdio: 'inherit',
        timeout: 90_000,
    });
    const ok = res.status === 0;
    results.push({
        phase,
        ok,
        status: res.status ?? 1,
        durationMs: Date.now() - started,
    });
}

console.log('\n=== Suite Summary ===');
for (const r of results) {
    console.log(`Phase ${r.phase}: ${r.ok ? 'PASS' : `FAIL (exit ${r.status})`} [${r.durationMs}ms]`);
}

if (results.some((r) => !r.ok)) {
    process.exitCode = 1;
}
