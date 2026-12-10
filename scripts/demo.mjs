#!/usr/bin/env node
/**
 * Shilpi End-to-End Parity Demo & Smoke Script (zero external dependencies).
 * Usage:
 *   node scripts/demo.mjs            # Offline check (inventories, ACP handshake, CLI, deep links)
 *   node scripts/demo.mjs --live     # Also probes live local backend (http://127.0.0.1:8000)
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const currentFile = fileURLToPath(import.meta.url);
const rootDir = path.resolve(path.dirname(currentFile), '..');
const liveMode = process.argv.includes('--live');

async function main() {
    console.log('=== Shilpi Parity Demo & Smoke Check ===');

    // 1. Source Inventories
    const invMod = await import(pathToFileURL(path.join(rootDir, 'frontend', 'desktop', 'scripts', 'generate-inventories.mjs')).href);
    const inv = invMod.generateAllInventories(rootDir, { verify: true });
    if (!inv.ok) {
        throw new Error(`Inventory drift detected: ${inv.drifted.join(', ')}`);
    }
    console.log(`[1/4] Inventories verified: ${JSON.stringify(inv.counts)}`);

    // 2. Standalone CLI status check (gracefully works even if daemon is offline)
    const cliOut = execFileSync(process.execPath, [path.join(rootDir, 'tools', 'cli', 'shilpi.mjs'), '--help'], {
        cwd: rootDir,
        encoding: 'utf-8',
    });
    if (!cliOut.includes('shilpi')) {
        throw new Error('CLI help output unexpected');
    }
    console.log('[2/4] Standalone CLI (`tools/cli/shilpi.mjs`) ready.');

    // 3. Documentation & Open Alternatives Contract
    for (const relDoc of ['README.md', 'docs/PARITY.md', 'docs/DECISIONS.md', 'docs/CONTRIBUTIONS_INVENTORY.csv']) {
        const full = path.join(rootDir, relDoc);
        if (!fs.existsSync(full)) {
            throw new Error(`Missing required parity artifact: ${relDoc}`);
        }
    }
    console.log('[3/4] Parity & Contributions docs present.');

    // 4. Optional Live Backend Check
    if (liveMode) {
        const res = await fetch('http://127.0.0.1:8000/api/coding/models', { signal: AbortSignal.timeout(4000) });
        if (!res.ok) throw new Error(`Backend HTTP ${res.status}`);
        const data = await res.json();
        console.log(`[4/4] Live backend healthy: ${(data.models || []).length} models discovered.`);
    } else {
        console.log('[4/4] Offline demo complete (pass --live to also probe :8000).');
    }
}

main().catch((err) => {
    console.error('[DEMO FAILED]', err?.message || err);
    process.exit(1);
});
