import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ArtifactManager, ArtifactRecord } from '../artifacts/ArtifactManager';
import type { SecurityManager } from '../security/SecurityManager';
import {
    buildClickDomScript,
    buildReadDomScript,
    buildScrollScript,
    buildTypeDomScript,
    CdpBrowserSession,
    findSystemChromiumExecutable,
    type BrowserBackendDriver,
} from './CdpBrowserClient';

export type BrowserBackendMode = 'embedded' | 'cdp';
export type BrowserControlMode = 'idle' | 'agent' | 'manual' | 'stopped' | 'needs_approval';

export interface BrowserConsoleEntry {
    level: string;
    message: string;
    timestamp: number;
}

export interface BrowserRecordingFrame {
    timestamp: number;
    url: string;
    pngBase64: string;
}

export interface BrowserPendingApproval {
    approvalId: string;
    url: string;
    hostname: string;
    reason: string;
    requestedAt: number;
}

export interface BrowserStateSnapshot {
    isOpen: boolean;
    backendMode: BrowserBackendMode;
    controlMode: BrowserControlMode;
    agentControlling: boolean;
    currentAction?: string;
    currentUrl: string;
    pageTitle: string;
    canGoBack: boolean;
    canGoForward: boolean;
    isLoading: boolean;
    recording: boolean;
    recordingFramesCount: number;
    pendingUrlApproval?: BrowserPendingApproval;
    consoleLogs: BrowserConsoleEntry[];
    lastArtifactId?: string;
    cdpAvailable: boolean;
    lastError?: string;
    guestAttached: boolean;
}

export interface GuestWebContentsLike {
    id: number;
    isDestroyed?: () => boolean;
    loadURL: (url: string) => Promise<void> | void;
    executeJavaScript: (code: string, userGesture?: boolean) => Promise<any>;
    capturePage: () => Promise<{ toPNG: () => Buffer }>;
    getURL: () => string;
    getTitle?: () => string;
    canGoBack?: () => boolean;
    canGoForward?: () => boolean;
    goBack?: () => void;
    goForward?: () => void;
    reload?: () => void;
    stop?: () => void;
    on?: (event: string, listener: (...args: any[]) => void) => void;
    removeListener?: (event: string, listener: (...args: any[]) => void) => void;
}

export interface BrowserControllerOptions {
    securityManager: SecurityManager;
    artifactManager: ArtifactManager;
    mediaDir: string;
    resolveGuestWebContents?: (id: number) => GuestWebContentsLike | null | undefined;
    launchCdpSession?: () => Promise<BrowserBackendDriver>;
    emitEvent?: (ev: { type: string; [key: string]: any }) => void;
}

export class BrowserController {
    private readonly security: SecurityManager;
    private readonly artifacts: ArtifactManager;
    private readonly mediaDir: string;
    private readonly resolveGuest?: (id: number) => GuestWebContentsLike | null | undefined;
    private readonly launchCdpFn: () => Promise<BrowserBackendDriver>;
    private readonly emitFn?: (ev: { type: string; [key: string]: any }) => void;

    private guestId: number | null = null;
    private guestCleanups: Array<() => void> = [];
    private embeddedWaiters: Array<() => void> = [];
    private cdpDriver: BrowserBackendDriver | null = null;
    private externalMockDriver: BrowserBackendDriver | null = null;

    private state: BrowserStateSnapshot;
    private readonly sessionAllowedHosts = new Set<string>();
    private readonly pendingApprovalResolvers = new Map<
        string,
        (decision: 'allow_once' | 'allow_host' | 'deny') => void
    >();

    private recordingTimer: NodeJS.Timeout | null = null;
    private recordingFrames: BrowserRecordingFrame[] = [];
    private recordingStartedAt = 0;
    private recordingSessionId = 'default';
    private recordingWorkspaceRoot: string | null = null;

    constructor(opts: BrowserControllerOptions) {
        this.security = opts.securityManager;
        this.artifacts = opts.artifactManager;
        this.mediaDir = opts.mediaDir;
        fs.mkdirSync(this.mediaDir, { recursive: true });
        this.resolveGuest = opts.resolveGuestWebContents;
        this.launchCdpFn =
            opts.launchCdpSession || (() => CdpBrowserSession.launch({ headless: false }));
        this.emitFn = opts.emitEvent;

        this.state = {
            isOpen: false,
            backendMode: 'embedded',
            controlMode: 'idle',
            agentControlling: false,
            currentUrl: 'about:blank',
            pageTitle: 'Shilpi Browser',
            canGoBack: false,
            canGoForward: false,
            isLoading: false,
            recording: false,
            recordingFramesCount: 0,
            consoleLogs: [],
            cdpAvailable: Boolean(findSystemChromiumExecutable()),
            guestAttached: false,
        };
    }

    getState(): BrowserStateSnapshot {
        return {
            ...this.state,
            consoleLogs: this.state.consoleLogs.slice(-80),
        };
    }

    private emitState(extraEvent?: { type: string; [key: string]: any }): void {
        const snapshot = this.getState();
        this.emitFn?.({ type: 'browser:state', state: snapshot });
        if (extraEvent) {
            this.emitFn?.(extraEvent);
        }
    }

    /** Inject custom backend driver (e.g., Playwright/CDP mock in tests) */
    setCustomDriver(driver: BrowserBackendDriver | null): void {
        this.externalMockDriver = driver;
    }

    setOpen(isOpen: boolean): BrowserStateSnapshot {
        this.state.isOpen = isOpen;
        this.emitState();
        return this.getState();
    }

    async setBackendMode(mode: BrowserBackendMode): Promise<BrowserStateSnapshot> {
        if (mode === this.state.backendMode) return this.getState();
        this.state.backendMode = mode;
        this.state.lastError = undefined;
        if (mode === 'cdp') {
            this.state.cdpAvailable = Boolean(findSystemChromiumExecutable()) || Boolean(this.externalMockDriver);
        }
        this.emitState();
        return this.getState();
    }

    attachEmbeddedGuest(guestWebContentsId: number): BrowserStateSnapshot {
        if (this.guestId === guestWebContentsId && this.state.guestAttached) {
            return this.getState();
        }
        this.detachEmbeddedGuest();
        this.guestId = guestWebContentsId;
        const wc = this.resolveGuest?.(guestWebContentsId);
        if (!wc || wc.isDestroyed?.()) {
            this.state.guestAttached = false;
            this.emitState();
            return this.getState();
        }

        this.state.guestAttached = true;
        this.syncFromGuest(wc);

        const attachListener = (event: string, fn: (...args: any[]) => void) => {
            wc.on?.(event, fn);
            this.guestCleanups.push(() => wc.removeListener?.(event, fn));
        };

        attachListener('did-start-loading', () => {
            this.state.isLoading = true;
            this.emitState();
        });
        attachListener('did-stop-loading', () => {
            this.state.isLoading = false;
            this.syncFromGuest(wc);
            this.emitState();
        });
        attachListener('did-navigate', (_e, url: string) => {
            if (url) this.state.currentUrl = url;
            this.syncFromGuest(wc);
            this.emitState();
        });
        attachListener('did-navigate-in-page', (_e, url: string) => {
            if (url) this.state.currentUrl = url;
            this.syncFromGuest(wc);
            this.emitState();
        });
        attachListener('page-title-updated', (_e, title: string) => {
            if (title) this.state.pageTitle = title;
            this.emitState();
        });
        attachListener('console-message', (_e, level: number, message: string) => {
            const lvl = level === 2 ? 'warn' : level >= 3 ? 'error' : 'log';
            this.state.consoleLogs = [
                ...this.state.consoleLogs.slice(-99),
                { level: lvl, message: String(message || '').slice(0, 500), timestamp: Date.now() },
            ];
            this.emitState();
        });
        attachListener('destroyed', () => {
            this.detachEmbeddedGuest();
        });

        for (const w of this.embeddedWaiters.splice(0)) w();
        this.emitState();
        return this.getState();
    }

    detachEmbeddedGuest(): void {
        for (const cleanup of this.guestCleanups.splice(0)) {
            try {
                cleanup();
            } catch {}
        }
        this.guestId = null;
        this.state.guestAttached = false;
    }

    private syncFromGuest(wc: GuestWebContentsLike): void {
        try {
            const url = wc.getURL();
            if (url) this.state.currentUrl = url;
            const title = wc.getTitle?.();
            if (title) this.state.pageTitle = title;
            if (wc.canGoBack) this.state.canGoBack = Boolean(wc.canGoBack());
            if (wc.canGoForward) this.state.canGoForward = Boolean(wc.canGoForward());
        } catch {
            // ignore disposed webContents
        }
    }

    private getGuestDriver(): BrowserBackendDriver | null {
        if (this.guestId === null || !this.resolveGuest) return null;
        const wc = this.resolveGuest(this.guestId);
        if (!wc || wc.isDestroyed?.()) return null;

        return {
            navigate: async (url: string) => {
                await wc.loadURL(url);
                await new Promise((r) => setTimeout(r, 250));
                const resolvedUrl = wc.getURL() || url;
                const resolvedTitle = wc.getTitle?.() || '';
                this.state.currentUrl = resolvedUrl;
                this.state.pageTitle = resolvedTitle;
                this.state.canGoBack = Boolean(wc.canGoBack?.());
                this.state.canGoForward = Boolean(wc.canGoForward?.());
                return { url: resolvedUrl, title: resolvedTitle };
            },
            click: async (target) => {
                const res = await wc.executeJavaScript(buildClickDomScript(target), true);
                if (!res?.ok) throw new Error(res?.error || 'Element click failed');
                return { clicked: String(res.clicked || 'element') };
            },
            type: async (target) => {
                const res = await wc.executeJavaScript(buildTypeDomScript(target), true);
                if (!res?.ok) throw new Error(res?.error || 'Type input failed');
                return { typed: String(res.typed || target.text) };
            },
            scroll: async (params) => {
                const res = await wc.executeJavaScript(buildScrollScript(params), true);
                return { scrollY: Number(res?.scrollY || 0) };
            },
            readDom: async (params) => {
                const res = await wc.executeJavaScript(buildReadDomScript(params), true);
                return (
                    res || {
                        url: wc.getURL() || this.state.currentUrl,
                        title: wc.getTitle?.() || '',
                        text: '',
                        links: [],
                        inputs: [],
                        buttons: [],
                    }
                );
            },
            screenshot: async () => {
                const img = await wc.capturePage();
                return { pngBase64: img.toPNG().toString('base64') };
            },
            evalJs: async (script: string) => wc.executeJavaScript(script, true),
            goBack: async () => wc.goBack?.(),
            goForward: async () => wc.goForward?.(),
            reload: async () => wc.reload?.(),
            stopLoad: async () => wc.stop?.(),
        };
    }

    private async acquireDriver(autoOpenPane: boolean): Promise<BrowserBackendDriver> {
        if (this.externalMockDriver) return this.externalMockDriver;

        if (this.state.backendMode === 'cdp') {
            if (!this.cdpDriver) {
                this.cdpDriver = await this.launchCdpFn();
            }
            return this.cdpDriver;
        }

        if (autoOpenPane && !this.state.isOpen) {
            this.state.isOpen = true;
            this.emitState();
        }

        let guestDriver = this.getGuestDriver();
        if (!guestDriver && this.resolveGuest) {
            await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, 2500);
                this.embeddedWaiters.push(() => {
                    clearTimeout(timer);
                    resolve();
                });
            });
            guestDriver = this.getGuestDriver();
        }
        if (guestDriver) return guestDriver;

        // Fall back to external CDP Chromium if embedded guest cannot mount (e.g. headless call)
        if (findSystemChromiumExecutable()) {
            this.cdpDriver = await this.launchCdpFn();
            return this.cdpDriver;
        }
        throw new Error('No browser surface attached yet. Open the IDE Browser pane or attach Chrome/Edge.');
    }

    /** Instant User Takeover: pauses/blocks agent control so user controls cursor freely */
    takeOverByUser(): BrowserStateSnapshot {
        for (const [id, resolver] of this.pendingApprovalResolvers.entries()) {
            this.pendingApprovalResolvers.delete(id);
            resolver('deny');
        }
        this.state.controlMode = 'manual';
        this.state.agentControlling = false;
        this.state.currentAction = undefined;
        this.state.pendingUrlApproval = undefined;
        this.security.appendAudit({
            actor: 'user',
            action: 'browser_user_takeover',
            target: this.state.currentUrl || 'browser',
            decision: 'manual',
        });
        this.emitState();
        return this.getState();
    }

    /** Hand control back from manual mode to idle so agent can resume */
    resumeAgentControl(): BrowserStateSnapshot {
        this.state.controlMode = 'idle';
        this.state.lastError = undefined;
        this.security.appendAudit({
            actor: 'user',
            action: 'browser_resume_agent',
            target: this.state.currentUrl || 'browser',
            decision: 'allow',
        });
        this.emitState();
        return this.getState();
    }

    /** Clear a prior emergency stop lock when a new user prompt starts */
    clearStopLock(): BrowserStateSnapshot {
        if (this.state.controlMode === 'stopped') {
            this.state.controlMode = 'idle';
            this.emitState();
        }
        return this.getState();
    }

    /** Emergency Stop: aborts active loading, halts agent control, stops recording */
    async stopAgentControl(): Promise<BrowserStateSnapshot> {
        for (const [id, resolver] of this.pendingApprovalResolvers.entries()) {
            this.pendingApprovalResolvers.delete(id);
            resolver('deny');
        }
        if (this.state.recording) {
            try {
                await this.stopRecordingInternal(true);
            } catch {}
        }
        try {
            const drv = this.externalMockDriver || this.getGuestDriver() || this.cdpDriver;
            await drv?.stopLoad?.();
        } catch {}
        this.state.controlMode = 'stopped';
        this.state.agentControlling = false;
        this.state.currentAction = undefined;
        this.state.pendingUrlApproval = undefined;
        this.security.appendAudit({
            actor: 'user',
            action: 'browser_agent_stop',
            target: this.state.currentUrl || 'browser',
            decision: 'stopped',
        });
        this.emitState();
        return this.getState();
    }

    resolveUrlApproval(
        approvalId: string,
        decision: 'allow_once' | 'allow_host' | 'deny'
    ): BrowserStateSnapshot {
        const pending = this.state.pendingUrlApproval;
        if (pending && pending.approvalId === approvalId) {
            if (decision === 'allow_host') {
                this.security.allowBrowserHost(pending.hostname);
            } else if (decision === 'allow_once') {
                this.sessionAllowedHosts.add(pending.hostname.toLowerCase());
            }
            this.state.pendingUrlApproval = undefined;
            if (this.state.controlMode === 'needs_approval') {
                this.state.controlMode = 'agent';
            }
            this.emitState();
        }
        const resolver = this.pendingApprovalResolvers.get(approvalId);
        if (resolver) {
            this.pendingApprovalResolvers.delete(approvalId);
            resolver(decision);
        }
        return this.getState();
    }

    /** Direct UI navigation (bypasses agent control lock, still blocks unsafe URL schemes) */
    async userNavigate(url: string): Promise<BrowserStateSnapshot> {
        const evalRes = this.security.evaluateBrowserUrl(url);
        const target = evalRes.normalizedUrl;
        if (!target) {
            this.state.lastError = evalRes.reason;
            this.emitState();
            return this.getState();
        }
        this.state.lastError = undefined;
        const drv = await this.acquireDriver(true);
        const nav = await drv.navigate(target);
        this.state.currentUrl = nav.url || target;
        this.state.pageTitle = nav.title || this.state.pageTitle;
        this.emitState();
        return this.getState();
    }

    async userNavControl(action: 'back' | 'forward' | 'reload' | 'stop'): Promise<BrowserStateSnapshot> {
        const drv = this.externalMockDriver || this.getGuestDriver() || this.cdpDriver;
        if (!drv) return this.getState();
        if (action === 'back') await drv.goBack?.();
        else if (action === 'forward') await drv.goForward?.();
        else if (action === 'reload') await drv.reload?.();
        else if (action === 'stop') await drv.stopLoad?.();
        this.emitState();
        return this.getState();
    }

    private assertAgentCanAct(): void {
        if (this.state.controlMode === 'manual') {
            throw new Error(
                'Browser is currently in Manual Takeover mode. Wait for the user to hand back browser control.'
            );
        }
        if (this.state.controlMode === 'stopped') {
            throw new Error('Browser subagent control was stopped by the user.');
        }
    }

    private async assertOrAwaitUrlAllowed(
        rawUrl: string,
        sessionId?: string,
        autoApproveForTest = false
    ): Promise<string> {
        const evalRes = this.security.evaluateBrowserUrl(rawUrl);
        if (!evalRes.normalizedUrl) {
            this.security.appendAudit({
                actor: 'browser_agent',
                sessionId,
                action: 'browser_navigate',
                target: String(rawUrl || ''),
                decision: 'deny',
                detail: evalRes.reason,
            });
            throw new Error(evalRes.reason);
        }

        const policy = this.security.getPolicy();
        if (policy.sandboxNetworkOff && !evalRes.isLocalhost) {
            this.security.appendAudit({
                actor: 'browser_agent',
                sessionId,
                action: 'browser_navigate',
                target: evalRes.normalizedUrl,
                decision: 'deny',
                detail: evalRes.reason,
            });
            throw new Error(evalRes.reason);
        }

        const hostKey = (evalRes.hostname || '').toLowerCase();
        if (evalRes.allowed || this.sessionAllowedHosts.has(hostKey)) {
            return evalRes.normalizedUrl;
        }

        if (autoApproveForTest) {
            throw new Error(evalRes.reason);
        }

        // Pause agent & prompt user inline inside BrowserPane for unallowlisted domain
        const approvalId = `bap-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
        this.state.isOpen = true;
        this.state.controlMode = 'needs_approval';
        this.state.agentControlling = false;
        this.state.pendingUrlApproval = {
            approvalId,
            url: evalRes.normalizedUrl,
            hostname: hostKey,
            reason: evalRes.reason,
            requestedAt: Date.now(),
        };
        this.emitState();

        const decision = await new Promise<'allow_once' | 'allow_host' | 'deny'>((resolve) => {
            const timer = setTimeout(() => {
                this.pendingApprovalResolvers.delete(approvalId);
                resolve('deny');
            }, 60_000);
            this.pendingApprovalResolvers.set(approvalId, (d) => {
                clearTimeout(timer);
                resolve(d);
            });
        });

        this.state.pendingUrlApproval = undefined;
        if (decision === 'deny') {
            this.security.appendAudit({
                actor: 'browser_agent',
                sessionId,
                action: 'browser_navigate',
                target: evalRes.normalizedUrl,
                decision: 'deny',
                detail: 'User denied domain approval',
            });
            this.emitState();
            throw new Error(`Navigation to "${hostKey}" denied by user / Browser URL Allowlist.`);
        }

        this.security.appendAudit({
            actor: 'user',
            sessionId,
            action: 'browser_url_approval',
            target: hostKey,
            decision,
        });
        return evalRes.normalizedUrl;
    }

    async saveScreenshotArtifact(params: {
        title?: string;
        sessionId?: string;
        workspaceRoot?: string | null;
        driver?: BrowserBackendDriver;
    }): Promise<{ artifact: ArtifactRecord; filePath: string }> {
        const drv = params.driver || (await this.acquireDriver(true));
        const shot = await drv.screenshot();
        const fileName = `shot-${Date.now()}-${crypto.randomUUID().slice(0, 6)}.png`;
        const filePath = path.join(this.mediaDir, fileName);
        fs.writeFileSync(filePath, Buffer.from(shot.pngBase64, 'base64'));
        const mediaUrl = `data:image/png;base64,${shot.pngBase64}`;
        const url = this.state.currentUrl || 'about:blank';
        const artifact = this.artifacts.create({
            sessionId: params.sessionId || 'default',
            workspaceRoot: params.workspaceRoot ?? null,
            kind: 'screenshot',
            title: params.title || `Screenshot: ${this.state.pageTitle || url}`,
            summary: `Captured ${url}`,
            content: `# Browser Screenshot\n- **URL:** ${url}\n- **Title:** ${this.state.pageTitle || '(untitled)'}\n- **Captured:** ${new Date().toISOString()}`,
            mediaUrl,
            metadata: {
                url,
                filePath,
                backendMode: this.state.backendMode,
            },
        });
        this.state.lastArtifactId = artifact.id;
        this.emitState({ type: 'browser:artifact', artifact });
        return { artifact, filePath };
    }

    private async startRecordingInternal(
        sessionId = 'default',
        workspaceRoot: string | null = null
    ): Promise<{ started: boolean }> {
        if (this.state.recording) return { started: true };
        const drv = await this.acquireDriver(true);
        this.recordingFrames = [];
        this.recordingStartedAt = Date.now();
        this.recordingSessionId = sessionId;
        this.recordingWorkspaceRoot = workspaceRoot;
        this.state.recording = true;
        this.state.recordingFramesCount = 0;

        const captureTick = async () => {
            if (!this.state.recording || this.recordingFrames.length >= 60) return;
            try {
                const shot = await drv.screenshot();
                this.recordingFrames.push({
                    timestamp: Date.now(),
                    url: this.state.currentUrl,
                    pngBase64: shot.pngBase64,
                });
                this.state.recordingFramesCount = this.recordingFrames.length;
                this.emitState();
            } catch {
                // skip transient frame capture failure
            }
        };
        await captureTick();
        this.recordingTimer = setInterval(() => {
            void captureTick();
        }, 700);
        this.emitState();
        return { started: true };
    }

    private async stopRecordingInternal(
        saveEvenIfStopped = false,
        title?: string
    ): Promise<{ artifact?: ArtifactRecord; frameCount: number }> {
        if (this.recordingTimer) {
            clearInterval(this.recordingTimer);
            this.recordingTimer = null;
        }
        const wasRecording = this.state.recording;
        this.state.recording = false;
        const frames = this.recordingFrames.slice();
        this.recordingFrames = [];
        this.state.recordingFramesCount = 0;

        if ((!wasRecording && frames.length === 0) || (!saveEvenIfStopped && frames.length === 0)) {
            this.emitState();
            return { frameCount: 0 };
        }

        const durationSec = Math.max(0.1, (Date.now() - this.recordingStartedAt) / 1000).toFixed(1);
        const cover = frames[frames.length - 1]?.pngBase64 || frames[0]?.pngBase64;
        const manifestPath = path.join(this.mediaDir, `rec-${Date.now()}.json`);
        fs.writeFileSync(
            manifestPath,
            JSON.stringify({ url: this.state.currentUrl, framesCount: frames.length, frames }, null, 2),
            'utf-8'
        );

        const artifact = this.artifacts.create({
            sessionId: this.recordingSessionId || 'default',
            workspaceRoot: this.recordingWorkspaceRoot,
            kind: 'browser_recording',
            title: title || `Browser Recording (${frames.length} frames, ${durationSec}s)`,
            summary: `${frames.length} captured frames on ${this.state.currentUrl}`,
            content: `# Browser Session Recording\n- **Frames:** ${frames.length}\n- **Duration:** ${durationSec}s\n- **Last URL:** ${this.state.currentUrl}`,
            mediaUrl: cover ? `data:image/png;base64,${cover}` : undefined,
            metadata: {
                url: this.state.currentUrl,
                frameCount: frames.length,
                durationSec: Number(durationSec),
                manifestPath,
                frames: frames.slice(-30).map((f) => ({
                    timestamp: f.timestamp,
                    url: f.url,
                    dataUrl: `data:image/png;base64,${f.pngBase64}`,
                })),
            },
        });
        this.state.lastArtifactId = artifact.id;
        this.emitState({ type: 'browser:artifact', artifact });
        return { artifact, frameCount: frames.length };
    }

    async stopRecordingAndSave(title?: string): Promise<{ artifact?: ArtifactRecord; frameCount: number }> {
        return this.stopRecordingInternal(true, title);
    }

    async startRecording(sessionId?: string, workspaceRoot?: string | null): Promise<{ started: boolean }> {
        return this.startRecordingInternal(sessionId, workspaceRoot);
    }

    async executeAgentTool(
        toolName: string,
        args: Record<string, any> = {},
        opts: { noInteractiveWaitForUrl?: boolean } = {}
    ): Promise<Record<string, any>> {
        this.assertAgentCanAct();
        const sessionId = typeof args.sessionId === 'string' ? args.sessionId : 'default';
        const workspaceRoot = typeof args.workspaceRoot === 'string' ? args.workspaceRoot : null;

        this.state.agentControlling = true;
        this.state.controlMode = 'agent';
        this.state.currentAction = `${toolName}${args.url ? ` (${args.url})` : args.selector ? ` (${args.selector})` : ''}`;
        this.state.lastError = undefined;
        this.emitState();

        try {
            if (toolName === 'browser_recording_start') {
                const res = await this.startRecordingInternal(sessionId, workspaceRoot);
                this.security.appendAudit({
                    actor: 'browser_agent',
                    sessionId,
                    action: toolName,
                    target: this.state.currentUrl,
                    decision: 'allow',
                });
                return res;
            }
            if (toolName === 'browser_recording_stop') {
                const res = await this.stopRecordingInternal(true, args.title);
                this.security.appendAudit({
                    actor: 'browser_agent',
                    sessionId,
                    action: toolName,
                    target: res.artifact?.id || 'recording',
                    decision: 'allow',
                });
                return {
                    artifactId: res.artifact?.id,
                    title: res.artifact?.title,
                    frameCount: res.frameCount,
                };
            }
            if (toolName === 'browser_console_logs') {
                const limit = Math.min(80, Math.max(1, Number(args.limit || 30)));
                const rawText = this.state.consoleLogs
                    .slice(-limit)
                    .map((l) => `[${l.level}] ${l.message}`)
                    .join('\n');
                const fenced = this.security.fenceWebContent(
                    rawText || '(no console logs captured)',
                    this.state.currentUrl,
                    sessionId
                );
                return {
                    url: this.state.currentUrl,
                    count: this.state.consoleLogs.length,
                    logs: fenced.sanitizedText,
                    injectionDetected: fenced.detected,
                };
            }

            const drv = await this.acquireDriver(true);

            switch (toolName) {
                case 'browser_navigate': {
                    const allowedUrl = await this.assertOrAwaitUrlAllowed(
                        String(args.url || ''),
                        sessionId,
                        Boolean(opts.noInteractiveWaitForUrl)
                    );
                    const nav = await drv.navigate(allowedUrl);
                    this.state.currentUrl = nav.url || allowedUrl;
                    this.state.pageTitle = nav.title || '';
                    this.security.appendAudit({
                        actor: 'browser_agent',
                        sessionId,
                        action: 'browser_navigate',
                        target: this.state.currentUrl,
                        decision: 'allow',
                    });
                    return { ok: true, url: this.state.currentUrl, title: this.state.pageTitle };
                }
                case 'browser_click': {
                    const res = await drv.click({
                        selector: args.selector,
                        text: args.text,
                        x: args.x,
                        y: args.y,
                    });
                    this.security.appendAudit({
                        actor: 'browser_agent',
                        sessionId,
                        action: 'browser_click',
                        target: res.clicked,
                        decision: 'allow',
                    });
                    return { ok: true, ...res };
                }
                case 'browser_type': {
                    const res = await drv.type({
                        selector: args.selector,
                        text: String(args.text ?? ''),
                        clear: args.clear,
                        submit: Boolean(args.submit),
                    });
                    this.security.appendAudit({
                        actor: 'browser_agent',
                        sessionId,
                        action: 'browser_type',
                        target: String(args.selector || 'activeElement'),
                        decision: 'allow',
                    });
                    return { ok: true, ...res };
                }
                case 'browser_scroll': {
                    const res = await drv.scroll({
                        deltaY: typeof args.deltaY === 'number' ? args.deltaY : 500,
                        selector: args.selector,
                    });
                    return { ok: true, ...res };
                }
                case 'browser_read_dom': {
                    const dom = await drv.readDom({
                        selector: args.selector,
                        maxLength: args.maxLength,
                        includeLinks: args.includeLinks,
                    });
                    if (dom.url) this.state.currentUrl = dom.url;
                    if (dom.title) this.state.pageTitle = dom.title;
                    const summaryBody = [
                        `URL: ${dom.url || this.state.currentUrl}`,
                        `Title: ${dom.title || ''}`,
                        '',
                        'Visible Text:',
                        dom.text || '(empty)',
                        '',
                        dom.buttons?.length
                            ? `Buttons:\n${dom.buttons.map((b) => `- [${b.selector}] ${b.text}`).join('\n')}`
                            : '',
                        dom.inputs?.length
                            ? `Inputs:\n${dom.inputs.map((i) => `- [${i.selector}] type=${i.type} placeholder=${i.placeholder || ''}`).join('\n')}`
                            : '',
                        dom.links?.length
                            ? `Links:\n${dom.links.slice(0, 20).map((l) => `- ${l.text}: ${l.href}`).join('\n')}`
                            : '',
                    ]
                        .filter(Boolean)
                        .join('\n');
                    const fenced = this.security.fenceWebContent(
                        summaryBody,
                        dom.url || this.state.currentUrl,
                        sessionId
                    );
                    this.security.appendAudit({
                        actor: 'browser_agent',
                        sessionId,
                        action: 'browser_read_dom',
                        target: dom.url || this.state.currentUrl,
                        decision: fenced.detected ? 'sanitized' : 'allow',
                    });
                    return {
                        ok: true,
                        url: dom.url || this.state.currentUrl,
                        title: dom.title,
                        content: fenced.sanitizedText,
                        injectionDetected: fenced.detected,
                        injectionMatches: fenced.matches,
                    };
                }
                case 'browser_screenshot': {
                    const { artifact, filePath } = await this.saveScreenshotArtifact({
                        title: args.title,
                        sessionId,
                        workspaceRoot,
                        driver: drv,
                    });
                    this.security.appendAudit({
                        actor: 'browser_agent',
                        sessionId,
                        action: 'browser_screenshot',
                        target: artifact.id,
                        decision: 'allow',
                        detail: this.state.currentUrl,
                    });
                    return {
                        ok: true,
                        artifactId: artifact.id,
                        title: artifact.title,
                        filePath,
                        url: this.state.currentUrl,
                    };
                }
                case 'browser_wait_for': {
                    const timeoutMs = Math.min(20_000, Math.max(200, Number(args.timeoutMs || 5000)));
                    const start = Date.now();
                    while (Date.now() - start < timeoutMs) {
                        this.assertAgentCanAct();
                        const dom = await drv.readDom({
                            selector: args.selector,
                            maxLength: 6000,
                            includeLinks: false,
                        });
                        if (args.selector && dom.text.trim().length > 0) {
                            return { ok: true, found: true, elapsedMs: Date.now() - start };
                        }
                        if (args.text && dom.text.toLowerCase().includes(String(args.text).toLowerCase())) {
                            return { ok: true, found: true, elapsedMs: Date.now() - start };
                        }
                        await new Promise((r) => setTimeout(r, 300));
                    }
                    return { ok: false, found: false, timeoutMs };
                }
                default:
                    throw new Error(`Unknown browser tool "${toolName}"`);
            }
        } catch (err: any) {
            this.state.lastError = err?.message || String(err);
            throw err;
        } finally {
            if (this.state.controlMode === 'agent') {
                this.state.controlMode = 'idle';
            }
            this.state.agentControlling = false;
            this.state.currentAction = undefined;
            this.emitState();
        }
    }

    async dispose(): Promise<void> {
        if (this.recordingTimer) {
            clearInterval(this.recordingTimer);
            this.recordingTimer = null;
        }
        this.detachEmbeddedGuest();
        if (this.cdpDriver?.close) {
            await this.cdpDriver.close().catch(() => {});
            this.cdpDriver = null;
        }
    }
}
