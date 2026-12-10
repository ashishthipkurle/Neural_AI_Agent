import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, Copy, Check, Activity, Shield, Terminal, GitBranch, Folder, AlertTriangle } from 'lucide-react';
import type { WorkspaceDiagnosticState } from '../../types/electron';
import { api } from '../../lib/api';
import { safeCopyToClipboard } from '../../lib/clipboard';

interface WorkspaceDiagnosticsModalProps {
    open: boolean;
    onClose: () => void;
    currentRoot: string | null;
}

export function WorkspaceDiagnosticsModal({ open, onClose, currentRoot }: WorkspaceDiagnosticsModalProps) {
    const [diag, setDiag] = useState<WorkspaceDiagnosticState | null>(null);
    const [copied, setCopied] = useState(false);

    useEffect(() => {
        if (!open) return;
        const fetchDiagnostics = async () => {
            try {
                if (api?.workspace?.getDiagnostics) {
                    const data = await api.workspace.getDiagnostics();
                    setDiag(data);
                    console.log('=== WORKSPACE DIAGNOSTIC STATE ===', data);
                }
            } catch (err) {
                console.error('Failed to fetch workspace diagnostics:', err);
            }
        };
        fetchDiagnostics();
    }, [open, currentRoot]);

    if (!open) return null;

    const handleCopy = () => {
        if (!diag) return;
        void safeCopyToClipboard(JSON.stringify(diag, null, 2));
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    };

    const modal = (
        <div className="fixed inset-0 z-[99999] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200">
            <div className="w-full max-w-2xl max-h-[85vh] rounded-2xl bg-white/95 dark:bg-[#161524]/95 backdrop-blur-2xl border border-[rgba(22,21,40,0.12)] shadow-2xl flex flex-col overflow-hidden text-[#16151f] dark:text-[#f3f2f8]">
                {/* Header */}
                <div className="px-5 py-3.5 border-b border-[rgba(22,21,40,0.08)] flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        <Activity className="w-4 h-4 text-[#7c5cff]" />
                        <h3 className="text-sm font-semibold">Workspace Diagnostic State</h3>
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[#7c5cff]/10 text-[#5838d6] font-medium">
                            Step 0 Diagnostics
                        </span>
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            onClick={handleCopy}
                            className="px-2.5 py-1 text-xs rounded-lg border border-[rgba(22,21,40,0.1)] hover:bg-black/[0.04] transition-colors flex items-center gap-1.5 font-medium"
                        >
                            {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5 text-[#6d6b80]" />}
                            {copied ? 'Copied' : 'Copy JSON'}
                        </button>
                        <button
                            onClick={onClose}
                            className="p-1 rounded-lg hover:bg-black/[0.05] text-[#6d6b80] transition-colors"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    </div>
                </div>

                {/* Body Content */}
                <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs font-mono">
                    {/* Active Root & ID */}
                    <div className="p-3.5 rounded-xl bg-black/[0.02] dark:bg-white/[0.02] border border-[rgba(22,21,40,0.06)] space-y-1.5">
                        <div className="flex items-center gap-2 text-xs font-sans font-semibold text-[#5838d6]">
                            <Folder className="w-3.5 h-3.5" />
                            <span>Workspace Root & Identity</span>
                        </div>
                        <div className="grid grid-cols-3 gap-2 pt-1 text-[11px]">
                            <span className="text-[#8a879c] font-sans">Active Root:</span>
                            <span className="col-span-2 select-all font-semibold">{diag?.activeRoot || currentRoot || '(None)'}</span>
                            <span className="text-[#8a879c] font-sans">Workspace ID:</span>
                            <span className="col-span-2 select-all text-[#7c5cff] font-semibold">{diag?.workspaceId || '(None)'}</span>
                            <span className="text-[#8a879c] font-sans">Git Root:</span>
                            <span className="col-span-2 select-all">{diag?.gitRoot || '(No git repository found)'}</span>
                        </div>
                    </div>

                    {/* Services Status Grid */}
                    <div className="grid grid-cols-2 gap-3">
                        <div className="p-3.5 rounded-xl bg-black/[0.02] dark:bg-white/[0.02] border border-[rgba(22,21,40,0.06)] space-y-1">
                            <div className="flex items-center gap-1.5 font-sans font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                                <Shield className="w-3.5 h-3.5 text-emerald-600" />
                                <span>Security & Sandbox</span>
                            </div>
                            <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0] pt-1">
                                <div>Sandbox Roots: {diag?.sandboxRoots.length ? diag.sandboxRoots.join(', ') : 'Unbounded (stale)'}</div>
                                <div>Agent Bound: {diag?.agentBoundRoot || 'Not bound to workspace'}</div>
                            </div>
                        </div>

                        <div className="p-3.5 rounded-xl bg-black/[0.02] dark:bg-white/[0.02] border border-[rgba(22,21,40,0.06)] space-y-1">
                            <div className="flex items-center gap-1.5 font-sans font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                                <Terminal className="w-3.5 h-3.5 text-[#5838d6]" />
                                <span>Terminal & Watcher</span>
                            </div>
                            <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0] pt-1">
                                <div>Watcher Active: {diag?.watcherStatus.active ? 'Yes' : 'No (Missing)'}</div>
                                <div>Terminal CWDs: {diag?.terminalCwds.length ? diag.terminalCwds.join(', ') : 'Default cwd'}</div>
                            </div>
                        </div>
                    </div>

                    {/* IPC Errors Log (Ring Buffer) */}
                    <div className="p-3.5 rounded-xl bg-black/[0.02] dark:bg-white/[0.02] border border-[rgba(22,21,40,0.06)] space-y-2">
                        <div className="flex items-center justify-between font-sans font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                            <div className="flex items-center gap-1.5">
                                <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                                <span>Last 20 IPC Errors</span>
                            </div>
                            <span className="text-[10px] text-[#8a879c] font-mono">
                                {diag?.lastIpcErrors?.length || 0} recorded
                            </span>
                        </div>
                        <div className="max-h-36 overflow-y-auto space-y-1 text-[11px]">
                            {diag?.lastIpcErrors?.length ? (
                                diag.lastIpcErrors.map((err, i) => (
                                    <div key={i} className="p-1.5 rounded bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-300 border border-rose-200/50 flex flex-col gap-0.5">
                                        <div className="flex justify-between text-[10px] opacity-75">
                                            <span>[{err.channel}]</span>
                                            <span>{new Date(err.timestamp).toLocaleTimeString()}</span>
                                        </div>
                                        <div>{err.error}</div>
                                    </div>
                                ))
                            ) : (
                                <div className="text-[#8a879c] italic py-2 text-center font-sans">
                                    No IPC errors recorded.
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {/* Footer */}
                <div className="px-5 py-3 border-t border-[rgba(22,21,40,0.08)] bg-black/[0.01] flex justify-end">
                    <button
                        onClick={onClose}
                        className="px-4 py-1.5 text-xs font-semibold rounded-xl bg-[#5838d6] hover:bg-[#7c5cff] text-white shadow-sm transition-all"
                    >
                        Close
                    </button>
                </div>
            </div>
        </div>
    );

    if (typeof document === 'undefined') return modal;
    return createPortal(modal, document.body);
}
