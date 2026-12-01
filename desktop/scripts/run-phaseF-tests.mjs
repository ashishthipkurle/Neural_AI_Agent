import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopDir = path.resolve(__dirname, '..');
const outFile = path.join(desktopDir, `.tmp-phaseF-${Date.now()}.cjs`);

try {
    await esbuild.build({
        entryPoints: [path.join(desktopDir, 'tests', 'phaseF.test.ts')],
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node22',
        outfile: outFile,
        external: ['electron', 'ws', 'node:test', 'node:assert/strict'],
    });

    const result = spawnSync(process.execPath, ['--test', outFile], {
        cwd: desktopDir,
        stdio: 'inherit',
        timeout: 45_000,
    });

    process.exitCode = result.status ?? 1;
} finally {
    try {
        if (fs.existsSync(outFile)) fs.unlinkSync(outFile);
    } catch {}
}
