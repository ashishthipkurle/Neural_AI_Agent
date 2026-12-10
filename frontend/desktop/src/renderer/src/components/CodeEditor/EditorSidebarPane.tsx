import React, { Suspense, useMemo } from 'react';
import { ActivityRail } from './ActivityRail';
import { FileExplorer, FileNode as ExplorerFileNode } from './FileExplorer';
import type { ProblemItem } from './TerminalPanel';
import type {
    DebugLaunchConfig,
    DebugStackFrame,
    DiscoveredTestCase,
    DiscoveredTestSuite,
    TestRunResult,
} from '../../types/electron';
import type { DebugSidebarProps } from './DebugSidebar';
import type { PatchEntry } from './editor-core/types';
import { getLanguageForFile } from '../../lib/languageMap';
import { isSamePath, type FileNode } from './workspaceTreeHelpers';
import type { OpenFile } from './sessionPersistence';
import type { useExtensionHost } from './useExtensionHost';

const ExtensionsPanel = React.lazy(() => import('./ExtensionsPanel').then((m) => ({ default: m.ExtensionsPanel })));
const SearchSidebar = React.lazy(() => import('./SearchSidebar').then((m) => ({ default: m.SearchSidebar })));
const SourceControlSidebar = React.lazy(() =>
    import('./SourceControlSidebar').then((m) => ({ default: m.SourceControlSidebar }))
);
const DebugSidebar = React.lazy(() => import('./DebugSidebar').then((m) => ({ default: m.DebugSidebar })));
const TestingSidebar = React.lazy(() => import('./TestingSidebar').then((m) => ({ default: m.TestingSidebar })));

export type SidebarTabId = 'explorer' | 'search' | 'git' | 'debug' | 'testing' | 'extensions';

export interface EditorSidebarPaneProps {
    showSidebar: boolean;
    setShowSidebar: React.Dispatch<React.SetStateAction<boolean>>;
    activeSidebarTab: SidebarTabId;
    setActiveSidebarTab: React.Dispatch<React.SetStateAction<SidebarTabId>>;
    sidebarWidth: number;
    isDraggingSidebar: boolean;
    handleMouseDownSidebar: (e: React.MouseEvent) => void;
    showAgent: boolean;
    setShowAgent: React.Dispatch<React.SetStateAction<boolean>>;
    hasPendingPlan: boolean;
    onOpenSettings: () => void;
    rootPath: string | null;
    workspaceRoots: string[];
    fileTree: FileNode[];
    problems: ProblemItem[];
    gitFileStatuses: Record<string, 'A' | 'M' | 'U'>;
    changedFiles: Set<string>;
    pendingPatches: PatchEntry[];
    activeFile: string | null;
    effectiveActiveFile: string | null;
    openFiles: OpenFile[];
    setOpenFiles: React.Dispatch<React.SetStateAction<OpenFile[]>>;
    openFilesRef: React.MutableRefObject<OpenFile[]>;
    setActiveFile: React.Dispatch<React.SetStateAction<string | null>>;
    gitChangeCount: number;
    gitBranch: string;
    testFailCount: number;
    onAddWorkspaceFolder: () => void;
    onRemoveWorkspaceFolder: (folderPath: string) => void;
    onLoadDirectory: (folderPath: string) => Promise<void>;
    onOpenFile: (node: { name: string; path: string; type?: 'file' | 'folder' }) => Promise<void>;
    onOpenNewFileDialog: (dirPath: string | null) => void;
    onCreateFolderInDir: (dirPath: string, name: string) => Promise<void>;
    onCreateFileInDir: (dirPath: string, name: string) => Promise<void>;
    onRefreshWorkspaceFiles: () => Promise<void>;
    onDeletePath: (targetPath: string) => Promise<void>;
    onRenamePath: (oldPath: string, newName: string) => Promise<void>;
    onOpenSearchMatch: (filePath: string, line: number, column?: number) => Promise<void>;
    onOpenDiff: (filePath: string, staged: boolean, repoRoot?: string) => Promise<void>;
    onOpenSourceControlFile: (filePath: string, repoRoot?: string) => Promise<void>;
    onBranchChange: (branch: string) => void;
    onOpenGitGraph: () => void;
    debugStatus: DebugSidebarProps['debugStatus'];
    debugConfigs: DebugLaunchConfig[];
    selectedDebugConfigId: string;
    onSelectDebugConfigId: (id: string) => void;
    onRefreshDebugConfigs: () => Promise<void>;
    onStartDebug: (cfg?: DebugLaunchConfig) => Promise<void>;
    onStopDebug: () => Promise<void>;
    onRestartDebug: () => Promise<void>;
    onContinueDebug: () => Promise<void>;
    onPauseDebug: () => Promise<void>;
    onStepOver: () => Promise<void>;
    onStepInto: () => Promise<void>;
    onStepOut: () => Promise<void>;
    onOpenLaunchJson: () => Promise<void>;
    debugStackFrames: DebugStackFrame[];
    activeDebugFrameId: number | null;
    onSelectDebugFrame: (frame: DebugStackFrame) => void;
    breakpoints: DebugSidebarProps['breakpoints'];
    onToggleBreakpointEnabled: (filePath: string, line: number) => void;
    onRemoveBreakpoint: (filePath: string, line: number) => void;
    onClearBreakpoints: () => void;
    testSuites: DiscoveredTestSuite[];
    testResultsById: Record<string, TestRunResult>;
    testRunning: boolean;
    testDiscovering: boolean;
    testOutputLogs: string[];
    setTestOutputLogs: React.Dispatch<React.SetStateAction<string[]>>;
    testRunSummary: { passed: number; failed: number; skipped: number; durationMs: number } | null;
    onDiscoverTests: () => Promise<void>;
    onRunAllTests: (rp?: string) => Promise<void>;
    onRunTestSuite: (suite: DiscoveredTestSuite) => Promise<void>;
    onRunSingleTest: (tc: DiscoveredTestCase) => Promise<void>;
    onDebugTest: (tc: DiscoveredTestCase) => Promise<void>;
    onStopTests: () => Promise<void>;
    onAskAgentToFixTest: (test: DiscoveredTestCase, errorMessage: string) => void;
    extensionHost: ReturnType<typeof useExtensionHost>;
    onRefreshExtensions: () => Promise<void>;
}

const normExplorerKey = (p: string) =>
    (p || '')
        .replace(/^file:\/\//i, '')
        .replace(/^\/([a-zA-Z]:)/, '$1')
        .replace(/\\/g, '/')
        .replace(/\/+$/, '')
        .toLowerCase();

const pickHigherStatus = (a?: 'A' | 'M' | 'U', b?: 'A' | 'M' | 'U'): 'A' | 'M' | 'U' | undefined => {
    if (a === 'M' || b === 'M') return 'M';
    if (a === 'A' || b === 'A') return 'A';
    if (a === 'U' || b === 'U') return 'U';
    return undefined;
};

export const EditorSidebarPane: React.FC<EditorSidebarPaneProps> = ({
    showSidebar,
    setShowSidebar,
    activeSidebarTab,
    setActiveSidebarTab,
    sidebarWidth,
    isDraggingSidebar,
    handleMouseDownSidebar,
    showAgent,
    setShowAgent,
    hasPendingPlan,
    onOpenSettings,
    rootPath,
    workspaceRoots,
    fileTree,
    problems,
    gitFileStatuses,
    changedFiles,
    pendingPatches,
    activeFile,
    effectiveActiveFile,
    openFiles,
    setOpenFiles,
    openFilesRef,
    setActiveFile,
    gitChangeCount,
    gitBranch,
    testFailCount,
    onAddWorkspaceFolder,
    onRemoveWorkspaceFolder,
    onLoadDirectory,
    onOpenFile,
    onOpenNewFileDialog,
    onCreateFolderInDir,
    onCreateFileInDir,
    onRefreshWorkspaceFiles,
    onDeletePath,
    onRenamePath,
    onOpenSearchMatch,
    onOpenDiff,
    onOpenSourceControlFile,
    onBranchChange,
    onOpenGitGraph,
    debugStatus,
    debugConfigs,
    selectedDebugConfigId,
    onSelectDebugConfigId,
    onRefreshDebugConfigs,
    onStartDebug,
    onStopDebug,
    onRestartDebug,
    onContinueDebug,
    onPauseDebug,
    onStepOver,
    onStepInto,
    onStepOut,
    onOpenLaunchJson,
    debugStackFrames,
    activeDebugFrameId,
    onSelectDebugFrame,
    breakpoints,
    onToggleBreakpointEnabled,
    onRemoveBreakpoint,
    onClearBreakpoints,
    testSuites,
    testResultsById,
    testRunning,
    testDiscovering,
    testOutputLogs,
    setTestOutputLogs,
    testRunSummary,
    onDiscoverTests,
    onRunAllTests,
    onRunTestSuite,
    onRunSingleTest,
    onDebugTest,
    onStopTests,
    onAskAgentToFixTest,
    extensionHost,
    onRefreshExtensions,
}) => {
    const explorerFiles = useMemo(() => {
        const errorCountByPath: Record<string, number> = {};
        const warningCountByPath: Record<string, number> = {};
        for (const prob of problems) {
            if (!prob?.filePath) continue;
            const k = normExplorerKey(prob.filePath);
            if (prob.severity === 'error') {
                errorCountByPath[k] = (errorCountByPath[k] || 0) + 1;
            } else if (prob.severity === 'warning') {
                warningCountByPath[k] = (warningCountByPath[k] || 0) + 1;
            }
        }

        const statusByPath: Record<string, 'A' | 'M' | 'U'> = { ...gitFileStatuses };
        for (const cp of changedFiles) {
            const k = normExplorerKey(cp);
            if (!statusByPath[k]) statusByPath[k] = 'M';
        }
        for (const p of pendingPatches) {
            const k = normExplorerKey(p.filePath);
            statusByPath[k] = p.isNewFile ? 'A' : 'M';
        }

        const mapNode = (n: FileNode): ExplorerFileNode => {
            const k = normExplorerKey(n.path);
            if (n.type === 'file') {
                const matchedPatch = pendingPatches.find((p) => isSamePath(p.filePath, n.path));
                const directStatus = statusByPath[k] || (matchedPatch?.isNewFile ? 'A' : undefined);
                return {
                    name: n.name,
                    path: n.path,
                    type: 'file',
                    isIgnored: n.isIgnored,
                    isHidden: n.isHidden,
                    isLoaded: n.isLoaded,
                    error: n.error,
                    isNew: !!matchedPatch?.isNewFile,
                    pendingStatus: directStatus,
                    errorCount: errorCountByPath[k] || 0,
                    warningCount: warningCountByPath[k] || 0,
                };
            }

            const mappedChildren = n.children ? n.children.map(mapNode) : undefined;
            let dirErrs = 0;
            let dirWarns = 0;
            let dirStatus: 'A' | 'M' | 'U' | undefined = undefined;
            const prefix = `${k}/`;

            for (const child of mappedChildren || []) {
                dirErrs += child.errorCount || 0;
                dirWarns += child.warningCount || 0;
                dirStatus = pickHigherStatus(dirStatus, child.pendingStatus);
            }
            if (dirErrs === 0) {
                for (const [ek, cnt] of Object.entries(errorCountByPath)) {
                    if (ek.startsWith(prefix)) dirErrs += cnt;
                }
            }
            if (dirWarns === 0) {
                for (const [wk, cnt] of Object.entries(warningCountByPath)) {
                    if (wk.startsWith(prefix)) dirWarns += cnt;
                }
            }
            if (!dirStatus) {
                for (const [sk, st] of Object.entries(statusByPath)) {
                    if (sk.startsWith(prefix)) dirStatus = pickHigherStatus(dirStatus, st);
                }
            }

            return {
                name: n.name,
                path: n.path,
                type: 'directory',
                isWorkspaceRoot: n.isWorkspaceRoot,
                isIgnored: n.isIgnored,
                isHidden: n.isHidden,
                isLoaded: n.isLoaded,
                error: n.error,
                pendingStatus: dirStatus,
                errorCount: dirErrs,
                warningCount: dirWarns,
                children: mappedChildren,
            };
        };

        return fileTree.map(mapNode);
    }, [fileTree, problems, gitFileStatuses, changedFiles, pendingPatches]);

    return (
        <>
            <ActivityRail
                activeTool={showSidebar ? activeSidebarTab : null}
                isAgentPanelOpen={showAgent}
                gitChangeCount={gitChangeCount}
                testFailCount={testFailCount}
                extensionUpdateCount={0}
                onSelectTool={(tool) => {
                    if (tool === 'settings') {
                        onOpenSettings();
                        return;
                    }
                    if (showSidebar && activeSidebarTab === tool) {
                        setShowSidebar(false);
                    } else {
                        setShowSidebar(true);
                        setActiveSidebarTab(tool as SidebarTabId);
                    }
                }}
                onToggleAgentPanel={() => setShowAgent((prev) => !prev)}
                agentHasPendingPlan={hasPendingPlan}
                onOpenSettings={onOpenSettings}
            />

            {showSidebar && (
                <div
                    style={{ width: `${sidebarWidth}px` }}
                    className="h-full shrink-0 flex relative border-r border-[rgba(22,21,40,0.08)] dark:border-white/[0.08]"
                >
                    {activeSidebarTab === 'explorer' && (
                        <FileExplorer
                            rootPath={rootPath}
                            rootName={rootPath ? rootPath.split(/[\\/]/).pop() || 'Workspace' : 'Workspace'}
                            workspaceRoots={workspaceRoots}
                            onAddWorkspaceFolder={onAddWorkspaceFolder}
                            onRemoveWorkspaceFolder={workspaceRoots.length > 1 ? onRemoveWorkspaceFolder : undefined}
                            files={explorerFiles}
                            activeFilePath={activeFile}
                            onToggleExpand={onLoadDirectory}
                            onSelectFile={(filePath) => {
                                const found = openFiles.find((f) => isSamePath(f.path, filePath));
                                if (found) {
                                    setActiveFile(found.path);
                                    return;
                                }
                                const staged = pendingPatches.find((p) => isSamePath(p.filePath, filePath));
                                if (staged) {
                                    const fname = staged.filePath.split(/[\\/]/).pop() || staged.filePath;
                                    setOpenFiles((prev) => {
                                        const next = [
                                            ...prev,
                                            {
                                                path: staged.filePath,
                                                name: fname,
                                                content: staged.patchedContent,
                                                language: getLanguageForFile(fname),
                                                modified: true,
                                            },
                                        ];
                                        openFilesRef.current = next;
                                        return next;
                                    });
                                    setActiveFile(staged.filePath);
                                    return;
                                }
                                void onOpenFile({
                                    name: filePath.split(/[\\/]/).pop() || '',
                                    path: filePath,
                                    type: 'file',
                                });
                            }}
                            onCreateFile={() => onOpenNewFileDialog(rootPath)}
                            onCreateFolder={() => {
                                if (rootPath) void onCreateFolderInDir(rootPath, 'new-folder');
                            }}
                            onRefresh={() => void onRefreshWorkspaceFiles()}
                            onDeletePath={onDeletePath}
                            onRenamePath={onRenamePath}
                            onCreateFileInDir={onCreateFileInDir}
                            onCreateFolderInDir={onCreateFolderInDir}
                            onRevealPath={(p) => window.electronAPI.fs.reveal(p)}
                        />
                    )}
                    {activeSidebarTab !== 'explorer' && (
                        <Suspense fallback={null}>
                            {activeSidebarTab === 'search' && (
                                <SearchSidebar
                                    rootPath={rootPath}
                                    workspaceRoots={workspaceRoots}
                                    onClose={() => setShowSidebar(false)}
                                    onSelectMatch={onOpenSearchMatch}
                                />
                            )}
                            {activeSidebarTab === 'git' && (
                                <SourceControlSidebar
                                    rootPath={rootPath}
                                    workspaceRoots={workspaceRoots}
                                    branchName={gitBranch}
                                    onClose={() => setShowSidebar(false)}
                                    onOpenDiff={onOpenDiff}
                                    onOpenFile={onOpenSourceControlFile}
                                    onBranchChange={onBranchChange}
                                    onOpenGitGraph={onOpenGitGraph}
                                />
                            )}
                            {activeSidebarTab === 'debug' && (
                                <DebugSidebar
                                    workspaceRoots={workspaceRoots}
                                    activeFile={effectiveActiveFile}
                                    debugStatus={debugStatus}
                                    configs={debugConfigs}
                                    selectedConfigId={selectedDebugConfigId}
                                    onSelectConfigId={onSelectDebugConfigId}
                                    onRefreshConfigs={() => void onRefreshDebugConfigs()}
                                    onStartDebug={(cfg) => void onStartDebug(cfg)}
                                    onStopDebug={() => void onStopDebug()}
                                    onRestartDebug={() => void onRestartDebug()}
                                    onContinueDebug={() => void onContinueDebug()}
                                    onPauseDebug={() => void onPauseDebug()}
                                    onStepOver={() => void onStepOver()}
                                    onStepInto={() => void onStepInto()}
                                    onStepOut={() => void onStepOut()}
                                    onOpenLaunchJson={() => void onOpenLaunchJson()}
                                    stackFrames={debugStackFrames}
                                    activeFrameId={activeDebugFrameId}
                                    onSelectFrame={onSelectDebugFrame}
                                    breakpoints={breakpoints}
                                    onToggleBreakpointEnabled={onToggleBreakpointEnabled}
                                    onRemoveBreakpoint={onRemoveBreakpoint}
                                    onClearBreakpoints={onClearBreakpoints}
                                    onJumpToFile={(fp, ln, col) => void onOpenSearchMatch(fp, ln, col)}
                                    onClose={() => setShowSidebar(false)}
                                />
                            )}
                            {activeSidebarTab === 'testing' && (
                                <TestingSidebar
                                    workspaceRoots={workspaceRoots}
                                    suites={testSuites}
                                    resultsById={testResultsById}
                                    isRunning={testRunning}
                                    discovering={testDiscovering}
                                    outputLogs={testOutputLogs}
                                    runSummary={testRunSummary}
                                    onRefresh={() => void onDiscoverTests()}
                                    onRunAll={(rp) => void onRunAllTests(rp)}
                                    onRunSuite={(s) => void onRunTestSuite(s)}
                                    onRunTest={(t) => void onRunSingleTest(t)}
                                    onDebugTest={(t) => void onDebugTest(t)}
                                    onStop={() => void onStopTests()}
                                    onClearOutput={() => setTestOutputLogs([])}
                                    onJumpToTest={(fp, ln) => void onOpenSearchMatch(fp, ln, 1)}
                                    onAskAgentToFix={onAskAgentToFixTest}
                                    onClose={() => setShowSidebar(false)}
                                />
                            )}
                            {activeSidebarTab === 'extensions' && (
                                <div className="w-full h-full bg-[#fafbfe] dark:bg-[#141320] overflow-hidden">
                                    <ExtensionsPanel
                                        rootPath={rootPath}
                                        onExtensionStateChanged={onRefreshExtensions}
                                        onOpenGitGraph={onOpenGitGraph}
                                        treeViews={extensionHost.treeViews}
                                        webviews={extensionHost.webviews}
                                        outputChannels={extensionHost.outputChannels}
                                        onSelectWebview={extensionHost.setActiveWebviewId}
                                        onSelectOutputChannel={extensionHost.setActiveOutputChannelId}
                                        onExecuteCommand={(cmd) => void extensionHost.executeExtensionCommand(cmd)}
                                    />
                                </div>
                            )}
                        </Suspense>
                    )}
                </div>
            )}

            {showSidebar && (
                <div
                    onMouseDown={handleMouseDownSidebar}
                    className="group relative w-[6px] -mx-[3px] shrink-0 flex items-stretch justify-center cursor-col-resize z-30 select-none"
                    title="Drag to resize sidebar"
                >
                    <div
                        className={`w-[2px] h-full transition-colors duration-150 ${
                            isDraggingSidebar
                                ? 'bg-[var(--brand)]'
                                : 'bg-transparent group-hover:bg-[var(--brand)]/75'
                        }`}
                    />
                </div>
            )}
        </>
    );
};
