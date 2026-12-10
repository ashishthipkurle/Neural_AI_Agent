import type React from 'react';
import type { AgentChatSession, TimelineEntry } from './codeAgentTypes';
import type { CodeProjectPage } from './ProjectPagesTabBar';
import type { FileNode } from './workspaceTreeHelpers';
import type { OpenFile } from './sessionPersistence';
import {
    hydrateFilesAndPendingPatches,
    loadProjectChatSessions,
    saveProjectChatSessions,
    serializeOpenFileForStorage,
} from './sessionPersistence';
import { buildVirtualFileTree, isFileInProject, isSamePath } from './workspaceTreeHelpers';
import { safeRemove, safeSet } from '../../lib/safeStorage';
import { api } from '../../lib/api';

interface PendingPatchLike {
    id?: string;
    filePath: string;
    originalContent?: string;
    isNewFile?: boolean;
}

export interface UseProjectPagesControllerParams {
    projectPages: CodeProjectPage[];
    setProjectPages: React.Dispatch<React.SetStateAction<CodeProjectPage[]>>;
    activeProjectPageId: string;
    setActiveProjectPageId: React.Dispatch<React.SetStateAction<string>>;
    rootPath: string | null;
    setRootPath: React.Dispatch<React.SetStateAction<string | null>>;
    extraRoots: string[];
    setExtraRoots: React.Dispatch<React.SetStateAction<string[]>>;
    extraRootsRef: React.MutableRefObject<string[]>;
    rootHandleRef: React.MutableRefObject<FileSystemDirectoryHandle | null>;
    openFiles: OpenFile[];
    setOpenFiles: React.Dispatch<React.SetStateAction<OpenFile[]>>;
    openFilesRef: React.MutableRefObject<OpenFile[]>;
    activeFile: string | null;
    setActiveFile: React.Dispatch<React.SetStateAction<string | null>>;
    activeFileRef: React.MutableRefObject<string | null>;
    setFileTree: React.Dispatch<React.SetStateAction<FileNode[]>>;
    agentMessages: { role: 'user' | 'agent'; text: string }[];
    chatSessions: AgentChatSession[];
    setChatSessions: React.Dispatch<React.SetStateAction<AgentChatSession[]>>;
    activeSessionId: string;
    setActiveSessionId: React.Dispatch<React.SetStateAction<string>>;
    timeline: TimelineEntry[];
    setTimeline: React.Dispatch<React.SetStateAction<TimelineEntry[]>>;
    sidebarWidth: number;
    setSidebarWidth: React.Dispatch<React.SetStateAction<number>>;
    agentWidth: number;
    setAgentWidth: React.Dispatch<React.SetStateAction<number>>;
    terminalHeight: number;
    setTerminalHeight: React.Dispatch<React.SetStateAction<number>>;
    showSidebar: boolean;
    setShowSidebar: React.Dispatch<React.SetStateAction<boolean>>;
    showAgent: boolean;
    setShowAgent: React.Dispatch<React.SetStateAction<boolean>>;
    terminalOpen: boolean;
    setTerminalOpen: React.Dispatch<React.SetStateAction<boolean>>;
    setGitBranch: React.Dispatch<React.SetStateAction<string>>;
    setGitSyncCounts: React.Dispatch<React.SetStateAction<{ ahead: number; behind: number }>>;
    setGitChangeCount: React.Dispatch<React.SetStateAction<number>>;
    setIsGitDirty: React.Dispatch<React.SetStateAction<boolean>>;
    setPendingPatches: React.Dispatch<React.SetStateAction<any[]>>;
    pendingPatchesRef: React.MutableRefObject<any[]>;
    setChangedFiles: React.Dispatch<React.SetStateAction<Set<string>>>;
    changedFilesRef: React.MutableRefObject<Set<string>>;
    setAiChangedLinesByFile: React.Dispatch<React.SetStateAction<Record<string, number[]>>>;
    preEditSnapshotsRef: React.MutableRefObject<Map<string, { content: string; isNew: boolean }>>;
    isSwitchingProjectRef: React.MutableRefObject<boolean>;
    persistProjectPagesNow: (pagesToSave: CodeProjectPage[], activeIdOverride?: string) => void;
    loadProjectHistory: (projectPathOrId: string, projectInfo?: any) => void;
    saveProjectHistory: (projectPathOrId: string, messages: { role: 'user' | 'agent'; text: string }[]) => void;
    openProjectFolder: (
        folderPath: string,
        initialFiles?: OpenFile[],
        initialActiveFile?: string | null,
        initialExtraRoots?: string[]
    ) => Promise<void>;
}

const DEFAULT_TIMELINE_ENTRY: TimelineEntry = {
    id: 'init',
    role: 'assistant',
    timestamp: Date.now(),
    content: 'Shilpi initialized. Ready to plan, refactor, and build in your workspace.',
};

/**
 * Encapsulates workspace page switching, creation, folder opening, closing,
 * and renaming so CodeEditorView stays lean while preserving per-project isolation.
 */
export function useProjectPagesController(params: UseProjectPagesControllerParams) {
    const {
        projectPages,
        setProjectPages,
        activeProjectPageId,
        setActiveProjectPageId,
        rootPath,
        setRootPath,
        extraRoots,
        setExtraRoots,
        extraRootsRef,
        rootHandleRef,
        openFiles,
        setOpenFiles,
        openFilesRef,
        activeFile,
        setActiveFile,
        activeFileRef,
        setFileTree,
        agentMessages,
        chatSessions,
        setChatSessions,
        activeSessionId,
        setActiveSessionId,
        timeline,
        setTimeline,
        sidebarWidth,
        setSidebarWidth,
        agentWidth,
        setAgentWidth,
        terminalHeight,
        setTerminalHeight,
        showSidebar,
        setShowSidebar,
        showAgent,
        setShowAgent,
        terminalOpen,
        setTerminalOpen,
        setGitBranch,
        setGitSyncCounts,
        setGitChangeCount,
        setIsGitDirty,
        setPendingPatches,
        pendingPatchesRef,
        setChangedFiles,
        changedFilesRef,
        setAiChangedLinesByFile,
        preEditSnapshotsRef,
        isSwitchingProjectRef,
        persistProjectPagesNow,
        loadProjectHistory,
        saveProjectHistory,
        openProjectFolder,
    } = params;

    const resetGitIndicators = () => {
        setGitBranch('');
        setGitSyncCounts({ ahead: 0, behind: 0 });
        setGitChangeCount(0);
        setIsGitDirty(false);
    };

    const snapshotActivePageState = () => {
        if (!activeProjectPageId) return;
        const activeMeta = projectPages.find((p) => p.id === activeProjectPageId);
        saveProjectChatSessions(
            activeProjectPageId,
            chatSessions.map((s) => (s.id === activeSessionId ? { ...s, timeline, updatedAt: Date.now() } : s)),
            activeSessionId,
            rootPath,
            activeMeta?.name
        );
        setProjectPages((prev) =>
            prev.map((p) => {
                if (p.id !== activeProjectPageId) return p;
                const currentRoot = rootPath !== null ? rootPath : p.path;
                const validFiles = openFiles.filter((f) => isFileInProject(f.path, currentRoot, extraRoots));
                const validActive = activeFile && isFileInProject(activeFile, currentRoot, extraRoots) ? activeFile : null;
                const isGenericName = !p.name || p.name === 'Project' || /^Workspace \d+$/i.test(p.name);
                return {
                    ...p,
                    path: currentRoot,
                    extraRoots: extraRoots.length > 0 ? extraRoots : undefined,
                    name: currentRoot ? (isGenericName ? currentRoot.split(/[\\/]/).pop() || p.name : p.name) : p.name,
                    openFiles: validFiles.map((f) => serializeOpenFileForStorage(f, currentRoot)),
                    activeFile: validActive,
                    agentMessages: agentMessages.slice(-15),
                    sidebarWidth,
                    agentWidth,
                    terminalHeight,
                    showSidebar,
                    showAgent,
                    terminalOpen,
                    chatSessions,
                    activeSessionId,
                };
            })
        );
        if (rootPath) {
            saveProjectHistory(rootPath, agentMessages);
        } else {
            saveProjectHistory(activeProjectPageId, agentMessages);
        }
    };

    const handleSelectProjectPage = async (pageId: string) => {
        if (pageId === activeProjectPageId) return;
        const targetPage = projectPages.find((p) => p.id === pageId);
        if (!targetPage) return;

        isSwitchingProjectRef.current = true;
        try {
            snapshotActivePageState();

            setSidebarWidth(
                typeof targetPage.sidebarWidth === 'number' && targetPage.sidebarWidth > 0
                    ? Math.max(160, Math.min(600, targetPage.sidebarWidth))
                    : 260
            );
            setAgentWidth(
                typeof targetPage.agentWidth === 'number' && targetPage.agentWidth > 0
                    ? Math.max(240, Math.min(750, targetPage.agentWidth))
                    : 320
            );
            setTerminalHeight(
                typeof targetPage.terminalHeight === 'number' && targetPage.terminalHeight > 0
                    ? Math.max(100, Math.min(700, targetPage.terminalHeight))
                    : 320
            );
            setShowSidebar(typeof targetPage.showSidebar === 'boolean' ? targetPage.showSidebar : true);
            setShowAgent(typeof targetPage.showAgent === 'boolean' ? targetPage.showAgent : true);
            setTerminalOpen(typeof targetPage.terminalOpen === 'boolean' ? targetPage.terminalOpen : false);
            setActiveProjectPageId(pageId);

            const targetSessionData = loadProjectChatSessions(pageId, targetPage.path, targetPage.name);
            setChatSessions(targetSessionData.sessions);
            setActiveSessionId(targetSessionData.activeSessionId);
            const activeSess =
                targetSessionData.sessions.find((s) => s.id === targetSessionData.activeSessionId) ||
                targetSessionData.sessions[0];
            setTimeline(
                activeSess?.timeline && activeSess.timeline.length > 0
                    ? activeSess.timeline
                    : [{ ...DEFAULT_TIMELINE_ENTRY, timestamp: Date.now() }]
            );

            resetGitIndicators();

            const targetRoots = [targetPage.path, ...(targetPage.extraRoots || [])].filter(Boolean);
            const targetValidFiles = (targetPage.openFiles || [])
                .filter((f) => isFileInProject(f.path, targetRoots))
                .map((f) => ({ ...f, content: typeof f.content === 'string' ? f.content : '' })) as OpenFile[];
            const hydrated = hydrateFilesAndPendingPatches(
                targetValidFiles,
                targetSessionData.sessions,
                targetSessionData.activeSessionId,
                pageId,
                targetPage.path || null
            );
            const targetActive =
                targetPage.activeFile && isFileInProject(targetPage.activeFile, targetRoots)
                    ? targetPage.activeFile
                    : hydrated.files.length > 0
                      ? hydrated.files[0].path
                      : null;

            openFilesRef.current = hydrated.files;
            pendingPatchesRef.current = hydrated.patches;
            changedFilesRef.current = hydrated.changedSet;
            setOpenFiles(hydrated.files);
            setActiveFile(targetActive);
            setPendingPatches(hydrated.patches);
            setChangedFiles(hydrated.changedSet);
            setAiChangedLinesByFile(hydrated.changedLinesMap);
            preEditSnapshotsRef.current.clear();
            hydrated.patches.forEach((p: PendingPatchLike) => {
                preEditSnapshotsRef.current.set(p.filePath, {
                    content: p.originalContent || '',
                    isNew: !!p.isNewFile,
                });
            });

            if (targetPage.path) {
                await openProjectFolder(targetPage.path, hydrated.files, targetActive, targetPage.extraRoots);
            } else {
                setRootPath('');
                setExtraRoots([]);
                extraRootsRef.current = [];
                api.workspace?.setActiveRoot?.(null);
                setFileTree(buildVirtualFileTree(hydrated.files));
            }
        } finally {
            setTimeout(() => {
                isSwitchingProjectRef.current = false;
            }, 100);
        }
    };

    const handleOpenOrCreateProject = async (folderPath: string, initialExtraRoots?: string[], customName?: string) => {
        const cleanExtras = (initialExtraRoots || []).filter((r) => r && !isSamePath(r, folderPath));
        const existingPage = projectPages.find((p) => isSamePath(p.path, folderPath));
        if (existingPage) {
            if (cleanExtras.length > 0) {
                setProjectPages((prev) =>
                    prev.map((p) =>
                        p.id === existingPage.id ? { ...p, extraRoots: cleanExtras, name: customName || p.name } : p
                    )
                );
            }
            if (existingPage.id === activeProjectPageId) {
                await openProjectFolder(folderPath, openFilesRef.current, activeFileRef.current, cleanExtras);
                return;
            }
            await handleSelectProjectPage(existingPage.id);
            return;
        }

        snapshotActivePageState();

        setOpenFiles([]);
        setActiveFile(null);
        setFileTree([]);
        setRootPath(folderPath);
        setExtraRoots(cleanExtras);
        extraRootsRef.current = cleanExtras;
        resetGitIndicators();

        const folderName = customName || folderPath.split(/[\\/]/).pop() || 'Project';
        const newPageId = `proj-${Date.now()}`;
        const restored = loadProjectChatSessions(newPageId, folderPath, folderName);
        const activeSess = restored.sessions.find((s) => s.id === restored.activeSessionId) || restored.sessions[0];
        saveProjectChatSessions(newPageId, restored.sessions, restored.activeSessionId, folderPath, folderName);
        const newPage: CodeProjectPage = {
            id: newPageId,
            name: folderName,
            path: folderPath,
            ...(cleanExtras.length > 0 ? { extraRoots: cleanExtras } : {}),
            openFiles: [],
            activeFile: null,
            createdAt: Date.now(),
            sidebarWidth: 260,
            agentWidth: 320,
            terminalHeight: 320,
            showSidebar: true,
            showAgent: true,
            terminalOpen: false,
            chatSessions: restored.sessions,
            activeSessionId: restored.activeSessionId,
        };

        setSidebarWidth(260);
        setAgentWidth(320);
        setTerminalHeight(320);
        setShowSidebar(true);
        setShowAgent(true);
        setTerminalOpen(false);
        setChatSessions(restored.sessions);
        setActiveSessionId(restored.activeSessionId);
        setTimeline(
            activeSess?.timeline && activeSess.timeline.length > 0
                ? activeSess.timeline
                : [{ ...DEFAULT_TIMELINE_ENTRY, timestamp: Date.now() }]
        );

        setProjectPages((prev) => {
            const updated = [...prev, newPage];
            persistProjectPagesNow(updated, newPageId);
            return updated;
        });
        setActiveProjectPageId(newPageId);
        await openProjectFolder(folderPath, [], null, cleanExtras);
    };

    const handleCreatePageFromFolder = async () => {
        try {
            if (window.electronAPI?.fs) {
                const folderPath = await window.electronAPI.fs.openFolder();
                if (folderPath) {
                    await handleOpenOrCreateProject(folderPath);
                }
            } else {
                // @ts-ignore
                const dirHandle: FileSystemDirectoryHandle = await window.showDirectoryPicker();
                if (dirHandle) {
                    rootHandleRef.current = dirHandle;
                    await handleOpenOrCreateProject(dirHandle.name);
                }
            }
        } catch (err) {
            console.error('Failed to open folder:', err);
        }
    };

    const handleCreateBlankPage = () => {
        snapshotActivePageState();

        setOpenFiles([]);
        setActiveFile(null);
        setRootPath('');
        setExtraRoots([]);
        extraRootsRef.current = [];
        api.workspace?.setActiveRoot?.(null);
        setFileTree([]);
        resetGitIndicators();

        const pageNum = projectPages.length + 1;
        const workspaceName = `Workspace ${pageNum}`;
        const newPageId = `proj-${Date.now()}`;
        const restored = loadProjectChatSessions(newPageId, null, workspaceName);
        const activeSess = restored.sessions.find((s) => s.id === restored.activeSessionId) || restored.sessions[0];
        saveProjectChatSessions(newPageId, restored.sessions, restored.activeSessionId, null, workspaceName);
        const newPage: CodeProjectPage = {
            id: newPageId,
            name: workspaceName,
            path: '',
            openFiles: [],
            activeFile: null,
            createdAt: Date.now(),
            sidebarWidth: 260,
            agentWidth: 320,
            terminalHeight: 320,
            showSidebar: true,
            showAgent: true,
            terminalOpen: false,
            chatSessions: restored.sessions,
            activeSessionId: restored.activeSessionId,
        };

        setSidebarWidth(260);
        setAgentWidth(320);
        setTerminalHeight(320);
        setShowSidebar(true);
        setShowAgent(true);
        setTerminalOpen(false);
        setChatSessions(restored.sessions);
        setActiveSessionId(restored.activeSessionId);
        setTimeline(
            activeSess?.timeline && activeSess.timeline.length > 0
                ? activeSess.timeline
                : [{ ...DEFAULT_TIMELINE_ENTRY, timestamp: Date.now() }]
        );

        setProjectPages((prev) => {
            const updated = [...prev, newPage];
            persistProjectPagesNow(updated, newPageId);
            return updated;
        });
        setActiveProjectPageId(newPageId);
        loadProjectHistory(newPageId);
    };

    const handleCloseProjectPage = (pageId: string) => {
        if (projectPages.length <= 1) return;
        const pageIdx = projectPages.findIndex((p) => p.id === pageId);
        if (pageIdx === -1) return;
        const closingPage = projectPages[pageIdx];

        if (pageId === activeProjectPageId) {
            const currentSessions = chatSessions.map((s) =>
                s.id === activeSessionId ? { ...s, timeline, updatedAt: Date.now() } : s
            );
            const activePagePath = rootPath !== null ? rootPath : closingPage?.path;
            saveProjectChatSessions(pageId, currentSessions, activeSessionId, activePagePath, closingPage?.name);
            if (activePagePath) {
                saveProjectHistory(activePagePath, agentMessages);
            } else {
                saveProjectHistory(pageId, agentMessages);
            }
        }

        const nextPages = projectPages.filter((p) => p.id !== pageId);
        const nextActive = pageId === activeProjectPageId ? nextPages[Math.min(pageIdx, nextPages.length - 1)] : undefined;
        setProjectPages(nextPages);
        persistProjectPagesNow(nextPages, nextActive ? nextActive.id : activeProjectPageId);

        safeRemove(`neural_code_pending_patches_${pageId}`);
        safeRemove(`neural_code_chat_sessions_${pageId}`);
        safeRemove(`terminal-tabs-${pageId}`);
        window.dispatchEvent(new CustomEvent('shilpi:terminal-close-project', { detail: { projectId: pageId } }));
        if (closingPage?.path) {
            safeRemove(`neural_code_tabs_${closingPage.path}`);
        }
        try {
            const rawSession = localStorage.getItem('codeEditorSession');
            if (rawSession) {
                const parsedSess = JSON.parse(rawSession);
                if (closingPage?.path && isSamePath(parsedSess?.rootPath, closingPage.path)) {
                    const fallbackPage = nextActive || nextPages.find((p) => p.id === activeProjectPageId) || nextPages[0];
                    if (fallbackPage) {
                        safeSet(
                            'codeEditorSession',
                            JSON.stringify({
                                openFiles: (fallbackPage.openFiles || []).map((f) => ({
                                    name: f.name,
                                    path: f.path,
                                    language: f.language,
                                })),
                                activeFile: fallbackPage.activeFile || null,
                                rootPath: fallbackPage.path || '',
                            })
                        );
                    } else {
                        safeRemove('codeEditorSession');
                    }
                }
            }
        } catch {}

        if (nextActive) {
            void handleSelectProjectPage(nextActive.id);
        }
    };

    const handleRenameProjectPage = (pageId: string, newName: string) => {
        setProjectPages((prev) => {
            const updated = prev.map((p) => (p.id === pageId ? { ...p, name: newName } : p));
            persistProjectPagesNow(updated);
            return updated;
        });
    };

    return {
        handleSelectProjectPage,
        handleOpenOrCreateProject,
        handleCreatePageFromFolder,
        handleCreateBlankPage,
        handleCloseProjectPage,
        handleRenameProjectPage,
    };
}
