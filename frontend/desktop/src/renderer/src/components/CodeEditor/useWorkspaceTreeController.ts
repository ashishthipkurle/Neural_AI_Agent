import type React from 'react';
import type * as monaco from 'monaco-editor';
import { api } from '../../lib/api';
import { backendUrl } from '../../lib/backendUrl';
import { getLanguageForFile, isBinaryFile } from '../../lib/languageMap';
import { lspDidOpen } from './languages/registerLspBridge';
import type { NewProjectConfig } from './NewProjectModal';
import type { CodeProjectPage } from './ProjectPagesTabBar';
import type { QuickFileItem } from './QuickOpenModal';
import type { AgentChatSession, TimelineEntry } from './codeAgentTypes';
import {
    loadProjectChatSessions,
    saveProjectChatSessions,
    serializeOpenFileForStorage,
    type OpenFile,
} from './sessionPersistence';
import {
    isFileInProject,
    isSamePath,
    markNodeErrorHelper,
    mergePendingFilesIntoTree,
    resolveRootForFile,
    updateNodeChildrenHelper,
    type FileNode,
} from './workspaceTreeHelpers';

const getLanguage = getLanguageForFile;

export interface UseWorkspaceTreeControllerParams {
    projectPages: CodeProjectPage[];
    setProjectPages: React.Dispatch<React.SetStateAction<CodeProjectPage[]>>;
    activeProjectPageId: string;
    setActiveProjectPageId: React.Dispatch<React.SetStateAction<string>>;
    rootPath: string | null;
    setRootPath: React.Dispatch<React.SetStateAction<string | null>>;
    rootPathRef: React.MutableRefObject<string | null>;
    extraRoots: string[];
    setExtraRoots: React.Dispatch<React.SetStateAction<string[]>>;
    extraRootsRef: React.MutableRefObject<string[]>;
    workspaceRootsRef: React.MutableRefObject<string[]>;
    fileTreeRef: React.MutableRefObject<FileNode[]>;
    setFileTree: React.Dispatch<React.SetStateAction<FileNode[]>>;
    openFiles: OpenFile[];
    setOpenFiles: React.Dispatch<React.SetStateAction<OpenFile[]>>;
    openFilesRef: React.MutableRefObject<OpenFile[]>;
    activeFile: string | null;
    setActiveFile: React.Dispatch<React.SetStateAction<string | null>>;
    activeFileRef: React.MutableRefObject<string | null>;
    agentMessages: { role: 'user' | 'agent'; text: string }[];
    setAgentMessages: React.Dispatch<React.SetStateAction<{ role: 'user' | 'agent'; text: string }[]>>;
    terminalOpen: boolean;
    setTerminalOpen: React.Dispatch<React.SetStateAction<boolean>>;
    terminalHeight: number;
    setTerminalHeight: React.Dispatch<React.SetStateAction<number>>;
    showSidebar: boolean;
    setShowSidebar: React.Dispatch<React.SetStateAction<boolean>>;
    showAgent: boolean;
    setShowAgent: React.Dispatch<React.SetStateAction<boolean>>;
    sidebarWidth: number;
    setSidebarWidth: React.Dispatch<React.SetStateAction<number>>;
    agentWidth: number;
    setAgentWidth: React.Dispatch<React.SetStateAction<number>>;
    rootHandleRef: React.MutableRefObject<FileSystemDirectoryHandle | null>;
    editorRef: React.MutableRefObject<monaco.editor.IStandaloneCodeEditor | null>;
    setPendingPatches: React.Dispatch<React.SetStateAction<any[]>>;
    pendingPatchesRef: React.MutableRefObject<any[]>;
    setChangedFiles: React.Dispatch<React.SetStateAction<Set<string>>>;
    setAiChangedLinesByFile: React.Dispatch<React.SetStateAction<Record<string, number[]>>>;
    preEditSnapshotsRef: React.MutableRefObject<Map<string, { content: string; isNew: boolean }>>;
    setActiveSidebarTab: React.Dispatch<React.SetStateAction<'explorer' | 'search' | 'git' | 'debug' | 'testing' | 'extensions'>>;
    setGitBranch: React.Dispatch<React.SetStateAction<string>>;
    setGitSyncCounts: React.Dispatch<React.SetStateAction<{ ahead: number; behind: number }>>;
    setIsGitDirty: React.Dispatch<React.SetStateAction<boolean>>;
    setGitChangeCount: React.Dispatch<React.SetStateAction<number>>;
    setShowNewProjectModal: React.Dispatch<React.SetStateAction<boolean>>;
    setShowNewFileModal: React.Dispatch<React.SetStateAction<boolean>>;
    setNewFileTargetDir: React.Dispatch<React.SetStateAction<string | null>>;
    setDetectedProject: React.Dispatch<React.SetStateAction<any>>;
    setTestResultsById: React.Dispatch<React.SetStateAction<Record<string, any>>>;
    setTestOutputLogs: React.Dispatch<React.SetStateAction<string[]>>;
    setTestRunSummary: React.Dispatch<React.SetStateAction<any>>;
    chatSessions: AgentChatSession[];
    setChatSessions: React.Dispatch<React.SetStateAction<AgentChatSession[]>>;
    activeSessionId: string;
    setActiveSessionId: React.Dispatch<React.SetStateAction<string>>;
    timeline: TimelineEntry[];
    setTimeline: React.Dispatch<React.SetStateAction<TimelineEntry[]>>;
    setWorkspaceFiles: React.Dispatch<React.SetStateAction<QuickFileItem[]>>;
    loadProjectHistory: (projectPathOrId: string, projectInfo?: any) => void;
    saveProjectHistory: (projectPathOrId: string, messages: { role: 'user' | 'agent'; text: string }[]) => void;
    persistProjectPagesNow: (pagesToSave: CodeProjectPage[], activeIdOverride?: string) => void;
    handleOpenOrCreateProjectRef: React.MutableRefObject<((folderPath: string, initialExtraRoots?: string[], customName?: string) => Promise<void>) | null>;
    handleCreatePageFromFolderRef: React.MutableRefObject<(() => Promise<void>) | null>;
}

/**
 * Workspace tree loading, multi-root folder management, virtual/disk file CRUD,
 * project creation/opening, and saved-tab restoration for the IDE workbench.
 */
export function useWorkspaceTreeController(params: UseWorkspaceTreeControllerParams) {
    const {
        projectPages,
        setProjectPages,
        activeProjectPageId,
        setActiveProjectPageId,
        rootPath,
        setRootPath,
        rootPathRef,
        extraRoots,
        setExtraRoots,
        extraRootsRef,
        workspaceRootsRef,
        fileTreeRef,
        setFileTree,
        openFiles,
        setOpenFiles,
        openFilesRef,
        activeFile,
        setActiveFile,
        activeFileRef,
        agentMessages,
        setAgentMessages,
        terminalOpen,
        setTerminalOpen,
        terminalHeight,
        setTerminalHeight,
        showSidebar,
        setShowSidebar,
        showAgent,
        setShowAgent,
        sidebarWidth,
        setSidebarWidth,
        agentWidth,
        setAgentWidth,
        rootHandleRef,
        editorRef,
        setPendingPatches,
        pendingPatchesRef,
        setChangedFiles,
        setAiChangedLinesByFile,
        preEditSnapshotsRef,
        setActiveSidebarTab,
        setGitBranch,
        setGitSyncCounts,
        setIsGitDirty,
        setGitChangeCount,
        setShowNewProjectModal,
        setShowNewFileModal,
        setNewFileTargetDir,
        setDetectedProject,
        setTestResultsById,
        setTestOutputLogs,
        setTestRunSummary,
        chatSessions,
        setChatSessions,
        activeSessionId,
        setActiveSessionId,
        timeline,
        setTimeline,
        setWorkspaceFiles,
        loadProjectHistory,
        saveProjectHistory,
        persistProjectPagesNow,
        handleOpenOrCreateProjectRef,
        handleCreatePageFromFolderRef,
    } = params;

    const loadWorkspaceTreeAndFiles = async (
        rootsInput: string[],
        options?: { retries?: number; preserveExpanded?: boolean; stagedFiles?: string[] }
    ) => {
        const roots = Array.from(new Set(rootsInput.filter((r): r is string => Boolean(r && r.trim()))));
        if (roots.length === 0) {
            setFileTree([]);
            setWorkspaceFiles([]);
            return;
        }

        const mapDirEntries = (entries: any[]): FileNode[] => {
            const safeEntries = Array.isArray(entries) ? entries : [];
            const items: FileNode[] = safeEntries.map((entry: any) => ({
                name: entry.name,
                path: entry.path,
                type: entry.type === 'directory' ? 'folder' : 'file',
                isIgnored: entry.isIgnored,
                isHidden: entry.isHidden,
                isLoaded: false,
                children: entry.type === 'directory' ? [] : undefined,
                error: entry.error,
                expanded: false,
            }));
            items.sort((a, b) => {
                if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
                return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
            });
            return items;
        };

        const freshExpandedByPath = new Map<string, FileNode[]>();
        if (options?.preserveExpanded && window.electronAPI?.fs) {
            const expandedDirs: string[] = [];
            const seenDirs = new Set<string>();
            const normalizeKey = (p: string) => p.replace(/\\/g, '/').toLowerCase();
            const collectExpanded = (list: FileNode[]) => {
                for (const item of list) {
                    if (item.type === 'folder' && item.expanded) {
                        const key = normalizeKey(item.path);
                        if (!item.isWorkspaceRoot && !seenDirs.has(key)) {
                            seenDirs.add(key);
                            expandedDirs.push(item.path);
                        }
                        if (item.children) collectExpanded(item.children);
                    }
                }
            };
            collectExpanded(fileTreeRef.current);
            if (expandedDirs.length > 0) {
                await Promise.all(
                    expandedDirs.slice(0, 40).map(async (dirPath) => {
                        try {
                            const subEntries = await window.electronAPI!.fs.listDir(dirPath);
                            freshExpandedByPath.set(normalizeKey(dirPath), mapDirEntries(subEntries));
                        } catch {
                            // folder may have been deleted or become inaccessible
                        }
                    })
                );
            }
        }

        const preserveExpanded = (freshNodes: FileNode[], prevNodes: FileNode[]): FileNode[] => {
            const normalizeKey = (p: string) => p.replace(/\\/g, '/').toLowerCase();
            const expandedByPath = new Map<string, FileNode>();
            const walk = (list: FileNode[]) => {
                for (const item of list) {
                    if (item.type === 'folder' && item.expanded) {
                        expandedByPath.set(normalizeKey(item.path), item);
                        if (item.children) walk(item.children);
                    }
                }
            };
            walk(prevNodes);
            if (expandedByPath.size === 0) return freshNodes;
            return freshNodes.map((n) => {
                if (n.type !== 'folder') return n;
                const key = normalizeKey(n.path);
                const old = expandedByPath.get(key);
                if (!old) return n;
                const freshSub = freshExpandedByPath.get(key);
                const baseChildren = n.isWorkspaceRoot
                    ? n.children
                    : (freshSub ?? old.children ?? n.children);
                const mergedChildren = baseChildren && old.children
                    ? preserveExpanded(baseChildren, old.children)
                    : baseChildren;
                return {
                    ...n,
                    expanded: true,
                    isLoaded: freshSub !== undefined ? true : (old.isLoaded ?? n.isLoaded),
                    children: mergedChildren,
                };
            });
        };

        const stagedPaths = options?.stagedFiles ?? [
            ...openFilesRef.current.filter((f) => !f.isDiff && isFileInProject(f.path, roots)).map((f) => f.path),
            ...pendingPatchesRef.current.filter((p) => isFileInProject(p.filePath, roots)).map((p) => p.filePath),
        ];

        if (window.electronAPI?.fs) {
            const maxAttempts = options?.retries ?? 1;
            let lastError: any = null;

            for (let attempt = 0; attempt < maxAttempts; attempt++) {
                try {
                    let nodes: FileNode[];
                    if (roots.length === 1) {
                        const entries = await window.electronAPI.fs.listDir(roots[0]);
                        nodes = mapDirEntries(entries);
                    } else {
                        nodes = await Promise.all(roots.map(async (rp) => {
                            let children: FileNode[] = [];
                            let errMsg: string | undefined;
                            try {
                                children = mapDirEntries(await window.electronAPI.fs.listDir(rp));
                            } catch (err: any) {
                                errMsg = err?.message || 'Failed to load folder';
                            }
                            return {
                                name: rp.split(/[\\/]/).filter(Boolean).pop() || rp,
                                path: rp,
                                type: 'folder' as const,
                                isWorkspaceRoot: true,
                                expanded: true,
                                isLoaded: true,
                                error: errMsg,
                                children,
                            };
                        }));
                    }

                    setFileTree((prev) => {
                        const base = options?.preserveExpanded ? preserveExpanded(nodes, prev) : nodes;
                        return mergePendingFilesIntoTree(base, stagedPaths, roots);
                    });

                    if (options?.preserveExpanded && api.workspace?.detectProject && roots[0]) {
                        api.workspace.detectProject(roots[0])
                            .then((info) => {
                                if (isSamePath(rootPathRef.current || '', roots[0])) {
                                    setDetectedProject(info);
                                }
                            })
                            .catch(() => {});
                    }

                    if (window.electronAPI?.fs?.listFilesRecursive) {
                        Promise.all(roots.map(async (rp) => {
                            try {
                                const all = await window.electronAPI.fs.listFilesRecursive(rp);
                                const safeAll = Array.isArray(all) ? all : [];
                                const rootLabel = rp.split(/[\\/]/).filter(Boolean).pop() || rp;
                                return safeAll
                                    .filter((f) => !f.isDirectory)
                                    .map((f) => ({
                                        ...f,
                                        relativePath: roots.length > 1 ? `${rootLabel}/${f.relativePath}` : f.relativePath,
                                    }));
                            } catch {
                                return [];
                            }
                        })).then((batches) => {
                            setWorkspaceFiles(batches.flat());
                        }).catch((err) => console.warn('Failed to load recursive files:', err));
                    }
                    return;
                } catch (error) {
                    lastError = error;
                    if (attempt + 1 < maxAttempts) {
                        await new Promise(resolve => setTimeout(resolve, 300));
                    }
                }
            }
            console.warn('Electron listDir failed after retries, trying backend fallback:', lastError);
        }

        const primaryRoot = roots[0];
        const response = await fetch(backendUrl(`/api/list-files?directory=${encodeURIComponent(primaryRoot)}`));
        if (response.ok) {
            const data = await response.json();
            const nodes: FileNode[] = (data.files || []).map((f: any) => ({
                name: f.name,
                path: `${primaryRoot}\\${f.name}`,
                type: f.isDirectory ? 'folder' : 'file',
                children: f.isDirectory ? [] : undefined,
                expanded: false,
            }));

            nodes.sort((a, b) => {
                if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
                return a.name.localeCompare(b.name);
            });

            setFileTree((prev) => {
                const base = options?.preserveExpanded ? preserveExpanded(nodes, prev) : nodes;
                return mergePendingFilesIntoTree(base, stagedPaths, roots);
            });
            console.log('✅ Loaded', nodes.length, 'items from backend fallback for', primaryRoot);
        }
    };

    const restoreSavedTabs = async (folderPath: string, extraRootsList?: string[]) => {
        try {
            const saved = localStorage.getItem(`neural_code_tabs_${folderPath}`);
            if (!saved || !window.electronAPI?.fs) return;
            const paths: string[] = JSON.parse(saved);
            const validPaths = paths.filter((p) => isFileInProject(p, folderPath, extraRootsList));
            const loaded = await Promise.all(
                validPaths.map(async (p) => {
                    try {
                        const exists = await window.electronAPI.fs.exists(p);
                        if (!exists) return null;
                        const content = await window.electronAPI.fs.readFile(p);
                        const name = p.split(/[\\/]/).pop() || '';
                        return {
                            path: p,
                            name,
                            content,
                            language: getLanguage(name),
                            modified: false,
                        };
                    } catch {
                        return null;
                    }
                })
            );
            const resolved = loaded.filter((item): item is NonNullable<typeof item> => item !== null);
            if (resolved.length === 0) return;
            setOpenFiles((prev) => {
                const next = [...prev];
                for (const item of resolved) {
                    if (!next.some((f) => isSamePath(f.path, item.path))) {
                        next.push(item);
                    }
                }
                return next;
            });
            setActiveFile((prev) => prev || resolved[resolved.length - 1].path);
        } catch (e) {
            console.warn('Failed to restore tabs:', e);
        }
    };

    const openProjectFolder = async (
        folderPath: string,
        initialFiles?: OpenFile[],
        initialActiveFile?: string | null,
        initialExtraRoots?: string[]
    ) => {
        try {
            if (rootPath) {
                saveProjectHistory(rootPath, agentMessages);
            } else if (activeProjectPageId) {
                saveProjectHistory(activeProjectPageId, agentMessages);
            }

            const nextExtra = (initialExtraRoots || []).filter((r) => r && !isSamePath(r, folderPath));
            const allRoots = [folderPath, ...nextExtra];

            setFileTree([]);
            setRootPath(folderPath);
            rootPathRef.current = folderPath;
            setExtraRoots(nextExtra);
            extraRootsRef.current = nextExtra;
            setGitBranch('');
            setTestResultsById({});
            setTestOutputLogs([]);
            setTestRunSummary(null);
            api.workspace?.setActiveRoot?.(allRoots);

            try {
                fetch(backendUrl('/api/workspace/set-root'), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ root: folderPath, roots: allRoots })
                }).catch(() => {});
            } catch {}

            const validFiles = (initialFiles || []).filter(f => isFileInProject(f.path, allRoots));
            const validActive = initialActiveFile && isFileInProject(initialActiveFile, allRoots)
                ? initialActiveFile
                : (validFiles.length > 0 ? validFiles[0].path : null);

            if (validFiles.length > 0) {
                setOpenFiles(validFiles);
                setActiveFile(validActive);
                if (window.electronAPI?.fs) {
                    const prioritized = [
                        ...validFiles.filter((f) => validActive && isSamePath(f.path, validActive)),
                        ...validFiles.filter((f) => !validActive || !isSamePath(f.path, validActive)),
                    ];
                    for (const f of prioritized) {
                        if (!f.content && f.path && !f.isDiff && !f.isBinary) {
                            window.electronAPI.fs.readFile(f.path).then((content) => {
                                setOpenFiles((prev) =>
                                    prev.map((item) => (isSamePath(item.path, f.path) ? { ...item, content } : item))
                                );
                                window.requestAnimationFrame(() => editorRef.current?.layout());
                            }).catch(() => {});
                        }
                    }
                }
            } else {
                setOpenFiles([]);
                setActiveFile(null);
                restoreSavedTabs(folderPath, nextExtra);
            }

            const folderName = folderPath.split(/[\\/]/).pop() || '';
            const restoredSessions = loadProjectChatSessions(activeProjectPageId, folderPath, folderName);
            if (restoredSessions.sessions && restoredSessions.sessions.length > 0) {
                const activeSess = restoredSessions.sessions.find(s => s.id === restoredSessions.activeSessionId) || restoredSessions.sessions[0];
                if (activeSess && activeSess.timeline && activeSess.timeline.length > 0) {
                    setChatSessions(restoredSessions.sessions);
                    setActiveSessionId(restoredSessions.activeSessionId);
                    setTimeline(activeSess.timeline);
                }
            }

            const stagedForFolder = [
                ...validFiles.filter(f => !f.isDiff).map(f => f.path),
                ...pendingPatchesRef.current.filter(p => isFileInProject(p.filePath, allRoots)).map(p => p.filePath),
            ];

            const detectPromise = api.workspace?.detectProject
                ? api.workspace.detectProject(folderPath).then((projectInfo: any) => {
                      setDetectedProject(projectInfo);
                      loadProjectHistory(folderPath, projectInfo);
                  }).catch((err: any) => {
                      console.warn('Failed to detect project:', err);
                      loadProjectHistory(folderPath, null);
                  })
                : Promise.resolve().then(() => loadProjectHistory(folderPath, null));

            const gitPromise = api.git.status(folderPath).then((gitRes: any) => {
                if (gitRes?.isRepo) {
                    setGitBranch(gitRes.branch || 'main');
                    setGitSyncCounts({ ahead: gitRes.ahead || 0, behind: gitRes.behind || 0 });
                    const totalChanges = (gitRes.staged?.length || 0) + (gitRes.unstaged?.length || 0) + (gitRes.untracked?.length || 0) + (gitRes.conflicts?.length || 0);
                    setGitChangeCount(totalChanges);
                    setIsGitDirty(totalChanges > 0);
                } else {
                    setGitBranch('');
                    setGitSyncCounts({ ahead: 0, behind: 0 });
                    setGitChangeCount(0);
                    setIsGitDirty(false);
                }
            }).catch(() => {
                setGitBranch('');
                setGitSyncCounts({ ahead: 0, behind: 0 });
                setGitChangeCount(0);
                setIsGitDirty(false);
            });

            const treePromise = loadWorkspaceTreeAndFiles(allRoots, {
                retries: 5,
                preserveExpanded: false,
                stagedFiles: stagedForFolder,
            });

            await Promise.allSettled([detectPromise, gitPromise, treePromise]);
        } catch (err) {
            console.error('Failed to open folder:', err);
            setFileTree([]);
        }
    };

    const handleLoadDirectory = async (dirPath: string) => {
        if (!window.electronAPI?.fs) return;
        try {
            const entries = await window.electronAPI.fs.listDir(dirPath);
            const safeEntries = Array.isArray(entries) ? entries : [];
            const children: FileNode[] = safeEntries.map((entry: any) => ({
                name: entry.name,
                path: entry.path,
                type: entry.type === 'directory' ? 'folder' : 'file',
                isIgnored: entry.isIgnored,
                isHidden: entry.isHidden,
                isLoaded: false,
                children: entry.type === 'directory' ? [] : undefined,
                error: entry.error,
                expanded: false,
            }));
            children.sort((a, b) => {
                if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
                return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
            });
            setFileTree(prev => updateNodeChildrenHelper(prev, dirPath, children));
        } catch (err: any) {
            console.error('Failed to load directory:', dirPath, err);
            setFileTree(prev => markNodeErrorHelper(prev, dirPath, err.code || err.message));
        }
    };

    const refreshWorkspaceFiles = async (rootsOverride?: string[]) => {
        const roots = rootsOverride ?? (
            workspaceRootsRef.current.length > 0
                ? workspaceRootsRef.current
                : (rootPathRef.current ? [rootPathRef.current] : [])
        );
        if (roots.length === 0) return;
        try {
            await loadWorkspaceTreeAndFiles(roots, { preserveExpanded: true });
        } catch (e) {
            console.warn('Failed to refresh workspace files:', e);
        }
    };

    const handleAddWorkspaceFolder = async () => {
        try {
            if (!window.electronAPI?.fs?.openFolder) return;
            const folderPath = await window.electronAPI.fs.openFolder();
            if (!folderPath) return;

            if (!rootPathRef.current) {
                await handleOpenOrCreateProjectRef.current?.(folderPath);
                return;
            }

            const currentRoots = workspaceRootsRef.current;
            if (currentRoots.some(r => isSamePath(r, folderPath))) {
                setShowSidebar(true);
                setActiveSidebarTab('explorer');
                return;
            }

            const nextExtra = [...extraRootsRef.current, folderPath];
            const nextAll = [rootPathRef.current, ...nextExtra];
            setExtraRoots(nextExtra);
            extraRootsRef.current = nextExtra;
            if (activeProjectPageId) {
                setProjectPages(prev => prev.map(p =>
                    p.id === activeProjectPageId ? { ...p, extraRoots: nextExtra } : p
                ));
            }
            api.workspace?.setActiveRoot?.(nextAll);
            setShowSidebar(true);
            setActiveSidebarTab('explorer');
            await refreshWorkspaceFiles(nextAll);
        } catch (err) {
            console.error('Failed to add folder to workspace:', err);
        }
    };

    const handleRemoveWorkspaceFolder = async (targetRoot: string) => {
        const currentRoots = workspaceRootsRef.current;
        if (currentRoots.length <= 1) return;
        const remaining = currentRoots.filter(r => !isSamePath(r, targetRoot));
        if (remaining.length === 0 || remaining.length === currentRoots.length) return;

        const nextPrimary = remaining[0];
        const nextExtra = remaining.slice(1);
        setRootPath(nextPrimary);
        rootPathRef.current = nextPrimary;
        setExtraRoots(nextExtra);
        extraRootsRef.current = nextExtra;

        if (activeProjectPageId) {
            setProjectPages(prev => prev.map(p =>
                p.id === activeProjectPageId
                    ? { ...p, path: nextPrimary, extraRoots: nextExtra.length > 0 ? nextExtra : undefined }
                    : p
            ));
        }

        setOpenFiles(prev => {
            const next = prev.filter(f =>
                f.modified ||
                pendingPatchesRef.current.some(p => isSamePath(p.filePath, f.path)) ||
                isFileInProject(f.path, remaining)
            );
            openFilesRef.current = next;
            if (activeFileRef.current && !next.some(f => isSamePath(f.path, activeFileRef.current))) {
                setActiveFile(next.length > 0 ? next[0].path : null);
            }
            return next;
        });

        api.workspace?.setActiveRoot?.(remaining);
        await refreshWorkspaceFiles(remaining);
    };

    const handleOpenWorkspaceFile = async () => {
        if (!api.workspace?.openWorkspaceFile) return;
        const res = await api.workspace.openWorkspaceFile();
        if (!res) return;
        if (res.error) {
            alert(`Failed to open workspace file: ${res.error}`);
            return;
        }
        if (!res.roots || res.roots.length === 0) {
            alert('No valid workspace folders found in the selected .code-workspace file.');
            return;
        }
        const [firstRoot, ...restRoots] = res.roots;
        await handleOpenOrCreateProjectRef.current?.(firstRoot, restRoots, res.name);
    };

    const handleSaveWorkspaceFile = async () => {
        const roots = workspaceRootsRef.current;
        if (roots.length === 0) {
            alert('Open at least one workspace folder before saving a .code-workspace file.');
            return;
        }
        const activeName = projectPages.find(p => p.id === activeProjectPageId)?.name
            || roots[0].split(/[\\/]/).filter(Boolean).pop()
            || 'workspace';
        await api.workspace?.saveWorkspaceFile?.({ roots, name: activeName });
    };

    const insertFileIntoTree = (filePath: string) => {
        if (!rootPath) {
            const norm = filePath.replace(/\\/g, '/');
            const stripped = norm.startsWith('unsaved/') ? norm.slice('unsaved/'.length) : norm;
            const segs = stripped.split('/').filter(Boolean);
            const fileName = segs[segs.length - 1] || filePath;
            if (segs.length <= 1) {
                setFileTree(prev => {
                    if (prev.some(n => isSamePath(n.path, filePath))) return prev;
                    return [...prev, { name: fileName, path: filePath, type: 'file' }];
                });
                return;
            }
            setFileTree(prev => {
                const insertVirtual = (nodes: FileNode[], parts: string[], prefix: string): FileNode[] => {
                    if (parts.length === 0) return nodes;
                    const [cur, ...rest] = parts;
                    const curPath = prefix ? `${prefix}/${cur}` : (norm.startsWith('unsaved/') ? `unsaved/${cur}` : cur);
                    if (rest.length === 0) {
                        if (nodes.some(n => isSamePath(n.path, filePath))) return nodes;
                        return [...nodes, { name: cur, path: filePath, type: 'file' }];
                    }
                    const existing = nodes.find(n => n.type === 'folder' && n.name.toLowerCase() === cur.toLowerCase());
                    if (existing) {
                        return nodes.map(n =>
                            n === existing ? { ...n, children: insertVirtual(n.children || [], rest, curPath), expanded: true } : n
                        );
                    }
                    return [
                        ...nodes,
                        { name: cur, path: curPath, type: 'folder', expanded: true, isLoaded: true, children: insertVirtual([], rest, curPath) },
                    ];
                };
                return insertVirtual(prev, segs, norm.startsWith('unsaved/') ? 'unsaved' : '');
            });
            return;
        }

        setFileTree(prev => mergePendingFilesIntoTree(prev, [filePath], rootPath));
    };

    const createNewFile = async (name: string, content: string, lang: string) => {
        const filePath = rootPath
            ? `${rootPath}\\${name.replace(/\//g, '\\')}`
            : `unsaved/${name}`;

        setOpenFiles(prev => {
            if (prev.some(f => f.path === filePath)) return prev;
            return [...prev, { path: filePath, name, content, language: lang, modified: true }];
        });
        setActiveFile(filePath);
        insertFileIntoTree(filePath);

        setAgentMessages(prev => [...prev, {
            role: 'agent',
            text: rootPath
                ? `📄 Created ${name} in editor (pending save). Use Ctrl+S to write to disk.`
                : `⚠️ No folder selected. Created ${name} in editor only (pending save).`
        }]);
    };

    const handleOpenFile = async (node: { name: string; path: string; type?: 'file' | 'folder' }) => {
        if (openFiles.some(f => isSamePath(f.path, node.path))) {
            setActiveFile(node.path);
            return;
        }

        if (node.path.startsWith('unsaved/') || node.path.startsWith('scratch:') || node.path.startsWith('untitled')) {
            const existing = openFiles.find(f => isSamePath(f.path, node.path));
            if (!existing) {
                setOpenFiles(prev => [...prev, {
                    path: node.path,
                    name: node.name,
                    content: '',
                    language: getLanguage(node.name),
                    modified: false
                }]);
            }
            setActiveFile(node.path);
            return;
        }

        if (isBinaryFile(node.path)) {
            setOpenFiles(prev => [...prev, {
                path: node.path,
                name: node.name,
                content: '',
                language: 'binary',
                isBinary: true,
                modified: false
            }]);
            setActiveFile(node.path);
            return;
        }

        try {
            let content = '';
            let isLargeReadOnly = false;
            let fileSizeBytes: number | undefined;
            if (window.electronAPI?.fs?.readFileWithMeta) {
                try {
                    const meta = await window.electronAPI.fs.readFileWithMeta(node.path, 5 * 1024 * 1024);
                    if (typeof meta?.content === 'string') {
                        content = meta.content;
                        isLargeReadOnly = Boolean(meta.truncated);
                        fileSizeBytes = meta.sizeBytes;
                    } else {
                        content = await window.electronAPI.fs.readFile(node.path);
                    }
                } catch {
                    content = await window.electronAPI.fs.readFile(node.path);
                }
            } else if (window.electronAPI?.fs) {
                content = await window.electronAPI.fs.readFile(node.path);
            } else {
                const response = await fetch(backendUrl(`/api/read-file?path=${encodeURIComponent(node.path)}`));
                if (response.ok) {
                    const data = await response.json();
                    content = data.content || '';
                }
            }
            setOpenFiles(prev => [...prev, {
                path: node.path,
                name: node.name,
                content,
                language: isLargeReadOnly ? 'plaintext' : getLanguage(node.name),
                modified: false,
                isLargeReadOnly,
                fileSizeBytes,
            }]);
            setActiveFile(node.path);
            if (!isLargeReadOnly) {
                lspDidOpen(node.path, getLanguage(node.name), content, resolveRootForFile(node.path, workspaceRootsRef.current, rootPathRef.current));
            }
        } catch (err) {
            console.error('Failed to read file:', err);
        }
    };

    const handleOpenNewFileDialog = (dir?: string | null) => {
        setNewFileTargetDir(dir ?? rootPath ?? null);
        setShowNewFileModal(true);
    };

    const handleConfirmCreateFile = async (fileName: string, language: string, targetDir?: string | null) => {
        setShowNewFileModal(false);
        const effectiveDir = targetDir ?? rootPath ?? null;

        if (effectiveDir && window.electronAPI?.fs?.createFile) {
            const sep = effectiveDir.includes('\\') ? '\\' : '/';
            const filePath = `${effectiveDir}${sep}${fileName}`;
            try {
                await window.electronAPI.fs.createFile(filePath, '');
                await refreshWorkspaceFiles();
                await handleOpenFile({ name: fileName, path: filePath, type: 'file' });
            } catch (err) {
                console.error('Failed to create file on disk:', err);
                await createNewFile(fileName, '', language);
            }
        } else {
            const filePath = `unsaved/${fileName}`;
            setOpenFiles(prev => {
                if (prev.some(f => f.path === filePath)) return prev;
                return [...prev, { path: filePath, name: fileName, content: '', language, modified: true }];
            });
            setActiveFile(filePath);
            insertFileIntoTree(filePath);
            setAgentMessages(prev => [...prev, {
                role: 'agent',
                text: `📄 Created ${fileName} in workspace. Use Ctrl+S to save to disk.`
            }]);
        }
    };

    const handleConfirmCreateProject = async (config: NewProjectConfig) => {
        setShowNewProjectModal(false);
        const { name, isDisk, location, initReadme, initGit } = config;

        if (activeProjectPageId) {
            saveProjectChatSessions(
                activeProjectPageId,
                chatSessions.map(s => s.id === activeSessionId ? { ...s, timeline, updatedAt: Date.now() } : s),
                activeSessionId
            );
            setProjectPages(prev => prev.map(p => {
                if (p.id === activeProjectPageId) {
                    const currentRoot = rootPath !== null ? rootPath : p.path;
                    const validFiles = openFiles.filter(f => isFileInProject(f.path, currentRoot, extraRoots));
                    const validActive = activeFile && isFileInProject(activeFile, currentRoot, extraRoots) ? activeFile : null;
                    return {
                        ...p,
                        path: currentRoot,
                        extraRoots: extraRoots.length > 0 ? extraRoots : undefined,
                        name: currentRoot ? (currentRoot.split(/[\\/]/).pop() || p.name) : p.name,
                        openFiles: validFiles.map(f => serializeOpenFileForStorage(f, currentRoot)),
                        activeFile: validActive,
                        agentMessages: agentMessages.slice(-15),
                        sidebarWidth,
                        agentWidth,
                        terminalHeight,
                        showSidebar,
                        showAgent,
                        terminalOpen,
                        chatSessions,
                        activeSessionId
                    };
                }
                return p;
            }));
            if (rootPath) {
                saveProjectHistory(rootPath, agentMessages);
            } else {
                saveProjectHistory(activeProjectPageId, agentMessages);
            }
        }

        if (!isDisk || !location) {
            setOpenFiles([]);
            setActiveFile(null);
            setRootPath('');
            setExtraRoots([]);
            extraRootsRef.current = [];
            api.workspace?.setActiveRoot?.(null);
            setFileTree([]);
            setGitBranch('');
            setGitSyncCounts({ ahead: 0, behind: 0 });
            setGitChangeCount(0);
            setIsGitDirty(false);

            const pageNum = projectPages.length + 1;
            const workspaceName = name.trim() || `Workspace ${pageNum}`;
            const newPageId = `proj-${Date.now()}`;
            const restored = loadProjectChatSessions(newPageId, null, workspaceName);
            const activeSess = restored.sessions.find(s => s.id === restored.activeSessionId) || restored.sessions[0];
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
                activeSessionId: restored.activeSessionId
            };

            setSidebarWidth(260);
            setAgentWidth(320);
            setTerminalHeight(320);
            setShowSidebar(true);
            setShowAgent(true);
            setTerminalOpen(false);

            setChatSessions(restored.sessions);
            setActiveSessionId(restored.activeSessionId);
            setTimeline(activeSess?.timeline && activeSess.timeline.length > 0 ? activeSess.timeline : [
                {
                    id: 'init',
                    role: 'assistant',
                    timestamp: Date.now(),
                    content: 'Shilpi initialized. Ready to plan, refactor, and build in your workspace.'
                }
            ]);

            setProjectPages(prev => {
                const updated = [...prev, newPage];
                persistProjectPagesNow(updated, newPageId);
                return updated;
            });
            setActiveProjectPageId(newPageId);
            loadProjectHistory(newPageId);
        } else {
            const displayProjectName = name.trim() || 'New Project';
            const folderSlug = displayProjectName
                .replace(/[<>:"/\\|?*]+/g, '-')
                .replace(/^\.+|\.+$/g, '')
                .trim() || 'new-project';
            const cleanLocation = location.trim().replace(/[\\/]+$/, '');
            const sep = cleanLocation.includes('/') && !cleanLocation.includes('\\') ? '/' : '\\';
            const locBasename = cleanLocation.split(/[\\/]/).pop()?.toLowerCase() || '';
            const alreadyEndsWithName =
                locBasename === folderSlug.toLowerCase() ||
                locBasename === displayProjectName.toLowerCase();
            const projectDir = alreadyEndsWithName ? cleanLocation : `${cleanLocation}${sep}${folderSlug}`;

            try {
                if (window.electronAPI?.fs?.createFolder) {
                    await window.electronAPI.fs.createFolder(projectDir);
                }
                if (initReadme && window.electronAPI?.fs?.createFile) {
                    const readmePath = `${projectDir}${sep}README.md`;
                    const readmeContent = `# ${displayProjectName}\n\nProject initialized with Shilpi.\n`;
                    await window.electronAPI.fs.createFile(readmePath, readmeContent);
                }
                if (initGit && window.electronAPI?.git?.init) {
                    try {
                        await window.electronAPI.git.init(projectDir);
                    } catch (gErr) {
                        console.warn('Git init failed or already initialized:', gErr);
                    }
                }
            } catch (err) {
                console.error('Failed to initialize folder on disk:', err);
            }

            await handleOpenOrCreateProjectRef.current?.(projectDir);
            setProjectPages(prev => {
                const updated = prev.map(p => {
                    if (isSamePath(p.path, projectDir)) {
                        return { ...p, name: displayProjectName };
                    }
                    return p;
                });
                const createdPage = updated.find(p => isSamePath(p.path, projectDir));
                persistProjectPagesNow(updated, createdPage?.id);
                return updated;
            });
        }
    };

    const handleCreateFileInDir = async (dirPath: string, name: string) => {
        const sep = dirPath.includes('\\') ? '\\' : '/';
        const filePath = `${dirPath}${sep}${name}`;
        if (window.electronAPI?.fs?.createFile) {
            await window.electronAPI.fs.createFile(filePath, '');
        }
        await refreshWorkspaceFiles();
        await handleOpenFile({ path: filePath, name, type: 'file' });
    };

    const handleCreateFolderInDir = async (dirPath: string, name: string) => {
        const sep = dirPath.includes('\\') ? '\\' : '/';
        const subDirPath = `${dirPath}${sep}${name}`;
        if (window.electronAPI?.fs?.createFolder) {
            await window.electronAPI.fs.createFolder(subDirPath);
        }
        await refreshWorkspaceFiles();
    };

    const handleRenamePath = async (oldPath: string, newPath: string) => {
        const isVirtual =
            !rootPath ||
            oldPath.startsWith('unsaved/') ||
            oldPath.startsWith('scratch:') ||
            oldPath.startsWith('untitled') ||
            !(/^[a-zA-Z]:[\\/]/.test(oldPath) || oldPath.startsWith('/'));

        if (!isVirtual && window.electronAPI?.fs?.rename) {
            try {
                await window.electronAPI.fs.rename(oldPath, newPath);
            } catch (err: any) {
                console.warn('[CodeEditor] Rename failed:', err?.message || err);
                return;
            }
        }
        const newName = newPath.split(/[\\/]/).pop() || '';
        setOpenFiles(prev => prev.map(f => isSamePath(f.path, oldPath) ? { ...f, path: newPath, name: newName } : f));
        setFileTree(prev => {
            const renameTree = (nodes: FileNode[]): FileNode[] =>
                nodes.map(n => ({
                    ...n,
                    ...(isSamePath(n.path, oldPath) ? { path: newPath, name: newName } : {}),
                    ...(n.children ? { children: renameTree(n.children) } : {}),
                }));
            return renameTree(prev);
        });
        if (activeFile && isSamePath(activeFile, oldPath)) setActiveFile(newPath);
        if (rootPath) await refreshWorkspaceFiles();
    };

    const handleDeletePath = async (targetPath: string) => {
        if (!targetPath) return;
        const isVirtual =
            !rootPath ||
            targetPath.startsWith('unsaved/') ||
            targetPath.startsWith('scratch:') ||
            targetPath.startsWith('untitled') ||
            !(/^[a-zA-Z]:[\\/]/.test(targetPath) || targetPath.startsWith('/'));

        if (!isVirtual && window.electronAPI?.fs?.delete) {
            try {
                await window.electronAPI.fs.delete(targetPath);
            } catch (err: any) {
                console.warn('[CodeEditor] fs.delete failed:', err?.message || err);
                return;
            }
        }

        const normTarget = targetPath.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
        const matchesDeleted = (p: string) => {
            const np = (p || '').replace(/\\/g, '/').toLowerCase();
            return np === normTarget || np.startsWith(normTarget + '/');
        };

        setOpenFiles(prev => {
            const remaining = prev.filter(f => !matchesDeleted(f.path) && !matchesDeleted(f.path.replace(/^diff:\/\//, '').split('?')[0]));
            if (activeFile && matchesDeleted(activeFile)) {
                setActiveFile(remaining.length > 0 ? remaining[0].path : null);
            }
            return remaining;
        });

        setFileTree(prev => {
            const removeFromTree = (nodes: FileNode[]): FileNode[] =>
                nodes
                    .filter(n => !matchesDeleted(n.path))
                    .map(n => (n.children ? { ...n, children: removeFromTree(n.children) } : n));
            return removeFromTree(prev);
        });

        setPendingPatches(prev => prev.filter(p => !matchesDeleted(p.filePath)));
        setChangedFiles(prev => {
            const next = new Set<string>();
            prev.forEach(p => {
                if (!matchesDeleted(p)) next.add(p);
            });
            return next;
        });
        setAiChangedLinesByFile(prev => {
            const next: Record<string, number[]> = {};
            for (const [k, v] of Object.entries(prev)) {
                if (!matchesDeleted(k)) next[k] = v;
            }
            return next;
        });
        Array.from(preEditSnapshotsRef.current.keys()).forEach(k => {
            if (matchesDeleted(k)) preEditSnapshotsRef.current.delete(k);
        });

        if (rootPath) {
            await refreshWorkspaceFiles();
        }
    };

    const handleSelectFolder = async () => {
        await handleCreatePageFromFolderRef.current?.();
    };

    const loadChildren = async (node: FileNode): Promise<FileNode[]> => {
        if (window.electronAPI?.fs) {
            if (node.type !== 'folder') return [];
            try {
                const entries = await window.electronAPI.fs.listDir(node.path);
                const safeEntries = Array.isArray(entries) ? entries : [];
                const items: FileNode[] = safeEntries.map(entry => ({
                    name: entry.name,
                    path: entry.path,
                    type: entry.type === 'directory' ? 'folder' : 'file',
                    children: entry.type === 'directory' ? [] : undefined,
                    expanded: false,
                }));
                items.sort((a, b) => {
                    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
                    return a.name.localeCompare(b.name);
                });
                return items;
            } catch (err) {
                console.error('Error loading children via Electron:', err);
                return [];
            }
        }

        if (!node.handle || node.type !== 'folder') return [];
        const dirHandle = node.handle as FileSystemDirectoryHandle;
        const items: FileNode[] = [];

        try {
            // @ts-ignore
            for await (const [name, handle] of dirHandle.entries()) {
                items.push({
                    name,
                    path: `${node.path}/${name}`,
                    type: handle.kind === 'directory' ? 'folder' : 'file',
                    children: handle.kind === 'directory' ? [] : undefined,
                    expanded: false,
                    handle,
                });
            }
            items.sort((a, b) => {
                if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
                return a.name.localeCompare(b.name);
            });
        } catch (err) {
            console.error('Error loading children:', err);
        }
        return items;
    };

    const toggleFolder = async (node: FileNode) => {
        if (!node.expanded && node.children?.length === 0) {
            const children = await loadChildren(node);
            setFileTree(prev => {
                const update = (nodes: FileNode[]): FileNode[] => nodes.map(n => {
                    if (n.path === node.path) return { ...n, expanded: true, children };
                    if (n.children) return { ...n, children: update(n.children) };
                    return n;
                });
                return update(prev);
            });
        } else {
            setFileTree(prev => {
                const toggle = (nodes: FileNode[]): FileNode[] => nodes.map(n => {
                    if (n.path === node.path) return { ...n, expanded: !n.expanded };
                    if (n.children) return { ...n, children: toggle(n.children) };
                    return n;
                });
                return toggle(prev);
            });
        }
    };

    const openFile = async (node: FileNode) => {
        if (node.type !== 'file') return;

        const existingOpen = openFiles.find(f => isSamePath(f.path, node.path));
        if (existingOpen) {
            setActiveFile(existingOpen.path);
            return;
        }

        try {
            let content = '';

            if (window.electronAPI?.fs) {
                content = await window.electronAPI.fs.readFile(node.path);
            } else if (node.handle) {
                const fileHandle = node.handle as FileSystemFileHandle;
                const file = await fileHandle.getFile();
                content = await file.text();
            } else {
                const response = await fetch(backendUrl(`/api/read-file?path=${encodeURIComponent(node.path)}`));
                if (response.ok) {
                    const data = await response.json();
                    content = data.content || '';
                }
            }

            setOpenFiles(prev => [...prev, {
                path: node.path,
                name: node.name,
                content,
                language: getLanguage(node.name),
                modified: false,
            }]);
            setActiveFile(node.path);
            lspDidOpen(node.path, getLanguage(node.name), content, resolveRootForFile(node.path, workspaceRootsRef.current, rootPathRef.current));
        } catch (err) {
            console.error('Failed to read file:', err);
        }
    };

    const refreshFileTree = async () => {
        const roots = workspaceRootsRef.current.length > 0
            ? workspaceRootsRef.current
            : (rootPathRef.current ? [rootPathRef.current] : []);
        if (roots.length === 0) return;

        try {
            if (window.electronAPI?.fs) {
                await loadWorkspaceTreeAndFiles(roots, { preserveExpanded: true });
                return;
            }
            if (rootHandleRef.current) {
                const activeRoot = roots[0];
                const children: FileNode[] = [];
                // @ts-ignore
                for await (const entry of rootHandleRef.current.values()) {
                    children.push({
                        name: entry.name,
                        path: entry.name,
                        type: entry.kind === 'directory' ? 'folder' : 'file',
                        handle: entry
                    });
                }
                children.sort((a, b) => {
                    if (a.type === 'folder' && b.type !== 'folder') return -1;
                    if (a.type !== 'folder' && b.type === 'folder') return 1;
                    return a.name.localeCompare(b.name);
                });
                const stagedPaths = [
                    ...openFilesRef.current
                        .filter((f) => !f.isDiff && isFileInProject(f.path, activeRoot))
                        .map((f) => f.path),
                    ...pendingPatchesRef.current
                        .filter((p) => isFileInProject(p.filePath, activeRoot))
                        .map((p) => p.filePath),
                ];
                setFileTree(() => mergePendingFilesIntoTree(children, stagedPaths, activeRoot));
            }
        } catch (err) {
            console.error('Failed to refresh file tree:', err);
        }
    };

    return {
        loadWorkspaceTreeAndFiles,
        restoreSavedTabs,
        openProjectFolder,
        handleLoadDirectory,
        refreshWorkspaceFiles,
        handleAddWorkspaceFolder,
        handleRemoveWorkspaceFolder,
        handleOpenWorkspaceFile,
        handleSaveWorkspaceFile,
        insertFileIntoTree,
        createNewFile,
        handleOpenFile,
        handleOpenNewFileDialog,
        handleConfirmCreateFile,
        handleConfirmCreateProject,
        handleCreateFileInDir,
        handleCreateFolderInDir,
        handleRenamePath,
        handleDeletePath,
        handleSelectFolder,
        loadChildren,
        toggleFolder,
        openFile,
        refreshFileTree,
    };
}
