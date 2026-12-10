import fs from 'node:fs';
import { isElectronNodeFallback } from '../utils/toolchain';
import {
    buildDevContainerExecArgs,
    translateWslPath,
    type SshRemoteTarget,
} from './remoteWorkspace';

export type RemoteHostTarget =
    | {
          kind: 'ssh';
          host: string;
          user?: string;
          port?: number;
          remoteWorkspace: string;
          identityFile?: string;
          nodeBinary?: string;
          extraExtensionDirs?: string[];
      }
    | {
          kind: 'container';
          containerId: string;
          remoteWorkspace: string;
          remoteUser?: string;
          nodeBinary?: string;
          env?: Record<string, string>;
          extraExtensionDirs?: string[];
      }
    | {
          kind: 'wsl';
          distro?: string;
          remoteWorkspace: string;
          nodeBinary?: string;
          extraExtensionDirs?: string[];
      }
    | {
          kind: 'local_stdio';
          workerPath: string;
          remoteWorkspace: string;
          nodeExecPath?: string;
          extraExtensionDirs?: string[];
      };

export interface RemoteSpawnSpec {
    command: string;
    args: string[];
    cwd?: string;
    env?: Record<string, string>;
    remoteWorkspace: string;
    transportMode: 'stdio';
}

export interface RemoteLspSpawnSpec {
    command: string;
    args: string[];
    rootUri: string;
    serverName: string;
    languages: string[];
    skipLocalCwd: true;
}

const SAFE_SSH_TOKEN_RE = /^[a-zA-Z0-9_.@:/~\\-]+$/;

export function quotePosixShellArg(val: string): string {
    return `'${String(val || '').replace(/'/g, `'\\''`)}'`;
}

function assertSafeRemoteSshTarget(target: Extract<RemoteHostTarget, { kind: 'ssh' }>): void {
    if (!target.host?.trim() || !SAFE_SSH_TOKEN_RE.test(target.host.trim())) {
        throw new Error(`Unsafe or missing SSH host: ${target.host}`);
    }
    if (target.user && !SAFE_SSH_TOKEN_RE.test(target.user.trim())) {
        throw new Error(`Unsafe SSH user: ${target.user}`);
    }
    if (target.port !== undefined && (!Number.isInteger(target.port) || target.port <= 0 || target.port > 65535)) {
        throw new Error(`Invalid SSH port: ${target.port}`);
    }
}

export function buildSshExecBaseArgs(target: Pick<SshRemoteTarget, 'host' | 'user' | 'port'> & { identityFile?: string }): string[] {
    if (!target.host?.trim() || !SAFE_SSH_TOKEN_RE.test(target.host.trim())) {
        throw new Error(`Unsafe or missing SSH host: ${target.host}`);
    }
    const args: string[] = ['-T', '-o', 'BatchMode=yes'];
    if (target.port) args.push('-p', String(target.port));
    if (target.identityFile?.trim()) args.push('-i', target.identityFile.trim());
    const dest = target.user?.trim() ? `${target.user.trim()}@${target.host.trim()}` : target.host.trim();
    args.push(dest);
    return args;
}

/**
 * Builds a shell-safe remote launch command for `extHostWorker.cjs --stdio` so a remote SSH,
 * Docker container, or WSL target boots an in-target extension host over a single stdio pipe
 * without requiring prior manual file upload.
 */
export function buildRemoteExtHostSpawnSpec(
    target: RemoteHostTarget,
    workerScriptPath: string
): RemoteSpawnSpec {
    if (target.kind === 'local_stdio') {
        const command = target.nodeExecPath || process.execPath;
        return {
            command,
            args: [target.workerPath || workerScriptPath, '--stdio'],
            cwd: target.remoteWorkspace || undefined,
            ...(isElectronNodeFallback(command) ? { env: { ELECTRON_RUN_AS_NODE: '1' } } : {}),
            remoteWorkspace: target.remoteWorkspace,
            transportMode: 'stdio',
        };
    }

    const workerSource = fs.readFileSync(workerScriptPath, 'utf8');
    const sourceB64 = Buffer.from(workerSource, 'utf8').toString('base64');
    const nodeBin = quotePosixShellArg(target.nodeBinary?.trim() || 'node');
    const wsQuoted = quotePosixShellArg(target.remoteWorkspace || '~');
    const loaderJs = `const fs=require('fs'),os=require('os'),path=require('path');const p=path.join(os.tmpdir(),'shilpi-exthost-'+process.pid+'.cjs');fs.writeFileSync(p,Buffer.from('${sourceB64}','base64'));process.once('exit',()=>{try{fs.unlinkSync(p)}catch{}});require(p);`;
    const loaderB64 = Buffer.from(loaderJs, 'utf8').toString('base64');
    const remoteCmd = `cd ${wsQuoted} 2>/dev/null || true; ${nodeBin} -e "eval(Buffer.from('${loaderB64}','base64').toString('utf8'))" -- --stdio`;

    if (target.kind === 'ssh') {
        assertSafeRemoteSshTarget(target);
        return {
            command: 'ssh',
            args: [...buildSshExecBaseArgs(target), remoteCmd],
            remoteWorkspace: target.remoteWorkspace,
            transportMode: 'stdio',
        };
    }

    if (target.kind === 'container') {
        const dockerArgs = buildDevContainerExecArgs({
            containerId: target.containerId,
            workspaceFolder: target.remoteWorkspace,
            remoteUser: target.remoteUser,
            env: target.env,
            commandArgs: ['sh', '-c', remoteCmd],
        });
        return {
            command: 'docker',
            args: dockerArgs,
            remoteWorkspace: target.remoteWorkspace,
            transportMode: 'stdio',
        };
    }

    const wslArgs: string[] = [];
    if (target.distro?.trim()) {
        wslArgs.push('-d', target.distro.trim());
    }
    if (target.remoteWorkspace?.trim()) {
        const translated = translateWslPath(target.remoteWorkspace);
        wslArgs.push('--cd', translated.posixPath || target.remoteWorkspace);
    }
    wslArgs.push('sh', '-c', remoteCmd);
    return {
        command: 'wsl.exe',
        args: wslArgs,
        remoteWorkspace: target.remoteWorkspace,
        transportMode: 'stdio',
    };
}

const REMOTE_LSP_COMMAND_MAP: Record<
    string,
    { serverName: string; shellCmd: string; languages: string[] }
> = {
    ts: {
        serverName: 'typescript-language-server',
        shellCmd: 'typescript-language-server --stdio',
        languages: ['typescript', 'typescriptreact', 'javascript', 'javascriptreact'],
    },
    python: {
        serverName: 'pyright/pylsp',
        shellCmd: 'if command -v pyright-langserver >/dev/null 2>&1; then exec pyright-langserver --stdio; else exec pylsp; fi',
        languages: ['python'],
    },
    rust: {
        serverName: 'rust-analyzer',
        shellCmd: 'rust-analyzer',
        languages: ['rust'],
    },
    go: {
        serverName: 'gopls',
        shellCmd: 'gopls serve',
        languages: ['go'],
    },
    c_cpp: {
        serverName: 'clangd',
        shellCmd: 'clangd --background-index --clang-tidy',
        languages: ['c', 'cpp', 'cuda', 'objective-c', 'objective-cpp'],
    },
};

export function toRemotePosixUri(remotePath: string): string {
    const clean = String(remotePath || '/').replace(/\\/g, '/');
    return clean.startsWith('file://') ? clean : `file://${clean.startsWith('/') ? '' : '/'}${clean}`;
}

/**
 * Resolves a remote `StdioLspClient` launch spec for running language servers directly inside
 * SSH hosts, Docker/DevContainer instances, or WSL distributions.
 */
export function buildRemoteLspSpawnSpec(
    target: RemoteHostTarget,
    languageGroup: string
): RemoteLspSpawnSpec | null {
    const template = REMOTE_LSP_COMMAND_MAP[languageGroup];
    if (!template || target.kind === 'local_stdio') return null;

    const wsPosix = String(target.remoteWorkspace || '/').replace(/\\/g, '/');
    const rootUri = toRemotePosixUri(wsPosix);
    const remoteExec = `cd ${quotePosixShellArg(wsPosix)} 2>/dev/null || true; ${template.shellCmd}`;

    if (target.kind === 'ssh') {
        assertSafeRemoteSshTarget(target);
        return {
            command: 'ssh',
            args: [...buildSshExecBaseArgs(target), remoteExec],
            rootUri,
            serverName: `${template.serverName} (ssh:${target.host})`,
            languages: template.languages,
            skipLocalCwd: true,
        };
    }

    if (target.kind === 'container') {
        const args = buildDevContainerExecArgs({
            containerId: target.containerId,
            workspaceFolder: wsPosix,
            remoteUser: target.remoteUser,
            env: target.env,
            commandArgs: ['sh', '-c', remoteExec],
        });
        return {
            command: 'docker',
            args,
            rootUri,
            serverName: `${template.serverName} (container:${target.containerId})`,
            languages: template.languages,
            skipLocalCwd: true,
        };
    }

    const wslArgs: string[] = [];
    if (target.distro?.trim()) wslArgs.push('-d', target.distro.trim());
    wslArgs.push('sh', '-c', remoteExec);
    return {
        command: 'wsl.exe',
        args: wslArgs,
        rootUri,
        serverName: `${template.serverName} (wsl:${target.distro || 'default'})`,
        languages: template.languages,
        skipLocalCwd: true,
    };
}

/**
 * Translates a local/WSL UNC or Windows file path to the corresponding remote URI for remote LSP
 * diagnostics and navigation requests.
 */
export function mapLocalFilePathToRemoteUri(
    localFilePath: string,
    localRoot: string,
    target: RemoteHostTarget
): string {
    if (target.kind === 'wsl') {
        const tr = translateWslPath(localFilePath);
        if (tr.posixPath) return toRemotePosixUri(tr.posixPath);
    }
    const cleanFile = localFilePath.replace(/\\/g, '/');
    const cleanRoot = localRoot.replace(/\\/g, '/').replace(/\/+$/, '');
    const remoteRoot = target.remoteWorkspace.replace(/\\/g, '/').replace(/\/+$/, '');
    if (cleanRoot && cleanFile.toLowerCase().startsWith(cleanRoot.toLowerCase())) {
        const suffix = cleanFile.slice(cleanRoot.length).replace(/^\/+/, '');
        return toRemotePosixUri(suffix ? `${remoteRoot}/${suffix}` : remoteRoot);
    }
    return toRemotePosixUri(cleanFile);
}
