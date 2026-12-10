import React, { useRef, useState } from 'react';
import Editor from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import { Columns, Rows, ExternalLink, X } from 'lucide-react';
import type { OpenFile } from './sessionPersistence';
import type { EditorGroupNode, SplitDirection } from './tabManager';
import { collectGridGroups, normalizeGroupSizes } from './tabManager';
import { getLanguageForFile } from '../../lib/languageMap';
import { registerMonacoThemes } from '../../theme/monacoThemes';
import { ensureMonacoConfigured } from '../../lib/monacoSetup';

ensureMonacoConfigured();

function ensureMonacoThemeReady(
    monacoInstance: typeof monaco,
    customMonacoThemeId: string | null | undefined,
    themeMode: 'light' | 'dark'
): string {
    registerMonacoThemes(monacoInstance);
    if (customMonacoThemeId) {
        try {
            const rawPayload = localStorage.getItem('neural_custom_monaco_theme_payload');
            if (rawPayload) {
                const parsed = JSON.parse(rawPayload);
                if (parsed?.id === customMonacoThemeId && parsed?.theme) {
                    monacoInstance.editor.defineTheme(customMonacoThemeId, parsed.theme);
                    monacoInstance.editor.setTheme(customMonacoThemeId);
                    return customMonacoThemeId;
                }
            }
        } catch {
            // Fall back safely to built-in Neural theme below
        }
    }
    const fallback = themeMode === 'dark' ? 'neural-dark' : 'neural-light';
    monacoInstance.editor.setTheme(fallback);
    return fallback;
}

export interface SplitEditorGridProps {
    node: EditorGroupNode;
    rootGrid: EditorGroupNode;
    focusedGroupId: string;
    primaryGroupId?: string;
    openFiles: OpenFile[];
    editorTheme: string;
    customMonacoThemeId?: string | null;
    themeMode: 'light' | 'dark';
    fontSize: number;
    tabSize: number;
    wordWrap: 'off' | 'on';
    minimap: boolean;
    onFocusGroup: (groupId: string) => void;
    onSelectGroupFile: (groupId: string, filePath: string) => void;
    onSplitGroup: (groupId: string, direction: SplitDirection) => void;
    onCloseGroup: (groupId: string) => void;
    onCloseGroupTab?: (groupId: string, filePath: string) => void;
    onResizeSplit?: (splitId: string, sizes: number[]) => void;
    onMoveTabToGroup?: (sourceGroupId: string, targetGroupId: string, filePath: string) => void;
    onNavigateLargeFileChunk?: (filePath: string, nextOffsetBytes: number) => void;
    onPopOutFile?: (filePath: string) => void;
    onEditorChange: (value: string, filePath: string) => void;
    onPrimaryMount: (editor: monaco.editor.IStandaloneCodeEditor, monacoInstance?: typeof monaco) => void;
    onSecondaryMount?: (groupId: string, editor: monaco.editor.IStandaloneCodeEditor) => void;
    onValidatePrimary: () => void;
    primaryOverlay?: React.ReactNode;
}

export const SplitEditorGrid: React.FC<SplitEditorGridProps> = (props) => {
    const {
        node,
        rootGrid,
        focusedGroupId,
        primaryGroupId = 'group-primary',
        openFiles,
        editorTheme,
        customMonacoThemeId,
        themeMode,
        fontSize,
        tabSize,
        wordWrap,
        minimap,
        onFocusGroup,
        onSelectGroupFile,
        onSplitGroup,
        onCloseGroup,
        onCloseGroupTab,
        onResizeSplit,
        onMoveTabToGroup,
        onNavigateLargeFileChunk,
        onPopOutFile,
        onEditorChange,
        onPrimaryMount,
        onSecondaryMount,
        onValidatePrimary,
        primaryOverlay,
    } = props;

    const editableFiles = openFiles.filter((f) => !f.isDiff && !f.isBinary);
    const totalGroups = collectGridGroups(rootGrid).length;
    const splitContainerRef = useRef<HTMLDivElement>(null);
    const [dragOverGroup, setDragOverGroup] = useState(false);

    if (node.kind === 'split') {
        const isHorizontal = node.direction === 'horizontal';
        const childSizes = normalizeGroupSizes(node.children.length, node.sizes);

        const startSashDrag = (sashIdx: number, e: React.MouseEvent<HTMLDivElement>) => {
            e.preventDefault();
            e.stopPropagation();
            const container = splitContainerRef.current;
            if (!container) return;
            const rect = container.getBoundingClientRect();
            const totalPx = isHorizontal ? rect.width : rect.height;
            if (totalPx <= 40) return;

            const startPos = isHorizontal ? e.clientX : e.clientY;
            const baseSizes = [...childSizes];
            const pairTotal = baseSizes[sashIdx] + baseSizes[sashIdx + 1];

            const onMove = (ev: MouseEvent) => {
                const curPos = isHorizontal ? ev.clientX : ev.clientY;
                const deltaPct = ((curPos - startPos) / totalPx) * 100;
                const minPct = 15;
                const nextFirst = Math.max(minPct, Math.min(pairTotal - minPct, baseSizes[sashIdx] + deltaPct));
                const nextSecond = Math.max(minPct, pairTotal - nextFirst);
                const updated = [...baseSizes];
                updated[sashIdx] = Number(nextFirst.toFixed(2));
                updated[sashIdx + 1] = Number(nextSecond.toFixed(2));
                onResizeSplit?.(node.id, updated);
            };

            const onUp = () => {
                window.removeEventListener('mousemove', onMove);
                window.removeEventListener('mouseup', onUp);
            };

            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', onUp);
        };

        return (
            <div
                ref={splitContainerRef}
                data-split-direction={node.direction}
                data-split-id={node.id}
                className={`flex-1 min-w-0 min-h-0 w-full h-full flex ${isHorizontal ? 'flex-row' : 'flex-col'}`}
            >
                {node.children.map((child, idx) => (
                    <React.Fragment key={child.id}>
                        {idx > 0 && (
                            <div
                                role="separator"
                                aria-orientation={isHorizontal ? 'vertical' : 'horizontal'}
                                data-split-sash={node.id}
                                onMouseDown={(e) => startSashDrag(idx - 1, e)}
                                className={`shrink-0 transition-colors ${
                                    isHorizontal
                                        ? 'w-[4px] cursor-col-resize border-l border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] hover:bg-[var(--brand)]/40'
                                        : 'h-[4px] cursor-row-resize border-t border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] hover:bg-[var(--brand)]/40'
                                }`}
                                title={isHorizontal ? 'Drag to resize split panes' : 'Drag to resize split rows'}
                            />
                        )}
                        <div
                            style={{ flex: `0 0 ${childSizes[idx]}%` }}
                            className="min-w-0 min-h-0 flex flex-col"
                        >
                            <SplitEditorGrid {...props} node={child} />
                        </div>
                    </React.Fragment>
                ))}
            </div>
        );
    }

    const isPrimary = node.id === primaryGroupId;
    const isFocused = focusedGroupId === node.id;
    const activeObj =
        (node.activeTab ? editableFiles.find((f) => f.path === node.activeTab) : null) ||
        editableFiles[0] ||
        null;

    // Resolve group tab strip entries (preserve group tabs + always include active file)
    const leafTabPaths = (() => {
        const raw = Array.isArray(node.tabs) && node.tabs.length > 0 ? node.tabs : [];
        const merged = [...raw];
        if (activeObj?.path && !merged.includes(activeObj.path)) {
            merged.push(activeObj.path);
        }
        const openSet = new Set(editableFiles.map((f) => f.path));
        const valid = merged.filter((p) => openSet.has(p));
        return valid.length > 0 ? valid : (activeObj ? [activeObj.path] : []);
    })();
    const groupTabs = leafTabPaths
        .map((fp) => editableFiles.find((f) => f.path === fp))
        .filter((f): f is OpenFile => Boolean(f));

    return (
        <div
            data-editor-group={node.id}
            onMouseDown={() => onFocusGroup(node.id)}
            onDragOver={(e) => {
                if (e.dataTransfer.types.includes('application/x-shilpi-group-tab')) {
                    e.preventDefault();
                    setDragOverGroup(true);
                }
            }}
            onDragLeave={() => setDragOverGroup(false)}
            onDrop={(e) => {
                setDragOverGroup(false);
                const raw = e.dataTransfer.getData('application/x-shilpi-group-tab');
                if (!raw) return;
                try {
                    const parsed = JSON.parse(raw) as { groupId?: string; filePath?: string };
                    if (parsed?.groupId && parsed?.filePath && parsed.groupId !== node.id) {
                        onMoveTabToGroup?.(parsed.groupId, node.id, parsed.filePath);
                        onFocusGroup(node.id);
                    }
                } catch {}
            }}
            className={`flex-1 min-w-0 min-h-0 w-full h-full flex flex-col relative bg-white dark:bg-[#11101a] ${
                totalGroups > 1 && isFocused ? 'ring-1 ring-inset ring-[var(--brand)]/40' : ''
            } ${dragOverGroup ? 'ring-2 ring-inset ring-[var(--brand)]/70' : ''}`}
        >
            {totalGroups > 1 && (
                <div className="h-8 px-1.5 flex items-center justify-between gap-1.5 bg-[#f4f5fa] dark:bg-[#161522] border-b border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] text-[11px] font-mono shrink-0">
                    {/* Per-group clickable + draggable tab strip */}
                    <div className="flex items-center gap-1 min-w-0 flex-1 overflow-x-auto no-scrollbar">
                        {groupTabs.map((tabFile) => {
                            const isTabActive = activeObj?.path === tabFile.path;
                            return (
                                <div
                                    key={tabFile.path}
                                    data-group-tab={tabFile.path}
                                    draggable
                                    onDragStart={(e) => {
                                        e.dataTransfer.setData(
                                            'application/x-shilpi-group-tab',
                                            JSON.stringify({ groupId: node.id, filePath: tabFile.path })
                                        );
                                    }}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        onSelectGroupFile(node.id, tabFile.path);
                                        onFocusGroup(node.id);
                                    }}
                                    className={`group inline-flex items-center gap-1 px-2 py-0.5 rounded-md cursor-pointer shrink-0 border transition-colors ${
                                        isTabActive
                                            ? 'bg-white dark:bg-[#11101a] text-[var(--ink)] dark:text-white border-[rgba(22,21,40,0.10)] dark:border-white/[0.10] font-semibold shadow-2xs'
                                            : 'text-[var(--ink-3)] border-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                                    }`}
                                    title={tabFile.path}
                                >
                                    <span className="truncate max-w-[120px]">{tabFile.name}</span>
                                    {tabFile.modified && <span className="text-[var(--warn)] text-[9px]">●</span>}
                                    {onCloseGroupTab && (
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                onCloseGroupTab(node.id, tabFile.path);
                                            }}
                                            title={`Close ${tabFile.name} in pane`}
                                            className="p-0.5 rounded hover:bg-black/[0.08] dark:hover:bg-white/[0.10] text-[var(--ink-3)] opacity-70 hover:opacity-100"
                                        >
                                            <X size={10} />
                                        </button>
                                    )}
                                </div>
                            );
                        })}

                        {/* Quick-open any workspace tab into this group */}
                        <select
                            aria-label={isPrimary ? 'Primary pane file' : 'Split pane file'}
                            value={activeObj?.path || ''}
                            onChange={(e) => {
                                onSelectGroupFile(node.id, e.target.value);
                                onFocusGroup(node.id);
                            }}
                            title="Switch or open tab in this pane"
                            className="bg-transparent text-[var(--ink-3)] hover:text-[var(--ink)] dark:hover:text-white text-[10px] outline-none max-w-[90px] truncate cursor-pointer px-1"
                        >
                            {editableFiles.map((f) => (
                                <option
                                    key={f.path}
                                    value={f.path}
                                    className="bg-white dark:bg-[#191826] text-[#16151f] dark:text-[#f3f2f8]"
                                >
                                    {f.name}{f.modified ? ' ●' : ''}
                                </option>
                            ))}
                        </select>
                        {activeObj?.isLargeReadOnly && (
                            <span className="px-1 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400 text-[9px] shrink-0">
                                read-only preview
                            </span>
                        )}
                    </div>

                    <div className="flex items-center gap-0.5 shrink-0">
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                onSplitGroup(node.id, 'horizontal');
                            }}
                            title="Split Pane Right"
                            className="p-0.5 rounded hover:bg-black/[0.07] dark:hover:bg-white/[0.08] text-[var(--ink-3)] hover:text-[var(--ink)] dark:hover:text-white"
                        >
                            <Columns size={11} />
                        </button>
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                onSplitGroup(node.id, 'vertical');
                            }}
                            title="Split Pane Down"
                            className="p-0.5 rounded hover:bg-black/[0.07] dark:hover:bg-white/[0.08] text-[var(--ink-3)] hover:text-[var(--ink)] dark:hover:text-white"
                        >
                            <Rows size={11} />
                        </button>
                        {onPopOutFile && activeObj && (
                            <button
                                type="button"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    onPopOutFile(activeObj.path);
                                }}
                                title="Pop Out into New OS Window"
                                className="p-0.5 rounded hover:bg-black/[0.07] dark:hover:bg-white/[0.08] text-[var(--ink-3)] hover:text-[var(--ink)] dark:hover:text-white"
                            >
                                <ExternalLink size={11} />
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                onCloseGroup(node.id);
                            }}
                            title="Close Split Pane"
                            className="p-0.5 rounded hover:bg-black/[0.07] dark:hover:bg-white/[0.08] text-[var(--ink-3)] hover:text-[var(--ink)] dark:hover:text-white"
                        >
                            <X size={12} />
                        </button>
                    </div>
                </div>
            )}

            <div className="flex-1 min-h-0 w-full flex flex-col relative">
                {activeObj && activeObj.isLargeReadOnly && (
                    <div className="w-full px-3 py-1 bg-amber-500/12 border-b border-amber-500/25 text-amber-800 dark:text-amber-300 text-[11px] font-mono flex items-center justify-between gap-2 shrink-0">
                        <span className="truncate">
                            Large file paged preview ({((activeObj.fileSizeBytes || 0) / (1024 * 1024)).toFixed(1)} MB) — bytes{' '}
                            {(((activeObj.chunkOffsetBytes || 0)) / 1024).toFixed(0)} KB–
                            {Math.min(
                                Math.ceil((activeObj.fileSizeBytes || 0) / 1024),
                                Math.round(((activeObj.chunkOffsetBytes || 0) + 512 * 1024) / 1024)
                            )}{' '}
                            KB
                        </span>
                        {onNavigateLargeFileChunk && (
                            <div className="flex items-center gap-1 shrink-0">
                                <button
                                    type="button"
                                    disabled={(activeObj.chunkOffsetBytes || 0) <= 0}
                                    onClick={() =>
                                        onNavigateLargeFileChunk(
                                            activeObj.path,
                                            Math.max(0, (activeObj.chunkOffsetBytes || 0) - 512 * 1024)
                                        )
                                    }
                                    className="px-1.5 py-0.5 rounded border border-amber-500/35 hover:bg-amber-500/15 disabled:opacity-40"
                                >
                                    Prev 512 KB
                                </button>
                                <button
                                    type="button"
                                    disabled={(activeObj.chunkOffsetBytes || 0) + 512 * 1024 >= (activeObj.fileSizeBytes || 0)}
                                    onClick={() =>
                                        onNavigateLargeFileChunk(
                                            activeObj.path,
                                            (activeObj.chunkOffsetBytes || 0) + 512 * 1024
                                        )
                                    }
                                    className="px-1.5 py-0.5 rounded border border-amber-500/35 hover:bg-amber-500/15 disabled:opacity-40"
                                >
                                    Next 512 KB
                                </button>
                            </div>
                        )}
                    </div>
                )}

                <div className="flex-1 min-h-0 w-full relative">
                    {activeObj && (
                        <Editor
                            height="100%"
                            path={isPrimary ? activeObj.path : `${node.id}::${activeObj.path}`}
                            defaultLanguage={getLanguageForFile(activeObj.path)}
                            defaultValue={activeObj.content || ''}
                            value={activeObj.content || ''}
                            theme={editorTheme}
                            beforeMount={(monacoInstance) => {
                                ensureMonacoThemeReady(monacoInstance, customMonacoThemeId, themeMode);
                            }}
                            onMount={(ed, monacoInstance) => {
                                if (monacoInstance) {
                                    ensureMonacoThemeReady(monacoInstance, customMonacoThemeId, themeMode);
                                }
                                if (isPrimary) {
                                    onPrimaryMount(ed, monacoInstance);
                                } else {
                                    onSecondaryMount?.(node.id, ed);
                                }
                                window.requestAnimationFrame(() => ed.layout());
                            }}
                            onValidate={isPrimary ? onValidatePrimary : undefined}
                            onChange={(value) => {
                                if (value !== undefined && !activeObj.isLargeReadOnly) {
                                    onEditorChange(value, activeObj.path);
                                }
                            }}
                            options={{
                                readOnly: Boolean(activeObj.isLargeReadOnly),
                                glyphMargin: true,
                                minimap: {
                                    enabled: isPrimary ? minimap : false,
                                    side: 'right',
                                    size: 'proportional',
                                    renderCharacters: true,
                                    scale: 1,
                                    maxColumn: 120,
                                    showSlider: 'always',
                                    autohide: 'none',
                                },
                                fontSize,
                                tabSize,
                                wordWrap,
                                fontFamily: "'Geist Mono', monospace",
                                lineHeight: 24,
                                padding: { top: 14 },
                                scrollBeyondLastLine: false,
                                smoothScrolling: true,
                                cursorBlinking: 'smooth',
                                cursorSmoothCaretAnimation: 'on',
                                renderLineHighlight: 'all',
                                bracketPairColorization: { enabled: true },
                                guides: {
                                    indentation: true,
                                    bracketPairs: true,
                                },
                                automaticLayout: true,
                                suggestOnTriggerCharacters: true,
                                quickSuggestions: { other: true, comments: false, strings: true },
                                wordBasedSuggestions: 'allDocuments',
                                suggest: {
                                    showKeywords: true,
                                    showSnippets: true,
                                    showWords: true,
                                    showFunctions: true,
                                    showClasses: true,
                                    preview: true,
                                    insertMode: 'insert',
                                },
                                acceptSuggestionOnEnter: 'smart',
                                tabCompletion: 'on',
                            }}
                        />
                    )}
                </div>

                {isPrimary && primaryOverlay}
            </div>
        </div>
    );
};
