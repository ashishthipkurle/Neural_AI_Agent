import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

export interface BrowserDomExtract {
    url: string;
    title: string;
    text: string;
    links: Array<{ text: string; href: string }>;
    inputs: Array<{ selector: string; type: string; placeholder?: string; value?: string }>;
    buttons: Array<{ text: string; selector: string }>;
}

export interface BrowserClickTarget {
    selector?: string;
    text?: string;
    x?: number;
    y?: number;
}

export interface BrowserTypeTarget {
    selector?: string;
    text: string;
    clear?: boolean;
    submit?: boolean;
}

export interface BrowserBackendDriver {
    navigate(url: string): Promise<{ url: string; title: string }>;
    click(target: BrowserClickTarget): Promise<{ clicked: string }>;
    type(target: BrowserTypeTarget): Promise<{ typed: string }>;
    scroll(params: { deltaY?: number; selector?: string }): Promise<{ scrollY: number }>;
    readDom(params: { selector?: string; maxLength?: number; includeLinks?: boolean }): Promise<BrowserDomExtract>;
    screenshot(): Promise<{ pngBase64: string; width?: number; height?: number }>;
    evalJs?(script: string): Promise<any>;
    goBack?(): Promise<void>;
    goForward?(): Promise<void>;
    reload?(): Promise<void>;
    stopLoad?(): Promise<void>;
    close?(): Promise<void>;
}

export function findSystemChromiumExecutable(): string | null {
    const explicit = process.env.SHILPI_CHROME_PATH?.trim();
    if (explicit && fs.existsSync(explicit)) return explicit;

    const candidates: string[] = [];
    if (process.platform === 'win32') {
        const pf = process.env['PROGRAMFILES'] || 'C:\\Program Files';
        const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
        const local = process.env['LOCALAPPDATA'] || '';
        candidates.push(
            path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')
        );
    } else if (process.platform === 'darwin') {
        candidates.push(
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Chromium.app/Contents/MacOS/Chromium'
        );
    } else {
        candidates.push(
            '/usr/bin/google-chrome',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/microsoft-edge'
        );
    }

    for (const c of candidates) {
        if (c && fs.existsSync(c)) return c;
    }
    return null;
}

export function buildClickDomScript(target: BrowserClickTarget): string {
    const payload = JSON.stringify(target);
    return `(() => {
        const t = ${payload};
        const cssPath = (el) => {
            if (!el) return '';
            if (el.id) return '#' + CSS.escape(el.id);
            return (el.tagName || 'el').toLowerCase();
        };
        let el = null;
        if (t.selector) {
            el = document.querySelector(t.selector);
        }
        if (!el && t.text) {
            const want = String(t.text).trim().toLowerCase();
            const nodes = Array.from(document.querySelectorAll('a,button,[role=button],input[type=submit],input[type=button],[onclick]'));
            el = nodes.find((n) => (n.innerText || n.textContent || n.getAttribute('aria-label') || n.value || '').trim().toLowerCase().includes(want)) || null;
            if (!el) {
                const all = Array.from(document.querySelectorAll('*'));
                el = all.find((n) => n.children.length === 0 && (n.textContent || '').trim().toLowerCase().includes(want)) || null;
            }
        }
        if (!el && typeof t.x === 'number' && typeof t.y === 'number') {
            el = document.elementFromPoint(t.x, t.y);
        }
        if (!el) return { ok: false, error: 'Target element not found' };
        el.scrollIntoView({ block: 'center', inline: 'center' });
        el.click();
        return { ok: true, clicked: cssPath(el) + ' (' + ((el.innerText || el.value || '').trim().slice(0, 60)) + ')' };
    })()`;
}

export function buildTypeDomScript(target: BrowserTypeTarget): string {
    const payload = JSON.stringify(target);
    return `(() => {
        const t = ${payload};
        let el = t.selector ? document.querySelector(t.selector) : document.activeElement;
        if (!el || !('value' in el || el.isContentEditable)) {
            el = document.querySelector('input:not([type=hidden]):not([type=submit]), textarea, [contenteditable="true"]');
        }
        if (!el) return { ok: false, error: 'No editable input element found' };
        el.focus();
        if ('value' in el) {
            const nextVal = t.clear !== false ? String(t.text) : (String(el.value || '') + String(t.text));
            const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) setter.call(el, nextVal);
            else el.value = nextVal;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
            if (t.clear !== false) el.textContent = String(t.text);
            else el.textContent = (el.textContent || '') + String(t.text);
            el.dispatchEvent(new Event('input', { bubbles: true }));
        }
        if (t.submit) {
            el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
            el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
            const form = el.closest && el.closest('form');
            if (form) {
                if (typeof form.requestSubmit === 'function') form.requestSubmit();
                else form.submit();
            }
        }
        return { ok: true, typed: String(t.text).slice(0, 80) };
    })()`;
}

export function buildReadDomScript(params: { selector?: string; maxLength?: number; includeLinks?: boolean }): string {
    const maxLength = Math.max(500, Math.min(40000, params.maxLength || 12000));
    const includeLinks = params.includeLinks !== false;
    const selectorJson = JSON.stringify(params.selector || '');
    return `(() => {
        const sel = ${selectorJson};
        const root = sel ? document.querySelector(sel) : document.body;
        const rawText = ((root && (root.innerText || root.textContent)) || '').replace(/\\n{3,}/g, '\\n\\n').trim();
        const text = rawText.slice(0, ${maxLength});
        const links = ${includeLinks}
            ? Array.from(document.querySelectorAll('a[href]')).slice(0, 35).map((a) => ({
                text: (a.innerText || a.textContent || '').trim().slice(0, 80),
                href: a.href
            })).filter((l) => l.href)
            : [];
        const inputs = Array.from(document.querySelectorAll('input:not([type=hidden]),textarea,select')).slice(0, 25).map((el, i) => ({
            selector: el.id ? '#' + el.id : (el.name ? el.tagName.toLowerCase() + '[name="' + el.name + '"]' : el.tagName.toLowerCase() + ':nth-of-type(' + (i + 1) + ')'),
            type: el.type || el.tagName.toLowerCase(),
            placeholder: el.placeholder || undefined,
            value: typeof el.value === 'string' ? el.value.slice(0, 60) : undefined,
        }));
        const buttons = Array.from(document.querySelectorAll('button,[role=button],input[type=submit]')).slice(0, 25).map((el, i) => ({
            text: (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 60),
            selector: el.id ? '#' + el.id : el.tagName.toLowerCase() + ':nth-of-type(' + (i + 1) + ')',
        })).filter((b) => b.text);
        return {
            url: location.href,
            title: document.title || '',
            text,
            links,
            inputs,
            buttons,
        };
    })()`;
}

export function buildScrollScript(params: { deltaY?: number; selector?: string }): string {
    const payload = JSON.stringify(params);
    return `(() => {
        const p = ${payload};
        if (p.selector) {
            const el = document.querySelector(p.selector);
            if (el) el.scrollIntoView({ behavior: 'auto', block: 'center' });
        } else {
            window.scrollBy(0, typeof p.deltaY === 'number' ? p.deltaY : 500);
        }
        return { scrollY: window.scrollY || document.documentElement.scrollTop || 0 };
    })()`;
}

export interface CdpTransportLike {
    isOpen(): boolean;
    onMessage(cb: (raw: string) => void): void;
    onClose(cb: () => void): void;
    send(data: string): void;
    close(): void;
}

export class CdpBrowserSession implements BrowserBackendDriver {
    private nextId = 1;
    private readonly pending = new Map<
        number,
        { resolve: (val: any) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
    >();
    private closed = false;

    private constructor(
        private readonly transport: CdpTransportLike,
        private readonly proc: ChildProcess | null,
        private readonly profileDir: string | null,
        public readonly wsEndpoint: string
    ) {
        this.transport.onMessage((raw) => {
            try {
                const msg = JSON.parse(raw);
                if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
                    const entry = this.pending.get(msg.id)!;
                    this.pending.delete(msg.id);
                    clearTimeout(entry.timer);
                    if (msg.error) {
                        entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
                    } else {
                        entry.resolve(msg.result);
                    }
                }
            } catch {
                // ignore malformed CDP packet
            }
        });
        this.transport.onClose(() => {
            this.closed = true;
            for (const entry of this.pending.values()) {
                clearTimeout(entry.timer);
                entry.reject(new Error('CDP WebSocket closed'));
            }
            this.pending.clear();
        });
    }

    static async connectToTransport(
        transport: CdpTransportLike,
        wsEndpoint = 'in-memory://cdp'
    ): Promise<CdpBrowserSession> {
        const session = new CdpBrowserSession(transport, null, null, wsEndpoint);
        await session.send('Page.enable');
        await session.send('Runtime.enable');
        return session;
    }

    static async connectToWebSocket(
        wsEndpoint: string,
        proc: ChildProcess | null = null,
        profileDir: string | null = null
    ): Promise<CdpBrowserSession> {
        const ws = new WebSocket(wsEndpoint);
        await new Promise<void>((resolve, reject) => {
            let settled = false;
            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                reject(new Error('Timed out connecting to CDP WebSocket'));
            }, 8000);
            ws.on('open', () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve();
            });
            ws.on('error', (err: any) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(err instanceof Error ? err : new Error(String(err)));
            });
        });
        const transport: CdpTransportLike = {
            isOpen: () => ws.readyState === WebSocket.OPEN,
            onMessage: (cb) => ws.on('message', (data: any) => cb(Buffer.isBuffer(data) ? data.toString('utf-8') : String(data))),
            onClose: (cb) => ws.on('close', cb),
            send: (data) => ws.send(data),
            close: () => ws.close(),
        };
        const session = new CdpBrowserSession(transport, proc, profileDir, wsEndpoint);
        await session.send('Page.enable');
        await session.send('Runtime.enable');
        return session;
    }

    static async launch(options: { headless?: boolean; executablePath?: string } = {}): Promise<CdpBrowserSession> {
        const execPath = options.executablePath || findSystemChromiumExecutable();
        if (!execPath) {
            throw new Error(
                'No external Chromium/Chrome/Edge executable found. Set SHILPI_CHROME_PATH or use the embedded IDE browser surface.'
            );
        }

        const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shilpi-cdp-'));
        const args = [
            '--remote-debugging-port=0',
            `--user-data-dir=${profileDir}`,
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-background-networking',
            ...(options.headless ? ['--headless=new'] : []),
            'about:blank',
        ];
        const proc = spawn(execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: Boolean(options.headless) });

        const wsBrowserUrl = await new Promise<string>((resolve, reject) => {
            let stderrBuf = '';
            const timer = setTimeout(() => {
                reject(new Error(`Timed out waiting for CDP DevTools URL (${stderrBuf.slice(-200)})`));
            }, 10000);
            const onChunk = (chunk: Buffer) => {
                stderrBuf += chunk.toString('utf-8');
                const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s\r\n]+)/i);
                if (m) {
                    clearTimeout(timer);
                    resolve(m[1].trim());
                }
            };
            proc.stderr?.on('data', onChunk);
            proc.once('exit', (code) => {
                clearTimeout(timer);
                reject(new Error(`Chromium exited prematurely with code ${code}: ${stderrBuf.slice(-200)}`));
            });
        });

        const parsed = new URL(wsBrowserUrl);
        const listUrl = `http://${parsed.host}/json/list`;
        let targetWsUrl = wsBrowserUrl;
        try {
            const res = await fetch(listUrl);
            const pages = (await res.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
            const page = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
            if (page?.webSocketDebuggerUrl) {
                targetWsUrl = page.webSocketDebuggerUrl;
            }
        } catch {
            // Fall back to browser ws URL if /json/list unavailable
        }

        return CdpBrowserSession.connectToWebSocket(targetWsUrl, proc, profileDir);
    }

    isOpen(): boolean {
        return !this.closed && this.transport.isOpen();
    }

    send(method: string, params: Record<string, any> = {}, timeoutMs = 15000): Promise<any> {
        if (!this.isOpen()) {
            return Promise.reject(new Error('CDP session is closed'));
        }
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`CDP timeout waiting for ${method}`));
            }, timeoutMs);
            this.pending.set(id, { resolve, reject, timer });
            this.transport.send(JSON.stringify({ id, method, params }));
        });
    }

    async evalJs(expression: string): Promise<any> {
        const res = await this.send('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true,
        });
        if (res?.exceptionDetails) {
            throw new Error(res.exceptionDetails.text || 'CDP JS evaluation error');
        }
        return res?.result?.value;
    }

    async navigate(url: string): Promise<{ url: string; title: string }> {
        await this.send('Page.navigate', { url });
        await new Promise((r) => setTimeout(r, 350));
        const info = await this.evalJs('({ url: location.href, title: document.title || "" })').catch(() => ({
            url,
            title: '',
        }));
        return { url: info?.url || url, title: info?.title || '' };
    }

    async click(target: BrowserClickTarget): Promise<{ clicked: string }> {
        const res = await this.evalJs(buildClickDomScript(target));
        if (!res?.ok) throw new Error(res?.error || 'Click failed');
        return { clicked: String(res.clicked || 'element') };
    }

    async type(target: BrowserTypeTarget): Promise<{ typed: string }> {
        const res = await this.evalJs(buildTypeDomScript(target));
        if (!res?.ok) throw new Error(res?.error || 'Type failed');
        return { typed: String(res.typed || target.text) };
    }

    async scroll(params: { deltaY?: number; selector?: string }): Promise<{ scrollY: number }> {
        const res = await this.evalJs(buildScrollScript(params));
        return { scrollY: Number(res?.scrollY || 0) };
    }

    async readDom(params: { selector?: string; maxLength?: number; includeLinks?: boolean }): Promise<BrowserDomExtract> {
        const res = await this.evalJs(buildReadDomScript(params));
        return (
            res || {
                url: '',
                title: '',
                text: '',
                links: [],
                inputs: [],
                buttons: [],
            }
        );
    }

    async screenshot(): Promise<{ pngBase64: string }> {
        const res = await this.send('Page.captureScreenshot', { format: 'png' });
        if (!res?.data) throw new Error('CDP screenshot returned empty data');
        return { pngBase64: String(res.data) };
    }

    async goBack(): Promise<void> {
        await this.evalJs('history.back()');
    }

    async goForward(): Promise<void> {
        await this.evalJs('history.forward()');
    }

    async reload(): Promise<void> {
        await this.send('Page.reload');
    }

    async stopLoad(): Promise<void> {
        await this.send('Page.stopLoading').catch(() => {});
    }

    async close(): Promise<void> {
        this.closed = true;
        try {
            this.transport.close();
        } catch {}
        if (this.proc && !this.proc.killed) {
            try {
                this.proc.kill();
            } catch {}
        }
        if (this.profileDir) {
            try {
                fs.rmSync(this.profileDir, { recursive: true, force: true });
            } catch {}
        }
    }
}
