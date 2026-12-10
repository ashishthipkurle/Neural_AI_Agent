import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, AlertCircle, CheckCircle2, Info, Terminal, AppWindow } from 'lucide-react';
import { api } from '../../lib/api';
import type {
    ExtensionOutputChannel,
    ExtensionToastNotification,
    ExtensionUiPromptRequest,
    ExtensionWebviewPanel,
} from './useExtensionHost';

interface ExtensionHostOverlayProps {
    notifications: ExtensionToastNotification[];
    onDismissNotification: (id: string, action?: string) => void;
    pendingUiPrompt: ExtensionUiPromptRequest | null;
    onResolveUiPrompt: (requestId: string, value: any) => void;
    webviews: ExtensionWebviewPanel[];
    activeWebviewId: string | null;
    onSelectWebview: (panelId: string | null) => void;
    onCloseWebview: (panelId: string) => void;
    outputChannels: ExtensionOutputChannel[];
    activeOutputChannelId: string | null;
    onCloseOutput: () => void;
}

function buildSandboxedWebviewHtml(panelId: string, rawHtml: string): string {
    const bridgeScript = `<script>
window.acquireVsCodeApi = function() {
    return {
        postMessage: function(msg) {
            window.parent.postMessage({ __shilpiExtPanelId: ${JSON.stringify(panelId)}, message: msg }, '*');
        },
        getState: function() { return window.__vscodeState || {}; },
        setState: function(s) { window.__vscodeState = s; return s; }
    };
};
</script>`;
    if (/<head[^>]*>/i.test(rawHtml)) {
        return rawHtml.replace(/<head([^>]*)>/i, `<head$1>${bridgeScript}`);
    }
    return `<!DOCTYPE html><html><head>${bridgeScript}</head><body>${rawHtml}</body></html>`;
}

export const ExtensionHostOverlay: React.FC<ExtensionHostOverlayProps> = ({
    notifications,
    onDismissNotification,
    pendingUiPrompt,
    onResolveUiPrompt,
    webviews,
    activeWebviewId,
    onSelectWebview,
    onCloseWebview,
    outputChannels,
    activeOutputChannelId,
    onCloseOutput,
}) => {
    const [inputVal, setInputVal] = useState('');
    const iframeRef = useRef<HTMLIFrameElement>(null);

    useEffect(() => {
        if (pendingUiPrompt?.kind === 'inputBox') {
            setInputVal(String(pendingUiPrompt.options?.value || ''));
        }
    }, [pendingUiPrompt]);

    // Forward messages posted from sandboxed extension iframe -> Extension Host worker
    useEffect(() => {
        const onWindowMsg = (ev: MessageEvent) => {
            const data = ev.data;
            if (data && typeof data.__shilpiExtPanelId === 'string') {
                void api?.extensions?.webviewMessage?.({
                    panelId: data.__shilpiExtPanelId,
                    message: data.message,
                });
            }
        };
        const onHostToWebview = (ev: Event) => {
            const detail = (ev as CustomEvent).detail;
            if (detail?.panelId === activeWebviewId && iframeRef.current?.contentWindow) {
                iframeRef.current.contentWindow.postMessage(detail.message, '*');
            }
        };
        window.addEventListener('message', onWindowMsg);
        window.addEventListener('shilpi:ext-webview-msg', onHostToWebview);
        return () => {
            window.removeEventListener('message', onWindowMsg);
            window.removeEventListener('shilpi:ext-webview-msg', onHostToWebview);
        };
    }, [activeWebviewId]);

    const activeWebview = useMemo(
        () => webviews.find((w) => w.panelId === activeWebviewId) || null,
        [webviews, activeWebviewId]
    );

    const activeOutput = useMemo(
        () => outputChannels.find((c) => c.channelId === activeOutputChannelId) || null,
        [outputChannels, activeOutputChannelId]
    );

    return (
        <>
            {/* Extension Host Toast Notifications (bottom-left to keep composer Send & header clear) */}
            {notifications.length > 0 && (
                <div className="fixed bottom-10 left-16 z-[9500] flex flex-col gap-2 max-w-sm">
                    {notifications.map((n) => (
                        <div
                            key={n.id}
                            className="rounded-xl border border-black/10 dark:border-white/10 bg-white/95 dark:bg-[#181726]/95 backdrop-blur-md shadow-xl p-3 text-xs text-[#16151f] dark:text-[#f3f2f8] flex flex-col gap-2"
                        >
                            <div className="flex items-start gap-2">
                                {n.level === 'error' ? (
                                    <AlertCircle size={14} className="text-rose-500 shrink-0 mt-0.5" />
                                ) : n.level === 'warn' ? (
                                    <AlertCircle size={14} className="text-amber-500 shrink-0 mt-0.5" />
                                ) : (
                                    <Info size={14} className="text-[#5838d6] dark:text-[#a78bfa] shrink-0 mt-0.5" />
                                )}
                                <div className="flex-1 break-words">{n.message}</div>
                                <button
                                    type="button"
                                    onClick={() => onDismissNotification(n.id)}
                                    className="text-[#6d6b80] hover:text-[#16151f] dark:hover:text-white"
                                >
                                    <X size={13} />
                                </button>
                            </div>
                            {n.actions.length > 0 && (
                                <div className="flex items-center justify-end gap-1.5">
                                    {n.actions.map((act) => (
                                        <button
                                            key={act}
                                            type="button"
                                            onClick={() => onDismissNotification(n.id, act)}
                                            className="px-2.5 py-1 rounded-lg bg-[#5838d6] text-white text-[11px] font-medium hover:bg-[#492bb8]"
                                        >
                                            {act}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    ))}
                </div>
            )}

            {/* InputBox / QuickPick Modal */}
            {pendingUiPrompt && (
                <div className="fixed inset-0 z-[9600] bg-black/40 backdrop-blur-[2px] flex items-start justify-center pt-20 p-4">
                    <div className="w-full max-w-md rounded-2xl border border-black/12 dark:border-white/12 bg-white dark:bg-[#151422] shadow-2xl p-4 space-y-3 text-xs">
                        <div className="flex items-center justify-between">
                            <span className="font-semibold text-[#16151f] dark:text-[#f3f2f8]">
                                {pendingUiPrompt.options?.prompt ||
                                    pendingUiPrompt.options?.placeHolder ||
                                    (pendingUiPrompt.kind === 'quickPick' ? 'Select Option' : 'Extension Input')}
                            </span>
                            <button
                                type="button"
                                onClick={() => onResolveUiPrompt(pendingUiPrompt.requestId, undefined)}
                                className="text-[#6d6b80] hover:text-[#16151f] dark:hover:text-white"
                            >
                                <X size={14} />
                            </button>
                        </div>

                        {pendingUiPrompt.kind === 'inputBox' ? (
                            <form
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    onResolveUiPrompt(pendingUiPrompt.requestId, inputVal);
                                }}
                                className="space-y-2.5"
                            >
                                <input
                                    autoFocus
                                    type={pendingUiPrompt.options?.password ? 'password' : 'text'}
                                    value={inputVal}
                                    onChange={(e) => setInputVal(e.target.value)}
                                    placeholder={pendingUiPrompt.options?.placeHolder || ''}
                                    className="w-full px-3 py-2 rounded-lg border border-black/15 dark:border-white/15 bg-transparent font-mono text-xs text-[#16151f] dark:text-white focus:outline-none focus:border-[#7c5cff]"
                                />
                                <div className="flex justify-end gap-2">
                                    <button
                                        type="button"
                                        onClick={() => onResolveUiPrompt(pendingUiPrompt.requestId, undefined)}
                                        className="px-3 py-1 rounded-lg border border-black/10 dark:border-white/10"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="submit"
                                        className="px-3 py-1 rounded-lg bg-[#5838d6] text-white font-medium flex items-center gap-1"
                                    >
                                        <CheckCircle2 size={12} />
                                        <span>Confirm</span>
                                    </button>
                                </div>
                            </form>
                        ) : (
                            <div className="max-h-60 overflow-y-auto divide-y divide-black/[0.06] dark:divide-white/[0.06]">
                                {(pendingUiPrompt.items || []).map((item, idx) => {
                                    const label = typeof item === 'string' ? item : String(item?.label || '');
                                    const detail = typeof item === 'string' ? '' : String(item?.description || item?.detail || '');
                                    return (
                                        <button
                                            key={`${label}-${idx}`}
                                            type="button"
                                            onClick={() => onResolveUiPrompt(pendingUiPrompt.requestId, item)}
                                            className="w-full text-left px-3 py-2 hover:bg-[#7c5cff]/12 flex flex-col gap-0.5 rounded-lg"
                                        >
                                            <span className="font-medium text-[#16151f] dark:text-white">{label}</span>
                                            {detail && <span className="text-[10.5px] text-[#6d6b80]">{detail}</span>}
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* Sandboxed Extension Webview Panel Modal */}
            {activeWebview && (
                <div className="fixed inset-6 z-[9550] rounded-2xl border border-black/12 dark:border-white/12 bg-white dark:bg-[#13121e] shadow-2xl flex flex-col overflow-hidden">
                    <div className="h-9 px-3 border-b border-black/10 dark:border-white/10 flex items-center justify-between text-xs bg-black/[0.02] dark:bg-white/[0.03]">
                        <div className="flex items-center gap-2 overflow-x-auto">
                            <AppWindow size={13} className="text-[#5838d6] shrink-0" />
                            {webviews.map((wv) => (
                                <button
                                    key={wv.panelId}
                                    type="button"
                                    onClick={() => onSelectWebview(wv.panelId)}
                                    className={`px-2 py-0.5 rounded-md text-[11px] font-medium whitespace-nowrap ${
                                        wv.panelId === activeWebview.panelId
                                            ? 'bg-[#7c5cff]/15 text-[#5838d6] dark:text-[#a78bfa]'
                                            : 'text-[#6d6b80]'
                                    }`}
                                >
                                    {wv.title}
                                </button>
                            ))}
                        </div>
                        <button
                            type="button"
                            onClick={() => onCloseWebview(activeWebview.panelId)}
                            className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 text-[#6d6b80]"
                            title="Close Webview Panel"
                        >
                            <X size={14} />
                        </button>
                    </div>
                    <iframe
                        ref={iframeRef}
                        title={activeWebview.title}
                        sandbox="allow-scripts allow-forms"
                        srcDoc={buildSandboxedWebviewHtml(activeWebview.panelId, activeWebview.html)}
                        className="flex-1 w-full bg-white"
                    />
                </div>
            )}

            {/* Extension Output Channel Drawer */}
            {activeOutput && (
                <div className="fixed bottom-8 left-14 right-96 z-[9450] h-48 rounded-xl border border-black/12 dark:border-white/12 bg-white/95 dark:bg-[#13121e]/95 backdrop-blur-md shadow-xl flex flex-col overflow-hidden">
                    <div className="h-7 px-3 border-b border-black/10 dark:border-white/10 flex items-center justify-between text-[11px]">
                        <div className="flex items-center gap-1.5 font-medium text-[#16151f] dark:text-[#f3f2f8]">
                            <Terminal size={12} className="text-[#5838d6]" />
                            <span>Output: {activeOutput.name}</span>
                        </div>
                        <button
                            type="button"
                            onClick={onCloseOutput}
                            className="p-0.5 text-[#6d6b80] hover:text-[#16151f] dark:hover:text-white"
                        >
                            <X size={12} />
                        </button>
                    </div>
                    <pre className="flex-1 p-2.5 overflow-auto font-mono text-[11px] text-[#16151f] dark:text-slate-200 whitespace-pre-wrap">
                        {activeOutput.text || '(No output yet)'}
                    </pre>
                </div>
            )}
        </>
    );
};
