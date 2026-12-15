import React, { useState, useRef, useEffect, useCallback } from 'react';
import { registerInlineCompletionProvider } from './InlineCompletionProvider';
import * as monaco from 'monaco-editor';
import { ensureMonacoConfigured } from '../../lib/monacoSetup';

// Configure @monaco-editor/react and explicit Vite Monaco workers cleanly for both dev & prod.
ensureMonacoConfigured();

import { EditorStateManager } from './editor-core/editorStateManager';
import type { EditorStage, ImplementationPlan, PatchEntry } from './editor-core/types';
import { computeDiffHunks, applyHunkAcceptance, applyHunkRejection, computeChangedLinesFromHunks, type DiffHunk } from './editor-core/hunkDiff';
import { parseMergeConflicts, resolveMergeConflictBlock, resolveAllMergeConflicts, type MergeConflictBlock, type MergeConflictResolution } from './editor-core/mergeConflict';

import { CustomTitleBar } from './CustomTitleBar';
import { EditorSidebarPane } from './EditorSidebarPane';
import { AgentPanel, type SendMessageAttachments } from './AgentPanel';
import { StatusBar } from './StatusBar';
import type { SettingsTabId } from '../Settings/UnifiedSettingsModal';
import type { QuickFileItem, PaletteCommand } from './QuickOpenModal';
import type { ProblemItem, OutputLogItem, DebugConsoleEntry } from './TerminalPanel';
import type { DetectedTask, DebugLaunchConfig, DebugStackFrame, DiscoveredTestSuite, DiscoveredTestCase, TestRunResult, AcpAgentEntry, ContextSkillItem, ArtifactRecord, BrowserStateSnapshot } from '../../types/electron';
import type { ManagedAgentRun } from './AgentManagerModal';
import { extractPlanBlock, buildApprovedPlanPrompt } from './artifactHelpers';
import {
    openTab,
    closeTab,
    markTabModified,
    resolveSplitAfterClose,
    formatTextDeterministic,
    createInitialEditorGrid,
    splitEditorGroup,
    closeEditorGroup,
    setGroupActiveFile,
    setSplitGroupSizes,
    closeTabInGroup,
    moveTabBetweenGroups,
    replaceMissingFileInGrid,
    collectGridGroups,
    type EditorGroupNode,
    type SplitDirection,
} from './tabManager';
import { registerMonacoThemes, convertVsCodeThemeToMonaco, sanitizeExtensionThemeId } from '../../theme/monacoThemes';
import type { ThemeMode } from '../../theme/tokens';
import type { AgentStatus, AgentEngineMode, AgentPlanningMode, ProviderSettingsConfig, TimelineEntry, DiffSummary, PlanStep, FileSnapshot, AgentChatSession, ModelOption, FileChangeRecord, ToolCallItem, ImageAttachment, ContextFileAttachment, PendingCommandApproval } from './codeAgentTypes';
import { AVAILABLE_MODELS, DEFAULT_PROVIDER_SETTINGS, pickFallbackSuggestion, resolveClassicProviderOverrides } from './codeAgentTypes';
import { computeRunTokenUsage } from '../../lib/tokenCostTracker';
import {
    WORKBENCH_PREFS_EVENT,
    applyAccessibilityToDocument,
    announceAccessibilityMessage,
    getActiveProfile,
    getEffectiveShortcut,
    loadProfilesState,
    matchesShortcut,
    saveProfilesState,
    switchActiveProfile,
    type ProfilesStoreState,
} from '../../lib/workbenchPrefs';
import { api } from '../../lib/api';
import { useDebugAndTestController } from './useDebugAndTestController';
import { useDiffAndConflictController } from './useDiffAndConflictController';
import { useInlineEditController } from './useInlineEditController';
import { useCheckpointAndTabController } from './useCheckpointAndTabController';
import { usePlanAndPatchController } from './usePlanAndPatchController';
import { useProjectPagesController } from './useProjectPagesController';
import { useWorkbenchCommands } from './useWorkbenchCommands';
import { useSourceControlAndTasksController } from './useSourceControlAndTasksController';
import { useChatSessionAndModelController } from './useChatSessionAndModelController';
import { safeCopyToClipboard } from '../../lib/clipboard';
import { safeSet, safeGet, safeRemove } from '../../lib/safeStorage';
import { getLanguageForFile, isBinaryFile } from '../../lib/languageMap';
import { ProjectPagesTabBar, CodeProjectPage } from './ProjectPagesTabBar';
import type { NewProjectConfig } from './NewProjectModal';
import { registerLanguageCompletions } from './languages/registerLanguageCompletions';
import { registerLspBridge, lspDidOpen, lspDidChange, lspDidClose } from './languages/registerLspBridge';
import { useExtensionHost } from './useExtensionHost';
import { CodeEditorModals } from './CodeEditorModals';

import { EditorCenterColumn } from './EditorCenterColumn';
import { useWorkspaceTreeController } from './useWorkspaceTreeController';
import { resolveComposerPrompt, getAllSlashCommands, loadSavedPrompts, parseMentionTokens } from './mentionSlashTypes';
import {
    isSamePath,
    isFileInProject,
    resolveRootForFile,
    haltTurnProgress,
    buildVirtualFileTree,
    mergePendingFilesIntoTree,
    updateNodeChildrenHelper,
    markNodeErrorHelper,
    type FileNode,
} from './workspaceTreeHelpers';

import {
    createDefaultSession,
    hasMeaningfulChatHistory,
    hydrateWorkbenchStateFromDisk,
    scheduleWorkbenchDiskSync,
    serializeOpenFileForStorage,
    hydrateFilesAndPendingPatches,
    normalizePathKey,
    loadProjectChatSessions,
    saveProjectChatSessions,
    type OpenFile,
} from './sessionPersistence';

import './obsidian-pro.css';

import { useEditorTabsAndSplitController } from './useEditorTabsAndSplitController';
import { useAgentExecutionController } from './useAgentExecutionController';

interface CodeEditorViewProps {
    onClose: () => void;
    initialProjectPath?: string | null;
    isSidebarCollapsed?: boolean;
    isActive?: boolean;
}

const getLanguage = getLanguageForFile;

// Safe localStorage helper to prevent QuotaExceededError crashes
const safeSetLocalStorage = safeSet;

function CodeEditorViewInner({ onClose, initialProjectPath = null, isSidebarCollapsed = false, isActive = true }: CodeEditorViewProps) {
    const hadLocalPagesRef = useRef<boolean>(Boolean(safeGet('neural_code_project_pages')));
    const diskHydratedRef = useRef<boolean>(false);

    const [projectPages, setProjectPages] = useState<CodeProjectPage[]>(() => {
        try {
            const saved = safeGet('neural_code_project_pages');
            if (saved) {
                const parsed: CodeProjectPage[] = JSON.parse(saved);
                if (Array.isArray(parsed) && parsed.length > 0) {
                    // Sanitize: ensure each project page only has files that belong to it
                    return parsed.map(page => {
                        const validFiles = (page.openFiles || []).filter(f => isFileInProject(f.path, page.path, page.extraRoots));
                        const validActive = page.activeFile && isFileInProject(page.activeFile, page.path, page.extraRoots)
                            ? page.activeFile
                            : (validFiles.length > 0 ? validFiles[0].path : null);
                        return {
                            ...page,
                            extraRoots: Array.isArray(page.extraRoots) ? page.extraRoots.filter(Boolean) : undefined,
                            openFiles: validFiles,
                            activeFile: validActive,
                            sidebarWidth: typeof page.sidebarWidth === 'number' ? Math.max(160, Math.min(600, page.sidebarWidth)) : 260,
                            agentWidth: typeof page.agentWidth === 'number' ? Math.max(240, Math.min(750, page.agentWidth)) : 320,
                            terminalHeight: typeof page.terminalHeight === 'number' ? Math.max(100, Math.min(700, page.terminalHeight)) : 320,
                            showSidebar: typeof page.showSidebar === 'boolean' ? page.showSidebar : true,
                            showAgent: typeof page.showAgent === 'boolean' ? page.showAgent : true,
                            terminalOpen: typeof page.terminalOpen === 'boolean' ? page.terminalOpen : false,
                            chatSessions: Array.isArray(page.chatSessions) ? page.chatSessions : undefined,
                            activeSessionId: page.activeSessionId || undefined
                        };
                    });
                }
            }
        } catch {}
        try {
            const rawSession = localStorage.getItem('codeEditorSession');
            if (rawSession) {
                const sess = JSON.parse(rawSession);
                if (sess?.rootPath) {
                    const name = sess.rootPath.split(/[\\/]/).pop() || 'Workspace';
                    const sessExtra: string[] | undefined = Array.isArray(sess.extraRoots) ? sess.extraRoots.filter(Boolean) : undefined;
                    const validFiles = (sess.openFiles || []).filter((f: any) => isFileInProject(f?.path, sess.rootPath, sessExtra));
                    return [{
                        id: 'proj-1',
                        name,
                        path: sess.rootPath,
                        extraRoots: sessExtra,
                        openFiles: validFiles,
                        activeFile: sess.activeFile && isFileInProject(sess.activeFile, sess.rootPath, sessExtra) ? sess.activeFile : null,
                        sidebarWidth: 260,
                        agentWidth: 320,
                        terminalHeight: 320,
                        showSidebar: true,
                        showAgent: true,
                        terminalOpen: false
                    }];
                }
            }
        } catch {}
        const isPackagedApp = Boolean((typeof window !== 'undefined' && (window.electronAPI || (window as any).api)?.system?.isPackaged)) || (typeof window !== 'undefined' && window.location?.protocol === 'file:');
        return [{
            id: 'proj-1',
            name: isPackagedApp ? 'Workspace 1' : 'My AI Agent',
            path: isPackagedApp ? '' : 'D:\\All Projects\\My AI Agent',
            openFiles: [],
            activeFile: null,
            sidebarWidth: 260,
            agentWidth: 320,
            terminalHeight: 320,
            showSidebar: true,
            showAgent: true,
            terminalOpen: false
        }];
    });

    const [activeProjectPageId, setActiveProjectPageId] = useState<string>(() => {
        try {
            const savedId = safeGet('neural_code_active_project_id');
            if (savedId) return savedId;
        } catch {}
        return '';
    });

    const initialActivePage = (projectPages.find(p => p.id === activeProjectPageId) || projectPages[0]) as CodeProjectPage | undefined;

    const [rootPath, setRootPath] = useState<string | null>(null);
    const [extraRoots, setExtraRoots] = useState<string[]>([]);
    const workspaceRoots = React.useMemo(() => {
        const raw = [rootPath, ...extraRoots].filter((r): r is string => Boolean(r && r.trim()));
        const seen = new Set<string>();
        const out: string[] = [];
        for (const r of raw) {
            const key = normalizePathKey(r);
            if (!seen.has(key)) {
                seen.add(key);
                out.push(r);
            }
        }
        return out;
    }, [rootPath, extraRoots]);
    const [fileTree, setFileTree] = useState<FileNode[]>([]);
    const fileTreeRef = useRef<FileNode[]>(fileTree);
    const [openFiles, setOpenFiles] = useState<OpenFile[]>([]);
    const [activeFile, setActiveFile] = useState<string | null>(null);
    const [agentMessages, setAgentMessages] = useState<{ role: 'user' | 'agent'; text: string }[]>([
        { role: 'agent', text: 'Hello! I can:\n• Generate new code\n• Explain code\n• Debug & refactor\n\nTry: "create a calculator"' }
    ]);
    const [isLoading, setIsLoading] = useState(false);
    const [terminalOpen, setTerminalOpen] = useState<boolean>(() => {
        return typeof initialActivePage?.terminalOpen === 'boolean' ? initialActivePage.terminalOpen : false;
    });
    const [terminalHeight, setTerminalHeight] = useState<number>(() => {
        if (typeof initialActivePage?.terminalHeight === 'number') {
            return initialActivePage.terminalHeight;
        }
        const saved = localStorage.getItem('neural_code_terminal_height') || localStorage.getItem('obsidian_terminal_height');
        const parsed = saved ? Number(saved) : NaN;
        return Number.isFinite(parsed) ? Math.max(100, Math.min(700, parsed)) : 320;
    });
    const [terminalMaximized, setTerminalMaximized] = useState<boolean>(false);
    const [activeMenu, setActiveMenu] = useState<string | null>(null);
    const [showSidebar, setShowSidebar] = useState<boolean>(() => {
        return typeof initialActivePage?.showSidebar === 'boolean' ? initialActivePage.showSidebar : true;
    });
    const [showAgent, setShowAgent] = useState<boolean>(() => {
        return typeof initialActivePage?.showAgent === 'boolean' ? initialActivePage.showAgent : true;
    });

    const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
        if (typeof initialActivePage?.sidebarWidth === 'number') {
            return initialActivePage.sidebarWidth;
        }
        const saved = localStorage.getItem('neural_code_sidebar_width') || localStorage.getItem('obsidian_sidebar_width');
        const parsed = saved ? Number(saved) : NaN;
        return Number.isFinite(parsed) ? Math.max(160, Math.min(600, parsed)) : 260;
    });

    const [agentWidth, setAgentWidth] = useState<number>(() => {
        if (typeof initialActivePage?.agentWidth === 'number') {
            return initialActivePage.agentWidth;
        }
        const saved = localStorage.getItem('neural_code_agent_width') || localStorage.getItem('obsidian_agent_width');
        const parsed = saved ? Number(saved) : NaN;
        return Number.isFinite(parsed) ? Math.max(240, Math.min(750, parsed)) : 320;
    });
    const rootHandleRef = useRef<FileSystemDirectoryHandle | null>(null);
    const messagesEndRef = useRef<HTMLDivElement>(null);
    const messagesScrollRef = useRef<HTMLDivElement>(null);

    const [diffPreviewOpen, setDiffPreviewOpen] = useState(false);
    const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);

    // Editor-local deterministic state (no silent disk mutation)
    const editorStateRef = useRef<EditorStateManager>(new EditorStateManager());
    const [editorStage, setEditorStage] = useState<EditorStage>('idle');
    const [stageMessage, setStageMessage] = useState<string>('');
    const [pendingPlan, setPendingPlan] = useState<ImplementationPlan | null>(null);
    const [showPlanModal, setShowPlanModal] = useState(false);
    const [pendingPatches, setPendingPatches] = useState<PatchEntry[]>([]);
    const [pendingCommandApproval, setPendingCommandApproval] = useState<PendingCommandApproval | null>(null);
    const [autoApproveCommands, setAutoApproveCommands] = useState<boolean>(false);
    const [lastRefactorRequest] = useState<string>('');
    const [changedFiles, setChangedFiles] = useState<Set<string>>(new Set());
    const [aiChangedLinesByFile, setAiChangedLinesByFile] = useState<Record<string, number[]>>({});
    const rootPathRef = useRef<string | null>(rootPath);
    const extraRootsRef = useRef<string[]>(extraRoots);
    const workspaceRootsRef = useRef<string[]>(workspaceRoots);
    const activeFileRef = useRef<string | null>(activeFile);
    useEffect(() => { activeFileRef.current = activeFile; }, [activeFile]);
    const openFilesRef = useRef<OpenFile[]>(openFiles);
    const pendingPatchesRef = useRef<PatchEntry[]>(pendingPatches);
    const changedFilesRef = useRef<Set<string>>(changedFiles);
    const lspChangeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const onGoToFileRef = useRef<((filePath: string, line: number, column?: number) => Promise<void>) | null>(null);
    const onOpenFileRef = useRef<((node: { name: string; path: string; type?: 'file' | 'folder' }) => Promise<void>) | null>(null);
    const executeAgentPromptRef = useRef<((promptText: string, options?: any) => Promise<void>) | null>(null);
    const refreshFileTreeRef = useRef<() => Promise<void>>(async () => {});
    const refreshGitStatusRef = useRef<(targetPath?: string) => Promise<void>>(async () => {});
    const closeFileRef = useRef<(filePath: string) => void>(() => {});
    const saveFileToBackendRef = useRef<(path: string, content: string, filename?: string) => Promise<void>>(async () => {});
    const clearAIDecorationsRef = useRef<() => void>(() => {});
    const showCacheCostReportRef = useRef<((label?: string) => Promise<void>) | null>(null);
    const liveRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const liveRefreshInFlightRef = useRef<boolean>(false);
    const liveRefreshQueuedRef = useRef<boolean>(false);
    const scheduleLiveWorkspaceRefreshRef = useRef<(delayMs?: number) => void>(() => {});
    useEffect(() => { rootPathRef.current = rootPath; }, [rootPath]);
    useEffect(() => { extraRootsRef.current = extraRoots; }, [extraRoots]);
    useEffect(() => { workspaceRootsRef.current = workspaceRoots; }, [workspaceRoots]);
    useEffect(() => { fileTreeRef.current = fileTree; }, [fileTree]);
    useEffect(() => { openFilesRef.current = openFiles; }, [openFiles]);
    useEffect(() => { pendingPatchesRef.current = pendingPatches; }, [pendingPatches]);
    useEffect(() => { changedFilesRef.current = changedFiles; }, [changedFiles]);

    // Ensure open or staged AI files always appear in the active disk WORKSPACE tree
    useEffect(() => {
        if (workspaceRoots.length === 0) return;
        const extraPaths = [
            ...openFiles.filter((f) => !f.isDiff && isFileInProject(f.path, workspaceRoots)).map((f) => f.path),
            ...pendingPatches.filter((p) => isFileInProject(p.filePath, workspaceRoots)).map((p) => p.filePath),
        ];
        if (extraPaths.length === 0) return;
        setFileTree((prev) => mergePendingFilesIntoTree(prev, extraPaths, workspaceRoots));
    }, [workspaceRoots, openFiles, pendingPatches]);
    const decorationsRef = useRef<string[]>([]);
    const syncHunkPositionsRef = useRef<() => void>(() => {});
    const syncConflictPositionsRef = useRef<() => void>(() => {});
    const syncMonacoMarkersRef = useRef<(m: typeof monaco) => void>(() => {});
    const handleRequestCloseTabRef = useRef<(filePath: string) => void>(() => {});
    const handleToggleBreakpointRef = useRef<(filePath: string, line: number) => void>(() => {});
    const handleOpenOrCreateProjectRef = useRef<((folderPath: string, initialExtraRoots?: string[], customName?: string) => Promise<void>) | null>(null);
    const handleCreatePageFromFolderRef = useRef<(() => Promise<void>) | null>(null);
    const [editorMountedSeq, setEditorMountedSeq] = useState(0);
    const [splitEditorFile, setSplitEditorFile] = useState<string | null>(null);
    const [focusedEditorPane, setFocusedEditorPane] = useState<'primary' | 'split'>('primary');
    const splitEditorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
    const [editorGrid, setEditorGrid] = useState<EditorGroupNode>(() => createInitialEditorGrid(null).root);
    const [focusedGroupId, setFocusedGroupId] = useState<string>('group-primary');
    const [formatOnSave, setFormatOnSave] = useState<boolean>(() => safeGet('shilpi_format_on_save') === '1');
    const formatOnSaveRef = useRef<boolean>(formatOnSave);
    formatOnSaveRef.current = formatOnSave;
    const inlineProviderDisposableRef = useRef<monaco.IDisposable | null>(null);
    const markerDisposableRef = useRef<monaco.IDisposable | null>(null);
    const monacoApiRef = useRef<typeof monaco>(monaco);
    const abortControllerRef = useRef<AbortController | null>(null);

    const isActiveRef = useRef<boolean>(isActive);
    isActiveRef.current = isActive;

    // Keep editorGrid synchronized with activeFile & openFiles
    useEffect(() => {
        setEditorGrid((prev) => {
            if (openFiles.length === 0) {
                return createInitialEditorGrid(null).root;
            }
            let next = setGroupActiveFile(prev, 'group-primary', activeFile);
            const openSet = new Set(openFiles.map((f) => f.path));
            for (const g of collectGridGroups(next)) {
                if (g.id !== 'group-primary' && g.activeTab && !openSet.has(g.activeTab)) {
                    next = replaceMissingFileInGrid(next, g.activeTab, activeFile);
                }
            }
            return next;
        });
    }, [activeFile, openFiles]);

    // Sync secondary OS window file saves back into open tabs
    useEffect(() => {
        const unsub = (window.electronAPI as any)?.window?.onDetachedSaved?.((ev: { filePath: string; content: string }) => {
            if (!ev?.filePath) return;
            setOpenFiles((prev) =>
                prev.map((f) =>
                    isSamePath(f.path, ev.filePath)
                        ? { ...f, content: ev.content, modified: false }
                        : f
                )
            );
        });
        return () => {
            if (typeof unsub === 'function') unsub();
        };
    }, []);

    // Re-layout Monaco editor and Terminal cleanly whenever switching back from another agent
    useEffect(() => {
        if (!isActive) return;
        const raf = window.requestAnimationFrame(() => {
            editorRef.current?.layout();
            splitEditorRef.current?.layout();
            window.dispatchEvent(new Event('resize'));
        });
        return () => window.cancelAnimationFrame(raf);
    }, [isActive]);

    // Re-layout Monaco when active file, restored file content, or split grid layout changes
    useEffect(() => {
        const raf = window.requestAnimationFrame(() => {
            editorRef.current?.layout();
            splitEditorRef.current?.layout();
        });
        return () => window.cancelAnimationFrame(raf);
    }, [activeFile, editorGrid]);

    // Emit agent working state so sidebar dot displays only when actually doing work
    useEffect(() => {
        const isRunning = isLoading || editorStage === 'planning' || editorStage === 'generating_patch' || editorStage === 'validating';
        window.dispatchEvent(new CustomEvent('agent:status', { detail: { agentId: 'coding', isWorking: isRunning } }));
    }, [isLoading, editorStage]);

    const [activeSidebarTab, setActiveSidebarTab] = useState<'explorer' | 'search' | 'git' | 'debug' | 'testing' | 'extensions'>('explorer');
    const [installedExtensions, setInstalledExtensions] = useState<any[]>([]);
    const [customMonacoThemeId, setCustomMonacoThemeId] = useState<string | null>(() => {
        try { return localStorage.getItem('neural_custom_monaco_theme') || null; } catch { return null; }
    });
    const [notebookRawModeFiles, setNotebookRawModeFiles] = useState<Record<string, boolean>>({});

    const applyExtensionTheme = useCallback(async (extensionId: string, themePath: string, label: string) => {
        try {
            const rawTheme = await api?.extensions?.getTheme?.({ extensionId, themePath });
            if (!rawTheme) return;
            const monacoTheme = convertVsCodeThemeToMonaco(rawTheme);
            const id = sanitizeExtensionThemeId(extensionId, label);
            const m = monacoApiRef.current || monaco;
            m.editor.defineTheme(id, monacoTheme);
            monaco.editor.defineTheme(id, monacoTheme);
            m.editor.setTheme(id);
            monaco.editor.setTheme(id);
            setCustomMonacoThemeId(id);
            try {
                localStorage.setItem('neural_custom_monaco_theme', id);
                localStorage.setItem('neural_custom_monaco_theme_payload', JSON.stringify({ id, theme: monacoTheme }));
            } catch {}
        } catch (err) {
            console.warn('[extensions] Failed to apply extension theme:', err);
        }
    }, []);

    const refreshExtensions = useCallback(async () => {
        try {
            if (api?.extensions?.list) {
                const list = await api.extensions.list(rootPath || undefined);
                if (Array.isArray(list)) {
                    setInstalledExtensions(list.filter((e: any) => e.installed && e.enabled));
                }
            }
        } catch (err) {
            console.warn('[extensions] Failed to query extensions:', err);
        }
    }, [rootPath]);

    useEffect(() => {
        refreshExtensions();
    }, [refreshExtensions]);
    const updateFileContentRef = useRef<(path: string, content: string) => void>(() => {});
    const formatActiveDocRef = useRef<() => void>(() => {});
    const [gitBranch, setGitBranch] = useState<string>('');
    const [gitSyncCounts, setGitSyncCounts] = useState<{ ahead: number; behind: number }>({ ahead: 0, behind: 0 });
    const [isGitDirty, setIsGitDirty] = useState<boolean>(false);
    const [gitChangeCount, setGitChangeCount] = useState<number>(0);
    const [gitFileStatuses, setGitFileStatuses] = useState<Record<string, 'A' | 'M' | 'U'>>({});
    const [showGitGraph, setShowGitGraph] = useState<boolean>(false);

    const extensionHost = useExtensionHost({
        workspaceRoots,
        activeFile,
        openFiles,
        monacoApiRef,
        onUpdateFileContent: (fp, next) => updateFileContentRef.current(fp, next),
        onOpenGitGraph: () => setShowGitGraph(true),
        onFormatFallback: () => formatActiveDocRef.current(),
    });

    const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
        return (localStorage.getItem('neural_code_theme') as ThemeMode) || 'light';
    });
    const [fontSize, setFontSize] = useState<number>(() => {
        return Number(localStorage.getItem('neural_code_font_size')) || 13;
    });
    const [tabSize, setTabSize] = useState<number>(() => {
        return Number(localStorage.getItem('neural_code_tab_size')) || 2;
    });
    const [minimap, setMinimap] = useState<boolean>(() => {
        return localStorage.getItem('neural_code_minimap_v2') !== 'false';
    });
    const [agentEngine, setAgentEngine] = useState<AgentEngineMode>(() => {
        const saved = localStorage.getItem('codeAgent_engine');
        if (saved === 'opencode' || saved === 'classic' || saved === 'auto' || saved?.startsWith('acp:')) {
            return saved as AgentEngineMode;
        }
        return 'auto';
    });
    const [providerSettings, setProviderSettings] = useState<ProviderSettingsConfig>(() => {
        try {
            const raw = localStorage.getItem('codeAgent_provider_settings');
            if (raw) {
                return { ...DEFAULT_PROVIDER_SETTINGS, ...JSON.parse(raw) };
            }
        } catch {
            // ignore storage parse error
        }
        return { ...DEFAULT_PROVIDER_SETTINGS };
    });
    const agentEngineRef = useRef<AgentEngineMode>(agentEngine);
    const providerSettingsRef = useRef<ProviderSettingsConfig>(providerSettings);
    const activeEngineInRunRef = useRef<'opencode' | 'classic' | 'acp'>('classic');
    const activeOpencodeRunIdRef = useRef<string | null>(null);
    const activeAcpRunIdRef = useRef<string | null>(null);
    const [showSettingsModal, setShowSettingsModal] = useState<boolean>(false);
    const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTabId>('routing');
    const [acpAgents, setAcpAgents] = useState<AcpAgentEntry[]>([]);
    const [contextSkills, setContextSkills] = useState<ContextSkillItem[]>([]);
    const [planningMode, setPlanningMode] = useState<AgentPlanningMode>(() =>
        localStorage.getItem('codeAgent_planning_mode') === 'plan' ? 'plan' : 'fast'
    );
    const planningModeRef = useRef<AgentPlanningMode>(planningMode);
    useEffect(() => {
        planningModeRef.current = planningMode;
        safeSet('codeAgent_planning_mode', planningMode);
    }, [planningMode]);
    const [artifacts, setArtifacts] = useState<ArtifactRecord[]>([]);
    const [showArtifactViewer, setShowArtifactViewer] = useState<boolean>(false);
    const [activeArtifactId, setActiveArtifactId] = useState<string | null>(null);
    const [showAgentManager, setShowAgentManager] = useState<boolean>(false);
    const [managedAgents, setManagedAgents] = useState<ManagedAgentRun[]>([]);
    const [managerBanner, setManagerBanner] = useState<{ runId: string; text: string; needsApproval?: boolean } | null>(null);
    const [schedulerAlert, setSchedulerAlert] = useState<{ taskId: string; text: string } | null>(null);
    const [browserState, setBrowserState] = useState<BrowserStateSnapshot>({
        isOpen: false,
        backendMode: 'embedded',
        controlMode: 'idle',
        agentControlling: false,
        currentUrl: 'about:blank',
        pageTitle: 'Shilpi Browser',
        canGoBack: false,
        canGoForward: false,
        isLoading: false,
        recording: false,
        recordingFramesCount: 0,
        consoleLogs: [],
        cdpAvailable: false,
        guestAttached: false,
    });
    const workerCancelMapRef = useRef<Map<string, () => void>>(new Map());
    const lastRecordedTestRunRef = useRef<string>('');
    const openSettingsTab = useCallback((tab: SettingsTabId = 'routing') => {
        setSettingsInitialTab(tab);
        setShowSettingsModal(true);
    }, []);
    const [profilesState, setProfilesState] = useState<ProfilesStoreState>(() => loadProfilesState());
    const activeProfile = getActiveProfile(profilesState);

    useEffect(() => {
        applyAccessibilityToDocument(activeProfile.settings.accessibility, activeProfile.settings.locale);
    }, [activeProfile.settings.accessibility, activeProfile.settings.locale]);

    useEffect(() => {
        const syncPrefs = () => setProfilesState(loadProfilesState());
        window.addEventListener(WORKBENCH_PREFS_EVENT, syncPrefs);
        return () => window.removeEventListener(WORKBENCH_PREFS_EVENT, syncPrefs);
    }, []);
    const [showTaskRunnerModal, setShowTaskRunnerModal] = useState<boolean>(false);
    const [showDiagnosticsModal, setShowDiagnosticsModal] = useState<boolean>(false);
    const [showNewProjectModal, setShowNewProjectModal] = useState<boolean>(false);
    const [showNewFileModal, setShowNewFileModal] = useState<boolean>(false);
    const [newFileTargetDir, setNewFileTargetDir] = useState<string | null>(null);
    const [detectedProject, setDetectedProject] = useState<any>(null);
    const [buildStamp, setBuildStamp] = useState<string>('557059e · 2026-11-15');
    const [detectedTasks, setDetectedTasks] = useState<DetectedTask[]>([]);
    const [problems, setProblems] = useState<ProblemItem[]>([]);
    const [outputLogs, setOutputLogs] = useState<OutputLogItem[]>([]);
    const [requestedTerminalView, setRequestedTerminalView] = useState<{ view: 'problems' | 'output' | 'agent' | 'terminal' | 'ports' | 'debug'; nonce: number } | null>(null);
    const {
        breakpoints,
        debugStatus,
        debugConfigs,
        selectedDebugConfigId,
        setSelectedDebugConfigId,
        debugStackFrames,
        activeDebugFrameId,
        debugStoppedLoc,
        debugConsoleLogs,
        setDebugConsoleLogs,
        testSuites,
        testResultsById,
        setTestResultsById,
        testRunning,
        testDiscovering,
        testOutputLogs,
        setTestOutputLogs,
        testRunSummary,
        setTestRunSummary,
        testFailCount,
        handleToggleBreakpoint,
        handleToggleBreakpointEnabled,
        handleRemoveBreakpoint,
        handleClearBreakpoints,
        refreshDebugConfigs,
        handleStartDebug,
        handleStopDebug,
        handleRestartDebug,
        handleContinueDebug,
        handlePauseDebug,
        handleStepOver,
        handleStepInto,
        handleStepOut,
        handleSelectDebugFrame,
        handleDebugEvaluate,
        handleOpenLaunchJson,
        discoverTests,
        handleRunAllTests,
        handleRunTestSuite,
        handleRunSingleTest,
        handleStopTests,
        handleDebugTest,
        handleAskAgentToFixTest,
    } = useDebugAndTestController({
        editorRef,
        activeFile,
        workspaceRoots,
        rootPath,
        openFilesRef,
        onGoToFileRef,
        executeAgentPromptRef,
        onOpenFileRef,
        setTerminalOpen,
        setRequestedTerminalView,
        setShowSidebar,
        setActiveSidebarTab,
        setShowAgent,
    });
    handleToggleBreakpointRef.current = handleToggleBreakpoint;

    // ─── Phase B: Workspace files & context (for @mentions) ─────────
    const [workspaceFileList, setWorkspaceFileList] = useState<string[]>([]);
    const [workspaceFolderList, setWorkspaceFolderList] = useState<string[]>([]);
    const [terminalLastOutput, setTerminalLastOutput] = useState('');
    const [editorSelectionText, setEditorSelectionText] = useState('');
    const [editorSelectionRange, setEditorSelectionRange] = useState<{ start: number; end: number } | undefined>(undefined);
    const [gitDiffFiles, setGitDiffFiles] = useState<string[]>([]);

    const [isDraggingSidebar, setIsDraggingSidebar] = useState<boolean>(false);
    const [isDraggingAgent, setIsDraggingAgent] = useState<boolean>(false);
    const [isDraggingTerminal, setIsDraggingTerminal] = useState<boolean>(false);
    const isSwitchingProjectRef = useRef<boolean>(false);

    // Fetch build stamp and listen for workspace IPC logs
    useEffect(() => {
        api.workspace?.getBuildStamp?.().then((stamp: any) => {
            if (stamp?.commit) {
                setBuildStamp(`${stamp.commit} · ${stamp.builtAt}`);
            }
        }).catch(() => {});

        const unsubscribe = api.workspace?.onIpcLog?.((record: any) => {
            setOutputLogs(prev => [...prev.slice(-100), {
                id: `log-${record.timestamp}-${Math.random()}`,
                channel: 'Neural Workspace',
                text: `[${record.channel}] path="${record.resolvedPath}" count=${record.entryCount ?? 0}${record.error ? ' error=' + record.error : ''}`,
                timestamp: record.timestamp
            }]);
        });
        return () => { unsubscribe?.(); };
    }, []);

    useEffect(() => {
        if (themeMode === 'dark') {
            document.documentElement.classList.add('dark');
            document.body.classList.add('dark');
        } else {
            document.documentElement.classList.remove('dark');
            document.body.classList.remove('dark');
        }
        safeSetLocalStorage('neural_code_theme', themeMode);
    }, [themeMode]);

    useEffect(() => {
        safeSetLocalStorage('neural_code_font_size', String(fontSize));
    }, [fontSize]);

    useEffect(() => {
        safeSetLocalStorage('neural_code_tab_size', String(tabSize));
    }, [tabSize]);

    useEffect(() => {
        safeSetLocalStorage('neural_code_minimap_v2', String(minimap));
        safeSetLocalStorage('neural_code_minimap', String(minimap));
        if (editorRef.current) {
            editorRef.current.updateOptions({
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
            });
            editorRef.current.layout();
        }
    }, [minimap, activeFile, editorMountedSeq]);

    const dragStartRef = useRef<{
        type: 'sidebar' | 'agent' | 'terminal';
        startX: number;
        startY: number;
        startSidebarW: number;
        startAgentW: number;
        startTerminalH: number;
        currentSidebarW: number;
        currentAgentW: number;
        currentTerminalH: number;
    } | null>(null);

    useEffect(() => {
        const handleMouseMove = (e: MouseEvent) => {
            if (!dragStartRef.current) return;

            if (dragStartRef.current.type === 'sidebar') {
                const delta = e.clientX - dragStartRef.current.startX;
                const minSidebarW = 160;
                const reservedRight = (showAgent ? agentWidth : 0) + 120 + 260;
                const maxSidebarW = Math.max(minSidebarW, Math.min(600, window.innerWidth - reservedRight));
                const newW = Math.max(minSidebarW, Math.min(maxSidebarW, Math.round(dragStartRef.current.startSidebarW + delta)));
                dragStartRef.current.currentSidebarW = newW;
                setSidebarWidth(newW);
            } else if (dragStartRef.current.type === 'agent') {
                const delta = dragStartRef.current.startX - e.clientX;
                const minAgentW = 240;
                const reservedLeft = (showSidebar ? sidebarWidth : 0) + 120 + 260;
                const maxAgentW = Math.max(minAgentW, Math.min(750, window.innerWidth - reservedLeft));
                const newW = Math.max(minAgentW, Math.min(maxAgentW, Math.round(dragStartRef.current.startAgentW + delta)));
                dragStartRef.current.currentAgentW = newW;
                setAgentWidth(newW);
            } else if (dragStartRef.current.type === 'terminal') {
                const delta = dragStartRef.current.startY - e.clientY;
                const minTerminalH = 100;
                const maxTerminalH = Math.max(minTerminalH, Math.min(700, Math.floor(window.innerHeight * 0.75)));
                const newH = Math.max(minTerminalH, Math.min(maxTerminalH, Math.round(dragStartRef.current.startTerminalH + delta)));
                dragStartRef.current.currentTerminalH = newH;
                setTerminalHeight(newH);
            }
        };

        const handleMouseUp = () => {
            if (dragStartRef.current && activeProjectPageId) {
                const finalSidebarW = dragStartRef.current.currentSidebarW;
                const finalAgentW = dragStartRef.current.currentAgentW;
                const finalTerminalH = dragStartRef.current.currentTerminalH;
                setProjectPages(prev => prev.map(p => {
                    if (p.id === activeProjectPageId) {
                        return {
                            ...p,
                            sidebarWidth: finalSidebarW,
                            agentWidth: finalAgentW,
                            terminalHeight: finalTerminalH,
                            showSidebar,
                            showAgent,
                            terminalOpen
                        };
                    }
                    return p;
                }));
            }
            dragStartRef.current = null;
            setIsDraggingSidebar(false);
            setIsDraggingAgent(false);
            setIsDraggingTerminal(false);
            document.body.style.removeProperty('user-select');
            document.body.style.removeProperty('cursor');
            editorRef.current?.layout();
        };

        if (isDraggingSidebar || isDraggingAgent || isDraggingTerminal) {
            document.body.style.userSelect = 'none';
            document.body.style.cursor = isDraggingTerminal ? 'row-resize' : 'col-resize';
            window.addEventListener('mousemove', handleMouseMove, { passive: true });
            window.addEventListener('mouseup', handleMouseUp);
        }
        return () => {
            window.removeEventListener('mousemove', handleMouseMove);
            window.removeEventListener('mouseup', handleMouseUp);
            document.body.style.removeProperty('user-select');
            document.body.style.removeProperty('cursor');
        };
    }, [isDraggingSidebar, isDraggingAgent, isDraggingTerminal, showSidebar, showAgent, sidebarWidth, agentWidth, activeProjectPageId, terminalHeight, terminalOpen]);

    const createDividerMouseDown = (type: 'sidebar' | 'agent' | 'terminal') => (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        dragStartRef.current = {
            type,
            startX: e.clientX,
            startY: e.clientY,
            startSidebarW: sidebarWidth,
            startAgentW: agentWidth,
            startTerminalH: terminalHeight,
            currentSidebarW: sidebarWidth,
            currentAgentW: agentWidth,
            currentTerminalH: terminalHeight,
        };
        if (type === 'sidebar') setIsDraggingSidebar(true);
        else if (type === 'agent') setIsDraggingAgent(true);
        else setIsDraggingTerminal(true);
    };
    const handleMouseDownSidebar = createDividerMouseDown('sidebar');
    const handleMouseDownAgent = createDividerMouseDown('agent');
    const handleMouseDownTerminal = createDividerMouseDown('terminal');

    const currentFile = openFiles.find(f => f.path === activeFile);
    const saveFunctionRef = useRef<() => void>(() => { });
    const activeRunIdRef = useRef<number>(0);
    const hasUserMessages = agentMessages.some(m => m.role === 'user');
    const [cursorPos, setCursorPos] = useState({ line: 1, column: 1 });

    const {
        selectedLlmModel,
        selectedLlmModelRef,
        handleSelectModel,
        discoveredModels,
        modelsLoading,
        refreshCodingModels,
        chatSessions,
        setChatSessions,
        chatSessionsRef,
        activeSessionId,
        setActiveSessionId,
        timeline,
        setTimeline,
        handleNewChat,
        handleSelectSession,
        handleDeleteSession,
        handleRenameSession,
        handleForkSession,
    } = useChatSessionAndModelController({
        projectPages,
        setProjectPages,
        activeProjectPageId,
        initialActivePage,
        rootPath,
        agentEngine,
        agentEngineRef,
        providerSettings,
        setProviderSettings,
        providerSettingsRef,
        isActiveRef,
        terminalHeight,
        sidebarWidth,
        agentWidth,
    });
    const [askBeforeEditing, setAskBeforeEditing] = useState<boolean>(true);
    const preEditSnapshotsRef = useRef<Map<string, { content: string; isNew: boolean }>>(new Map());

    // Phase 2: Core Workspace & Editor state
    const [workspaceFiles, setWorkspaceFiles] = useState<QuickFileItem[]>([]);
    const [quickOpenState, setQuickOpenState] = useState<{ isOpen: boolean; mode: 'files' | 'commands' }>({
        isOpen: false,
        mode: 'files'
    });
    const [closingTabPrompt, setClosingTabPrompt] = useState<{ isOpen: boolean; tab: OpenFile | null }>({
        isOpen: false,
        tab: null
    });
    const [tabContextMenu, setTabContextMenu] = useState<{ x: number; y: number; tabPath: string } | null>(null);
    const [isLanguageModalOpen, setIsLanguageModalOpen] = useState(false);
    const [wordWrap, setWordWrap] = useState<'on' | 'off'>(() => {
        return (localStorage.getItem('neural_code_word_wrap') as 'on' | 'off') || 'on';
    });

    const {
        inlineEditVisible,
        inlineEditStatus,
        inlineEditData,
        handleInlineEditOpenRef,
        composerDraftRequest,
        setComposerDraftRequest,
        handleSelectionCodeActionRef,
        handleInlineEditOpen,
        handleInlineEditSubmit,
        handleInlineEditAccept,
        handleInlineEditReject,
    } = useInlineEditController({
        editorRef,
        activeFileRef,
        openFilesRef,
        workspaceRootsRef,
        rootPathRef,
        rootPath,
        selectedLlmModelRef,
        selectedLlmModel,
        setOpenFiles,
        setShowAgent,
        setQuickOpenState,
        lspDidChange,
        executeAgentPromptRef,
    });

    // Close tab context menu on outside click or escape
    useEffect(() => {
        if (!tabContextMenu) return;
        const handleDismiss = () => setTabContextMenu(null);
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setTabContextMenu(null);
        };
        window.addEventListener('click', handleDismiss);
        window.addEventListener('contextmenu', handleDismiss);
        window.addEventListener('keydown', handleKeyDown);
        return () => {
            window.removeEventListener('click', handleDismiss);
            window.removeEventListener('contextmenu', handleDismiss);
            window.removeEventListener('keydown', handleKeyDown);
        };
    }, [tabContextMenu]);

    // Register monaco themes (built-in Neural Dark/Light + persisted extension theme)
    useEffect(() => {
        try {
            registerMonacoThemes(monaco);
            const savedPayloadRaw = localStorage.getItem('neural_custom_monaco_theme_payload');
            if (customMonacoThemeId && savedPayloadRaw) {
                try {
                    const parsed = JSON.parse(savedPayloadRaw);
                    if (parsed?.id === customMonacoThemeId && parsed?.theme) {
                        monaco.editor.defineTheme(customMonacoThemeId, parsed.theme);
                        monaco.editor.setTheme(customMonacoThemeId);
                        return;
                    }
                } catch {}
            }
            monaco.editor.setTheme(themeMode === 'dark' ? 'neural-dark' : 'neural-light');
        } catch (e) {
            console.warn('Failed to define neural themes:', e);
        }
    }, [themeMode, customMonacoThemeId]);

    // IMPORTANT: No auto-save-to-disk in this editor subsystem.
    // Buffer changes remain in Monaco until user explicitly saves/applies.


    // ─── Phase B: Inline Edit ────────────────────────────────────────

    useEffect(() => {
        try {
            if (monaco?.editor) {
                monaco.editor.setTheme(themeMode === 'dark' ? 'neural-dark' : 'neural-light');
            }
        } catch (e) {
            // ignore
        }
    }, [themeMode]);

    useEffect(() => {
        return () => {
            inlineProviderDisposableRef.current?.dispose();
            inlineProviderDisposableRef.current = null;
        };
    }, []);


    // Helper to get project-specific storage key
    const getProjectHistoryKey = (pathOrId: string) => {
        // Create a safe key from the path or id
        const safePath = (pathOrId || 'default').replace(/[\\/:]/g, '_').toLowerCase();
        return `agent_history_${safePath}`;
    };

    // Load project-specific agent history
    const loadProjectHistory = (projectPathOrId: string, projectInfo?: any) => {
        try {
            const historyKey = getProjectHistoryKey(projectPathOrId);
            const saved = safeGet(historyKey);
            if (saved) {
                const history = JSON.parse(saved);
                setAgentMessages(history);
                console.log(`Loaded ${history.length} messages for project: ${projectPathOrId}`);
            } else {
                // New project - show welcome message with project recognition!
                const projectName = projectPathOrId.split(/[\\/]/).pop() || projectPathOrId;
                const greetingText = projectInfo?.greeting || `Opened ${projectName}: Workspace ready.`;
                setAgentMessages([
                    {
                        role: 'agent',
                        text: `👋 ${greetingText}\n\nI can:\n• Inspect & navigate project files\n• Implement features & fixes\n• Run tests & terminal commands\n\nTry: "what is in this project?"`
                    }
                ]);
            }

            // Also restore chat sessions and timeline for this project page
            const sessionData = loadProjectChatSessions(projectPathOrId);
            if (sessionData.sessions.length > 0) {
                setChatSessions(sessionData.sessions);
                setActiveSessionId(sessionData.activeSessionId);
                const activeSess = sessionData.sessions.find(s => s.id === sessionData.activeSessionId) || sessionData.sessions[0];
                if (activeSess?.timeline && activeSess.timeline.length > 0) {
                    setTimeline(activeSess.timeline);
                }
            }
        } catch (e) {
            console.error('Failed to load project history:', e);
        }
    };

    // Save project-specific agent history (safely bounded to prevent quota exhaustion)
    const saveProjectHistory = (projectPathOrId: string, messages: { role: 'user' | 'agent'; text: string }[]) => {
        try {
            const historyKey = getProjectHistoryKey(projectPathOrId);
            // Keep last 15 messages and truncate bulky responses to prevent quota exhaustion
            const boundedMessages = messages.slice(-15).map(m => ({
                role: m.role,
                text: m.text.length > 2500 ? m.text.slice(0, 2500) + '... [truncated for storage]' : m.text
            }));
            safeSetLocalStorage(historyKey, JSON.stringify(boundedMessages));
            if (chatSessions && chatSessions.length > 0) {
                saveProjectChatSessions(projectPathOrId, chatSessions, activeSessionId);
            }
        } catch (e) {
            console.error('Failed to save project history:', e);
        }
    };

    // Mount effect: restore active project page (or initialProjectPath) without resetting to default folder
    useEffect(() => {
        let pages = projectPages;
        let activeId = activeProjectPageId;

        // Prefer explicit project path from parent for newly generated projects
        if (initialProjectPath) {
            const existing = pages.find(p => isSamePath(p.path, initialProjectPath));
            if (existing) {
                activeId = existing.id;
            } else {
                const newPage: CodeProjectPage = {
                    id: `proj-${Date.now()}`,
                    name: initialProjectPath.split(/[\\/]/).pop() || 'Project',
                    path: initialProjectPath,
                    openFiles: [],
                    activeFile: null
                };
                pages = [...pages, newPage];
                activeId = newPage.id;
                setProjectPages(pages);
            }
            setActiveProjectPageId(activeId);
            openProjectFolder(initialProjectPath, [], null);
            return;
        }

        // Ensure we have an active target page ID pointing to an existing project page
        if ((!activeId || !pages.some(p => p.id === activeId)) && pages.length > 0) {
            activeId = pages[0].id;
            setActiveProjectPageId(activeId);
        }

        const activePage = pages.find(p => p.id === activeId) || pages[0];
        const openResolvedPage = (targetPage: CodeProjectPage | undefined) => {
            if (!targetPage) {
                const isPackagedApp = Boolean((typeof window !== 'undefined' && (window.electronAPI || (window as any).api)?.system?.isPackaged)) || (typeof window !== 'undefined' && window.location?.protocol === 'file:');
                if (!isPackagedApp) {
                    const defaultPath = 'D:\\All Projects\\My AI Agent';
                    openProjectFolder(defaultPath, [], null);
                }
                return;
            }
            if (targetPage.path) {
                const pageRoots = [targetPage.path, ...(targetPage.extraRoots || [])].filter(Boolean);
                const restoredSessData = loadProjectChatSessions(targetPage.id, targetPage.path, targetPage.name);
                const validFiles = (targetPage.openFiles || []).filter(f => isFileInProject(f.path, pageRoots));
                const hydrated = hydrateFilesAndPendingPatches(
                    validFiles as OpenFile[],
                    restoredSessData.sessions,
                    restoredSessData.activeSessionId,
                    targetPage.id,
                    targetPage.path
                );
                setPendingPatches(hydrated.patches);
                setChangedFiles(hydrated.changedSet);
                setAiChangedLinesByFile(hydrated.changedLinesMap);
                hydrated.patches.forEach((p) => {
                    preEditSnapshotsRef.current.set(p.filePath, {
                        content: p.originalContent || '',
                        isNew: !!p.isNewFile,
                    });
                });
                const validActive = targetPage.activeFile && isFileInProject(targetPage.activeFile, pageRoots)
                    ? targetPage.activeFile
                    : (hydrated.files.length > 0 ? hydrated.files[0].path : null);
                openProjectFolder(targetPage.path, hydrated.files, validActive, targetPage.extraRoots);
            } else {
                setRootPath('');
                setExtraRoots([]);
                const restoredSessData = loadProjectChatSessions(targetPage.id, targetPage.path, targetPage.name);
                const validFiles = ((targetPage.openFiles as OpenFile[]) || []).map((f) => ({
                    ...f,
                    content: typeof f.content === 'string' ? f.content : '',
                }));
                const hydrated = hydrateFilesAndPendingPatches(
                    validFiles,
                    restoredSessData.sessions,
                    restoredSessData.activeSessionId,
                    targetPage.id,
                    null
                );
                setOpenFiles(hydrated.files);
                setPendingPatches(hydrated.patches);
                setChangedFiles(hydrated.changedSet);
                setAiChangedLinesByFile(hydrated.changedLinesMap);
                hydrated.patches.forEach((p) => {
                    preEditSnapshotsRef.current.set(p.filePath, {
                        content: p.originalContent || '',
                        isNew: !!p.isNewFile,
                    });
                });
                const nextActive = targetPage.activeFile || (hydrated.files.length > 0 ? hydrated.files[0].path : null);
                setActiveFile(nextActive);
                setFileTree(buildVirtualFileTree(hydrated.files));
            }
        };

        if (activePage) {
            // Restore chat sessions and timeline for active project page
            const restoredSess = loadProjectChatSessions(activePage.id, activePage.path, activePage.name);
            if (restoredSess.sessions && restoredSess.sessions.length > 0) {
                setChatSessions(restoredSess.sessions);
                setActiveSessionId(restoredSess.activeSessionId);
                const activeSess = restoredSess.sessions.find(s => s.id === restoredSess.activeSessionId) || restoredSess.sessions[0];
                if (activeSess && activeSess.timeline && activeSess.timeline.length > 0) {
                    setTimeline(activeSess.timeline);
                }
            }

            if (typeof activePage.sidebarWidth === 'number' && activePage.sidebarWidth > 0) {
                setSidebarWidth(Math.max(160, Math.min(600, activePage.sidebarWidth)));
            }
            if (typeof activePage.agentWidth === 'number' && activePage.agentWidth > 0) {
                setAgentWidth(Math.max(240, Math.min(750, activePage.agentWidth)));
            }
            if (typeof activePage.terminalHeight === 'number' && activePage.terminalHeight > 0) {
                setTerminalHeight(Math.max(100, Math.min(700, activePage.terminalHeight)));
            }
            if (typeof activePage.showSidebar === 'boolean') {
                setShowSidebar(activePage.showSidebar);
            }
            if (typeof activePage.showAgent === 'boolean') {
                setShowAgent(activePage.showAgent);
            }
            if (typeof activePage.terminalOpen === 'boolean') {
                setTerminalOpen(activePage.terminalOpen);
            }
        }

        const shouldDeferDefaultUntilDiskCheck =
            !hadLocalPagesRef.current &&
            !initialProjectPath &&
            !safeGet('codeEditorSession') &&
            pages.length === 1 &&
            pages[0]?.id === 'proj-1' &&
            activePage?.path === 'D:\\All Projects\\My AI Agent' &&
            Boolean(window.electronAPI?.system?.loadWorkbenchState);

        if (!shouldDeferDefaultUntilDiskCheck) {
            openResolvedPage(activePage);
        }

        // Hydrate cross-origin / packaged fallback from userData disk backup when needed
        void hydrateWorkbenchStateFromDisk(hadLocalPagesRef.current)
            .then((res) => {
                if (res.restoredPages && res.restoredPages.length > 0 && !initialProjectPath) {
                    const nextActiveId = res.restoredActiveId || res.restoredPages[0].id;
                    const target = res.restoredPages.find((p) => p.id === nextActiveId) || res.restoredPages[0];
                    setProjectPages(res.restoredPages);
                    setActiveProjectPageId(nextActiveId);
                    if (target) {
                        const restoredSess = loadProjectChatSessions(target.id, target.path, target.name);
                        setChatSessions(restoredSess.sessions);
                        setActiveSessionId(restoredSess.activeSessionId);
                        const activeSess = restoredSess.sessions.find((s) => s.id === restoredSess.activeSessionId) || restoredSess.sessions[0];
                        if (activeSess?.timeline) setTimeline(activeSess.timeline);
                        openResolvedPage(target);
                    }
                } else {
                    if (shouldDeferDefaultUntilDiskCheck) {
                        openResolvedPage(activePage);
                    }
                    if (res.backfilledChats && !hasMeaningfulChatHistory(chatSessionsRef.current)) {
                        const currentTarget = activePage || pages[0];
                        if (currentTarget) {
                            const restoredSess = loadProjectChatSessions(currentTarget.id, currentTarget.path, currentTarget.name);
                            if (hasMeaningfulChatHistory(restoredSess.sessions)) {
                                setChatSessions(restoredSess.sessions);
                                setActiveSessionId(restoredSess.activeSessionId);
                                const activeSess = restoredSess.sessions.find((s) => s.id === restoredSess.activeSessionId) || restoredSess.sessions[0];
                                if (activeSess?.timeline) setTimeline(activeSess.timeline);
                            }
                        }
                    }
                }
            })
            .finally(() => {
                diskHydratedRef.current = true;
            });
    }, []);

    // Check if folder is connected (has live handle or using Electron API)
    const isFolderConnected = (): boolean => {
        if (window.electronAPI?.fs) return true;
        return !!rootHandleRef.current;
    };

    // Synchronize active project page with current editor state and layout
    useEffect(() => {
        if (!activeProjectPageId) return;
        if (rootPath === null) return;
        if (isSwitchingProjectRef.current) return;
        if (isDraggingSidebar || isDraggingAgent || isDraggingTerminal) return;
        setProjectPages(prev => prev.map(p => {
            if (p.id === activeProjectPageId) {
                // Strict transition guards: do not overwrite target page with foreign state if rootPath has not caught up yet
                if (p.path) {
                    if (!rootPath || !isSamePath(p.path, rootPath)) return p;
                } else {
                    if (rootPath && rootPath !== '') return p;
                }

                const currentRoot = rootPath !== null ? rootPath : p.path;

                // Strictly filter only files that belong to this project (including extraRoots)
                const validFiles = openFiles.filter(f => isFileInProject(f.path, currentRoot, extraRoots));
                const validActive = activeFile && isFileInProject(activeFile, currentRoot, extraRoots) ? activeFile : null;

                const isGenericName = !p.name || p.name === 'Project' || /^Workspace \d+$/i.test(p.name);
                const resolvedName = currentRoot
                    ? (isGenericName ? (currentRoot.split(/[\\/]/).pop() || p.name) : p.name)
                    : p.name;

                return {
                    ...p,
                    path: currentRoot,
                    extraRoots: extraRoots.length > 0 ? extraRoots : undefined,
                    name: resolvedName,
                    openFiles: validFiles.map(f => serializeOpenFileForStorage(f, currentRoot)),
                    activeFile: validActive,
                    agentMessages: agentMessages.slice(-15),
                    sidebarWidth: sidebarWidth ?? p.sidebarWidth ?? 260,
                    agentWidth: agentWidth ?? p.agentWidth ?? 320,
                    terminalHeight: terminalHeight ?? p.terminalHeight ?? 320,
                    showSidebar: showSidebar !== undefined ? showSidebar : (p.showSidebar ?? true),
                    showAgent: showAgent !== undefined ? showAgent : (p.showAgent ?? true),
                    terminalOpen: terminalOpen !== undefined ? terminalOpen : (p.terminalOpen ?? false),
                    chatSessions: chatSessions,
                    activeSessionId: activeSessionId
                };
            }
            return p;
        }));
    }, [openFiles, activeFile, rootPath, extraRoots, agentMessages, activeProjectPageId, sidebarWidth, agentWidth, terminalHeight, showSidebar, showAgent, terminalOpen, isDraggingSidebar, isDraggingAgent, isDraggingTerminal, chatSessions, activeSessionId]);

    const lastPersistedLightPagesJsonRef = useRef<string>('');
    const lastPersistedActiveIdRef = useRef<string>('');

    const persistProjectPagesNow = useCallback((pagesToSave: CodeProjectPage[], activeIdOverride?: string) => {
        try {
            const idToPersist = activeIdOverride !== undefined ? activeIdOverride : activeProjectPageId;
            if (pagesToSave.length > 0) {
                const lightweightPages = pagesToSave.map(p => ({
                    id: p.id,
                    name: p.name,
                    path: p.path,
                    ...(p.extraRoots && p.extraRoots.length > 0 ? { extraRoots: p.extraRoots } : {}),
                    openFiles: (p.openFiles || []).filter(f => isFileInProject(f.path, p.path, p.extraRoots)).map(f =>
                        serializeOpenFileForStorage(f, p.path)
                    ),
                    activeFile: p.activeFile && isFileInProject(p.activeFile, p.path, p.extraRoots) ? p.activeFile : null,
                    createdAt: p.createdAt,
                    sidebarWidth: p.sidebarWidth,
                    agentWidth: p.agentWidth,
                    terminalHeight: p.terminalHeight,
                    showSidebar: p.showSidebar,
                    showAgent: p.showAgent,
                    terminalOpen: p.terminalOpen,
                    // Keep lightweight session headers only; full timelines live in neural_code_chat_sessions_${pageId}
                    chatSessions: (p.chatSessions || []).slice(-6).map(s => ({
                        id: s.id,
                        title: s.title,
                        createdAt: s.createdAt,
                        updatedAt: s.updatedAt,
                        timeline: []
                    })),
                    activeSessionId: p.activeSessionId
                }));
                const serializedPages = JSON.stringify(lightweightPages);
                const pagesChanged =
                    serializedPages !== lastPersistedLightPagesJsonRef.current ||
                    !localStorage.getItem('neural_code_project_pages');
                const activeChanged = idToPersist !== lastPersistedActiveIdRef.current;

                if (pagesChanged) {
                    lastPersistedLightPagesJsonRef.current = serializedPages;
                    safeSetLocalStorage('neural_code_project_pages', serializedPages);
                }
                if ((pagesChanged || activeChanged) && (hadLocalPagesRef.current || diskHydratedRef.current)) {
                    scheduleWorkbenchDiskSync({
                        ...(pagesChanged ? { projectPages: lightweightPages as unknown as CodeProjectPage[] } : {}),
                        ...(idToPersist ? { activeProjectPageId: idToPersist } : {}),
                    });
                }
            }
            if (idToPersist && (idToPersist !== lastPersistedActiveIdRef.current || !localStorage.getItem('neural_code_active_project_id'))) {
                lastPersistedActiveIdRef.current = idToPersist;
                safeSetLocalStorage('neural_code_active_project_id', idToPersist);
            }
        } catch (err) {
            console.warn('[pages] Failed to persist project pages:', err);
        }
    }, [activeProjectPageId]);

    // Persist pending patches per workspace so unaccepted AI edits survive restarts
    useEffect(() => {
        if (!activeProjectPageId || rootPath === null) return;
        const key = `neural_code_pending_patches_${activeProjectPageId}`;
        if (pendingPatches.length > 0) {
            const bounded = pendingPatches.slice(-25).map((p) => ({
                ...p,
                originalContent: (p.originalContent || '').slice(0, 100000),
                patchedContent: (p.patchedContent || '').slice(0, 100000),
                unifiedDiff: (p.unifiedDiff || '').slice(0, 50000),
            }));
            safeSetLocalStorage(key, JSON.stringify(bounded));
        } else {
            safeRemove(key);
        }
    }, [pendingPatches, activeProjectPageId, rootPath]);

    // Persist project pages & active ID
    useEffect(() => {
        if (projectPages.length > 0) {
            persistProjectPagesNow(projectPages);
        }
    }, [projectPages, persistProjectPagesNow]);

    useEffect(() => {
        if (activeProjectPageId) {
            safeSetLocalStorage('neural_code_active_project_id', activeProjectPageId);
        }
    }, [activeProjectPageId]);

    // Legacy session persistence for compatibility
    useEffect(() => {
        try {
            const validFiles = openFiles.filter(f => isFileInProject(f.path, rootPath, extraRoots));
            const validActive = activeFile && isFileInProject(activeFile, rootPath, extraRoots) ? activeFile : null;
            const session = {
                openFiles: validFiles.map(f => ({
                    name: f.name,
                    path: f.path,
                    language: f.language
                })),
                activeFile: validActive,
                rootPath,
                ...(extraRoots.length > 0 ? { extraRoots } : {})
            };
            safeSetLocalStorage('codeEditorSession', JSON.stringify(session));

            if (rootPath) {
                saveProjectHistory(rootPath, agentMessages);
            } else if (activeProjectPageId) {
                saveProjectHistory(activeProjectPageId, agentMessages);
            }
        } catch (e) {
            console.warn('[session] Failed to persist codeEditorSession:', e);
        }
    }, [openFiles, activeFile, rootPath, extraRoots, agentMessages, activeProjectPageId]);

    useEffect(() => {
        messagesScrollRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [agentMessages, isLoading]);

    // Shared helper to load and refresh single-root or multi-root workspace trees
    const {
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
    } = useWorkspaceTreeController({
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
    });

    const {
        handleSelectProjectPage,
        handleOpenOrCreateProject,
        handleCreatePageFromFolder,
        handleCreateBlankPage,
        handleCloseProjectPage,
        handleRenameProjectPage,
    } = useProjectPagesController({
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
    });
    handleOpenOrCreateProjectRef.current = handleOpenOrCreateProject;
    handleCreatePageFromFolderRef.current = handleCreatePageFromFolder;


    const {
        updateFileContent,
        closeFile,
        handleEditorChange,
        saveFileToBackend,
        toggleFormatOnSave,
        formatActiveDocument,
        handleSaveActiveFile,
        handleEditorDidMount,
        handleSplitGroup,
        handleCloseGroup,
        handleSelectGroupFile,
        handleCloseGroupTab,
        handleResizeSplit,
        handleMoveTabToGroup,
        handleSplitEditorRight,
        handleSplitEditorDown,
        handlePopOutTab,
        handleNavigateLargeFileChunk,
    } = useEditorTabsAndSplitController({
        rootPath,
        rootPathRef,
        workspaceRootsRef,
        rootHandleRef,
        editorRef,
        splitEditorRef,
        monacoApiRef,
        inlineProviderDisposableRef,
        markerDisposableRef,
        syncHunkPositionsRef,
        syncConflictPositionsRef,
        syncMonacoMarkersRef,
        onGoToFileRef,
        handleInlineEditOpenRef,
        handleSelectionCodeActionRef,
        handleRequestCloseTabRef,
        handleToggleBreakpointRef,
        selectedLlmModelRef,
        setOpenFiles,
        openFilesRef,
        activeFile,
        setActiveFile,
        activeFileRef,
        splitEditorFile,
        setSplitEditorFile,
        focusedEditorPane,
        setFocusedEditorPane,
        editorGrid,
        setEditorGrid,
        focusedGroupId,
        setFocusedGroupId,
        setEditorMountedSeq,
        setCursorPos,
        setQuickOpenState,
        setShowTaskRunnerModal,
        setFormatOnSave,
        formatOnSaveRef,
        formatActiveDocRef,
        updateFileContentRef,
        closeFileRef,
        saveFileToBackendRef,
        lspChangeTimerRef,
        refreshFileTree,
        extensionHost,
        customMonacoThemeId,
        themeMode,
        tabSize,
        minimap,
    });

    const {
        revertSnapshotsMap,
        handleRestoreCheckpoint,
        handleRequestCloseTab,
        handleConfirmSaveAndClose,
        handleConfirmDiscardAndClose,
        handleCloseOtherTabs,
        handleCloseTabsToRight,
        handleCloseAllTabs,
        handleReorderTabs,
        handleOpenSearchMatch,
    } = useCheckpointAndTabController({
        editorRef,
        rootPathRef,
        openFiles,
        setOpenFiles,
        openFilesRef,
        setActiveFile,
        setSplitEditorFile,
        setFocusedEditorPane,
        closingTabPrompt,
        setClosingTabPrompt,
        timeline,
        setTimeline,
        preEditSnapshotsRef,
        setPendingPatches,
        pendingPatchesRef,
        setChangedFiles,
        changedFilesRef,
        setAiChangedLinesByFile,
        setDiffPreviewOpen,
        closeFileRef,
        saveFileToBackendRef,
        clearAIDecorationsRef,
        refreshFileTreeRef,
        refreshGitStatusRef,
        onOpenFileRef,
        onGoToFileRef,
    });
    handleRequestCloseTabRef.current = handleRequestCloseTab;

    // ─── Phase B: Workspace files & folders for @mentions ────────────
    useEffect(() => {
        if (!rootPath) {
            setWorkspaceFileList([]);
            setWorkspaceFolderList([]);
            return;
        }
        let cancelled = false;
        const bridge = window.electronAPI || window.api;
        bridge?.fs?.listFilesRecursive?.(rootPath, 3)
            .then((entries) => {
                if (cancelled || !Array.isArray(entries)) return;
                const files: string[] = [];
                const folders: string[] = [];
                for (const ent of entries) {
                    if (ent.isDirectory) folders.push(ent.absolutePath);
                    else files.push(ent.absolutePath);
                }
                setWorkspaceFileList(files);
                setWorkspaceFolderList(folders);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [rootPath]);

    // Track editor selection text & line range
    useEffect(() => {
        const editor = editorRef.current;
        if (!editor) return;
        const syncSel = () => {
            const model = editor.getModel();
            const sel = editor.getSelection();
            if (!model || !sel || sel.isEmpty()) {
                setEditorSelectionText('');
                setEditorSelectionRange(undefined);
            } else {
                setEditorSelectionText(model.getValueInRange(sel));
                setEditorSelectionRange({ start: sel.startLineNumber, end: sel.endLineNumber });
            }
        };
        syncSel();
        const disp = editor.onDidChangeCursorSelection(syncSel);
        return () => disp.dispose();
    }, [editorMountedSeq, activeFile]);

    onOpenFileRef.current = handleOpenFile;

    useEffect(() => {
        if (!initialProjectPath) return;
        if (initialProjectPath === rootPath) return;
        openProjectFolder(initialProjectPath);
    }, [initialProjectPath]);

    const {
        refreshGitStatus,
        handleBranchChange,
        handleInitGit,
        handleOpenDiff,
        handleOpenSourceControlFile,
        refreshTasks,
        handleRunTask,
    } = useSourceControlAndTasksController({
        rootPath,
        rootPathRef,
        setGitBranch,
        setGitSyncCounts,
        setIsGitDirty,
        setGitChangeCount,
        setGitFileStatuses,
        setGitDiffFiles,
        setOpenFiles,
        setActiveFile,
        setDetectedTasks,
        setTerminalOpen,
        setOutputLogs,
        handleOpenSearchMatch,
    });

    const syncMonacoMarkers = React.useCallback((monacoApi: typeof monaco = monacoApiRef.current || monaco) => {
        try {
            const markers = monacoApi.editor.getModelMarkers({});
            const items: ProblemItem[] = markers.map(m => {
                const sev: 'error' | 'warning' | 'info' =
                    m.severity === monacoApi.MarkerSeverity.Error ? 'error' :
                    m.severity === monacoApi.MarkerSeverity.Warning ? 'warning' : 'info';
                const scheme = (m.resource?.scheme || '').trim();
                const rawResPath = (m.resource as any)?.fsPath || m.resource?.path || '';
                let fsPath = rawResPath.replace(/^\/([a-zA-Z]:)/, '$1');
                if (scheme.length === 1 && /^[a-z]$/i.test(scheme)) {
                    // Reconstruct Windows drive letter when @monaco-editor/react Uri.parse("D:\...") parses "d" as URI scheme
                    const cleanBody = rawResPath.replace(/^\/+/, '');
                    fsPath = cleanBody.startsWith('\\') || cleanBody.startsWith('/') ? `${scheme}:${cleanBody}` : `${scheme}:/${cleanBody}`;
                }
                return {
                    id: `${fsPath}-${m.startLineNumber}-${m.startColumn}-${m.message}`,
                    filePath: fsPath,
                    message: m.message,
                    severity: sev,
                    startLineNumber: m.startLineNumber,
                    startColumn: m.startColumn,
                    endLineNumber: m.endLineNumber,
                    endColumn: m.endColumn,
                    source: m.source
                };
            });
            setProblems(items);
        } catch {
            // Ignore before monaco init
        }
    }, []);
    syncMonacoMarkersRef.current = syncMonacoMarkers;

    useEffect(() => {
        const updateMarkers = () => syncMonacoMarkers(monaco);
        const disposable = monaco.editor.onDidChangeMarkers(updateMarkers);
        updateMarkers();
        return () => disposable.dispose();
    }, [syncMonacoMarkers]);

    // Handle folder selection - delegates to project page creator

    // Listen for Menu Events
    useEffect(() => {
        if (window.electronAPI?.menu) {
            window.electronAPI.menu.onOpenFolder((path) => {
                handleOpenOrCreateProject(path);
            });

            window.electronAPI.menu.onNewFile(() => {
                handleOpenNewFileDialog();
            });

            window.electronAPI.menu.onSave(() => {
                console.log('Save triggered from menu');
                saveFunctionRef.current();
            });

            window.electronAPI.menu.onToggleTerminal(() => {
                setTerminalOpen(prev => !prev);
            });
        }
    }, [rootPath]);

    // Persist open tabs per workspace
    useEffect(() => {
        if (rootPath) {
            const validPaths = openFiles
                .filter(f => isFileInProject(f.path, rootPath, extraRoots))
                .map(f => f.path);
            safeSetLocalStorage(`neural_code_tabs_${rootPath}`, JSON.stringify(validPaths));
        }
    }, [openFiles, rootPath, extraRoots]);

    useEffect(() => {
        safeSetLocalStorage('neural_code_word_wrap', wordWrap);
    }, [wordWrap]);

    const paletteCommands: PaletteCommand[] = useWorkbenchCommands({
        isActive,
        rootPath,
        extraRoots,
        activeFile,
        openFiles,
        fileTree,
        wordWrap,
        themeMode,
        activeSessionId,
        browserIsOpen: browserState.isOpen,
        installedExtensions,
        extensionHost,
        profilesState,
        activeProfile,
        inlineEditVisible,
        editorSelectionText,
        editorRef,
        handleSelectionCodeActionRef,
        showCacheCostReportRef,
        api,
        handleSelectFolder,
        handleOpenNewFileDialog,
        handleSaveActiveFile,
        handleRequestCloseTab,
        handleCloseAllTabs,
        handleSplitEditorRight,
        handleSplitEditorDown,
        handlePopOutTab,
        formatActiveDocument,
        toggleFormatOnSave,
        openSettingsTab,
        applyExtensionTheme,
        discoverTests,
        handleRunAllTests,
        handleStopTests,
        handleAddWorkspaceFolder,
        handleOpenWorkspaceFile,
        handleSaveWorkspaceFile,
        handleInlineEditOpen,
        handleInlineEditReject,
        setTerminalOpen,
        setShowSidebar,
        setShowAgent,
        setMinimap,
        setWordWrap,
        setActiveSidebarTab,
        setSplitEditorFile,
        setFocusedEditorPane,
        setCustomMonacoThemeId,
        setThemeMode,
        setShowArtifactViewer,
        setShowAgentManager,
        setIsLanguageModalOpen,
        setShowDiagnosticsModal,
        setShowTaskRunnerModal,
        setProfilesState,
        setFontSize,
        setTabSize,
        setShowGitGraph,
        setQuickOpenState,
    });

    // Load children when folder is expanded

    const clearAIDecorations = () => {
        try {
            const editor = editorRef.current;
            const model = editor?.getModel();
            if (!editor || !model) return;
            decorationsRef.current = editor.deltaDecorations(decorationsRef.current, []);
        } catch (e) {
            console.warn('Failed to clear AI decorations', e);
        }
    };
    clearAIDecorationsRef.current = clearAIDecorations;

    const applyAIDecorations = (changedLineNumbers: number[]) => {
        const editor = editorRef.current;
        const model = editor?.getModel();
        if (!editor || !model) return;

        const decorations: monaco.editor.IModelDeltaDecoration[] = changedLineNumbers.map((line) => ({
            range: new monaco.Range(line, 1, line, 1),
            options: {
                isWholeLine: true,
                className: 'ai-line-modified',
            },
        }));

        decorationsRef.current = editor.deltaDecorations(decorationsRef.current, decorations);
    };

    useEffect(() => {
        // Skip legacy uniform highlights when per-hunk inline diff controls manage decorations
        if (!activeFile) return;
        const hasPendingPatch = pendingPatches.some((p) => isSamePath(p.filePath, activeFile));
        if (hasPendingPatch) return;
        const lines = aiChangedLinesByFile[activeFile] || [];
        clearAIDecorations();
        if (lines.length > 0) applyAIDecorations(lines);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeFile, aiChangedLinesByFile, pendingPatches]);



    refreshFileTreeRef.current = refreshFileTree;
    refreshGitStatusRef.current = refreshGitStatus;

    const scheduleLiveWorkspaceRefresh = useCallback((delayMs = 180) => {
        if (liveRefreshTimerRef.current !== null) {
            clearTimeout(liveRefreshTimerRef.current);
        }
        liveRefreshTimerRef.current = setTimeout(async () => {
            liveRefreshTimerRef.current = null;
            if (liveRefreshInFlightRef.current) {
                liveRefreshQueuedRef.current = true;
                return;
            }
            liveRefreshInFlightRef.current = true;
            try {
                await Promise.allSettled([
                    refreshFileTreeRef.current(),
                    refreshGitStatusRef.current(),
                ]);
            } finally {
                liveRefreshInFlightRef.current = false;
                if (liveRefreshQueuedRef.current) {
                    liveRefreshQueuedRef.current = false;
                    scheduleLiveWorkspaceRefreshRef.current(120);
                }
            }
        }, delayMs);
    }, []);
    scheduleLiveWorkspaceRefreshRef.current = scheduleLiveWorkspaceRefresh;

    useEffect(() => {
        const unsub = api.workspace?.onFilesChanged?.((ev) => {
            const activeRoots = workspaceRootsRef.current.length > 0
                ? workspaceRootsRef.current
                : (rootPathRef.current ? [rootPathRef.current] : []);
            if (activeRoots.length === 0) return;
            const changedRoots = Array.isArray(ev?.roots) ? ev.roots : [];
            const matchesActive = changedRoots.length === 0 || changedRoots.some((r) =>
                activeRoots.some((ar) => isSamePath(ar, r))
            );
            if (!matchesActive) return;
            scheduleLiveWorkspaceRefresh(150);
        });
        return () => {
            unsub?.();
            if (liveRefreshTimerRef.current !== null) {
                clearTimeout(liveRefreshTimerRef.current);
                liveRefreshTimerRef.current = null;
            }
        };
    }, [scheduleLiveWorkspaceRefresh]);

    const saveCurrentFile = () => {
        void handleSaveActiveFile();
    };

    // Update ref for keyboard shortcuts
    useEffect(() => {
        saveFunctionRef.current = saveCurrentFile;
    }, [saveCurrentFile]);

    const {
        handleApprovePlan,
        handleRejectPlan,
        handleRejectPatch,
        handleApplyPatchSet,
        handleApplySinglePatch,
    } = usePlanAndPatchController({
        rootPath,
        activeFile,
        openFiles,
        setOpenFiles,
        setActiveFile,
        selectedLlmModel,
        editorRef,
        editorStateRef,
        pendingPlan,
        setPendingPlan,
        setShowPlanModal,
        pendingPatches,
        setPendingPatches,
        setChangedFiles,
        setAiChangedLinesByFile,
        setDiffPreviewOpen,
        setEditorStage,
        setStageMessage,
        setAgentMessages,
        lastRefactorRequest,
        clearAIDecorations,
        applyAIDecorations,
        insertFileIntoTree,
        saveFileToBackend,
    });

    const diffSummary: DiffSummary = React.useMemo(() => {
        let added = 0;
        let modified = 0;
        let deleted = 0;
        for (const p of pendingPatches) {
            added += p.addedLines || 0;
            deleted += p.removedLines || 0;
            modified += (p.changedLineNumbers || []).length;
        }
        return { added, modified, deleted };
    }, [pendingPatches]);

    const applyFileChangeToEditor = useCallback((fc: FileChangeRecord) => {
        const curRoot = rootPathRef.current;
        const rawPath = fc.filePath || '';
        const isVirtual = rawPath.startsWith('unsaved/') || rawPath.startsWith('untitled') || rawPath.startsWith('scratch:');
        let targetPath = rawPath;
        if (!isVirtual && curRoot) {
            const sep = curRoot.includes('\\') || /^[a-zA-Z]:/.test(curRoot) ? '\\' : '/';
            const cleanRoot = curRoot.replace(/[\\/]+$/, '');
            if (!/^[a-zA-Z]:[\\/]/.test(rawPath) && !rawPath.startsWith('\\\\') && !rawPath.startsWith('/')) {
                targetPath = `${cleanRoot}${sep}${rawPath.replace(/\//g, sep).replace(/^[\\/]+/, '')}`;
            } else if (!isFileInProject(rawPath, curRoot)) {
                const candidateRel = fc.relPath && !fc.relPath.startsWith('..') && !/^[a-zA-Z]:[\\/]/.test(fc.relPath)
                    ? fc.relPath.replace(/^[\\/]+/, '')
                    : (rawPath.split(/[\\/]/).pop() || 'file.txt');
                targetPath = `${cleanRoot}${sep}${candidateRel.replace(/\//g, sep)}`;
            } else if (sep === '\\') {
                targetPath = rawPath.replace(/\//g, '\\');
            }
        }
        const fileName = fc.name || targetPath.split(/[\\/]/).pop() || targetPath;

        setPreEditSnapshotIfMissing: {
            if (!preEditSnapshotsRef.current.has(targetPath)) {
                preEditSnapshotsRef.current.set(targetPath, {
                    content: fc.originalContent || '',
                    isNew: !!fc.isNew,
                });
            }
            break setPreEditSnapshotIfMissing;
        }

        setOpenFiles((prev) => {
            const idx = prev.findIndex((f) => isSamePath(f.path, targetPath));
            const next = idx >= 0
                ? prev.map((f, i) =>
                    i === idx
                        ? { ...f, content: fc.newContent, modified: isVirtual || askBeforeEditing }
                        : f
                )
                : [
                    ...prev,
                    {
                        path: targetPath,
                        name: fileName,
                        content: fc.newContent,
                        language: getLanguage(fileName),
                        modified: isVirtual || askBeforeEditing,
                    },
                ];
            openFilesRef.current = next;
            return next;
        });

        if (curRoot) {
            setFileTree((prev) => mergePendingFilesIntoTree(prev, [targetPath], curRoot));
        } else {
            insertFileIntoTree(targetPath);
        }
        setActiveFile(targetPath);

        const changedLines = fc.changedLines && fc.changedLines.length > 0
            ? fc.changedLines
            : fc.newContent.split('\n').map((_, i) => i + 1);
        setAiChangedLinesByFile((prev) => ({ ...prev, [targetPath]: changedLines }));
        setChangedFiles((prev) => {
            const next = new Set(prev);
            next.add(targetPath);
            changedFilesRef.current = next;
            return next;
        });

        setPendingPatches((prev) => {
            const entry: PatchEntry = {
                filePath: targetPath,
                originalContent: fc.originalContent || '',
                patchedContent: fc.newContent,
                unifiedDiff: fc.diff,
                changedLineNumbers: changedLines,
                isNewFile: fc.isNew,
                addedLines: fc.added,
                removedLines: fc.removed,
            };
            const existingIdx = prev.findIndex((p) => isSamePath(p.filePath, targetPath));
            const next = existingIdx >= 0
                ? prev.map((p, i) => (i === existingIdx ? entry : p))
                : [...prev, entry];
            pendingPatchesRef.current = next;
            return next;
        });
    }, [askBeforeEditing]);

    const refreshContextAndProtocols = useCallback(async () => {
        const electronApi = window.electronAPI || window.api;
        try {
            const [agents, skills] = await Promise.all([
                electronApi?.acp?.listAgents ? electronApi.acp.listAgents() : Promise.resolve([]),
                electronApi?.context?.listSkills ? electronApi.context.listSkills(rootPath) : Promise.resolve([]),
            ]);
            setAcpAgents(Array.isArray(agents) ? agents : []);
            setContextSkills(Array.isArray(skills) ? skills : []);
        } catch {
            // ignore transient bridge load error
        }
    }, [rootPath]);

    useEffect(() => {
        void refreshContextAndProtocols();
    }, [refreshContextAndProtocols]);

    const refreshArtifacts = useCallback(async () => {
        const artApi = (window.electronAPI || window.api)?.artifacts;
        if (!artApi?.list) return;
        try {
            const list = await artApi.list({ workspaceRoot: rootPath || null });
            setArtifacts(Array.isArray(list) ? list : []);
        } catch {
            // ignore transient artifact load error
        }
    }, [rootPath]);

    useEffect(() => {
        void refreshArtifacts();
    }, [refreshArtifacts]);

    useEffect(() => {
        const bApi = (window.electronAPI || window.api)?.browser;
        if (!bApi) return;
        void bApi.getState().then((st) => {
            if (st) setBrowserState(st);
        }).catch(() => {});
        return bApi.onEvent((ev) => {
            if (ev?.type === 'browser:state' && ev.state) {
                setBrowserState(ev.state);
            } else if (ev?.type === 'browser:artifact') {
                void refreshArtifacts();
            }
        });
    }, [refreshArtifacts]);

    const updateManagedAgent = useCallback((runId: string, updater: (prev: ManagedAgentRun) => ManagedAgentRun) => {
        setManagedAgents((prev) => prev.map((r) => (r.id === runId ? updater(r) : r)));
    }, []);

    const projectOpenFiles = React.useMemo(() => {
        if (workspaceRoots.length === 0) return openFiles;
        return openFiles.filter(f => isFileInProject(f.path, workspaceRoots));
    }, [openFiles, workspaceRoots]);

    const effectiveActiveFile = React.useMemo(() => {
        if (!activeFile) return null;
        if (!isFileInProject(activeFile, workspaceRoots)) return null;
        return activeFile;
    }, [activeFile, workspaceRoots]);

    const activeFileObj = React.useMemo(() => {
        if (!effectiveActiveFile) return undefined;
        return openFiles.find((f) => isSamePath(f.path, effectiveActiveFile));
    }, [openFiles, effectiveActiveFile]);

    const {
        handleSpawnParallelSubagent,
        pickExecutionEngine,
        handleShowCacheCostReport,
        handleExecuteAgentPrompt,
        handleCommandDecision,
        handleRedoFromMessage,
        handleOpenAgentFile,
        handleReviewAgentChanges,
        handleStopAgent,
    } = useAgentExecutionController({
        rootPath,
        rootPathRef,
        workspaceRoots,
        openFiles,
        setOpenFiles,
        setActiveFile,
        projectOpenFiles,
        effectiveActiveFile,
        setIsLoading,
        setTerminalOpen,
        setDiffPreviewOpen,
        setEditorStage,
        pendingPatches,
        pendingCommandApproval,
        setPendingCommandApproval,
        autoApproveCommands,
        setAutoApproveCommands,
        executeAgentPromptRef,
        showCacheCostReportRef,
        scheduleLiveWorkspaceRefreshRef,
        abortControllerRef,
        agentEngineRef,
        providerSettingsRef,
        activeEngineInRunRef,
        activeOpencodeRunIdRef,
        activeAcpRunIdRef,
        contextSkills,
        planningModeRef,
        setShowArtifactViewer,
        setActiveArtifactId,
        setManagedAgents,
        setManagerBanner,
        workerCancelMapRef,
        problems,
        workspaceFileList,
        terminalLastOutput,
        editorSelectionText,
        editorSelectionRange,
        gitDiffFiles,
        selectedLlmModel,
        selectedLlmModelRef,
        discoveredModels,
        refreshCodingModels,
        activeRunIdRef,
        activeSessionId,
        timeline,
        setTimeline,
        askBeforeEditing,
        preEditSnapshotsRef,
        revertSnapshotsMap,
        refreshGitStatus,
        openFile,
        refreshFileTree,
        applyFileChangeToEditor,
        refreshArtifacts,
        updateManagedAgent,
        browserState,
    });

    useEffect(() => {
        const schedApi = (window.electronAPI || window.api)?.scheduler;
        if (!schedApi?.onEvent) return;
        return schedApi.onEvent((ev: any) => {
            if (ev?.type === 'scheduler:run_finished') {
                if (ev.record?.artifactId) {
                    void refreshArtifacts();
                }
                if (ev.notifyFailure) {
                    setSchedulerAlert({
                        taskId: String(ev.taskId || ''),
                        text: `Scheduled task "${ev.name || 'Task'}" failed: ${ev.record?.error || ev.record?.summary || 'error'}`,
                    });
                }
            } else if (ev?.type === 'scheduler:trigger_agent' && ev.task?.prompt) {
                void handleSpawnParallelSubagent({
                    instruction: String(ev.task.prompt),
                    useWorktree: false,
                    engine: (ev.task.engine || 'auto') as AgentEngineMode,
                    model: String(ev.task.model || 'auto'),
                });
            }
        });
    }, [handleSpawnParallelSubagent, refreshArtifacts]);

    useEffect(() => {
        if (testRunning || !testRunSummary) return;
        const sig = `${testRunSummary.passed}:${testRunSummary.failed}:${testRunSummary.skipped}:${testRunSummary.durationMs}`;
        if (!sig || lastRecordedTestRunRef.current === sig) return;
        lastRecordedTestRunRef.current = sig;
        const artApi = (window.electronAPI || window.api)?.artifacts;
        if (!artApi?.create) return;
        const header = [
            `# Test Run Summary`,
            `- Passed: ${testRunSummary.passed}`,
            `- Failed: ${testRunSummary.failed}`,
            `- Skipped: ${testRunSummary.skipped}`,
            `- Duration: ${(testRunSummary.durationMs / 1000).toFixed(2)}s`,
            '',
            '## Output Log',
            testOutputLogs.slice(-160).join(''),
        ].join('\n');
        void artApi
            .create({
                sessionId: activeSessionId || 'default',
                workspaceRoot: rootPath || null,
                kind: 'test_result',
                title: `Tests: ${testRunSummary.passed} passed, ${testRunSummary.failed} failed`,
                content: header,
                metadata: { ...testRunSummary },
            })
            .then(() => refreshArtifacts())
            .catch(() => {});
    }, [testRunning, testRunSummary, testOutputLogs, rootPath, activeSessionId, refreshArtifacts]);


    const remoteCommandDecisionRef = useRef(handleCommandDecision);
    remoteCommandDecisionRef.current = handleCommandDecision;

    useEffect(() => {
        const remoteApi = (window.electronAPI || window.api)?.remote;
        if (!remoteApi || !pendingCommandApproval) return;
        const appId = pendingCommandApproval.approvalId;
        void remoteApi.registerApproval({
            approvalId: appId,
            runId: activeRunIdRef.current ? String(activeRunIdRef.current) : undefined,
            command: pendingCommandApproval.command,
            cwd: pendingCommandApproval.cwd,
            reason: pendingCommandApproval.reason,
        });
        return () => {
            void remoteApi.clearApproval(appId);
        };
    }, [pendingCommandApproval]);

    useEffect(() => {
        const remoteApi = (window.electronAPI || window.api)?.remote;
        if (!remoteApi?.onEvent) return;
        return remoteApi.onEvent((ev: any) => {
            if (!ev || typeof ev !== 'object') return;
            if (ev.type === 'remote:trigger_run' && ev.instruction && ev.runId) {
                const targetRunId = String(ev.runId);
                void handleSpawnParallelSubagent({
                    instruction: String(ev.instruction),
                    useWorktree: false,
                    engine: (ev.engine || 'auto') as AgentEngineMode,
                    model: String(ev.model || 'auto'),
                    runIdOverride: targetRunId,
                    onWorkerEvent: (workerEv) => {
                        void remoteApi.pushEvent({ runId: targetRunId, event: workerEv });
                    },
                    onWorkerDone: (res) => {
                        void remoteApi.completeRun({ runId: targetRunId, ...res });
                    },
                });
            } else if (ev.type === 'remote:resolve_approval' && ev.approvalId && ev.decision) {
                const approvalId = String(ev.approvalId);
                const decision = ev.decision as 'allow' | 'always' | 'reject';
                setManagedAgents((prev) =>
                    prev.map((r) =>
                        r.pendingApproval?.approvalId === approvalId
                            ? { ...r, status: decision === 'reject' ? 'stopped' : 'running', pendingApproval: null }
                            : r
                    )
                );
                void remoteCommandDecisionRef.current(approvalId, decision);
            } else if (ev.type === 'remote:abort_run') {
                if (ev.runId && workerCancelMapRef.current.has(String(ev.runId))) {
                    workerCancelMapRef.current.get(String(ev.runId))?.();
                } else {
                    abortControllerRef.current?.abort();
                }
            }
        });
    }, [handleSpawnParallelSubagent]);


    // Diff review & merge conflict controller extracted below activeFileObj

    // Strictly project-scoped files for editor tabs and active viewer

    const lspOpenedRef = useRef<Set<string>>(new Set());
    useEffect(() => {
        if (!activeFileObj || activeFileObj.isDiff || activeFileObj.isBinary) return;
        const p = activeFileObj.path;
        if (!p || p.startsWith('unsaved/') || p.startsWith('scratch:') || p.startsWith('untitled') || p.startsWith('diff://')) return;
        const targetRoot = resolveRootForFile(p, workspaceRoots, rootPath);
        if (!targetRoot) return;
        const key = `${targetRoot.toLowerCase()}::${p.toLowerCase()}`;
        if (!lspOpenedRef.current.has(key)) {
            lspOpenedRef.current.add(key);
            lspDidOpen(p, getLanguage(activeFileObj.name), activeFileObj.content || '', targetRoot);
        }
    }, [rootPath, workspaceRoots, activeFileObj]);

    const {
        hunkWidgetPositions,
        conflictWidgetPositions,
        activeConflictIndex,
        activePendingPatch,
        activeHunks,
        activeMergeConflicts,
        handleKeepChanges,
        handleUndoChanges,
        handleAcceptSingleFile,
        handleRejectSingleFile,
        handleAcceptHunk,
        handleRejectHunk,
        handleResolveConflict,
        handleResolveAllConflicts,
        handleJumpConflict,
    } = useDiffAndConflictController({
        editorRef,
        decorationsRef,
        syncHunkPositionsRef,
        syncConflictPositionsRef,
        preEditSnapshotsRef,
        openFiles,
        setOpenFiles,
        openFilesRef,
        pendingPatches,
        setPendingPatches,
        pendingPatchesRef,
        setChangedFiles,
        changedFilesRef,
        setAiChangedLinesByFile,
        setTimeline,
        setDiffPreviewOpen,
        rootPath,
        activeFile,
        activeFileRef,
        effectiveActiveFile,
        activeFileObj,
        askBeforeEditing,
        fontSize,
        themeMode,
        editorMountedSeq,
        saveFileToBackend,
        clearAIDecorations,
        refreshFileTree,
        updateFileContent,
    });


    return (
        <div className={`neural-code-view shilpi-floating-page ${
            isSidebarCollapsed ? 'is-sidebar-collapsed' : ''
        } z-[30] ${themeMode === 'dark' ? 'dark bg-[#181824] border-white/10' : 'bg-[#FFFFFF]'} text-[#16151f] dark:text-[#E2E8F0] flex flex-col antialiased select-none font-['Geist']`}>
            {/* 1. Custom Title Bar (46px) */}
            <CustomTitleBar
                projectName={projectPages.find(p => p.id === activeProjectPageId)?.name || (rootPath ? rootPath.split(/[\\/]/).pop() : 'Workspace') || 'Workspace'}
                activeFilePath={effectiveActiveFile}
                isAgentRunning={isLoading || editorStage === 'planning' || editorStage === 'generating_patch'}
                hasUnsavedChanges={openFiles.some(f => f.modified)}
                onNewFile={() => handleOpenNewFileDialog()}
                onOpenFolder={handleSelectFolder}
                onAddFolderToWorkspace={handleAddWorkspaceFolder}
                onOpenWorkspaceFile={handleOpenWorkspaceFile}
                onSaveWorkspaceFile={handleSaveWorkspaceFile}
                onSave={() => saveFunctionRef.current()}
                onToggleTerminal={() => setTerminalOpen(prev => !prev)}
                onRunCode={() => {
                    api.terminal.input({ id: 'primary', data: 'npm run dev\r\n' }).catch(() => {});
                }}
                onOpenTaskRunner={() => setShowTaskRunnerModal(true)}
                onCloseWindow={onClose}
                onOpenSettings={() => openSettingsTab('routing')}
            />

            {/* Horizontal Project Pages Tab Bar (40px) */}
            <ProjectPagesTabBar
                pages={projectPages}
                activePageId={activeProjectPageId}
                onSelectPage={handleSelectProjectPage}
                onCreatePageFromFolder={handleCreatePageFromFolder}
                onCreateBlankPage={handleCreateBlankPage}
                onCreateNewProject={() => setShowNewProjectModal(true)}
                onClosePage={handleCloseProjectPage}
                onRenamePage={handleRenameProjectPage}
                activeRootPath={rootPath}
            />

            {/* 2. Main Body Grid: ActivityRail | Resizable Sidebar | Resizable Editor Column | Resizable Agent Panel (flush merged layout) */}
            <div className="flex-1 flex overflow-hidden p-0 gap-0 relative bg-white dark:bg-[#11101a]">
                {/* Fullscreen transparent drag shield preventing Monaco or children from capturing pointer during resize */}
                {(isDraggingSidebar || isDraggingAgent || isDraggingTerminal) && (
                    <div
                        className={`fixed inset-0 z-[99999] select-none ${
                            isDraggingTerminal ? 'cursor-row-resize' : 'cursor-col-resize'
                        }`}
                        style={{ pointerEvents: 'auto', background: 'transparent' }}
                    />
                )}
                <EditorSidebarPane
                    showSidebar={showSidebar}
                    setShowSidebar={setShowSidebar}
                    activeSidebarTab={activeSidebarTab}
                    setActiveSidebarTab={setActiveSidebarTab}
                    sidebarWidth={sidebarWidth}
                    isDraggingSidebar={isDraggingSidebar}
                    handleMouseDownSidebar={handleMouseDownSidebar}
                    showAgent={showAgent}
                    setShowAgent={setShowAgent}
                    hasPendingPlan={!!pendingPlan}
                    onOpenSettings={() => openSettingsTab('routing')}
                    rootPath={rootPath}
                    workspaceRoots={workspaceRoots}
                    fileTree={fileTree}
                    problems={problems}
                    gitFileStatuses={gitFileStatuses}
                    changedFiles={changedFiles}
                    pendingPatches={pendingPatches}
                    activeFile={activeFile}
                    effectiveActiveFile={effectiveActiveFile}
                    openFiles={openFiles}
                    setOpenFiles={setOpenFiles}
                    openFilesRef={openFilesRef}
                    setActiveFile={setActiveFile}
                    gitChangeCount={gitChangeCount}
                    gitBranch={gitBranch}
                    testFailCount={testFailCount}
                    onAddWorkspaceFolder={handleAddWorkspaceFolder}
                    onRemoveWorkspaceFolder={handleRemoveWorkspaceFolder}
                    onLoadDirectory={handleLoadDirectory}
                    onOpenFile={handleOpenFile}
                    onOpenNewFileDialog={handleOpenNewFileDialog}
                    onCreateFolderInDir={handleCreateFolderInDir}
                    onCreateFileInDir={handleCreateFileInDir}
                    onRefreshWorkspaceFiles={refreshWorkspaceFiles}
                    onDeletePath={handleDeletePath}
                    onRenamePath={handleRenamePath}
                    onOpenSearchMatch={handleOpenSearchMatch}
                    onOpenDiff={handleOpenDiff}
                    onOpenSourceControlFile={handleOpenSourceControlFile}
                    onBranchChange={handleBranchChange}
                    onOpenGitGraph={() => setShowGitGraph(true)}
                    debugStatus={debugStatus}
                    debugConfigs={debugConfigs}
                    selectedDebugConfigId={selectedDebugConfigId}
                    onSelectDebugConfigId={setSelectedDebugConfigId}
                    onRefreshDebugConfigs={refreshDebugConfigs}
                    onStartDebug={handleStartDebug}
                    onStopDebug={handleStopDebug}
                    onRestartDebug={handleRestartDebug}
                    onContinueDebug={handleContinueDebug}
                    onPauseDebug={handlePauseDebug}
                    onStepOver={handleStepOver}
                    onStepInto={handleStepInto}
                    onStepOut={handleStepOut}
                    onOpenLaunchJson={handleOpenLaunchJson}
                    debugStackFrames={debugStackFrames}
                    activeDebugFrameId={activeDebugFrameId}
                    onSelectDebugFrame={handleSelectDebugFrame}
                    breakpoints={breakpoints}
                    onToggleBreakpointEnabled={handleToggleBreakpointEnabled}
                    onRemoveBreakpoint={handleRemoveBreakpoint}
                    onClearBreakpoints={handleClearBreakpoints}
                    testSuites={testSuites}
                    testResultsById={testResultsById}
                    testRunning={testRunning}
                    testDiscovering={testDiscovering}
                    testOutputLogs={testOutputLogs}
                    setTestOutputLogs={setTestOutputLogs}
                    testRunSummary={testRunSummary}
                    onDiscoverTests={discoverTests}
                    onRunAllTests={handleRunAllTests}
                    onRunTestSuite={handleRunTestSuite}
                    onRunSingleTest={handleRunSingleTest}
                    onDebugTest={handleDebugTest}
                    onStopTests={handleStopTests}
                    onAskAgentToFixTest={handleAskAgentToFixTest}
                    extensionHost={extensionHost}
                    onRefreshExtensions={refreshExtensions}
                />

                <EditorCenterColumn
                    rootPath={rootPath}
                    openFiles={openFiles}
                    projectOpenFiles={projectOpenFiles}
                    activeFile={activeFile}
                    effectiveActiveFile={effectiveActiveFile}
                    setActiveFile={setActiveFile}
                    showGitGraph={showGitGraph}
                    setShowGitGraph={setShowGitGraph}
                    setActiveSidebarTab={setActiveSidebarTab}
                    handleReorderTabs={handleReorderTabs}
                    handleRequestCloseTab={handleRequestCloseTab}
                    setTabContextMenu={setTabContextMenu}
                    formatActiveDocument={formatActiveDocument}
                    splitEditorFile={splitEditorFile}
                    handleSplitEditorRight={handleSplitEditorRight}
                    minimap={minimap}
                    setMinimap={setMinimap}
                    showPlanModal={showPlanModal}
                    setShowPlanModal={setShowPlanModal}
                    pendingPlan={pendingPlan}
                    handleApprovePlan={handleApprovePlan}
                    handleRejectPlan={handleRejectPlan}
                    handleExecuteAgentPrompt={handleExecuteAgentPrompt}
                    editorStage={editorStage}
                    stageMessage={stageMessage}
                    handleOpenSearchMatch={handleOpenSearchMatch}
                    customMonacoThemeId={customMonacoThemeId}
                    themeMode={themeMode}
                    fontSize={fontSize}
                    tabSize={tabSize}
                    wordWrap={wordWrap}
                    debugStatus={debugStatus}
                    handleContinueDebug={handleContinueDebug}
                    handlePauseDebug={handlePauseDebug}
                    handleStepOver={handleStepOver}
                    handleStepInto={handleStepInto}
                    handleStepOut={handleStepOut}
                    handleRestartDebug={handleRestartDebug}
                    handleStopDebug={handleStopDebug}
                    editorGrid={editorGrid}
                    focusedGroupId={focusedGroupId}
                    setFocusedGroupId={setFocusedGroupId}
                    setFocusedEditorPane={setFocusedEditorPane}
                    handleSelectGroupFile={handleSelectGroupFile}
                    handleSplitGroup={handleSplitGroup}
                    handleCloseGroup={handleCloseGroup}
                    handleCloseGroupTab={handleCloseGroupTab}
                    handleResizeSplit={handleResizeSplit}
                    handleMoveTabToGroup={handleMoveTabToGroup}
                    handleNavigateLargeFileChunk={handleNavigateLargeFileChunk}
                    handlePopOutTab={handlePopOutTab}
                    handleEditorChange={handleEditorChange}
                    handleEditorDidMount={handleEditorDidMount}
                    splitEditorRef={splitEditorRef}
                    monacoApiRef={monacoApiRef}
                    syncMonacoMarkers={syncMonacoMarkers}
                    notebookRawModeFiles={notebookRawModeFiles}
                    setNotebookRawModeFiles={setNotebookRawModeFiles}
                    activeMergeConflicts={activeMergeConflicts}
                    conflictWidgetPositions={conflictWidgetPositions}
                    activeConflictIndex={activeConflictIndex}
                    handleResolveConflict={handleResolveConflict}
                    handleResolveAllConflicts={handleResolveAllConflicts}
                    handleJumpConflict={handleJumpConflict}
                    handleOpenDiff={handleOpenDiff}
                    activePendingPatch={activePendingPatch}
                    hunkWidgetPositions={hunkWidgetPositions}
                    activeHunks={activeHunks}
                    handleAcceptHunk={handleAcceptHunk}
                    handleRejectHunk={handleRejectHunk}
                    inlineEditVisible={inlineEditVisible}
                    inlineEditStatus={inlineEditStatus}
                    inlineEditData={inlineEditData}
                    handleInlineEditSubmit={handleInlineEditSubmit}
                    handleInlineEditAccept={handleInlineEditAccept}
                    handleInlineEditReject={handleInlineEditReject}
                    detectedProject={detectedProject}
                    handleOpenNewFileDialog={handleOpenNewFileDialog}
                    handleSelectFolder={handleSelectFolder}
                    terminalOpen={terminalOpen}
                    setTerminalOpen={setTerminalOpen}
                    terminalHeight={terminalHeight}
                    terminalMaximized={terminalMaximized}
                    setTerminalMaximized={setTerminalMaximized}
                    isDraggingTerminal={isDraggingTerminal}
                    handleMouseDownTerminal={handleMouseDownTerminal}
                    activeProjectPageId={activeProjectPageId}
                    projectPages={projectPages}
                    problems={problems}
                    outputLogs={outputLogs}
                    timeline={timeline}
                    debugConsoleLogs={debugConsoleLogs}
                    handleDebugEvaluate={handleDebugEvaluate}
                    setDebugConsoleLogs={setDebugConsoleLogs}
                    requestedTerminalView={requestedTerminalView}
                    setTerminalLastOutput={setTerminalLastOutput}
                    browserState={browserState}
                    activeSessionId={activeSessionId}
                    setActiveArtifactId={setActiveArtifactId}
                    setShowArtifactViewer={setShowArtifactViewer}
                    refreshArtifacts={refreshArtifacts}
                    openSettingsTab={openSettingsTab}
                />

                {/* Resizable Divider Handle between Center Editor and Agent Panel */}
                {showAgent && (
                    <div
                        onMouseDown={handleMouseDownAgent}
                        className="group relative w-[6px] -mx-[3px] shrink-0 flex items-stretch justify-center cursor-col-resize z-30 select-none"
                        title="Drag to resize agent panel"
                    >
                        <div
                            className={`w-[2px] h-full transition-colors duration-150 ${
                                isDraggingAgent
                                    ? 'bg-[var(--brand)]'
                                    : 'bg-transparent group-hover:bg-[var(--brand)]/75'
                            }`}
                        />
                    </div>
                )}

                {/* Resizable Code Agent Panel - Flush edge-to-edge */}
                {showAgent && (
                    <div
                        style={{ width: `${agentWidth}px` }}
                        className="h-full shrink-0 flex relative border-l border-[rgba(22,21,40,0.08)] dark:border-white/[0.08]"
                    >
                        <AgentPanel
                            status={
                                isLoading
                                    ? (editorStage === 'planning' ? 'planning' : 'coding')
                                    : (editorStage === 'generating_patch' || editorStage === 'validating' ? 'coding' : 'idle')
                            }
                            timeline={timeline}
                            currentFilePath={effectiveActiveFile}
                            openFiles={projectOpenFiles.map(f => f.path)}
                            openFileContents={Object.fromEntries(projectOpenFiles.map(f => [f.path, f.content]))}
                            workspaceRoot={rootPath}
                            composerDraftRequest={composerDraftRequest}
                            selectedModel={selectedLlmModel}
                            availableModels={discoveredModels}
                            modelsLoading={modelsLoading}
                            onRefreshModels={() => {
                                void refreshCodingModels();
                            }}
                            onSelectModel={handleSelectModel}
                            agentEngine={agentEngine}
                            onChangeAgentEngine={setAgentEngine}
                            acpAgents={acpAgents}
                            contextSkills={contextSkills}
                            onOpenProviderSettings={() => openSettingsTab('routing')}
                            onOpenProtocolsSettings={() => openSettingsTab('protocols')}
                            onSendMessage={(text: string, attachments?: SendMessageAttachments) =>
                                handleExecuteAgentPrompt(text, {
                                    images: attachments?.images,
                                    contextFiles: attachments?.files,
                                    modelOverride: attachments?.modelOverride,
                                })
                            }
                            onRedoMessage={handleRedoFromMessage}
                            onStopAgent={handleStopAgent}
                            onNewChat={handleNewChat}
                            sessions={chatSessions}
                            activeSessionId={activeSessionId}
                            onSelectSession={handleSelectSession}
                            onDeleteSession={handleDeleteSession}
                            onRenameSession={handleRenameSession}
                            onForkSession={handleForkSession}
                            onKeepChanges={handleKeepChanges}
                            onUndoChanges={handleUndoChanges}
                            onAcceptFile={handleAcceptSingleFile}
                            onRejectFile={handleRejectSingleFile}
                            onReviewChanges={handleReviewAgentChanges}
                            onOpenFile={handleOpenAgentFile}
                            pendingPatches={pendingPatches}
                            pendingCommandApproval={pendingCommandApproval}
                            onCommandDecision={handleCommandDecision}
                            onApplyCodeBlock={(code) => {
                                const target = effectiveActiveFile || 'unsaved/untitled.txt';
                                const existing = openFiles.find((f) => isSamePath(f.path, target));
                                const prevContent = existing ? existing.content : '';
                                const lines = code.split('\n');
                                applyFileChangeToEditor({
                                    filePath: target,
                                    name: target.split(/[\\/]/).pop() || target,
                                    relPath: target,
                                    isNew: !existing,
                                    originalContent: prevContent,
                                    newContent: code,
                                    diff: '',
                                    added: lines.length,
                                    removed: prevContent ? prevContent.split('\n').length : 0,
                                    changedLines: lines.map((_, i) => i + 1),
                                    status: 'pending',
                                });
                            }}
                            askBeforeEditing={askBeforeEditing}
                            onToggleAskBeforeEditing={setAskBeforeEditing}
                            planningMode={planningMode}
                            onTogglePlanningMode={setPlanningMode}
                            artifacts={artifacts}
                            onOpenArtifacts={(artifactId) => {
                                if (artifactId) setActiveArtifactId(artifactId);
                                setShowArtifactViewer(true);
                                void refreshArtifacts();
                            }}
                            onOpenManager={() => setShowAgentManager(true)}
                            managedAgentCount={managedAgents.filter((a) => a.status === 'running' || a.status === 'needs_approval').length}
                            managedAgentNeedsApproval={managedAgents.some((a) => a.status === 'needs_approval')}
                            onToggleBrowser={() => {
                                const bApi = (window.electronAPI || window.api)?.browser;
                                void bApi?.setOpen?.(!browserState.isOpen);
                            }}
                            isBrowserOpen={browserState.isOpen}
                            browserAgentActive={browserState.agentControlling || Boolean(browserState.pendingUrlApproval)}
                            onApprovePlan={handleApprovePlan}
                            pendingPlan={pendingPlan ? [
                                ...pendingPlan.files_to_modify.map((f, i) => ({
                                    id: i,
                                    title: `Modify ${f.split(/[\\/]/).pop()}`,
                                    status: 'pending' as const
                                })),
                                ...pendingPlan.new_files.map((f, i) => ({
                                    id: pendingPlan.files_to_modify.length + i,
                                    title: `Create ${f.split(/[\\/]/).pop()}`,
                                    status: 'pending' as const
                                }))
                            ] : undefined}
                            problems={problems.map(p => ({ filePath: p.filePath, line: p.startLineNumber, message: p.message, severity: p.severity }))}
                            gitDiffFiles={gitDiffFiles}
                            terminalLastOutput={terminalLastOutput}
                            editorSelection={editorSelectionText}
                            onRestoreCheckpoint={handleRestoreCheckpoint}
                            workspaceFiles={workspaceFileList}
                            workspaceFolders={workspaceFolderList}
                        />
                    </div>
                )}
            </div>

            {/* 3. Bottom Row: Flush Full-Width Status Bar */}
            <div className="px-0 pb-0 w-full flex items-center justify-center shrink-0">
                <StatusBar
                    cursorPos={cursorPos}
                    language={activeFile ? getLanguage(activeFile) : ''}
                    hasActiveEditor={!!activeFile && openFiles.length > 0}
                    buildStamp={buildStamp}
                    agentStatus={
                        isLoading
                            ? (editorStage === 'planning' ? 'planning' : 'coding')
                            : 'idle'
                    }
                    diffSummary={diffSummary}
                    gitBranch={gitBranch}
                    syncCounts={gitSyncCounts}
                    isGitDirty={isGitDirty || openFiles.some(f => f.modified)}
                    tabSize={tabSize}
                    encoding="UTF-8"
                    formatOnSave={formatOnSave}
                    onToggleFormatOnSave={toggleFormatOnSave}
                    onToggleTerminal={() => setTerminalOpen(prev => !prev)}
                    isTerminalOpen={terminalOpen}
                    onChangeTabSize={setTabSize}
                    onChangeLanguage={() => setIsLanguageModalOpen(true)}
                    onInitGit={handleInitGit}
                    extensionStatusItems={extensionHost.statusBarItems}
                    onClickExtensionCommand={(c) => void extensionHost.executeExtensionCommand(c)}
                />
            </div>

            <CodeEditorModals
                rootPath={rootPath}
                themeMode={themeMode}
                setThemeMode={setThemeMode}
                fontSize={fontSize}
                setFontSize={setFontSize}
                tabSize={tabSize}
                setTabSize={setTabSize}
                minimap={minimap}
                setMinimap={setMinimap}
                askBeforeEditing={askBeforeEditing}
                setAskBeforeEditing={setAskBeforeEditing}
                agentEngine={agentEngine}
                setAgentEngine={setAgentEngine}
                providerSettings={providerSettings}
                setProviderSettings={setProviderSettings}
                refreshContextAndProtocols={refreshContextAndProtocols}
                diffPreviewOpen={diffPreviewOpen}
                setDiffPreviewOpen={setDiffPreviewOpen}
                pendingPatches={pendingPatches}
                handleRejectPatch={handleRejectPatch}
                handleUndoChanges={handleUndoChanges}
                handleApplyPatchSet={handleApplyPatchSet}
                handleKeepChanges={handleKeepChanges}
                handleApplySinglePatch={handleApplySinglePatch}
                handleAcceptSingleFile={handleAcceptSingleFile}
                handleExecuteAgentPrompt={handleExecuteAgentPrompt}
                showArtifactViewer={showArtifactViewer}
                setShowArtifactViewer={setShowArtifactViewer}
                artifacts={artifacts}
                activeArtifactId={activeArtifactId}
                setActiveArtifactId={setActiveArtifactId}
                activeSessionId={activeSessionId}
                refreshArtifacts={refreshArtifacts}
                showAgentManager={showAgentManager}
                setShowAgentManager={setShowAgentManager}
                managedAgents={managedAgents}
                setManagedAgents={setManagedAgents}
                updateManagedAgent={updateManagedAgent}
                workerCancelMapRef={workerCancelMapRef}
                discoveredModels={discoveredModels}
                acpAgents={acpAgents}
                handleSpawnParallelSubagent={handleSpawnParallelSubagent}
                managerBanner={managerBanner}
                setManagerBanner={setManagerBanner}
                handleOpenOrCreateProject={handleOpenOrCreateProject}
                schedulerAlert={schedulerAlert}
                setSchedulerAlert={setSchedulerAlert}
                showSettingsModal={showSettingsModal}
                setShowSettingsModal={setShowSettingsModal}
                settingsInitialTab={settingsInitialTab}
                openSettingsTab={openSettingsTab}
                quickOpenState={quickOpenState}
                setQuickOpenState={setQuickOpenState}
                workspaceFiles={workspaceFiles}
                paletteCommands={paletteCommands}
                openFiles={openFiles}
                setOpenFiles={setOpenFiles}
                activeFile={activeFile}
                setActiveFile={setActiveFile}
                handleOpenFile={handleOpenFile}
                closingTabPrompt={closingTabPrompt}
                setClosingTabPrompt={setClosingTabPrompt}
                handleConfirmSaveAndClose={handleConfirmSaveAndClose}
                handleConfirmDiscardAndClose={handleConfirmDiscardAndClose}
                isLanguageModalOpen={isLanguageModalOpen}
                setIsLanguageModalOpen={setIsLanguageModalOpen}
                editorRef={editorRef}
                tabContextMenu={tabContextMenu}
                setTabContextMenu={setTabContextMenu}
                handleSplitEditorRight={handleSplitEditorRight}
                handleSplitEditorDown={handleSplitEditorDown}
                handlePopOutTab={handlePopOutTab}
                handleRequestCloseTab={handleRequestCloseTab}
                handleCloseOtherTabs={handleCloseOtherTabs}
                handleCloseTabsToRight={handleCloseTabsToRight}
                handleCloseAllTabs={handleCloseAllTabs}
                showTaskRunnerModal={showTaskRunnerModal}
                setShowTaskRunnerModal={setShowTaskRunnerModal}
                detectedTasks={detectedTasks}
                handleRunTask={handleRunTask}
                showDiagnosticsModal={showDiagnosticsModal}
                setShowDiagnosticsModal={setShowDiagnosticsModal}
                showNewProjectModal={showNewProjectModal}
                setShowNewProjectModal={setShowNewProjectModal}
                handleConfirmCreateProject={handleConfirmCreateProject}
                showNewFileModal={showNewFileModal}
                setShowNewFileModal={setShowNewFileModal}
                newFileTargetDir={newFileTargetDir}
                handleConfirmCreateFile={handleConfirmCreateFile}
                extensionHost={extensionHost}
            />
        </div>
    );
}

const CodeEditorView = React.memo(CodeEditorViewInner);
export default CodeEditorView;
