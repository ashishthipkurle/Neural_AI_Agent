#!/usr/bin/env node
/**
 * Windows Authenticode signing hook for electron-builder (`win.sign`) and CLI checks.
 * Signs binaries with `signtool.exe` when `CSC_LINK` / `WIN_CSC_LINK` / `SHILPI_CSC_LINK`
 * or `SHILPI_CERT_THUMBPRINT` is configured, optionally creates a local self-signed dev cert
 * when `SHILPI_ALLOW_SELF_SIGNED=1`, and skips gracefully on unsigned local dev builds unless
 * `SHILPI_REQUIRE_SIGNATURE=1` is set in release CI.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const currentFile =
    typeof __filename !== 'undefined' ? __filename : fileURLToPath(import.meta.url);

export function findSignToolExecutable() {
    if (process.platform !== 'win32') return null;
    const explicit = process.env.SHILPI_SIGNTOOL_PATH?.trim();
    if (explicit && fs.existsSync(explicit)) return explicit;

    const kitsRoot = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin';
    if (!fs.existsSync(kitsRoot)) return null;
    try {
        const versions = fs
            .readdirSync(kitsRoot, { withFileTypes: true })
            .filter((d) => d.isDirectory())
            .map((d) => d.name)
            .sort()
            .reverse();
        for (const ver of versions) {
            for (const arch of ['x64', 'x86', 'arm64']) {
                const candidate = path.join(kitsRoot, ver, arch, 'signtool.exe');
                if (fs.existsSync(candidate)) return candidate;
            }
        }
    } catch {
        return null;
    }
    return null;
}

export function resolveSigningConfig(env = process.env) {
    const rawLink = (
        env.SHILPI_CSC_LINK ||
        env.WIN_CSC_LINK ||
        env.CSC_LINK ||
        ''
    ).trim();
    const password = (
        env.SHILPI_CSC_PASSWORD ||
        env.WIN_CSC_KEY_PASSWORD ||
        env.CSC_KEY_PASSWORD ||
        ''
    ).trim();
    const thumbprint = (env.SHILPI_CERT_THUMBPRINT || '').trim();
    const timestampServer = (env.SHILPI_TIMESTAMP_SERVER || 'http://timestamp.digicert.com').trim();
    const allowSelfSigned = env.SHILPI_ALLOW_SELF_SIGNED === '1';
    const requireSignature = env.SHILPI_REQUIRE_SIGNATURE === '1';

    if (rawLink) {
        let pfxPath = rawLink;
        let tempPfxPath = null;
        if (!fs.existsSync(rawLink)) {
            const cleanB64 = rawLink.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
            tempPfxPath = path.join(os.tmpdir(), `shilpi-csc-${process.pid}-${Date.now()}.pfx`);
            fs.writeFileSync(tempPfxPath, Buffer.from(cleanB64, 'base64'));
            pfxPath = tempPfxPath;
        }
        return {
            configured: true,
            mode: 'pfx',
            pfxPath,
            tempPfxPath,
            password,
            timestampServer,
            requireSignature,
        };
    }

    if (thumbprint) {
        return {
            configured: true,
            mode: 'thumbprint',
            thumbprint,
            timestampServer,
            requireSignature,
        };
    }

    if (allowSelfSigned) {
        return {
            configured: true,
            mode: 'self-signed',
            timestampServer,
            requireSignature,
        };
    }

    return {
        configured: false,
        mode: 'none',
        timestampServer,
        requireSignature,
    };
}

export function buildSignToolArgs(filePath, signingCfg, hashAlg = 'sha256') {
    const args = ['sign', '/fd', hashAlg];
    if (signingCfg.mode === 'pfx') {
        args.push('/f', signingCfg.pfxPath);
        if (signingCfg.password) args.push('/p', signingCfg.password);
        args.push('/tr', signingCfg.timestampServer, '/td', hashAlg);
    } else if (signingCfg.mode === 'thumbprint') {
        args.push('/sha1', signingCfg.thumbprint, '/tr', signingCfg.timestampServer, '/td', hashAlg);
    }
    args.push(filePath);
    return args;
}

export default async function sign(configuration) {
    const targetPath = typeof configuration === 'string' ? configuration : configuration?.path;
    if (!targetPath) return;

    const cfg = resolveSigningConfig(process.env);
    if (!cfg.configured) {
        if (cfg.requireSignature) {
            throw new Error(
                `[sign-windows] SHILPI_REQUIRE_SIGNATURE=1 but no certificate was provided (WIN_CSC_LINK / CSC_LINK / SHILPI_CERT_THUMBPRINT).`
            );
        }
        console.warn(`[sign-windows] Skipping Authenticode signing for ${path.basename(targetPath)} (no CSC_LINK / WIN_CSC_LINK configured).`);
        return;
    }

    if (process.platform !== 'win32') {
        console.warn(`[sign-windows] Windows signing skipped on non-win32 host (${process.platform}).`);
        return;
    }

    if (cfg.mode === 'self-signed') {
        const subject = process.env.SHILPI_SELF_SIGNED_SUBJECT || 'CN=Shilpi Dev Test';
        const psScript = [
            `$cert = Get-ChildItem Cert:\\CurrentUser\\My -CodeSigningCert | Where-Object { $_.Subject -eq '${subject}' } | Select-Object -First 1`,
            `if (-not $cert) { $cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject '${subject}' -CertStoreLocation Cert:\\CurrentUser\\My }`,
            `Set-AuthenticodeSignature -FilePath '${targetPath.replace(/'/g, "''")}' -Certificate $cert -HashAlgorithm SHA256 | Out-Null`,
        ].join('; ');
        execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
            stdio: 'inherit',
        });
        console.log(`[sign-windows] Signed with self-signed development certificate: ${targetPath}`);
        return;
    }

    const signtool = findSignToolExecutable();
    if (!signtool) {
        throw new Error('[sign-windows] signtool.exe not found in Windows Kits 10 SDK.');
    }
    try {
        const hash = (typeof configuration === 'object' && configuration?.hash) || 'sha256';
        const args = buildSignToolArgs(targetPath, cfg, hash);
        execFileSync(signtool, args, { stdio: 'inherit' });
        console.log(`[sign-windows] Signed (${hash}): ${targetPath}`);
    } finally {
        if (cfg.tempPfxPath && fs.existsSync(cfg.tempPfxPath)) {
            try { fs.unlinkSync(cfg.tempPfxPath); } catch {}
        }
    }
}

const isCli =
    typeof process !== 'undefined' &&
    Boolean(process.argv[1]) &&
    /sign-windows\.m?js$/i.test(process.argv[1]) &&
    path.resolve(process.argv[1]) === path.resolve(currentFile);
if (isCli) {
    const args = process.argv.slice(2);
    if (args.includes('--status')) {
        console.log(JSON.stringify({
            signtool: findSignToolExecutable(),
            config: { ...resolveSigningConfig(process.env), password: '***', tempPfxPath: undefined },
        }, null, 2));
    } else if (args[0]) {
        sign({ path: args[0], hash: 'sha256' }).catch((err) => {
            console.error(err.message);
            process.exit(1);
        });
    } else {
        console.log('Usage: node scripts/sign-windows.mjs [--status | <binary-path>]');
    }
}
