import React, { useCallback, useEffect, useState } from 'react';
import {
    AlertCircle,
    Bell,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Clock,
    Play,
    Plus,
    RefreshCw,
    Terminal,
    Sparkles,
    Trash2,
} from 'lucide-react';
import type { ScheduledTaskConfig } from '../../types/electron';

interface AutomationTabProps {
    workspaceRoot?: string | null;
    inputCls: string;
}

const ToggleSwitch: React.FC<{ checked: boolean; onClick: () => void }> = ({ checked, onClick }) => (
    <button
        type="button"
        onClick={onClick}
        className={`w-9 h-5 rounded-full transition-colors relative shrink-0 ${
            checked ? 'bg-[#7c5cff]' : 'bg-[rgba(22,21,40,0.2)] dark:bg-[rgba(255,255,255,0.2)]'
        }`}
    >
        <div
            className={`w-3.5 h-3.5 rounded-full bg-white transition-transform absolute top-[3px] ${
                checked ? 'left-5' : 'left-1'
            }`}
        />
    </button>
);

const CRON_PRESETS = [
    { label: 'Every 15 mins', cron: '*/15 * * * *' },
    { label: 'Hourly', cron: '0 * * * *' },
    { label: 'Daily 9:00 AM', cron: '0 9 * * *' },
    { label: 'Weekdays 9:00 AM', cron: '0 9 * * 1-5' },
];

export const AutomationTab: React.FC<AutomationTabProps> = ({ workspaceRoot, inputCls }) => {
    const [tasks, setTasks] = useState<ScheduledTaskConfig[]>([]);
    const [loading, setLoading] = useState(false);
    const [runningId, setRunningId] = useState<string | null>(null);
    const [expandedHistory, setExpandedHistory] = useState<Record<string, boolean>>({});
    const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);

    const [showForm, setShowForm] = useState(false);
    const [name, setName] = useState('');
    const [scheduleKind, setScheduleKind] = useState<'cron' | 'interval'>('cron');
    const [cronExpr, setCronExpr] = useState('0 9 * * *');
    const [intervalMinutes, setIntervalMinutes] = useState(60);
    const [target, setTarget] = useState<'terminal' | 'agent'>('terminal');
    const [command, setCommand] = useState('npm run typecheck');
    const [prompt, setPrompt] = useState('');
    const [saveArtifact, setSaveArtifact] = useState(true);
    const [notifyFailure, setNotifyFailure] = useState(true);

    const refresh = useCallback(async () => {
        const api = window.electronAPI?.scheduler;
        if (!api) return;
        setLoading(true);
        try {
            const list = await api.list();
            setTasks(list || []);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void refresh();
        const api = window.electronAPI?.scheduler;
        if (!api?.onEvent) return;
        return api.onEvent(() => {
            void refresh();
        });
    }, [refresh]);

    const flash = (ok: boolean, text: string) => {
        setStatusMsg({ ok, text });
        setTimeout(() => setStatusMsg(null), 3500);
    };

    const handleCreate = async () => {
        const api = window.electronAPI?.scheduler;
        if (!api) return;
        if (!name.trim()) {
            flash(false, 'Task name is required.');
            return;
        }
        if (target === 'terminal' && !command.trim()) {
            flash(false, 'Shell command is required for terminal scheduled tasks.');
            return;
        }
        if (target === 'agent' && !prompt.trim()) {
            flash(false, 'Prompt is required for scheduled agent runs.');
            return;
        }
        await api.save({
            name: name.trim(),
            enabled: true,
            scheduleKind,
            cronExpr: cronExpr.trim() || '0 9 * * *',
            intervalMinutes: Math.max(1, Number(intervalMinutes || 60)),
            target,
            command: target === 'terminal' ? command.trim() : undefined,
            prompt: target === 'agent' ? prompt.trim() : undefined,
            workspaceRoot,
            saveResultAsArtifact: saveArtifact,
            notifyOnFailure: notifyFailure,
        });
        setShowForm(false);
        setName('');
        flash(true, 'Scheduled task created.');
        await refresh();
    };

    const handleRunNow = async (t: ScheduledTaskConfig) => {
        const api = window.electronAPI?.scheduler;
        if (!api || runningId) return;
        setRunningId(t.id);
        try {
            const rec = await api.runNow(t.id);
            flash(rec.status === 'success', `${t.name}: ${rec.status} (${rec.durationMs}ms)`);
            await refresh();
        } catch (err: any) {
            flash(false, err?.message || 'Run failed');
        } finally {
            setRunningId(null);
        }
    };

    return (
        <div className="space-y-4 text-xs">
            {statusMsg && (
                <div
                    className={`px-3 py-2 rounded-xl flex items-center gap-1.5 ${
                        statusMsg.ok
                            ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                            : 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                    }`}
                >
                    {statusMsg.ok ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />}
                    <span>{statusMsg.text}</span>
                </div>
            )}

            <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                    <h3 className="font-semibold text-[#16151f] dark:text-[#f3f2f8] flex items-center gap-1.5">
                        <Clock size={14} className="text-[#7c5cff]" />
                        <span>Recurring Background Tasks &amp; Cron Schedules</span>
                    </h3>
                    <p className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0]">
                        Schedule recurring shell checks or agent prompts with persistent run history, Artifact reports, and failure alerts.
                    </p>
                </div>

                <div className="flex items-center gap-1.5">
                    <button
                        type="button"
                        onClick={() => void refresh()}
                        className="p-1.5 rounded-lg border border-[rgba(22,21,40,0.1)] dark:border-white/10 text-[#6d6b80]"
                        title="Refresh schedules"
                    >
                        <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
                    </button>
                    <button
                        type="button"
                        onClick={() => setShowForm((v) => !v)}
                        className="px-3 py-1.5 rounded-xl bg-[#5838d6] hover:bg-[#492bb8] text-white font-medium flex items-center gap-1"
                    >
                        <Plus size={12} />
                        <span>New Schedule</span>
                    </button>
                </div>
            </div>

            {showForm && (
                <div className="rounded-2xl border border-[#7c5cff]/35 bg-[#7c5cff]/[0.04] p-4 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <label className="block">
                            <span className="text-[11px] font-semibold block mb-1">Task Name</span>
                            <input
                                type="text"
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                placeholder="Nightly Typecheck & Audit"
                                className={inputCls}
                            />
                        </label>
                        <label className="block">
                            <span className="text-[11px] font-semibold block mb-1">Execution Target</span>
                            <select
                                value={target}
                                onChange={(e) => setTarget(e.target.value as any)}
                                className={inputCls}
                            >
                                <option value="terminal">Workspace Shell Command (Sandbox-guarded)</option>
                                <option value="agent">Autonomous Agent Prompt</option>
                            </select>
                        </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <label className="block">
                            <span className="text-[11px] font-semibold block mb-1">Schedule Type</span>
                            <select
                                value={scheduleKind}
                                onChange={(e) => setScheduleKind(e.target.value as any)}
                                className={inputCls}
                            >
                                <option value="cron">Cron Expression (5-field)</option>
                                <option value="interval">Fixed Interval (minutes)</option>
                            </select>
                        </label>
                        {scheduleKind === 'cron' ? (
                            <label className="block">
                                <span className="text-[11px] font-semibold block mb-1">Cron Expression</span>
                                <input
                                    type="text"
                                    value={cronExpr}
                                    onChange={(e) => setCronExpr(e.target.value)}
                                    placeholder="*/15 * * * *"
                                    className={inputCls}
                                />
                            </label>
                        ) : (
                            <label className="block">
                                <span className="text-[11px] font-semibold block mb-1">Interval (minutes)</span>
                                <input
                                    type="number"
                                    min={1}
                                    value={intervalMinutes}
                                    onChange={(e) => setIntervalMinutes(Math.max(1, Number(e.target.value)))}
                                    className={inputCls}
                                />
                            </label>
                        )}
                    </div>

                    {scheduleKind === 'cron' && (
                        <div className="flex items-center gap-1.5 flex-wrap">
                            {CRON_PRESETS.map((p) => (
                                <button
                                    key={p.cron}
                                    type="button"
                                    onClick={() => setCronExpr(p.cron)}
                                    className="px-2 py-0.5 rounded-md bg-black/[0.04] dark:bg-white/[0.06] hover:bg-[#7c5cff]/15 font-mono text-[10.5px]"
                                >
                                    {p.label} ({p.cron})
                                </button>
                            ))}
                        </div>
                    )}

                    {target === 'terminal' ? (
                        <label className="block">
                            <span className="text-[11px] font-semibold block mb-1">Command</span>
                            <input
                                type="text"
                                value={command}
                                onChange={(e) => setCommand(e.target.value)}
                                placeholder="npm run typecheck"
                                className={inputCls}
                            />
                        </label>
                    ) : (
                        <label className="block">
                            <span className="text-[11px] font-semibold block mb-1">Agent Instruction</span>
                            <textarea
                                rows={3}
                                value={prompt}
                                onChange={(e) => setPrompt(e.target.value)}
                                placeholder="Review recent commits and summarize any security regressions..."
                                className={inputCls}
                            />
                        </label>
                    )}

                    <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                        <div className="flex items-center gap-4 text-[11px] text-[#6d6b80]">
                            <label className="flex items-center gap-1.5">
                                <input
                                    type="checkbox"
                                    checked={saveArtifact}
                                    onChange={(e) => setSaveArtifact(e.target.checked)}
                                />
                                <span>Save run report to Artifacts</span>
                            </label>
                            <label className="flex items-center gap-1.5">
                                <input
                                    type="checkbox"
                                    checked={notifyFailure}
                                    onChange={(e) => setNotifyFailure(e.target.checked)}
                                />
                                <span>Failure alert banner</span>
                            </label>
                        </div>
                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={() => setShowForm(false)}
                                className="px-3 py-1 rounded-lg border border-[rgba(22,21,40,0.12)] dark:border-white/10"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={() => void handleCreate()}
                                className="px-3.5 py-1 rounded-lg bg-[#5838d6] text-white font-medium"
                            >
                                Create Schedule
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <div className="space-y-2.5">
                {tasks.map((task) => {
                    const isExpanded = Boolean(expandedHistory[task.id]);
                    const isRunning = runningId === task.id || task.lastStatus === 'running';
                    return (
                        <div
                            key={task.id}
                            className="rounded-2xl border border-[rgba(22,21,40,0.09)] dark:border-white/[0.08] bg-white dark:bg-[#191826] p-3.5 space-y-2"
                        >
                            <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0 space-y-1">
                                    <div className="flex items-center gap-2 flex-wrap">
                                        {task.target === 'agent' ? (
                                            <Sparkles size={13} className="text-[#7c5cff]" />
                                        ) : (
                                            <Terminal size={13} className="text-[#7c5cff]" />
                                        )}
                                        <span className="font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                                            {task.name}
                                        </span>
                                        <span className="px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.07] font-mono text-[10px]">
                                            {task.scheduleKind === 'cron'
                                                ? task.cronExpr
                                                : `every ${task.intervalMinutes}m`}
                                        </span>
                                        {task.notifyOnFailure && (
                                            <Bell size={11} className="text-[#6d6b80]" aria-label="Failure alerts enabled" />
                                        )}
                                        {task.lastStatus && task.lastStatus !== 'idle' && (
                                            <span
                                                className={`px-1.5 py-0.5 rounded font-mono text-[10px] ${
                                                    task.lastStatus === 'success'
                                                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                                        : task.lastStatus === 'failed'
                                                        ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                                        : 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                                                }`}
                                            >
                                                {task.lastStatus}
                                            </span>
                                        )}
                                    </div>
                                    <div className="font-mono text-[10.5px] text-[#6d6b80] truncate">
                                        {task.target === 'terminal' ? task.command : task.prompt}
                                    </div>
                                    {task.nextRunAt && task.enabled && (
                                        <div className="text-[10px] text-[#6d6b80]">
                                            Next run: {new Date(task.nextRunAt).toLocaleString()}
                                        </div>
                                    )}
                                </div>

                                <div className="flex items-center gap-2 shrink-0">
                                    <button
                                        type="button"
                                        disabled={isRunning}
                                        onClick={() => void handleRunNow(task)}
                                        className="px-2.5 py-1 rounded-lg border border-[#7c5cff]/40 text-[#5838d6] dark:text-[#a78bfa] text-[11px] font-medium flex items-center gap-1 hover:bg-[#7c5cff]/10 disabled:opacity-40"
                                    >
                                        <Play size={11} />
                                        <span>{isRunning ? 'Running...' : 'Run Now'}</span>
                                    </button>
                                    <ToggleSwitch
                                        checked={task.enabled}
                                        onClick={async () => {
                                            await window.electronAPI?.scheduler?.toggle({
                                                id: task.id,
                                                enabled: !task.enabled,
                                            });
                                            await refresh();
                                        }}
                                    />
                                    <button
                                        type="button"
                                        onClick={async () => {
                                            await window.electronAPI?.scheduler?.delete(task.id);
                                            await refresh();
                                        }}
                                        className="p-1 text-[#6d6b80] hover:text-rose-600"
                                    >
                                        <Trash2 size={13} />
                                    </button>
                                </div>
                            </div>

                            {task.history.length > 0 && (
                                <div className="pt-1 border-t border-[rgba(22,21,40,0.06)] dark:border-white/[0.06]">
                                    <button
                                        type="button"
                                        onClick={() =>
                                            setExpandedHistory((prev) => ({ ...prev, [task.id]: !isExpanded }))
                                        }
                                        className="text-[10.5px] font-medium text-[#6d6b80] hover:text-[#16151f] dark:hover:text-white flex items-center gap-1"
                                    >
                                        {isExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                                        <span>Run History ({task.history.length})</span>
                                    </button>
                                    {isExpanded && (
                                        <div className="mt-1.5 space-y-1 max-h-36 overflow-y-auto font-mono text-[10.5px]">
                                            {task.history.map((h) => (
                                                <div
                                                    key={h.id}
                                                    className="px-2 py-1 rounded-lg bg-black/[0.03] dark:bg-white/[0.03] flex items-center justify-between gap-2"
                                                >
                                                    <span className="truncate">
                                                        <b
                                                            className={
                                                                h.status === 'success'
                                                                    ? 'text-emerald-600'
                                                                    : 'text-rose-500'
                                                            }
                                                        >
                                                            [{h.status}]
                                                        </b>{' '}
                                                        {new Date(h.startedAt).toLocaleTimeString()} —{' '}
                                                        {h.error || h.summary}
                                                    </span>
                                                    <span className="shrink-0 text-[#6d6b80]">{h.durationMs}ms</span>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    );
                })}
                {tasks.length === 0 && (
                    <div className="rounded-2xl border border-dashed border-[rgba(22,21,40,0.14)] dark:border-white/10 p-5 text-center text-[#6d6b80]">
                        No recurring schedules configured yet. Click <b>New Schedule</b> to automate background checks or prompts.
                    </div>
                )}
            </div>
        </div>
    );
};
