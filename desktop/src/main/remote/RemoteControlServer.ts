import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { SecurityManager } from '../security/SecurityManager';

export interface PairedDeviceRecord {
    id: string;
    name: string;
    tokenHash: string;
    tokenHint: string;
    createdAt: number;
    lastSeenAt: number;
    revoked: boolean;
}

export interface RemotePairingTicket {
    code: string;
    expiresAt: number;
    used: boolean;
}

export interface RemoteRunRecord {
    runId: string;
    instruction: string;
    workspaceRoot?: string | null;
    status: 'running' | 'completed' | 'failed' | 'aborted';
    summary?: string;
    error?: string;
    deviceId?: string;
    startedAt: number;
    endedAt?: number;
}

export interface RemotePendingApproval {
    approvalId: string;
    runId?: string;
    command: string;
    cwd?: string;
    reason?: string;
    createdAt: number;
}

export interface RemoteControlServerOptions {
    baseDir: string;
    securityManager?: SecurityManager;
    getStatusSnapshot?: () => Record<string, any>;
    onStartRun?: (params: {
        runId: string;
        instruction: string;
        workspaceRoot?: string | null;
        engine?: string;
        model?: string;
        emit: (ev: Record<string, any>) => void;
    }) => Promise<{ ok: boolean; summary?: string; error?: string; aborted?: boolean }>;
    onResolveApproval?: (approvalId: string, decision: 'allow' | 'always' | 'reject') => Promise<boolean>;
    onAbortRun?: (runId?: string) => Promise<boolean>;
}

function hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken, 'utf-8').digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
    if (!a || !b || a.length !== b.length) return false;
    try {
        return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
    } catch {
        return false;
    }
}

export class RemoteControlServer {
    private readonly devicesPath: string;
    private readonly security?: SecurityManager;
    private readonly getSnapshotFn?: () => Record<string, any>;
    private readonly onStartRunFn?: RemoteControlServerOptions['onStartRun'];
    private readonly onResolveApprovalFn?: RemoteControlServerOptions['onResolveApproval'];
    private readonly onAbortRunFn?: RemoteControlServerOptions['onAbortRun'];

    private server: http.Server | null = null;
    private host = '127.0.0.1';
    private port = 0;

    private pairingTickets = new Map<string, RemotePairingTicket>();
    private authFailuresByIp = new Map<string, { count: number; resetAt: number }>();
    private activeRuns = new Map<string, RemoteRunRecord>();
    private pendingApprovals = new Map<string, RemotePendingApproval>();
    private sseClients = new Set<http.ServerResponse>();
    private eventLog: Array<{ seq: number; timestamp: number; event: Record<string, any> }> = [];
    private nextSeq = 1;

    constructor(opts: RemoteControlServerOptions) {
        fs.mkdirSync(opts.baseDir, { recursive: true });
        this.devicesPath = path.join(opts.baseDir, 'remote-devices.json');
        this.security = opts.securityManager;
        this.getSnapshotFn = opts.getStatusSnapshot;
        this.onStartRunFn = opts.onStartRun;
        this.onResolveApprovalFn = opts.onResolveApproval;
        this.onAbortRunFn = opts.onAbortRun;
    }

    private readDevices(): PairedDeviceRecord[] {
        try {
            if (!fs.existsSync(this.devicesPath)) return [];
            const parsed = JSON.parse(fs.readFileSync(this.devicesPath, 'utf-8'));
            return Array.isArray(parsed?.devices) ? parsed.devices : [];
        } catch {
            return [];
        }
    }

    private writeDevices(devices: PairedDeviceRecord[]): void {
        fs.mkdirSync(path.dirname(this.devicesPath), { recursive: true });
        fs.writeFileSync(this.devicesPath, JSON.stringify({ devices }, null, 2), 'utf-8');
    }

    isRunning(): boolean {
        return Boolean(this.server && this.port > 0);
    }

    getConnectionInfo(): { running: boolean; host: string; port: number; url: string | null } {
        return {
            running: this.isRunning(),
            host: this.host,
            port: this.port,
            url: this.isRunning() ? `http://${this.host === '0.0.0.0' ? '127.0.0.1' : this.host}:${this.port}` : null,
        };
    }

    listDevices(): PairedDeviceRecord[] {
        return this.readDevices().sort((a, b) => b.lastSeenAt - a.lastSeenAt);
    }

    createPairingCode(ttlMs = 5 * 60_000): RemotePairingTicket {
        const rawCode = crypto.randomBytes(3).toString('hex').toUpperCase();
        const ticket: RemotePairingTicket = {
            code: rawCode,
            expiresAt: Date.now() + Math.max(15_000, ttlMs),
            used: false,
        };
        this.pairingTickets.set(rawCode, ticket);
        this.security?.appendAudit({
            actor: 'user',
            action: 'remote_pairing_code_created',
            target: `code:${rawCode.slice(0, 2)}****`,
            decision: 'allow',
        });
        return ticket;
    }

    redeemPairingCode(code: string, deviceName: string): {
        ok: boolean;
        device?: PairedDeviceRecord;
        token?: string;
        error?: string;
    } {
        const norm = String(code || '').trim().toUpperCase();
        const ticket = this.pairingTickets.get(norm);
        if (!ticket || ticket.used || Date.now() > ticket.expiresAt) {
            return { ok: false, error: 'Invalid or expired pairing code' };
        }
        ticket.used = true;
        this.pairingTickets.delete(norm);

        const rawToken = `shilpi_rem_${crypto.randomBytes(24).toString('hex')}`;
        const now = Date.now();
        const rec: PairedDeviceRecord = {
            id: `dev-${now}-${crypto.randomUUID().slice(0, 6)}`,
            name: (deviceName || 'Remote Device').trim().slice(0, 80),
            tokenHash: hashToken(rawToken),
            tokenHint: `${rawToken.slice(0, 14)}...${rawToken.slice(-4)}`,
            createdAt: now,
            lastSeenAt: now,
            revoked: false,
        };
        const all = this.readDevices();
        this.writeDevices([rec, ...all]);

        this.security?.appendAudit({
            actor: 'remote_device',
            action: 'remote_device_paired',
            target: rec.name,
            decision: 'allow',
        });
        return { ok: true, device: rec, token: rawToken };
    }

    verifyDeviceToken(rawToken: string): PairedDeviceRecord | null {
        const trimmed = String(rawToken || '').trim();
        if (!trimmed) return null;
        const candidateHash = hashToken(trimmed);
        const all = this.readDevices();
        const idx = all.findIndex((d) => !d.revoked && timingSafeHexEqual(d.tokenHash, candidateHash));
        if (idx < 0) return null;
        all[idx].lastSeenAt = Date.now();
        this.writeDevices(all);
        return all[idx];
    }

    revokeDevice(deviceId: string): boolean {
        const all = this.readDevices();
        let found = false;
        const next = all.map((d) => {
            if (d.id === deviceId && !d.revoked) {
                found = true;
                return { ...d, revoked: true };
            }
            return d;
        });
        if (found) {
            this.writeDevices(next);
            this.security?.appendAudit({
                actor: 'user',
                action: 'remote_device_revoked',
                target: deviceId,
                decision: 'revoked',
            });
            this.pushEvent({ type: 'device_revoked', deviceId });
        }
        return found;
    }

    revokeAllDevices(): number {
        const all = this.readDevices();
        let count = 0;
        const next = all.map((d) => {
            if (!d.revoked) {
                count++;
                return { ...d, revoked: true };
            }
            return d;
        });
        if (count > 0) {
            this.writeDevices(next);
            this.security?.appendAudit({
                actor: 'user',
                action: 'remote_revoke_all',
                target: `${count} device(s)`,
                decision: 'revoked',
            });
        }
        return count;
    }

    registerPendingApproval(approval: RemotePendingApproval): void {
        this.pendingApprovals.set(approval.approvalId, approval);
        this.pushEvent({ type: 'command_approval', approval });
    }

    clearPendingApproval(approvalId: string): void {
        if (this.pendingApprovals.delete(approvalId)) {
            this.pushEvent({ type: 'approval_cleared', approvalId });
        }
    }

    pushEvent(event: Record<string, any>): void {
        const packet = { seq: this.nextSeq++, timestamp: Date.now(), event };
        this.eventLog = [...this.eventLog.slice(-199), packet];
        const ssePayload = `id: ${packet.seq}\nevent: shilpi\ndata: ${JSON.stringify(packet)}\n\n`;
        for (const client of Array.from(this.sseClients)) {
            try {
                client.write(ssePayload);
            } catch {
                this.sseClients.delete(client);
            }
        }
    }

    getRecentEvents(sinceSeq = 0): Array<{ seq: number; timestamp: number; event: Record<string, any> }> {
        return this.eventLog.filter((e) => e.seq > sinceSeq);
    }

    private isRateLimited(clientIp: string): boolean {
        const now = Date.now();
        const rec = this.authFailuresByIp.get(clientIp);
        if (!rec || now > rec.resetAt) return false;
        return rec.count >= 8;
    }

    private recordAuthFailure(clientIp: string): void {
        const now = Date.now();
        const rec = this.authFailuresByIp.get(clientIp);
        if (!rec || now > rec.resetAt) {
            this.authFailuresByIp.set(clientIp, { count: 1, resetAt: now + 60_000 });
        } else {
            rec.count += 1;
        }
    }

    async start(options: { host?: '127.0.0.1' | '0.0.0.0'; port?: number } = {}): Promise<{
        running: boolean;
        host: string;
        port: number;
        url: string;
    }> {
        if (this.server && this.port > 0) {
            return {
                running: true,
                host: this.host,
                port: this.port,
                url: this.getConnectionInfo().url!,
            };
        }
        this.host = options.host === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1';
        const requestedPort = typeof options.port === 'number' ? options.port : 0;

        this.server = http.createServer((req, res) => {
            void this.handleNodeRequest(req, res);
        });

        await new Promise<void>((resolve, reject) => {
            const onErr = (err: Error) => {
                this.server?.off('error', onErr);
                reject(err);
            };
            this.server!.once('error', onErr);
            this.server!.listen(requestedPort, this.host, () => {
                this.server?.off('error', onErr);
                const addr = this.server?.address();
                this.port = typeof addr === 'object' && addr ? addr.port : 0;
                resolve();
            });
        });

        return {
            running: true,
            host: this.host,
            port: this.port,
            url: this.getConnectionInfo().url!,
        };
    }

    async stop(): Promise<void> {
        for (const client of Array.from(this.sseClients)) {
            try {
                client.end();
            } catch {}
        }
        this.sseClients.clear();
        if (!this.server) return;
        const srv = this.server;
        this.server = null;
        this.port = 0;
        await new Promise<void>((resolve) => srv.close(() => resolve()));
    }

    async processRawRequest(input: {
        method?: string;
        url?: string;
        headers?: Record<string, string | string[] | undefined>;
        rawBody?: string;
        remoteIp?: string;
    }): Promise<{ status: number; contentType: string; body: any }> {
        const reqUrl = new URL(input.url || '/', 'http://127.0.0.1');
        const pathname = reqUrl.pathname;
        const method = (input.method || 'GET').toUpperCase();
        const clientIp = input.remoteIp || '127.0.0.1';

        if (method === 'GET' && (pathname === '/' || pathname === '/remote')) {
            return {
                status: 200,
                contentType: 'text/html; charset=utf-8',
                body: buildRemoteControlHtmlUi(),
            };
        }

        if (pathname === '/api/remote/pair' && method === 'POST') {
            if (this.isRateLimited(clientIp)) {
                return {
                    status: 429,
                    contentType: 'application/json',
                    body: { error: 'Too many pairing failures. Try again in 1 minute.' },
                };
            }
            let parsed: any = {};
            try {
                parsed = JSON.parse(input.rawBody || '{}');
            } catch {
                return { status: 400, contentType: 'application/json', body: { error: 'Invalid JSON' } };
            }
            const res = this.redeemPairingCode(String(parsed.code || ''), String(parsed.deviceName || 'Web Client'));
            if (!res.ok) {
                this.recordAuthFailure(clientIp);
                return { status: 401, contentType: 'application/json', body: { error: res.error } };
            }
            return {
                status: 200,
                contentType: 'application/json',
                body: {
                    ok: true,
                    deviceId: res.device!.id,
                    deviceName: res.device!.name,
                    token: res.token,
                },
            };
        }

        // Protected API routes require valid non-revoked bearer device token
        const authHdr = input.headers?.authorization;
        const authStr = Array.isArray(authHdr) ? authHdr[0] || '' : String(authHdr || '');
        const bearer = authStr.startsWith('Bearer ') ? authStr.slice(7).trim() : reqUrl.searchParams.get('token') || '';
        const device = this.verifyDeviceToken(bearer);
        if (!device) {
            this.recordAuthFailure(clientIp);
            return {
                status: 401,
                contentType: 'application/json',
                body: { error: 'Unauthorized: invalid or revoked device token' },
            };
        }

        if (pathname === '/api/remote/status' && method === 'GET') {
            const extra = this.getSnapshotFn ? this.getSnapshotFn() : {};
            return {
                status: 200,
                contentType: 'application/json',
                body: {
                    ok: true,
                    device: { id: device.id, name: device.name },
                    activeRuns: Array.from(this.activeRuns.values()),
                    pendingApprovals: Array.from(this.pendingApprovals.values()),
                    recentEvents: this.getRecentEvents(Number(reqUrl.searchParams.get('since') || 0)),
                    ...extra,
                },
            };
        }

        if (pathname === '/api/remote/run' && method === 'POST') {
            let parsed: any = {};
            try {
                parsed = JSON.parse(input.rawBody || '{}');
            } catch {
                return { status: 400, contentType: 'application/json', body: { error: 'Invalid JSON' } };
            }
            const instruction = String(parsed.instruction || '').trim();
            if (!instruction) {
                return { status: 400, contentType: 'application/json', body: { error: 'Instruction is required' } };
            }
            const runId = `rem-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
            const rec: RemoteRunRecord = {
                runId,
                instruction,
                workspaceRoot: parsed.workspaceRoot || null,
                status: 'running',
                deviceId: device.id,
                startedAt: Date.now(),
            };
            this.activeRuns.set(runId, rec);
            this.pushEvent({ type: 'run_started', runId, instruction, deviceName: device.name });
            this.security?.appendAudit({
                actor: `remote:${device.name}`,
                sessionId: runId,
                workspaceRoot: rec.workspaceRoot || undefined,
                action: 'remote_run',
                target: instruction.slice(0, 120),
                decision: 'allow',
            });

            if (this.onStartRunFn) {
                void this.onStartRunFn({
                    runId,
                    instruction,
                    workspaceRoot: rec.workspaceRoot,
                    engine: parsed.engine,
                    model: parsed.model,
                    emit: (ev) => {
                        if (ev.type === 'command_approval' && ev.approval_id) {
                            this.registerPendingApproval({
                                approvalId: String(ev.approval_id),
                                runId,
                                command: String(ev.command || ''),
                                cwd: ev.cwd,
                                reason: ev.reason,
                                createdAt: Date.now(),
                            });
                        }
                        this.pushEvent({ ...ev, runId });
                    },
                })
                    .then((out) => {
                        rec.status = out.aborted ? 'aborted' : out.ok ? 'completed' : 'failed';
                        rec.summary = out.summary;
                        rec.error = out.error;
                        rec.endedAt = Date.now();
                        this.pushEvent({
                            type: 'run_finished',
                            runId,
                            status: rec.status,
                            summary: rec.summary,
                            error: rec.error,
                        });
                    })
                    .catch((err: any) => {
                        rec.status = 'failed';
                        rec.error = err?.message || String(err);
                        rec.endedAt = Date.now();
                        this.pushEvent({ type: 'run_finished', runId, status: 'failed', error: rec.error });
                    });
            }

            return {
                status: 200,
                contentType: 'application/json',
                body: { ok: true, runId, status: rec.status },
            };
        }

        if (pathname === '/api/remote/approve' && method === 'POST') {
            let parsed: any = {};
            try {
                parsed = JSON.parse(input.rawBody || '{}');
            } catch {
                return { status: 400, contentType: 'application/json', body: { error: 'Invalid JSON' } };
            }
            const approvalId = String(parsed.approvalId || '').trim();
            const decision = (parsed.decision === 'allow' || parsed.decision === 'always' || parsed.decision === 'reject')
                ? parsed.decision
                : null;
            if (!approvalId || !decision) {
                return { status: 400, contentType: 'application/json', body: { error: 'approvalId and valid decision required' } };
            }
            const resolved = this.onResolveApprovalFn ? await this.onResolveApprovalFn(approvalId, decision) : this.pendingApprovals.has(approvalId);
            this.clearPendingApproval(approvalId);
            this.security?.appendAudit({
                actor: `remote:${device.name}`,
                action: 'remote_approval_decision',
                target: approvalId,
                decision,
            });
            return {
                status: 200,
                contentType: 'application/json',
                body: { ok: resolved, approvalId, decision },
            };
        }

        if (pathname === '/api/remote/abort' && method === 'POST') {
            let parsed: any = {};
            try {
                parsed = JSON.parse(input.rawBody || '{}');
            } catch {}
            const ok = this.onAbortRunFn ? await this.onAbortRunFn(parsed.runId) : true;
            if (parsed.runId && this.activeRuns.has(parsed.runId)) {
                const r = this.activeRuns.get(parsed.runId)!;
                r.status = 'aborted';
                r.endedAt = Date.now();
            }
            this.pushEvent({ type: 'aborted', runId: parsed.runId });
            return { status: 200, contentType: 'application/json', body: { ok } };
        }

        return { status: 404, contentType: 'application/json', body: { error: 'Not found' } };
    }

    private async handleNodeRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        if (reqUrl.pathname === '/api/remote/events' && (req.method || 'GET').toUpperCase() === 'GET') {
            const authHdr = String(req.headers.authorization || '');
            const token = authHdr.startsWith('Bearer ')
                ? authHdr.slice(7).trim()
                : reqUrl.searchParams.get('token') || '';
            const device = this.verifyDeviceToken(token);
            if (!device) {
                res.writeHead(401, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Unauthorized' }));
                return;
            }
            res.writeHead(200, {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                Connection: 'keep-alive',
            });
            this.sseClients.add(res);
            for (const item of this.getRecentEvents(Number(reqUrl.searchParams.get('since') || 0))) {
                res.write(`id: ${item.seq}\nevent: shilpi\ndata: ${JSON.stringify(item)}\n\n`);
            }
            req.on('close', () => {
                this.sseClients.delete(res);
            });
            return;
        }

        let rawBody = '';
        for await (const chunk of req) {
            rawBody += Buffer.isBuffer(chunk) ? chunk.toString('utf-8') : String(chunk);
            if (rawBody.length > 2 * 1024 * 1024) {
                res.writeHead(413, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Payload too large' }));
                return;
            }
        }
        const reply = await this.processRawRequest({
            method: req.method,
            url: req.url,
            headers: req.headers,
            rawBody,
            remoteIp: req.socket.remoteAddress || '127.0.0.1',
        });
        res.writeHead(reply.status, { 'Content-Type': reply.contentType });
        res.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body));
    }
}

export function buildRemoteControlHtmlUi(): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Shilpi Remote Control</title>
<style>
body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:#11101a;color:#f3f2f8;padding:16px;max-width:760px;margin-inline:auto}
.card{background:#191826;border:1px solid rgba(255,255,255,.1);border-radius:14px;padding:14px;margin-bottom:12px}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
input,textarea{background:#11101a;border:1px solid rgba(255,255,255,.14);color:#fff;border-radius:10px;padding:8px 10px;font-size:13px;width:100%;box-sizing:border-box}
button{background:#5838d6;border:0;color:#fff;padding:8px 14px;border-radius:10px;font-weight:600;cursor:pointer;font-size:12px}
button.sec{background:rgba(255,255,255,.08)}button.danger{background:#dc2626}
.badge{padding:2px 8px;border-radius:999px;font-size:11px;background:rgba(124,92,255,.2);color:#c4b5fd}
pre{background:#0b0a12;padding:10px;border-radius:10px;overflow:auto;max-height:280px;font-size:11.5px;white-space:pre-wrap}
</style>
</head>
<body>
<div class="row" style="justify-content:space-between;margin-bottom:12px">
  <div><strong>Shilpi Remote Control</strong> <span id="devBadge" class="badge">Disconnected</span></div>
  <button id="notifBtn" class="sec" onclick="enableNotifs()">Enable Push Alerts</button>
</div>
<div id="pairCard" class="card">
  <div style="font-size:13px;font-weight:600;margin-bottom:8px">Pair Remote Device</div>
  <div class="row">
    <input id="pairCode" placeholder="6-character pairing code from Shilpi Settings" style="flex:1;min-width:160px" />
    <input id="devName" placeholder="Device name (e.g. Pixel / Laptop)" value="Web Remote" style="flex:1;min-width:140px" />
    <button onclick="pair()">Pair Device</button>
  </div>
</div>
<div id="ctrlCard" class="card" style="display:none">
  <div class="row" style="justify-content:space-between;margin-bottom:8px">
    <span id="wsLabel" style="font-size:12px;color:#9a97b0"></span>
    <button class="danger" onclick="abortRun()">Abort Active Run</button>
  </div>
  <textarea id="promptBox" rows="3" placeholder="Send instruction to Shilpi daemon..."></textarea>
  <div class="row" style="justify-content:flex-end;margin-top:8px">
    <button onclick="sendRun()">Run on Daemon</button>
  </div>
</div>
<div id="approvalsCard" class="card" style="display:none">
  <div style="font-size:13px;font-weight:600;color:#fbbf24;margin-bottom:8px">Pending Approvals</div>
  <div id="approvalsList"></div>
</div>
<div class="card">
  <div style="font-size:12px;color:#9a97b0;margin-bottom:6px">Live Stream &amp; Events</div>
  <pre id="log">Ready.</pre>
</div>
<script>
let token = localStorage.getItem('shilpi_remote_token') || '';
let es = null;
function appendLog(txt){const el=document.getElementById('log');el.textContent=(el.textContent+'\\n'+txt).slice(-16000);el.scrollTop=el.scrollHeight;}
function enableNotifs(){if('Notification' in window) Notification.requestPermission();}
async function pair(){
  const code=document.getElementById('pairCode').value.trim();
  const deviceName=document.getElementById('devName').value.trim();
  const res=await fetch('/api/remote/pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code,deviceName})});
  const data=await res.json();
  if(!res.ok){alert(data.error||'Pairing failed');return;}
  token=data.token;localStorage.setItem('shilpi_remote_token',token);initSession();
}
async function refreshStatus(){
  if(!token) return;
  const res=await fetch('/api/remote/status',{headers:{Authorization:'Bearer '+token}});
  if(!res.ok){localStorage.removeItem('shilpi_remote_token');token='';document.getElementById('pairCard').style.display='block';document.getElementById('ctrlCard').style.display='none';document.getElementById('devBadge').textContent='Disconnected';return;}
  const st=await res.json();
  document.getElementById('pairCard').style.display='none';
  document.getElementById('ctrlCard').style.display='block';
  document.getElementById('devBadge').textContent=st.device?.name||'Paired';
  document.getElementById('wsLabel').textContent='Workspace: '+(st.workspaceRoot||'default');
  renderApprovals(st.pendingApprovals||[]);
}
function renderApprovals(list){
  const card=document.getElementById('approvalsCard');const wrap=document.getElementById('approvalsList');
  if(!list.length){card.style.display='none';return;}
  card.style.display='block';
  wrap.innerHTML=list.map(a=>'<div style="margin-bottom:8px"><code>'+a.command+'</code> <div class="row" style="margin-top:4px"><button onclick="decide(\\''+a.approvalId+'\\',\\'allow\\')">Allow</button><button class="sec" onclick="decide(\\''+a.approvalId+'\\',\\'always\\')">Always</button><button class="danger" onclick="decide(\\''+a.approvalId+'\\',\\'reject\\')">Deny</button></div></div>').join('');
}
async function decide(approvalId,decision){
  await fetch('/api/remote/approve',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({approvalId,decision})});
  refreshStatus();
}
async function sendRun(){
  const instruction=document.getElementById('promptBox').value.trim();if(!instruction)return;
  document.getElementById('promptBox').value='';
  await fetch('/api/remote/run',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({instruction})});
}
async function abortRun(){await fetch('/api/remote/abort',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:'{}'});}
function initSession(){
  refreshStatus();
  if(es) es.close();
  es=new EventSource('/api/remote/events?token='+encodeURIComponent(token));
  es.addEventListener('shilpi',(ev)=>{
    const d=JSON.parse(ev.data);const e=d.event||{};
    appendLog('['+(e.type||'event')+'] '+(e.summary||e.text||e.tool||JSON.stringify(e)));
    if(e.type==='command_approval'){
      refreshStatus();
      if('Notification' in window && Notification.permission==='granted'){
        new Notification('Shilpi Approval Needed',{body:e.approval?.command||'Command confirmation requested'});
      }
    }else if(e.type==='approval_cleared'||e.type==='run_finished'){refreshStatus();}
  });
}
if(token) initSession();
</script>
</body>
</html>`;
}
