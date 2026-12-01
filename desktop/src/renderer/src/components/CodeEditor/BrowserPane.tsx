import React, { useEffect, useRef, useState } from 'react';
import {
    ArrowLeft,
    ArrowRight,
    Camera,
    CircleDot,
    Globe,
    Hand,
    Monitor,
    Play,
    RefreshCw,
    ShieldAlert,
    ShieldCheck,
    Square,
    Terminal,
    X,
} from 'lucide-react';
import type { BrowserStateSnapshot } from '../../types/electron';

interface BrowserPaneProps {
    state: BrowserStateSnapshot;
    sessionId: string;
    workspaceRoot?: string | null;
    onClose: () => void;
    onOpenArtifact?: (artifactId: string) => void;
    onOpenSecuritySettings?: () => void;
}

export const BrowserPane: React.FC<BrowserPaneProps> = ({
    state,
    sessionId,
    workspaceRoot,
    onClose,
    onOpenArtifact,
    onOpenSecuritySettings,
}) => {
    const browserApi = (window.electronAPI || window.api)?.browser;
    const webviewRef = useRef<any>(null);
    const [urlInput, setUrlInput] = useState(state.currentUrl || 'about:blank');
    const [showConsole, setShowConsole] = useState(false);
    const [busyShot, setBusyShot] = useState(false);

    useEffect(() => {
        if (state.currentUrl && state.currentUrl !== 'about:blank') {
            setUrlInput(state.currentUrl);
        }
    }, [state.currentUrl]);

    // Register attached Chromium guest webContentsId with main BrowserController
    useEffect(() => {
        const wv = webviewRef.current;
        if (!wv || !browserApi?.registerGuest || state.backendMode !== 'embedded') return;

        let cancelled = false;
        const syncGuestId = () => {
            if (cancelled) return;
            try {
                if (typeof wv.getWebContentsId === 'function') {
                    const id = wv.getWebContentsId();
                    if (typeof id === 'number' && id > 0) {
                        void browserApi.registerGuest(id);
                    }
                }
            } catch {
                // ignore until webview attaches
            }
        };

        wv.addEventListener('dom-ready', syncGuestId);
        wv.addEventListener('did-attach', syncGuestId);
        const timer = setTimeout(syncGuestId, 300);

        return () => {
            cancelled = true;
            clearTimeout(timer);
            wv.removeEventListener('dom-ready', syncGuestId);
            wv.removeEventListener('did-attach', syncGuestId);
        };
    }, [browserApi, state.backendMode]);

    const handleNavigateSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!browserApi || !urlInput.trim()) return;
        await browserApi.navigate(urlInput.trim());
    };

    const handleScreenshot = async () => {
        if (!browserApi || busyShot) return;
        setBusyShot(true);
        try {
            const res = await browserApi.captureScreenshot({
                sessionId,
                workspaceRoot,
            });
            if (res?.artifact?.id && onOpenArtifact) {
                onOpenArtifact(res.artifact.id);
            }
        } finally {
            setBusyShot(false);
        }
    };

    const handleToggleRecording = async () => {
        if (!browserApi) return;
        if (state.recording) {
            const res = await browserApi.recordingStop();
            if (res?.artifact?.id && onOpenArtifact) {
                onOpenArtifact(res.artifact.id);
            }
        } else {
            await browserApi.recordingStart({ sessionId, workspaceRoot });
        }
    };

    const isLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(state.currentUrl || '');

    return (
        <div className="h-full flex flex-col bg-[#f8f9fc] dark:bg-[#141320] border-l border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] min-w-[320px] select-none">
            {/* Top Bar */}
            <div className="h-9 px-2.5 border-b border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] bg-[#f4f5fa] dark:bg-[#161522] flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-1.5 min-w-0">
                    <Globe size={13} className="text-[#5838d6] dark:text-[#a78bfa] shrink-0" />
                    <span className="text-xs font-semibold text-[#16151f] dark:text-[#f3f2f8] truncate">
                        Browser Subagent
                    </span>
                    {state.agentControlling && (
                        <span className="px-1.5 py-0.5 rounded-full bg-[#7c5cff]/18 text-[#5838d6] dark:text-[#a78bfa] text-[9.5px] font-mono flex items-center gap-1 shrink-0">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#7c5cff] animate-ping" />
                            <span>Agent Active</span>
                        </span>
                    )}
                    {state.controlMode === 'manual' && (
                        <span className="px-1.5 py-0.5 rounded-full bg-teal-500/15 text-teal-700 dark:text-teal-300 text-[9.5px] font-mono shrink-0">
                            Manual Takeover
                        </span>
                    )}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                    <div className="flex rounded-lg border border-[rgba(22,21,40,0.1)] dark:border-white/10 p-0.5 bg-white/70 dark:bg-[#1e1d2e] text-[10px]">
                        <button
                            type="button"
                            onClick={() => void browserApi?.setBackendMode('embedded')}
                            className={`px-1.5 py-0.5 rounded-md font-medium ${
                                state.backendMode === 'embedded'
                                    ? 'bg-[#5838d6] text-white'
                                    : 'text-[#6d6b80] hover:text-[#16151f] dark:hover:text-white'
                            }`}
                            title="Use embedded Chromium surface inside Shilpi"
                        >
                            IDE Pane
                        </button>
                        <button
                            type="button"
                            onClick={() => void browserApi?.setBackendMode('cdp')}
                            className={`px-1.5 py-0.5 rounded-md font-medium ${
                                state.backendMode === 'cdp'
                                    ? 'bg-[#5838d6] text-white'
                                    : 'text-[#6d6b80] hover:text-[#16151f] dark:hover:text-white'
                            }`}
                            title={
                                state.cdpAvailable
                                    ? 'Launch external Chrome/Edge CDP window'
                                    : 'External Chrome/Edge executable not detected (falls back if configured)'
                            }
                        >
                            CDP
                        </button>
                    </div>

                    <button
                        type="button"
                        onClick={() => setShowConsole((p) => !p)}
                        title="Toggle Browser Console Logs"
                        className={`p-1 rounded-md text-[11px] ${
                            showConsole
                                ? 'bg-[#7c5cff]/15 text-[#5838d6] dark:text-[#a78bfa]'
                                : 'text-[#6d6b80] hover:text-[#16151f] dark:hover:text-white'
                        }`}
                    >
                        <Terminal size={13} />
                    </button>

                    <button
                        type="button"
                        onClick={onClose}
                        title="Hide Browser Pane"
                        className="p-1 rounded-md text-[#6d6b80] hover:text-[#16151f] dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5"
                    >
                        <X size={13} />
                    </button>
                </div>
            </div>

            {/* Navigation & Capture Bar */}
            <form
                onSubmit={(e) => void handleNavigateSubmit(e)}
                className="px-2 py-1.5 border-b border-[rgba(22,21,40,0.06)] dark:border-white/[0.06] flex items-center gap-1.5 bg-white dark:bg-[#191826] shrink-0"
            >
                <button
                    type="button"
                    disabled={!state.canGoBack}
                    onClick={() => void browserApi?.navControl('back')}
                    className="p-1 rounded-md text-[#6d6b80] hover:text-[#16151f] dark:hover:text-white disabled:opacity-30"
                    title="Back"
                >
                    <ArrowLeft size={13} />
                </button>
                <button
                    type="button"
                    disabled={!state.canGoForward}
                    onClick={() => void browserApi?.navControl('forward')}
                    className="p-1 rounded-md text-[#6d6b80] hover:text-[#16151f] dark:hover:text-white disabled:opacity-30"
                    title="Forward"
                >
                    <ArrowRight size={13} />
                </button>
                <button
                    type="button"
                    onClick={() => void browserApi?.navControl(state.isLoading ? 'stop' : 'reload')}
                    className="p-1 rounded-md text-[#6d6b80] hover:text-[#16151f] dark:hover:text-white"
                    title={state.isLoading ? 'Stop loading' : 'Reload'}
                >
                    {state.isLoading ? <Square size={11} /> : <RefreshCw size={12} />}
                </button>

                <div className="flex-1 flex items-center gap-1.5 px-2 py-1 rounded-lg border border-[rgba(22,21,40,0.1)] dark:border-white/10 bg-[#f6f7fb] dark:bg-[#11101a] focus-within:border-[#7c5cff]">
                    <button
                        type="button"
                        onClick={onOpenSecuritySettings}
                        title={
                            isLocalhost
                                ? 'Localhost · Open Browser Security Allowlist'
                                : 'External origin · Open Browser Security Allowlist'
                        }
                        className="shrink-0"
                    >
                        {isLocalhost || state.currentUrl === 'about:blank' ? (
                            <ShieldCheck size={12} className="text-emerald-600" />
                        ) : (
                            <ShieldAlert size={12} className="text-amber-500" />
                        )}
                    </button>
                    <input
                        type="text"
                        value={urlInput}
                        onChange={(e) => setUrlInput(e.target.value)}
                        placeholder="http://localhost:3000"
                        className="w-full bg-transparent text-[11px] font-mono text-[#16151f] dark:text-[#f3f2f8] focus:outline-none"
                    />
                </div>

                <button
                    type="button"
                    onClick={() => void handleScreenshot()}
                    disabled={busyShot}
                    title="Capture Screenshot Artifact"
                    className="px-2 py-1 rounded-lg border border-[rgba(22,21,40,0.1)] dark:border-white/10 text-[11px] text-[#16151f] dark:text-[#f3f2f8] hover:border-[#7c5cff] flex items-center gap-1 disabled:opacity-40"
                >
                    <Camera size={12} className="text-[#7c5cff]" />
                </button>

                <button
                    type="button"
                    onClick={() => void handleToggleRecording()}
                    title={state.recording ? 'Stop & Save Recording Artifact' : 'Start Browser Recording'}
                    className={`px-2 py-1 rounded-lg border text-[11px] flex items-center gap-1 ${
                        state.recording
                            ? 'border-rose-500/60 bg-rose-500/15 text-rose-600 dark:text-rose-300'
                            : 'border-[rgba(22,21,40,0.1)] dark:border-white/10 text-[#6d6b80] hover:border-[#7c5cff] hover:text-[#16151f] dark:hover:text-white'
                    }`}
                >
                    <CircleDot size={12} />
                    {state.recording && <span className="font-mono text-[10px]">{state.recordingFramesCount}</span>}
                </button>
            </form>

            {/* Visible "Agent is controlling the browser" / Takeover / Stop Bar */}
            {(state.agentControlling || state.controlMode === 'agent') && (
                <div className="px-3 py-2 border-b border-[#7c5cff]/40 bg-[#7c5cff]/12 flex items-center justify-between gap-2 text-xs shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                        <span className="w-2 h-2 rounded-full bg-[#7c5cff] animate-pulse shrink-0" />
                        <div className="min-w-0">
                            <div className="font-semibold text-[#492bb8] dark:text-[#c4b5fd] text-[11px]">
                                Agent is controlling the browser
                            </div>
                            {state.currentAction && (
                                <div className="text-[10px] font-mono text-[#6d6b80] dark:text-slate-300 truncate">
                                    {state.currentAction}
                                </div>
                            )}
                        </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                        <button
                            type="button"
                            onClick={() => void browserApi?.takeover()}
                            className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#191826] border border-[#7c5cff]/40 text-[#5838d6] dark:text-[#c4b5fd] text-[10.5px] font-medium flex items-center gap-1 hover:bg-[#7c5cff]/10"
                        >
                            <Hand size={11} />
                            <span>Take Over</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => void browserApi?.stopAgent()}
                            className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[10.5px] font-medium flex items-center gap-1"
                        >
                            <Square size={10} />
                            <span>Stop</span>
                        </button>
                    </div>
                </div>
            )}

            {state.controlMode === 'manual' && (
                <div className="px-3 py-1.5 border-b border-teal-500/30 bg-teal-500/10 flex items-center justify-between gap-2 text-[11px] shrink-0">
                    <span className="text-teal-800 dark:text-teal-200 font-medium">
                        Manual Takeover active — agent browser actions are paused.
                    </span>
                    <button
                        type="button"
                        onClick={() => void browserApi?.resumeAgent()}
                        className="px-2 py-0.5 rounded-md bg-teal-600 hover:bg-teal-700 text-white font-medium flex items-center gap-1 shrink-0"
                    >
                        <Play size={10} />
                        <span>Hand Back to Agent</span>
                    </button>
                </div>
            )}

            {state.controlMode === 'stopped' && (
                <div className="px-3 py-1.5 border-b border-rose-500/30 bg-rose-500/10 flex items-center justify-between gap-2 text-[11px] shrink-0">
                    <span className="text-rose-700 dark:text-rose-300 font-medium">
                        Agent browser control stopped.
                    </span>
                    <button
                        type="button"
                        onClick={() => void browserApi?.resumeAgent()}
                        className="px-2 py-0.5 rounded-md bg-rose-600 hover:bg-rose-700 text-white font-medium shrink-0"
                    >
                        Allow Agent Again
                    </button>
                </div>
            )}

            {/* Untrusted Domain Allowlist Approval Gate */}
            {state.pendingUrlApproval && (
                <div className="px-3 py-2.5 border-b border-amber-500/40 bg-amber-500/12 space-y-2 text-xs shrink-0">
                    <div className="flex items-start gap-2">
                        <ShieldAlert size={14} className="text-amber-600 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                            <div className="font-semibold text-amber-800 dark:text-amber-200 text-[11px]">
                                Unallowlisted Domain Blocked: {state.pendingUrlApproval.hostname}
                            </div>
                            <div className="text-[10.5px] font-mono text-[#6d6b80] dark:text-slate-300 break-all">
                                {state.pendingUrlApproval.url}
                            </div>
                        </div>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                            type="button"
                            onClick={() =>
                                void browserApi?.resolveUrlApproval({
                                    approvalId: state.pendingUrlApproval!.approvalId,
                                    decision: 'allow_once',
                                })
                            }
                            className="px-2.5 py-1 rounded-lg bg-[#5838d6] text-white text-[10.5px] font-medium"
                        >
                            Allow Host Once
                        </button>
                        <button
                            type="button"
                            onClick={() =>
                                void browserApi?.resolveUrlApproval({
                                    approvalId: state.pendingUrlApproval!.approvalId,
                                    decision: 'allow_host',
                                })
                            }
                            className="px-2.5 py-1 rounded-lg border border-[#7c5cff] text-[#5838d6] dark:text-[#c4b5fd] text-[10.5px] font-medium"
                        >
                            Always Allow {state.pendingUrlApproval.hostname}
                        </button>
                        <button
                            type="button"
                            onClick={() =>
                                void browserApi?.resolveUrlApproval({
                                    approvalId: state.pendingUrlApproval!.approvalId,
                                    decision: 'deny',
                                })
                            }
                            className="px-2.5 py-1 rounded-lg border border-rose-500/40 text-rose-600 dark:text-rose-300 text-[10.5px]"
                        >
                            Deny
                        </button>
                    </div>
                </div>
            )}

            {state.lastError && (
                <div className="px-3 py-1.5 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-[11px] border-b border-rose-500/20 truncate shrink-0">
                    {state.lastError}
                </div>
            )}

            {/* Main Chromium Viewport */}
            <div className="flex-1 min-h-0 relative bg-white dark:bg-[#0e0d16]">
                {state.backendMode === 'embedded' ? (
                    <webview
                        ref={webviewRef}
                        src="about:blank"
                        partition="persist:shilpi-browser"
                        className="w-full h-full"
                    />
                ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center space-y-3 text-xs">
                        <div className="w-12 h-12 rounded-2xl bg-[#7c5cff]/12 flex items-center justify-center text-[#5838d6] dark:text-[#a78bfa]">
                            <Monitor size={24} />
                        </div>
                        <div className="font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                            External Chromium (CDP Mode)
                        </div>
                        <div className="text-[11px] text-[#6d6b80] dark:text-[#9a97b0] max-w-xs">
                            Browser commands drive an external Chrome/Edge window via Chrome DevTools Protocol while enforcing allowlist, prompt-injection fencing, and artifact capture.
                        </div>
                        <div className="text-[11px] font-mono text-[#5838d6] dark:text-[#a78bfa] break-all">
                            {state.currentUrl}
                        </div>
                    </div>
                )}
            </div>

            {/* Collapsible Console Log Strip */}
            {showConsole && (
                <div className="h-36 border-t border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] bg-[#11101a] text-slate-200 font-mono text-[10.5px] overflow-y-auto p-2 space-y-0.5 shrink-0">
                    {state.consoleLogs.length === 0 ? (
                        <div className="text-slate-500 italic">No browser console messages yet.</div>
                    ) : (
                        state.consoleLogs.map((log, i) => (
                            <div
                                key={`${log.timestamp}-${i}`}
                                className={
                                    log.level === 'error'
                                        ? 'text-rose-400'
                                        : log.level === 'warn'
                                        ? 'text-amber-300'
                                        : 'text-slate-300'
                                }
                            >
                                [{log.level}] {log.message}
                            </div>
                        ))
                    )}
                </div>
            )}
        </div>
    );
};
