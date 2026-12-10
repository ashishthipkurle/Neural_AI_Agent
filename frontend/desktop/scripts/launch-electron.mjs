import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MODULE_DIR = (() => {
    try {
        if (import.meta?.url) return path.dirname(fileURLToPath(import.meta.url));
    } catch {}
    return path.resolve(process.cwd(), 'scripts');
})();
const DEFAULT_DESKTOP_DIR = path.resolve(MODULE_DIR, '..');

export function buildSanitizedElectronEnv(baseEnv = process.env) {
    const clean = { ...baseEnv };
    delete clean.ELECTRON_RUN_AS_NODE;
    return clean;
}

export function resolveElectronViteEntry(desktopDir = DEFAULT_DESKTOP_DIR) {
    return path.join(desktopDir, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js');
}

export function main(argv = process.argv.slice(2)) {
    const entry = resolveElectronViteEntry(DEFAULT_DESKTOP_DIR);
    if (!fs.existsSync(entry)) {
        console.error(`electron-vite binary not found at ${entry}`);
        process.exit(1);
    }
    const modeArgs = argv.length > 0 ? argv : ['dev'];
    const child = spawn(process.execPath, [entry, ...modeArgs], {
        cwd: DEFAULT_DESKTOP_DIR,
        env: buildSanitizedElectronEnv(process.env),
        stdio: 'inherit',
    });
    child.on('exit', (code, signal) => {
        if (signal) process.exit(1);
        process.exit(code ?? 0);
    });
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
    main();
}
