import { useEffect, useMemo, type MutableRefObject } from 'react';
import type * as monaco from 'monaco-editor';
import type { PaletteCommand } from './QuickOpenModal';
import type { ThemeMode } from '../../theme/tokens';
import type { FileNode } from './workspaceTreeHelpers';
import type { OpenFile } from './sessionPersistence';
import {
    announceAccessibilityMessage,
    getEffectiveShortcut,
    matchesShortcut,
    saveProfilesState,
    switchActiveProfile,
    type ProfilesStoreState,
} from '../../lib/workbenchPrefs';

type SidebarTabId = 'explorer' | 'search' | 'git' | 'debug' | 'testing' | 'extensions';

export interface UseWorkbenchCommandsParams {
    isActive: boolean;
    rootPath: string | null;
    extraRoots: string[];
    activeFile: string | null;
    openFiles: OpenFile[];
    fileTree: FileNode[];
    wordWrap: 'off' | 'on';
    themeMode: ThemeMode;
    activeSessionId: string;
    browserIsOpen: boolean;
    installedExtensions: any[];
    extensionHost: {
        registeredCommands: Array<{ command: string; extensionId: string }>;
        executeExtensionCommand: (commandId: string, args?: any[]) => Promise<any>;
    };
    profilesState: ProfilesStoreState;
    activeProfile: ProfilesStoreState['profiles'][number];
    inlineEditVisible: boolean;
    editorSelectionText: string;
    editorRef: MutableRefObject<monaco.editor.IStandaloneCodeEditor | null>;
    handleSelectionCodeActionRef: MutableRefObject<((mode: 'add' | 'explain' | 'fix') => void) | null>;
    showCacheCostReportRef: MutableRefObject<((cmd: string) => Promise<void>) | null>;
    api: any;
    handleSelectFolder: () => void | Promise<void>;
    handleOpenNewFileDialog: (dir?: string | null) => void;
    handleSaveActiveFile: () => void;
    handleRequestCloseTab: (filePath: string) => void;
    handleCloseAllTabs: () => void;
    handleSplitEditorRight: (explicitPath?: string | null) => void;
    handleSplitEditorDown: (explicitPath?: string | null) => void;
    handlePopOutTab: (tabPath?: string | null) => void;
    formatActiveDocument: () => Promise<any> | any;
    toggleFormatOnSave: () => void;
    openSettingsTab: (tab: any) => void;
    applyExtensionTheme: (extensionId: string, themePath: string, label: string) => Promise<void>;
    discoverTests: () => Promise<any>;
    handleRunAllTests: () => Promise<any>;
    handleStopTests: () => Promise<any>;
    handleAddWorkspaceFolder: () => Promise<void>;
    handleOpenWorkspaceFile: () => Promise<void>;
    handleSaveWorkspaceFile: () => Promise<void>;
    handleInlineEditOpen: (source?: string, opts?: { allowEmptySelection?: boolean }) => void;
    handleInlineEditReject: () => void;
    setTerminalOpen: React.Dispatch<React.SetStateAction<boolean>>;
    setShowSidebar: React.Dispatch<React.SetStateAction<boolean>>;
    setShowAgent: React.Dispatch<React.SetStateAction<boolean>>;
    setMinimap: React.Dispatch<React.SetStateAction<boolean>>;
    setWordWrap: React.Dispatch<React.SetStateAction<'off' | 'on'>>;
    setActiveSidebarTab: React.Dispatch<React.SetStateAction<SidebarTabId>>;
    setSplitEditorFile: React.Dispatch<React.SetStateAction<string | null>>;
    setFocusedEditorPane: React.Dispatch<React.SetStateAction<'primary' | 'split'>>;
    setCustomMonacoThemeId: React.Dispatch<React.SetStateAction<string | null>>;
    setThemeMode: React.Dispatch<React.SetStateAction<ThemeMode>>;
    setShowArtifactViewer: React.Dispatch<React.SetStateAction<boolean>>;
    setShowAgentManager: React.Dispatch<React.SetStateAction<boolean>>;
    setIsLanguageModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
    setShowDiagnosticsModal: React.Dispatch<React.SetStateAction<boolean>>;
    setShowTaskRunnerModal: React.Dispatch<React.SetStateAction<boolean>>;
    setProfilesState: React.Dispatch<React.SetStateAction<ProfilesStoreState>>;
    setFontSize: React.Dispatch<React.SetStateAction<number>>;
    setTabSize: React.Dispatch<React.SetStateAction<number>>;
    setShowGitGraph: React.Dispatch<React.SetStateAction<boolean>>;
    setQuickOpenState: React.Dispatch<React.SetStateAction<{ isOpen: boolean; mode: 'files' | 'commands' }>>;
}

export function useWorkbenchCommands(params: UseWorkbenchCommandsParams): PaletteCommand[] {
    const {
        isActive,
        rootPath,
        extraRoots,
        activeFile,
        openFiles,
        fileTree,
        wordWrap,
        themeMode,
        activeSessionId,
        browserIsOpen,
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
    } = params;

    const paletteCommands: PaletteCommand[] = useMemo(() => {
        const baseCmds: PaletteCommand[] = [
            {
                id: 'file:open-folder',
                title: 'Open Folder…',
                category: 'File',
                shortcut: 'Ctrl+O',
                action: handleSelectFolder,
            },
            {
                id: 'file:new-file',
                title: 'New File',
                category: 'File',
                shortcut: 'Ctrl+N',
                action: () => handleOpenNewFileDialog(),
            },
            {
                id: 'file:save',
                title: 'Save Active File',
                category: 'File',
                shortcut: 'Ctrl+S',
                action: handleSaveActiveFile,
            },
            {
                id: 'file:close-tab',
                title: 'Close Active Tab',
                category: 'File',
                shortcut: 'Ctrl+W',
                action: () => {
                    if (activeFile) handleRequestCloseTab(activeFile);
                },
            },
            {
                id: 'file:close-all-tabs',
                title: 'Close All Tabs',
                category: 'File',
                action: handleCloseAllTabs,
            },
            {
                id: 'view:toggle-terminal',
                title: 'Toggle Terminal',
                category: 'View',
                shortcut: 'Ctrl+`',
                action: () => setTerminalOpen((prev) => !prev),
            },
            {
                id: 'view:toggle-sidebar',
                title: 'Toggle Primary Sidebar',
                category: 'View',
                shortcut: 'Ctrl+B',
                action: () => setShowSidebar((prev) => !prev),
            },
            {
                id: 'view:toggle-agent',
                title: 'Toggle AI Agent Panel',
                category: 'View',
                action: () => setShowAgent((prev) => !prev),
            },
            {
                id: 'view:split-editor-right',
                title: 'View: Split Editor Right',
                category: 'View',
                shortcut: 'Ctrl+\\',
                action: () => handleSplitEditorRight(),
            },
            {
                id: 'view:split-editor-down',
                title: 'View: Split Editor Down',
                category: 'View',
                action: () => handleSplitEditorDown(),
            },
            {
                id: 'view:pop-out-window',
                title: 'View: Pop Out Active Editor Window',
                category: 'View',
                action: () => handlePopOutTab(),
            },
            {
                id: 'view:toggle-minimap',
                title: 'Toggle Minimap',
                category: 'View',
                action: () => setMinimap((prev) => !prev),
            },
            {
                id: 'view:toggle-word-wrap',
                title: 'Toggle Word Wrap',
                category: 'View',
                shortcut: 'Alt+Z',
                action: () => setWordWrap((prev) => (prev === 'on' ? 'off' : 'on')),
            },
            {
                id: 'agent:add-selection-to-chat',
                title: 'Shilpi: Add Selection to Chat',
                category: 'AI',
                shortcut: 'Ctrl+L',
                action: () => handleSelectionCodeActionRef.current?.('add'),
            },
            {
                id: 'agent:explain-selection',
                title: 'Shilpi: Explain Selection / File',
                category: 'AI',
                action: () => handleSelectionCodeActionRef.current?.('explain'),
            },
            {
                id: 'agent:fix-selection',
                title: 'Shilpi: Fix Selection / File',
                category: 'AI',
                action: () => handleSelectionCodeActionRef.current?.('fix'),
            },
            {
                id: 'search:find-in-files',
                title: 'Find in Workspace Files',
                category: 'Search',
                shortcut: 'Ctrl+Shift+F',
                action: () => {
                    setShowSidebar(true);
                    setActiveSidebarTab('search');
                },
            },
            {
                id: 'git:source-control',
                title: 'Open Source Control',
                category: 'Git',
                shortcut: 'Ctrl+Shift+G',
                action: () => {
                    setShowSidebar(true);
                    setActiveSidebarTab('git');
                },
            },
            {
                id: 'editor:find',
                title: 'Find in File',
                category: 'Edit',
                shortcut: 'Ctrl+F',
                action: () => {
                    editorRef.current?.trigger('keyboard', 'actions.find', null);
                },
            },
            {
                id: 'editor:replace',
                title: 'Replace in File',
                category: 'Edit',
                shortcut: 'Ctrl+H',
                action: () => {
                    editorRef.current?.trigger('keyboard', 'editor.action.startFindReplaceAction', null);
                },
            },
            {
                id: 'editor:goto-line',
                title: 'Go to Line…',
                category: 'Edit',
                shortcut: 'Ctrl+G',
                action: () => {
                    editorRef.current?.trigger('keyboard', 'editor.action.gotoLine', null);
                },
            },
            {
                id: 'editor:format',
                title: 'Format Document',
                category: 'Edit',
                shortcut: 'Shift+Alt+F',
                action: () => {
                    void formatActiveDocument();
                },
            },
            {
                id: 'editor:toggle-format-on-save',
                title: 'Editor: Toggle Format on Save',
                category: 'Preferences',
                action: toggleFormatOnSave,
            },
            {
                id: 'view:close-split-editor',
                title: 'View: Close Split Editor',
                category: 'View',
                action: () => {
                    setSplitEditorFile(null);
                    setFocusedEditorPane('primary');
                },
            },
            {
                id: 'theme:light',
                title: 'Theme: Switch to Neural Light',
                category: 'Preferences',
                action: () => {
                    setCustomMonacoThemeId(null);
                    try {
                        localStorage.removeItem('neural_custom_monaco_theme');
                    } catch {}
                    setThemeMode('light');
                },
            },
            {
                id: 'theme:dark',
                title: 'Theme: Switch to Neural Dark',
                category: 'Preferences',
                action: () => {
                    setCustomMonacoThemeId(null);
                    try {
                        localStorage.removeItem('neural_custom_monaco_theme');
                    } catch {}
                    setThemeMode('dark');
                },
            },
            {
                id: 'preferences:settings',
                title: 'Open Settings',
                category: 'Preferences',
                shortcut: 'Ctrl+,',
                action: () => openSettingsTab('routing'),
            },
            {
                id: 'preferences:protocols',
                title: 'Shilpi: Configure MCP & ACP Protocols',
                category: 'Preferences',
                action: () => openSettingsTab('protocols'),
            },
            {
                id: 'preferences:context',
                title: 'Shilpi: Manage Rules, Skills & Knowledge',
                category: 'Preferences',
                action: () => openSettingsTab('context'),
            },
            {
                id: 'agent:artifacts',
                title: 'Shilpi: Open Artifacts & Review History',
                category: 'View',
                action: () => setShowArtifactViewer(true),
            },
            {
                id: 'agent:manager',
                title: 'Shilpi: Open Multi-Agent Manager & Worktrees',
                category: 'View',
                action: () => setShowAgentManager(true),
            },
            {
                id: 'preferences:security',
                title: 'Shilpi: Open Security Policy, Keyring & Audit Log',
                category: 'Preferences',
                action: () => openSettingsTab('security'),
            },
            {
                id: 'browser:toggle',
                title: 'Shilpi: Toggle Browser Subagent Pane',
                category: 'View',
                action: () => {
                    const bApi = (window.electronAPI || (window as any).api)?.browser;
                    void bApi?.setOpen?.(!browserIsOpen);
                },
            },
            {
                id: 'browser:screenshot',
                title: 'Browser: Capture Screenshot Artifact',
                category: 'Browser',
                action: () => {
                    const bApi = (window.electronAPI || (window as any).api)?.browser;
                    void bApi?.captureScreenshot?.({ sessionId: activeSessionId, workspaceRoot: rootPath });
                },
            },
            {
                id: 'browser:takeover',
                title: 'Browser: Instant User Takeover',
                category: 'Browser',
                action: () => {
                    const bApi = (window.electronAPI || (window as any).api)?.browser;
                    void bApi?.takeover?.();
                },
            },
            {
                id: 'browser:stop',
                title: 'Browser: Emergency Stop Agent Control',
                category: 'Browser',
                action: () => {
                    const bApi = (window.electronAPI || (window as any).api)?.browser;
                    void bApi?.stopAgent?.();
                },
            },
            {
                id: 'plugins:registry',
                title: 'Shilpi: Open Plugins & MCP Registry Browser',
                category: 'Preferences',
                action: () => openSettingsTab('plugins'),
            },
            {
                id: 'automation:schedules',
                title: 'Shilpi: Open Scheduled Tasks & Cron Automation',
                category: 'Preferences',
                action: () => openSettingsTab('automation'),
            },
            {
                id: 'remote:control',
                title: 'Shilpi: Open Remote Control, Pairing & CLI Settings',
                category: 'Preferences',
                action: () => openSettingsTab('remote'),
            },
            {
                id: 'migration:wizard',
                title: 'Shilpi: Import VS Code / Cursor / Claude / Antigravity Configs',
                category: 'Preferences',
                action: () => openSettingsTab('migrate'),
            },
            {
                id: 'editor:change-language',
                title: 'Change Language Mode…',
                category: 'Editor',
                action: () => setIsLanguageModalOpen(true),
            },
            {
                id: 'developer:show-workspace-state',
                title: 'Developer: Show Workspace State',
                category: 'Developer',
                action: () => setShowDiagnosticsModal(true),
            },
            {
                id: 'developer:compare-explorer-with-disk',
                title: 'Developer: Compare Explorer With Disk',
                category: 'Developer',
                action: async () => {
                    if (!rootPath || !api?.workspace?.compareWithDisk) {
                        alert('No active workspace root to compare.');
                        return;
                    }
                    const allPaths: string[] = [];
                    const collect = (nodes: FileNode[]) => {
                        for (const n of nodes) {
                            allPaths.push(n.path);
                            if (n.children && n.children.length > 0) collect(n.children);
                        }
                    };
                    collect(fileTree);
                    const res = await api.workspace.compareWithDisk({ rootPath, explorerPaths: allPaths });
                    if (res.identical) {
                        alert(`✅ Explorer and disk match perfectly! (${res.explorerCount} items inspected, 0 discrepancies)`);
                    } else {
                        alert(`⚠️ Differences found:\n${res.discrepancies.join('\n')}`);
                    }
                },
            },
            {
                id: 'shilpi:cache-cost-report',
                title: 'Prompt Cache: Show Cost & Hit Report',
                category: 'Developer',
                action: () => {
                    void showCacheCostReportRef.current?.('/cost-report');
                },
            },
        ];

        const seenExtCmds = new Set<string>();
        for (const ext of installedExtensions) {
            if (ext.contributes?.commands && Array.isArray(ext.contributes.commands)) {
                for (const cmd of ext.contributes.commands) {
                    seenExtCmds.add(cmd.command);
                    baseCmds.push({
                        id: `ext:${ext.id}:${cmd.command}`,
                        title: cmd.title,
                        category: cmd.category || ext.displayName,
                        action: () => {
                            void extensionHost.executeExtensionCommand(cmd.command);
                        },
                    });
                }
            }
            if (ext.contributes?.themes && Array.isArray(ext.contributes.themes)) {
                for (const th of ext.contributes.themes) {
                    if (!th?.path || !th?.label) continue;
                    baseCmds.push({
                        id: `ext-theme:${ext.id}:${th.label}`,
                        title: `Theme: ${th.label} (${ext.displayName || ext.name})`,
                        category: 'Preferences',
                        action: () => {
                            void applyExtensionTheme(ext.id, th.path, th.label);
                        },
                    });
                }
            }
        }

        for (const cmdEntry of extensionHost.registeredCommands) {
            if (seenExtCmds.has(cmdEntry.command)) continue;
            seenExtCmds.add(cmdEntry.command);
            baseCmds.push({
                id: `ext-runtime:${cmdEntry.extensionId}:${cmdEntry.command}`,
                title: `${cmdEntry.command} (${cmdEntry.extensionId})`,
                category: 'Extensions',
                action: () => {
                    void extensionHost.executeExtensionCommand(cmdEntry.command);
                },
            });
        }

        const kb = activeProfile.settings.keybindings;
        baseCmds.push(
            {
                id: 'preferences:profiles-keybindings',
                title: 'Preferences: Profiles, Keybindings, Language & Accessibility',
                category: 'Preferences',
                shortcut: getEffectiveShortcut('workbench:openSettings', kb),
                action: () => openSettingsTab('workspace'),
            },
            {
                id: 'tasks:run-workspace-task',
                title: 'Tasks: Run Workspace Task…',
                category: 'Tasks',
                action: () => setShowTaskRunnerModal(true),
            },
            ...profilesState.profiles.map((prof) => ({
                id: `preferences:profile:${prof.id}`,
                title: `Profile: Switch to "${prof.name}"`,
                category: 'Preferences',
                action: () => {
                    const next = switchActiveProfile(profilesState, prof.id);
                    setProfilesState(next);
                    saveProfilesState(next);
                    setThemeMode(prof.settings.themeMode);
                    setFontSize(prof.settings.fontSize);
                    setTabSize(prof.settings.tabSize);
                    setMinimap(prof.settings.minimap);
                    announceAccessibilityMessage(
                        `Switched to profile ${prof.name}`,
                        prof.settings.accessibility.screenReaderMode
                    );
                },
            })),
            {
                id: 'testing:show',
                title: 'Testing: Show Test Explorer',
                category: 'Testing',
                shortcut: getEffectiveShortcut('testing:focusPanel', kb),
                action: () => {
                    setShowSidebar(true);
                    setActiveSidebarTab('testing');
                },
            },
            {
                id: 'testing:discover',
                title: 'Testing: Refresh / Discover Tests',
                category: 'Testing',
                action: () => {
                    setShowSidebar(true);
                    setActiveSidebarTab('testing');
                    void discoverTests();
                },
            },
            {
                id: 'testing:run-all',
                title: 'Testing: Run All Tests',
                category: 'Testing',
                action: () => {
                    setShowSidebar(true);
                    setActiveSidebarTab('testing');
                    void handleRunAllTests();
                },
            },
            {
                id: 'testing:stop',
                title: 'Testing: Stop Running Tests',
                category: 'Testing',
                action: () => {
                    void handleStopTests();
                },
            },
            {
                id: 'workspace:add-folder',
                title: 'Workspaces: Add Folder to Workspace…',
                category: 'Workspaces',
                action: () => {
                    void handleAddWorkspaceFolder();
                },
            },
            {
                id: 'workspace:open-file',
                title: 'Workspaces: Open Workspace from File…',
                category: 'Workspaces',
                action: () => {
                    void handleOpenWorkspaceFile();
                },
            },
            {
                id: 'workspace:save-file',
                title: 'Workspaces: Save Workspace As…',
                category: 'Workspaces',
                action: () => {
                    void handleSaveWorkspaceFile();
                },
            },
            {
                id: 'git.viewGraph',
                title: 'Git Graph: View Git Graph',
                category: 'Git Graph',
                action: () => setShowGitGraph(true),
            },
            {
                id: 'ai.inlineEdit',
                title: 'Shilpi: Inline Edit Code',
                category: 'AI',
                shortcut: getEffectiveShortcut('agent:inlineEdit', kb),
                action: () => handleInlineEditOpen(undefined, { allowEmptySelection: true }),
            }
        );

        return baseCmds;
    }, [
        rootPath,
        extraRoots,
        activeFile,
        openFiles,
        wordWrap,
        themeMode,
        browserIsOpen,
        installedExtensions,
        extensionHost,
        discoverTests,
        handleRunAllTests,
        handleStopTests,
        handleInlineEditOpen,
        profilesState,
        activeProfile,
        openSettingsTab,
    ]);

    useEffect(() => {
        if (!isActive) return;

        const kb = activeProfile.settings.keybindings;
        const handleGlobalKeyDown = (e: KeyboardEvent) => {
            if (matchesShortcut(e, getEffectiveShortcut('file:quickOpen', kb))) {
                e.preventDefault();
                setQuickOpenState({ isOpen: true, mode: 'files' });
                return;
            }
            if (matchesShortcut(e, getEffectiveShortcut('workbench:commandPalette', kb))) {
                e.preventDefault();
                setQuickOpenState({ isOpen: true, mode: 'commands' });
                return;
            }
            if (matchesShortcut(e, getEffectiveShortcut('agent:inlineEdit', kb))) {
                e.preventDefault();
                if (editorSelectionText) {
                    handleInlineEditOpen();
                } else {
                    setQuickOpenState({ isOpen: true, mode: 'commands' });
                }
                return;
            }
            if (matchesShortcut(e, getEffectiveShortcut('workbench:openSettings', kb))) {
                e.preventDefault();
                openSettingsTab('workspace');
                return;
            }
            if (matchesShortcut(e, getEffectiveShortcut('file:save', kb))) {
                e.preventDefault();
                handleSaveActiveFile();
                announceAccessibilityMessage(
                    `Saved ${activeFile || 'file'}`,
                    activeProfile.settings.accessibility.screenReaderMode
                );
                return;
            }
            if (matchesShortcut(e, getEffectiveShortcut('file:closeTab', kb))) {
                e.preventDefault();
                if (activeFile) handleRequestCloseTab(activeFile);
                return;
            }
            if (matchesShortcut(e, getEffectiveShortcut('workbench:toggleSidebar', kb))) {
                e.preventDefault();
                setShowSidebar((prev) => !prev);
                return;
            }
            if (matchesShortcut(e, getEffectiveShortcut('workbench:toggleTerminal', kb))) {
                e.preventDefault();
                setTerminalOpen((prev) => !prev);
                return;
            }
            if (matchesShortcut(e, getEffectiveShortcut('search:findInFiles', kb))) {
                e.preventDefault();
                setShowSidebar(true);
                setActiveSidebarTab('search');
                return;
            }
            if (matchesShortcut(e, getEffectiveShortcut('git:focusSourceControl', kb))) {
                e.preventDefault();
                setShowSidebar(true);
                setActiveSidebarTab('git');
                return;
            }
            if (matchesShortcut(e, getEffectiveShortcut('testing:focusPanel', kb))) {
                e.preventDefault();
                setShowSidebar(true);
                setActiveSidebarTab('testing');
                return;
            }
            if (matchesShortcut(e, getEffectiveShortcut('editor:toggleWordWrap', kb))) {
                e.preventDefault();
                setWordWrap((prev) => (prev === 'on' ? 'off' : 'on'));
                return;
            }
            if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === '\\') {
                e.preventDefault();
                handleSplitEditorRight();
                return;
            }
            if (e.shiftKey && e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'f') {
                e.preventDefault();
                void formatActiveDocument();
                return;
            }
            if (e.key === 'Escape' && inlineEditVisible) {
                handleInlineEditReject();
                return;
            }
        };

        window.addEventListener('keydown', handleGlobalKeyDown);
        return () => window.removeEventListener('keydown', handleGlobalKeyDown);
    }, [
        isActive,
        activeFile,
        openFiles,
        rootPath,
        handleSaveActiveFile,
        handleSplitEditorRight,
        formatActiveDocument,
        inlineEditVisible,
        editorSelectionText,
        handleInlineEditOpen,
        handleInlineEditReject,
        activeProfile,
        openSettingsTab,
    ]);

    return paletteCommands;
}
