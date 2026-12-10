import React, { Suspense } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import * as monaco from 'monaco-editor';

import { ExtensionHostOverlay } from './ExtensionHostOverlay';
import type { SettingsTabId } from '../Settings/UnifiedSettingsModal';
import type { QuickFileItem, PaletteCommand } from './QuickOpenModal';
import type { NewProjectConfig } from './NewProjectModal';
import type { ManagedAgentRun } from './AgentManagerModal';
import type { ArtifactRecord, DetectedTask } from '../../types/electron';
import type { PatchEntry } from './editor-core/types';
import type {
    AgentEngineMode,
    ModelOption,
    ProviderSettingsConfig,
} from './codeAgentTypes';
import type { AcpAgentEntry } from '../../types/electron';
import type { ThemeMode } from '../../theme/tokens';
import type { OpenFile } from './sessionPersistence';
import { useExtensionHost } from './useExtensionHost';
import { buildApprovedPlanPrompt } from './artifactHelpers';
import { isSamePath } from './workspaceTreeHelpers';
import { getLanguageForFile } from '../../lib/languageMap';
import { safeCopyToClipboard } from '../../lib/clipboard';
import { backendUrl } from '../../lib/backendUrl';
import { api } from '../../lib/api';

const SettingsModal = React.lazy(() => import('./SettingsModal').then((m) => ({ default: m.SettingsModal })));
const TaskRunnerModal = React.lazy(() => import('./TaskRunnerModal').then((m) => ({ default: m.TaskRunnerModal })));
const WorkspaceDiagnosticsModal = React.lazy(() =>
    import('./WorkspaceDiagnosticsModal').then((m) => ({ default: m.WorkspaceDiagnosticsModal }))
);
const ArtifactViewerModal = React.lazy(() =>
    import('./ArtifactViewerModal').then((m) => ({ default: m.ArtifactViewerModal }))
);
const AgentManagerModal = React.lazy(() =>
    import('./AgentManagerModal').then((m) => ({ default: m.AgentManagerModal }))
);
const DiffPreview = React.lazy(() => import('./DiffPreview').then((m) => ({ default: m.DiffPreview })));
const QuickOpenModal = React.lazy(() => import('./QuickOpenModal').then((m) => ({ default: m.QuickOpenModal })));
const UnsavedChangesModal = React.lazy(() =>
    import('./UnsavedChangesModal').then((m) => ({ default: m.UnsavedChangesModal }))
);
const LanguageSelectorModal = React.lazy(() =>
    import('./LanguageSelectorModal').then((m) => ({ default: m.LanguageSelectorModal }))
);
const NewProjectModal = React.lazy(() => import('./NewProjectModal').then((m) => ({ default: m.NewProjectModal })));
const NewFileModal = React.lazy(() => import('./NewFileModal').then((m) => ({ default: m.NewFileModal })));

export interface CodeEditorModalsProps {
    rootPath: string | null;
    themeMode: ThemeMode;
    setThemeMode: (mode: ThemeMode) => void;
    fontSize: number;
    setFontSize: (size: number) => void;
    tabSize: number;
    setTabSize: (size: number) => void;
    minimap: boolean;
    setMinimap: (val: boolean) => void;
    askBeforeEditing: boolean;
    setAskBeforeEditing: (val: boolean) => void;
    agentEngine: AgentEngineMode;
    setAgentEngine: (engine: AgentEngineMode) => void;
    providerSettings: ProviderSettingsConfig;
    setProviderSettings: (settings: ProviderSettingsConfig) => void;
    refreshContextAndProtocols: () => Promise<void>;

    diffPreviewOpen: boolean;
    setDiffPreviewOpen: (open: boolean) => void;
    pendingPatches: PatchEntry[];
    handleRejectPatch: () => void;
    handleUndoChanges: () => Promise<void>;
    handleApplyPatchSet: (ids: string[]) => Promise<void>;
    handleKeepChanges: () => Promise<void>;
    handleApplySinglePatch: (filePath: string) => Promise<void>;
    handleAcceptSingleFile: (filePath: string) => Promise<void>;
    handleExecuteAgentPrompt: (prompt: string, opts?: { bypassPlanGate?: boolean }) => Promise<void>;

    showArtifactViewer: boolean;
    setShowArtifactViewer: (open: boolean) => void;
    artifacts: ArtifactRecord[];
    activeArtifactId: string | null;
    setActiveArtifactId: (id: string | null) => void;
    activeSessionId: string;
    refreshArtifacts: () => Promise<void>;

    showAgentManager: boolean;
    setShowAgentManager: (open: boolean) => void;
    managedAgents: ManagedAgentRun[];
    setManagedAgents: React.Dispatch<React.SetStateAction<ManagedAgentRun[]>>;
    updateManagedAgent: (runId: string, updater: (r: ManagedAgentRun) => ManagedAgentRun) => void;
    workerCancelMapRef: React.MutableRefObject<Map<string, () => void>>;
    discoveredModels: ModelOption[];
    acpAgents: AcpAgentEntry[];
    handleSpawnParallelSubagent: any;
    managerBanner: { runId: string; text: string; needsApproval?: boolean } | null;
    setManagerBanner: (val: { runId: string; text: string; needsApproval?: boolean } | null) => void;
    handleOpenOrCreateProject: (folderPath: string) => Promise<void>;

    schedulerAlert: { taskId: string; text: string } | null;
    setSchedulerAlert: (val: { taskId: string; text: string } | null) => void;

    showSettingsModal: boolean;
    setShowSettingsModal: (open: boolean) => void;
    settingsInitialTab?: SettingsTabId;
    openSettingsTab: (tab?: SettingsTabId) => void;

    quickOpenState: { isOpen: boolean; mode: 'files' | 'commands' };
    setQuickOpenState: React.Dispatch<React.SetStateAction<{ isOpen: boolean; mode: 'files' | 'commands' }>>;
    workspaceFiles: QuickFileItem[];
    paletteCommands: PaletteCommand[];
    openFiles: OpenFile[];
    setOpenFiles: React.Dispatch<React.SetStateAction<OpenFile[]>>;
    activeFile: string | null;
    setActiveFile: (path: string | null) => void;
    handleOpenFile: (node: { name: string; path: string; type?: 'file' | 'folder' }) => void;

    closingTabPrompt: { isOpen: boolean; tab: OpenFile | null };
    setClosingTabPrompt: (val: { isOpen: boolean; tab: OpenFile | null }) => void;
    handleConfirmSaveAndClose: () => Promise<void>;
    handleConfirmDiscardAndClose: () => void;

    isLanguageModalOpen: boolean;
    setIsLanguageModalOpen: (open: boolean) => void;
    editorRef: React.MutableRefObject<monaco.editor.IStandaloneCodeEditor | null>;

    tabContextMenu: { x: number; y: number; tabPath: string } | null;
    setTabContextMenu: (val: { x: number; y: number; tabPath: string } | null) => void;
    handleSplitEditorRight: (explicitPath?: string | null) => void;
    handleSplitEditorDown?: (explicitPath?: string | null) => void;
    handlePopOutTab?: (tabPath: string) => void;
    handleRequestCloseTab: (path: string) => void;
    handleCloseOtherTabs: (keepPath: string) => void;
    handleCloseTabsToRight: (targetPath: string) => void;
    handleCloseAllTabs: () => void;

    showTaskRunnerModal: boolean;
    setShowTaskRunnerModal: (open: boolean) => void;
    detectedTasks: DetectedTask[];
    handleRunTask: (task: DetectedTask) => void;

    showDiagnosticsModal: boolean;
    setShowDiagnosticsModal: (open: boolean) => void;

    showNewProjectModal: boolean;
    setShowNewProjectModal: (open: boolean) => void;
    handleConfirmCreateProject: (config: NewProjectConfig) => Promise<void>;

    showNewFileModal: boolean;
    setShowNewFileModal: (open: boolean) => void;
    newFileTargetDir: string | null;
    handleConfirmCreateFile: (fileName: string, language: string, targetDir?: string | null) => Promise<void>;

    extensionHost: ReturnType<typeof useExtensionHost>;
}

export const CodeEditorModals: React.FC<CodeEditorModalsProps> = ({
    rootPath,
    themeMode,
    setThemeMode,
    fontSize,
    setFontSize,
    tabSize,
    setTabSize,
    minimap,
    setMinimap,
    askBeforeEditing,
    setAskBeforeEditing,
    agentEngine,
    setAgentEngine,
    providerSettings,
    setProviderSettings,
    refreshContextAndProtocols,
    diffPreviewOpen,
    setDiffPreviewOpen,
    pendingPatches,
    handleRejectPatch,
    handleUndoChanges,
    handleApplyPatchSet,
    handleKeepChanges,
    handleApplySinglePatch,
    handleAcceptSingleFile,
    handleExecuteAgentPrompt,
    showArtifactViewer,
    setShowArtifactViewer,
    artifacts,
    activeArtifactId,
    setActiveArtifactId,
    activeSessionId,
    refreshArtifacts,
    showAgentManager,
    setShowAgentManager,
    managedAgents,
    setManagedAgents,
    updateManagedAgent,
    workerCancelMapRef,
    discoveredModels,
    acpAgents,
    handleSpawnParallelSubagent,
    managerBanner,
    setManagerBanner,
    handleOpenOrCreateProject,
    schedulerAlert,
    setSchedulerAlert,
    showSettingsModal,
    setShowSettingsModal,
    settingsInitialTab,
    openSettingsTab,
    quickOpenState,
    setQuickOpenState,
    workspaceFiles,
    paletteCommands,
    openFiles,
    setOpenFiles,
    activeFile,
    setActiveFile,
    handleOpenFile,
    closingTabPrompt,
    setClosingTabPrompt,
    handleConfirmSaveAndClose,
    handleConfirmDiscardAndClose,
    isLanguageModalOpen,
    setIsLanguageModalOpen,
    editorRef,
    tabContextMenu,
    setTabContextMenu,
    handleSplitEditorRight,
    handleSplitEditorDown,
    handlePopOutTab,
    handleRequestCloseTab,
    handleCloseOtherTabs,
    handleCloseTabsToRight,
    handleCloseAllTabs,
    showTaskRunnerModal,
    setShowTaskRunnerModal,
    detectedTasks,
    handleRunTask,
    showDiagnosticsModal,
    setShowDiagnosticsModal,
    showNewProjectModal,
    setShowNewProjectModal,
    handleConfirmCreateProject,
    showNewFileModal,
    setShowNewFileModal,
    newFileTargetDir,
    handleConfirmCreateFile,
    extensionHost,
}) => {
    return (
        <>
            {diffPreviewOpen && (
                <Suspense fallback={null}>
                    <DiffPreview
                        open={diffPreviewOpen}
                        patches={pendingPatches.map(p => ({ filePath: p.filePath, diff: p.unifiedDiff, proposalId: p.proposalId, isNewFile: p.isNewFile }))}
                        onClose={() => setDiffPreviewOpen(false)}
                        onReject={() => {
                            if (pendingPatches.some(p => p.proposalId)) {
                                handleRejectPatch();
                            } else {
                                void handleUndoChanges();
                            }
                        }}
                        onApply={(ids) => {
                            if (ids.length > 0) {
                                handleApplyPatchSet(ids);
                            } else {
                                void handleKeepChanges();
                            }
                        }}
                        onApplyOne={(fp) => {
                            const p = pendingPatches.find(x => isSamePath(x.filePath, fp));
                            if (p?.proposalId) {
                                void handleApplySinglePatch(fp);
                            } else {
                                void handleAcceptSingleFile(fp);
                            }
                        }}
                        onSendFeedback={(feedbackPrompt) => {
                            void handleExecuteAgentPrompt(feedbackPrompt, { bypassPlanGate: true });
                        }}
                    />
                </Suspense>
            )}

            {showArtifactViewer && (
                <Suspense fallback={null}>
                    <ArtifactViewerModal
                        open={showArtifactViewer}
                        onClose={() => setShowArtifactViewer(false)}
                        darkMode={themeMode === 'dark'}
                        artifacts={artifacts}
                        activeArtifactId={activeArtifactId}
                        activeSessionId={activeSessionId}
                        onSelectArtifact={(id) => setActiveArtifactId(id)}
                        onAddComment={async ({ artifactId, targetLabel, filePath, lineStart, quote, text }) => {
                            const artApi = (window.electronAPI || window.api)?.artifacts;
                            if (!artApi?.addComment) return;
                            await artApi.addComment({
                                artifactId,
                                workspaceRoot: rootPath || null,
                                targetLabel,
                                filePath,
                                lineStart,
                                quote,
                                text,
                                author: 'user',
                            });
                            await refreshArtifacts();
                        }}
                        onResolveComment={async (artifactId, commentId, status) => {
                            const artApi = (window.electronAPI || window.api)?.artifacts;
                            if (!artApi?.resolveComment) return;
                            await artApi.resolveComment({
                                artifactId,
                                commentId,
                                status,
                                workspaceRoot: rootPath || null,
                            });
                            await refreshArtifacts();
                        }}
                        onDeleteComment={async (artifactId, commentId) => {
                            const artApi = (window.electronAPI || window.api)?.artifacts;
                            if (!artApi?.deleteComment) return;
                            await artApi.deleteComment({
                                artifactId,
                                commentId,
                                workspaceRoot: rootPath || null,
                            });
                            await refreshArtifacts();
                        }}
                        onDeleteArtifact={async (artifactId) => {
                            const artApi = (window.electronAPI || window.api)?.artifacts;
                            if (!artApi?.delete) return;
                            await artApi.delete({ id: artifactId, workspaceRoot: rootPath || null });
                            if (activeArtifactId === artifactId) setActiveArtifactId(null);
                            await refreshArtifacts();
                        }}
                        onSendFeedback={async (artifact, formattedFeedback) => {
                            const artApi = (window.electronAPI || window.api)?.artifacts;
                            if (artApi?.resolveAllOpenComments) {
                                await artApi.resolveAllOpenComments({
                                    artifactId: artifact.id,
                                    workspaceRoot: rootPath || null,
                                });
                            }
                            if (artifact.kind === 'plan' && artApi?.setStatus) {
                                await artApi.setStatus({
                                    id: artifact.id,
                                    status: 'changes_requested',
                                    workspaceRoot: rootPath || null,
                                });
                            }
                            setShowArtifactViewer(false);
                            await refreshArtifacts();
                            await handleExecuteAgentPrompt(formattedFeedback, {
                                bypassPlanGate: artifact.kind !== 'plan',
                            });
                        }}
                        onApprovePlanArtifact={async (artifact) => {
                            const artApi = (window.electronAPI || window.api)?.artifacts;
                            const execPrompt = buildApprovedPlanPrompt(
                                String(artifact.metadata?.originalPrompt || ''),
                                artifact
                            );
                            if (artApi?.setStatus) {
                                await artApi.setStatus({
                                    id: artifact.id,
                                    status: 'approved',
                                    workspaceRoot: rootPath || null,
                                });
                            }
                            if (artApi?.resolveAllOpenComments) {
                                await artApi.resolveAllOpenComments({
                                    artifactId: artifact.id,
                                    workspaceRoot: rootPath || null,
                                });
                            }
                            setShowArtifactViewer(false);
                            await refreshArtifacts();
                            await handleExecuteAgentPrompt(execPrompt, { bypassPlanGate: true });
                        }}
                    />
                </Suspense>
            )}

            {showAgentManager && (
                <Suspense fallback={null}>
                    <AgentManagerModal
                        open={showAgentManager}
                        onClose={() => setShowAgentManager(false)}
                        darkMode={themeMode === 'dark'}
                        runs={managedAgents}
                        workspaceRoot={rootPath}
                        availableModels={discoveredModels}
                        acpAgents={acpAgents}
                        onSpawnSubagent={handleSpawnParallelSubagent}
                        onStopRun={(runId) => {
                            workerCancelMapRef.current.get(runId)?.();
                            updateManagedAgent(runId, (r) => ({ ...r, status: 'stopped', currentStep: 'Stopped by user.', endedAt: Date.now() }));
                        }}
                        onApprovePermission={async (runId, approvalId, decision) => {
                            const runObj = managedAgents.find((r) => r.id === runId);
                            updateManagedAgent(runId, (r) => ({ ...r, status: 'running', pendingApproval: null }));
                            if (runObj?.engine === 'opencode') {
                                const mapped = decision === 'always' ? 'auto_approve' : decision === 'allow' ? 'approved' : 'denied';
                                await (window.electronAPI?.opencode || window.api?.opencode)?.permissionDecision?.(approvalId, mapped);
                            } else if (runObj?.engine.startsWith('acp:')) {
                                const mapped = decision === 'always' ? 'auto_approve' : decision === 'allow' ? 'approved' : 'denied';
                                await (window.electronAPI?.acp || window.api?.acp)?.permissionDecision?.({ approvalId, decision: mapped });
                            } else {
                                await fetch(backendUrl('/api/coding/command-decision'), {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({ approval_id: approvalId, decision }),
                                });
                            }
                            setManagerBanner(null);
                        }}
                        onInspectWorktreeDiff={async (run) => {
                            const gitApi = window.electronAPI?.git || api?.git;
                            if (!rootPath || !run.worktreePath || !gitApi?.worktreeDiff) return '';
                            const res = await gitApi.worktreeDiff({
                                rootPath,
                                worktreePath: run.worktreePath,
                                branch: run.worktreeBranch,
                                baseBranch: run.baseBranch,
                            });
                            return res?.diff || '';
                        }}
                        onMergeWorktree={async (run) => {
                            const gitApi = window.electronAPI?.git || api?.git;
                            if (!rootPath || !run.worktreeBranch || !gitApi?.worktreeMerge) {
                                return { ok: false, error: 'Missing branch metadata' };
                            }
                            const res = await gitApi.worktreeMerge({
                                rootPath,
                                worktreePath: run.worktreePath,
                                branch: run.worktreeBranch,
                            });
                            return { ok: Boolean(res?.success), error: res?.error };
                        }}
                        onCreatePullRequest={async (run) => {
                            const gitApi = window.electronAPI?.git || api?.git;
                            if (!rootPath || !run.worktreeBranch || !gitApi?.createPullRequest) {
                                return { ok: false, error: 'Git remote/branch unavailable for PR creation.' };
                            }
                            const res = await gitApi.createPullRequest({
                                rootPath,
                                worktreePath: run.worktreePath,
                                branch: run.worktreeBranch,
                                baseBranch: run.baseBranch,
                                title: `Shilpi: ${run.title}`,
                                body: run.summary || run.instruction,
                            });
                            return {
                                ok: Boolean(res?.success),
                                url: res?.url,
                                message: res?.message,
                                error: res?.error,
                            };
                        }}
                        onDiscardWorktree={async (run) => {
                            const gitApi = window.electronAPI?.git || api?.git;
                            if (rootPath && run.worktreePath && gitApi?.worktreeRemove) {
                                await gitApi.worktreeRemove({
                                    rootPath,
                                    worktreePath: run.worktreePath,
                                    branch: run.worktreeBranch,
                                    deleteBranch: true,
                                });
                            }
                            setManagedAgents((prev) => prev.filter((r) => r.id !== run.id));
                        }}
                        onOpenFolder={(folderPath) => {
                            void handleOpenOrCreateProject(folderPath);
                            setShowAgentManager(false);
                        }}
                    />
                </Suspense>
            )}

            {managerBanner && !showAgentManager && (
                <div className="fixed bottom-10 right-4 z-[99990] max-w-sm rounded-xl border border-[#7c5cff]/40 bg-white/95 dark:bg-[#191826]/95 backdrop-blur-md shadow-xl px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                    <span className="text-[#16151f] dark:text-[#f3f2f8] truncate">{managerBanner.text}</span>
                    <div className="flex items-center gap-1.5 shrink-0">
                        <button
                            type="button"
                            onClick={() => {
                                setShowAgentManager(true);
                                setManagerBanner(null);
                            }}
                            className="px-2 py-0.5 rounded-md bg-[#5838d6] text-white text-[11px] font-medium"
                        >
                            Open
                        </button>
                        <button
                            type="button"
                            onClick={() => setManagerBanner(null)}
                            className="p-0.5 text-[#6d6b80] hover:text-[#16151f] dark:hover:text-white"
                        >
                            <X size={12} />
                        </button>
                    </div>
                </div>
            )}

            {schedulerAlert && (
                <div className="fixed bottom-10 left-16 z-[99990] max-w-md rounded-xl border border-rose-500/45 bg-white/95 dark:bg-[#191826]/95 backdrop-blur-md shadow-xl px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                    <span className="text-rose-700 dark:text-rose-300 truncate">{schedulerAlert.text}</span>
                    <div className="flex items-center gap-1.5 shrink-0">
                        <button
                            type="button"
                            onClick={() => {
                                openSettingsTab('automation');
                                setSchedulerAlert(null);
                            }}
                            className="px-2 py-0.5 rounded-md bg-rose-600 text-white text-[11px] font-medium"
                        >
                            Inspect
                        </button>
                        <button
                            type="button"
                            onClick={() => setSchedulerAlert(null)}
                            className="p-0.5 text-[#6d6b80] hover:text-[#16151f] dark:hover:text-white"
                        >
                            <X size={12} />
                        </button>
                    </div>
                </div>
            )}

            {showSettingsModal && (
                <Suspense fallback={null}>
                    <SettingsModal
                        open={showSettingsModal}
                        onClose={() => setShowSettingsModal(false)}
                        initialTab={settingsInitialTab}
                        workspaceRoot={rootPath}
                        themeMode={themeMode}
                        onSelectTheme={setThemeMode}
                        fontSize={fontSize}
                        onChangeFontSize={setFontSize}
                        tabSize={tabSize}
                        onChangeTabSize={setTabSize}
                        minimap={minimap}
                        onToggleMinimap={() => setMinimap(!minimap)}
                        askBeforeEditing={askBeforeEditing}
                        onToggleAskBeforeEditing={() => setAskBeforeEditing(!askBeforeEditing)}
                        agentEngine={agentEngine}
                        onChangeAgentEngine={setAgentEngine}
                        providerSettings={providerSettings}
                        onChangeProviderSettings={setProviderSettings}
                        onProtocolsOrContextChanged={() => {
                            void refreshContextAndProtocols();
                        }}
                    />
                </Suspense>
            )}

            {quickOpenState.isOpen && (
                <Suspense fallback={null}>
                    <QuickOpenModal
                        isOpen={quickOpenState.isOpen}
                        mode={quickOpenState.mode}
                        files={workspaceFiles}
                        commands={paletteCommands}
                        onClose={() => setQuickOpenState(prev => ({ ...prev, isOpen: false }))}
                        onSelectFile={(filePath) => {
                            const found = openFiles.find(f => f.path === filePath);
                            if (found) {
                                setActiveFile(filePath);
                            } else {
                                handleOpenFile({ name: filePath.split(/[\\/]/).pop() || '', path: filePath, type: 'file' });
                            }
                        }}
                    />
                </Suspense>
            )}

            {closingTabPrompt.isOpen && (
                <Suspense fallback={null}>
                    <UnsavedChangesModal
                        isOpen={closingTabPrompt.isOpen}
                        fileName={closingTabPrompt.tab?.name || ''}
                        onSave={handleConfirmSaveAndClose}
                        onDiscard={handleConfirmDiscardAndClose}
                        onCancel={() => setClosingTabPrompt({ isOpen: false, tab: null })}
                    />
                </Suspense>
            )}

            {isLanguageModalOpen && (
                <Suspense fallback={null}>
                    <LanguageSelectorModal
                        isOpen={isLanguageModalOpen}
                        currentLanguage={activeFile ? getLanguageForFile(activeFile) : 'plaintext'}
                        onSelectLanguage={(langId) => {
                            if (activeFile) {
                                if (editorRef.current) {
                                    const model = editorRef.current.getModel();
                                    if (model) monaco.editor.setModelLanguage(model, langId);
                                }
                                setOpenFiles(prev => prev.map(f => f.path === activeFile ? { ...f, language: langId } : f));
                            }
                        }}
                        onClose={() => setIsLanguageModalOpen(false)}
                    />
                </Suspense>
            )}

            {tabContextMenu && (typeof document !== 'undefined' ? createPortal(
                <div
                    style={{
                        position: 'fixed',
                        left: `${tabContextMenu.x}px`,
                        top: `${tabContextMenu.y}px`,
                        zIndex: 99999
                    }}
                    className="w-48 py-1.5 rounded-xl bg-white/95 dark:bg-[var(--surface)]/95 backdrop-blur-xl border border-[rgba(22,21,40,0.12)] dark:border-[rgba(255,255,255,0.12)] shadow-2xl text-[12px] text-[var(--ink)] dark:text-[var(--surface-2)] animate-in fade-in zoom-in-95 duration-100"
                    onClick={(e) => e.stopPropagation()}
                >
                    <button
                        onClick={() => {
                            handleSplitEditorRight(tabContextMenu.tabPath);
                            setTabContextMenu(null);
                        }}
                        className="w-full px-3 py-1.5 text-left hover:bg-[var(--brand)]/10 hover:text-[var(--brand)] transition-colors"
                    >
                        Split Right
                    </button>
                    {handleSplitEditorDown && (
                        <button
                            onClick={() => {
                                handleSplitEditorDown(tabContextMenu.tabPath);
                                setTabContextMenu(null);
                            }}
                            className="w-full px-3 py-1.5 text-left hover:bg-[var(--brand)]/10 hover:text-[var(--brand)] transition-colors"
                        >
                            Split Down
                        </button>
                    )}
                    {handlePopOutTab && (
                        <button
                            onClick={() => {
                                handlePopOutTab(tabContextMenu.tabPath);
                                setTabContextMenu(null);
                            }}
                            className="w-full px-3 py-1.5 text-left hover:bg-[var(--brand)]/10 hover:text-[var(--brand)] transition-colors"
                        >
                            Pop Out to New Window
                        </button>
                    )}
                    <div className="my-1 border-t border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)]" />
                    <button
                        onClick={() => {
                            handleRequestCloseTab(tabContextMenu.tabPath);
                            setTabContextMenu(null);
                        }}
                        className="w-full px-3 py-1.5 text-left hover:bg-[var(--brand)]/10 hover:text-[var(--brand)] transition-colors"
                    >
                        Close Tab
                    </button>
                    <button
                        onClick={() => {
                            handleCloseOtherTabs(tabContextMenu.tabPath);
                            setTabContextMenu(null);
                        }}
                        className="w-full px-3 py-1.5 text-left hover:bg-[var(--brand)]/10 hover:text-[var(--brand)] transition-colors"
                    >
                        Close Others
                    </button>
                    <button
                        onClick={() => {
                            handleCloseTabsToRight(tabContextMenu.tabPath);
                            setTabContextMenu(null);
                        }}
                        className="w-full px-3 py-1.5 text-left hover:bg-[var(--brand)]/10 hover:text-[var(--brand)] transition-colors"
                    >
                        Close to the Right
                    </button>
                    <button
                        onClick={() => {
                            handleCloseAllTabs();
                            setTabContextMenu(null);
                        }}
                        className="w-full px-3 py-1.5 text-left hover:bg-[var(--brand)]/10 hover:text-[var(--brand)] transition-colors"
                    >
                        Close All
                    </button>
                    <div className="my-1 border-t border-[rgba(22,21,40,0.06)] dark:border-[rgba(255,255,255,0.06)]" />
                    <button
                        onClick={() => {
                            void safeCopyToClipboard(tabContextMenu.tabPath);
                            setTabContextMenu(null);
                        }}
                        className="w-full px-3 py-1.5 text-left hover:bg-black/[0.04] transition-colors"
                    >
                        Copy Path
                    </button>
                </div>,
                document.body
            ) : null)}

            {showTaskRunnerModal && (
                <Suspense fallback={null}>
                    <TaskRunnerModal
                        open={showTaskRunnerModal}
                        tasks={detectedTasks}
                        onClose={() => setShowTaskRunnerModal(false)}
                        onRunTask={handleRunTask}
                    />
                </Suspense>
            )}

            {showDiagnosticsModal && (
                <Suspense fallback={null}>
                    <WorkspaceDiagnosticsModal
                        open={showDiagnosticsModal}
                        onClose={() => setShowDiagnosticsModal(false)}
                        currentRoot={rootPath}
                    />
                </Suspense>
            )}

            {showNewProjectModal && (
                <Suspense fallback={null}>
                    <NewProjectModal
                        isOpen={showNewProjectModal}
                        onClose={() => setShowNewProjectModal(false)}
                        defaultLocation={rootPath ? (rootPath.includes('\\') ? rootPath.substring(0, rootPath.lastIndexOf('\\')) : rootPath.substring(0, rootPath.lastIndexOf('/'))) : 'D:\\All Projects'}
                        onCreateProject={handleConfirmCreateProject}
                    />
                </Suspense>
            )}

            {showNewFileModal && (
                <Suspense fallback={null}>
                    <NewFileModal
                        isOpen={showNewFileModal}
                        currentRootPath={rootPath}
                        targetDir={newFileTargetDir}
                        onClose={() => setShowNewFileModal(false)}
                        onCreateFile={handleConfirmCreateFile}
                    />
                </Suspense>
            )}

            <ExtensionHostOverlay
                notifications={extensionHost.notifications}
                onDismissNotification={extensionHost.dismissNotification}
                pendingUiPrompt={extensionHost.pendingUiPrompt}
                onResolveUiPrompt={(reqId, val) => void extensionHost.resolveUiPrompt(reqId, val)}
                webviews={extensionHost.webviews}
                activeWebviewId={extensionHost.activeWebviewId}
                onSelectWebview={extensionHost.setActiveWebviewId}
                onCloseWebview={extensionHost.closeWebview}
                outputChannels={extensionHost.outputChannels}
                activeOutputChannelId={extensionHost.activeOutputChannelId}
                onCloseOutput={() => extensionHost.setActiveOutputChannelId(null)}
            />
        </>
    );
};
