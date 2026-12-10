import React, { Suspense } from 'react';
import {
    X,
    Check,
    FolderOpen,
    Code2,
    Wand2,
    Plus,
    GitBranch,
    Play,
    Square,
    Pause,
    ArrowDown,
    ArrowUp,
    CornerDownRight,
    RotateCcw,
    Eye,
    EyeOff,
    Columns,
} from 'lucide-react';
import { DiffEditor } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import { SplitEditorGrid } from './SplitEditorGrid';
import { InlineEditWidget, type InlineEditStatus, type InlineEditWidgetProps } from './InlineEditWidget';
import { EditorBottomPanel } from './EditorBottomPanel';
import { registerMonacoThemes } from '../../theme/monacoThemes';
import { setActiveHtml5DragItem } from './workspaceDrag';
import { getLanguageForFile } from '../../lib/languageMap';
import type { ThemeMode } from '../../theme/tokens';
import type { EditorStage, ImplementationPlan, PatchEntry } from './editor-core/types';
import type { DiffHunk } from './editor-core/hunkDiff';
import type { MergeConflictBlock, MergeConflictResolution } from './editor-core/mergeConflict';
import type { EditorGroupNode, SplitDirection } from './tabManager';
import type { OpenFile } from './sessionPersistence';
import type { CodeProjectPage } from './ProjectPagesTabBar';
import type { TimelineEntry } from './codeAgentTypes';
import type { ProblemItem, OutputLogItem, DebugConsoleEntry } from './TerminalPanel';
import type { DebugSidebarProps } from './DebugSidebar';
import type { BrowserStateSnapshot } from '../../types/electron';
import type { InlineEditDataState } from './useInlineEditController';
import type { SidebarTabId } from './EditorSidebarPane';

const GitGraphTab = React.lazy(() => import('./GitGraphTab').then((m) => ({ default: m.GitGraphTab })));
const BrowserPane = React.lazy(() => import('./BrowserPane').then((m) => ({ default: m.BrowserPane })));
const NotebookEditor = React.lazy(() => import('./NotebookEditor').then((m) => ({ default: m.NotebookEditor })));
const PlanPanel = React.lazy(() => import('./PlanPanel').then((m) => ({ default: m.PlanPanel })));

export interface EditorCenterColumnProps {
    rootPath: string | null;
    openFiles: OpenFile[];
    projectOpenFiles: OpenFile[];
    activeFile: string | null;
    effectiveActiveFile: string | null;
    setActiveFile: React.Dispatch<React.SetStateAction<string | null>>;
    showGitGraph: boolean;
    setShowGitGraph: React.Dispatch<React.SetStateAction<boolean>>;
    setActiveSidebarTab: React.Dispatch<React.SetStateAction<SidebarTabId>>;
    handleReorderTabs: (fromIdx: number, toIdx: number) => void;
    handleRequestCloseTab: (filePath: string) => void;
    setTabContextMenu: React.Dispatch<React.SetStateAction<{ x: number; y: number; tabPath: string } | null>>;
    formatActiveDocument: () => unknown;
    splitEditorFile: string | null;
    handleSplitEditorRight: () => void;
    minimap: boolean;
    setMinimap: React.Dispatch<React.SetStateAction<boolean>>;
    showPlanModal: boolean;
    setShowPlanModal: React.Dispatch<React.SetStateAction<boolean>>;
    pendingPlan: ImplementationPlan | null;
    handleApprovePlan: () => void;
    handleRejectPlan: () => void;
    handleExecuteAgentPrompt: (promptText: string, options?: any) => Promise<void>;
    editorStage: EditorStage;
    stageMessage: string;
    handleOpenSearchMatch: (filePath: string, line: number, column?: number) => Promise<void>;
    customMonacoThemeId: string | null;
    themeMode: ThemeMode;
    fontSize: number;
    tabSize: number;
    wordWrap: 'on' | 'off';
    debugStatus: DebugSidebarProps['debugStatus'];
    handleContinueDebug: () => Promise<void>;
    handlePauseDebug: () => Promise<void>;
    handleStepOver: () => Promise<void>;
    handleStepInto: () => Promise<void>;
    handleStepOut: () => Promise<void>;
    handleRestartDebug: () => Promise<void>;
    handleStopDebug: () => Promise<void>;
    editorGrid: EditorGroupNode;
    focusedGroupId: string;
    setFocusedGroupId: React.Dispatch<React.SetStateAction<string>>;
    setFocusedEditorPane: React.Dispatch<React.SetStateAction<'primary' | 'split'>>;
    handleSelectGroupFile: (groupId: string, filePath: string) => void;
    handleSplitGroup: (groupId: string, dir: SplitDirection) => void;
    handleCloseGroup: (groupId: string) => void;
    handleCloseGroupTab: (groupId: string, filePath: string) => void;
    handleResizeSplit: (splitId: string, sizes: number[]) => void;
    handleMoveTabToGroup: (sourceGroupId: string, targetGroupId: string, filePath: string) => void;
    handleNavigateLargeFileChunk: (filePath: string, nextOffset: number) => Promise<void>;
    handlePopOutTab: (filePath: string) => void;
    handleEditorChange: (value: string, targetPathOverride?: string) => void;
    handleEditorDidMount: (editor: monaco.editor.IStandaloneCodeEditor, monacoInstance?: typeof monaco) => void;
    splitEditorRef: React.MutableRefObject<monaco.editor.IStandaloneCodeEditor | null>;
    monacoApiRef: React.MutableRefObject<typeof monaco>;
    syncMonacoMarkers: (monacoApi?: typeof monaco) => void;
    notebookRawModeFiles: Record<string, boolean>;
    setNotebookRawModeFiles: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
    activeMergeConflicts: MergeConflictBlock[];
    conflictWidgetPositions: Array<{ block: MergeConflictBlock; top: number; left: number; editorHeight: number }>;
    activeConflictIndex: number;
    handleResolveConflict: (filePath: string, blockId: string, choice: MergeConflictResolution) => void;
    handleResolveAllConflicts: (filePath: string, choice: 'current' | 'incoming' | 'both') => void;
    handleJumpConflict: (index: number) => void;
    handleOpenDiff: (filePath: string, staged: boolean, repoRoot?: string) => Promise<void>;
    activePendingPatch: PatchEntry | undefined;
    hunkWidgetPositions: Array<{ hunk: DiffHunk; top: number; left: number; editorHeight: number }>;
    activeHunks: DiffHunk[];
    handleAcceptHunk: (filePath: string, hunk: DiffHunk) => Promise<void> | void;
    handleRejectHunk: (filePath: string, hunk: DiffHunk) => Promise<void> | void;
    inlineEditVisible: boolean;
    inlineEditStatus: InlineEditStatus;
    inlineEditData: InlineEditDataState | null;
    handleInlineEditSubmit: InlineEditWidgetProps['onSubmit'];
    handleInlineEditAccept: InlineEditWidgetProps['onAccept'];
    handleInlineEditReject: InlineEditWidgetProps['onReject'];
    detectedProject: any;
    handleOpenNewFileDialog: (dirPath: string | null) => void;
    handleSelectFolder: () => void;
    terminalOpen: boolean;
    setTerminalOpen: React.Dispatch<React.SetStateAction<boolean>>;
    terminalHeight: number;
    terminalMaximized: boolean;
    setTerminalMaximized: React.Dispatch<React.SetStateAction<boolean>>;
    isDraggingTerminal: boolean;
    handleMouseDownTerminal: (e: React.MouseEvent) => void;
    activeProjectPageId: string;
    projectPages: CodeProjectPage[];
    problems: ProblemItem[];
    outputLogs: OutputLogItem[];
    timeline: TimelineEntry[];
    debugConsoleLogs: DebugConsoleEntry[];
    handleDebugEvaluate: (expression: string) => Promise<void>;
    setDebugConsoleLogs: React.Dispatch<React.SetStateAction<DebugConsoleEntry[]>>;
    requestedTerminalView: { view: 'problems' | 'output' | 'agent' | 'terminal' | 'ports' | 'debug'; nonce: number } | null;
    setTerminalLastOutput: React.Dispatch<React.SetStateAction<string>>;
    browserState: BrowserStateSnapshot;
    activeSessionId: string;
    setActiveArtifactId: React.Dispatch<React.SetStateAction<string | null>>;
    setShowArtifactViewer: React.Dispatch<React.SetStateAction<boolean>>;
    refreshArtifacts: () => Promise<void>;
    openSettingsTab: (tab?: 'security' | 'routing' | 'protocols') => void;
}

export const EditorCenterColumn: React.FC<EditorCenterColumnProps> = ({
    rootPath,
    openFiles,
    projectOpenFiles,
    effectiveActiveFile,
    setActiveFile,
    showGitGraph,
    setShowGitGraph,
    setActiveSidebarTab,
    handleReorderTabs,
    handleRequestCloseTab,
    setTabContextMenu,
    formatActiveDocument,
    splitEditorFile,
    handleSplitEditorRight,
    minimap,
    setMinimap,
    showPlanModal,
    setShowPlanModal,
    pendingPlan,
    handleApprovePlan,
    handleRejectPlan,
    handleExecuteAgentPrompt,
    editorStage,
    stageMessage,
    handleOpenSearchMatch,
    customMonacoThemeId,
    themeMode,
    fontSize,
    tabSize,
    wordWrap,
    debugStatus,
    handleContinueDebug,
    handlePauseDebug,
    handleStepOver,
    handleStepInto,
    handleStepOut,
    handleRestartDebug,
    handleStopDebug,
    editorGrid,
    focusedGroupId,
    setFocusedGroupId,
    setFocusedEditorPane,
    handleSelectGroupFile,
    handleSplitGroup,
    handleCloseGroup,
    handleCloseGroupTab,
    handleResizeSplit,
    handleMoveTabToGroup,
    handleNavigateLargeFileChunk,
    handlePopOutTab,
    handleEditorChange,
    handleEditorDidMount,
    splitEditorRef,
    monacoApiRef,
    syncMonacoMarkers,
    notebookRawModeFiles,
    setNotebookRawModeFiles,
    activeMergeConflicts,
    conflictWidgetPositions,
    activeConflictIndex,
    handleResolveConflict,
    handleResolveAllConflicts,
    handleJumpConflict,
    handleOpenDiff,
    activePendingPatch,
    hunkWidgetPositions,
    activeHunks,
    handleAcceptHunk,
    handleRejectHunk,
    inlineEditVisible,
    inlineEditStatus,
    inlineEditData,
    handleInlineEditSubmit,
    handleInlineEditAccept,
    handleInlineEditReject,
    detectedProject,
    handleOpenNewFileDialog,
    handleSelectFolder,
    terminalOpen,
    setTerminalOpen,
    terminalHeight,
    terminalMaximized,
    setTerminalMaximized,
    isDraggingTerminal,
    handleMouseDownTerminal,
    activeProjectPageId,
    projectPages,
    problems,
    outputLogs,
    timeline,
    debugConsoleLogs,
    handleDebugEvaluate,
    setDebugConsoleLogs,
    requestedTerminalView,
    setTerminalLastOutput,
    browserState,
    activeSessionId,
    setActiveArtifactId,
    setShowArtifactViewer,
    refreshArtifacts,
    openSettingsTab,
}) => {
    const activeOpenFile = openFiles.find((f) => f.path === effectiveActiveFile);
    const activeTheme = customMonacoThemeId || (themeMode === 'dark' ? 'neural-dark' : 'neural-light');

    return (
        <>
            <div className="flex-1 h-full overflow-hidden flex flex-col min-w-0 relative bg-white dark:bg-[#11101a]">
                {/* Tab Bar: draggable tabs, middle-click close, right-click context menu */}
                <div className="flex h-9 bg-[#f4f5fa] dark:bg-[#161522] border-b border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] overflow-x-auto shrink-0 px-0 pt-0 gap-0 select-none">
                    {showGitGraph && (
                        <div
                            onClick={() => setShowGitGraph(true)}
                            className="group relative flex items-center h-full px-3 text-xs font-mono border-r border-[rgba(22,21,40,0.08)] dark:border-white/[0.08] bg-white dark:bg-[#11101a] font-semibold text-[var(--brand)] gap-2 shrink-0 cursor-pointer"
                        >
                            <GitBranch size={13} className="text-[var(--brand)]" />
                            <span>Git Graph</span>
                            <button
                                onClick={(e) => {
                                    e.stopPropagation();
                                    setShowGitGraph(false);
                                }}
                                className="p-0.5 rounded hover:bg-black/[0.08] text-[var(--ink-3)] hover:text-[var(--ink)]"
                                title="Close Git Graph Tab"
                            >
                                <X size={11} />
                            </button>
                        </div>
                    )}
                    {projectOpenFiles.length > 0 ? (
                        projectOpenFiles.map((file, idx) => {
                            const isActive = !showGitGraph && effectiveActiveFile === file.path;
                            return (
                                <div
                                    key={file.path}
                                    draggable
                                    onDragStart={(e) => {
                                        e.dataTransfer.effectAllowed = 'copyMove';
                                        e.dataTransfer.setData('text/plain', String(idx));
                                        if (!file.isDiff && !file.isBinary) {
                                            const item = {
                                                path: file.path,
                                                name: file.name,
                                                type: 'file' as const,
                                            };
                                            setActiveHtml5DragItem(item);
                                            e.dataTransfer.setData('application/x-shilpi-file', JSON.stringify(item));
                                        }
                                    }}
                                    onDragEnd={() => {
                                        setTimeout(() => setActiveHtml5DragItem(null), 50);
                                    }}
                                    onDragOver={(e) => e.preventDefault()}
                                    onDrop={(e) => {
                                        const rawIdx = e.dataTransfer.getData('text/plain').trim();
                                        const fromIdx = /^\d+$/.test(rawIdx) ? Number(rawIdx) : NaN;
                                        if (!isNaN(fromIdx) && fromIdx !== idx) {
                                            handleReorderTabs(fromIdx, idx);
                                        }
                                    }}
                                    onClick={() => {
                                        setActiveFile(file.path);
                                        setShowGitGraph(false);
                                    }}
                                    onMouseDown={(e) => {
                                        if (e.button === 1) {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            handleRequestCloseTab(file.path);
                                        }
                                    }}
                                    onContextMenu={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        setTabContextMenu({ x: e.clientX, y: e.clientY, tabPath: file.path });
                                    }}
                                    className={`flex items-center h-full px-3 text-xs font-mono cursor-pointer group relative transition-colors border-r border-[rgba(22,21,40,0.06)] dark:border-white/[0.06] ${
                                        isActive
                                            ? 'neural-tab-active text-[var(--ink)] dark:text-[var(--surface-2)] font-medium'
                                            : 'bg-transparent text-[var(--ink-2)] dark:text-[var(--ink-3)] hover:text-[var(--ink)] dark:hover:text-white hover:bg-black/[0.03] dark:hover:bg-white/[0.03]'
                                    }`}
                                >
                                    {file.isDiff && (
                                        <span className="px-1 py-0.5 rounded text-[9px] font-semibold bg-[var(--brand)]/15 text-[var(--brand)] mr-1">
                                            diff
                                        </span>
                                    )}
                                    <span className="truncate max-w-[160px] mr-1.5">{file.name}</span>
                                    {file.modified ? (
                                        <span
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                handleRequestCloseTab(file.path);
                                            }}
                                            className="w-3.5 h-3.5 rounded-full flex items-center justify-center text-[10px] group-hover:hidden text-[var(--warn)]"
                                        >
                                            ●
                                        </span>
                                    ) : null}
                                    <button
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            handleRequestCloseTab(file.path);
                                        }}
                                        className={`p-0.5 rounded hover:bg-black/[0.08] dark:hover:bg-white/[0.08] text-[var(--ink-3)] hover:text-[var(--ink)] dark:hover:text-white transition-opacity ${
                                            file.modified ? 'hidden group-hover:block' : 'opacity-0 group-hover:opacity-100'
                                        }`}
                                    >
                                        <X size={12} />
                                    </button>
                                </div>
                            );
                        })
                    ) : (
                        <div className="flex items-center px-3 py-1 text-xs text-[var(--ink-3)] font-mono">No open files</div>
                    )}
                    {projectOpenFiles.length > 0 && (
                        <div className="ml-auto flex items-center gap-0.5 px-1.5 shrink-0 border-l border-[rgba(22,21,40,0.06)] dark:border-white/[0.06] bg-[#f4f5fa] dark:bg-[#161522] sticky right-0">
                            <button
                                type="button"
                                onClick={() => void formatActiveDocument()}
                                title="Format Document (Shift+Alt+F)"
                                className="p-1.5 rounded-md text-[var(--ink-3)] hover:text-[var(--ink)] dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.06] transition-colors"
                            >
                                <Wand2 size={13} />
                            </button>
                            <button
                                type="button"
                                onClick={() => handleSplitEditorRight()}
                                title={splitEditorFile ? 'Close Split Editor (Ctrl+\\)' : 'Split Editor Right (Ctrl+\\)'}
                                className={`p-1.5 rounded-md transition-colors ${
                                    splitEditorFile
                                        ? 'bg-[var(--brand)]/12 text-[var(--brand)] dark:text-[#a792ff]'
                                        : 'text-[var(--ink-3)] hover:text-[var(--ink)] dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.06]'
                                }`}
                            >
                                <Columns size={13} />
                            </button>
                        </div>
                    )}
                </div>

                {/* Breadcrumbs Row + Minimap quick toggle */}
                {effectiveActiveFile && (
                    <div className="h-6 px-3 bg-white dark:bg-[#11101a] border-b border-[rgba(22,21,40,0.06)] dark:border-white/[0.06] flex items-center justify-between gap-2 text-[11px] font-mono text-[var(--ink-3)] shrink-0">
                        <div className="flex items-center gap-1.5 min-w-0 overflow-x-auto">
                            <span
                                onClick={() => {
                                    if (rootPath) setActiveSidebarTab('explorer');
                                }}
                                className="text-[var(--brand)] dark:text-[var(--brand-hi)] hover:underline cursor-pointer font-medium shrink-0"
                            >
                                {rootPath ? rootPath.split(/[\\/]/).pop() : 'workspace'}
                            </span>
                            {(() => {
                                const rel =
                                    rootPath && effectiveActiveFile.startsWith(rootPath)
                                        ? effectiveActiveFile.slice(rootPath.length).replace(/^[\\/]/, '')
                                        : effectiveActiveFile.split(/[\\/]/).slice(-3).join('/');
                                const parts = rel.split(/[\\/]/);
                                return parts.map((part, pIdx) => (
                                    <React.Fragment key={`${part}-${pIdx}`}>
                                        <span className="opacity-40">/</span>
                                        <span
                                            className={`truncate ${
                                                pIdx === parts.length - 1
                                                    ? 'text-[var(--ink)] dark:text-[var(--surface-2)] font-semibold'
                                                    : 'hover:text-[var(--ink)] dark:hover:text-[var(--surface-2)] cursor-pointer'
                                            }`}
                                        >
                                            {part}
                                        </span>
                                    </React.Fragment>
                                ));
                            })()}
                        </div>
                        <button
                            type="button"
                            onClick={() => setMinimap((prev) => !prev)}
                            title={minimap ? 'Hide editor zoomed-out minimap' : 'Show editor zoomed-out minimap'}
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-sans font-medium shrink-0 transition-colors ${
                                minimap
                                    ? 'text-[var(--brand)] dark:text-[var(--brand-hi)] bg-[var(--brand)]/10'
                                    : 'text-[var(--ink-3)] hover:text-[var(--ink)] hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                            }`}
                        >
                            {minimap ? <Eye size={11} /> : <EyeOff size={11} />}
                            <span>Minimap</span>
                        </button>
                    </div>
                )}

                {/* Monaco Editor Container */}
                <div className="flex-1 flex flex-col items-stretch relative min-h-0 overflow-hidden bg-white dark:bg-[var(--surface)]">
                    {showPlanModal && pendingPlan ? (
                        <Suspense fallback={null}>
                            <PlanPanel
                                plan={pendingPlan}
                                onApprove={handleApprovePlan}
                                onReject={handleRejectPlan}
                                onClose={() => setShowPlanModal(false)}
                                onSendFeedback={(feedbackPrompt) => {
                                    void handleExecuteAgentPrompt(feedbackPrompt);
                                }}
                                stageLabel={
                                    editorStage !== 'idle' ? `${editorStage}${stageMessage ? ` • ${stageMessage}` : ''}` : undefined
                                }
                                isGenerating={editorStage === 'generating_patch' || editorStage === 'validating'}
                            />
                        </Suspense>
                    ) : effectiveActiveFile ? (
                        <>
                            {(editorStage === 'generating_patch' || editorStage === 'validating') && (
                                <div className="w-full flex items-center gap-3 px-4 py-1.5 bg-[#5b46e8]/[0.08] border-b border-[#5b46e8]/15 text-[#5b46e8] dark:text-[#9a82ff] text-[11px] font-medium shrink-0 z-10 animate-pulse">
                                    <span>{stageMessage || 'Shilpi is editing...'}</span>
                                </div>
                            )}

                            {activeOpenFile?.isBinary ? (
                                <div className="h-full w-full flex flex-col items-center justify-center p-8 text-center select-none bg-black/[0.01]">
                                    <div className="w-16 h-16 rounded-2xl bg-[var(--brand)]/10 text-[var(--brand)] dark:text-[var(--brand-hi)] flex items-center justify-center mb-4 shadow-sm">
                                        <Code2 size={32} />
                                    </div>
                                    <h3 className="text-sm font-semibold text-[var(--ink)] dark:text-[var(--surface-2)] mb-1 font-mono">
                                        {activeOpenFile.name}
                                    </h3>
                                    <p className="text-xs text-[var(--ink-3)] max-w-sm mb-5">
                                        This binary file (.apk / executable / media) cannot be displayed as plain text in the editor.
                                    </p>
                                    <button
                                        onClick={() => {
                                            if (effectiveActiveFile && window.electronAPI?.fs?.reveal) {
                                                window.electronAPI.fs.reveal(effectiveActiveFile);
                                            }
                                        }}
                                        className="px-4 py-2 rounded-xl bg-[var(--brand)] hover:brightness-110 text-white text-xs font-medium shadow-sm flex items-center gap-2"
                                    >
                                        <FolderOpen size={14} />
                                        <span>Reveal in File Explorer</span>
                                    </button>
                                </div>
                            ) : showGitGraph ? (
                                <Suspense fallback={null}>
                                    <GitGraphTab
                                        rootPath={rootPath}
                                        onOpenFile={(filePath) => {
                                            setShowGitGraph(false);
                                            void handleOpenSearchMatch(filePath, 1);
                                        }}
                                        onClose={() => setShowGitGraph(false)}
                                    />
                                </Suspense>
                            ) : activeOpenFile?.isDiff ? (
                                <div className="flex-1 min-h-0 w-full relative">
                                    <DiffEditor
                                        height="100%"
                                        original={activeOpenFile.diffOriginal || ''}
                                        modified={activeOpenFile.diffModified || ''}
                                        language={getLanguageForFile((activeOpenFile.name || '').replace(/^Diff:\s*/i, ''))}
                                        theme={activeTheme}
                                        beforeMount={(monacoInstance) => {
                                            registerMonacoThemes(monacoInstance);
                                            if (!customMonacoThemeId) {
                                                monacoInstance.editor.setTheme(themeMode === 'dark' ? 'neural-dark' : 'neural-light');
                                            }
                                        }}
                                        options={{
                                            readOnly: true,
                                            renderSideBySide: true,
                                            minimap: {
                                                enabled: minimap,
                                                side: 'right',
                                                size: 'proportional',
                                                renderCharacters: true,
                                                scale: 1,
                                                maxColumn: 120,
                                                showSlider: 'always',
                                                autohide: 'none',
                                            },
                                            fontSize,
                                            fontFamily: "'Geist Mono', monospace",
                                            lineHeight: 24,
                                            padding: { top: 14 },
                                            scrollBeyondLastLine: false,
                                            smoothScrolling: true,
                                            automaticLayout: true,
                                        }}
                                    />
                                </div>
                            ) : (
                                <div className="relative w-full flex-1 min-h-0 flex flex-col">
                                    {(debugStatus === 'starting' || debugStatus === 'running' || debugStatus === 'paused') && (
                                        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white/95 dark:bg-[#1e1d2e]/95 backdrop-blur-xl border border-[rgba(22,21,40,0.12)] dark:border-white/[0.12] shadow-xl">
                                            <span
                                                className={`w-2 h-2 rounded-full mr-1 ${
                                                    debugStatus === 'paused' ? 'bg-amber-500 animate-pulse' : 'bg-emerald-500 animate-pulse'
                                                }`}
                                            />
                                            {debugStatus === 'paused' ? (
                                                <button
                                                    type="button"
                                                    onClick={() => void handleContinueDebug()}
                                                    title="Continue (F5)"
                                                    className="p-1.5 rounded-lg hover:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 transition-colors"
                                                >
                                                    <Play size={13} fill="currentColor" />
                                                </button>
                                            ) : (
                                                <button
                                                    type="button"
                                                    onClick={() => void handlePauseDebug()}
                                                    title="Pause"
                                                    className="p-1.5 rounded-lg hover:bg-amber-500/15 text-amber-600 dark:text-amber-400 transition-colors"
                                                >
                                                    <Pause size={13} />
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                onClick={() => void handleStepOver()}
                                                disabled={debugStatus !== 'paused'}
                                                title="Step Over (F10)"
                                                className="p-1.5 rounded-lg hover:bg-black/[0.06] dark:hover:bg-white/[0.08] text-[#16151f] dark:text-slate-200 disabled:opacity-35 transition-colors"
                                            >
                                                <CornerDownRight size={13} />
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => void handleStepInto()}
                                                disabled={debugStatus !== 'paused'}
                                                title="Step Into (F11)"
                                                className="p-1.5 rounded-lg hover:bg-black/[0.06] dark:hover:bg-white/[0.08] text-[#16151f] dark:text-slate-200 disabled:opacity-35 transition-colors"
                                            >
                                                <ArrowDown size={13} />
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => void handleStepOut()}
                                                disabled={debugStatus !== 'paused'}
                                                title="Step Out (Shift+F11)"
                                                className="p-1.5 rounded-lg hover:bg-black/[0.06] dark:hover:bg-white/[0.08] text-[#16151f] dark:text-slate-200 disabled:opacity-35 transition-colors"
                                            >
                                                <ArrowUp size={13} />
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => void handleRestartDebug()}
                                                title="Restart"
                                                className="p-1.5 rounded-lg hover:bg-black/[0.06] dark:hover:bg-white/[0.08] text-[#16151f] dark:text-slate-200 transition-colors"
                                            >
                                                <RotateCcw size={13} />
                                            </button>
                                            <div className="w-px h-4 bg-black/[0.10] dark:bg-white/10 mx-0.5" />
                                            <button
                                                type="button"
                                                onClick={() => void handleStopDebug()}
                                                title="Stop (Shift+F5)"
                                                className="p-1.5 rounded-lg hover:bg-rose-500/15 text-rose-600 dark:text-rose-400 transition-colors"
                                            >
                                                <Square size={12} fill="currentColor" />
                                            </button>
                                        </div>
                                    )}
                                    <SplitEditorGrid
                                        node={editorGrid}
                                        rootGrid={editorGrid}
                                        focusedGroupId={focusedGroupId}
                                        openFiles={projectOpenFiles}
                                        editorTheme={activeTheme}
                                        customMonacoThemeId={customMonacoThemeId}
                                        themeMode={themeMode}
                                        fontSize={fontSize}
                                        tabSize={tabSize}
                                        wordWrap={wordWrap}
                                        minimap={minimap}
                                        onFocusGroup={(gid) => {
                                            setFocusedGroupId(gid);
                                            setFocusedEditorPane(gid === 'group-primary' ? 'primary' : 'split');
                                        }}
                                        onSelectGroupFile={handleSelectGroupFile}
                                        onSplitGroup={handleSplitGroup}
                                        onCloseGroup={handleCloseGroup}
                                        onCloseGroupTab={handleCloseGroupTab}
                                        onResizeSplit={handleResizeSplit}
                                        onMoveTabToGroup={handleMoveTabToGroup}
                                        onNavigateLargeFileChunk={(fp, nextOff) => {
                                            void handleNavigateLargeFileChunk(fp, nextOff);
                                        }}
                                        onPopOutFile={handlePopOutTab}
                                        onEditorChange={(value, filePath) => {
                                            handleEditorChange(value ?? '', filePath === effectiveActiveFile ? undefined : filePath);
                                        }}
                                        onPrimaryMount={handleEditorDidMount}
                                        onSecondaryMount={(_gid, ed) => {
                                            splitEditorRef.current = ed;
                                        }}
                                        onValidatePrimary={() => {
                                            syncMonacoMarkers(monacoApiRef.current || monaco);
                                        }}
                                    />
                                    {effectiveActiveFile.toLowerCase().endsWith('.ipynb') &&
                                        (!notebookRawModeFiles[effectiveActiveFile] ? (
                                            <div className="absolute inset-0 z-20">
                                                <Suspense fallback={null}>
                                                    <NotebookEditor
                                                        filePath={effectiveActiveFile}
                                                        content={activeOpenFile?.content || ''}
                                                        onChangeContent={(nextContent) => handleEditorChange(nextContent)}
                                                        onSwitchToRawJson={() =>
                                                            setNotebookRawModeFiles((prev) => ({
                                                                ...prev,
                                                                [effectiveActiveFile]: true,
                                                            }))
                                                        }
                                                        onRunCellInTerminal={async (code) => {
                                                            const runFn = (window.electronAPI || window.api)?.tasks?.runNotebookCell;
                                                            if (!runFn) return 'Notebook cell runner unavailable';
                                                            const res = await runFn({ code, cwd: rootPath });
                                                            return res.output;
                                                        }}
                                                    />
                                                </Suspense>
                                            </div>
                                        ) : (
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    setNotebookRawModeFiles((prev) => ({
                                                        ...prev,
                                                        [effectiveActiveFile]: false,
                                                    }))
                                                }
                                                className="absolute top-3 right-6 z-30 px-2.5 py-1 rounded-lg bg-[#5b46e8] text-white text-[11px] font-medium shadow-md"
                                            >
                                                Open Notebook Cells
                                            </button>
                                        ))}
                                    {activeMergeConflicts.length > 0 && effectiveActiveFile && (
                                        <>
                                            <div className="pointer-events-none absolute inset-0 overflow-hidden z-20">
                                                {conflictWidgetPositions.map(({ block, top, left, editorHeight }) => {
                                                    if (top < -24 || top > editorHeight - 6) return null;
                                                    return (
                                                        <div
                                                            key={block.id}
                                                            style={{ top: `${Math.max(2, top + 2)}px`, left: `${left}px` }}
                                                            className="pointer-events-auto absolute inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-black/[0.12] dark:border-white/[0.14] bg-white/95 dark:bg-[#1e2030]/95 shadow-sm backdrop-blur-sm text-[11px] font-medium select-none"
                                                        >
                                                            <button
                                                                type="button"
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    handleResolveConflict(effectiveActiveFile, block.id, 'current');
                                                                }}
                                                                className="px-1.5 py-0.5 rounded text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/15 transition-colors"
                                                                title={`Accept Current (${block.currentLabel})`}
                                                            >
                                                                Accept Current
                                                            </button>
                                                            <span className="h-3 w-px bg-black/[0.12] dark:bg-white/[0.14]" />
                                                            <button
                                                                type="button"
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    handleResolveConflict(effectiveActiveFile, block.id, 'incoming');
                                                                }}
                                                                className="px-1.5 py-0.5 rounded text-indigo-700 dark:text-indigo-400 hover:bg-indigo-500/15 transition-colors"
                                                                title={`Accept Incoming (${block.incomingLabel})`}
                                                            >
                                                                Accept Incoming
                                                            </button>
                                                            <span className="h-3 w-px bg-black/[0.12] dark:bg-white/[0.14]" />
                                                            <button
                                                                type="button"
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    handleResolveConflict(effectiveActiveFile, block.id, 'both');
                                                                }}
                                                                className="px-1.5 py-0.5 rounded text-[var(--ink)] dark:text-slate-200 hover:bg-black/[0.06] dark:hover:bg-white/10 transition-colors"
                                                                title="Keep Current then Incoming"
                                                            >
                                                                Accept Both
                                                            </button>
                                                            {rootPath && (
                                                                <>
                                                                    <span className="h-3 w-px bg-black/[0.12] dark:bg-white/[0.14]" />
                                                                    <button
                                                                        type="button"
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            const rel = effectiveActiveFile.startsWith(rootPath)
                                                                                ? effectiveActiveFile.slice(rootPath.length).replace(/^[\\/]/, '')
                                                                                : effectiveActiveFile;
                                                                            void handleOpenDiff(rel, false);
                                                                        }}
                                                                        className="px-1.5 py-0.5 rounded text-[#6d6b80] dark:text-slate-400 hover:text-[var(--ink)] dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/10 transition-colors"
                                                                        title="Compare against HEAD"
                                                                    >
                                                                        Compare
                                                                    </button>
                                                                </>
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>

                                            <div className="absolute bottom-3 right-5 z-30 flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white/95 dark:bg-[#1e1d2e]/95 backdrop-blur-xl border border-amber-500/35 shadow-lg text-[11px] font-mono select-none">
                                                <span className="font-semibold text-amber-700 dark:text-amber-300">
                                                    {activeMergeConflicts.length}{' '}
                                                    {activeMergeConflicts.length === 1 ? 'Conflict' : 'Conflicts'}
                                                </span>
                                                <div className="w-px h-3.5 bg-black/[0.12] dark:bg-white/15 mx-0.5" />
                                                <button
                                                    type="button"
                                                    onClick={() => handleJumpConflict(activeConflictIndex - 1)}
                                                    className="px-1.5 py-0.5 rounded hover:bg-black/[0.06] dark:hover:bg-white/10 text-[var(--ink-2)] dark:text-slate-300"
                                                    title="Previous Conflict"
                                                >
                                                    Prev
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleJumpConflict(activeConflictIndex + 1)}
                                                    className="px-1.5 py-0.5 rounded hover:bg-black/[0.06] dark:hover:bg-white/10 text-[var(--ink-2)] dark:text-slate-300"
                                                    title="Next Conflict"
                                                >
                                                    Next
                                                </button>
                                                <div className="w-px h-3.5 bg-black/[0.12] dark:bg-white/15 mx-0.5" />
                                                <button
                                                    type="button"
                                                    onClick={() => handleResolveAllConflicts(effectiveActiveFile, 'current')}
                                                    className="px-1.5 py-0.5 rounded text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/15"
                                                    title="Accept Current for All Conflicts"
                                                >
                                                    All Current
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleResolveAllConflicts(effectiveActiveFile, 'incoming')}
                                                    className="px-1.5 py-0.5 rounded text-indigo-700 dark:text-indigo-400 hover:bg-indigo-500/15"
                                                    title="Accept Incoming for All Conflicts"
                                                >
                                                    All Incoming
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleResolveAllConflicts(effectiveActiveFile, 'both')}
                                                    className="px-1.5 py-0.5 rounded text-[var(--ink)] dark:text-slate-200 hover:bg-black/[0.06] dark:hover:bg-white/10"
                                                    title="Accept Both for All Conflicts"
                                                >
                                                    All Both
                                                </button>
                                            </div>
                                        </>
                                    )}
                                    {activePendingPatch && hunkWidgetPositions.length > 0 && (
                                        <div className="pointer-events-none absolute inset-0 overflow-hidden z-20">
                                            {hunkWidgetPositions.map(({ hunk, top, left, editorHeight }) => {
                                                if (top < -24 || top > editorHeight - 6) return null;
                                                return (
                                                    <div
                                                        key={hunk.id}
                                                        style={{ top: `${Math.max(2, top + 2)}px`, left: `${left}px` }}
                                                        className="pointer-events-auto absolute inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-black/[0.10] dark:border-white/[0.14] bg-white/95 dark:bg-[#1e2030]/95 shadow-sm backdrop-blur-sm text-[11px] font-medium select-none"
                                                    >
                                                        <button
                                                            type="button"
                                                            onMouseDown={(e) => {
                                                                e.preventDefault();
                                                                e.stopPropagation();
                                                            }}
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                void handleAcceptHunk(activePendingPatch.filePath, hunk);
                                                            }}
                                                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/12 transition-colors"
                                                            title="Accept this change"
                                                        >
                                                            <Check size={11} strokeWidth={2.5} />
                                                            <span>Accept</span>
                                                        </button>
                                                        <span className="h-3 w-px bg-black/[0.12] dark:bg-white/[0.14]" />
                                                        <button
                                                            type="button"
                                                            onMouseDown={(e) => {
                                                                e.preventDefault();
                                                                e.stopPropagation();
                                                            }}
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                void handleRejectHunk(activePendingPatch.filePath, hunk);
                                                            }}
                                                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[var(--ink-2)] dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/12 transition-colors"
                                                            title="Reject this change"
                                                        >
                                                            <X size={11} strokeWidth={2.5} />
                                                            <span>Reject</span>
                                                        </button>
                                                        {activeHunks.length > 1 && (
                                                            <span className="text-[10px] font-mono text-[var(--ink-3)] pl-1">
                                                                {hunk.index + 1}/{activeHunks.length}
                                                            </span>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}

                                    {inlineEditVisible && inlineEditData && (
                                        <InlineEditWidget
                                            visible={inlineEditVisible}
                                            status={inlineEditStatus}
                                            filePath={inlineEditData.filePath}
                                            selectedCode={inlineEditData.selectedCode}
                                            initialInstruction={inlineEditData.initialInstruction}
                                            generatedCode={inlineEditData.newCode}
                                            explanation={inlineEditData.explanation}
                                            errorMessage={inlineEditData.errorMessage}
                                            onSubmit={handleInlineEditSubmit}
                                            onAccept={handleInlineEditAccept}
                                            onReject={handleInlineEditReject}
                                            onClose={handleInlineEditReject}
                                            style={
                                                inlineEditData.anchorPos
                                                    ? {
                                                          position: 'absolute',
                                                          top: `${inlineEditData.anchorPos.top}px`,
                                                          left: `${inlineEditData.anchorPos.left}px`,
                                                      }
                                                    : { position: 'absolute', top: '16px', right: '20px' }
                                            }
                                        />
                                    )}
                                </div>
                            )}
                        </>
                    ) : (
                        <div className="flex-1 flex flex-col items-center justify-center bg-[var(--surface-2)]/50 dark:bg-[var(--surface)]/50 relative w-full h-full p-6 text-center select-none">
                            <div className="w-16 h-16 rounded-2xl bg-white dark:bg-[var(--surface)] border border-[rgba(22,21,40,0.08)] dark:border-[rgba(255,255,255,0.08)] shadow-sm flex items-center justify-center text-[var(--brand)] dark:text-[var(--brand-hi)] mb-4">
                                <Code2 size={28} />
                            </div>
                            <h2 className="text-sm font-semibold text-[var(--ink)] dark:text-[var(--surface-2)] mb-1 font-serif text-lg">
                                No Active File
                            </h2>
                            {detectedProject ? (
                                <div className="mb-4 inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-[var(--brand)]/10 text-[var(--brand)] dark:text-[var(--brand-hi)] text-xs font-mono">
                                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--ok)]" />
                                    <span>
                                        {detectedProject.summary} ({detectedProject.fileCount} files)
                                    </span>
                                </div>
                            ) : (
                                <p className="text-xs text-[var(--ink-2)] dark:text-[var(--ink-3)] mb-4 max-w-sm">
                                    Select a file from the explorer on the left or prompt Shilpi to create new components.
                                </p>
                            )}
                            <div className="flex items-center gap-2">
                                <button
                                    onClick={() => handleOpenNewFileDialog(rootPath)}
                                    className="px-3.5 py-1.5 rounded-xl bg-white dark:bg-[var(--surface)] border border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.12)] text-xs text-[var(--ink)] dark:text-[var(--surface-2)] hover:bg-black/[0.03] dark:hover:bg-white/[0.03] shadow-xs flex items-center gap-1.5"
                                >
                                    <Plus size={13} />
                                    <span>New file</span>
                                </button>
                                <button
                                    onClick={handleSelectFolder}
                                    className="px-3.5 py-1.5 rounded-xl bg-[var(--brand)] text-white text-xs hover:brightness-110 shadow-xs flex items-center gap-1.5 font-medium"
                                >
                                    <FolderOpen size={13} />
                                    <span>Open folder</span>
                                </button>
                            </div>
                        </div>
                    )}
                </div>

                <EditorBottomPanel
                    terminalOpen={terminalOpen}
                    setTerminalOpen={setTerminalOpen}
                    terminalHeight={terminalHeight}
                    terminalMaximized={terminalMaximized}
                    setTerminalMaximized={setTerminalMaximized}
                    isDraggingTerminal={isDraggingTerminal}
                    handleMouseDownTerminal={handleMouseDownTerminal}
                    activeProjectPageId={activeProjectPageId}
                    projectPages={projectPages}
                    rootPath={rootPath}
                    themeMode={themeMode}
                    onOpenSearchMatch={handleOpenSearchMatch}
                    problems={problems}
                    outputLogs={outputLogs}
                    timeline={timeline}
                    debugConsoleLogs={debugConsoleLogs}
                    debugStatus={debugStatus}
                    onDebugEvaluate={handleDebugEvaluate}
                    onClearDebugLogs={() => setDebugConsoleLogs([])}
                    requestedTerminalView={requestedTerminalView}
                    onTerminalOutput={setTerminalLastOutput}
                />
            </div>

            {browserState.isOpen && (
                <div className="w-[460px] max-w-[44vw] h-full shrink-0 flex relative">
                    <Suspense fallback={null}>
                        <BrowserPane
                            state={browserState}
                            sessionId={activeSessionId || 'default'}
                            workspaceRoot={rootPath}
                            onClose={() => {
                                const bApi = (window.electronAPI || window.api)?.browser;
                                void bApi?.setOpen?.(false);
                            }}
                            onOpenArtifact={(artId) => {
                                setActiveArtifactId(artId);
                                setShowArtifactViewer(true);
                                void refreshArtifacts();
                            }}
                            onOpenSecuritySettings={() => openSettingsTab('security')}
                        />
                    </Suspense>
                </div>
            )}
        </>
    );
};
