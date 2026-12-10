import React, { useEffect, useState, useRef } from 'react';
import Editor from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import { ensureMonacoConfigured } from '../../lib/monacoSetup';
import { Save, Wand2, FileText, X, Minus, Square, Columns } from 'lucide-react';
import { registerMonacoThemes } from '../../theme/monacoThemes';
import { getLanguageForFile } from '../../lib/languageMap';
import { formatTextDeterministic } from './tabManager';
import type { ThemeMode } from '../../theme/tokens';

ensureMonacoConfigured();

interface DetachedTabItem {
    filePath: string;
    title: string;
    content: string;
    language: string;
    savedContent: string;
    isReadOnly?: boolean;
}

interface DetachedPayload {
    windowId: string;
    filePath: string;
    title: string;
    content: string;
    language: string;
    themeMode: ThemeMode;
    isReadOnly?: boolean;
    rootPath?: string | null;
    tabs?: Array<{
        filePath: string;
        title?: string;
        content?: string;
        language?: string;
        isReadOnly?: boolean;
    }>;
}

export const DetachedEditorWindow: React.FC<{ windowId: string }> = ({ windowId }) => {
    const [payload, setPayload] = useState<DetachedPayload | null>(null);
    const [tabs, setTabs] = useState<DetachedTabItem[]>([]);
    const [activeFilePath, setActiveFilePath] = useState<string>('');
    const [splitFilePath, setSplitFilePath] = useState<string | null>(null);
    const [statusMsg, setStatusMsg] = useState<string>('');
    const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);

    useEffect(() => {
        let cancelled = false;
        const winApi = (window.electronAPI as any)?.window || (window.api as any)?.win;
        const load = async () => {
            if (winApi?.getDetachedPayload) {
                const res: DetachedPayload | null = await winApi.getDetachedPayload(windowId);
                if (!cancelled && res) {
                    setPayload(res);
                    const initialTabs: DetachedTabItem[] =
                        Array.isArray(res.tabs) && res.tabs.length > 0
                            ? res.tabs.map((t) => ({
                                filePath: t.filePath,
                                title: t.title || t.filePath.split(/[\\/]/).pop() || 'Editor',
                                content: typeof t.content === 'string' ? t.content : '',
                                savedContent: typeof t.content === 'string' ? t.content : '',
                                language: t.language || getLanguageForFile(t.filePath),
                                isReadOnly: Boolean(t.isReadOnly),
                            }))
                            : [
                                {
                                    filePath: res.filePath,
                                    title: res.title || res.filePath.split(/[\\/]/).pop() || 'Editor',
                                    content: res.content || '',
                                    savedContent: res.content || '',
                                    language: res.language || getLanguageForFile(res.filePath),
                                    isReadOnly: Boolean(res.isReadOnly),
                                },
                            ];
                    setTabs(initialTabs);
                    setActiveFilePath(res.filePath || initialTabs[0]?.filePath || '');
                    if (res.themeMode === 'dark') {
                        document.documentElement.classList.add('dark');
                    } else {
                        document.documentElement.classList.remove('dark');
                    }
                }
            }
        };
        void load();
        return () => {
            cancelled = true;
        };
    }, [windowId]);

    const activeTab = tabs.find((t) => t.filePath === activeFilePath) || tabs[0] || null;
    const splitTab = splitFilePath ? tabs.find((t) => t.filePath === splitFilePath) || null : null;
    const isDirty = Boolean(activeTab && activeTab.content !== activeTab.savedContent);

    const updateTabContent = (filePath: string, nextContent: string) => {
        setTabs((prev) => prev.map((t) => (t.filePath === filePath ? { ...t, content: nextContent } : t)));
    };

    const handleSaveTab = async (tabToSave: DetachedTabItem | null = activeTab) => {
        if (!tabToSave?.filePath || tabToSave.isReadOnly) return;
        try {
            await window.electronAPI.fs.writeFile(tabToSave.filePath, tabToSave.content);
            setTabs((prev) =>
                prev.map((t) => (t.filePath === tabToSave.filePath ? { ...t, savedContent: tabToSave.content } : t))
            );
            const winApi = (window.electronAPI as any)?.window;
            await winApi?.notifyDetachedSaved?.(tabToSave.filePath, tabToSave.content);
            setStatusMsg('Saved');
            window.setTimeout(() => setStatusMsg(''), 1800);
        } catch (err: any) {
            setStatusMsg(err?.message || 'Save failed');
        }
    };

    const handleFormat = () => {
        if (!activeTab || activeTab.isReadOnly) return;
        const next = formatTextDeterministic(
            activeTab.content,
            activeTab.language || getLanguageForFile(activeTab.filePath),
            2
        );
        updateTabContent(activeTab.filePath, next);
        editorRef.current?.getModel()?.setValue(next);
    };

    const handleCloseDetachedTab = (fp: string) => {
        setTabs((prev) => {
            if (prev.length <= 1) return prev;
            const remaining = prev.filter((t) => t.filePath !== fp);
            if (activeFilePath === fp && remaining[0]) {
                setActiveFilePath(remaining[0].filePath);
            }
            if (splitFilePath === fp) {
                setSplitFilePath(null);
            }
            return remaining;
        });
    };

    if (!payload || !activeTab) {
        return (
            <div className="h-screen w-screen flex items-center justify-center bg-[#fafbfe] dark:bg-[#11101a] text-xs font-mono text-[var(--ink-3)]">
                Loading editor window...
            </div>
        );
    }

    const themeName = payload.themeMode === 'dark' ? 'neural-dark' : 'neural-light';

    return (
        <div className="h-screen w-screen flex flex-col bg-white dark:bg-[#11101a] text-[var(--ink)] dark:text-slate-100 select-none overflow-hidden">
            {/* Title bar */}
            <div
                className="h-10 px-3 flex items-center justify-between border-b border-black/[0.08] dark:border-white/[0.08] bg-[#f4f5fa] dark:bg-[#161522] shrink-0"
                style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
            >
                <div className="flex items-center gap-2 min-w-0">
                    <FileText size={13} className="text-[var(--brand)] shrink-0" />
                    <span className="text-xs font-mono font-semibold truncate">{activeTab.title || activeTab.filePath}</span>
                    {isDirty && <span className="text-[var(--warn)] text-[10px]">●</span>}
                    {statusMsg && (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                            {statusMsg}
                        </span>
                    )}
                </div>

                <div
                    className="flex items-center gap-1 shrink-0"
                    style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
                >
                    {tabs.length > 1 && (
                        <button
                            type="button"
                            onClick={() => {
                                if (splitFilePath) {
                                    setSplitFilePath(null);
                                } else {
                                    const alt = tabs.find((t) => t.filePath !== activeTab.filePath) || activeTab;
                                    setSplitFilePath(alt.filePath);
                                }
                            }}
                            className={`px-2 py-1 rounded text-[11px] font-medium flex items-center gap-1 ${
                                splitFilePath
                                    ? 'bg-[var(--brand)]/15 text-[var(--brand)]'
                                    : 'hover:bg-black/[0.06] dark:hover:bg-white/[0.08]'
                            }`}
                            title="Toggle Side-by-Side Split"
                        >
                            <Columns size={12} />
                            <span>Split</span>
                        </button>
                    )}
                    {!activeTab.isReadOnly && (
                        <>
                            <button
                                type="button"
                                onClick={handleFormat}
                                className="px-2 py-1 rounded text-[11px] font-medium hover:bg-black/[0.06] dark:hover:bg-white/[0.08] flex items-center gap-1"
                                title="Format Document"
                            >
                                <Wand2 size={12} />
                                <span>Format</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => void handleSaveTab(activeTab)}
                                className="px-2 py-1 rounded bg-[var(--brand)] text-white text-[11px] font-medium hover:brightness-110 flex items-center gap-1"
                                title="Save (Ctrl+S)"
                            >
                                <Save size={12} />
                                <span>Save</span>
                            </button>
                        </>
                    )}
                    <button
                        type="button"
                        onClick={() => void (window.electronAPI as any)?.window?.minimize?.()}
                        className="p-1.5 rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
                        title="Minimize"
                    >
                        <Minus size={12} />
                    </button>
                    <button
                        type="button"
                        onClick={() => void (window.electronAPI as any)?.window?.maximize?.()}
                        className="p-1.5 rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
                        title="Maximize"
                    >
                        <Square size={11} />
                    </button>
                    <button
                        type="button"
                        onClick={() => void (window.electronAPI as any)?.window?.close?.()}
                        className="p-1.5 rounded hover:bg-rose-500/15 hover:text-rose-500"
                        title="Close Window"
                    >
                        <X size={13} />
                    </button>
                </div>
            </div>

            {/* Multi-tab bar when secondary OS window holds multiple tabs */}
            {tabs.length > 1 && (
                <div className="h-8 px-2 flex items-center gap-1 bg-[#f8f9fc] dark:bg-[#191827] border-b border-black/[0.06] dark:border-white/[0.06] overflow-x-auto no-scrollbar shrink-0">
                    {tabs.map((tab) => {
                        const active = tab.filePath === activeTab.filePath;
                        const tabDirty = tab.content !== tab.savedContent;
                        return (
                            <div
                                key={tab.filePath}
                                onClick={() => setActiveFilePath(tab.filePath)}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-mono cursor-pointer shrink-0 border ${
                                    active
                                        ? 'bg-white dark:bg-[#11101a] text-[var(--ink)] dark:text-white border-black/[0.08] dark:border-white/[0.10] font-semibold'
                                        : 'text-[var(--ink-3)] border-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                                }`}
                            >
                                <span className="truncate max-w-[140px]">{tab.title}</span>
                                {tabDirty && <span className="text-[var(--warn)] text-[9px]">●</span>}
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        handleCloseDetachedTab(tab.filePath);
                                    }}
                                    className="p-0.5 rounded hover:bg-black/[0.08] dark:hover:bg-white/[0.1]"
                                    title="Close tab"
                                >
                                    <X size={10} />
                                </button>
                            </div>
                        );
                    })}
                </div>
            )}

            <div className="h-6 px-3 flex items-center text-[10.5px] font-mono text-[var(--ink-3)] border-b border-black/[0.06] dark:border-white/[0.06] truncate shrink-0">
                {activeTab.filePath}
            </div>

            <div
                className="flex-1 min-h-0 flex flex-row relative"
                onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                        e.preventDefault();
                        void handleSaveTab(activeTab);
                    }
                }}
            >
                <div className="flex-1 min-w-0 h-full relative">
                    <Editor
                        height="100%"
                        path={activeTab.filePath}
                        defaultLanguage={activeTab.language || getLanguageForFile(activeTab.filePath)}
                        value={activeTab.content}
                        theme={themeName}
                        beforeMount={(monacoInstance) => {
                            registerMonacoThemes(monacoInstance);
                            monacoInstance.editor.setTheme(themeName);
                        }}
                        onMount={(ed) => {
                            editorRef.current = ed;
                            window.requestAnimationFrame(() => ed.layout());
                        }}
                        onChange={(v) => {
                            if (typeof v === 'string' && !activeTab.isReadOnly) {
                                updateTabContent(activeTab.filePath, v);
                            }
                        }}
                        options={{
                            readOnly: Boolean(activeTab.isReadOnly),
                            fontSize: 13,
                            fontFamily: "'Geist Mono', monospace",
                            minimap: { enabled: true },
                            automaticLayout: true,
                            scrollBeyondLastLine: false,
                        }}
                    />
                </div>

                {splitTab && (
                    <div className="flex-1 min-w-0 h-full relative border-l border-black/[0.08] dark:border-white/[0.08] flex flex-col">
                        <div className="h-6 px-2.5 flex items-center justify-between text-[10.5px] font-mono bg-[#f8f9fc] dark:bg-[#161522] border-b border-black/[0.06] dark:border-white/[0.06] shrink-0">
                            <span className="truncate">{splitTab.title}</span>
                            <button
                                type="button"
                                onClick={() => setSplitFilePath(null)}
                                className="p-0.5 rounded hover:bg-black/[0.08] dark:hover:bg-white/[0.08]"
                                title="Close Split"
                            >
                                <X size={11} />
                            </button>
                        </div>
                        <div className="flex-1 min-h-0 w-full relative">
                            <Editor
                                height="100%"
                                path={`split::${splitTab.filePath}`}
                                defaultLanguage={splitTab.language || getLanguageForFile(splitTab.filePath)}
                                value={splitTab.content}
                                theme={themeName}
                                beforeMount={(monacoInstance) => {
                                    registerMonacoThemes(monacoInstance);
                                    monacoInstance.editor.setTheme(themeName);
                                }}
                                onChange={(v) => {
                                    if (typeof v === 'string' && !splitTab.isReadOnly) {
                                        updateTabContent(splitTab.filePath, v);
                                    }
                                }}
                                options={{
                                    readOnly: Boolean(splitTab.isReadOnly),
                                    fontSize: 13,
                                    fontFamily: "'Geist Mono', monospace",
                                    minimap: { enabled: false },
                                    automaticLayout: true,
                                    scrollBeyondLastLine: false,
                                }}
                            />
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};

export default DetachedEditorWindow;
