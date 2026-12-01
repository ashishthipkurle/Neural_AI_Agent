import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ArtifactManager, ArtifactRecord } from '../artifacts/ArtifactManager';
import type { SecurityManager } from '../security/SecurityManager';

export type ScheduleKind = 'cron' | 'interval';
export type ScheduledTaskTarget = 'terminal' | 'agent';

export interface ScheduledTaskRunRecord {
    id: string;
    startedAt: number;
    endedAt: number;
    durationMs: number;
    status: 'success' | 'failed';
    summary: string;
    error?: string;
    artifactId?: string;
}

export interface ScheduledTaskConfig {
    id: string;
    name: string;
    enabled: boolean;
    scheduleKind: ScheduleKind;
    cronExpr: string;
    intervalMinutes: number;
    target: ScheduledTaskTarget;
    command?: string;
    prompt?: string;
    engine?: 'auto' | 'opencode' | 'classic' | 'acp';
    model?: string;
    workspaceRoot?: string | null;
    saveResultAsArtifact: boolean;
    notifyOnFailure: boolean;
    lastRunAt?: number;
    nextRunAt?: number;
    lastStatus?: 'idle' | 'running' | 'success' | 'failed';
    history: ScheduledTaskRunRecord[];
    createdAt: number;
    updatedAt: number;
}

function parseCronField(field: string, minVal: number, maxVal: number): number[] {
    const out = new Set<number>();
    for (const rawPart of String(field || '').split(',')) {
        const part = rawPart.trim();
        if (!part) continue;
        if (part === '*') {
            for (let i = minVal; i <= maxVal; i++) out.add(i);
        } else if (part.includes('/')) {
            const [base, stepRaw] = part.split('/', 2);
            const step = Math.max(1, Number.parseInt(stepRaw, 10) || 1);
            let start = minVal;
            let end = maxVal;
            if (base !== '*') {
                if (base.includes('-')) {
                    const [a, b] = base.split('-', 2);
                    start = Number.parseInt(a, 10);
                    end = Number.parseInt(b, 10);
                } else {
                    start = Number.parseInt(base, 10);
                }
            }
            if (!Number.isNaN(start) && !Number.isNaN(end)) {
                for (let i = Math.max(minVal, start); i <= Math.min(maxVal, end); i += step) {
                    out.add(i);
                }
            }
        } else if (part.includes('-')) {
            const [a, b] = part.split('-', 2);
            const start = Number.parseInt(a, 10);
            const end = Number.parseInt(b, 10);
            if (!Number.isNaN(start) && !Number.isNaN(end)) {
                for (let i = Math.max(minVal, start); i <= Math.min(maxVal, end); i++) out.add(i);
            }
        } else {
            const n = Number.parseInt(part, 10);
            if (!Number.isNaN(n) && n >= minVal && n <= maxVal) out.add(n);
        }
    }
    return Array.from(out).sort((a, b) => a - b);
}

export function matchesCronExpression(cronExpr: string, date: Date): boolean {
    const parts = String(cronExpr || '').trim().split(/\s+/);
    if (parts.length !== 5) return false;
    const [mF, hF, dF, moF, dowF] = parts;
    const mins = parseCronField(mF, 0, 59);
    const hrs = parseCronField(hF, 0, 23);
    const days = parseCronField(dF, 1, 31);
    const months = parseCronField(moF, 1, 12);
    const dows = parseCronField(dowF, 0, 6);

    return (
        mins.includes(date.getMinutes()) &&
        hrs.includes(date.getHours()) &&
        days.includes(date.getDate()) &&
        months.includes(date.getMonth() + 1) &&
        dows.includes(date.getDay())
    );
}

export function computeNextRunTimestamp(
    task: Pick<ScheduledTaskConfig, 'scheduleKind' | 'cronExpr' | 'intervalMinutes' | 'lastRunAt'>,
    nowMs = Date.now()
): number | undefined {
    if (task.scheduleKind === 'interval') {
        const mins = Math.max(1, Number(task.intervalMinutes || 60));
        const base = task.lastRunAt && task.lastRunAt > 0 ? task.lastRunAt : nowMs;
        let next = base + mins * 60_000;
        while (next <= nowMs) next += mins * 60_000;
        return next;
    }

    const parts = String(task.cronExpr || '').trim().split(/\s+/);
    if (parts.length !== 5) return undefined;
    const probe = new Date(nowMs);
    probe.setSeconds(0, 0);
    probe.setMinutes(probe.getMinutes() + 1);
    // Scan up to 7 days of minutes
    for (let i = 0; i < 7 * 24 * 60; i++) {
        if (matchesCronExpression(task.cronExpr, probe)) {
            return probe.getTime();
        }
        probe.setMinutes(probe.getMinutes() + 1);
    }
    return undefined;
}

export interface AgentSchedulerOptions {
    baseDir: string;
    artifactManager?: ArtifactManager;
    securityManager?: SecurityManager;
    executeAgentTask?: (task: ScheduledTaskConfig) => Promise<{ ok: boolean; summary: string; error?: string }>;
    emitEvent?: (ev: { type: string; [key: string]: any }) => void;
    tickIntervalMs?: number;
}

export class AgentScheduler {
    private readonly filePath: string;
    private readonly artifactManager?: ArtifactManager;
    private readonly securityManager?: SecurityManager;
    private readonly executeAgentTaskFn?: (
        task: ScheduledTaskConfig
    ) => Promise<{ ok: boolean; summary: string; error?: string }>;
    private readonly emitFn?: (ev: { type: string; [key: string]: any }) => void;
    private readonly tickMs: number;

    private timer: NodeJS.Timeout | null = null;
    private readonly inFlight = new Set<string>();
    private readonly lastTriggeredMinuteKey = new Map<string, string>();

    constructor(opts: AgentSchedulerOptions) {
        fs.mkdirSync(opts.baseDir, { recursive: true });
        this.filePath = path.join(opts.baseDir, 'schedules.json');
        this.artifactManager = opts.artifactManager;
        this.securityManager = opts.securityManager;
        this.executeAgentTaskFn = opts.executeAgentTask;
        this.emitFn = opts.emitEvent;
        this.tickMs = Math.max(2000, opts.tickIntervalMs || 20_000);
    }

    private readAll(): ScheduledTaskConfig[] {
        try {
            if (!fs.existsSync(this.filePath)) return [];
            const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
            return Array.isArray(parsed?.tasks) ? parsed.tasks : [];
        } catch {
            return [];
        }
    }

    private writeAll(tasks: ScheduledTaskConfig[]): void {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        fs.writeFileSync(this.filePath, JSON.stringify({ tasks }, null, 2), 'utf-8');
    }

    listTasks(): ScheduledTaskConfig[] {
        return this.readAll().sort((a, b) => b.updatedAt - a.updatedAt);
    }

    saveTask(input: {
        id?: string;
        name: string;
        enabled?: boolean;
        scheduleKind: ScheduleKind;
        cronExpr?: string;
        intervalMinutes?: number;
        target: ScheduledTaskTarget;
        command?: string;
        prompt?: string;
        engine?: ScheduledTaskConfig['engine'];
        model?: string;
        workspaceRoot?: string | null;
        saveResultAsArtifact?: boolean;
        notifyOnFailure?: boolean;
    }): ScheduledTaskConfig {
        const all = this.readAll();
        const now = Date.now();
        const existing = input.id ? all.find((t) => t.id === input.id) : undefined;
        const nextTask: ScheduledTaskConfig = {
            id: input.id || `sched-${crypto.randomUUID().slice(0, 8)}`,
            name: (input.name || 'Scheduled Task').trim(),
            enabled: input.enabled ?? existing?.enabled ?? true,
            scheduleKind: input.scheduleKind || 'cron',
            cronExpr: (input.cronExpr || '0 9 * * *').trim(),
            intervalMinutes: Math.max(1, Number(input.intervalMinutes || 60)),
            target: input.target || 'terminal',
            command: input.command?.trim() || undefined,
            prompt: input.prompt?.trim() || undefined,
            engine: input.engine || 'auto',
            model: input.model,
            workspaceRoot: input.workspaceRoot ?? existing?.workspaceRoot ?? null,
            saveResultAsArtifact: input.saveResultAsArtifact ?? existing?.saveResultAsArtifact ?? true,
            notifyOnFailure: input.notifyOnFailure ?? existing?.notifyOnFailure ?? true,
            lastRunAt: existing?.lastRunAt,
            lastStatus: existing?.lastStatus || 'idle',
            history: existing?.history || [],
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
        };
        nextTask.nextRunAt = nextTask.enabled ? computeNextRunTimestamp(nextTask, now) : undefined;

        const next = existing ? all.map((t) => (t.id === nextTask.id ? nextTask : t)) : [nextTask, ...all];
        this.writeAll(next);
        this.emitFn?.({ type: 'scheduler:updated', tasks: this.listTasks() });
        return nextTask;
    }

    toggleTask(id: string, enabled: boolean): ScheduledTaskConfig | null {
        const all = this.readAll();
        const idx = all.findIndex((t) => t.id === id);
        if (idx < 0) return null;
        const now = Date.now();
        all[idx] = {
            ...all[idx],
            enabled,
            updatedAt: now,
            nextRunAt: enabled ? computeNextRunTimestamp(all[idx], now) : undefined,
        };
        this.writeAll(all);
        this.emitFn?.({ type: 'scheduler:updated', tasks: this.listTasks() });
        return all[idx];
    }

    deleteTask(id: string): boolean {
        const all = this.readAll();
        const next = all.filter((t) => t.id !== id);
        if (next.length === all.length) return false;
        this.writeAll(next);
        this.emitFn?.({ type: 'scheduler:updated', tasks: this.listTasks() });
        return true;
    }

    private runShellCommand(command: string, workspaceRoot?: string | null): Promise<{
        ok: boolean;
        summary: string;
        error?: string;
    }> {
        if (this.securityManager) {
            const evalRes = this.securityManager.evaluateTerminalCommand(command, workspaceRoot);
            if (evalRes.decision === 'deny') {
                return Promise.resolve({
                    ok: false,
                    summary: evalRes.reason,
                    error: evalRes.reason,
                });
            }
        }
        const cwd =
            workspaceRoot && fs.existsSync(workspaceRoot) ? workspaceRoot : process.cwd();
        const env = this.securityManager
            ? this.securityManager.getSandboxEnv(process.env)
            : { ...process.env };

        return new Promise((resolve) => {
            const started = Date.now();
            const child = spawn(command, { shell: true, cwd, env, windowsHide: true });
            let out = '';
            let err = '';
            const timer = setTimeout(() => {
                try {
                    child.kill();
                } catch {}
                resolve({
                    ok: false,
                    summary: 'Scheduled command timed out (120s)',
                    error: err || 'Timeout after 120s',
                });
            }, 120_000);

            child.stdout?.on('data', (c) => {
                out += c.toString('utf-8');
            });
            child.stderr?.on('data', (c) => {
                err += c.toString('utf-8');
            });
            child.on('error', (e) => {
                clearTimeout(timer);
                resolve({ ok: false, summary: e.message, error: e.message });
            });
            child.on('close', (code) => {
                clearTimeout(timer);
                const combined = [out.trim(), err.trim()].filter(Boolean).join('\n');
                const dur = ((Date.now() - started) / 1000).toFixed(1);
                if (code === 0) {
                    resolve({
                        ok: true,
                        summary: combined.slice(0, 1200) || `Exited cleanly (0) in ${dur}s`,
                    });
                } else {
                    resolve({
                        ok: false,
                        summary: `Exited with code ${code} (${dur}s)`,
                        error: (err || out || `Exit code ${code}`).trim().slice(0, 1200),
                    });
                }
            });
        });
    }

    async runTaskNow(taskId: string): Promise<ScheduledTaskRunRecord> {
        const all = this.readAll();
        const task = all.find((t) => t.id === taskId);
        if (!task) throw new Error(`Scheduled task "${taskId}" not found`);
        if (this.inFlight.has(taskId)) {
            throw new Error(`Scheduled task "${task.name}" is already running`);
        }

        this.inFlight.add(taskId);
        const startedAt = Date.now();
        this.updateTaskStatus(taskId, 'running', startedAt);
        this.emitFn?.({ type: 'scheduler:run_started', taskId, name: task.name });

        let res: { ok: boolean; summary: string; error?: string };
        try {
            if (task.target === 'agent') {
                if (this.executeAgentTaskFn) {
                    res = await this.executeAgentTaskFn(task);
                } else {
                    this.emitFn?.({ type: 'scheduler:trigger_agent', task });
                    res = {
                        ok: true,
                        summary: `Dispatched agent task "${task.name}" to IDE`,
                    };
                }
            } else {
                const cmd = (task.command || '').trim();
                if (!cmd) {
                    res = { ok: false, summary: 'No command specified', error: 'Empty command' };
                } else {
                    res = await this.runShellCommand(cmd, task.workspaceRoot);
                }
            }
        } catch (err: any) {
            res = { ok: false, summary: err?.message || 'Task error', error: err?.message || String(err) };
        } finally {
            this.inFlight.delete(taskId);
        }

        const endedAt = Date.now();
        let artifact: ArtifactRecord | undefined;
        if (task.saveResultAsArtifact && this.artifactManager) {
            artifact = this.artifactManager.create({
                sessionId: `schedule-${task.id}`,
                workspaceRoot: task.workspaceRoot || null,
                kind: 'walkthrough',
                title: `[Scheduled] ${task.name} — ${res.ok ? 'Success' : 'Failed'}`,
                summary: res.summary.slice(0, 160),
                content: [
                    `# Scheduled Run: ${task.name}`,
                    `- **Status:** ${res.ok ? 'Success' : 'Failed'}`,
                    `- **Duration:** ${((endedAt - startedAt) / 1000).toFixed(2)}s`,
                    res.error ? `- **Error:** ${res.error}` : '',
                    '',
                    '## Output / Summary',
                    res.summary || '(empty)',
                ]
                    .filter(Boolean)
                    .join('\n'),
            });
        }

        const record: ScheduledTaskRunRecord = {
            id: `run-${endedAt}-${crypto.randomUUID().slice(0, 6)}`,
            startedAt,
            endedAt,
            durationMs: Math.max(1, endedAt - startedAt),
            status: res.ok ? 'success' : 'failed',
            summary: res.summary,
            error: res.error,
            artifactId: artifact?.id,
        };

        this.recordCompletion(taskId, record);

        this.securityManager?.appendAudit({
            actor: 'scheduler',
            workspaceRoot: task.workspaceRoot || undefined,
            action: 'scheduled_task_run',
            target: task.name,
            decision: record.status,
            detail: record.error || record.summary,
        });

        this.emitFn?.({
            type: 'scheduler:run_finished',
            taskId,
            name: task.name,
            record,
            notifyFailure: !res.ok && task.notifyOnFailure,
        });

        return record;
    }

    private updateTaskStatus(taskId: string, status: ScheduledTaskConfig['lastStatus'], lastRunAt?: number): void {
        const all = this.readAll();
        const next = all.map((t) =>
            t.id === taskId ? { ...t, lastStatus: status, lastRunAt: lastRunAt ?? t.lastRunAt } : t
        );
        this.writeAll(next);
        this.emitFn?.({ type: 'scheduler:updated', tasks: this.listTasks() });
    }

    private recordCompletion(taskId: string, record: ScheduledTaskRunRecord): void {
        const all = this.readAll();
        const next = all.map((t) => {
            if (t.id !== taskId) return t;
            const history = [record, ...(t.history || [])].slice(0, 30);
            const updated: ScheduledTaskConfig = {
                ...t,
                lastStatus: record.status,
                lastRunAt: record.startedAt,
                updatedAt: record.endedAt,
                history,
            };
            updated.nextRunAt = updated.enabled
                ? computeNextRunTimestamp(updated, record.endedAt)
                : undefined;
            return updated;
        });
        this.writeAll(next);
        this.emitFn?.({ type: 'scheduler:updated', tasks: this.listTasks() });
    }

    async tick(now = new Date()): Promise<string[]> {
        const triggered: string[] = [];
        const tasks = this.readAll();
        const nowMs = now.getTime();
        const minKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${now.getHours()}-${now.getMinutes()}`;

        for (const task of tasks) {
            if (!task.enabled || this.inFlight.has(task.id)) continue;

            let shouldRun = false;
            if (task.scheduleKind === 'cron') {
                if (matchesCronExpression(task.cronExpr, now) && this.lastTriggeredMinuteKey.get(task.id) !== minKey) {
                    this.lastTriggeredMinuteKey.set(task.id, minKey);
                    shouldRun = true;
                }
            } else {
                const intervalMs = Math.max(1, Number(task.intervalMinutes || 60)) * 60_000;
                const dueAt = (task.lastRunAt || task.createdAt) + intervalMs;
                if (nowMs >= dueAt) {
                    shouldRun = true;
                }
            }

            if (shouldRun) {
                triggered.push(task.id);
                void this.runTaskNow(task.id).catch(() => {});
            }
        }
        return triggered;
    }

    start(): void {
        if (this.timer) return;
        this.timer = setInterval(() => {
            void this.tick();
        }, this.tickMs);
    }

    stop(): void {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }
}
