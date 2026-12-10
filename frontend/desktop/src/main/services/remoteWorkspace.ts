import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseJsonc } from '../utils/jsonc';

const execFileAsync = promisify(execFile);

export interface DevContainerConfig {
    name?: string;
    image?: string;
    dockerFile?: string;
    build?: {
        dockerfile?: string;
        context?: string;
        args?: Record<string, string>;
    };
    dockerComposeFile?: string | string[];
    service?: string;
    workspaceFolder?: string;
    remoteUser?: string;
    forwardPorts: Array<number | string>;
    remoteEnv: Record<string, string>;
    containerEnv: Record<string, string>;
    postCreateCommand?: string | string[] | Record<string, string | string[]>;
    vscodeExtensions: string[];
    vscodeSettings: Record<string, unknown>;
    configPath?: string;
}

export interface DevContainerDetectionResult {
    found: boolean;
    configPath?: string;
    config?: DevContainerConfig;
    error?: string;
}

export interface WslPathTranslation {
    isWsl: boolean;
    distro?: string;
    posixPath?: string;
    windowsUncPath?: string;
    mountedWindowsPath?: string;
    mountedWslPath?: string;
}

export interface SshRemoteTarget {
    host: string;
    user?: string;
    port?: number;
    remotePath?: string;
}

export interface RemoteWorkspaceProfile {
    id: string;
    name: string;
    kind: 'ssh' | 'wsl' | 'devcontainer';
    host?: string;
    user?: string;
    port?: number;
    distro?: string;
    remotePath: string;
    createdAt: number;
}

export interface RemoteEnvironmentSnapshot {
    workspaceRoot: string | null;
    devContainer: DevContainerDetectionResult;
    wslPath: WslPathTranslation | null;
    dockerAvailable: boolean;
    dockerVersion?: string;
    wslAvailable: boolean;
    wslDistros: string[];
    sshExampleCommands?: {
        headlessRun: string;
        acpTunnel: string;
        remotePair: string;
    };
}

const SAFE_SSH_FIELD_RE = /^[A-Za-z0-9._:@\-/\\~+]+$/;

function stringRecord(raw: unknown): Record<string, string> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (v !== undefined && v !== null) out[k] = String(v);
    }
    return out;
}

export function parseDevContainerConfig(rawJsonc: string, configPath?: string): DevContainerConfig {
    const parsed = parseJsonc<Record<string, any>>(rawJsonc || '{}') || {};
    const customizations = parsed.customizations && typeof parsed.customizations === 'object' ? parsed.customizations : {};
    const vscodeCustom =
        customizations.vscode && typeof customizations.vscode === 'object' ? customizations.vscode : {};

    const extList = [
        ...(Array.isArray(vscodeCustom.extensions) ? vscodeCustom.extensions : []),
        ...(Array.isArray(parsed.extensions) ? parsed.extensions : []),
    ]
        .map((e) => String(e || '').trim())
        .filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);

    const vscodeSettings =
        vscodeCustom.settings && typeof vscodeCustom.settings === 'object' && !Array.isArray(vscodeCustom.settings)
            ? { ...(vscodeCustom.settings as Record<string, unknown>) }
            : parsed.settings && typeof parsed.settings === 'object' && !Array.isArray(parsed.settings)
              ? { ...(parsed.settings as Record<string, unknown>) }
              : {};

    const forwardPorts = Array.isArray(parsed.forwardPorts)
        ? parsed.forwardPorts.filter((p: unknown) => typeof p === 'number' || typeof p === 'string')
        : [];

    const buildObj =
        parsed.build && typeof parsed.build === 'object' && !Array.isArray(parsed.build)
            ? {
                  dockerfile: typeof parsed.build.dockerfile === 'string' ? parsed.build.dockerfile : undefined,
                  context: typeof parsed.build.context === 'string' ? parsed.build.context : undefined,
                  args: stringRecord(parsed.build.args),
              }
            : undefined;

    return {
        name: typeof parsed.name === 'string' ? parsed.name : undefined,
        image: typeof parsed.image === 'string' ? parsed.image : undefined,
        dockerFile: typeof parsed.dockerFile === 'string' ? parsed.dockerFile : buildObj?.dockerfile,
        build: buildObj,
        dockerComposeFile: parsed.dockerComposeFile,
        service: typeof parsed.service === 'string' ? parsed.service : undefined,
        workspaceFolder: typeof parsed.workspaceFolder === 'string' ? parsed.workspaceFolder : undefined,
        remoteUser: typeof parsed.remoteUser === 'string' ? parsed.remoteUser : undefined,
        forwardPorts,
        remoteEnv: stringRecord(parsed.remoteEnv),
        containerEnv: stringRecord(parsed.containerEnv),
        postCreateCommand: parsed.postCreateCommand,
        vscodeExtensions: extList,
        vscodeSettings,
        configPath,
    };
}

export function detectDevContainer(workspaceRoot?: string | null): DevContainerDetectionResult {
    const root = (workspaceRoot || '').trim();
    if (!root) return { found: false };
    const candidates = [
        path.join(root, '.devcontainer', 'devcontainer.json'),
        path.join(root, '.devcontainer.json'),
    ];
    for (const cand of candidates) {
        try {
            if (!fs.existsSync(cand) || !fs.statSync(cand).isFile()) continue;
            const raw = fs.readFileSync(cand, 'utf-8');
            const config = parseDevContainerConfig(raw, cand);
            return { found: true, configPath: cand, config };
        } catch (err: any) {
            return {
                found: true,
                configPath: cand,
                error: err?.message || 'Failed to parse devcontainer.json',
            };
        }
    }
    return { found: false };
}

export function buildDevContainerExecArgs(options: {
    containerId: string;
    commandArgs: string[];
    workspaceFolder?: string;
    remoteUser?: string;
    env?: Record<string, string>;
}): string[] {
    const cid = String(options.containerId || '').trim();
    if (!cid) throw new Error('Container ID or name is required.');
    const args: string[] = ['exec', '-i'];
    if (options.remoteUser?.trim()) {
        args.push('-u', options.remoteUser.trim());
    }
    if (options.workspaceFolder?.trim()) {
        args.push('-w', options.workspaceFolder.trim());
    }
    if (options.env) {
        for (const [k, v] of Object.entries(options.env)) {
            if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
                args.push('-e', `${k}=${String(v ?? '')}`);
            }
        }
    }
    args.push(cid, ...options.commandArgs);
    return args;
}

export function isWslUncPath(rawPath: string): boolean {
    const clean = (rawPath || '').trim().replace(/\//g, '\\');
    return /^\\\\wsl(?:\.localhost|\$)\\[^\\]+/i.test(clean);
}

export function translateWslPath(rawPath: string, defaultDistro = 'Ubuntu'): WslPathTranslation {
    const trimmed = (rawPath || '').trim();
    if (!trimmed) {
        return { isWsl: false };
    }

    const slashNorm = trimmed.replace(/\//g, '\\');
    const uncMatch = slashNorm.match(/^\\\\wsl(?:\.localhost|\$)\\([^\\]+)(.*)$/i);
    if (uncMatch) {
        const distro = uncMatch[1];
        const rest = (uncMatch[2] || '').replace(/\\/g, '/') || '/';
        const posixPath = rest.startsWith('/') ? rest : `/${rest}`;
        return {
            isWsl: true,
            distro,
            posixPath,
            windowsUncPath: `\\\\wsl.localhost\\${distro}${posixPath.replace(/\//g, '\\')}`,
        };
    }

    const mntMatch = trimmed.replace(/\\/g, '/').match(/^\/mnt\/([a-zA-Z])(?:\/(.*))?$/);
    if (mntMatch) {
        const drive = mntMatch[1].toUpperCase();
        const sub = (mntMatch[2] || '').replace(/\//g, '\\');
        return {
            isWsl: true,
            posixPath: trimmed.replace(/\\/g, '/'),
            mountedWindowsPath: sub ? `${drive}:\\${sub}` : `${drive}:\\`,
        };
    }

    const winDriveMatch = trimmed.match(/^([a-zA-Z]):[\\/](.*)$/);
    if (winDriveMatch) {
        const driveLow = winDriveMatch[1].toLowerCase();
        const subPosix = winDriveMatch[2].replace(/\\/g, '/').replace(/^\/+/, '');
        const mountedWslPath = subPosix ? `/mnt/${driveLow}/${subPosix}` : `/mnt/${driveLow}`;
        return {
            isWsl: false,
            mountedWindowsPath: `${winDriveMatch[1].toUpperCase()}:\\${winDriveMatch[2].replace(/\//g, '\\')}`,
            mountedWslPath,
        };
    }

    if (trimmed.startsWith('/')) {
        return {
            isWsl: true,
            distro: defaultDistro,
            posixPath: trimmed,
            windowsUncPath: `\\\\wsl.localhost\\${defaultDistro}${trimmed.replace(/\//g, '\\')}`,
        };
    }

    return { isWsl: false };
}

export function parseSshTarget(rawTarget: string): SshRemoteTarget {
    const trimmed = (rawTarget || '').trim();
    if (!trimmed) {
        throw new Error('SSH target is required (e.g. user@host:/path/to/repo).');
    }
    if (!SAFE_SSH_FIELD_RE.test(trimmed)) {
        throw new Error('SSH target contains disallowed shell characters.');
    }

    if (trimmed.toLowerCase().startsWith('ssh://')) {
        const parsed = new URL(trimmed);
        const host = parsed.hostname;
        if (!host) throw new Error('Missing SSH hostname.');
        const port = parsed.port ? Number(parsed.port) : undefined;
        return {
            host,
            user: parsed.username ? decodeURIComponent(parsed.username) : undefined,
            port: Number.isFinite(port) && (port as number) > 0 ? port : undefined,
            remotePath: parsed.pathname && parsed.pathname !== '/' ? decodeURIComponent(parsed.pathname) : undefined,
        };
    }

    let rest = trimmed;
    let user: string | undefined;
    const atIdx = rest.indexOf('@');
    if (atIdx > 0) {
        user = rest.slice(0, atIdx);
        rest = rest.slice(atIdx + 1);
    }

    let host = rest;
    let remotePath: string | undefined;
    const colonIdx = rest.indexOf(':');
    if (colonIdx > 0) {
        host = rest.slice(0, colonIdx);
        remotePath = rest.slice(colonIdx + 1) || undefined;
    }

    if (!host) throw new Error('Missing SSH hostname.');
    return { host, user, remotePath };
}

function quotePosixArg(val: string): string {
    return `'${String(val || '').replace(/'/g, `'\\''`)}'`;
}

export function buildSshRemoteCommands(
    target: SshRemoteTarget,
    options?: { localRemotePort?: number; remoteWorkspace?: string; prompt?: string }
): {
    headlessRun: string;
    acpTunnel: string;
    remotePair: string;
} {
    const dest = target.user ? `${target.user}@${target.host}` : target.host;
    const portFlag = target.port ? ` -p ${target.port}` : '';
    const ws = options?.remoteWorkspace || target.remotePath || '~/workspace';
    const prompt = options?.prompt || 'Audit workspace issues';
    const port = options?.localRemotePort && options.localRemotePort > 0 ? options.localRemotePort : 8787;

    const headlessRun = `ssh${portFlag} ${dest} ${quotePosixArg(`cd ${quotePosixArg(ws)} && shilpi -p ${quotePosixArg(prompt)}`)}`;
    const acpTunnel = `ssh${portFlag} ${dest} ${quotePosixArg(`cd ${quotePosixArg(ws)} && python -m agent.acp_server`)}`;
    const remotePair = `ssh${portFlag} -N -R ${port}:127.0.0.1:${port} ${dest}`;

    return { headlessRun, acpTunnel, remotePair };
}

export class RemoteProfilesStore {
    private readonly filePath: string;

    constructor(baseDir: string) {
        fs.mkdirSync(baseDir, { recursive: true });
        this.filePath = path.join(baseDir, 'remote-profiles.json');
    }

    list(): RemoteWorkspaceProfile[] {
        try {
            if (!fs.existsSync(this.filePath)) return [];
            const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
            return Array.isArray(raw?.profiles) ? raw.profiles : [];
        } catch {
            return [];
        }
    }

    save(input: Omit<RemoteWorkspaceProfile, 'id' | 'createdAt'> & { id?: string }): RemoteWorkspaceProfile {
        const list = this.list();
        const profile: RemoteWorkspaceProfile = {
            id: input.id?.trim() || `rem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name: String(input.name || input.host || input.distro || 'Remote Workspace').trim(),
            kind: input.kind,
            host: input.host?.trim() || undefined,
            user: input.user?.trim() || undefined,
            port: input.port,
            distro: input.distro?.trim() || undefined,
            remotePath: String(input.remotePath || '').trim() || '~',
            createdAt: Date.now(),
        };
        const idx = list.findIndex((p) => p.id === profile.id);
        if (idx >= 0) list[idx] = profile;
        else list.unshift(profile);
        fs.writeFileSync(this.filePath, JSON.stringify({ version: 1, profiles: list }, null, 2), 'utf-8');
        return profile;
    }

    delete(id: string): boolean {
        const list = this.list();
        const next = list.filter((p) => p.id !== id);
        if (next.length === list.length) return false;
        fs.writeFileSync(this.filePath, JSON.stringify({ version: 1, profiles: next }, null, 2), 'utf-8');
        return true;
    }
}

async function probeDocker(): Promise<{ available: boolean; version?: string }> {
    try {
        const { stdout } = await execFileAsync('docker', ['--version'], { timeout: 2500 });
        return { available: true, version: stdout.trim() };
    } catch {
        return { available: false };
    }
}

async function probeWsl(): Promise<{ available: boolean; distros: string[] }> {
    if (process.platform !== 'win32') return { available: false, distros: [] };
    try {
        const { stdout } = await execFileAsync('wsl.exe', ['-l', '-q'], {
            timeout: 2500,
            encoding: 'utf16le',
        });
        const distros = stdout
            .replace(/\u0000/g, '')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
        return { available: true, distros };
    } catch {
        return { available: false, distros: [] };
    }
}

export async function inspectRemoteEnvironment(
    workspaceRoot?: string | null,
    sshTargetInput?: string
): Promise<RemoteEnvironmentSnapshot> {
    const devContainer = detectDevContainer(workspaceRoot);
    const wslPath = workspaceRoot ? translateWslPath(workspaceRoot) : null;
    const [docker, wsl] = await Promise.all([probeDocker(), probeWsl()]);

    let sshExampleCommands: RemoteEnvironmentSnapshot['sshExampleCommands'];
    if (sshTargetInput?.trim()) {
        try {
            const parsed = parseSshTarget(sshTargetInput);
            sshExampleCommands = buildSshRemoteCommands(parsed);
        } catch {
            sshExampleCommands = undefined;
        }
    }

    return {
        workspaceRoot: workspaceRoot || null,
        devContainer,
        wslPath,
        dockerAvailable: docker.available,
        dockerVersion: docker.version,
        wslAvailable: wsl.available,
        wslDistros: wsl.distros,
        sshExampleCommands,
    };
}
