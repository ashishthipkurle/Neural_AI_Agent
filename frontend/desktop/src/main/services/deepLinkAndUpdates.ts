import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export type UpdateChannel = 'stable' | 'beta' | 'nightly';

export interface DeepLinkAction {
    valid: boolean;
    scheme: string;
    action: 'open' | 'agent' | 'settings' | 'unknown';
    path?: string;
    prompt?: string;
    model?: string;
    tab?: string;
    rawUrl: string;
    error?: string;
}

export interface UpdateManifestEntry {
    version: string;
    channel: UpdateChannel;
    rolloutPercent?: number;
    publishedAt?: string;
    notes?: string;
    downloadUrl?: string;
}

export interface UpdateCheckResult {
    currentVersion: string;
    channel: UpdateChannel;
    rolloutBucket: number;
    updateAvailable: boolean;
    eligibleForRollout: boolean;
    latestVersion: string;
    rolloutPercent: number;
    notes?: string;
    downloadUrl?: string;
    checkedAt: number;
    feedSource: string;
}

export interface PerfMetricsReport {
    processUptimeMs: number;
    startupMs: number;
    startupBudgetMs: number;
    startupWithinBudget: boolean;
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    memoryBudgetMb: number;
    memoryWithinBudget: boolean;
    recordedAt: number;
}

export const DEFAULT_PERF_BUDGET = {
    startupBudgetMs: 8000,
    memoryBudgetMb: 1200,
};

/**
 * Parse a `shilpi://` deep link URL safely (Phase 1/2 URL handler).
 * Supported forms:
 * - `shilpi://open?path=D:/repo`
 * - `shilpi://agent?prompt=Explain%20auth&model=gemini-3.8-flash`
 * - `shilpi://settings?tab=security`
 */
export function parseShilpiDeepLink(rawUrl: string): DeepLinkAction {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed || trimmed.length > 4096) {
        return { valid: false, scheme: '', action: 'unknown', rawUrl: trimmed, error: 'Invalid or empty URL' };
    }
    try {
        const parsed = new URL(trimmed);
        const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
        if (scheme !== 'shilpi') {
            return { valid: false, scheme, action: 'unknown', rawUrl: trimmed, error: `Unsupported scheme: ${scheme}` };
        }
        const hostAction = (parsed.hostname || parsed.pathname.replace(/^\/+/, '')).toLowerCase();
        if (hostAction === 'open') {
            const targetPath = parsed.searchParams.get('path') || parsed.searchParams.get('folder') || '';
            if (!targetPath.trim()) {
                return { valid: false, scheme, action: 'open', rawUrl: trimmed, error: 'Missing path parameter' };
            }
            return { valid: true, scheme, action: 'open', path: targetPath.trim(), rawUrl: trimmed };
        }
        if (hostAction === 'agent' || hostAction === 'ask') {
            const prompt = parsed.searchParams.get('prompt') || parsed.searchParams.get('q') || '';
            const model = parsed.searchParams.get('model') || undefined;
            if (!prompt.trim()) {
                return { valid: false, scheme, action: 'agent', rawUrl: trimmed, error: 'Missing prompt parameter' };
            }
            return { valid: true, scheme, action: 'agent', prompt: prompt.trim(), model, rawUrl: trimmed };
        }
        if (hostAction === 'settings') {
            const tab = parsed.searchParams.get('tab') || 'routing';
            return { valid: true, scheme, action: 'settings', tab, rawUrl: trimmed };
        }
        return { valid: false, scheme, action: 'unknown', rawUrl: trimmed, error: `Unknown deep-link action: ${hostAction}` };
    } catch (err: any) {
        return { valid: false, scheme: '', action: 'unknown', rawUrl: trimmed, error: err?.message || 'Malformed URL' };
    }
}

export function isNewerSemver(candidate: string, current: string): boolean {
    const parse = (v: string) => {
        const clean = String(v || '0.0.0').replace(/^v/i, '').split('-')[0];
        return clean.split('.').map((n) => Math.max(0, parseInt(n, 10) || 0));
    };
    const a = parse(candidate);
    const b = parse(current);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const av = a[i] || 0;
        const bv = b[i] || 0;
        if (av > bv) return true;
        if (av < bv) return false;
    }
    return false;
}

/** Deterministic 0..99 staged rollout bucket per machine + version. */
export function computeRolloutBucket(seed: string): number {
    const digest = crypto.createHash('sha256').update(seed || 'shilpi-default').digest();
    return digest[0] % 100;
}

export function evaluateUpdateManifest(params: {
    entries: UpdateManifestEntry[];
    currentVersion: string;
    channel: UpdateChannel;
    machineSeed: string;
    feedSource?: string;
}): UpdateCheckResult {
    const channelRank: Record<UpdateChannel, number> = { stable: 0, beta: 1, nightly: 2 };
    const allowedRank = channelRank[params.channel] ?? 0;

    const candidates = (params.entries || [])
        .filter((e) => (channelRank[e.channel] ?? 0) <= allowedRank)
        .sort((a, b) => (isNewerSemver(b.version, a.version) ? 1 : isNewerSemver(a.version, b.version) ? -1 : 0));

    const best = candidates[0];
    const bucket = computeRolloutBucket(`${params.machineSeed}:${best?.version || params.currentVersion}:${params.channel}`);
    const rolloutPercent = typeof best?.rolloutPercent === 'number'
        ? Math.max(0, Math.min(100, best.rolloutPercent))
        : 100;
    const isNewer = Boolean(best && isNewerSemver(best.version, params.currentVersion));
    const eligible = isNewer && bucket < rolloutPercent;

    return {
        currentVersion: params.currentVersion,
        channel: params.channel,
        rolloutBucket: bucket,
        updateAvailable: isNewer && eligible,
        eligibleForRollout: eligible,
        latestVersion: best?.version || params.currentVersion,
        rolloutPercent,
        notes: best?.notes,
        downloadUrl: best?.downloadUrl,
        checkedAt: Date.now(),
        feedSource: params.feedSource || 'local-manifest',
    };
}

export class AutoUpdateManager {
    private configPath: string;
    private currentVersion: string;
    private machineSeed: string;
    private channel: UpdateChannel = 'stable';
    private lastCheck: UpdateCheckResult | null = null;

    constructor(baseDir?: string, currentVersion = '1.0.0', machineSeed = os.hostname()) {
        const dir = baseDir || path.join(os.homedir(), '.shilpi');
        fs.mkdirSync(dir, { recursive: true });
        this.configPath = path.join(dir, 'update-config.json');
        this.currentVersion = currentVersion;
        this.machineSeed = machineSeed;
        this.load();
    }

    private load(): void {
        try {
            if (!fs.existsSync(this.configPath)) return;
            const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
            if (parsed.channel === 'stable' || parsed.channel === 'beta' || parsed.channel === 'nightly') {
                this.channel = parsed.channel;
            }
            if (parsed.lastCheck && typeof parsed.lastCheck === 'object') {
                this.lastCheck = parsed.lastCheck as UpdateCheckResult;
            }
        } catch {
            // ignore corrupted config
        }
    }

    private save(): void {
        try {
            fs.writeFileSync(
                this.configPath,
                JSON.stringify({ channel: this.channel, lastCheck: this.lastCheck }, null, 2),
                'utf8'
            );
        } catch {
            // ignore disk errors
        }
    }

    getStatus(): {
        currentVersion: string;
        channel: UpdateChannel;
        rolloutBucket: number;
        lastCheck: UpdateCheckResult | null;
    } {
        return {
            currentVersion: this.currentVersion,
            channel: this.channel,
            rolloutBucket: computeRolloutBucket(`${this.machineSeed}:${this.currentVersion}:${this.channel}`),
            lastCheck: this.lastCheck,
        };
    }

    setChannel(channel: UpdateChannel): { ok: boolean; channel: UpdateChannel } {
        this.channel = channel;
        this.save();
        return { ok: true, channel: this.channel };
    }

    async checkForUpdates(opts?: { entries?: UpdateManifestEntry[]; feedUrl?: string }): Promise<UpdateCheckResult> {
        let entries: UpdateManifestEntry[] = opts?.entries || [];
        let feedSource = 'builtin-baseline';

        if (entries.length === 0 && opts?.feedUrl && /^https?:\/\//i.test(opts.feedUrl)) {
            try {
                const res = await fetch(opts.feedUrl, { signal: AbortSignal.timeout(4000) });
                if (res.ok) {
                    const data = await res.json();
                    if (Array.isArray(data)) {
                        entries = data;
                        feedSource = opts.feedUrl;
                    } else if (Array.isArray(data?.releases)) {
                        entries = data.releases;
                        feedSource = opts.feedUrl;
                    }
                }
            } catch {
                // fall back offline cleanly
            }
        }

        if (entries.length === 0) {
            entries = [
                {
                    version: this.currentVersion,
                    channel: this.channel,
                    rolloutPercent: 100,
                    notes: 'Running latest local release build.',
                },
            ];
        }

        const result = evaluateUpdateManifest({
            entries,
            currentVersion: this.currentVersion,
            channel: this.channel,
            machineSeed: this.machineSeed,
            feedSource,
        });
        this.lastCheck = result;
        this.save();
        return result;
    }
}

export function evaluatePerfBudget(opts: {
    startupMs: number;
    processUptimeMs?: number;
    memoryUsage?: NodeJS.MemoryUsage;
    startupBudgetMs?: number;
    memoryBudgetMb?: number;
}): PerfMetricsReport {
    const mem = opts.memoryUsage || process.memoryUsage();
    const toMb = (bytes: number) => Number((bytes / (1024 * 1024)).toFixed(2));
    const rssMb = toMb(mem.rss);
    const heapUsedMb = toMb(mem.heapUsed);
    const heapTotalMb = toMb(mem.heapTotal);
    const startupBudgetMs = opts.startupBudgetMs ?? DEFAULT_PERF_BUDGET.startupBudgetMs;
    const memoryBudgetMb = opts.memoryBudgetMb ?? DEFAULT_PERF_BUDGET.memoryBudgetMb;

    return {
        processUptimeMs: Math.round(opts.processUptimeMs ?? process.uptime() * 1000),
        startupMs: Math.round(opts.startupMs),
        startupBudgetMs,
        startupWithinBudget: opts.startupMs <= startupBudgetMs,
        rssMb,
        heapUsedMb,
        heapTotalMb,
        memoryBudgetMb,
        memoryWithinBudget: rssMb <= memoryBudgetMb,
        recordedAt: Date.now(),
    };
}
