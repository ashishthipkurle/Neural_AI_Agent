import esbuild from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopDir = path.resolve(__dirname, '..');
const outFile = path.join(desktopDir, `.tmp-phaseA-${Date.now()}.cjs`);

const electronStubPlugin = {
    name: 'electron-test-stub',
    setup(build) {
        build.onResolve({ filter: /^electron$/ }, () => ({
            path: 'electron-stub',
            namespace: 'electron-stub',
        }));
        build.onLoad({ filter: /.*/, namespace: 'electron-stub' }, () => ({
            contents: `
                module.exports = {
                    BrowserWindow: { fromWebContents: () => null },
                    ipcMain: { handle: () => {}, removeHandler: () => {} },
                    dialog: {},
                    app: { getAppPath: () => process.cwd() }
                };
            `,
            loader: 'js',
        }));
    },
};

try {
    await esbuild.build({
        entryPoints: [path.join(desktopDir, 'tests', 'phaseA.test.ts')],
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node22',
        outfile: outFile,
        external: ['ws', 'node:test', 'node:assert/strict'],
        plugins: [electronStubPlugin],
    });

    const isLive = process.argv.includes('--live');
    const env = { ...process.env };
    if (!isLive) {
        env.SUTRA_SKIP_LIVE = '1';
    }

    const result = spawnSync(process.execPath, ['--test', outFile], {
        cwd: desktopDir,
        stdio: 'inherit',
        env,
        timeout: isLive ? 120_000 : 30_000,
    });

    process.exitCode = result.status ?? 1;
} finally {
    try {
        if (fs.existsSync(outFile)) fs.unlinkSync(outFile);
    } catch {}
}
