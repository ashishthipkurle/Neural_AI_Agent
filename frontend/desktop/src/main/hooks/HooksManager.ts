import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type HookEventName = 'PreToolUse' | 'PostToolUse' | 'OnStop' | 'OnError';

export interface LifecycleHookRule {
    id: string;
    name: string;
    event: HookEventName;
    matcher?: string;
    command: string;
    scope: 'global' | 'workspace';
    workspaceRoot?: string | null;
    pluginId?: string;
    enabled: boolean;
    blockOnNonZero?: boolean;
    timeoutMs?: number;
    createdAt: number;
    updatedAt: number;
}

export interface HookPayload {
    event: HookEventName;
    tool?: string;
    args?: Record<string, any>;
    result?: any;
    error?: string;
    summary?: string;
    workspaceRoot?: string | null;
    sessionId?: string;
}

export interface HookExecutionRecord {
    id: string;
    hookId: string;
    hookName: string;
    event: HookEventName;
    tool?: string;
    decision: 'allow' | 'block' | 'modify' | 'ok' | 'error';
    reason?: string;
    stdout?: string;
    stderr?: string;
    durationMs: number;
    timestamp: number;
}

export interface PreToolEvaluationResult {
    blocked: boolean;
    reason?: string;
    args: Record<string, any>;
    executions: HookExecutionRecord[];
}

export class HooksManager {
    private readonly globalFile: string;
    private executionHistory: HookExecutionRecord[] = [];

    constructor(baseDir: string) {
        fs.mkdirSync(baseDir, { recursive: true });
        this.globalFile = path.join(baseDir, 'hooks.json');
    }

    private workspaceHookFile(workspaceRoot?: string | null): string | null {
        if (!workspaceRoot || !workspaceRoot.trim()) return null;
        return path.join(path.resolve(workspaceRoot), '.agents', 'hooks.json');
    }

    private readFileHooks(fp: string, fallbackScope: 'global' | 'workspace', workspaceRoot?: string | null): LifecycleHookRule[] {
        try {
            if (!fs.existsSync(fp)) return [];
            const raw = JSON.parse(fs.readFileSync(fp, 'utf-8'));
            const list = Array.isArray(raw?.hooks) ? raw.hooks : Array.isArray(raw) ? raw : [];
            return list
                .filter((h: any) => h && typeof h === 'object' && h.event && h.command)
                .map((h: any) => ({
                    id: String(h.id || `hook-${crypto.randomUUID().slice(0, 8)}`),
                    name: String(h.name || `${h.event} Hook`),
                    event: h.event as HookEventName,
                    matcher: typeof h.matcher === 'string' ? h.matcher : '*',
                    command: String(h.command),
                    scope: fallbackScope,
                    workspaceRoot: fallbackScope === 'workspace' ? workspaceRoot || null : null,
                    pluginId: typeof h.pluginId === 'string' ? h.pluginId : undefined,
                    enabled: h.enabled !== false,
                    blockOnNonZero: h.blockOnNonZero !== false,
                    timeoutMs: typeof h.timeoutMs === 'number' ? h.timeoutMs : 8000,
                    createdAt: Number(h.createdAt || Date.now()),
                    updatedAt: Number(h.updatedAt || Date.now()),
                }));
        } catch {
            return [];
        }
    }

    private writeFileHooks(fp: string, hooks: LifecycleHookRule[]): void {
        fs.mkdirSync(path.dirname(fp), { recursive: true });
        fs.writeFileSync(fp, JSON.stringify({ hooks }, null, 2), 'utf-8');
    }

    listHooks(workspaceRoot?: string | null): LifecycleHookRule[] {
        const globalHooks = this.readFileHooks(this.globalFile, 'global', null);
        const wsFp = this.workspaceHookFile(workspaceRoot);
        const wsHooks = wsFp ? this.readFileHooks(wsFp, 'workspace', workspaceRoot) : [];
        return [...wsHooks, ...globalHooks];
    }

    saveHook(input: {
        id?: string;
        name: string;
        event: HookEventName;
        matcher?: string;
        command: string;
        scope?: 'global' | 'workspace';
        workspaceRoot?: string | null;
        pluginId?: string;
        enabled?: boolean;
        blockOnNonZero?: boolean;
        timeoutMs?: number;
    }): LifecycleHookRule {
        const scope = input.scope === 'workspace' && input.workspaceRoot ? 'workspace' : 'global';
        const fp = scope === 'workspace' ? this.workspaceHookFile(input.workspaceRoot)! : this.globalFile;
        const current = this.readFileHooks(fp, scope, input.workspaceRoot);
        const now = Date.now();
        const existing = input.id ? current.find((h) => h.id === input.id) : undefined;
        const rule: LifecycleHookRule = {
            id: input.id || `hook-${crypto.randomUUID().slice(0, 8)}`,
            name: (input.name || `${input.event} Hook`).trim(),
            event: input.event,
            matcher: (input.matcher || '*').trim(),
            command: input.command.trim(),
            scope,
            workspaceRoot: scope === 'workspace' ? input.workspaceRoot || null : null,
            pluginId: input.pluginId ?? existing?.pluginId,
            enabled: input.enabled ?? existing?.enabled ?? true,
            blockOnNonZero: input.blockOnNonZero ?? existing?.blockOnNonZero ?? true,
            timeoutMs: input.timeoutMs ?? existing?.timeoutMs ?? 8000,
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
        };
        const next = existing ? current.map((h) => (h.id === rule.id ? rule : h)) : [rule, ...current];
        this.writeFileHooks(fp, next);
        return rule;
    }

    toggleHook(id: string, enabled: boolean, workspaceRoot?: string | null): LifecycleHookRule | null {
        const updateIn = (fp: string | null, scope: 'global' | 'workspace'): LifecycleHookRule | null => {
            if (!fp) return null;
            const list = this.readFileHooks(fp, scope, workspaceRoot);
            const idx = list.findIndex((h) => h.id === id);
            if (idx < 0) return null;
            list[idx] = { ...list[idx], enabled, updatedAt: Date.now() };
            this.writeFileHooks(fp, list);
            return list[idx];
        };
        return updateIn(this.workspaceHookFile(workspaceRoot), 'workspace') || updateIn(this.globalFile, 'global');
    }

    deleteHook(id: string, workspaceRoot?: string | null): boolean {
        const removeIn = (fp: string | null, scope: 'global' | 'workspace'): boolean => {
            if (!fp) return false;
            const list = this.readFileHooks(fp, scope, workspaceRoot);
            const next = list.filter((h) => h.id !== id);
            if (next.length === list.length) return false;
            this.writeFileHooks(fp, next);
            return true;
        };
        return removeIn(this.workspaceHookFile(workspaceRoot), 'workspace') || removeIn(this.globalFile, 'global');
    }

    deleteByPlugin(pluginId: string, workspaceRoot?: string | null): number {
        let removed = 0;
        const cleanFile = (fp: string | null, scope: 'global' | 'workspace') => {
            if (!fp) return;
            const list = this.readFileHooks(fp, scope, workspaceRoot);
            const next = list.filter((h) => h.pluginId !== pluginId);
            removed += list.length - next.length;
            if (next.length !== list.length) this.writeFileHooks(fp, next);
        };
        cleanFile(this.globalFile, 'global');
        cleanFile(this.workspaceHookFile(workspaceRoot), 'workspace');
        return removed;
    }

    exportJson(scope: 'global' | 'workspace', workspaceRoot?: string | null): string {
        const fp = scope === 'workspace' ? this.workspaceHookFile(workspaceRoot) : this.globalFile;
        const hooks = fp ? this.readFileHooks(fp, scope, workspaceRoot) : [];
        return JSON.stringify({ hooks }, null, 2);
    }

    importJson(
        rawJson: string,
        scope: 'global' | 'workspace',
        workspaceRoot?: string | null
    ): LifecycleHookRule[] {
        const parsed = JSON.parse(rawJson || '{}');
        const list = Array.isArray(parsed?.hooks) ? parsed.hooks : Array.isArray(parsed) ? parsed : [];
        const resolvedScope = scope === 'workspace' && workspaceRoot ? 'workspace' : 'global';
        const fp =
            resolvedScope === 'workspace' ? this.workspaceHookFile(workspaceRoot)! : this.globalFile;
        const now = Date.now();
        const normalized: LifecycleHookRule[] = list
            .filter((h: any) => h && typeof h === 'object' && h.event && h.command)
            .map((h: any) => ({
                id: String(h.id || `hook-${crypto.randomUUID().slice(0, 8)}`),
                name: String(h.name || `${h.event} Hook`),
                event: h.event as HookEventName,
                matcher: typeof h.matcher === 'string' ? h.matcher : '*',
                command: String(h.command),
                scope: resolvedScope,
                workspaceRoot: resolvedScope === 'workspace' ? workspaceRoot || null : null,
                pluginId: typeof h.pluginId === 'string' ? h.pluginId : undefined,
                enabled: h.enabled !== false,
                blockOnNonZero: h.blockOnNonZero !== false,
                timeoutMs: typeof h.timeoutMs === 'number' ? h.timeoutMs : 8000,
                createdAt: Number(h.createdAt || now),
                updatedAt: now,
            }));
        this.writeFileHooks(fp, normalized);
        return normalized;
    }

    getExecutionHistory(limit = 60): HookExecutionRecord[] {
        return this.executionHistory.slice(-Math.max(1, limit)).reverse();
    }

    private matchesRule(rule: LifecycleHookRule, payload: HookPayload): boolean {
        if (!rule.enabled || rule.event !== payload.event) return false;
        const matcher = (rule.matcher || '*').trim();
        if (!matcher || matcher === '*') return true;
        const toolName = String(payload.tool || '');
        if (!toolName) return true;
        try {
            const re = new RegExp(matcher, 'i');
            return re.test(toolName);
        } catch {
            return toolName.toLowerCase().includes(matcher.toLowerCase());
        }
    }

    private async execSingleHook(
        rule: LifecycleHookRule,
        payload: HookPayload
    ): Promise<{ record: HookExecutionRecord; updatedArgs?: Record<string, any> }> {
        const startedAt = Date.now();
        const timeoutMs = Math.max(500, Math.min(30_000, rule.timeoutMs || 8000));
        const cwd =
            payload.workspaceRoot && fs.existsSync(payload.workspaceRoot)
                ? payload.workspaceRoot
                : process.cwd();

        return new Promise((resolve) => {
            const child = spawn(rule.command, {
                shell: true,
                cwd,
                windowsHide: true,
                env: {
                    ...process.env,
                    SHILPI_HOOK_EVENT: payload.event,
                    SHILPI_HOOK_TOOL: String(payload.tool || ''),
                    SHILPI_HOOK_SESSION: String(payload.sessionId || ''),
                },
            });

            let stdout = '';
            let stderr = '';
            let finished = false;

            const timer = setTimeout(() => {
                if (finished) return;
                finished = true;
                try {
                    child.kill();
                } catch {}
                const rec: HookExecutionRecord = {
                    id: `hx-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
                    hookId: rule.id,
                    hookName: rule.name,
                    event: payload.event,
                    tool: payload.tool,
                    decision: rule.event === 'PreToolUse' && rule.blockOnNonZero ? 'block' : 'error',
                    reason: `Hook timed out after ${timeoutMs}ms`,
                    stdout: stdout.slice(0, 600),
                    stderr: stderr.slice(0, 600),
                    durationMs: Date.now() - startedAt,
                    timestamp: Date.now(),
                };
                resolve({ record: rec });
            }, timeoutMs);

            child.stdout?.on('data', (chunk) => {
                stdout += chunk.toString('utf-8');
            });
            child.stderr?.on('data', (chunk) => {
                stderr += chunk.toString('utf-8');
            });

            child.on('error', (err) => {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                resolve({
                    record: {
                        id: `hx-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
                        hookId: rule.id,
                        hookName: rule.name,
                        event: payload.event,
                        tool: payload.tool,
                        decision: 'error',
                        reason: err.message,
                        durationMs: Date.now() - startedAt,
                        timestamp: Date.now(),
                    },
                });
            });

            child.on('close', (code) => {
                if (finished) return;
                finished = true;
                clearTimeout(timer);

                let decision: HookExecutionRecord['decision'] = code === 0 ? 'ok' : 'error';
                let reason: string | undefined;
                let updatedArgs: Record<string, any> | undefined;

                const trimmedOut = stdout.trim();
                if (trimmedOut) {
                    const lastLine = trimmedOut.split(/\r?\n/).pop()?.trim() || '';
                    if (lastLine.startsWith('{') && lastLine.endsWith('}')) {
                        try {
                            const parsed = JSON.parse(lastLine);
                            if (parsed.decision === 'block' || parsed.block === true) {
                                decision = 'block';
                                reason = String(parsed.reason || parsed.message || `Blocked by hook "${rule.name}"`);
                            } else if (parsed.updatedArgs && typeof parsed.updatedArgs === 'object') {
                                decision = 'modify';
                                updatedArgs = parsed.updatedArgs;
                                reason = parsed.reason ? String(parsed.reason) : 'Modified tool arguments';
                            } else if (parsed.decision === 'allow') {
                                decision = 'allow';
                            }
                        } catch {
                            // non-JSON stdout allowed cleanly
                        }
                    }
                }

                if (
                    code !== 0 &&
                    decision !== 'block' &&
                    rule.event === 'PreToolUse' &&
                    rule.blockOnNonZero !== false
                ) {
                    decision = 'block';
                    reason = (stderr || trimmedOut || `Hook "${rule.name}" exited with code ${code}`).trim();
                }

                resolve({
                    record: {
                        id: `hx-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
                        hookId: rule.id,
                        hookName: rule.name,
                        event: payload.event,
                        tool: payload.tool,
                        decision,
                        reason,
                        stdout: trimmedOut.slice(0, 600),
                        stderr: stderr.trim().slice(0, 600),
                        durationMs: Math.max(1, Date.now() - startedAt),
                        timestamp: Date.now(),
                    },
                    updatedArgs,
                });
            });

            try {
                child.stdin?.write(JSON.stringify(payload));
                child.stdin?.end();
            } catch {}
        });
    }

    async runPreToolUse(params: {
        tool: string;
        args: Record<string, any>;
        workspaceRoot?: string | null;
        sessionId?: string;
    }): Promise<PreToolEvaluationResult> {
        let currentArgs = { ...(params.args || {}) };
        const rules = this.listHooks(params.workspaceRoot);
        const executions: HookExecutionRecord[] = [];

        for (const rule of rules) {
            const payload: HookPayload = {
                event: 'PreToolUse',
                tool: params.tool,
                args: currentArgs,
                workspaceRoot: params.workspaceRoot,
                sessionId: params.sessionId,
            };
            if (!this.matchesRule(rule, payload)) continue;
            const { record, updatedArgs } = await this.execSingleHook(rule, payload);
            executions.push(record);
            this.executionHistory = [...this.executionHistory.slice(-119), record];
            if (updatedArgs && typeof updatedArgs === 'object') {
                currentArgs = { ...currentArgs, ...updatedArgs };
            }
            if (record.decision === 'block') {
                return {
                    blocked: true,
                    reason: record.reason || `Blocked by PreToolUse hook "${rule.name}"`,
                    args: currentArgs,
                    executions,
                };
            }
        }
        return { blocked: false, args: currentArgs, executions };
    }

    async runEvent(payload: HookPayload): Promise<HookExecutionRecord[]> {
        const rules = this.listHooks(payload.workspaceRoot);
        const executions: HookExecutionRecord[] = [];
        for (const rule of rules) {
            if (!this.matchesRule(rule, payload)) continue;
            const { record } = await this.execSingleHook(rule, payload);
            executions.push(record);
            this.executionHistory = [...this.executionHistory.slice(-119), record];
        }
        return executions;
    }
}
